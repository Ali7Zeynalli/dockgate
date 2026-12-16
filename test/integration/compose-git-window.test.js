// "Update from Git" routes (Deploy Phase 1): preview, update (Pull / Force pull, branch, go back), undo, history -
// on local DockGate-managed Git projects with real git (file:// repositories). Compose can not start in the test
// container (no Docker), which also checks that a failed redeploy does not count as deployed.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-git-window-test-'));

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { execSync } = require('node:child_process');
const { COMPOSE_DIR } = require('../../server/routes/compose-shared');

const app = express();
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } })); // as server/index.js: webhooks are signed over the raw body
app.use((req, res, next) => { req.userId = 'ali'; next(); }); // the logged-in user (auth middleware in the app)
app.use('/api/compose', require('../../server/routes/compose'));

const sh = (cwd, cmd) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const G = 'git -c user.name=t -c user.email=t@t';
const YAML = 'services:\n  web:\n    image: nginx\n';
// A stack Compose can never start - with or without a Docker daemon (GitHub's runner has one): the image can not be pulled
const YAML_NO_START = 'services:\n  web:\n    image: dockgate-test.invalid/none:0\n';

function managed(name, { yaml = YAML } = {}) {
  fs.mkdirSync(COMPOSE_DIR, { recursive: true });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-gw-'));
  const bare = path.join(root, 'r.git'), src = path.join(root, 'src');
  sh(root, `git init -q --bare ${bare} && git init -q ${src}`);
  fs.writeFileSync(path.join(src, 'docker-compose.yml'), yaml);
  fs.writeFileSync(path.join(src, 'app.txt'), 'v1\n');
  sh(src, `${G} add -A && ${G} commit -qm one && git branch -M main && git push -q ${bare} main`);
  sh(root, `git --git-dir=${bare} symbolic-ref HEAD refs/heads/main`);
  const dir = path.join(COMPOSE_DIR, name);
  sh(COMPOSE_DIR, `git clone -q --depth 1 file://${bare} ${dir}`);
  const c1 = sh(dir, 'git rev-parse HEAD');
  fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: `file://${bare}`, branch: 'main', serverId: 'local', deployMode: 'local', composeFile: 'docker-compose.yml', deployedCommit: c1 }));
  fs.writeFileSync(path.join(dir, '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: dir, composeFile: 'docker-compose.yml', source: 'git' }));
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=keep\n');
  const push = (text, branch = 'main') => { if (branch !== 'main') sh(src, `git checkout -q -B ${branch}`); fs.writeFileSync(path.join(src, 'app.txt'), text); sh(src, `${G} commit -qam next && git push -q ${bare} ${branch}`); if (branch !== 'main') sh(src, 'git checkout -q main'); return sh(src, `git rev-parse ${branch}`); };
  const meta = () => JSON.parse(fs.readFileSync(path.join(dir, '.dockgate-git.json'), 'utf8'));
  return { dir, c1, push, meta, head: () => sh(dir, 'git rev-parse HEAD'), read: (f) => fs.readFileSync(path.join(dir, f), 'utf8') };
}
const api = (p) => `/api/compose/${p}`;
async function waitJob(id) {
  let job;
  for (let i = 0; i < 300; i++) { job = (await request(app).get(api(`deploy-job/${id}`))).body; if (job.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); }
  return job;
}
async function update(project, body) {
  const r = await request(app).post(api(`${project}/git/update`)).send(body);
  if (r.status !== 200) return { status: r.status, body: r.body };
  return { status: 200, job: await waitJob(r.body.jobId) };
}
const history = async (p) => (await request(app).get(api(`${p}/git/history`))).body.updates;

test('git window: preview shows what comes, Pull moves the checkout, the history has the row', async () => {
  const p = managed('gw1');
  const c2 = p.push('v2\n');
  const pv = await request(app).post(api('gw1/git/preview')).send({});
  assert.strictEqual(pv.status, 200, JSON.stringify(pv.body));
  assert.strictEqual(pv.body.canPull, true, pv.body.reason);
  assert.strictEqual(pv.body.fetched, c2);
  assert.deepStrictEqual(pv.body.files, [{ status: 'M', path: 'app.txt' }]);
  assert.strictEqual(pv.body.branch, 'main');
  const u = await update('gw1', { previewId: pv.body.previewId, mode: 'pull', redeploy: false });
  assert.strictEqual(u.job.status, 'done', u.job.log);
  assert.strictEqual(p.head(), c2);
  assert.strictEqual(p.meta().deployedCommit, p.c1, 'files only: not recorded as deployed');
  assert.strictEqual(p.meta().checkoutCommit, c2);
  const h = await history('gw1');
  assert.strictEqual(h[0].mode, 'pull'); assert.strictEqual(h[0].source, 'button'); assert.strictEqual(h[0].result, 'done');
  assert.strictEqual(h[0].from_commit, p.c1); assert.strictEqual(h[0].to_commit, c2);
  assert.deepStrictEqual(h[0].files, [{ status: 'M', path: 'app.txt' }]);
});

test('git window: Pull refused when the file changed here too; Force pull keeps a backup; Undo brings the change back', async () => {
  const p = managed('gw2');
  p.push('v2\n');
  fs.writeFileSync(path.join(p.dir, 'app.txt'), 'edited here\n');
  const pv = (await request(app).post(api('gw2/git/preview')).send({})).body;
  assert.strictEqual(pv.canPull, false); assert.match(pv.reason, /app\.txt/);
  const refused = await update('gw2', { previewId: pv.previewId, mode: 'pull' });
  assert.strictEqual(refused.job.status, 'error'); assert.match(refused.job.error, /Force pull/);
  const pv2 = (await request(app).post(api('gw2/git/preview')).send({})).body;
  const forced = await update('gw2', { previewId: pv2.previewId, mode: 'force' });
  assert.strictEqual(forced.job.status, 'done', forced.job.log);
  assert.strictEqual(p.read('app.txt'), 'v2\n'); assert.strictEqual(p.read('.env'), 'SECRET=keep\n');
  const h = await history('gw2');
  assert.strictEqual(h[0].mode, 'force'); assert.match(h[0].backup_branch, /^dockgate-backup-/); assert.ok(h[0].backup_patch);
  const undo = await request(app).post(api('gw2/git/undo')).send({ historyId: h[0].id });
  assert.strictEqual(undo.status, 200, JSON.stringify(undo.body));
  const uj = await waitJob(undo.body.jobId);
  assert.strictEqual(uj.status, 'done', uj.log);
  assert.strictEqual(p.read('app.txt'), 'edited here\n');
  const urow = (await history('gw2'))[0];
  assert.strictEqual(urow.mode, 'undo');
  assert.match(urow.backup_branch || '', /^dockgate-backup-/, 'the undo kept what the copy had - it can be undone too');
});

test('git window: a preview is refused when the checkout changed after it', async () => {
  const p = managed('gw3');
  p.push('v2\n');
  const pv = (await request(app).post(api('gw3/git/preview')).send({})).body;
  fs.writeFileSync(path.join(p.dir, 'x.txt'), 'x'); sh(p.dir, `${G} add x.txt && ${G} commit -qm 'meanwhile on the server'`);
  const u = await update('gw3', { previewId: pv.previewId, mode: 'pull' });
  assert.strictEqual(u.status, 409); assert.match(u.body.error, /changed since the preview/);
  assert.strictEqual((await update('gw3', { previewId: 'nope', mode: 'pull' })).status, 410);
});

test('git window: Pull with redeploy - Compose fails here, so the commit is not recorded as deployed', async () => {
  const p = managed('gw4', { yaml: YAML_NO_START }); // Compose fails here also where Docker runs (GitHub's runner)
  const c2 = p.push('v2\n');
  const pv = (await request(app).post(api('gw4/git/preview')).send({})).body;
  const u = await update('gw4', { previewId: pv.previewId, mode: 'pull', redeploy: true });
  assert.strictEqual(u.job.status, 'error'); assert.match(u.job.log, /docker compose/);
  assert.strictEqual(p.head(), c2, 'the files were updated');
  assert.strictEqual(p.meta().deployedCommit, p.c1);
  const h = await history('gw4');
  assert.strictEqual(h[0].result, 'done'); assert.strictEqual(h[0].deploy, 'failed');
});

test('git window: change branch - preview against the branch, update checks it out and remembers it', async () => {
  const p = managed('gw5');
  const dev = p.push('dev work\n', 'dev');
  const pv = (await request(app).post(api('gw5/git/preview')).send({ branch: 'dev' })).body;
  assert.strictEqual(pv.switching, true); assert.strictEqual(pv.branch, 'dev'); assert.strictEqual(pv.canPull, true, pv.reason);
  const u = await update('gw5', { previewId: pv.previewId, mode: 'pull' });
  assert.strictEqual(u.job.status, 'done', u.job.log);
  assert.strictEqual(p.head(), dev); assert.strictEqual(sh(p.dir, 'git rev-parse --abbrev-ref HEAD'), 'dev');
  assert.strictEqual(p.meta().branch, 'dev');
  assert.strictEqual((await history('gw5'))[0].mode, 'branch');
  assert.strictEqual((await request(app).post(api('gw5/git/preview')).send({ branch: 'nope' })).status, 400);
});

test('git window: go back to the commit before an update (force, with a backup)', async () => {
  const p = managed('gw6');
  const c2 = p.push('v2\n');
  const pv = (await request(app).post(api('gw6/git/preview')).send({})).body;
  await update('gw6', { previewId: pv.previewId, mode: 'pull' });
  const row = (await history('gw6'))[0];
  const back = (await request(app).post(api('gw6/git/preview')).send({ target: row.from_commit })).body;
  assert.strictEqual(back.fetched, p.c1); assert.strictEqual(back.canPull, false);
  const u = await update('gw6', { previewId: back.previewId, mode: 'force' });
  assert.strictEqual(u.job.status, 'done', u.job.log);
  assert.strictEqual(p.head(), p.c1); assert.notStrictEqual(p.head(), c2);
  assert.strictEqual((await history('gw6'))[0].mode, 'back');
  assert.strictEqual((await request(app).post(api('gw6/git/preview')).send({ target: 'zz;rm' })).status, 400);
});

// ---------------------------------------------------------------- task 3: every Git path goes through the engine
const compose = require('../../server/routes/compose');
function diverge(p) { fs.writeFileSync(path.join(p.dir, 'local.txt'), 'x'); sh(p.dir, `${G} add local.txt && ${G} commit -qm 'made on the server'`); return p.head(); }

test('engine everywhere: the stack webhook on a diverged checkout - history skipped, checkout unchanged', async () => {
  const p = managed('gw7');
  const m = p.meta(); fs.writeFileSync(path.join(p.dir, '.dockgate-git.json'), JSON.stringify({ ...m, secret: 'k3y' }));
  p.push('v2\n'); const mine = diverge(p);
  const r = await request(app).post(api('webhook/gw7') + '?key=k3y').send({});
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  if (r.body.jobId) await waitJob(r.body.jobId);
  assert.strictEqual(p.head(), mine);
  const h = await history('gw7');
  assert.strictEqual(h[0].source, 'webhook'); assert.strictEqual(h[0].result, 'skipped'); assert.match(h[0].message, /1 commit/);
});

test('engine everywhere: a scheduled sync on a diverged checkout - reported and recorded as skipped', async () => {
  const p = managed('gw8');
  p.push('v2\n'); const mine = diverge(p);
  const out = await compose.scheduledGitSync('local', ['gw8']);
  assert.strictEqual(out[0].status, 'skipped', JSON.stringify(out));
  assert.strictEqual(p.head(), mine);
  const h = await history('gw8');
  assert.strictEqual(h[0].source, 'schedule'); assert.strictEqual(h[0].result, 'skipped');
});

test('engine everywhere: Sync with force keeps a backup branch; Pull (files only) records the checkout, not a deploy', async () => {
  const p = managed('gw9');
  p.push('v2\n'); const mine = diverge(p);
  const r = await request(app).post(api('gw9/git-sync')).send({ force: true });
  await waitJob(r.body.jobId);
  const h = await history('gw9');
  assert.strictEqual(h[0].mode, 'force'); assert.match(h[0].backup_branch || '', /^dockgate-backup-/);
  assert.strictEqual(sh(p.dir, `git rev-parse ${h[0].backup_branch}`), mine, 'the server commit is in the backup');
  const c3 = p.push('v3\n');
  const pull = await request(app).post(api('gw9/git-pull')).send({});
  assert.strictEqual(pull.status, 200, JSON.stringify(pull.body));
  assert.strictEqual(p.head(), c3);
  assert.strictEqual(p.meta().checkoutCommit, c3); assert.notStrictEqual(p.meta().deployedCommit, c3, 'files only - not deployed');
  assert.strictEqual((await history('gw9'))[0].mode, 'pull');
});

test('engine everywhere: a Git sync schedule names the skipped project in its result and asks for attention', async () => {
  const p = managed('gw12');
  p.push('v2\n'); diverge(p);
  const SCH = require('../../server/schedules');
  const id = SCH.q.insert.run({ name: 'git gw12', kind: 'git_sync', server_id: 'local', params: JSON.stringify({ projects: ['gw12'] }), freq: 'daily', at: '03:00', weekday: null, enabled: 0, next_run_at: null, created_at: Date.now() }).lastInsertRowid;
  const r = await SCH.runOne(id, { manual: true });
  assert.strictEqual(r.result.ok, false, 'a project that could not update needs attention');
  assert.match(r.result.message, /skipped gw12/);
});

// ---------------------------------------------------------------- final review fixes
test('hold: after Go back the schedule and the webhook leave the project where it is, until an update by hand', async () => {
  const p = managed('gw13');
  const m = p.meta(); fs.writeFileSync(path.join(p.dir, '.dockgate-git.json'), JSON.stringify({ ...m, secret: 'k3y' }));
  const c2 = p.push('v2\n');
  const pv = (await request(app).post(api('gw13/git/preview')).send({})).body;
  await update('gw13', { previewId: pv.previewId, mode: 'pull' });
  const row = (await history('gw13'))[0];
  const back = (await request(app).post(api('gw13/git/preview')).send({ target: row.from_commit })).body;
  await update('gw13', { previewId: back.previewId, mode: 'force' });
  assert.strictEqual(p.head(), p.c1);
  const h = (await request(app).get(api('gw13/git/history'))).body;
  assert.strictEqual(h.hold && h.hold.commit, p.c1, 'the Git tab knows the project is held');
  const out = await compose.scheduledGitSync('local', ['gw13']);
  assert.strictEqual(out[0].status, 'held', JSON.stringify(out));
  const wh = await request(app).post(api('webhook/gw13') + '?key=k3y').send({});
  assert.strictEqual(wh.status, 200); assert.strictEqual(wh.body.held, true);
  assert.strictEqual(p.head(), p.c1, 'still where it was put back');
  const n = (await history('gw13')).length;
  await compose.scheduledGitSync('local', ['gw13']);
  assert.strictEqual((await history('gw13')).length, n, 'a held project adds no rows');
  const again = (await request(app).post(api('gw13/git/preview')).send({})).body;
  await update('gw13', { previewId: again.previewId, mode: 'pull' });
  assert.strictEqual(p.head(), c2);
  assert.strictEqual((await request(app).get(api('gw13/git/history'))).body.hold, null, 'an update by hand ends the hold');
});

test('history: the same skip again (same commit, same reason) is not a new row - the Undo rows stay in reach', async () => {
  const p = managed('gw14');
  p.push('v2\n'); diverge(p);
  await compose.scheduledGitSync('local', ['gw14']);
  await compose.scheduledGitSync('local', ['gw14']);
  await compose.scheduledGitSync('local', ['gw14']);
  const h = await history('gw14');
  assert.strictEqual(h.filter(r => r.result === 'skipped').length, 1, JSON.stringify(h.map(r => [r.result, r.message])));
  p.push('v3\n');
  await compose.scheduledGitSync('local', ['gw14']);
  assert.strictEqual((await history('gw14')).filter(r => r.result === 'skipped').length, 2, 'a new commit upstream is a new row');
});

test('access errors keep saying what to do (Git > Access...) in Sync and in the preview', async () => {
  const p = managed('gw15');
  sh(p.dir, 'git remote set-url origin /nonexistent/r.git');
  const r = await request(app).post(api('gw15/git-sync')).send({});
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(job.status, 'error');
  assert.match(job.error, /Git > Access/, job.error);
  const pv = await request(app).post(api('gw15/git/preview')).send({});
  assert.match(pv.body.error, /Git > Access/, pv.body.error);
});

test('one Git update at a time per stack: the same preview sent twice at once starts one update - one backup, no index.lock', async () => {
  const p = managed('gw16');
  p.push('v2\n');
  fs.writeFileSync(path.join(p.dir, 'app.txt'), 'edited here\n');
  const pv = (await request(app).post(api('gw16/git/preview')).send({})).body;
  const [a, b] = await Promise.all([
    request(app).post(api('gw16/git/update')).send({ previewId: pv.previewId, mode: 'force' }),
    request(app).post(api('gw16/git/update')).send({ previewId: pv.previewId, mode: 'force' }),
  ]);
  // the first takes the lock and uses up the preview at once: the second is refused (409 busy, or 410 preview used)
  const st = [a.status, b.status].sort();
  assert.strictEqual(st[0], 200, JSON.stringify([a.body, b.body]));
  assert.ok([409, 410].includes(st[1]), JSON.stringify([a.body, b.body]));
  const job = await waitJob((a.status === 200 ? a : b).body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.strictEqual(sh(p.dir, 'git branch --list "dockgate-backup-*"').split('\n').filter(Boolean).length, 1, 'one backup');
});

test('one Git update at a time per stack: a webhook while an update runs is refused (409), not run beside it', async () => {
  const p = managed('gw17');
  const m = p.meta(); fs.writeFileSync(path.join(p.dir, '.dockgate-git.json'), JSON.stringify({ ...m, secret: 'k3y' }));
  p.push('v2\n');
  const pv = (await request(app).post(api('gw17/git/preview')).send({})).body;
  const u = await request(app).post(api('gw17/git/update')).send({ previewId: pv.previewId, mode: 'pull', redeploy: true });
  assert.strictEqual(u.status, 200);
  const w = await request(app).post(api('webhook/gw17') + '?key=k3y').send({});
  assert.strictEqual(w.status, 409, JSON.stringify(w.body));
  await waitJob(u.body.jobId);
});

// ---------------------------------------------------------------- Deploy Phase 3
test('Phase 3: files kept from the server when the folder was connected are named in the preview', async () => {
  const p = managed('kept1');
  // Connect to Git kept the server's app.txt (its registry entry)
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'git-connect.json'), JSON.stringify({ backups: [{ id: 'b1', kind: 'connect', serverId: 'local', dir: p.dir, at: 1, kept: ['app.txt'], undone: false }] }));
  fs.writeFileSync(path.join(p.dir, 'app.txt'), 'the server\'s own\n');
  p.push('v2\n');
  const pv = await request(app).post(api('kept1/git/preview')).send({});
  assert.strictEqual(pv.status, 200, JSON.stringify(pv.body));
  assert.deepStrictEqual(pv.body.keptFromServer, ['app.txt']);
  assert.ok(pv.body.changedHere.includes('app.txt'));
});

