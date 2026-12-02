'use strict';
// Users & keys: the Role cell and the Edit dialog say what sudo a user has and where it comes from.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

function load() {
  const ctx = { console, escapeHtml: (s) => String(s) };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/server-security.js'), 'utf8') +
    '\n;this.sudoRoleText = sudoRoleText; this.sudoSourceText = sudoSourceText; this.sshLoginText = sshLoginText; this.accountNotes = accountNotes; this.sinceText = sinceText; this.loginResultText = loginResultText; this.keyBadges = keyBadges; this.roleOf = roleOf; this.roleSwitches = roleSwitches; this.roleSudoNote = roleSudoNote;', ctx);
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

test('users: account notes - access until a date and when the password expires', () => {
  const ctx = load(); const accountNotes = (...a) => [...ctx.accountNotes(...a)]; // array from the vm realm
  const today = 20788; // 2026-12-01
  // expiresDay = first day WITHOUT access (shadow); the last day with access is the day before
  assert.deepEqual(accountNotes({ expiresDay: 20819, passwordMaxDays: 90, passwordChangedDay: 20703 }, today), ['access until 2026-12-31 (30 days)', 'password expires in 5 days']);
  assert.deepEqual(accountNotes({ passwordMaxDays: 90, passwordChangedDay: 20698 }, today), ['password expires today'], 'still valid on its last day');
  assert.deepEqual(accountNotes({ passwordMaxDays: 30, passwordChangedDay: 20700 }, today), ['password expired']);
  assert.deepEqual(accountNotes({ passwordMaxDays: 90, passwordChangedDay: 0 }, today), ['password must be changed at the next login'], 'chage -d 0');
  assert.deepEqual(accountNotes({}, today), []);
});

test('users: role text for the services level and custom sudo', () => {
  const { sudoRoleText } = load();
  assert.equal(sudoRoleText({ uid: 1000, sudo: true, sudoMode: 'limited', sudoLevel: 'services' }), 'Services only');
  assert.equal(sudoRoleText({ uid: 1000, sudo: true, sudoMode: 'limited', sudoLevel: 'other' }), 'Custom sudo');
  assert.equal(sudoRoleText({ uid: 1000, sudo: true, sudoMode: 'password', sudoLevel: 'password' }), 'Admin (sudo)');
});

test('users: how long a session is open, and what a login event means', () => {
  const { sinceText, loginResultText } = load();
  assert.equal(sinceText(45), '45 s');
  assert.equal(sinceText(600), '10 min');
  assert.equal(sinceText(3 * 3600 + 300), '3 h 5 min');
  assert.equal(sinceText(2 * 86400 + 4 * 3600), '2 d 4 h');
  assert.equal(loginResultText({ kind: 'accepted', method: 'publickey' }), 'Logged in with a key');
  assert.equal(loginResultText({ kind: 'accepted', method: 'password' }), 'Logged in with a password');
  assert.equal(loginResultText({ kind: 'accepted', method: 'keyboard-interactive' }), 'Logged in with a password');
  assert.equal(loginResultText({ kind: 'failed', method: 'password' }), 'Wrong password');
  assert.equal(loginResultText({ kind: 'failed', method: 'publickey' }), 'Key refused');
  assert.equal(loginResultText({ kind: 'invalid', method: null }), 'Refused (not allowed or unknown user)', 'sshd says "invalid user" for blocked users too');
});

test('keys: badges for source, end date, forwarding and weak keys', () => {
  const ctx = load(); const keyBadges = (...a) => [...ctx.keyBadges(...a)];
  const today = 20788; // 2026-12-01
  assert.deepEqual(keyBadges({ opts: { from: ['203.0.113.0/24'], expiryTime: '20990201', noForwarding: true }, weak: 'RSA 1024 bits' }, today),
    ['from 203.0.113.0/24', 'until 2099-01-31', 'no forwarding', 'weak: RSA 1024 bits']);
  assert.deepEqual(keyBadges({ opts: { from: null, expiryTime: '20200101', noForwarding: false }, weak: null }, today), ['expired 2019-12-31']);
  assert.deepEqual(keyBadges({ opts: { from: null, expiryTime: '202612020930', noForwarding: false } }, today), ['until 2026-12-01'], 'with a time: the day before');
  assert.deepEqual(keyBadges({}, today), []);
});

test('users: SFTP-only login text', () => {
  const { sshLoginText } = load();
  assert.equal(sshLoginText({ sshLogin: 'sftp', sshRule: 'sftp' }), 'SFTP only (rule)');
});

test('roles: a user\'s rights read as Admin, Developer, Logs reader, SFTP only or Custom', () => {
  const { roleOf } = load();
  const u = (x) => ({ uid: 1000, sudoLevel: 'none', docker: false, logs: false, sshRule: null, ...x });
  assert.equal(roleOf(u({ sudoLevel: 'nopasswd', docker: true, logs: true })), 'admin');
  assert.equal(roleOf(u({ docker: true, logs: true })), 'developer');
  assert.equal(roleOf(u({ logs: true })), 'logs');
  assert.equal(roleOf(u({ sshRule: 'sftp' })), 'sftp');
  assert.equal(roleOf(u({ sudoLevel: 'password', docker: true, logs: true })), 'custom');
  assert.equal(roleOf(u({ docker: true, logs: true, sshRule: 'sftp' })), 'custom', 'SFTP with docker is not a preset');
  assert.equal(roleOf(u({ sudoLevel: 'nopasswd', docker: true, logs: true, sshRule: 'keys' })), 'admin', 'a keys-only rule keeps the role');
  assert.equal(roleOf({ uid: 0 }), null);
});

test('add user: a role fills the Sudo / Docker switches (and locks them); Custom leaves them to you', () => {
  const { roleSwitches } = load();
  assert.deepEqual({ ...roleSwitches('admin') }, { sudo: true, docker: true });
  assert.deepEqual({ ...roleSwitches('developer') }, { sudo: false, docker: true });
  assert.deepEqual({ ...roleSwitches('logs') }, { sudo: false, docker: false });
  assert.deepEqual({ ...roleSwitches('sftp') }, { sudo: false, docker: false });
  assert.equal(roleSwitches('custom'), null);
  assert.equal(roleSwitches('nope'), null);
});

test('edit: a role on a user whose sudo comes from /etc/sudoers says that sudo stays', () => {
  const { roleSudoNote } = load();
  const fromSudoers = { name: 'bob', uid: 1001, sudo: true, sudoLevel: 'password', sudoSources: [{ kind: 'sudoers', path: '/etc/sudoers' }] };
  assert.match(roleSudoNote(fromSudoers, 'developer'), /bob keeps full sudo.*\/etc\/sudoers.*visudo/);
  assert.match(roleSudoNote(fromSudoers, 'admin'), /keeps/, 'admin wants nopasswd, the sudoers line asks for a password');
  assert.equal(roleSudoNote({ ...fromSudoers, sudoLevel: 'nopasswd' }, 'admin'), null, 'already what the role wants');
  assert.equal(roleSudoNote(fromSudoers, 'custom'), null);
  assert.equal(roleSudoNote({ ...fromSudoers, sudoSources: [{ kind: 'group', group: 'sudo' }] }, 'developer'), null, 'DockGate can change group sudo');
  assert.equal(roleSudoNote({ name: 'eve', uid: 1002, sudo: false, sudoLevel: 'none', sudoSources: [] }, 'logs'), null);
});
