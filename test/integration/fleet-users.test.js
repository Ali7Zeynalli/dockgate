// Integration tests for /api/fleet-users (Servers > Users): users and SSH keys across every remote server.
// The SSH runner is replaced by fake servers: reads answer from a per-server fixture, plans are recorded.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-fleetusers-test-'));

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { utils: sshUtils } = require('ssh2');

const runner = require('../../server/security/runner');
const { stmts } = require('../../server/db');
const P = require('../../server/security/parse');
const gate = require('../../server/auth/server-gate');

// ssh2 sometimes generates an ed25519 key that parsePublicKey rightly rejects - keep the valid ones only
const validPublicKey = (comment) => {
  for (let i = 0; i < 20; i++) { const k = sshUtils.generateKeyPairSync('ed25519', { comment }).public; if (P.parsePublicKey(k)) return k; }
  throw new Error('could not generate a valid test key');
};
const KEY_A = validPublicKey('alice-laptop');
const KEY_B = validPublicKey('bob');

// ---- fake servers: fixtures[id] = sections object, or an Error to throw
let fixtures = {};
const reads = [];
runner.read = async (cfg, script) => {
  reads.push(cfg.id);
  const fx = fixtures[cfg.id];
  if (fx instanceof Error) throw fx;
  if (!script.includes('@@')) { // readKeysScript: one user's authorized_keys
    const u = (/getent passwd (\S+)/.exec(script) || [])[1];
    return ((fx._keys || {})[u] || []).join('\n') + '\n';
  }
  const out = [];
  for (const m of script.matchAll(/echo "?@@([A-Za-z0-9]+)/g)) out.push('@@' + m[1], (fx || {})[m[1]] || '');
  return out.join('\n');
};
const ran = [];
runner.runAndWait = async (cfg, plan) => { ran.push({ id: cfg.id, plan }); return { status: 'done' }; };

const USERS = ({ users = ['deploy', 'alice'], admins = 'deploy', keys = {}, password = true } = {}) => ({
  _keys: keys,
  uid: '0', sshdT: `port 22\npasswordauthentication ${password ? 'yes' : 'no'}`, include: 'Include /etc/ssh/sshd_config.d/*.conf', sshver: 'OpenSSH_9.2p1 Debian-2',
  passwd: ['root:x:0:0:root:/root:/bin/bash', ...users.map((u, i) => `${u}:x:${1000 + i}:${1000 + i}::/home/${u}:/bin/bash`)].join('\n'),
  groups: `sudo:x:27:${admins}`, shadow: ['root:!:', ...users.map(u => `${u}:!:`)].join('\n'), sshd: `passwordauthentication ${password ? 'yes' : 'no'}`,
  keys: ['', ...Object.entries(keys).flatMap(([u, ks]) => [`@@keys ${u}`, ...ks])].join('\n'),
});

const app = express();
app.use(express.json());
app.use('/api/fleet-users', require('../../server/routes/fleet-users'));
// s1, s2: normal; s3: has an access password; s4: unreachable
for (const [id, user] of [['s1', 'deploy'], ['s2', 'deploy'], ['s3', 'deploy'], ['s4', 'deploy']]) stmts.insertServer.run(id, 'ssh', `203.0.113.${id.slice(1)}`, 22, user, null, null, null, '', `Server ${id}`, 0);
stmts.insertServer.run('local', 'local', 'localhost', 22, 'root', null, null, null, '', 'local', 0);
stmts.setServerAccessPass.run('salt:hash', 's3');

const TOKEN = 'payload.sig-fleet-test';
const withSession = (r) => r.set('Cookie', `dg_session=${TOKEN}`);

beforeEach(() => {
  reads.length = 0; ran.length = 0; gate._unlocked.clear();
  fixtures = {
    s1: USERS({ users: ['deploy', 'alice'], keys: { alice: [KEY_A] } }),
    s2: USERS({ users: ['deploy', 'bob'], keys: { bob: [KEY_B] } }),
    s3: USERS({ users: ['deploy'] }),
    s4: new Error('connect ETIMEDOUT 203.0.113.4:22'),
  };
});

const byId = (body) => Object.fromEntries(body.servers.map(s => [s.id, s]));

test('fleet read: every remote server once, users per server; local is not listed', async () => {
  const r = await withSession(request(app).get('/api/fleet-users'));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const s = byId(r.body);
  assert.deepEqual(Object.keys(s).sort(), ['s1', 's2', 's3', 's4']);
  assert.strictEqual(s.s1.status, 'ok');
  assert.strictEqual(s.s1.name, 'Server s1');
  assert.strictEqual(s.s1.connectionUser, 'deploy');
  assert.deepEqual(s.s1.users.map(u => u.name), ['root', 'deploy', 'alice']);
  assert.strictEqual(s.s1.users.find(u => u.name === 'deploy').isConnection, true);
  assert.strictEqual(s.s1.users.find(u => u.name === 'alice').keys[0].fingerprint, P.parsePublicKey(KEY_A).fingerprint);
  assert.deepEqual(s.s2.users.map(u => u.name), ['root', 'deploy', 'bob']);
});

test('fleet read: a server with an access password this session has not unlocked is not read and shows locked', async () => {
  let r = await withSession(request(app).get('/api/fleet-users'));
  assert.strictEqual(byId(r.body).s3.status, 'locked');
  assert.strictEqual(byId(r.body).s3.users, undefined);
  assert.ok(!reads.includes('s3'), 'no read of a locked server');
  gate.unlock(gate.keyOf(TOKEN), 's3');
  reads.length = 0;
  r = await withSession(request(app).get('/api/fleet-users'));
  assert.strictEqual(byId(r.body).s3.status, 'ok', 'unlocked in this session -> read');
  assert.ok(reads.includes('s3'));
  r = await request(app).get('/api/fleet-users'); // another session (no cookie)
  assert.strictEqual(byId(r.body).s3.status, 'locked');
});

test('fleet read: an unreachable server shows its error, the others still answer', async () => {
  const r = await withSession(request(app).get('/api/fleet-users'));
  const s = byId(r.body);
  assert.strictEqual(s.s4.status, 'error');
  assert.match(s.s4.error, /ETIMEDOUT/);
  assert.strictEqual(s.s1.status, 'ok');
  assert.strictEqual(s.s2.status, 'ok');
});

test('mapLimit: keeps order, never more than the limit in flight', async () => {
  const fleet = require('../../server/security/fleet-users');
  let inFlight = 0, peak = 0;
  const out = await fleet.mapLimit([5, 1, 4, 2, 3, 0], 2, async (n) => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise(r => setTimeout(r, n * 3));
    inFlight--; return n * 10;
  });
  assert.deepEqual(out, [50, 10, 40, 20, 30, 0]);
  assert.ok(peak <= 2, `peak ${peak}`);
});

// ---------------------------------------------------------------- task 2: keys across servers
// s2 connects with a key whose public half is CONN (DockGate's connection key there)
const connPair = (() => { for (let i = 0; i < 20; i++) { const k = sshUtils.generateKeyPairSync('ed25519', { comment: 'dockgate' }); if (P.parsePublicKey(k.public)) return k; } throw new Error('no key'); })();
const CONN = connPair.public;
{
  const paths = require('../../server/paths');
  paths.ensureKeysDir();
  fs.writeFileSync(path.join(paths.SSH_KEYS_DIR, 's2-conn'), connPair.private, { mode: 0o600 });
  stmts.setServerConnection.run('deploy', 's2-conn', 's2');
}
const fpOf = (k) => P.parsePublicKey(k).fingerprint;
const audits = (server, action) => stmts.getUserAuditSince.all(server, '1970-01-01 00:00:00').filter(a => a.action === action).map(a => JSON.parse(a.details || '{}'));
const post = (p, body) => withSession(request(app).post(`/api/fleet-users${p}`).send(body));
const resultOf = (body, id, user) => body.results.find(x => x.serverId === id && (!user || x.user === user));

test('fleet key add: added, already there, user missing, locked, unreachable - one audit per server written to', async () => {
  let r = await post('/keys/add', { publicKey: KEY_A, user: 'alice', serverIds: ['s1', 's2', 's3', 's4'], confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.fingerprint, fpOf(KEY_A));
  assert.strictEqual(resultOf(r.body, 's1').status, 'already');
  assert.strictEqual(resultOf(r.body, 's2').status, 'skipped');
  assert.match(resultOf(r.body, 's2').message, /no user alice/);
  assert.strictEqual(resultOf(r.body, 's3').status, 'locked');
  assert.strictEqual(resultOf(r.body, 's4').status, 'error');
  assert.strictEqual(ran.length, 0, 'nothing written');

  const before = { s1: audits('s1', 'user-key-add').length, s2: audits('s2', 'user-key-add').length };
  r = await post('/keys/add', { publicKey: KEY_A, user: null, serverIds: ['s1', 's2'], confirm: true }); // each server's connection user
  assert.deepEqual(r.body.results.map(x => [x.serverId, x.user, x.status]), [['s1', 'deploy', 'added'], ['s2', 'deploy', 'added']]);
  assert.deepEqual(ran.map(x => x.id), ['s1', 's2']);
  assert.ok(ran.every(x => x.plan.steps[0].cmd.includes(`grep -qF ${P.parsePublicKey(KEY_A).b64} old`)), 'the key is installed (addKeysPlan)');
  assert.strictEqual(audits('s1', 'user-key-add').length, before.s1 + 1);
  assert.strictEqual(audits('s2', 'user-key-add').length, before.s2 + 1);
  assert.strictEqual(audits('s1', 'user-key-add').at(-1).name, 'deploy', 'the users watcher matches on details.name');
});

test('fleet key add: confirmation, a valid key, servers and a valid user are required', async () => {
  assert.strictEqual((await post('/keys/add', { publicKey: KEY_A, serverIds: ['s1'] })).status, 409);
  assert.strictEqual((await post('/keys/add', { publicKey: 'ssh-ed25519 nope', serverIds: ['s1'], confirm: true })).status, 400);
  assert.strictEqual((await post('/keys/add', { publicKey: KEY_A, serverIds: [], confirm: true })).status, 400);
  assert.strictEqual((await post('/keys/add', { publicKey: KEY_A, user: 'a b', serverIds: ['s1'], confirm: true })).status, 400);
  // an empty name must not silently mean "the user DockGate connects as" (often an admin): only null / absent does
  for (const user of ['', '   ']) {
    const r = await post('/keys/add', { publicKey: KEY_A, user, serverIds: ['s1'], confirm: true });
    assert.strictEqual(r.status, 400, `user ${JSON.stringify(user)}: ${JSON.stringify(r.body)}`);
  }
  assert.strictEqual(ran.length, 0);
});

test('fleet key find: by fingerprint or pasted key; two users on one server are two entries; guards pre-computed', async () => {
  fixtures.s1 = USERS({ users: ['deploy', 'alice'], keys: { alice: [KEY_A, CONN], deploy: [KEY_A] } });
  fixtures.s2 = USERS({ users: ['deploy', 'bob'], keys: { deploy: [CONN], bob: [KEY_A] } });
  let r = await post('/keys/find', { key: fpOf(KEY_A) });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.found.map(f => `${f.serverId}:${f.user}:${f.refused}`).sort(), ['s1:alice:null', 's1:deploy:null', 's2:bob:null']);
  assert.deepEqual((await post('/keys/find', { key: KEY_A })).body.found.length, 3, 'a pasted public key finds the same');
  r = await post('/keys/find', { key: CONN });
  const conn = Object.fromEntries(r.body.found.map(f => [`${f.serverId}:${f.user}`, f.refused]));
  assert.match(conn['s2:deploy'], /DockGate uses this key to connect/);
  assert.strictEqual(conn['s1:alice'], null, 'on s1 the same key is a normal key');
  assert.deepEqual(Object.fromEntries(r.body.servers.map(s => [s.id, s.status])), { s1: 'ok', s2: 'ok', s3: 'locked', s4: 'error' });
  fixtures.s1 = USERS({ users: ['deploy', 'alice'], keys: { alice: [KEY_B] }, password: false });
  r = await post('/keys/find', { key: KEY_B });
  assert.match(r.body.found[0].refused, /Password login is off and this is the last key/);
  assert.strictEqual((await post('/keys/find', { key: 'SHA256:short' })).status, 400);
});

test('fleet key remove: refused where it is DockGate\'s connection key, removed elsewhere; audit and generated key record', async () => {
  fixtures.s1 = USERS({ users: ['deploy', 'alice'], keys: { alice: [CONN, KEY_B], deploy: [CONN] } });
  fixtures.s2 = USERS({ users: ['deploy', 'bob'], keys: { deploy: [CONN], bob: [KEY_B] } });
  stmts.insertGeneratedKey.run('s1', 'alice', fpOf(CONN), 's1-alice-gen');
  const before = { s1: audits('s1', 'user-key-remove').length, s2: audits('s2', 'user-key-remove').length };
  const targets = [{ serverId: 's1', user: 'alice' }, { serverId: 's1', user: 'deploy' }, { serverId: 's2', user: 'deploy' }, { serverId: 's3', user: 'deploy' }];
  assert.strictEqual((await post('/keys/remove', { fingerprint: fpOf(CONN), targets })).status, 409, 'needs confirmation');
  const r = await post('/keys/remove', { fingerprint: fpOf(CONN), targets, confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(resultOf(r.body, 's1', 'alice').status, 'removed');
  assert.strictEqual(resultOf(r.body, 's1', 'deploy').status, 'removed', 'two users on one server');
  assert.strictEqual(resultOf(r.body, 's2', 'deploy').status, 'refused');
  assert.match(resultOf(r.body, 's2', 'deploy').message, /DockGate uses this key to connect/);
  assert.strictEqual(resultOf(r.body, 's3', 'deploy').status, 'locked');
  assert.deepEqual(ran.map(x => x.id), ['s1', 's1'], 'written only where removed');
  const written = Buffer.from(/echo (\S+) \| base64 -d > new/.exec(ran[0].plan.steps[0].cmd)[1], 'base64').toString();
  assert.ok(!written.includes(P.parsePublicKey(CONN).b64) && written.includes(P.parsePublicKey(KEY_B).b64), 'only that key goes');
  assert.strictEqual(audits('s1', 'user-key-remove').length, before.s1 + 2);
  assert.strictEqual(audits('s2', 'user-key-remove').length, before.s2);
  assert.strictEqual(stmts.getGeneratedKey.get('s1', 'alice', fpOf(CONN)), undefined, 'generated key record dropped');
});

test('fleet key remove: the last key with password login off is refused per server', async () => {
  fixtures.s1 = USERS({ users: ['deploy', 'alice'], keys: { alice: [KEY_B] }, password: false });
  const r = await post('/keys/remove', { fingerprint: fpOf(KEY_B), targets: [{ serverId: 's1', user: 'alice' }, { serverId: 's2', user: 'bob' }], confirm: true });
  assert.strictEqual(resultOf(r.body, 's1').status, 'refused');
  assert.match(resultOf(r.body, 's1').message, /last key/);
  assert.strictEqual(resultOf(r.body, 's2').status, 'removed');
  assert.strictEqual((await post('/keys/remove', { fingerprint: 'nope', targets: [{ serverId: 's1', user: 'alice' }], confirm: true })).status, 400);
  assert.strictEqual((await post('/keys/remove', { fingerprint: fpOf(KEY_B), targets: [{ serverId: 's1' }], confirm: true })).status, 400, 'a target without a user');
});

test('fleet key: a user name DockGate cannot use (e.g. host$) is refused in find and fails only its own target in remove', async () => {
  fixtures.s1 = USERS({ users: ['deploy', 'host$'], keys: { 'host$': [KEY_A] } });
  fixtures.s2 = USERS({ users: ['deploy', 'bob'], keys: { bob: [KEY_A] } });
  const f = await post('/keys/find', { key: KEY_A });
  const odd = f.body.found.find(x => x.user === 'host$');
  assert.match(odd.refused, /cannot change a user named host\$/);
  const r = await post('/keys/remove', { fingerprint: fpOf(KEY_A), targets: [{ serverId: 's1', user: 'host$' }, { serverId: 's2', user: 'bob' }], confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(resultOf(r.body, 's1').status, 'refused');
  assert.strictEqual(resultOf(r.body, 's2').status, 'removed', 'the other place is not held back');
  assert.deepEqual(ran.map(x => x.id), ['s2'], 'nothing run for the odd name');
});

test('fleet key add: a connection user name that is not a plain user name never reaches a command', async () => {
  fixtures.s1 = USERS({ users: ['x;id', 'alice'] });
  stmts.setServerConnection.run('x;id', null, 's1');
  try {
    const r = await post('/keys/add', { publicKey: KEY_B, user: null, serverIds: ['s1'], confirm: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(resultOf(r.body, 's1').status, 'refused');
    assert.match(resultOf(r.body, 's1').message, /cannot change a user named x;id/);
    assert.strictEqual(ran.length, 0, 'no plan run');
  } finally { stmts.setServerConnection.run('deploy', null, 's1'); }
});

test('fleet key remove: the same place sent twice is removed once, without a false failure', async () => {
  fixtures.s2 = USERS({ users: ['deploy', 'bob'], keys: { bob: [KEY_B] } });
  const r = await post('/keys/remove', { fingerprint: fpOf(KEY_B), targets: [{ serverId: 's2', user: 'bob' }, { serverId: 's2', user: 'bob' }], confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.results.map(x => `${x.serverId}:${x.user}:${x.status}`), ['s2:bob:removed']);
  assert.strictEqual(ran.length, 1);
});
