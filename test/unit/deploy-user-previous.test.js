'use strict';
// After a deploy user is created, DockGate offers to lock the admin it connected as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const { previousAdmin } = require('../../server/security/service');

test('deploy user: the previous admin is the old non-root connection user', () => {
  assert.equal(previousAdmin('ubuntu', 'deploy'), 'ubuntu');
  assert.equal(previousAdmin('root', 'deploy'), null, 'root is handled by the root login setting');
  assert.equal(previousAdmin('deploy', 'deploy'), null, 'same user');
  assert.equal(previousAdmin('', 'deploy'), null);
});