test('Phase 3: a commit made in the checkout by hand shows once in the history as "changed outside DockGate"', async () => {
  const p = managed('outside1');
  fs.writeFileSync(path.join(p.dir, 'app.txt'), 'by hand\n');
  sh(p.dir, `${G} commit -qam "hotfix on the server"`);
  const h1 = await request(app).get(api('outside1/git/history'));
  assert.strictEqual(h1.status, 200, JSON.stringify(h1.body));
  const rows = h1.body.updates.filter(r => r.mode === 'outside');
  assert.strictEqual(rows.length, 1, JSON.stringify(h1.body.updates));
  assert.deepStrictEqual([rows[0].from_commit, rows[0].to_commit], [p.c1, p.head()]);
  const h2 = await request(app).get(api('outside1/git/history'));
  assert.strictEqual(h2.body.updates.filter(r => r.mode === 'outside').length, 1, 'noted once');
});

test('review: a commit DockGate deployed through a recipe (deployedCommit written) is not "changed outside DockGate"', async () => {
  const p = managed('recipe1');
  const gmPath = path.join(p.dir, '.dockgate-git.json');
  fs.writeFileSync(gmPath, JSON.stringify({ ...p.meta(), checkoutCommit: p.c1 }));
  const c2 = p.push('v2\n');
  sh(p.dir, 'git pull -q --ff-only origin main');
  fs.writeFileSync(gmPath, JSON.stringify({ ...p.meta(), deployedCommit: c2 })); // what _recipeDeployed writes
  const h = await request(app).get(api('recipe1/git/history'));
  assert.strictEqual(h.body.updates.filter(r => r.mode === 'outside').length, 0, JSON.stringify(h.body.updates));
});

