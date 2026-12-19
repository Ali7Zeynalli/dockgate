// The "Automatic deploy" card of a stack's page and the words of its deploy list (pure functions of
// public/js/auto-deploy.js): one card says when the project deploys, what is checked and what happens on a failure.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../public/js', f), 'utf8');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ctx = { window: {}, escapeHtml: esc, formatTime: (s) => `T${s}`, location: { origin: 'https://panel.example' } };
vm.createContext(ctx);
vm.runInContext(`${read('ui-kit.js').split('// Row menus (UI.menu)')[0]}\n${read('schedule-picker.js')}\n${read('auto-deploy.js')}\nwindow.A = AutoDeploy;`, ctx);
const A = ctx.window.A;

const none = { project: 'shop', dir: '/srv/shop', stacks: ['shop', 'shop-db'], branch: 'main', recipe: null, others: [], canWhole: true, whole: false, push: false, schedule: null, onlyNew: false, checkUrl: '', back: false, lastCheck: null, oldHook: { project: 'shop' }, syncs: [] };
const on = { ...none, recipe: { id: 7, name: 'Deploy', dir: '/srv/shop', custom: false, git: true, steps: ['update the project from Git and start it'] }, whole: true, push: true, schedule: '*/15 * * * *', onlyNew: true, checkUrl: 'https://shop.example/<x>', back: true };

test('nothing set up: by hand only, one button to turn it on, the older address is named', () => {
  const h = A.cardHtml(none, { isGit: true });
  assert.match(h, /by hand/i); assert.match(h, /data-ad-edit/); assert.match(h, /Turn on/);
  assert.ok(!/data-ad-run/.test(h)); assert.match(h, /data-ad-oldhook/);
});

test('set up: when, what is started, the check, what a failure does - and that data does not go back', () => {
  const h = A.cardHtml(on, { isGit: true });
  assert.match(h, /On every push to <b>main<\/b>/); assert.match(h, /Every 15 minutes/); assert.match(h, /only when there is a new commit/);
  assert.match(h, /shop, shop-db/); assert.match(h, /https:\/\/shop\.example\/&lt;x&gt;/); assert.ok(!h.includes('/<x>'));
  assert.match(h, /version before/); assert.match(h, /data in databases and volumes stays/);
  assert.match(h, /data-ad-run="7"/); assert.match(h, /data-ad-hook="7"/);
});

test('no going back, no check, a failed commit waiting: said in words', () => {
  const h = A.cardHtml({ ...on, push: false, checkUrl: '', back: false, lastCheck: { at: 1, state: 'failed_before', message: 'Commit abc failed here before' } }, { isGit: true });
  assert.ok(!/On every push/.test(h)); assert.match(h, /stays as the failed deploy left it/); assert.match(h, /not checked/i); assert.match(h, /Commit abc failed here before/);
  assert.ok(!/data-ad-hook/.test(h));
});

test('steps of its own are listed and edited in Tasks; an earlier recipe offers the whole project', () => {
  const custom = A.cardHtml({ ...on, recipe: { ...on.recipe, custom: true, steps: ['git pull', 'make <all>'] } }, { isGit: true });
  assert.match(custom, /make &lt;all&gt;/); assert.ok(!/data-ad-whole/.test(custom)); assert.match(custom, /data-ad-tasks/);
  const old = A.cardHtml({ ...on, whole: false }, { isGit: true });
  assert.match(old, /data-ad-whole/);
});

test('a stack without Git: connect it first; a folder DockGate does not know says so', () => {
  const h = A.cardHtml({ ...none, canWhole: false, branch: null, oldHook: null, stacks: ['x'], project: 'x' }, { isGit: false, connect: '<button data-git-connect="x"></button>' });
  assert.match(h, /data-git-connect/);
  assert.match(A.cardHtml({ ...none, dir: null }, {}), /folder of this stack is not known/);
});

test('the dialog: new set-ups start with push and going back; existing ones with what they have', () => {
  const n = A.formHtml(none, { isGit: true });
  assert.match(n, /data-ad-f="push"[^>]*checked/); assert.match(n, /data-ad-f="back"[^>]*checked/); assert.ok(!/data-ad-f="sched"[^>]*checked/.test(n));
  const e = A.formHtml({ ...on, push: false, back: false }, { isGit: true });
  assert.ok(!/data-ad-f="push"[^>]*checked/.test(e)); assert.ok(!/data-ad-f="back"[^>]*checked/.test(e)); assert.match(e, /data-ad-f="sched"[^>]*checked/);
  const c = A.formHtml({ ...on, recipe: { ...on.recipe, custom: true } }, { isGit: true });
  assert.ok(!/data-ad-f="back"|data-ad-f="url"/.test(c), 'its steps are not changed here');
  assert.ok(!/data-ad-f="onlynew"/.test(A.formHtml({ ...on, whole: false }, { isGit: true })), 'only with the step that knows the project');
});

test('every button has a style of its own (UI.btn with only a size is a bare white button)', () => {
  const s = { ...on, whole: false, others: [{ id: 9, name: 'Other', dir: '/srv/shop', steps: ['x'], push: false, schedule: null }], syncs: [{ id: 1, name: 'Sync' }] };
  for (const b of A.cardHtml(s, { isGit: true }).match(/<button[^>]*>/g)) assert.match(b, /btn-(primary|secondary|danger)/, b);
});

test('who started a deploy, in words', () => {
  const said = (d) => A.startedBy({ details: JSON.stringify(d) });
  assert.equal(said({ trigger: 'webhook:github', by: 'ali' }), 'push (GitHub), ali');
  assert.equal(said({ trigger: 'webhook:compose' }), 'push (older address)');
  assert.equal(said({ trigger: 'schedule' }), 'schedule'); assert.equal(said({ trigger: 'schedule:git-sync' }), 'Git sync schedule');
  assert.equal(said({ trigger: 'ci', by: 'CI' }), 'CI'); assert.equal(said({ trigger: 'manual', by: 'ali' }), 'by hand, ali');
  assert.equal(A.startedBy({ details: null }), 'by hand'); assert.equal(A.startedBy({ details: '{"trig' }), 'by hand');
  assert.equal(A.startedBy({ details: null, kind: 'scheduled sync' }), 'Git sync schedule');
});

test('a new scheduled task does not offer Git sync; one that exists keeps its kind', () => {
  const src = read('pages/schedules.js');
  assert.match(src, /KIND\)\.filter\(\(\[k\]\) => k !== 'git_sync' \|\| cur\.kind === 'git_sync'\)/);
});

test('the recipe editor keeps "only when there is a new commit"', () => {
  const src = read('pages/tasks.js');
  assert.match(src, /id="rc-new"/); assert.match(src, /onlyNew: /);
});
