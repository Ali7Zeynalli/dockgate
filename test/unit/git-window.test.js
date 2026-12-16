'use strict';
// Deploy > Update from Git: what the window shows for a preview and for a history row (public/js/git-window.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

function load() {
  const ctx = { console, escapeHtml: (s) => String(s) };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/git-window.js'), 'utf8'), ctx);
  return ctx.GitWindow;
}
const H = 'a'.repeat(40), F = 'b'.repeat(40);
const base = { head: H, fetched: F, branch: 'main', currentBranch: 'main', switching: false, target: false, upToDate: false, incoming: [], ahead: [], files: [], changedHere: [], untracked: 0, untrackedInTheWay: [], canPull: true, reason: '' };

test('preview view: a clean update - title from -> to, Pull allowed, sections list commits and files', () => {
  const { gitPreviewView } = load();
  const v = gitPreviewView({ ...base, incoming: [{ hash: F, subject: 'Fix login', author: 'Ali' }], files: [{ status: 'M', path: 'app.js' }, { status: 'A', path: 'new.txt' }], untracked: 3 });
  assert.equal(v.title, 'main: aaaaaaa -> bbbbbbb');
  assert.equal(v.canPull, true); assert.equal(v.pullLabel, 'Pull'); assert.equal(v.pullTitle, '');
  const s = Object.fromEntries(Array.from(v.sections, x => [x.key, x]));
  assert.deepEqual(Array.from(s.incoming.items), ['bbbbbbb Fix login - Ali']);
  assert.deepEqual(Array.from(s.files.items), ['changed app.js', 'added new.txt']);
  assert.ok(Array.from(s.here.items).some(i => /3 files outside Git - never touched/.test(i.text)));
  assert.equal(v.forceLoses.length, 0);
});

test('preview view: diverged + changed here - Pull blocked with the reason, Force pull lists what goes to the backup', () => {
  const { gitPreviewView } = load();
  const v = gitPreviewView({ ...base, canPull: false, reason: 'This copy has 1 commit the repository does not have', ahead: [{ hash: H, subject: 'hotfix on server' }], changedHere: ['nginx.conf'] });
  assert.equal(v.canPull, false); assert.match(v.pullTitle, /1 commit/);
  assert.deepEqual(Array.from(v.forceLoses), ['nginx.conf (changed here)', 'commit aaaaaaa hotfix on server']);
  assert.equal(v.forceBlocked, '');
  const here = Array.from(v.sections).find(x => x.key === 'here');
  assert.ok(Array.from(here.items).some(i => i.level === 'warn' && /nginx\.conf/.test(i.text)));
});

test('preview view: untracked files in the way block Force pull too; branch change and go back have their own words', () => {
  const { gitPreviewView } = load();
  const v = gitPreviewView({ ...base, canPull: false, reason: 'x', untrackedInTheWay: ['config.yml'] });
  assert.match(v.forceBlocked, /config\.yml/);
  const b = gitPreviewView({ ...base, switching: true, branch: 'dev', currentBranch: 'main' });
  assert.equal(b.title, 'Change branch main -> dev'); assert.equal(b.pullLabel, 'Change branch'); assert.equal(b.forceLabel, 'Force change branch...');
  const g = gitPreviewView({ ...base, target: true, canPull: false, reason: 'r' });
  assert.equal(g.title, 'Go back to bbbbbbb'); assert.equal(g.forceLabel, 'Go back (force)...');
  const u = gitPreviewView({ ...base, upToDate: true, canPull: false, reason: 'Already at the newest commit' });
  assert.equal(u.upToDate, true);
});

test('history row: what happened, the result in words, and what can be done with it', () => {
  const { historyRowText } = load();
  const pull = historyRowText({ mode: 'pull', source: 'button', branch: 'main', from_commit: H, to_commit: F, result: 'done', deploy: 'done' });
  assert.equal(pull.what, 'Pull main aaaaaaa -> bbbbbbb'); assert.equal(pull.result, 'updated and started'); assert.equal(pull.source, 'by hand');
  assert.equal(pull.canUndo, false); assert.equal(pull.canGoBack, true);
  const force = historyRowText({ mode: 'force', source: 'button', branch: 'main', from_commit: H, to_commit: F, result: 'done', deploy: 'failed', backup_branch: 'dockgate-backup-1' });
  assert.equal(force.result, 'files updated, the start failed'); assert.equal(force.canUndo, true);
  const skipped = historyRowText({ mode: 'pull', source: 'schedule', branch: 'main', from_commit: H, to_commit: F, result: 'skipped', message: 'This copy has 1 commit' });
  assert.equal(skipped.result, 'skipped: This copy has 1 commit'); assert.equal(skipped.source, 'schedule'); assert.equal(skipped.canGoBack, false);
  const undo = historyRowText({ mode: 'undo', source: 'button', from_commit: F, to_commit: H, result: 'done' });
  assert.equal(undo.what, 'Undo bbbbbbb -> aaaaaaa'); assert.equal(undo.result, 'files restored'); assert.equal(undo.canGoBack, false);
});