test('review: history rows of a deleted project of the same name (another repository) are no "outside" change', async () => {
  require('../../server/db').stmts.insertGitUpdate.run({ project: 'reuse1', server_id: 'local', mode: 'pull', source: 'button', branch: 'main', from_commit: 'e'.repeat(40), to_commit: 'f'.repeat(40), files: null, result: 'done', message: null, backup_branch: null, backup_patch: null, deploy: null, source_ip: null, created_at: 1 });
  const p = managed('reuse1');
  fs.writeFileSync(path.join(p.dir, '.dockgate-git.json'), JSON.stringify({ ...p.meta(), deployedCommit: '' }));
  const h = await request(app).get(api('reuse1/git/history'));
  assert.strictEqual(h.body.updates.filter(r => r.mode === 'outside').length, 0, JSON.stringify(h.body.updates));
});

test('review: kept files are found by the checkout\'s real top folder too (connected through a path with a link)', async () => {
  const p = managed('kept2');
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'git-connect.json'), JSON.stringify({ backups: [{ id: 'b2', kind: 'connect', serverId: 'local', dir: '/via/a/link/kept2', root: p.dir, at: 2, kept: ['app.txt'], undone: false }] }));
  fs.writeFileSync(path.join(p.dir, 'app.txt'), 'the server\'s own\n');
  p.push('v2\n');
  const pv = await request(app).post(api('kept2/git/preview')).send({});
  assert.deepStrictEqual(pv.body.keptFromServer, ['app.txt']);
});

