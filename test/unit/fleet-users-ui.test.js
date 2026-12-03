'use strict';
// Servers > Users: the matrix of users across servers (public/js/fleet-users.js), role from server-security.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

function load() {
  const ctx = { console, escapeHtml: (s) => String(s), UI: { pill: (l, t) => `<pill ${l}>${t}</pill>`, btn: (label, attrs = '') => `<button ${attrs}>${label}</button>` } };
  vm.createContext(ctx);
  const src = ['server-security.js', 'fleet-users.js'].map(f => fs.readFileSync(path.join(__dirname, '../../public/js', f), 'utf8')).join('\n;\n');
  vm.runInContext(src + '\n;this.buildUserMatrix = buildUserMatrix; this.fleetResultText = fleetResultText; this.fleetColumnHead = fleetColumnHead; this.fleetServerRows = fleetServerRows; this.pickFleetServer = pickFleetServer;', ctx);
  return ctx;
}

const user = (name, extra = {}) => ({ name, uid: name === 'root' ? 0 : 1000, sudo: false, sudoLevel: 'none', docker: false, logs: false, sshRule: '', locked: false, keys: [], isConnection: false, ...extra });
const SERVERS = [
  { id: 'a', name: 'Alpha', status: 'ok', users: [user('root'), user('deploy', { sudo: true, sudoLevel: 'nopasswd', docker: true, logs: true, isConnection: true, keys: [{}, {}] }), user('zoe', { locked: true })] },
  { id: 'b', name: 'Beta', status: 'ok', users: [user('root'), user('deploy', { docker: true, logs: true }), user('amir', { logs: true })] },
  { id: 'c', name: 'Gamma', status: 'locked' },
  { id: 'd', name: 'Delta', status: 'error', error: 'connect ETIMEDOUT' },
];

test('fleet matrix: one column per server (locked / error kept), users sorted with root first', () => {
  const { buildUserMatrix } = load();
  const m = buildUserMatrix(SERVERS);
  assert.deepEqual(Array.from(m.columns, c => [c.id, c.name, c.status]), [['a', 'Alpha', 'ok'], ['b', 'Beta', 'ok'], ['c', 'Gamma', 'locked'], ['d', 'Delta', 'error']]);
  assert.equal(m.columns[3].error, 'connect ETIMEDOUT');
  assert.deepEqual(Array.from(m.rows, r => r.name), ['root', 'amir', 'deploy', 'zoe']);
});

test('fleet matrix: readable servers come first (unreadable / locked ones would push them off-screen), then by name', () => {
  const { buildUserMatrix } = load();
  const m = buildUserMatrix([SERVERS[3], SERVERS[2], SERVERS[1], SERVERS[0]]);
  assert.deepEqual(Array.from(m.columns, c => c.id), ['a', 'b', 'c', 'd']);
});

test('fleet matrix: a cell has role, lock, key count and DockGate; missing user = null; unread servers have no cell', () => {
  const { buildUserMatrix } = load();
  const rows = Object.fromEntries(buildUserMatrix(SERVERS).rows.map(r => [r.name, r.cells]));
  assert.deepEqual({ ...rows.deploy.a }, { role: 'admin', locked: false, keys: 2, isConnection: true });
  assert.equal(rows.deploy.b.role, 'developer');
  assert.equal(rows.amir.b.role, 'logs');
  assert.equal(rows.amir.a, null, 'amir does not exist on Alpha');
  assert.equal(rows.zoe.a.locked, true);
  assert.equal(rows.root.a.role, null, 'root has no role');
  assert.ok(!('c' in rows.deploy) && !('d' in rows.deploy), 'locked / unreadable servers: unknown, not "missing"');
});

test('fleet results: each status has a short text', () => {
  const { fleetResultText } = load();
  assert.equal(fleetResultText({ status: 'added' }), 'added');
  assert.equal(fleetResultText({ status: 'already' }), 'already there');
  assert.equal(fleetResultText({ status: 'removed' }), 'removed');
  assert.equal(fleetResultText({ status: 'locked' }), 'needs its access password - open the server first');
  assert.equal(fleetResultText({ status: 'skipped', message: 'no user bob on this server' }), 'skipped: no user bob on this server');
  assert.equal(fleetResultText({ status: 'refused', message: 'DockGate uses this key' }), 'refused: DockGate uses this key');
  assert.equal(fleetResultText({ status: 'error', message: 'boom' }), 'failed: boom');
});

test('fleet matrix: a locked server\'s column head opens the server and says why; an unreadable one says so', () => {
  const { fleetColumnHead } = load();
  const locked = fleetColumnHead({ id: 'c', name: 'Gamma', status: 'locked' });
  assert.match(locked, /^Gamma /);
  assert.match(locked, /<button [^>]*data-open="c"/);
  assert.match(locked, /needs its access password/);
  const bad = fleetColumnHead({ id: 'd', name: 'Delta', status: 'error', error: 'x' });
  assert.match(bad, /unreadable/);
  assert.doesNotMatch(bad, /data-open/);
  assert.equal(fleetColumnHead({ id: 'a', name: 'Alpha', status: 'ok' }), 'Alpha');
});

test('one server: its users, root first, with role, lock, keys and the DockGate connection', () => {
  const { fleetServerRows } = load();
  const rows = fleetServerRows(SERVERS[0]);
  assert.equal(rows[0].name, 'root');
  assert.deepEqual(Array.from(rows.map(r => r.name)), ['root', 'deploy', 'zoe']);
  const deploy = rows.find(r => r.name === 'deploy');
  assert.equal(deploy.keys, 2); assert.equal(deploy.isConnection, true); assert.equal(deploy.locked, false);
  assert.equal(rows.find(r => r.name === 'zoe').locked, true);
  assert.equal(fleetServerRows(SERVERS[2]).length, 0, 'a locked server has no rows to show');
});

test('which server opens: the one chosen last when it is still there, else the first readable one', () => {
  const { pickFleetServer } = load();
  assert.equal(pickFleetServer(SERVERS, 'b'), 'b');
  assert.equal(pickFleetServer(SERVERS, 'gone'), 'a');
  assert.equal(pickFleetServer([SERVERS[2], SERVERS[1]], null), 'b', 'a readable server before a locked one');
  assert.equal(pickFleetServer([SERVERS[2]], null), 'c', 'only a locked one: that one (it says what to do)');
  assert.equal(pickFleetServer([], null), null);
});
