// Servers > Updates > Update (/api/os-updates/run): the queue over the servers. The servers are fakes that answer the real
// commands (start, poll, facts, reboot, check); the scripts themselves are tested in test/unit/os-update-script.test.js.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-osrun-test-'));
process.env.DG_HOST_ACCESS = 'off';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');

const { db, stmts } = require('../../server/db');
const gate = require('../../server/auth/server-gate');
const SR = require('../../server/ssh-read');
const HM = require('../../server/notifications/health-monitor');
const hold = require('../../server/automation-hold');
require('../../server/task-recipes'); // makes the table hold.release() writes to
const U = require('../../server/os-updates');
const RUN = require('../../server/os-update-run');
Object.assign(RUN._t, { poll: 2, bootPoll: 2, containerPoll: 2, containersFor: 60, bootFor: 150, lostFor: 60, silentLooks: 3 });

// ---- fake servers
let srv = {}, log = [];
const fresh = (o = {}) => ({ boot: 1, up: true, pending: 2, reboot: false, after: {}, containers: ['web|always'], code: 0, why: '', looks: 2, started: null, clock: [23, 50, 0], ...o });
const script = (cmd) => { const m = /echo ([A-Za-z0-9+/=]+) \| base64 -d \| \$S sh/.exec(cmd); return m ? Buffer.from(m[1], 'base64').toString() : cmd; };
SR.readOnServer = async (row, cmd) => {
  const s = srv[row.id], t = script(cmd);
  if (!s.up) throw new Error('connect ECONNREFUSED');
  const out = (x) => ({ code: 0, stdout: x, stderr: '', out: x });
  if (t.includes('run.sh') && t.includes('mkdir')) {
    log.push(`start ${row.id}`); const body = Buffer.from(/echo ([A-Za-z0-9+/=]{200,}) \| base64 -d > /.exec(t)[1], 'base64').toString();
    s.started = { looks: 0, security: /Ss\]ecurity/.test(body), docker: !/grep -vE/.test(body) }; if (s.noStart) return out('sudo: a password is required'); return out('@@started\n');
  }
  if (t.includes('@@missing')) {
    const from = Number(/tail -c \+(\d+)/.exec(t)[1]) - 1, st = s.started; if (!st) return out('@@missing\n@@end\n');
    st.looks++; if (s.onLook) s.onLook(st.looks);
    const text = 'line1\nline2\n', done = st.looks > s.looks && !s.silent; if (done && !st.applied) { st.applied = true; Object.assign(s, s.after); }
    return out([...(done || s.silent ? [] : ['@@alive']), '@@step', 'Installing the updates', '@@code', done ? String(s.code) : '', '@@why', done ? s.why : '', ...(done ? ['@@gone', 'openssl 1', '@@came', 'openssl 2'] : []), '@@log', Buffer.from(text.slice(from)).toString('base64'), '@@end', ''].join('\n'));
  }
  if (t.startsWith('rm -rf')) { log.push(`clean ${row.id}`); return out(''); }
  if (t.includes('systemctl reboot')) { log.push(`reboot ${row.id}`); s.up = false; setTimeout(() => { if (s.dead) return; s.up = true; s.boot++; s.reboot = false; if (s.afterBoot) Object.assign(s, s.afterBoot); }, 15); return out('@@started\n'); }
  if (t.includes('boot_id')) return out(['@@boot', `b${s.boot} 1`, '@@clock', `${Math.floor(Date.now() / 1000)} ${s.clock.join(' ')}`, ...(s.containers ? ['@@containers', ...s.containers] : ['@@nodocker']), '@@end', ''].join('\n'));
  log.push(`check ${row.id}`);
  return out(['@@os', 'Ubuntu 22.04', '@@mgr', 'apt', '@@refresh', '', '@@list', ...Array.from({ length: s.pending }, (_, i) => `Inst p${i} [1] (2 Ubuntu:22.04/jammy-security [amd64])`), '@@listcode', '0', '@@held', '@@release', '', '@@reboot', s.reboot ? 'yes' : '', '@@end', ''].join('\n'));
};
let sent = []; HM.deliver = async (type, s, subject, text) => { sent.push({ type, subject, text }); return true; };

const app = express();
app.use(express.json());
app.use('/api/os-updates', require('../../server/routes/os-updates'));
for (const id of ['a', 'b', 'c', 'locked']) stmts.insertServer.run(id, 'ssh', `203.0.113.${id.charCodeAt(0)}`, 22, 'deploy', null, null, null, '', `Server ${id}`, 1);
stmts.setServerAccessPass.run('salt:hash', 'locked');
const as = (r) => r.set('Cookie', 'dg_session=payload.sig-osrun-test');
const post = (p, b) => as(request(app).post(`/api/os-updates${p}`).send(b)), get = (p) => as(request(app).get(`/api/os-updates${p}`));
const run = async (items) => { const r = await post('/run', { items, confirm: true }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); await RUN.idle(); return (await get(`/runs/${r.body.id}`)).body; };
const it = (serverId, o = {}) => ({ serverId, what: 'all', docker: false, reboot: 'no', ...o });
const by = (r) => Object.fromEntries(r.items.map(i => [i.serverId, i]));
const did = (re) => log.filter(l => re.test(l));