test('2c: a Git update started by a person records who; the history row carries it', async () => {
  const p = managed('who1');
  p.push('v2\n');
  const pv = await request(app).post(api('who1/git/preview')).send({});
  const r = await update('who1', { previewId: pv.body.previewId, mode: 'pull' });
  assert.strictEqual(r.job.status, 'done', r.job.log);
  const h = await request(app).get(api('who1/git/history'));
  assert.strictEqual(h.body.updates[0].user, 'ali');
});

test('2c review: Redeploy (button) records who ran it', async () => {
  const p = managed('who2');
  p.push('v2\n');
  const r = await request(app).post(api('who2/redeploy')).send({});
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  await waitJob(r.body.jobId);
  const h = await request(app).get(api('who2/git/history'));
  assert.strictEqual(h.body.updates.find(u => u.mode === 'pull').user, 'ali', JSON.stringify(h.body.updates));
});

// ---------------------------------------------------------------- Deploy Phase 4: the signed stack webhook
test('Phase 4: the stack webhook takes a signed push (GitHub HMAC) for its branch; a wrong signature, another branch and a ping do not deploy; ?key= still works, marked deprecated', async () => {
  const crypto = require('node:crypto');
  const p = managed('hook4');
  fs.writeFileSync(path.join(p.dir, '.dockgate-git.json'), JSON.stringify({ ...p.meta(), secret: 'hook-secret-9' }));
  const send = (payload, headers) => request(app).post(api('webhook/hook4')).set('Content-Type', 'application/json').set(headers).send(JSON.stringify(payload));
  const sig = (body) => 'sha256=' + crypto.createHmac('sha256', 'hook-secret-9').update(body).digest('hex');
  const push = { ref: 'refs/heads/main', after: 'a'.repeat(40), repository: { full_name: 'o/r' } };
  const ok = await send(push, { 'X-GitHub-Event': 'push', 'X-Hub-Signature-256': sig(JSON.stringify(push)) });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body)); assert.ok(ok.body.jobId, JSON.stringify(ok.body));
  await waitJob(ok.body.jobId);
  const bad = await send(push, { 'X-GitHub-Event': 'push', 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) });
  assert.strictEqual(bad.status, 401);
  const other = { ...push, ref: 'refs/heads/dev' };
  const o = await send(other, { 'X-GitHub-Event': 'push', 'X-Hub-Signature-256': sig(JSON.stringify(other)) });
  assert.strictEqual(o.status, 200); assert.ok(!o.body.jobId); assert.match(o.body.ignored, /dev/);
  const ping = { zen: 'hi' };
  const pg = await send(ping, { 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': sig(JSON.stringify(ping)) });
  assert.strictEqual(pg.status, 200); assert.ok(!pg.body.jobId);
  const legacy = await request(app).post(api('webhook/hook4?key=hook-secret-9')).send({});
  assert.strictEqual(legacy.status, 200, JSON.stringify(legacy.body)); assert.strictEqual(legacy.body.deprecated, true);
  if (legacy.body.jobId) await waitJob(legacy.body.jobId);
  assert.strictEqual((await request(app).post(api('webhook/hook4')).send({})).status, 401, 'no key and no signature');
});

