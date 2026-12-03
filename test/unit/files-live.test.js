'use strict';
// Deploy Phase 2b: the "Files live" texts of the project page and the choice when a server copy was changed by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

function load(extra = {}) {
  const ctx = { console, escapeHtml: (s) => String(s), ...extra };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/files-live.js'), 'utf8'), ctx);
  return ctx;
}

test('driftText: each kind in words', () => {
  const { FilesLive } = load();
  const t = FilesLive.driftText([{ path: 'a.ini', kind: 'changed' }, { path: 'b', kind: 'deleted' }, { path: '.env', kind: 'server-only' }]);
  assert.match(t, /a\.ini: changed on the server/);
  assert.match(t, /b: deleted on the server/);
  assert.match(t, /\.env: the server has its own file with this name/);
});

test('describe: where the files live, per place', () => {
  const { FilesLive } = load();
  assert.match(FilesLive.describe({ place: 'dockgate', remote: true, folder: '/app/data/compose/x', serverFolder: '/srv/x' }), /In DockGate.*copied to \/srv\/x before each deploy/);
  assert.match(FilesLive.describe({ place: 'server', remote: true, folder: '/srv/y' }), /On the server: \/srv\/y/);
  assert.match(FilesLive.describe({ place: 'dockgate', remote: false, folder: '/app/data/compose/z' }), /bind mount/);
});

test('API.post: a 409 with mirrorDrift asks, then sends the request again with the choice', async () => {
  const sent = [];
  const answers = [{ status: 409, body: { error: 'changed by hand', mirrorDrift: [{ path: 'a', kind: 'changed' }] } }, { status: 200, body: { ok: true } }];
  const fetch = async (url, opts) => { sent.push(JSON.parse(opts.body)); const a = answers.shift(); return { ok: a.status < 300, status: a.status, statusText: 'x', json: async () => a.body }; };
  const ctx = { console, fetch, io: () => ({ on() {} }), FilesLive: { askDrift: async (list) => (list[0].path === 'a' ? 'keep' : null) } };
  ctx.window = ctx;
  vm.createContext(ctx);
  const API = vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/api.js'), 'utf8') + '\n;API', ctx);
  const r = await API.post('/compose/x/up', { a: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(sent, [{ a: 1 }, { a: 1, mirror: 'keep' }]);
});

test('canUpdateFromFolder: a folder project on the server yes; one kept in DockGate no (its files change in the Files tab)', () => {
  const { FilesLive } = load();
  assert.equal(FilesLive.canUpdateFromFolder({ deploySource: 'folder', filesLive: { place: 'server', remote: true } }), true);
  assert.equal(FilesLive.canUpdateFromFolder({ deploySource: 'folder', filesLive: { place: 'dockgate', remote: true } }), false);
  assert.equal(FilesLive.canUpdateFromFolder({ deploySource: 'git' }), false);
});

test('2c: the Where column - the server and where the files are, short', () => {
  const { FilesLive } = load();
  assert.equal(FilesLive.whereText({ filesLive: { place: 'server', remote: true } }, 'Server A'), 'Server A · on the server');
  assert.equal(FilesLive.whereText({ filesLive: { place: 'dockgate', remote: true } }, 'Server A'), 'Server A · in DockGate, copied there');
  assert.equal(FilesLive.whereText({ otherServer: { id: 'b', name: 'Server B' }, filesLive: { place: 'server', remote: false } }, 'Server A'), 'Server B · on the host');
  assert.equal(FilesLive.whereText({ filesLive: { place: 'dockgate', remote: false } }, 'This host'), 'This host · in DockGate');
  assert.equal(FilesLive.whereText({}, 'This host'), 'This host');
});