beforeEach(async () => {
  await RUN.idle(); srv = { a: fresh(), b: fresh(), c: fresh(), locked: fresh() };
  db.prepare('DELETE FROM os_update_runs').run(); db.prepare('DELETE FROM os_update_items').run(); db.prepare('DELETE FROM os_updates').run();
  gate._unlocked.clear(); hold.release('all'); await U.checkMany(['a', 'b', 'c', 'locked']); log = []; sent = [];
});

test('servers are updated one after another; the report has what changed, the log and the new state', async () => {
  for (const id of ['a', 'b']) srv[id].after = { pending: 0 };
  const r = await run([it('b', { what: 'security' }), it('a', { docker: true })]);
  assert.strictEqual(r.status, 'done'); assert.deepStrictEqual(r.items.map(i => [i.serverId, i.status]), [['b', 'done'], ['a', 'done']]);
  assert.deepStrictEqual(log, ['start b', 'clean b', 'check b', 'start a', 'clean a', 'check a'], 'the second starts when the first is finished');
  assert.deepStrictEqual(by(r).b.changes, [{ name: 'openssl', from: '1', to: '2' }]); assert.strictEqual(by(r).b.left, 0);
  assert.deepStrictEqual([srv.b.started.security, srv.b.started.docker, srv.a.started.security, srv.a.started.docker], [true, false, false, true]);
  assert.strictEqual((await get(`/runs/${r.id}/log/b`)).body.log, 'line1\nline2\n', 'each part of the log once');
  assert.strictEqual(sent.length, 1); assert.strictEqual(sent[0].type, 'os_update_run'); assert.match(sent[0].text, /Server b: 1 package updated/);
});

test('the first error stops the queue: the servers after it are not touched', async () => {
  Object.assign(srv.a, { code: 100, why: 'E: Sub-process /usr/bin/dpkg returned an error code (1)' });
  const r = await run([it('a'), it('b'), it('c')]);
  assert.strictEqual(r.status, 'failed'); assert.strictEqual(by(r).a.status, 'failed'); assert.match(by(r).a.error, /Sub-process/);
  assert.strictEqual(by(r).b.status, 'skipped'); assert.strictEqual(by(r).c.status, 'skipped'); assert.deepStrictEqual(did(/start/), ['start a']);
  assert.match(sent[0].text, /Server a: failed - E: Sub-process/); assert.match(sent[0].text, /Server b: not started/);
});

test('reboot: never by itself; "if needed" only when the system asks for it, and the next server waits until it is back', async () => {
  srv.a.after = { reboot: true };
  let r = await run([it('a')]); assert.strictEqual(by(r).a.status, 'done'); assert.strictEqual(by(r).a.rebootNeeded, true); assert.deepStrictEqual(did(/reboot/), []);
  srv.a = fresh({ after: { reboot: true } }); log = [];
  r = await run([it('a', { reboot: 'now' }), it('b', { reboot: 'now' })]);
  assert.deepStrictEqual(did(/reboot/), ['reboot a'], 'b did not need one'); assert.ok(log.indexOf('reboot a') < log.indexOf('start b'));
  assert.strictEqual(by(r).a.rebooted, true); assert.strictEqual(by(r).a.rebootNeeded, false); assert.strictEqual(by(r).b.rebooted, false); assert.strictEqual(r.status, 'done');
});

test('a server that does not come back, and containers that do not start again, are errors with their names', async () => {
  Object.assign(srv.a, { after: { reboot: true }, dead: true });
  let r = await run([it('a', { reboot: 'now' }), it('b')]);
  assert.match(by(r).a.error, /did not come back/); assert.strictEqual(by(r).b.status, 'skipped');
  srv.a = fresh({ after: { reboot: true }, containers: ['web|always', 'db|unless-stopped', 'one-shot|no'], afterBoot: { containers: ['web|always'] } });
  r = await run([it('a', { reboot: 'now' })]);
  assert.strictEqual(by(r).a.status, 'failed'); assert.match(by(r).a.error, /db/); assert.ok(!/one-shot|web/.test(by(r).a.error));
  assert.match(by(r).a.notes.join(' '), /one-shot.*no restart policy/);
});

