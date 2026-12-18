'use strict';
// Security > Honeypot > Turn on...: when the only thing in the way is SSH on port 22, the window moves SSH first
// (with its warnings), then goes on to the honeypot's own settings. The decisions are pure (window.HoneypotSteps).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

function load() {
  const ctx = { console, escapeHtml: (s) => String(s) }; ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/honeypot-panel.js'), 'utf8'), ctx);
  return ctx.HoneypotSteps;
}
const chk = (over) => [
  { id: 'ssh-moved', ok: true }, { id: 'dockgate-port', ok: true }, { id: 'port-free', ok: true }, { id: 'docker', ok: true }, { id: 'fail2ban', ok: true },
].map(c => ({ ...c, ...(over[c.id] !== undefined ? { ok: over[c.id] } : {}) }));

test('the port step: offered when only the SSH port is in the way; not when something else is too', () => {
  const H = load();
  assert.equal(H.nextStep(chk({})), 'settings');
  assert.equal(H.nextStep(chk({ 'ssh-moved': false, 'dockgate-port': false })), 'port');
  assert.equal(H.nextStep(chk({ 'dockgate-port': false })), 'port');
  assert.equal(H.nextStep(chk({ 'ssh-moved': false, fail2ban: false })), 'blocked', 'fail2ban first: its own tab');
  assert.equal(H.nextStep(chk({ docker: false })), 'blocked');
  assert.equal(H.nextStep(chk({ 'ssh-moved': null })), 'settings', 'not read is not a no');
});

test('the new port: a number from 1024 to 65535, never 22', () => {
  const H = load();
  for (const ok of [2222, 1024, 65535, '2299']) assert.equal(H.portProblem(ok), '', String(ok));
  assert.match(H.portProblem(22), /22/);
  for (const bad of [0, 80, 1023, 65536, 'x', '', 22.5]) assert.ok(H.portProblem(bad), String(bad));
});

test('the never-banned list offers your own address once, without changing what is there', () => {
  const H = load();
  assert.deepEqual(Array.from(H.withYourIp(['203.0.113.7'], '198.51.100.23')), ['203.0.113.7', '198.51.100.23']);
  assert.deepEqual(Array.from(H.withYourIp(['198.51.100.23'], '198.51.100.23')), ['198.51.100.23']);
  assert.deepEqual(Array.from(H.withYourIp(['198.51.100.0/24'], null)), ['198.51.100.0/24']);
});

test('as on a real server: sshd on 22 also makes "Port 22 is free" fail - that is the same port step; another program on 22 is not', () => {
  const H = load();
  const real = chk({ 'ssh-moved': false, 'dockgate-port': false, 'port-free': false });
  real.find(c => c.id === 'port-free').value = 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=9,fd=8))';
  assert.equal(H.nextStep(real), 'port');
  const other = chk({ 'port-free': false });
  other.find(c => c.id === 'port-free').value = 'LISTEN 0 4096 0.0.0.0:22 users:(("gitea",pid=77,fd=3))';
  assert.equal(H.nextStep(other), 'blocked', 'something else on 22: stop it first');
});