test('Update all: a held stack is blocked with the reason and is not pulled; an Update all pull is written as Update all', async () => {
  const { stmts } = require('../../server/db');
  const held = managed('gw20'); held.push('v2\n');
  stmts.setGitHold.run('local', 'gw20', held.c1, 'Go back', Date.now());
  const pv = (await request(app).post(api('gw20/git/preview')).send({ bulk: true })).body;
  assert.strictEqual(pv.canPull, false, JSON.stringify(pv));
  assert.match(pv.reason, /Held at/);
  const byHand = (await request(app).post(api('gw20/git/preview')).send({})).body;
  assert.strictEqual(byHand.canPull, true, 'by hand in Update from Git it can still be moved on');
  const free = managed('gw21'); const c2 = free.push('v2\n');
  const p2 = (await request(app).post(api('gw21/git/preview')).send({ bulk: true })).body;
  await update('gw21', { previewId: p2.previewId, mode: 'pull' });
  assert.strictEqual(free.head(), c2);
  assert.strictEqual((await history('gw21'))[0].source, 'update-all');
  assert.strictEqual(held.head(), held.c1, 'the held one stayed');
});

test('a folder git can not read says why - in the window and in the list (not "Not a Git-managed project")', async () => {
  fs.mkdirSync(COMPOSE_DIR, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-gw-broken-'));
  sh(dir, 'git init -q');
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'garbage\n'); // a .git that git refuses to read
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), YAML);
  fs.mkdirSync(path.join(COMPOSE_DIR, 'gwbroken'), { recursive: true });
  fs.writeFileSync(path.join(COMPOSE_DIR, 'gwbroken', '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: dir, composeFile: 'docker-compose.yml', source: 'adopt' }));
  const pv = await request(app).post(api('gwbroken/git/preview')).send({});
  assert.strictEqual(pv.status, 400, JSON.stringify(pv.body));
  assert.notStrictEqual(pv.body.error, 'Not a Git-managed or Git-connected project');
  assert.ok(pv.body.error.includes(dir), `names the folder: ${pv.body.error}`);
  const ds = require('../../server/docker'), orig = ds.listComposeProjects;
  ds.listComposeProjects = async () => []; // no Docker needed: the project comes from its record
  let list; try { list = (await request(app).get('/api/compose')).body; } finally { ds.listComposeProjects = orig; }
  const row = list.find(p => p.name === 'gwbroken');
  assert.ok(row && row.gitProblem, `the list says so too: ${JSON.stringify(row)}`);
});

test('git refusing a folder of another owner says what to do', () => {
  const t = compose._gitProblem("fatal: detected dubious ownership in repository at '/opt/stacks/app'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory /opt/stacks/app", '/opt/stacks/app');
  assert.match(t, /\/opt\/stacks\/app/);
  assert.match(t, /owner/i);
  assert.doesNotMatch(t, /safe\.directory \*/, 'never advises turning the check off for every folder');
  assert.strictEqual(compose._gitProblem('fatal: not a git repository (or any of the parent directories): .git', '/x', { hasGitDir: false }), null, 'a folder without Git is no problem');
});

