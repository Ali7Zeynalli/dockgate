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
// A complete read as the server prints it: root is always in passwd, @@end closes it (see readWatchScript).
const out = ({ users, root = '', extra = [] }) => {
  const all = 'root' in users ? users : { root: [], ...users };
  return ['@@passwd', ...Object.keys(all).map((u, i) => `${u}:x:${u === 'root' ? 0 : 1000 + i}:${1000 + i}::/home/${u}:/bin/bash`),
    '@@logindefs', 'UID_MIN 1000', ...Object.entries(all).flatMap(([u, ks]) => [`@@keys ${u}`, ...ks]), ...extra, '@@tz', '+0000', '@@root', root, '@@end'].join('\n');
};
const run = async (row, picture, opts = {}) => {
  const sent = [];
  await W.checkServer(row, { read: async () => (typeof picture === 'string' ? picture : out(picture)), deliver: async (type, s, subject, text, body, o) => { sent.push({ type, subject, text, o }); return true; }, now: opts.now || Date.now(), ...opts });
  return sent;
};
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+0000');

test('watch: first look stores only; then added user, key change and root login are alerted', async () => {
  stmts.insertServer.run('w1', 'ssh', '203.0.113.10', 22, 'deploy', null, null, null, '', 'web-1', 1);
  const row = stmts.getServer.get('w1');
  const t0 = Date.now();
  assert.deepEqual(await run(row, { users: { root: [], bob: [KA] }, root: `${iso(t0 - 5000)} h sshd[1]: Accepted password for root from 192.0.2.1 port 1 ssh2` }), [], 'first look: nothing sent');
  const sent = await run(row, { users: { root: [], bob: [KB], eve: [] }, root: [`${iso(t0 - 5000)} h sshd[1]: Accepted password for root from 192.0.2.1 port 1 ssh2`, `${iso(t0 + 1000)} h sshd[2]: Accepted publickey for root from 198.51.100.4 port 2 ssh2: ED25519 ${fp(KA)}`].join('\n') }, { now: t0 + 2000 });
  assert.deepEqual(sent.map(s => s.type).sort(), ['ssh_keys_changed', 'ssh_root_login', 'user_added']);
  const rootMsg = sent.find(s => s.type === 'ssh_root_login').text;
  assert.match(rootMsg, /root logged in over SSH/); assert.match(rootMsg, /198\.51\.100\.4/); assert.doesNotMatch(rootMsg, /192\.0\.2\.1/, 'the login seen on the first look is not repeated');
  assert.ok(sent.find(s => s.type === 'ssh_keys_changed').text.includes(`added: ${fp(KB)}`));
  assert.deepEqual(await run(row, { users: { root: [], bob: [KB], eve: [] } }, { now: t0 + 3000 }), [], 'nothing new, nothing sent');
});

test('watch: changes DockGate made itself (audited) are not alerts', async () => {
  stmts.insertServer.run('w2', 'ssh', '203.0.113.11', 22, 'deploy', null, null, null, '', 'web-2', 1);
  const row = stmts.getServer.get('w2');
  await run(row, { users: { bob: [KA] } });
  logAction({ server: 'w2', resourceType: 'server', resourceId: 'w2', action: 'user-create', details: { name: 'eve' } });
  logAction({ server: 'w2', resourceType: 'server', resourceId: 'w2', action: 'user-key-add', details: { name: 'bob', fingerprint: fp(KB) } });
  assert.deepEqual(await run(row, { users: { bob: [KA, KB], eve: [] } }), []);
});