test('preview view: going back - the later commits are left out (they stay in the repository), not "only in this copy" or lost', () => {
  const { gitPreviewView } = load();
  const v = gitPreviewView({ target: 'abc1234', fetched: 'abc1234aaaa', head: 'def5678bbbb', branch: 'main', canPull: false, reason: 'diverged',
    ahead: [{ hash: 'def5678bbbb', subject: 'new feature' }], changedHere: ['conf.ini'], incoming: [], files: [] });
  const here = Array.from(v.sections.find(s => s.key === 'here').items);
  const c = here.find(i => /new feature/.test(i.text));
  assert.equal(c.level, 'info');
  assert.match(c.text, /left out by going back \(it stays in the repository\)/);
  assert.deepEqual(Array.from(v.forceLoses), ['conf.ini (changed here)']);
});

test('Update all: a preview that got too old (410) is taken again and the pull goes on; blocked by then -> the reason', async () => {
  const { updateOne } = load();
  const calls = [];
  const api = (answers) => ({ post: async (url, body) => { calls.push([url, body.previewId || '']); const a = answers.shift(); if (a instanceof Error) throw a; return a; } });
  const old = Object.assign(new Error('The preview is too old'), { status: 410 });
  const r = await updateOne(api([old, { previewId: 'p2', canPull: true }, { jobId: 'j1' }]), 'shop', { previewId: 'p1' }, true);
  assert.equal(r.jobId, 'j1');
  assert.deepEqual(calls.map(c => c[1]), ['p1', '', 'p2']);
  await assert.rejects(updateOne(api([old, { previewId: 'p3', canPull: false, reason: 'diverged' }]), 'shop', { previewId: 'p1' }, true), /diverged/);
  const up = await updateOne(api([old, { upToDate: true }]), 'shop', { previewId: 'p1' }, true);
  assert.equal(up.upToDate, true);
});

test('Phase 3: a changed file kept from the server at Connect is named so; a change made outside DockGate reads so in the history', () => {
  const { gitPreviewView, historyRowText } = load();
  const v = gitPreviewView({ ...base, canPull: false, reason: 'changed', changedHere: ['app.txt', 'b.txt'], keptFromServer: ['app.txt'] });
  const here = Array.from(v.sections.find(s => s.key === 'here').items);
  assert.match(here.find(i => /app\.txt/.test(i.text)).text, /kept from the server when it was connected/);
  assert.match(here.find(i => /b\.txt/.test(i.text)).text, /changed here, not committed/);
  const t = historyRowText({ mode: 'outside', result: 'done', from_commit: H, to_commit: F, source: 'outside' });
  assert.match(JSON.stringify(t), /Changed outside DockGate/);
});

test('review: going back - a local-only commit is lost by the force (kept in the backup), the pushed ones stay in the repository', () => {
  const { gitPreviewView } = load();
  const v = gitPreviewView({ ...base, target: 'x', canPull: false, ahead: [{ hash: 'a'.repeat(40), subject: 'pushed', local: false }, { hash: 'c'.repeat(40), subject: 'hotfix', local: true }] });
  const here = Array.from(v.sections.find(s => s.key === 'here').items);
  assert.equal(here.find(i => /pushed/.test(i.text)).level, 'info');
  const hot = here.find(i => /hotfix/.test(i.text));
  assert.equal(hot.level, 'warn'); assert.match(hot.text, /only in this copy/);
  assert.deepEqual(Array.from(v.forceLoses), [`commit ${'c'.repeat(7)} hotfix`]);
});

test('2c: a history row says who ran the update', () => {
  const { historyRowText } = load();
  assert.match(historyRowText({ mode: 'pull', result: 'done', from_commit: H, to_commit: F, source: 'button', user: 'ali' }).source, /by ali/);
  assert.doesNotMatch(historyRowText({ mode: 'pull', result: 'done', from_commit: H, to_commit: F, source: 'webhook', user: null }).source, /by/);
});

test('2c review: with one account the user alone says little - the row shows where it came from too', () => {
  const { historyRowText } = load();
  assert.match(historyRowText({ mode: 'pull', result: 'done', from_commit: H, to_commit: F, source: 'button', user: 'admin', source_ip: '192.0.2.7' }).source, /by admin from 192\.0\.2\.7/);
});

