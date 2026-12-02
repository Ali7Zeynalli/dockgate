'use strict';
// Account alerts end to end: users watcher with a fake server read and a recording deliver.
const os = require('node:os'); const fs = require('node:fs'); const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-watch-test-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { stmts } = require('../../server/db');
const { logAction } = require('../../server/audit');
const P = require('../../server/security/parse');
const plans = require('../../server/security/plans');
const W = require('../../server/security/users-watch');
const { utils } = require('ssh2');

const key = (c) => { for (;;) { const k = utils.generateKeyPairSync('ed25519', { comment: c }).public; if (P.parsePublicKey(k)) return k; } };
const KA = key('a'), KB = key('b');
const fp = (k) => P.parsePublicKey(k).fingerprint;
const out = ({ users, root = '' }) => ['@@passwd', ...Object.keys(users).map((u, i) => `${u}:x:${u === 'root' ? 0 : 1000 + i}:${1000 + i}::/home/${u}:/bin/bash`),
  '@@logindefs', 'UID_MIN 1000', ...Object.entries(users).flatMap(([u, ks]) => [`@@keys ${u}`, ...ks]), '@@root', root, '@@tz', '+0000'].join('\n');
const run = async (row, picture, opts = {}) => {
  const sent = [];
  await W.checkServer(row, { read: async () => out(picture), deliver: async (type, s, subject, text) => { sent.push({ type, subject, text }); return true; }, now: opts.now || Date.now(), ...opts });
  return sent;
};
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+0000');

test('watch: first look stores only; then added user, key change and root login are alerted', async () => {
  stmts.insertServer.run('w1', 'ssh', '203.0.113.10', 22, 'deploy', null, null, null, '', 'web-1', 0);
  const row = stmts.getServer.get('w1');
  const t0 = Date.now();
  assert.deepEqual(await run(row, { users: { root: [], bob: [KA] }, root: `${iso(t0 - 5000)} h sshd[1]: Accepted password for root from 192.0.2.1 port 1 ssh2` }), [], 'first look: nothing sent');
  const sent = await run(row, { users: { root: [], bob: [KB], eve: [] }, root: [`${iso(t0 - 5000)} h sshd[1]: Accepted password for root from 192.0.2.1 port 1 ssh2`, `${iso(t0 + 1000)} h sshd[2]: Accepted publickey for root from 198.51.100.4 port 2 ssh2: ED25519 ${fp(KA)}`].join('\n') }, { now: t0 + 2000 });
  assert.deepEqual(sent.map(s => s.type).sort(), ['ssh_keys_changed', 'ssh_root_login', 'user_added']);
  const rootMsg = sent.find(s => s.type === 'ssh_root_login').text;
  assert.match(rootMsg, /root logged in over SSH/); assert.match(rootMsg, /198\.51\.100\.4/); assert.doesNotMatch(rootMsg, /192\.0\.2\.1/, 'the login seen on the first look is not repeated');
  assert.match(sent.find(s => s.type === 'ssh_keys_changed').text, new RegExp(`added: ${fp(KB).replace(/[+/]/g, '\\$&')}`));
  assert.deepEqual(await run(row, { users: { root: [], bob: [KB], eve: [] } }, { now: t0 + 3000 }), [], 'nothing new, nothing sent');
});

test('watch: changes DockGate made itself (audited) are not alerts', async () => {
  stmts.insertServer.run('w2', 'ssh', '203.0.113.11', 22, 'deploy', null, null, null, '', 'web-2', 0);
  const row = stmts.getServer.get('w2');
  await run(row, { users: { bob: [KA] } });
  logAction({ server: 'w2', resourceType: 'server', resourceId: 'w2', action: 'user-create', details: { name: 'eve' } });
  logAction({ server: 'w2', resourceType: 'server', resourceId: 'w2', action: 'user-key-add', details: { name: 'bob', fingerprint: fp(KB) } });
  assert.deepEqual(await run(row, { users: { bob: [KA, KB], eve: [] } }), []);
});

test('watch: DockGate\'s own root logins are not alerts', async () => {
  stmts.insertServer.run('w3', 'ssh', '203.0.113.12', 22, 'root', null, null, null, '', 'web-3', 0);
  const row = stmts.getServer.get('w3');
  const t0 = Date.now();
  await run(row, { users: { root: [] } });
  const pw = await run(row, { users: { root: [] }, root: `${iso(t0 + 1000)} h sshd[3]: Accepted password for root from 192.0.2.9 port 1 ssh2` }, { now: t0 + 2000 });
  assert.deepEqual(pw, [], 'DockGate logs in as root with a password: root logins cannot be told apart');
  const own = await run({ ...row, key_path: 'x.pem' }, { users: { root: [] }, root: `${iso(t0 + 3000)} h sshd[4]: Accepted publickey for root from 192.0.2.9 port 1 ssh2: ED25519 ${fp(KA)}` }, { now: t0 + 4000, ownFingerprint: fp(KA) });
  assert.deepEqual(own, [], 'DockGate\'s own key');
});

test('watch: the read script reads users, keys and root logins since a time, without sudo -l', () => {
  const s = plans.readWatchScript(1700000000);
  assert.match(s, /echo @@passwd;/);
  assert.match(s, /echo "@@keys \$u"/);
  assert.match(s, /journalctl -q _COMM=sshd _COMM=sshd-session _UID=0 --since @1700000000/);
  assert.match(s, /Accepted \[\^ \]\+ for root from/);
  assert.doesNotMatch(s, /sudo -l/);
  assert.throws(() => plans.readWatchScript('1; rm -rf /'), e => e.statusCode === 400);
});

test('watch: rules are seeded and on', () => {
  for (const t of ['ssh_root_login', 'user_added', 'ssh_keys_changed']) assert.equal(stmts.getRule.get(t).enabled, 1, t);
});
