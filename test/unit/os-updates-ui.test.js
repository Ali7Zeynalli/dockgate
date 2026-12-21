'use strict';
// Servers > Updates (public/js/os-updates.js): what a row says. A server that could not be checked must never look up to date.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');
const js = (f) => fs.readFileSync(path.join(__dirname, '../../public/js', f), 'utf8');
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ctx = { console, escapeHtml, window: { addEventListener() {} }, document: { addEventListener() {} },
  timeAgo: (t) => (typeof t === 'number' && t < 1e11 ? '5m ago' : 'wrong unit') }; // api.js: a number is seconds
vm.createContext(ctx);
vm.runInContext(js('ui-kit.js') + '\n;this.UI = UI;', ctx);
vm.runInContext(js('os-updates.js') + '\n;this.OsUpdates = OsUpdates;', ctx);
const { OsUpdates } = ctx;
const srv = (o) => ({ id: 's1', name: 'web', status: 'ok', pending: 0, security: 0, docker: 0, held: [], reboot: false, rebootWhy: [], release: null, refreshError: null, error: null, checking: false, checkedAt: 1766300000000, okAt: 1766300000000, os: 'Debian 12', manager: 'apt', ...o });
const row = (o) => OsUpdates.cells(srv(o)).join('|');

test('a failed, a locked and a never checked server do not read as up to date', () => {
  const bad = row({ status: 'error', pending: null, security: null, error: 'E: <b>Unmet</b> dependencies' });
  assert.match(bad, /Check failed/); assert.match(bad, /E: &lt;b&gt;Unmet/); assert.ok(!/Up to date|>0</.test(bad), bad);
  const locked = OsUpdates.cells({ id: 's3', name: 'db', status: 'locked' }).join('|');
  assert.match(locked, /access password/); assert.ok(!/Up to date/.test(locked));
  assert.match(row({ status: 'never', pending: null, checkedAt: null }), /Not checked yet/);
  assert.match(row({ status: 'unsupported', pending: null, error: 'No apt, dnf, yum or apk on this system' }), /No apt, dnf/);
});

test('numbers, reboot with its reason, Docker\'s packages, old lists, held packages, a newer release', () => {
  const t = row({ pending: 24, security: 6, docker: 2, reboot: true, rebootWhy: ['new kernel 5.15.0-100-generic (running 5.15.0-92-generic)'], held: ['nginx'], release: '24.04.1 LTS', refreshError: 'W: Failed to fetch' });
  for (const re of [/24/, /6/, /Reboot needed/, /new kernel 5\.15\.0-100/, /Docker/, /old package lists/i, /W: Failed to fetch/, /1 held/, /24\.04\.1 LTS/]) assert.match(t, re);
  assert.match(row({}), /Up to date/); assert.match(row({}), /5m ago/);
  assert.ok(!/Up to date/.test(row({ refreshError: 'sudo: a password is required' })), 'old lists with 0 updates are not "up to date"');
  assert.match(row({ pending: 3, security: null }), /unknown/, 'Alpine publishes no security data');
  assert.match(row({ checking: true }), /Checking/);
});

test('the reason of a failed check wraps instead of being cut off; a row has two buttons at most', () => {
  assert.match(row({ status: 'error', pending: null, error: 'connect ECONNREFUSED' }), /white-space:normal[^>]*>connect ECONNREFUSED/);
  assert.ok((row({ pending: 3 }).match(/<button/g) || []).length <= 2);
});

test('what needs a look comes first; the summary counts it', () => {
  const list = [srv({ id: 'ok', name: 'a' }), srv({ id: 'upd', name: 'b', pending: 3 }), srv({ id: 'err', name: 'c', status: 'error', pending: null }), srv({ id: 'sec', name: 'd', pending: 1, security: 1 }), { id: 'l', name: 'e', status: 'locked' }, srv({ id: 'rb', name: 'f', reboot: true })];
  assert.deepEqual([...OsUpdates.sort(list)].map(s => s.id), ['sec', 'err', 'rb', 'upd', 'l', 'ok']);
  const t = OsUpdates.summary(list).join('|');
  assert.match(t, /2 servers with updates/); assert.match(t, /1 with security/); assert.match(t, /1 needs? a reboot/); assert.match(t, /1 could not be checked/);
});

test('packages: security first, then Docker\'s, then by name; versions escaped', () => {
  const p = (name, o) => ({ name, from: '1', to: '<2>', security: false, docker: false, ...o });
  const html = OsUpdates.packagesHtml([p('zlib'), p('docker-ce', { docker: true }), p('openssl', { security: true }), p('newpkg', { from: null })]);
  assert.ok(html.indexOf('openssl') < html.indexOf('docker-ce') && html.indexOf('docker-ce') < html.indexOf('newpkg') && html.indexOf('newpkg') < html.indexOf('zlib'));
  assert.ok(!html.includes('<2>')); assert.match(html, /new/);
  assert.match(html, /1 → &lt;2&gt;/, 'both versions in one cell: in a narrow window the new one must not be cut off');
});
