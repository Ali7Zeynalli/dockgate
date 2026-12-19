// Settings > Backup in the page: what the import list and its result say (pure functions of public/js/dg-backup.js).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ctx = { window: {}, escapeHtml: esc, formatBytes: (n) => `B${n}`, location: { origin: 'https://panel.example' } };
vm.createContext(ctx);
vm.runInContext(`${fs.readFileSync(path.join(__dirname, '../../public/js/ui-kit.js'), 'utf8').split('// Row menus (UI.menu)')[0]}\n${fs.readFileSync(path.join(__dirname, '../../public/js/dg-backup.js'), 'utf8')}\nwindow.D = DgBackup;`, ctx);
const D = ctx.window.D;

const plan = {
  servers: [{ id: 'a', name: 'A <b>', address: 'root@h:22', state: 'new', newId: 'a', take: true }, { id: 'w', name: 'Web', address: 'root@w:22', state: 'conflict', newId: 'w-2', take: true }, { id: 's', name: 'S', address: 'root@s:22', state: 'same', hereId: 'prod', hereName: 'Prod', take: false }],
  projects: [{ name: 'shop', server: 'A', folder: '/srv/shop', state: 'new', take: true }, { name: 'blog', server: 'S', folder: '/srv/blog', state: 'conflict', canReplace: true, take: false, here: { server: 'Prod', folder: '/opt/blog' } },
    { name: 'db', server: 'S', folder: '/srv/db', state: 'conflict', canReplace: false, take: false, here: { server: "DockGate's own machine", folder: '/app/data/compose/db' } }, { name: 'home', server: 'x', state: 'out', why: 'it runs elsewhere', take: false }],
  registries: [{ name: 'GHCR', address: 'ghcr.io', username: 'other', hereUsername: 'mine', state: 'conflict', take: false }],
  sshKeys: [{ name: 'GitHub', state: 'new', take: true }, { name: 'Old', state: 'same', take: false }], schedules: [{ label: 'Nightly', server: 'A', state: 'new', take: true }], recipes: [], uptime: [], scripts: [],
};

test('the list: names are escaped, each state has its words, conflicts have a choice', () => {
  const h = D.planHtml(plan);
  assert.ok(h.includes('A &lt;b&gt;') && !h.includes('A <b>'));
  assert.match(h, /added as w-2/); assert.match(h, /here already as Prod/);
  assert.match(h, /data-pick="projects" data-key="blog"/); assert.match(h, /Prod[\s\S]*\/opt\/blog/);
  assert.ok(!/<select[^>]*data-key="db"/.test(h), 'a project that can not be replaced has no choice'); assert.match(h, /its containers use/);
  assert.match(h, /it runs elsewhere/); assert.match(h, /data-pick="registries" data-key="ghcr.io"/);
  assert.match(h, /SSH keys[\s\S]*1 new[\s\S]*1 here already/); assert.match(h, /Schedules[\s\S]*turned off/);
});

test('what is sent: only what differs from the default', () => {
  assert.deepEqual({ ...D.choiceOf({ type: 'checkbox', checked: true, value: 'skip' }) }, { value: null });
  assert.deepEqual({ ...D.choiceOf({ type: 'checkbox', checked: false, value: 'skip' }) }, { value: 'skip' });
  assert.deepEqual({ ...D.choiceOf({ type: 'select-one', value: 'backup' }) }, { value: 'backup' });
  assert.deepEqual({ ...D.choiceOf({ type: 'select-one', value: '' }) }, { value: null });
});

test('the count on the button', () => {
  assert.equal(D.takes(plan), 5);
  assert.equal(D.takes({ ...plan, servers: [], projects: [], registries: [], sshKeys: [], schedules: [] }), 0);
});

test('the result: full webhook addresses, warnings, the copy made before', () => {
  const h = D.resultHtml({ added: { servers: 1, projects: 2, schedules: 0 }, webhooks: [{ kind: 'project', name: 'shop', path: '/api/compose/webhook/shop', repo: 'git@github.com:o/shop.git' }], warnings: ['x <y>'], saved: 'dockgate-before-import-1.dgbackup', replaced: '/app/data/backups/replaced-1', unreadable: 2 });
  assert.match(h, /1 server/); assert.match(h, /2 projects/); assert.ok(!/0 schedule/.test(h));
  assert.match(h, /https:\/\/panel\.example\/api\/compose\/webhook\/shop/); assert.match(h, /git@github\.com:o\/shop\.git/);
  assert.match(h, /x &lt;y&gt;/); assert.match(h, /dockgate-before-import-1/); assert.match(h, /replaced-1/); assert.match(h, /2 saved secrets/);
  assert.match(D.resultHtml({ added: { servers: 0 }, webhooks: [], warnings: [] }), /Nothing new/);
});

test('long texts are shown in full: the lists are inside .dgb-lists, whose cells wrap', () => {
  assert.match(D.planHtml(plan), /^<div class="dgb-lists">/);
  assert.match(D.resultHtml({ added: { recipes: 1 }, webhooks: [{ kind: 'recipe', name: 'Deploy', path: '/api/hooks/deploy/x' }], warnings: [] }), /^<div class="dgb-lists">/);
  const css = fs.readFileSync(path.join(__dirname, '../../public/css/components.css'), 'utf8');
  assert.match(css, /\.dgb-lists td \{[^}]*white-space: normal[^}]*max-width: none/);
});

test('after an export: every part with its files and size, the total, and what is not in the file', () => {
  const h = D.contentsHtml({ name: 'b.dgbackup', size: 1000, warnings: ['x <y>'], left: ['2 copies DockGate made before an import or a restore'],
    contents: [{ name: 'db.sqlite', files: 1, bytes: 5000 }, { name: 'ssh-keys', files: 8, bytes: 300 }, { name: 'backups', files: 3, bytes: 900 }, { name: 'other', files: 1, bytes: 1 }] });
  assert.match(h, /Database/); assert.match(h, /ssh-keys[\s\S]*>8</); assert.match(h, /data\/backups/); assert.match(h, /Master key/);
  assert.match(h, /Total[\s\S]*>13</); assert.match(h, /B6201/, 'the sum before it is compressed'); assert.match(h, /B1000/, 'the size of the file');
  assert.match(h, /min-width: ?240px/, 'the sizes fit on a phone');
  assert.match(h, /2 copies DockGate made/); assert.match(h, /x &lt;y&gt;/); assert.match(h, /servers/i);
});

test('the import list says that old copies stay in the file', () => { assert.match(D.planHtml(plan), /Old copies[\s\S]*not brought in/); });