test('a connection that drops while the package manager works is waited out; one that stays away is an error that says so', async () => {
  srv.a.onLook = (n) => { if (n === 1) { srv.a.up = false; setTimeout(() => { srv.a.up = true; }, 15); } };
  let r = await run([it('a')]); assert.strictEqual(by(r).a.status, 'done'); assert.deepStrictEqual(did(/start/), ['start a']);
  srv.a = fresh({ onLook: () => { srv.a.up = false; } });
  r = await run([it('a')]); assert.strictEqual(by(r).a.status, 'failed'); assert.match(by(r).a.error, /no longer answers.*may still be running/s);
  srv.a = fresh({ silent: true }); r = await run([it('a')]); assert.match(by(r).a.error, /ended without a result/);
  srv.a = fresh({ noStart: true }); r = await run([it('a')]); assert.match(by(r).a.error, /password is required/);
});

test('at a time: the reboot is planned on the server\'s clock, can be cancelled, and is done once', async () => {
  srv.a.after = { reboot: true };
  const r = await run([it('a', { reboot: 'at', time: '04:00' }), it('b', { reboot: 'at', time: '04:00' })]);
  assert.strictEqual(r.status, 'done'); assert.strictEqual(by(r).a.status, 'planned'); assert.ok(Math.abs(by(r).a.rebootAt - Date.now() - (4 * 60 + 10) * 60000) < 5000); assert.strictEqual(by(r).b.status, 'done', 'no reboot is needed there');
  assert.strictEqual((await get('')).body.servers.find(s => s.id === 'a').plannedAt, by(r).a.rebootAt);
  await RUN.tick(); assert.deepStrictEqual(did(/reboot/), []);
  db.prepare('UPDATE os_update_items SET reboot_at = ?').run(Date.now() - 1000); await RUN.tick(); await RUN.tick();
  assert.deepStrictEqual(did(/reboot/), ['reboot a']); assert.strictEqual(by((await get(`/runs/${r.id}`)).body).a.status, 'done'); assert.strictEqual(sent.length, 2);
  srv.a = fresh({ after: { reboot: true } }); log = []; const r2 = await run([it('a', { reboot: 'at', time: '04:00' })]);
  assert.strictEqual((await post('/planned/a/cancel', {})).status, 200); assert.strictEqual((await post('/planned/a/cancel', {})).status, 404);
  db.prepare('UPDATE os_update_items SET reboot_at = ?').run(Date.now() - 1000); await RUN.tick(); assert.deepStrictEqual(did(/reboot/), []);
  assert.strictEqual(by((await get(`/runs/${r2.id}`)).body).a.status, 'done');
});

test('at a time that came while the update still worked: rebooted right after it, not a day later; long past, the next day', async () => {
  const chosen = (min) => () => db.prepare('UPDATE os_update_runs SET created_at = ?').run(Date.now() - min * 60000), at = [it('a', { reboot: 'at', time: '04:00' })];
  srv.a = fresh({ after: { reboot: true }, clock: [4, 1, 0], onLook: chosen(3) });
  let r = await run(at); assert.ok(Math.abs(by(r).a.rebootAt - Date.now() + 60000) < 5000, 'one minute ago'); await RUN.tick(); assert.deepStrictEqual(did(/reboot/), ['reboot a']);
  srv.a = fresh({ after: { reboot: true }, clock: [4, 1, 0] }); r = await run(at); assert.ok(by(r).a.rebootAt > Date.now() + 23 * 3600000, 'chosen after 04:00: the next 04:00');
  srv.a = fresh({ after: { reboot: true }, clock: [6, 0, 0], onLook: chosen(180) }); r = await run(at); assert.ok(by(r).a.rebootAt > Date.now() + 21 * 3600000, 'two hours past the quiet hour');
});

test('a planned reboot that is too late (DockGate was off), or came in with a backup, is not made up for', async () => {
  srv.a.after = { reboot: true }; const plan = () => run([it('a', { reboot: 'at', time: '04:00' })]);
  let r = await plan(); db.prepare('UPDATE os_update_items SET reboot_at = ?').run(Date.now() - 45 * 60000); await RUN.tick();
  assert.deepStrictEqual(did(/reboot/), []); assert.match(by((await get(`/runs/${r.id}`)).body).a.notes.join(' '), /not rebooted.*DockGate was not running/i);
  srv.a = fresh({ after: { reboot: true } }); r = await plan(); db.prepare('UPDATE os_update_items SET reboot_at = ?').run(Date.now() - 1000); hold.pauseAll(); await RUN.tick(); hold.release('all'); await RUN.tick();
  assert.deepStrictEqual(did(/reboot/), []);
});