test('needsAccess: an access error of the repository offers Access... (token / SSH key); other errors do not', () => {
  const { needsAccess } = load();
  const err = (message, status) => Object.assign(new Error(message), { status });
  assert.equal(needsAccess(err("Fetching main failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled\n > The repository is private and git has no access to it. Give DockGate an access token or an SSH key: the stack's page > Git > Access...", 502)), true);
  assert.equal(needsAccess(err('git@github.com: Permission denied (publickey).', 502)), true);
  assert.equal(needsAccess(err('remote: Invalid username or token\n > The repository refused the access token', 502)), true);
  assert.equal(needsAccess(err('Reading the repository failed: Could not resolve host: github.com', 502)), true, 'any failed fetch: the access is worth a look');
  assert.equal(needsAccess(err('Not a Git-managed or Git-connected project', 400)), false);
  assert.equal(needsAccess(err("Git refuses the folder /srv/app: it belongs to another user than deploy", 400)), false, 'ownership: a token would not help');
  assert.equal(needsAccess(err('A Git update of app is running - wait for it to finish', 409)), false);
  assert.equal(needsAccess(null), false);
});

test('gitReadProblem: a Git stack DockGate can not read says why, instead of empty Repository / Branch / Commit', () => {
  const { gitReadProblem } = load();
  assert.equal(gitReadProblem({ gitManaged: true, repoUrl: 'x' }), null);
  assert.equal(gitReadProblem({ gitManaged: false, gitError: 'Git can not read the checkout in /srv/app: no such file' }), 'Git can not read the checkout in /srv/app: no such file');
  assert.match(gitReadProblem({ gitManaged: false }), /DockGate can not read this stack's Git checkout/);
  assert.match(gitReadProblem(null), /can not read/);
});

test('gitReadProblem: a Git stack whose folder is gone says so, even though its record was read', () => {
  const { gitReadProblem } = load();
  assert.equal(gitReadProblem({ gitManaged: true, folderGone: true, gitError: 'The folder of this project, /srv/app, is not there any more' }), 'The folder of this project, /srv/app, is not there any more');
});

test('keyUsageNote: says where a key is used already; empty without a key or a repository; only the newest answer counts', async () => {
  const ctx = { console, escapeHtml: (s) => String(s) }; ctx.window = ctx;
  const calls = [];
  ctx.API = { get: async (url) => { calls.push(url); return { message: url.includes('key=7') ? 'This SSH key is already connected to shop (acme/shop).' : '' }; } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/git-window.js'), 'utf8'), ctx);
  const el = { textContent: 'old' };
  await ctx.GitWindow.keyUsageNote(el, '7', 'git@github.com:acme/blog.git', 'blog');
  assert.match(el.textContent, /already connected to shop/);
  assert.match(calls[0], /key=7&repo=git%40github\.com%3Aacme%2Fblog\.git&project=blog/);
  await ctx.GitWindow.keyUsageNote(el, '', 'git@github.com:acme/blog.git');
  assert.equal(el.textContent, '', 'no key chosen: no note');
  assert.equal(calls.length, 1, 'and no request');
  const p1 = ctx.GitWindow.keyUsageNote(el, '7', 'git@github.com:acme/blog.git');
  const p2 = ctx.GitWindow.keyUsageNote(el, '8', 'git@github.com:acme/blog.git');
  await Promise.all([p1, p2]);
  assert.equal(el.textContent, '', 'the later choice (key 8, used nowhere) wins');
});

test('git window view: files in the way - the same ones are said to be the same, and setting them aside is offered for Pull / Force pull only', () => {
  const W = load();
  const p = { branch: 'main', head: 'a'.repeat(40), fetched: 'b'.repeat(40), incoming: [{ hash: 'b'.repeat(40), subject: 'x' }], files: [], changedHere: [], ahead: [], untracked: 0,
    untrackedInTheWay: ['same.ts', 'diff.ts'], inTheWaySame: ['same.ts'], inTheWayDifferent: ['diff.ts'], canPull: false, reason: 'The update adds files that exist here outside Git' };
  const v = W.gitPreviewView(p);
  const here = v.sections.find(s => s.key === 'here').items.map(i => i.text);
  assert.ok(here.some(t => /same\.ts - exists here outside Git, the same as in the update/.test(t)), here.join('\n'));
  assert.ok(here.some(t => /diff\.ts - .*differs from the update/.test(t)), here.join('\n'));
  assert.strictEqual(v.canSetAside, true); assert.strictEqual(v.onlyInTheWay, true);
  assert.strictEqual(v.inTheWay, 2); assert.strictEqual(v.inTheWaySame, 1);
  assert.strictEqual(W.gitPreviewView({ ...p, switching: true }).canSetAside, false, 'not for a branch change');
  assert.strictEqual(W.gitPreviewView({ ...p, changedHere: ['x'] }).onlyInTheWay, false, 'Pull also blocked by a change here: only Force pull');
});
