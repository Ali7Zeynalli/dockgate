'use strict';
// Account alerts: what changed on a server since the last check, leaving out what DockGate itself did.
const test = require('node:test');
const assert = require('node:assert/strict');
const { diffWatch } = require('../../server/security/users-watch');

const ev = (t, extra = {}) => ({ time: t, kind: 'accepted', method: 'publickey', user: 'root', ip: '203.0.113.9', fingerprint: 'SHA256:other', ...extra });

test('watch: the first check only stores the picture', () => {
  const r = diffWatch(null, { bob: ['SHA256:a'] }, { touched: new Set(), rootLogins: [ev(100), ev(200)], lastRootLogin: 0 });
  assert.deepEqual([r.addedUsers, r.keyChanges, r.rootLogins, r.lastRootLogin], [[], [], [], 200]);
});

test('watch: a user added and keys changed outside DockGate are reported', () => {
  const r = diffWatch({ bob: ['SHA256:a'] }, { bob: ['SHA256:b'], eve: [] }, { touched: new Set(), rootLogins: [], lastRootLogin: 0 });
  assert.deepEqual(r.addedUsers, ['eve']);
  assert.deepEqual(r.keyChanges, [{ user: 'bob', added: ['SHA256:b'], removed: ['SHA256:a'] }]);
});

test('watch: what DockGate changed itself is left out', () => {
  const r = diffWatch({ bob: ['SHA256:a'] }, { bob: ['SHA256:b'], deploy: ['SHA256:d'] }, { touched: new Set(['bob', 'deploy']), rootLogins: [], lastRootLogin: 0 });
  assert.deepEqual([r.addedUsers, r.keyChanges], [[], []]);
});

test('watch: a user deleted and re-created with new keys is a key change, not silence', () => {
  const r = diffWatch({ bob: ['SHA256:a'] }, { bob: ['SHA256:z'] }, { touched: new Set(), rootLogins: [], lastRootLogin: 0 });
  assert.deepEqual(r.keyChanges, [{ user: 'bob', added: ['SHA256:z'], removed: ['SHA256:a'] }]);
});

test('watch: root logins after the last one are reported once; DockGate\'s own key and switched-off servers are not', () => {
  const logins = [ev(100), ev(200), ev(200, { ip: '198.51.100.1' }), ev(300, { fingerprint: 'SHA256:dockgate' })];
  const r = diffWatch({}, {}, { touched: new Set(), rootLogins: logins, lastRootLogin: 100, ownFingerprint: 'SHA256:dockgate' });
  assert.deepEqual(r.rootLogins.map(e => [e.time, e.ip]), [[200, '203.0.113.9'], [200, '198.51.100.1']], 'same second twice, both; not the one already seen; not DockGate\'s');
  assert.equal(r.lastRootLogin, 300);
  const again = diffWatch({}, {}, { touched: new Set(), rootLogins: logins, lastRootLogin: r.lastRootLogin, ownFingerprint: 'SHA256:dockgate' });
  assert.deepEqual(again.rootLogins, [], 'never again on the next check');
  const off = diffWatch({}, {}, { touched: new Set(), rootLogins: [ev(500)], lastRootLogin: 0, rootAlertsOff: true });
  assert.deepEqual([off.rootLogins, off.lastRootLogin], [[], 500]);
});

test('watch: only accepted root logins count', () => {
  const r = diffWatch({}, {}, { touched: new Set(), rootLogins: [ev(10, { kind: 'failed' }), ev(11, { user: 'bob' })], lastRootLogin: 0 });
  assert.deepEqual(r.rootLogins, []);
});