test('this host, DockGate as root: git runs as the owner of a checkout that belongs to another user', { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? false : 'needs root - DockGate runs as root in its container' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-gw-owner-')); fs.chmodSync(root, 0o755);
  const bare = path.join(root, 'r.git'), src = path.join(root, 'src'), dir = path.join(root, 'app');
  sh(root, `git init -q --bare ${bare} && git --git-dir=${bare} symbolic-ref HEAD refs/heads/main && git init -q ${src}`);
  fs.writeFileSync(path.join(src, 'docker-compose.yml'), YAML); fs.writeFileSync(path.join(src, 'app.txt'), 'v1\n');
  sh(src, `${G} add -A && ${G} commit -qm one && git branch -M main && git push -q ${bare} main`);
  sh(root, `git clone -q file://${bare} ${dir}`);
  fs.writeFileSync(path.join(src, 'app.txt'), 'v2\n'); sh(src, `${G} commit -qam two && git push -q ${bare} main`);
  const c2 = sh(src, 'git rev-parse HEAD');
  // the checkout belongs to another user (an adopted stack); so does the file:// "remote" here (git reads it as that user)
  sh(root, `chown -R 1000:1000 ${dir} ${bare}`);
  fs.mkdirSync(path.join(COMPOSE_DIR, 'gwowner'), { recursive: true });
  fs.writeFileSync(path.join(COMPOSE_DIR, 'gwowner', '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: dir, composeFile: 'docker-compose.yml', source: 'adopt' }));
  const pv = await request(app).post(api('gwowner/git/preview')).send({});
  assert.ok(pv.body.previewId, `git reads the folder as its owner: ${JSON.stringify(pv.body)}`);
  await update('gwowner', { previewId: pv.body.previewId, mode: 'pull' });
  assert.strictEqual(sh(dir, `git -c safe.directory=${dir} rev-parse HEAD`), c2);
  assert.strictEqual(fs.statSync(path.join(dir, '.git', 'index')).uid, 1000, 'what git wrote belongs to the owner, not root');
  assert.strictEqual(fs.statSync(path.join(dir, 'app.txt')).uid, 1000);
});

// ---------------------------------------------------------------- a project whose folder is gone; old records
function goneProject(name, { extraFile = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-gw-gone-'));
  const bare = path.join(root, 'r.git'), src = path.join(root, 'src'), dir = path.join(root, 'app');
  sh(root, `git init -q --bare ${bare} && git init -q ${src}`);
  fs.writeFileSync(path.join(src, 'docker-compose.yml'), YAML);
  sh(src, `${G} add -A && ${G} commit -qm one && git branch -M main && git push -q ${bare} main && git clone -q file://${bare} ${dir}`);
  const rec = path.join(COMPOSE_DIR, name); fs.mkdirSync(rec, { recursive: true });
  fs.writeFileSync(path.join(rec, '.dockgate-git.json'), JSON.stringify({ repoUrl: `file://${bare}`, branch: 'main', serverId: 'local', deployMode: 'local', localDir: dir, composeFile: 'docker-compose.yml' }));
  fs.writeFileSync(path.join(rec, '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: dir, composeFile: 'docker-compose.yml', source: 'git' }));
  if (extraFile) fs.writeFileSync(path.join(rec, 'notes.txt'), 'kept here');
  fs.rmSync(dir, { recursive: true, force: true }); // deleted outside DockGate
  return { rec, dir };
}

test('a project whose folder is gone says so - in the window and on its Git card', async () => {
  const g = goneProject('gwgone1');
  const pv = await request(app).post(api('gwgone1/git/preview')).send({});
  assert.ok(pv.status >= 400, JSON.stringify(pv.body));
  assert.match(pv.body.error, /not there any more/);
  assert.ok(pv.body.error.includes(g.dir), pv.body.error);
  const info = (await request(app).get(api('gwgone1/git'))).body;
  assert.strictEqual(info.folderGone, true, JSON.stringify(info));
  assert.match(info.gitError, /not there any more/);
  const ds = require('../../server/docker'), orig = ds.listComposeProjects;
  ds.listComposeProjects = async () => [];
  let list; try { list = (await request(app).get('/api/compose')).body; } finally { ds.listComposeProjects = orig; }
  assert.strictEqual(list.find(p => p.name === 'gwgone1').folderGone, true, 'the list row says so too');
});

test('old records: the check lists projects whose folder is gone; removing keeps a copy and touches nothing else', async () => {
  const ds = require('../../server/docker'), orig = ds.listComposeProjects;
  ds.listComposeProjects = async () => [];
  const GA = require('../../server/git-access');
  try {
    goneProject('gwgone2'); goneProject('gwgone3', { extraFile: true });
    GA.set('local', 'gwgone2', { method: 'token', token: 'tok-GONE-1', host: 'git.example.invalid' });
    const alive = managed('gwalive');
    const chk = await request(app).get(api('stale?server=local'));
    assert.strictEqual(chk.status, 200, JSON.stringify(chk.body));
    const byName = Object.fromEntries(chk.body.records.map(r => [r.project, r]));
    assert.strictEqual(byName.gwgone2.state, 'gone');
    assert.strictEqual(byName.gwalive && byName.gwalive.state, 'stopped', 'a project with its folder but no containers: shown for a look, not to remove');
    const rm = await request(app).post(api('stale/remove')).send({ server: 'local', projects: ['gwgone2', 'gwgone3', 'gwalive'] });
    assert.strictEqual(rm.status, 200, JSON.stringify(rm.body));
    assert.deepStrictEqual(rm.body.removed, ['gwgone2']);
    assert.deepStrictEqual(rm.body.refused.map(x => x.project).sort(), ['gwalive', 'gwgone3']);
    assert.ok(!fs.existsSync(path.join(COMPOSE_DIR, 'gwgone2')), 'its record is gone');
    assert.ok(fs.existsSync(path.join(COMPOSE_DIR, 'gwgone3', 'notes.txt')), 'DockGate\'s folder with other files stays');
    assert.ok(fs.existsSync(alive.dir), 'a live project stays');
    assert.strictEqual(GA.get('local', 'gwgone2').token, '', 'its saved token went too');
    assert.ok(fs.existsSync(path.join(rm.body.backup, 'gwgone2', '.dockgate-git.json')), 'a copy of the record is kept');
  } finally { ds.listComposeProjects = orig; }
});

test('old records on an SSH server: one call asks for every folder; a folder gone but still with containers is not removed', async () => {
  const { db } = require('../../server/db');
  db.prepare("INSERT OR REPLACE INTO servers (id, type, host, port, username) VALUES ('srvst', 'ssh', '127.0.0.1', 22, 'deploy')").run();
  for (const [name, folder] of [['stgone', '/home/deploy/gone'], ['strun', '/home/deploy/run'], ['stok', '/home/deploy/ok']]) {
    fs.mkdirSync(path.join(COMPOSE_DIR, name), { recursive: true });
    fs.writeFileSync(path.join(COMPOSE_DIR, name, '.dockgate-deploy.json'), JSON.stringify({ mode: 'remote', serverId: 'srvst', remotePath: folder, composeFile: 'docker-compose.yml', source: 'folder' }));
  }
  const RC = require('../../server/remote-compose'), orig = RC.execRemote, cmds = [];
  RC.execRemote = async (_s, cmd) => {
    cmds.push(cmd);
    if (cmd.startsWith('docker ps')) return { code: 0, stdout: 'strun\nstok\nstok\n', stderr: '' };
    const folders = [...cmd.matchAll(/\[ -d '([^']+)' \]/g)].map(m => m[1]);
    return { code: 0, stdout: folders.map(f => (f === '/home/deploy/ok' ? 'Y' : 'N')).join('\n') + '\n', stderr: '' };
  };
  try {
    const chk = (await request(app).get(api('stale?server=srvst'))).body;
    assert.ok(chk.records, JSON.stringify(chk));
    const st = Object.fromEntries(chk.records.map(r => [r.project, r.state]));
    assert.deepStrictEqual(st, { stgone: 'gone', strun: 'gone-running' }, JSON.stringify(chk));
    assert.strictEqual(cmds.filter(c => c.includes('[ -d ')).length, 1, 'one SSH call for all folders');
    const rm = (await request(app).post(api('stale/remove')).send({ server: 'srvst', projects: ['stgone', 'strun'] })).body;
    assert.deepStrictEqual(rm.removed, ['stgone']);
    assert.match(rm.refused[0].reason, /containers/);
    assert.ok(fs.existsSync(path.join(COMPOSE_DIR, 'strun')));
  } finally { RC.execRemote = orig; }
});

test('an SSH key already on another GitHub repository: DockGate says where (GitHub takes a deploy key into one repository)', async () => {
  const GA = require('../../server/git-access');
  const rec = (name, repoUrl, keyId) => {
    fs.mkdirSync(path.join(COMPOSE_DIR, name), { recursive: true });
    fs.writeFileSync(path.join(COMPOSE_DIR, name, '.dockgate-git.json'), JSON.stringify({ repoUrl, branch: 'main', keyId, serverId: 'srvk', deployMode: 'remote', remotePath: `/srv/${name}` }));
  };
  rec('kshop', 'git@github.com:acme/shop.git', '7');
  rec('kshop2', 'https://github.com/acme/shop', '7');        // the same repository: fine
  rec('kgl', 'git@gitlab.com:acme/other.git', '7');          // GitLab takes one key into many projects: fine
  GA.set('srvk', 'kadopt', { method: 'key', keyId: '7' });   // a stack given the key in Git > Access (no record of its repository)
  const used = (await request(app).get(api('key-usages?key=7&repo=' + encodeURIComponent('git@github.com:acme/blog.git')))).body;
  assert.deepStrictEqual(used.others.map(o => o.project), ['kshop', 'kshop2'], JSON.stringify(used));
  assert.match(used.message, /kshop/);
  assert.match(used.message, /acme\/shop/);
  assert.match(used.message, /one repository/);
  const same = (await request(app).get(api('key-usages?key=7&repo=' + encodeURIComponent('git@github.com:acme/shop.git')))).body;
  assert.deepStrictEqual(same.others, [], 'the same repository is no conflict');
  const gl = (await request(app).get(api('key-usages?key=7&repo=' + encodeURIComponent('git@gitlab.com:acme/x.git')))).body;
  assert.deepStrictEqual(gl.others, [], 'only GitHub has the one-repository rule');
});

test('a key for one repository: made in the store, named after it, with the page of the host where it is added', async () => {
  const gh = await request(app).post(api('repo-key')).send({ repoUrl: 'git@github.com:acme/shop.git' });
  assert.strictEqual(gh.status, 200, JSON.stringify(gh.body));
  assert.match(gh.body.key.public_key, /^ssh-ed25519 /);
  assert.match(gh.body.key.name, /acme\/shop/);
  assert.strictEqual(gh.body.addUrl, 'https://github.com/acme/shop/settings/keys/new');
  assert.strictEqual(gh.body.repoUrl, 'git@github.com:acme/shop.git');
  const fromHttps = (await request(app).post(api('repo-key')).send({ repoUrl: 'https://github.com/acme/blog' })).body;
  assert.strictEqual(fromHttps.repoUrl, 'git@github.com:acme/blog.git', 'a key needs the SSH URL: given back');
  assert.strictEqual((await request(app).post(api('repo-key')).send({ repoUrl: 'git@gitlab.com:team/app.git' })).body.addUrl, 'https://gitlab.com/team/app/-/settings/repository');
  assert.strictEqual((await request(app).post(api('repo-key')).send({ repoUrl: 'git@bitbucket.org:team/app.git' })).body.addUrl, 'https://bitbucket.org/team/app/admin/access-keys/');
  assert.strictEqual((await request(app).post(api('repo-key')).send({ repoUrl: 'not a url' })).status, 400);
  const keys = require('../../server/db').stmts.getSshKeys ? require('../../server/db').stmts.getSshKeys.all() : [];
  if (keys.length) assert.ok(keys.some(k => k.id === gh.body.key.id));
});

test('the Git card says where Git is, how DockGate reaches the repository, and the last update', async () => {
  const GA = require('../../server/git-access');
  const p = managed('gwwhere');
  let g = (await request(app).get(api('gwwhere/git'))).body;
  assert.strictEqual(g.where.kind, 'host', JSON.stringify(g.where));
  assert.strictEqual(g.where.folder, p.dir);
  assert.match(g.where.label, /this DockGate host/i);
  assert.strictEqual(g.access.method, 'server');
  assert.strictEqual(g.lastUpdate, null);
  GA.set('local', 'gwwhere', { method: 'token', token: 'tok-WHERE-1', host: 'github.com' });
  g = (await request(app).get(api('gwwhere/git'))).body;
  assert.strictEqual(g.access.method, 'token');
  assert.match(g.access.label, /github\.com/);
  assert.doesNotMatch(JSON.stringify(g), /tok-WHERE-1/, 'never the token');
  p.push('v2\n');
  const pv = (await request(app).post(api('gwwhere/git/preview')).send({})).body;
  GA.set('local', 'gwwhere', { method: 'server' });
  await update('gwwhere', { previewId: pv.previewId, mode: 'pull' });
  g = (await request(app).get(api('gwwhere/git'))).body;
  assert.strictEqual(g.lastUpdate.result, 'done');
  assert.ok(g.lastUpdate.at > 0);
});

test('Git health check: every Git project of the server - where, access, a key on another repository, does it reach the repository', async () => {
  const ds = require('../../server/docker'), orig = ds.listComposeProjects;
  ds.listComposeProjects = async () => [];
  try {
    managed('ghok');                              // reaches its repository
    goneProject('ghgone');                        // its folder is gone
    const bad = managed('ghbad');                 // its repository is not there
    fs.writeFileSync(path.join(bad.dir, '.dockgate-git.json'), JSON.stringify({ ...bad.meta(), repoUrl: 'file:///nonexistent/repo.git' }));
    require('node:child_process').execSync(`git -C ${bad.dir} remote set-url origin file:///nonexistent/repo.git`);
    const r = await request(app).get(api('git-health?server=local'));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const by = Object.fromEntries(r.body.projects.map(p => [p.project, p]));
    assert.strictEqual(by.ghok.reach, 'ok', JSON.stringify(by.ghok));
    assert.strictEqual(by.ghok.where.kind, 'host');
    assert.strictEqual(by.ghok.access.method, 'server');
    assert.strictEqual(by.ghgone.state, 'gone');
    assert.match(by.ghgone.problem, /not there any more/);
    assert.strictEqual(by.ghbad.reach, 'failed');
    assert.ok(by.ghbad.problem, 'says why');
  } finally { ds.listComposeProjects = orig; }
});

test('git window: files in the way (copied here outside Git) - set aside on the person\'s word, Pull goes on, Undo puts them back', async () => {
  const p = managed('gwaside');
  // the repository gains two files; one was copied here by hand already (same content), one differs
  const bareOf = JSON.parse(fs.readFileSync(path.join(p.dir, '.dockgate-git.json'), 'utf8')).repoUrl.replace('file://', '');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-gw-w-'));
  sh(work, `git clone -q file://${bareOf} w`);
  const w = path.join(work, 'w');
  fs.mkdirSync(path.join(w, 'apps', '(panel)', '[ws]'), { recursive: true });
  fs.writeFileSync(path.join(w, 'apps', '(panel)', '[ws]', 'page.tsx'), 'export default 1\n');
  fs.writeFileSync(path.join(w, 'new.txt'), 'from repo\n');
  sh(w, `${G} add -A && ${G} commit -qm 'two new files' && git push -q origin main`);
  fs.mkdirSync(path.join(p.dir, 'apps', '(panel)', '[ws]'), { recursive: true });
  fs.writeFileSync(path.join(p.dir, 'apps', '(panel)', '[ws]', 'page.tsx'), 'export default 1\n'); // same as the update
  fs.writeFileSync(path.join(p.dir, 'new.txt'), 'mine\n');                                        // differs

  let pv = await request(app).post(api('gwaside/git/preview')).send({});
  assert.strictEqual(pv.body.canPull, false);
  assert.deepStrictEqual(pv.body.inTheWaySame, ['apps/(panel)/[ws]/page.tsx']);
  assert.deepStrictEqual(pv.body.inTheWayDifferent, ['new.txt']);
  // without the person's word nothing moves
  let u = await update('gwaside', { previewId: pv.body.previewId, mode: 'pull' });
  assert.strictEqual(u.status, 200); assert.strictEqual(u.job.status, 'error');
  assert.strictEqual(p.read('new.txt'), 'mine\n');
  // a count that is not what the preview showed: refused
  pv = await request(app).post(api('gwaside/git/preview')).send({});
  u = await update('gwaside', { previewId: pv.body.previewId, mode: 'pull', moveAside: true, moveCount: 1 });
  assert.strictEqual(u.status, 409);
  // with it: the files are set aside, Pull goes on
  pv = await request(app).post(api('gwaside/git/preview')).send({});
  u = await update('gwaside', { previewId: pv.body.previewId, mode: 'pull', moveAside: true, moveCount: 2 });
  assert.strictEqual(u.job.status, 'done', u.job && u.job.log);
  assert.match(u.job.log, /Set aside 2 files/);
  assert.strictEqual(p.read('new.txt'), 'from repo\n');
  assert.strictEqual(p.read('.env'), 'SECRET=keep\n', 'other files outside Git are not touched');
  const row = (await history('gwaside'))[0];
  assert.ok(row.backup_branch, 'a Pull that set files aside can be undone');
  assert.strictEqual(fs.readFileSync(path.join(p.dir, '.git', 'dockgate-aside', row.backup_branch, 'new.txt'), 'utf8'), 'mine\n');
  // Undo: the commit before, and the files back where they were
  const un = await request(app).post(api('gwaside/git/undo')).send({ historyId: row.id });
  assert.strictEqual(un.status, 200, JSON.stringify(un.body));
  const uj = await waitJob(un.body.jobId);
  assert.strictEqual(uj.status, 'done', uj.log);
  assert.strictEqual(p.head(), p.c1);
  assert.strictEqual(p.read('new.txt'), 'mine\n');
  assert.strictEqual(p.read('apps/(panel)/[ws]/page.tsx'), 'export default 1\n');
});
