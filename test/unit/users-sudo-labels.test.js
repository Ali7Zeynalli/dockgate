'use strict';
// Users & keys: the Role cell and the Edit dialog say what sudo a user has and where it comes from.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

function load() {
  const ctx = { console, escapeHtml: (s) => String(s) };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/server-security.js'), 'utf8') +
    '\n;this.sudoRoleText = sudoRoleText; this.sudoSourceText = sudoSourceText; this.sshLoginText = sshLoginText;', ctx);
  return ctx;
}

test('users: role text says how much sudo a user has', () => {
  const { sudoRoleText } = load();
  assert.equal(sudoRoleText({ uid: 0, sudo: true }), 'root');
  assert.equal(sudoRoleText({ uid: 1000, sudo: true, sudoMode: 'nopasswd' }), 'Admin (sudo, no password)');
  assert.equal(sudoRoleText({ uid: 1000, sudo: true, sudoMode: 'password' }), 'Admin (sudo)');
  assert.equal(sudoRoleText({ uid: 1000, sudo: true, sudoMode: null }), 'Admin (sudo)', 'sudo -l not available');
  assert.equal(sudoRoleText({ uid: 1000, sudo: true, sudoMode: 'limited' }), 'Limited sudo');
  assert.equal(sudoRoleText({ uid: 1000, sudo: false, sudoMode: null }), 'Standard');
});

test('users: each sudo source has a short name', () => {
  const { sudoSourceText } = load();
  assert.equal(sudoSourceText({ kind: 'group', group: 'sudo' }), 'group sudo');
  assert.equal(sudoSourceText({ kind: 'file', path: '/etc/sudoers.d/90-cloud-init-users' }), 'cloud-init');
  assert.equal(sudoSourceText({ kind: 'file', path: '/etc/sudoers.d/50-lim' }), '50-lim');
  assert.equal(sudoSourceText({ kind: 'sudoers', path: '/etc/sudoers' }), '/etc/sudoers');
  assert.equal(sudoSourceText({ kind: 'dockgate' }), 'DockGate');
});

test('users: SSH login text says what applies and marks a user rule', () => {
  const { sshLoginText } = load();
  assert.equal(sshLoginText({ sshLogin: 'blocked', sshRule: 'blocked' }), 'Blocked (rule)');
  assert.equal(sshLoginText({ sshLogin: 'keys', sshRule: null }), 'Keys only');
  assert.equal(sshLoginText({ sshLogin: 'password', sshRule: 'password' }), 'Keys and password (rule)');
  assert.equal(sshLoginText({ sshLogin: 'password', sshRule: null }), 'Keys and password');
});
