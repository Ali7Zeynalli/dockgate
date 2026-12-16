'use strict';
// The Git engine behind "Update from Git" (server/git-engine.js), on real repositories: preview, Pull, Force pull
// with backup and Undo, branch change, and the checks that keep it inside the project's own checkout.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { execFileSync, execFile } = require('node:child_process');
const E = require('../../server/git-engine');

const run = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
/** The engine's git(args): runs in one folder, resolves stdout, rejects with { stderr, code } like gitInDir. */
const gitIn = (dir) => (args) => new Promise((resolve, reject) => execFile('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(stdout))));

/** origin (bare) + a writer clone + a shallow checkout like DockGate's; returns helpers. */
function setup({ branch = 'main' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-engine-'));
  const bare = path.join(root, 'r.git'), src = path.join(root, 'src'), co = path.join(root, 'co');
  run(root, 'init', '-q', '--bare', bare); run(root, 'init', '-q', src);
  fs.writeFileSync(path.join(src, 'app.txt'), 'v1\n'); fs.writeFileSync(path.join(src, 'b.txt'), 'b1\n');
  run(src, 'add', '-A'); run(src, 'commit', '-qm', 'one'); run(src, 'branch', '-M', branch); run(src, 'push', '-q', bare, branch);
  run(root, '--git-dir=' + bare, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
  run(root, 'clone', '-q', '--depth', '1', `file://${bare}`, co);
  const commit = (file, text, msg = 'next') => { fs.writeFileSync(path.join(src, file), text); run(src, 'add', '-A'); run(src, 'commit', '-qm', msg); run(src, 'push', '-q', bare, `HEAD:${branch}`); return run(src, 'rev-parse', 'HEAD'); };
  return { root, bare, src, co, git: gitIn(co), commit, head: () => run(co, 'rev-parse', 'HEAD'), read: (f) => fs.readFileSync(path.join(co, f), 'utf8') };
}
const NOW = new Date('2026-12-02T15:04:05Z');

test('engine: a clean fast-forward - preview lists the commit and the file, Pull moves to it', async () => {
  const r = setup();
  const c2 = r.commit('app.txt', 'v2\n', 'change app');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  assert.equal(f.fetched, c2); assert.equal(f.branch, 'main');
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.equal(p.canPull, true, p.reason);
  assert.deepEqual(p.incoming.map(c => c.subject), ['change app']);
  assert.deepEqual(p.files, [{ status: 'M', path: 'app.txt' }]);
  assert.deepEqual(p.ahead, []); assert.deepEqual(p.changedHere, []);
  const u = await E.pull(r.git, { fetched: f.fetched });
  assert.equal(u.after, c2); assert.equal(r.read('app.txt'), 'v2\n');
});

test('engine: nothing new - preview says up to date, Pull is not offered', async () => {
  const r = setup();
  const f = await E.fetch(r.git, { src: 'origin', branch: 'main' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.equal(p.upToDate, true); assert.equal(p.canPull, false); assert.match(p.reason, /newest commit/);
});

test('engine: a shallow checkout with its own commit - Pull refused, Force pull keeps it in a backup branch, Undo brings it back', async () => {
  const r = setup();
  fs.writeFileSync(path.join(r.co, 'local.txt'), 'mine\n'); run(r.co, 'add', 'local.txt'); run(r.co, 'commit', '-qm', 'made on the server');
  const mine = r.head();
  const c2 = r.commit('app.txt', 'v2\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.equal(p.canPull, false);
  assert.deepEqual(p.ahead.map(c => c.subject), ['made on the server']);
  assert.match(p.reason, /1 commit/);
  await assert.rejects(E.pull(r.git, { fetched: f.fetched }), e => e.statusCode === 409);
  const fp = await E.forcePull(r.git, { target: f.fetched, now: NOW });
  assert.equal(fp.before, mine); assert.equal(fp.after, c2);
  assert.equal(fp.backup.branch, 'dockgate-backup-20261202-150405');
  assert.equal(run(r.co, 'rev-parse', fp.backup.branch), mine, 'the backup branch holds the local commit');
  assert.equal(fp.backup.patch, null, 'nothing uncommitted - no patch');
  const u = await E.undo(r.git, { backup: fp.backup });
  assert.equal(u.after, mine); assert.equal(r.read('local.txt'), 'mine\n');
});

test('engine: a file changed here that the update does not touch - Pull is allowed and keeps the change', async () => {
  const r = setup();
  fs.writeFileSync(path.join(r.co, 'b.txt'), 'edited here\n');
  r.commit('app.txt', 'v2\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.deepEqual(p.changedHere, ['b.txt']);
  assert.equal(p.canPull, true, p.reason);
  await E.pull(r.git, { fetched: f.fetched });
  assert.equal(r.read('b.txt'), 'edited here\n'); assert.equal(r.read('app.txt'), 'v2\n');
});

test('engine: changed here and in the update - Pull refused; Force pull leaves .env, saves the change as a patch, Undo restores it', async () => {
  const r = setup();
  fs.writeFileSync(path.join(r.co, '.env'), 'SECRET=keep\n');
  fs.writeFileSync(path.join(r.co, '.dockgate-git.json'), '{}'); // DockGate's own record: not "a file outside Git" to the user
  fs.writeFileSync(path.join(r.co, 'app.txt'), 'edited here\n');
  r.commit('app.txt', 'v2\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.equal(p.canPull, false); assert.match(p.reason, /app\.txt/);
  assert.equal(p.untracked, 1);
  const fp = await E.forcePull(r.git, { target: f.fetched, now: NOW });
  assert.equal(r.read('app.txt'), 'v2\n'); assert.equal(r.read('.env'), 'SECRET=keep\n');
  assert.ok(fp.backup.patch && fs.existsSync(path.join(r.co, fp.backup.patch)), `patch inside .git: ${fp.backup.patch}`);
  assert.ok(fp.backup.patch.startsWith('.git/'), 'kept inside .git, out of the project files');
  await E.undo(r.git, { backup: fp.backup });
  assert.equal(r.read('app.txt'), 'edited here\n'); assert.equal(r.read('.env'), 'SECRET=keep\n');
});

test('engine: the update adds a file that exists here untracked - both Pull and Force pull refuse (never overwrite it)', async () => {
  const r = setup();
  fs.writeFileSync(path.join(r.co, 'config.yml'), 'mine\n');
  r.commit('config.yml', 'from repo\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.equal(p.canPull, false); assert.deepEqual(p.untrackedInTheWay, ['config.yml']);
  await assert.rejects(E.forcePull(r.git, { target: f.fetched, now: NOW }), e => e.statusCode === 409 && /config\.yml/.test(e.message));
  assert.equal(r.read('config.yml'), 'mine\n');
});

test('engine: branch change - a missing branch is refused before anything changes; an existing one is checked out', async () => {
  const r = setup();
  run(r.src, 'checkout', '-q', '-b', 'dev'); fs.writeFileSync(path.join(r.src, 'dev.txt'), 'dev\n'); run(r.src, 'add', '-A'); run(r.src, 'commit', '-qm', 'dev work'); run(r.src, 'push', '-q', r.bare, 'dev');
  const before = r.head();
  await assert.rejects(E.fetch(r.git, { src: 'origin', branch: 'nope' }), e => e.statusCode === 400 && /nope/.test(e.message));
  assert.equal(r.head(), before);
  const f = await E.fetch(r.git, { src: 'origin', branch: 'dev' });
  const s = await E.switchBranch(r.git, { branch: 'dev', fetched: f.fetched, force: false, now: NOW });
  assert.equal(s.after, f.fetched);
  assert.equal(run(r.co, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev'); assert.equal(r.read('dev.txt'), 'dev\n');
  await assert.rejects(E.fetch(r.git, { src: 'origin', branch: '-x' }), e => e.statusCode === 400);
});

test('engine: an empty branch on a master repository follows the checkout\'s branch', async () => {
  const r = setup({ branch: 'master' });
  const c2 = r.commit('app.txt', 'v2\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  assert.equal(f.branch, 'master'); assert.equal(f.fetched, c2);
});

test('engine: works only at the checkout\'s top level - a folder inside another repository is refused', async () => {
  const r = setup();
  await E.assertRoot(r.git);
  fs.mkdirSync(path.join(r.co, 'sub'));
  await assert.rejects(E.assertRoot(gitIn(path.join(r.co, 'sub'))), e => e.statusCode === 400 && /not the top/.test(e.message));
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-plain-'));
  await assert.rejects(E.assertRoot(gitIn(plain)), e => e.statusCode === 400);
});

// ---------------------------------------------------------------- final review fixes
test('engine: Undo keeps what changed after the force in a new backup (nothing is lost), and that Undo can be undone', async () => {
  const r = setup();
  r.commit('app.txt', 'v2\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const fp = await E.forcePull(r.git, { target: f.fetched, now: NOW });
  fs.writeFileSync(path.join(r.co, 'b.txt'), 'edited after the force\n');
  const u = await E.undo(r.git, { backup: fp.backup, now: new Date('2026-12-02T16:00:00Z') });
  assert.ok(u.backup && u.backup.branch && u.backup.patch, 'the state before the undo is kept');
  assert.notEqual(u.backup.branch, fp.backup.branch);
  assert.equal(r.read('b.txt'), 'b1\n');
  await E.undo(r.git, { backup: u.backup, now: new Date('2026-12-02T16:00:01Z') });
  assert.equal(r.read('b.txt'), 'edited after the force\n', 'undoing the undo brings the edit back');
});

test('engine: two backups in the same second get two names - the first is not overwritten', async () => {
  const r = setup();
  const a = await E.forcePull(r.git, { target: r.head(), now: NOW });
  const b = await E.forcePull(r.git, { target: r.head(), now: NOW });
  assert.notEqual(a.backup.branch, b.backup.branch);
});

test('engine: a file here where the update adds a folder of the same name is in the way - Pull and Force pull refuse, it stays', async () => {
  const r = setup();
  fs.writeFileSync(path.join(r.src, '.gitignore'), 'data\n'); run(r.src, 'add', '.gitignore'); run(r.src, 'commit', '-qm', 'ignore data'); run(r.src, 'push', '-q', r.bare, 'HEAD:main');
  const f0 = await E.fetch(r.git, { src: 'origin', branch: '' }); await E.pull(r.git, { fetched: f0.fetched });
  fs.writeFileSync(path.join(r.co, 'data'), 'ignored file\n');
  fs.writeFileSync(path.join(r.co, 'logs'), 'untracked file\n');
  fs.mkdirSync(path.join(r.src, 'data')); fs.writeFileSync(path.join(r.src, 'data', 'seed.sql'), 'seed\n');
  fs.mkdirSync(path.join(r.src, 'logs')); fs.writeFileSync(path.join(r.src, 'logs', 'a.log'), 'x\n');
  run(r.src, 'add', '-f', 'data/seed.sql', 'logs/a.log'); run(r.src, 'commit', '-qm', 'folders'); run(r.src, 'push', '-q', r.bare, 'HEAD:main');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.equal(p.canPull, false, p.reason);
  assert.deepEqual([...p.untrackedInTheWay].sort(), ['data', 'logs']);
  await assert.rejects(E.forcePull(r.git, { target: f.fetched, now: NOW }), e => e.statusCode === 409);
  assert.equal(r.read('data'), 'ignored file\n'); assert.equal(r.read('logs'), 'untracked file\n');
});

test('engine: an untracked folder where the update adds a file of the same name is in the way too', async () => {
  const r = setup();
  fs.mkdirSync(path.join(r.co, 'cache')); fs.writeFileSync(path.join(r.co, 'cache', 'x'), 'mine\n');
  r.commit('cache', 'now a file\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.equal(p.canPull, false); assert.deepEqual([...p.untrackedInTheWay], ['cache']);
});

test('branch change without force: a local branch of that name with commits not in the repository is not reset - refused, Force backs it up', async () => {
  const r = setup();
  run(r.src, 'checkout', '-q', '-b', 'dev'); const devRemote = r.commit('d.txt', 'remote dev\n', 'dev one'); run(r.src, 'push', '-q', r.bare, 'dev');
  // a local dev branch in the checkout with its own commit
  run(r.co, 'checkout', '-q', '-b', 'dev');
  fs.writeFileSync(path.join(r.co, 'local.txt'), 'mine\n'); run(r.co, 'add', '-A'); run(r.co, 'commit', '-qm', 'local only');
  const localOnly = run(r.co, 'rev-parse', 'HEAD');
  run(r.co, 'checkout', '-q', 'main');
  const f = await E.fetch(r.git, { src: 'origin', branch: 'dev' });
  assert.equal(f.fetched, devRemote);
  await assert.rejects(E.switchBranch(r.git, { branch: 'dev', fetched: f.fetched, force: false, now: NOW }), e => e.statusCode === 409 && /local only|not in the repository/.test(e.message));
  assert.equal(run(r.co, 'rev-parse', 'refs/heads/dev'), localOnly, 'the local branch is untouched');
  const s = await E.switchBranch(r.git, { branch: 'dev', fetched: f.fetched, force: true, now: NOW });
  assert.ok(s.backup); assert.equal(r.head(), devRemote);
});

test('files in the way: an update adding more than 500 files still finds an untracked file at the 550th', async () => {
  const r = setup();
  for (let i = 0; i < 600; i++) fs.writeFileSync(path.join(r.src, `f${String(i).padStart(3, '0')}.txt`), `${i}\n`);
  run(r.src, 'add', '-A'); run(r.src, 'commit', '-qm', 'many'); run(r.src, 'push', '-q', r.bare, 'HEAD:main');
  fs.writeFileSync(path.join(r.co, 'f550.txt'), 'mine, not in Git\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.deepEqual(p.untrackedInTheWay, ['f550.txt']);
});

test('review: Force branch change backs up the target branch\'s own commits too (not only the current branch)', async () => {
  const r = setup();
  run(r.src, 'checkout', '-q', '-b', 'dev'); r.commit('d.txt', 'remote dev\n', 'dev one'); run(r.src, 'push', '-q', r.bare, 'dev');
  run(r.co, 'checkout', '-q', '-b', 'dev');
  fs.writeFileSync(path.join(r.co, 'local.txt'), 'mine\n'); run(r.co, 'add', '-A'); run(r.co, 'commit', '-qm', 'local only');
  const localOnly = run(r.co, 'rev-parse', 'HEAD');
  run(r.co, 'checkout', '-q', 'main');
  const f = await E.fetch(r.git, { src: 'origin', branch: 'dev' });
  const s = await E.switchBranch(r.git, { branch: 'dev', fetched: f.fetched, force: true, now: NOW });
  const kept = run(r.co, 'for-each-ref', '--format=%(objectname)', 'refs/heads/dockgate-backup-*').split('\n');
  assert.ok(kept.includes(localOnly), `the dev commits are in a backup branch: ${kept}`);
  assert.ok(s.branchBackup && s.branchBackup.startsWith('dockgate-backup-'), JSON.stringify(s));
});

test('review: going back - a later commit that is in no remote branch (made by hand here) is marked local', async () => {
  const r = setup();
  const c2 = r.commit('app.txt', 'v2\n', 'pushed');
  await E.pull(r.git, { fetched: (await E.fetch(r.git, { src: 'origin', branch: '' })).fetched });
  fs.writeFileSync(path.join(r.co, 'hot.txt'), 'x\n'); run(r.co, 'add', '-A'); run(r.co, 'commit', '-qm', 'hotfix here');
  const first = run(r.co, 'rev-list', '--max-parents=0', 'HEAD');
  const p = await E.preview(r.git, { fetched: first });
  const byHash = Object.fromEntries(p.ahead.map(c => [c.subject, c.local]));
  assert.deepEqual([byHash['pushed'], byHash['hotfix here']], [false, true]);
  assert.ok(c2);
});

// ---- files in the way, set aside on the user's word (Update from Git: "Move them to a backup and continue")
/** The engine's sh(script): runs a shell script in the checkout, resolves { code, stdout, stderr }. */
const shIn = (dir) => (script) => new Promise((resolve) => execFile('sh', ['-c', script], { cwd: dir }, (err, stdout, stderr) => resolve({ code: err ? (err.code || 1) : 0, stdout, stderr })));

test('in the way: the preview tells the files that are the same as the update from the ones that differ', async () => {
  const r = setup();
  fs.mkdirSync(path.join(r.src, 'dir', 'deep (x)'), { recursive: true });
  r.commit('same.txt', 'S\n', 'adds same.txt'); r.commit('dir/deep (x)/[y].txt', 'D\n', 'adds a deep file'); r.commit('other.txt', 'repo\n', 'adds other.txt');
  fs.writeFileSync(path.join(r.co, 'same.txt'), 'S\n');                       // copied here by hand, same as the update
  fs.mkdirSync(path.join(r.co, 'dir', 'deep (x)'), { recursive: true });
  fs.writeFileSync(path.join(r.co, 'dir', 'deep (x)', '[y].txt'), 'D\n');      // the same, at an awkward path
  fs.writeFileSync(path.join(r.co, 'other.txt'), 'mine\n');                   // differs
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  assert.equal(p.canPull, false);
  assert.deepEqual([...p.inTheWaySame].sort(), ['dir/deep (x)/[y].txt', 'same.txt']);
  assert.deepEqual(p.inTheWayDifferent, ['other.txt']);
});

test('in the way, set aside: Pull goes on, the files are kept in .git, and Undo puts every one of them back', async () => {
  const r = setup();
  fs.mkdirSync(path.join(r.src, 'dir', 'deep (x)'), { recursive: true });
  r.commit('same.txt', 'S\n'); r.commit('dir/deep (x)/[y].txt', 'D\n'); r.commit('other.txt', 'repo\n');
  fs.writeFileSync(path.join(r.co, 'same.txt'), 'S\n');
  fs.mkdirSync(path.join(r.co, 'dir', 'deep (x)'), { recursive: true }); fs.writeFileSync(path.join(r.co, 'dir', 'deep (x)', '[y].txt'), 'D\n');
  fs.writeFileSync(path.join(r.co, 'other.txt'), 'mine\n');
  fs.writeFileSync(path.join(r.co, '.env'), 'SECRET=1\n');                   // outside Git, not in the update: never touched
  const before = r.head();
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  const io = { git: r.git, sh: shIn(r.co) };
  const b = await E.backup(r.git, NOW);
  const moved = await E.setAside(io, p.untrackedInTheWay, b.branch);
  assert.equal(moved, 3);
  const u = await E.pull(r.git, { fetched: f.fetched });
  assert.equal(u.after, f.fetched);
  assert.equal(r.read('other.txt'), 'repo\n'); assert.equal(r.read('.env'), 'SECRET=1\n');
  assert.equal(fs.readFileSync(path.join(r.co, '.git', 'dockgate-aside', b.branch, 'other.txt'), 'utf8'), 'mine\n', 'kept in .git');
  // Undo: back to the commit before, and the files that were set aside are back where they were
  await E.undo(r.git, { backup: b, now: new Date(NOW.getTime() + 1000) });
  assert.equal(await E.restoreAside(io, b.branch), true);
  assert.equal(r.head(), before);
  assert.equal(r.read('other.txt'), 'mine\n'); assert.equal(r.read('same.txt'), 'S\n'); assert.equal(r.read('dir/deep (x)/[y].txt'), 'D\n');
  assert.ok(!fs.existsSync(path.join(r.co, '.git', 'dockgate-aside', b.branch)), 'the kept copy goes once it is back');
});

test('in the way, set aside: Force pull reuses the backup it was given - one backup branch, one Undo', async () => {
  const r = setup();
  r.commit('other.txt', 'repo\n');
  fs.writeFileSync(path.join(r.co, 'other.txt'), 'mine\n');
  const f = await E.fetch(r.git, { src: 'origin', branch: '' });
  const p = await E.preview(r.git, { fetched: f.fetched });
  const io = { git: r.git, sh: shIn(r.co) };
  const b = await E.backup(r.git, NOW);
  await E.setAside(io, p.untrackedInTheWay, b.branch);
  const u = await E.forcePull(r.git, { target: f.fetched, now: NOW, backup: b });
  assert.equal(u.backup.branch, b.branch);
  assert.deepEqual(run(r.co, 'branch', '--list', 'dockgate-backup-*').split('\n').map(s => s.trim()).filter(Boolean), [b.branch]);
});

test('in the way, set aside: a move that fails halfway puts back what it moved and says why', async () => {
  const r = setup();
  r.commit('a1.txt', 'repo\n'); r.commit('a2.txt', 'repo\n');
  fs.writeFileSync(path.join(r.co, 'a1.txt'), 'mine1\n'); fs.writeFileSync(path.join(r.co, 'a2.txt'), 'mine2\n');
  const io = { git: r.git, sh: shIn(r.co) };
  // a2.txt is not there any more when the move runs (someone removed it): the move fails at it
  await assert.rejects(E.setAside(io, ['a1.txt', 'a2.txt', 'gone.txt'], 'dockgate-backup-x'), e => e.statusCode === 409 && /gone\.txt/.test(e.message));
  assert.equal(r.read('a1.txt'), 'mine1\n'); assert.equal(r.read('a2.txt'), 'mine2\n');
  assert.ok(!fs.existsSync(path.join(r.co, '.git', 'dockgate-aside', 'dockgate-backup-x')));
});

test('in the way: a name that is not a backup branch of DockGate is refused (no path out of .git)', async () => {
  const r = setup();
  const io = { git: r.git, sh: shIn(r.co) };
  await assert.rejects(E.setAside(io, ['x'], '../../etc'), /backup name/);
  await assert.rejects(E.restoreAside(io, 'dockgate-backup-1/../../x'), /backup name/);
  assert.equal(await E.restoreAside(io, 'dockgate-backup-20260101-000000'), false, 'nothing kept: nothing to put back');
});