test('watch: DockGate\'s own root logins are not alerts', async () => {
  stmts.insertServer.run('w3', 'ssh', '203.0.113.12', 22, 'root', null, null, null, '', 'web-3', 1);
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

// ---- phase 5b final review fixes
const newServer = (id, user = 'deploy', extra = {}) => { stmts.insertServer.run(id, 'ssh', '203.0.113.50', 22, user, null, null, null, '', id, 1); return { ...stmts.getServer.get(id), ...extra }; };

test('review6: a read that timed out or could not sudo stores nothing and alerts nothing', async () => {
  const row = newServer('r1');
  await run(row, { users: { bob: [KA], alice: [] } });
  for (const broken of ['timed out', 'sudo: a password is required\n', out({ users: { bob: [KA] } }).replace('@@end', '')]) {
    await assert.rejects(() => W.checkServer(row, { read: async () => broken, deliver: async () => true }), /incomplete/);
  }
  assert.deepEqual(await run(row, { users: { bob: [KA], alice: [] } }), [], 'the next good read finds nothing new');
});

test('review6: a key file that cannot be read keeps the last known keys (no "all removed")', async () => {
  const row = newServer('r2');
  await run(row, { users: { bob: [KA] } });
  assert.deepEqual(await run(row, { users: { bob: [] }, extra: ['@@keyerr bob', ''] }), []);
  assert.deepEqual(await run(row, { users: { bob: [KA] } }), [], 'and nothing when it reads again');
});

test('review6: a forced-command shell key on root is alerted; git hosting keys are not', async () => {
  const row = newServer('r3');
  await run(row, { users: { root: [], git: [] } });
  const sent = await run(row, { users: { root: [`command="/bin/bash" ${KB}`], git: [`command="/opt/gitlab/embedded/service/gitlab-shell/bin/gitlab-shell key-7",no-port-forwarding ${KA}`] } });
  assert.deepEqual(sent.map(s => s.type), ['ssh_keys_changed']);
  assert.match(sent[0].text, /root/);
});

test('review6: overlapping runs do not alert twice; a server with a job running is skipped', async () => {
  const row = newServer('r4');
  await run(row, { users: { bob: [] } });
  const sent = [];
  const opts = { read: async () => { await new Promise(r => setTimeout(r, 30)); return out({ users: { bob: [], eve: [] } }); }, deliver: async (t, s) => { if (s.id === 'r4') sent.push(t); return true; } };
  await Promise.all([W.checkAll(opts), W.checkAll(opts)]);
  assert.deepEqual(sent, ['user_added']);
  const runner = require('../../server/security/runner');
  const orig = runner.runningFor;
  runner.runningFor = (id) => id === 'r4';
  let read = false;
  try { assert.equal(await W.checkServer(row, { read: async () => { read = true; return ''; }, deliver: async () => true }), null); } finally { runner.runningFor = orig; }
  assert.equal(read, false);
});

test('review6: a failed deploy-user wizard is DockGate\'s change, not "added outside"', async () => {
  const row = newServer('r5');
  await run(row, { users: { bob: [] } });
  logAction({ server: 'r5', resourceType: 'server', resourceId: 'r5', action: 'deploy-user-failed', details: { username: 'deploy' } });
  assert.deepEqual(await run(row, { users: { bob: [], deploy: [KA] } }), []);
});

test('review6: another machine behind the same server id starts a new picture', async () => {
  const row = newServer('r6');
  await run(row, { users: { carol: [KA] } });
  assert.deepEqual(await run({ ...row, host: '198.51.100.99' }, { users: { dave: [KB] } }), [], 'host changed: only stored');
  assert.equal(typeof stmts.deleteUsersWatch.run, 'function', 'the server delete route can remove the picture');
});

test('review6: one message per kind, escaped for Telegram HTML, delivered with retry; root logins window and sudo once', async () => {
  const row = newServer('r7');
  const t0 = Date.now();
  await run(row, { users: { bob: [] } }, { now: t0 });
  const sent = await run(row, { users: { bob: [], 'x<y': [], eve: [] } }, { now: t0 + 600000 });
  assert.deepEqual(sent.map(s => s.type), ['user_added']);
  assert.match(sent[0].text, /eve/); assert.match(sent[0].text, /x&lt;y/); assert.doesNotMatch(sent[0].text, /x<y/);
  assert.deepEqual(sent[0].o, { retry: true });
  let script = '';
  await W.checkServer(row, { read: async (s) => { script = s; return out({ users: { bob: [], 'x<y': [], eve: [] } }); }, deliver: async () => true, now: t0 + 1200000 });
  const since = Number(/--since @(\d+)/.exec(script)[1]);
  assert.ok(since <= Math.floor((t0 + 600000) / 1000) - 1800, 'window reaches 30 min before the last look (clock skew)');
  assert.equal((script.match(/\{\{S\}\}/g) || []).length, 1, 'one sudo per look');
  assert.match(script, /if command -v journalctl[^;]*;[^]*then journalctl -q _COMM=sshd _COMM=sshd-session _UID=0 --since @\d+ -o short-iso-precise/, 'journald first');
  assert.match(script, /@@end/);
});

test('review6: a root key connection whose fingerprint is unknown turns root alerts off; notifications off skips the look', async () => {
  const row = newServer('r8', 'root', { key_path: 'missing.pem' });
  const t0 = Date.now();
  await run(row, { users: {} }, { now: t0, ownFingerprint: null });
  const iso = new Date(t0 + 1000).toISOString().replace(/\.\d+Z$/, '+0000');
  assert.deepEqual(await run(row, { users: {}, root: `${iso} h sshd[9]: Accepted publickey for root from 192.0.2.9 port 1 ssh2: ED25519 ${fp(KA)}` }, { now: t0 + 2000, ownFingerprint: null }), []);
  let read = false;
  await W.checkServer({ ...row, notifications_enabled: 0 }, { read: async () => { read = true; return ''; }, deliver: async () => true });
  assert.equal(read, false);
});