test('DockGate restarts in the middle: it reads on where it was, starts nothing twice and does not reboot twice', async () => {
  const put = (stage, data, extra = '') => { db.prepare("INSERT INTO os_update_runs (id, created_at, status) VALUES ('old', 1, 'running')").run();
    db.prepare(`INSERT INTO os_update_items (run_id, server_id, name, position, what, docker, reboot, status, stage, data${extra ? ', reboot_sent' : ''}) VALUES ('old', 'a', 'Server a', 0, 'all', 0, 'now', 'running', ?, ?${extra})`).run(stage, JSON.stringify(data));
    db.prepare("INSERT INTO os_update_items (run_id, server_id, name, position, what, docker, reboot, status, stage, data) VALUES ('old', 'b', 'Server b', 1, 'all', 0, 'no', 'waiting', 'waiting', '{}')").run(); };
  const before = { boot: 'b1 1', containers: [{ name: 'web', restarts: true }] };
  srv.a.started = { looks: 0 }; put('installing', { before }); RUN.resume(); await RUN.idle();
  let r = (await get('/runs/old')).body; assert.strictEqual(r.status, 'done'); assert.deepStrictEqual(did(/start/), ['start b']);
  db.prepare('DELETE FROM os_update_runs').run(); db.prepare('DELETE FROM os_update_items').run(); log = [];
  srv.a = fresh({ boot: 2 }); put('rebooting', { before }, `, ${Date.now()}`); RUN.resume(); await RUN.idle();
  r = (await get('/runs/old')).body; assert.strictEqual(by(r).a.rebooted, true); assert.deepStrictEqual(did(/reboot/), []);
  db.prepare('DELETE FROM os_update_runs').run(); db.prepare('DELETE FROM os_update_items').run(); log = [];
  put('installing', { before }); hold.pauseAll(); RUN.resume(); await RUN.idle(); hold.release('all');
  assert.strictEqual((await get('/runs/old')).body.status, 'failed'); assert.deepStrictEqual(log, [], 'a run inside a restored backup is not this DockGate\'s to go on with');
});

test('stop: the server in work is finished, the rest is left alone; only one run at a time', async () => {
  srv.a.looks = 15;
  const r = await post('/run', { items: [it('a'), it('b')], confirm: true });
  assert.strictEqual((await post('/run', { items: [it('c')], confirm: true })).status, 409);
  assert.strictEqual((await get('')).body.run.id, r.body.id);
  assert.strictEqual((await post(`/runs/${r.body.id}/stop`, {})).status, 200); await RUN.idle();
  const x = (await get(`/runs/${r.body.id}`)).body; assert.strictEqual(by(x).a.status, 'done'); assert.strictEqual(by(x).b.status, 'skipped'); assert.strictEqual(x.status, 'stopped');
  assert.strictEqual((await get('')).body.run, null);
});

test('only a reboot: installs nothing, restarts also when the system does not ask for it', async () => {
  const r = await run([it('a', { what: 'none', reboot: 'now' })]);
  assert.deepStrictEqual(did(/start|reboot/), ['reboot a']); assert.strictEqual(by(r).a.status, 'done'); assert.strictEqual(by(r).a.rebooted, true);
});

test('refused: no confirmation, wrong choices, unknown, unchecked and locked servers; a locked server\'s report stays closed', async () => {
  const bad = async (items, status, confirm = true) => { const r = await post('/run', { items, confirm }); assert.strictEqual(r.status, status, JSON.stringify([items, r.body])); };
  await bad([it('a')], 409, false); await bad([], 400); await bad([it('nope')], 400); await bad([it('a'), it('a')], 400); await bad([it('locked')], 423);
  await bad([it('a', { what: 'x' })], 400); await bad([it('a', { reboot: 'x' })], 400); await bad([it('a', { reboot: 'at', time: '25:00' })], 400); await bad([it('a', { what: 'none' })], 400);
  U.forget('b'); await bad([it('b')], 400);
  db.prepare("UPDATE os_updates SET data = json_set(data, '$.security', NULL) WHERE server_id = 'c'").run(); await bad([it('c', { what: 'security' })], 400);
  assert.deepStrictEqual(log, []);
  gate.unlock(gate.keyOf ? 'payload.sig-osrun-test' : '', 'locked');
  db.prepare("INSERT INTO os_update_runs (id, created_at, status) VALUES ('l', 1, 'done')").run(); db.prepare("INSERT INTO os_update_items (run_id, server_id, name, position, what, docker, reboot, status, stage, data, log) VALUES ('l', 'locked', 'Server locked', 0, 'all', 0, 'no', 'done', 'done', '{\"changes\":[{\"name\":\"x\",\"to\":\"1\"}]}', 'secret')").run();
  gate._unlocked.clear(); const x = (await get('/runs/l')).body; assert.deepStrictEqual(x.items[0], { serverId: 'locked', name: 'Server locked', status: 'locked' }); assert.strictEqual((await get('/runs/l/log/locked')).status, 423);
});
