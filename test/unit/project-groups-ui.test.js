// Deploy > Projects, one row per repository: how the list is put together, what a project's state says, and what a
// delete of the whole project takes (pure functions of public/js/project-groups.js).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../public/js', f), 'utf8');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ctx = { window: {}, escapeHtml: esc, Icons: new Proxy({}, { get: () => '' }) };
vm.createContext(ctx);
vm.runInContext(`${read('ui-kit.js').split('// Row menus (UI.menu)')[0]}\n${read('project-groups.js')}\nwindow.G = ProjectGroups;`, ctx);
const G = ctx.window.G;
const plain = (x) => JSON.parse(JSON.stringify(x));

const g = { id: 'shop', name: 'shop', dir: '/srv/shop', record: true, stacks: ['shop', 'shop-db', 'shop-api'], starts: ['shop', 'shop-db', 'shop-api'] };
const st = (name, running, total, extra = {}) => ({ name, running, total, services: ['web'], group: g, workingDir: `/srv/${name}`, isGit: true, ...extra });
const shop = st('shop', 2, 2, { gitInfo: { branch: 'main', repoUrl: 'https://example.com/r.git' } }), dbs = st('shop-db', 1, 1), api = st('shop-api', 0, 1);
const solo = { name: 'solo', running: 1, total: 1, services: [] };

test('the stacks of a project stand together where the first of them was, in the order of the project', () => {
  const items = G.arrange([solo, api, { ...solo, name: 'zed' }, shop, dbs]);
  assert.deepStrictEqual(plain(items.map(i => (i.group ? [i.group.id, i.stacks.map(s => s.name)] : i.stack.name))), ['solo', ['shop', ['shop', 'shop-db', 'shop-api']], 'zed']);
});

test('one stack left in the list is a plain row; the same name on another server is another project', () => {
  assert.ok(!G.arrange([shop])[0].group);
  const far = [shop, dbs].map(p => ({ ...p, otherServer: { id: 'b', name: 'B' } }));
  assert.equal(G.arrange([shop, dbs, ...far]).filter(i => i.group).length, 2);
});

test('the state counts stacks: a stack runs when all of its containers do', () => {
  assert.deepStrictEqual(plain(G.state([shop, dbs, api])), ['warn', '2 of 3 running']);
  assert.deepStrictEqual(plain(G.state([shop, dbs])), ['ok', '2 of 2 running']);
  assert.deepStrictEqual(plain(G.state([api, st('x', 0, 0)])), ['off', 'stopped']);
  assert.deepStrictEqual(plain(G.state([shop, st('x', 1, 2)])), ['warn', '1 of 2 running']);
  assert.deepStrictEqual(plain(G.state([st('x', 1, 2), api])), ['warn', '0 of 2 running'], 'half a stack runs: not "stopped"');
  assert.deepStrictEqual(plain(G.state([shop, st('x', 0, 0, { onSwarm: true })])), ['ok', '1 of 1 running, 1 on Swarm']);
});

test('the row of a project: opens, its actions, every stack named once; a closed one says so', () => {
  const h = G.rowHtml({ group: g, stacks: [shop, dbs, api] }, { open: false, where: 'Server A' });
  assert.match(h, /data-pg-toggle="shop"[^>]*aria-expanded="false"/); assert.match(h, /data-open-group="shop"/);
  assert.match(h, /3 stacks/); assert.match(h, /2 of 3 running/); assert.match(h, /git, main/);
  assert.match(h, /data-git-update="shop"/); assert.match(h, /data-pg-action="up"/); assert.match(h, /data-pg-action="down"/); assert.match(h, /data-pg-delete="shop"/);
  assert.match(h, /data-gitproj="shop"/);
  assert.match(G.rowHtml({ group: g, stacks: [shop, dbs] }, { open: true, where: '' }), /aria-expanded="true"/);
});

