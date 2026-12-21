// Servers > Updates (/api/os-updates): what every server can update, checked over SSH. The SSH read is replaced by fake servers.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-osupdates-test-'));
process.env.DG_HOST_ACCESS = 'off'; // DockGate's own machine is not touched by the tests

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');

const { db, stmts } = require('../../server/db');
const gate = require('../../server/auth/server-gate');
const SR = require('../../server/ssh-read');
const HM = require('../../server/notifications/health-monitor');

let answers = {}, asked = [];
SR.readOnServer = async (row, cmd) => {
  asked.push({ id: row.id, cmd });
  const a = answers[row.id];
  if (a instanceof Error) throw a;
  return { code: 0, stdout: a, stderr: '', out: a };
};
let sent = [], channelOk = true;
HM.deliver = async (type, s, subject, text) => { if (!(stmts.getRule.get(type) || {}).enabled) return false; sent.push({ type, subject, text }); return channelOk; };

const U = require('../../server/os-updates');
const app = express();
app.use(express.json());
app.use('/api/os-updates', require('../../server/routes/os-updates'));
for (const id of ['s1', 's2', 's3', 's4']) stmts.insertServer.run(id, 'ssh', `203.0.113.${id.slice(1)}`, 22, 'deploy', null, null, null, '', `Server ${id}`, 1);
stmts.setServerAccessPass.run('salt:hash', 's3');
const TOKEN = 'payload.sig-osupdates-test';
const as = (r) => r.set('Cookie', `dg_session=${TOKEN}`);

const inst = (n, from, to, sec) => `Inst ${n} [${from}] (${to} Ubuntu:22.04/jammy-updates${sec ? ', Ubuntu:22.04/jammy-security' : ''} [amd64])`;
const answer = ({ list = [], reboot = '', refresh = '', code = 0, release = '' } = {}) =>
  ['@@os', 'Ubuntu 22.04.4 LTS', '@@mgr', 'apt', '@@refresh', refresh, '@@list', ...list, '@@listcode', String(code), '@@held', '@@release', release, '@@reboot', reboot, '@@end', ''].join('\n');
const byId = (b) => Object.fromEntries(b.servers.map(s => [s.id, s]));

beforeEach(() => {
  db.prepare('DELETE FROM os_updates').run(); db.prepare("DELETE FROM settings WHERE key = 'os_updates_daily'").run();
  gate._unlocked.clear(); asked = []; sent = []; channelOk = true;
  stmts.setRuleEnabled.run(1, 'os_updates');
  answers = {
    s1: answer({ list: [inst('openssl', '1', '2', true), inst('tzdata', '1', '2')], reboot: 'yes\nkernel 5.15.0-92-generic 5.15.0-100-generic' }),
    s2: answer(), s3: answer({ list: [inst('bash', '1', '2')] }), s4: new Error('connect ETIMEDOUT 203.0.113.4:22'),
  };
});
const checkAll = async () => { await U.checkMany(U.targets().map(t => t.id)); };

test('before a check a server reads "never checked", not "no updates"', async () => {
  const s = byId((await as(request(app).get('/api/os-updates'))).body);
  assert.deepEqual(Object.keys(s).sort(), ['s1', 's2', 's3', 's4'], 'DockGate\'s own machine is left out when host access is off');
  assert.strictEqual(s.s1.status, 'never'); assert.strictEqual(s.s1.pending, null);
});

test('check: numbers, reboot with its reason, an unreachable server with its error; a locked server shows nothing', async () => {
  await checkAll();
  const s = byId((await as(request(app).get('/api/os-updates'))).body);
  assert.strictEqual(s.s1.pending, 2); assert.strictEqual(s.s1.security, 1); assert.strictEqual(s.s1.reboot, true);
  assert.deepEqual(s.s1.rebootWhy, ['new kernel 5.15.0-100-generic (running 5.15.0-92-generic)']);
  assert.strictEqual(s.s2.pending, 0); assert.strictEqual(s.s2.status, 'ok');
  assert.strictEqual(s.s4.status, 'error'); assert.strictEqual(s.s4.pending, null); assert.match(s.s4.error, /ETIMEDOUT/);
  assert.deepEqual(s.s3, { id: 's3', name: 'Server s3', status: 'locked' });
});

test('a check that fails later keeps the time of the last good one, and does not show old numbers as today\'s', async () => {
  await checkAll();
  answers.s1 = new Error('connect ECONNREFUSED');
  await U.checkMany(['s1']);
  const s = byId((await as(request(app).get('/api/os-updates'))).body).s1;
  assert.strictEqual(s.status, 'error'); assert.strictEqual(s.pending, null); assert.ok(s.okAt > 0);
});

