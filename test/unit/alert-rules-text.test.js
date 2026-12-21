'use strict';
// Settings > Notifications: every account-alert rule says when it fires.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

test('alerts: account alert rules have their own "when" text', () => {
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/alert-rules-panel.js'), 'utf8') + '\n;this.alertWhen = alertWhen;', ctx);
  assert.match(ctx.alertWhen('ssh_root_login', {}), /logs in as root over SSH/);
  assert.match(ctx.alertWhen('user_added', {}), /user account appears that DockGate did not create/);
  assert.match(ctx.alertWhen('ssh_keys_changed', {}), /authorized_keys changes outside DockGate/);
  assert.match(ctx.alertWhen('os_updates', {}), /daily check of Servers > Updates/);
  assert.match(ctx.alertWhen('os_update_run', {}), /update started in Servers > Updates/);
});