test('a checkout DockGate has no Git record of: no update of the whole project, its stacks have their own', () => {
  const h = G.rowHtml({ group: { ...g, id: '/opt/<crm>', name: '<crm>', record: false, starts: [] }, stacks: [shop, dbs] }, { open: false, where: '' });
  assert.ok(!/data-git-update|data-gitproj/.test(h)); assert.match(h, /&lt;crm&gt;/); assert.ok(!h.includes('<crm>'));
  assert.match(h, /data-pg-action="up"/);
  const button = (stacks) => /data-pg-action="(\w+)"/.exec(G.rowHtml({ group: { ...g, record: false }, stacks }, { open: false, where: '' }))[1];
  assert.equal(button([shop, dbs]), 'restart', 'all of it runs: nothing to start'); assert.equal(button([shop, api]), 'up');
});

test('a project of another server: no actions here, only the way there', () => {
  const o = { id: 'b', name: 'B' }, h = G.rowHtml({ group: g, stacks: [shop, dbs].map(p => ({ ...p, otherServer: o })) }, { open: false, where: 'B' });
  assert.match(h, /data-switch-server="b"/); assert.ok(!/data-pg-action|data-git-update|data-gitproj|data-pg-delete|bulk-/.test(h));
});

test('deleting several: the stack that holds the Git record goes last, whatever was chosen first', () => {
  assert.deepStrictEqual(plain(G.deleteOrder([shop, dbs, solo, api]).map(p => p.name)), ['shop-db', 'solo', 'shop-api', 'shop']);
});

test('what a delete takes: every stack, the folder - and what it never takes', () => {
  const h = G.deleteText(g, [shop, dbs, api]);
  for (const n of ['shop', 'shop-db', 'shop-api']) assert.match(h, new RegExp(`<b>${n}</b>`));
  assert.match(h, /\/srv\/shop/); assert.ok(G.filesGo(g, [shop, dbs, api]));
  assert.ok(!G.filesGo({ ...g, record: false }, [shop, dbs]), 'a checkout made by hand is the user\'s own');
  assert.ok(!G.filesGo(g, [shop, { ...dbs, deploySource: 'adopt' }]), 'an adopted folder is never deleted');
  const mirrored = { ...shop, filesLive: { place: 'dockgate', folder: '/data/compose/shop', serverFolder: '/srv/shop' } };
  assert.match(G.deleteText(g, [mirrored, dbs]), /\/data\/compose\/shop/);
});

test('the tabs: Git, deploys and automation are the project\'s; a stack of it keeps its own', () => {
  const keys = (t) => plain(t.map(([k]) => k));
  assert.deepStrictEqual(keys(G.tabs({ group: g, whole: true, isGit: true })), ['overview', 'git', 'deploys', 'automation', 'settings']);
  assert.deepStrictEqual(keys(G.tabs({ group: g, whole: false, isGit: true })), ['overview', 'services', 'files', 'settings']);
  assert.deepStrictEqual(keys(G.tabs({ group: null, whole: false, isGit: true })), ['overview', 'services', 'files', 'git', 'deploys', 'automation', 'settings']);
  assert.deepStrictEqual(keys(G.tabs({ group: { ...g, record: false }, whole: false, isGit: true })), ['overview', 'services', 'files', 'git', 'deploys', 'automation', 'settings'], 'without a record each stack has its own');
  assert.deepStrictEqual(keys(G.tabs({ group: { ...g, record: false }, whole: true, isGit: true })), ['overview', 'settings']);
});

test('deploys of the stacks in one list: newest first, each once, with its stack', () => {
  const d = (id, at, x = {}) => ({ id, finished_at: at, ...x });
  const whole = d(3, 30, { details: '{"whole":true}' });
  const out = G.mergeDeploys([['shop', [whole, d(1, 10)]], ['shop-db', [whole, d(2, 20)]]], 'shop');
  assert.deepStrictEqual(plain(out.map(x => [x.id, x.stack, x.whole])), [[3, 'shop', true], [2, 'shop-db', false], [1, 'shop', false]]);
});
