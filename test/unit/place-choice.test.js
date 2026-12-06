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

test('files live: an SSH server - On the server (default, its folder named) or In DockGate (copied to the server before each deploy)', () => {
  const { view } = load();
  const v = view({ remote: true, default: 'server', server: { available: true, folder: '~/.dockgate/projects' }, dockgate: { available: true } }, 'api');
  assert.equal(v.choice, true); assert.equal(v.selected, 'server'); assert.equal(v.remote, true);
  const s = Array.from(v.options).find(o => o.value === 'server');
  assert.match(s.label, /~\/\.dockgate\/projects\/api/);
  const d = Array.from(v.options).find(o => o.value === 'dockgate');
  assert.equal(d.disabled, false); assert.match(d.help, /copies them to the server before every deploy/);
});

test('files live: an SSH server request part - the place only (the form\'s server folder field gives the folder)', () => {
  const { remoteTarget } = load();
  assert.deepEqual({ ...remoteTarget('dockgate') }, { place: 'dockgate' });
  assert.deepEqual({ ...remoteTarget('server') }, { place: 'server' });
});

test('files live: the request part - the chosen place, a folder only when it differs from the default', () => {
  const { target } = load();
  assert.deepEqual({ ...target('server', '', '/opt/stacks', 'shop') }, { place: 'server' });
  assert.deepEqual({ ...target('server', '/opt/stacks/apps/shop', '/opt/stacks', 'shop') }, { place: 'server', folder: '/opt/stacks/apps/shop' });
  assert.deepEqual({ ...target('server', '/opt/stacks/shop', '/opt/stacks', 'shop') }, { place: 'server' });
  assert.deepEqual({ ...target('dockgate', '/x', '/opt/stacks', 'shop') }, { place: 'dockgate' });
});

test('files live: drawn again for a new name, the choice already made stays selected', () => {
  const { view } = load();
  const v = view({ remote: false, default: 'server', server: { available: true, folder: '/opt/stacks' }, dockgate: { available: true } }, 'shop2', 'dockgate');
  assert.equal(v.selected, 'dockgate');
  assert.match(Array.from(v.options).find(o => o.value === 'server').label, /\/opt\/stacks\/shop2/);
  const r = view({ remote: true, default: 'server', server: { available: true, folder: '~/.dockgate/projects' }, dockgate: { available: true } }, 'x', 'dockgate');
  assert.equal(r.selected, 'dockgate');
});

test('files live: an SSH server - In DockGate says plainly that the server then has no Git', () => {
  const { view } = load();
  const v = view({ remote: true, default: 'server', server: { available: true, folder: '~/.dockgate/projects', git: true }, dockgate: { available: true } }, 'api', undefined, { git: true });
  const d = Array.from(v.options).find(o => o.value === 'dockgate');
  assert.match(d.help, /no Git on the server/i);
});

test('files live: Deploy from Git to an SSH server without git - On the server stays selected and says how to fix it; In DockGate is never chosen for the user', () => {
  const { view } = load();
  const places = { remote: true, default: 'server', server: { available: true, folder: '~/.dockgate/projects', git: false }, dockgate: { available: true } };
  const v = view(places, 'api', undefined, { git: true });
  assert.equal(v.selected, 'server');
  const s = Array.from(v.options).find(o => o.value === 'server');
  assert.match(s.help, /git is not installed on this server/i);
  assert.match(s.help, /install git/i);
  // not a Git flow (a folder, the editor): git on the server does not matter, no warning
  const f = Array.from(view(places, 'api').options).find(o => o.value === 'server');
  assert.doesNotMatch(f.help, /not installed/i);
});