test('packages: the list of one server; locked 423, unknown 404', async () => {
  await checkAll();
  const r = await as(request(app).get('/api/os-updates/s1/packages'));
  assert.strictEqual(r.status, 200); assert.deepEqual(r.body.packages.map(p => p.name), ['openssl', 'tzdata']);
  assert.strictEqual((await as(request(app).get('/api/os-updates/s3/packages'))).status, 423);
  assert.strictEqual((await as(request(app).get('/api/os-updates/nope/packages'))).status, 404);
});

test('POST /check: starts at once, only unlocked servers, refuses unknown ones; one check per server at a time', async () => {
  let release; const wait = new Promise(r => { release = r; });
  const read = SR.readOnServer; SR.readOnServer = async (...a) => { await wait; return read(...a); };
  try {
    const r = await as(request(app).post('/api/os-updates/check').send({}));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body.started.sort(), ['s1', 's2', 's4']); assert.deepEqual(r.body.locked, ['s3']);
    assert.strictEqual(byId((await as(request(app).get('/api/os-updates'))).body).s1.checking, true);
    const again = U.checkMany(['s1']);
    release(); await again; await U.idle();
  } finally { SR.readOnServer = read; }
  assert.strictEqual(asked.filter(a => a.id === 's1').length, 1);
  assert.strictEqual(byId((await as(request(app).get('/api/os-updates'))).body).s1.checking, false);
  assert.strictEqual((await as(request(app).post('/api/os-updates/check').send({ serverIds: ['nope'] }))).status, 400);
  assert.strictEqual((await as(request(app).post('/api/os-updates/check').send({ serverIds: ['s3'] }))).status, 423);
});

test('daily: checks what is older than a day, and nothing when it is switched off', async () => {
  await U.tick(); assert.deepEqual(asked.map(a => a.id).sort(), ['s1', 's2', 's3', 's4']);
  asked = []; await U.tick(); assert.deepEqual(asked, [], 'checked today');
  db.prepare('UPDATE os_updates SET checked_at = checked_at - 90000000').run();
  assert.strictEqual((await as(request(app).put('/api/os-updates/settings').send({ daily: false }))).status, 200);
  await U.tick(); assert.deepEqual(asked, []);
  assert.strictEqual((await as(request(app).get('/api/os-updates'))).body.daily, false);
  assert.strictEqual((await as(request(app).put('/api/os-updates/settings').send({ daily: 'x' }))).status, 400);
});

test('alert: one message for all servers, once; an unreachable server is the health monitor\'s to report', async () => {
  await U.tick();
  assert.strictEqual(sent.length, 1, JSON.stringify(sent)); assert.strictEqual(sent[0].type, 'os_updates');
  assert.match(sent[0].text, /Server s1: 2 updates, 1 security, reboot needed/); assert.match(sent[0].text, /Server s3: 1 update/);
  assert.ok(!/Server s2|Server s4/.test(sent[0].text), sent[0].text);
  const age = () => db.prepare('UPDATE os_updates SET checked_at = checked_at - 90000000').run();
  age(); await U.tick(); assert.strictEqual(sent.length, 1, 'the same news is not sent every day');
  answers.s1 = answer({ list: [inst('openssl', '1', '3', true)], reboot: 'yes' });
  age(); await U.tick(); assert.strictEqual(sent.length, 2, 'a new security update is news'); assert.ok(!/Server s3/.test(sent[1].text));
  answers.s2 = answer({ list: ['E: Unmet dependencies.'], code: 100 });
  age(); await U.tick(); assert.strictEqual(sent.length, 3); assert.match(sent[2].text, /Server s2: could not be checked - E: Unmet dependencies/);
});

test('alert: tried again when no channel took it; a muted server and a rule that is off send nothing', async () => {
  channelOk = false; await U.tick(); assert.strictEqual(sent.length, 1);
  channelOk = true; await U.tick(); assert.strictEqual(sent.length, 2); await U.tick(); assert.strictEqual(sent.length, 2);
  db.prepare('DELETE FROM os_updates').run(); sent = [];
  db.prepare("UPDATE servers SET notifications_enabled = 0 WHERE id = 's1'").run();
  try { await U.tick(); assert.ok(!/Server s1/.test(sent[0].text)); } finally { db.prepare("UPDATE servers SET notifications_enabled = 1 WHERE id = 's1'").run(); }
  db.prepare('DELETE FROM os_updates').run(); sent = []; stmts.setRuleEnabled.run(0, 'os_updates');
  await U.tick(); assert.deepEqual(sent, []);
});

test('a removed server leaves the list', async () => {
  await checkAll(); U.forget('s2');
  assert.strictEqual(db.prepare("SELECT count(*) n FROM os_updates WHERE server_id = 's2'").get().n, 0);
});
