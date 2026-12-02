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
  const out = [];
  for (const m of script.matchAll(/echo "?@@([A-Za-z0-9]+)/g)) out.push('@@' + m[1], (fx || {})[m[1]] || '');
  return out.join('\n');
};
const ran = [];
runner.runAndWait = async (cfg, plan) => { ran.push({ id: cfg.id, plan }); return { status: 'done' }; };

const USERS = ({ users = ['deploy', 'alice'], admins = 'deploy', keys = {} } = {}) => ({
  uid: '0', sshdT: 'port 22\npasswordauthentication yes', include: 'Include /etc/ssh/sshd_config.d/*.conf', sshver: 'OpenSSH_9.2p1 Debian-2',
  passwd: ['root:x:0:0:root:/root:/bin/bash', ...users.map((u, i) => `${u}:x:${1000 + i}:${1000 + i}::/home/${u}:/bin/bash`)].join('\n'),
  groups: `sudo:x:27:${admins}`, shadow: ['root:!:', ...users.map(u => `${u}:!:`)].join('\n'), sshd: 'passwordauthentication yes',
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
