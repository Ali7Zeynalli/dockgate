'use strict';
// Deploy Phase 2a: the "Files live" choice of every new-project flow (public/js/place-choice.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

function load() {
  const ctx = { console, escapeHtml: (s) => String(s) };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/place-choice.js'), 'utf8'), ctx);
  return ctx.PlaceChoice;
}

test('files live: this host with /opt/stacks - On the server is the default, its folder named; In DockGate warns about bind mounts', () => {
  const { view } = load();
  const v = view({ remote: false, default: 'server', server: { available: true, folder: '/opt/stacks' }, dockgate: { available: true } }, 'shop');
  assert.equal(v.choice, true); assert.equal(v.selected, 'server');
  const s = Array.from(v.options).find(o => o.value === 'server');
  assert.equal(s.disabled, false); assert.match(s.label, /\/opt\/stacks\/shop/);
  const d = Array.from(v.options).find(o => o.value === 'dockgate');
  assert.match(d.help, /\.\/data/);
});

test('files live: this host without /opt/stacks - On the server is offered but off, with the reason; In DockGate is selected', () => {
  const { view } = load();
  const v = view({ remote: false, default: 'dockgate', server: { available: false, folder: '/opt/stacks', reason: 'add - /opt/stacks:/opt/stacks' }, dockgate: { available: true } }, 'shop');
  assert.equal(v.selected, 'dockgate');
  const s = Array.from(v.options).find(o => o.value === 'server');
  assert.equal(s.disabled, true); assert.match(s.help, /\/opt\/stacks:\/opt\/stacks/);
});

test('files live: an SSH server - no choice to make, the note says the files live on the server', () => {
  const { view } = load();
  const v = view({ remote: true, default: 'server', server: { available: true, folder: '~/.dockgate/projects' }, dockgate: { available: false, reason: 'later' } }, 'api');
  assert.equal(v.choice, false); assert.equal(v.selected, 'server');
  assert.match(v.note, /~\/\.dockgate\/projects\/api/);
});

test('files live: the request part - the chosen place, a folder only when it differs from the default', () => {
  const { target } = load();
  assert.deepEqual({ ...target('server', '', '/opt/stacks', 'shop') }, { place: 'server' });
  assert.deepEqual({ ...target('server', '/opt/stacks/apps/shop', '/opt/stacks', 'shop') }, { place: 'server', folder: '/opt/stacks/apps/shop' });
  assert.deepEqual({ ...target('server', '/opt/stacks/shop', '/opt/stacks', 'shop') }, { place: 'server' });
  assert.deepEqual({ ...target('dockgate', '/x', '/opt/stacks', 'shop') }, { place: 'dockgate' });
});
