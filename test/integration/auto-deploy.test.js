// One automatic deploy per project (the stack page > Automation): when (by hand, on every push, on a schedule only
// when there is a new commit), a check of the site after it, going back when it fails - kept as the deploy recipe of
// the project. The same commit is deployed once, whatever saw it: the recipe's webhook, the older webhook address, a
// schedule, a Git sync schedule. Real Git repositories; the docker commands are recorded, not run.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-auto-deploy-'));

const { test, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const express = require('express');
const request = require('supertest');
const { execSync } = require('node:child_process');
const { db, stmts } = require('../../server/db');
const TK = require('../../server/tasks');
const R = require('../../server/task-recipes');
const compose = require('../../server/routes/compose');
const { COMPOSE_DIR, writeDeployMeta } = require('../../server/routes/compose-shared');

const app = express();
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use((req, res, next) => { req.userId = 'ali'; next(); });
app.use('/api/hooks', require('../../server/routes/hooks'));
app.use('/api/tasks', require('../../server/routes/tasks'));
app.use('/api/compose', compose);

const ups = []; let failUps = 0; // docker commands; how many of the next ones fail
const realShell = TK.runShell;
TK.runShell = async (job, cmd, opts) => {
  if (!/docker compose/.test(cmd)) return realShell(job, cmd, opts);
  ups.push(cmd);
  if (failUps > 0) { failUps--; return 1; }
  return 0;
};
const sh = (cwd, cmd) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const AS = '-c user.name=t -c user.email=t@t';
const tmp = [];
const mk = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); tmp.push(d); return d; };
after(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });
async function finished(id) { for (let i = 0; i < 400; i++) { const l = TK.runLog(id); if (l.status !== 'running') return l; await new Promise(r => setTimeout(r, 25)); } throw new Error('the run did not end'); }
const runsOf = (dir) => db.prepare("SELECT * FROM task_runs WHERE dir = ? AND kind = 'recipe' ORDER BY started_at").all(dir);
const record = (name) => JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, name, '.dockgate-git.json'), 'utf8'));
const setRecord = (name, patch) => fs.writeFileSync(path.join(COMPOSE_DIR, name, '.dockgate-git.json'), JSON.stringify({ ...record(name), ...patch }));

/** A repository deployed on this host as <name>: at its top, or only in app/ (sub); `more` adds a second stack in db/. */
function shop(name, { sub = '', more = false } = {}) {
  const bare = path.join(mk('dg-bare-'), 'r.git'), src = mk('dg-src-');
  sh(os.tmpdir(), `git init -q --bare ${bare}`);
  const own = path.posix.join(sub, 'docker-compose.yml'), files = [own, ...(more ? ['db/docker-compose.yml'] : [])];
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true }); fs.writeFileSync(path.join(src, f), 'services: {}\n'); }
  sh(src, `git init -q && git add . && git ${AS} commit -qm one && git branch -M main && git push -q ${bare} main && git --git-dir=${bare} symbolic-ref HEAD refs/heads/main`);
  const dir = path.join(COMPOSE_DIR, name);
  fs.mkdirSync(COMPOSE_DIR, { recursive: true });
  sh(COMPOSE_DIR, `git clone -q -b main ${bare} ${dir}`);
  const stacks = [{ name, composeFile: own }, ...(more ? [{ name: `${name}-db`, composeFile: 'db/docker-compose.yml' }] : [])];
  for (const s of stacks) writeDeployMeta(s.name, { mode: 'local', serverId: 'local', workingDir: path.join(dir, path.dirname(s.composeFile)), composeFile: path.basename(s.composeFile), source: 'git' });
  const one = sh(dir, 'git rev-parse HEAD');
  fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: `file://${bare}`, branch: 'main', serverId: 'local', deployMode: 'local', localDir: dir, deployedCommit: one, secret: 'k3y', composeFile: own, plan: { createNets: [], stacks } }));
  const push = (text) => { fs.writeFileSync(path.join(src, own), `services: {} # ${text}\n`); sh(src, `git add . && git ${AS} commit -qm ${text} && git push -q ${bare} main`); return sh(src, 'git rev-parse HEAD'); };
  ups.length = 0; failUps = 0;
  return { name, dir, bare, one, push, head: () => sh(dir, 'git rev-parse HEAD') };
}
const quiet = { notify: { fail: false } };
const WHOLE = { name: 'Deploy', steps: [{ type: 'project_deploy' }], onFail: [{ type: 'project_back' }], settings: quiet };
const EVERY_MINUTE = '* * * * *';
const auto = (name) => `/api/compose/${name}/auto-deploy`;
const get = async (name) => { const r = await request(app).get(auto(name)); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const put = async (name, body) => { const r = await request(app).put(auto(name)).send(body); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const github = (sha, branch = 'main') => ({ ref: `refs/heads/${branch}`, after: sha, head_commit: { id: sha, message: 'a push' }, pusher: { name: 'ali' }, repository: { full_name: 'o/r', url: 'https://api.github.com/repos/o/r' } });
/** A signed GitHub push to a webhook address. */
function deliver(url, secret, body) {
  const raw = JSON.stringify(body);
  return request(app).post(url).set('Content-Type', 'application/json').set('X-GitHub-Event', 'push').set('X-GitHub-Delivery', crypto.randomUUID())
    .set('X-Hub-Signature-256', `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`).send(raw);
}

// ---------------------------------------------------------------- a schedule: only a new commit
test('a schedule "only when there is a new commit": nothing new starts nothing, a new commit is deployed, then not again', async () => {
  const p = shop('news');
  const rec = R.save('local', p.dir, { ...WHOLE, schedule: EVERY_MINUTE, settings: { ...quiet, onlyNew: true } });
  assert.equal(R.get(rec.id).settings.onlyNew, true);
  assert.equal((await R.checkNew(rec.id)).state, 'same');
  assert.equal(runsOf(p.dir).length, 0);
  const to = p.push('two');
  const out = await R.checkNew(rec.id);
  assert.equal(out.state, 'started', JSON.stringify(out)); assert.equal(out.sha, to);
  assert.equal((await finished(out.run)).status, 'ok');
  assert.equal(record('news').deployedCommit, to);
  assert.equal((await R.checkNew(rec.id)).state, 'same');
  assert.equal(runsOf(p.dir).length, 1);
  assert.equal(runsOf(p.dir)[0].trigger, 'schedule');
});

test('the clock uses it: a tick checks first; a schedule without the choice deploys every time, as before', async () => {
  const p = shop('ticks'), plain = shop('ticksall');
  const a = R.save('local', p.dir, { ...WHOLE, schedule: EVERY_MINUTE, settings: { ...quiet, onlyNew: true } });
  const b = R.save('local', plain.dir, { ...WHOLE, schedule: EVERY_MINUTE });
  R.tick(Date.now() + 120000);
  for (let i = 0; i < 200 && !(R.lastCheck(a.id) && runsOf(plain.dir).length); i++) await new Promise(r => setTimeout(r, 25));
  assert.equal(R.lastCheck(a.id).state, 'same');
  assert.equal(runsOf(p.dir).length, 0); assert.equal(runsOf(plain.dir).length, 1);
  await finished(runsOf(plain.dir)[0].id);
  R.remove(a.id); R.remove(b.id);
});

test('a commit that failed and went back is not tried again by the schedule; the next commit is', async () => {
  const p = shop('tried');
  const rec = R.save('local', p.dir, { ...WHOLE, schedule: EVERY_MINUTE, settings: { ...quiet, onlyNew: true } });
  p.push('bad'); failUps = 1;
  const out = await R.checkNew(rec.id);
  assert.equal((await finished(out.run)).status, 'failed');
  assert.equal(p.head(), p.one);
  const again = await R.checkNew(rec.id);
  assert.equal(again.state, 'failed_before', JSON.stringify(again)); assert.match(again.message, /failed/);
  const good = p.push('good');
  const next = await R.checkNew(rec.id);
  assert.equal(next.state, 'started', JSON.stringify(next));
  assert.equal((await finished(next.run)).status, 'ok'); assert.equal(p.head(), good);
});

test('the schedule leaves a held project, says why a changed copy can not update, and reports a repository it can not read', async () => {
  const p = shop('stuck');
  const rec = R.save('local', p.dir, { ...WHOLE, schedule: EVERY_MINUTE, settings: { ...quiet, onlyNew: true } });
  const to = p.push('two');
  stmts.setGitHold.run('local', 'stuck', p.one, 'Go back', Date.now());
  assert.equal((await R.checkNew(rec.id)).state, 'held');
  stmts.clearGitHold.run('local', 'stuck');
  fs.writeFileSync(path.join(p.dir, 'docker-compose.yml'), 'services: {} # changed here\n');
  const first = await R.checkNew(rec.id);
  if (first.run) await finished(first.run);
  const n = runsOf(p.dir).length;
  const again = await R.checkNew(rec.id);
  assert.equal(again.state, 'refused', JSON.stringify(again)); assert.equal(runsOf(p.dir).length, n, 'not a failed run every time');
  sh(p.dir, 'git checkout docker-compose.yml');
  const ok = await R.checkNew(rec.id); // put right on the server: the same commit goes through
  assert.equal(ok.state, 'started', JSON.stringify(ok)); await finished(ok.run); assert.equal(p.head(), to);
  fs.renameSync(p.bare, `${p.bare}.gone`);
  const bad = await R.checkNew(rec.id);
  assert.equal(bad.state, 'error'); assert.ok(bad.message);
});

test('"only when there is a new commit" needs the step that knows the project', () => {
  const d = mk('dg-plain-');
  assert.throws(() => R.save('local', d, { name: 'x', steps: [{ type: 'compose_up' }], schedule: EVERY_MINUTE, settings: { onlyNew: true } }), /new commit/);
});

// ---------------------------------------------------------------- the same commit once
test('one push seen by the recipe webhook and by the older address is deployed once', async () => {
  const p = shop('twice');
  const rec = R.save('local', p.dir, WHOLE); const h = R.enableHook(rec.id);
  const to = p.push('two');
  const a = await deliver(`/api/hooks/deploy/${h.hookId}`, h.secret, github(to));
  assert.ok(a.body.run, JSON.stringify(a.body)); await finished(a.body.run);
  const b = await deliver('/api/compose/webhook/twice', 'k3y', github(to));
  assert.equal(b.status, 200); assert.match(b.body.ignored || '', /deployed/, JSON.stringify(b.body));
  assert.equal(runsOf(p.dir).length, 1);
});

test('a commit that is live already: a late push webhook starts nothing and says so; a deploy by hand does', async () => {
  const p = shop('live');
  const rec = R.save('local', p.dir, WHOLE); const h = R.enableHook(rec.id);
  const a = await deliver(`/api/hooks/deploy/${h.hookId}`, h.secret, github(p.one));
  assert.equal(a.status, 202); assert.match(a.body.ignored || '', /deployed already/, JSON.stringify(a.body));
  assert.equal(runsOf(p.dir).length, 0);
  const said = [];
  const out = await R.run(rec.id, { trigger: 'webhook:github', git: { sha: p.one, branch: 'main' }, status: async (s) => { said.push(s); } });
  assert.equal(out.same, true); assert.deepEqual(said, ['success'], 'the commit is not left waiting');
  await R.checkNew(rec.id); assert.equal(R.lastCheck(rec.id).state, 'same');
  const m = await R.run(rec.id, { trigger: 'manual' });
  assert.equal((await finished(m.id)).status, 'ok');
  assert.equal(R.lastCheck(rec.id), null, 'what a look said before a deploy by hand is out of date');
});

test('a push to another branch does not restart the project', async () => {
  const p = shop('branch');
  const rec = R.save('local', p.dir, WHOLE); const h = R.enableHook(rec.id); // no branch filter, as 2.93.165 made them
  const r = await deliver(`/api/hooks/deploy/${h.hookId}`, h.secret, github('b'.repeat(40), 'dev'));
  assert.equal(r.status, 202); assert.match(r.body.ignored || '', /branch dev/, JSON.stringify(r.body));
  assert.equal(runsOf(p.dir).length, 0);
});

test('the older address without a recipe: the commit that is live is not deployed again', async () => {
  const p = shop('simple');
  const r = await deliver('/api/compose/webhook/simple', 'k3y', github(p.one));
  assert.match(r.body.ignored || '', /deployed already/, JSON.stringify(r.body)); assert.ok(!r.body.jobId);
});

test('the older address runs the recipe at the top of the project also when its compose file is in a subfolder', async () => {
  const p = shop('deep', { sub: 'app' });
  R.save('local', p.dir, WHOLE);
  const to = p.push('two');
  const r = await deliver('/api/compose/webhook/deep', 'k3y', github(to));
  assert.equal(r.body.recipe, 'Deploy', JSON.stringify(r.body)); // with its checks and going back
  await finished(r.body.run);
  assert.equal(record('deep').deployedCommit, to);
  assert.equal((await request(app).post('/api/compose/webhook/deep?key=k3y').set('X-GitHub-Event', 'push').send(github(to))).body.ignored !== undefined, true, 'the old ?key= form too');
});

test('a Git sync schedule does not deploy again what failed and went back', async () => {
  const p = shop('synced');
  R.save('local', p.dir, WHOLE);
  p.push('bad'); failUps = 1;
  assert.equal((await compose.scheduledGitSync('local', ['synced']))[0].status, 'error');
  const n = runsOf(p.dir).length;
  const again = (await compose.scheduledGitSync('local', ['synced']))[0];
  assert.equal(again.status, 'waiting', JSON.stringify(again)); assert.equal(runsOf(p.dir).length, n);
});

// ---------------------------------------------------------------- going back
test('a failed check of the site goes back, and DockGate knows which version runs', async () => {
  const p = shop('checked');
  const srv = http.createServer((q, r) => { r.statusCode = 500; r.end('no'); }); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const rec = R.save('local', p.dir, { ...WHOLE, steps: [{ type: 'project_deploy' }, { type: 'check_url', url: `http://127.0.0.1:${srv.address().port}/`, tries: 1, every: 1 }] });
    p.push('two');
    const { id } = await R.run(rec.id, { trigger: 'webhook:github' });
    assert.equal((await finished(id)).status, 'failed');
    assert.equal(p.head(), p.one);
    assert.equal(record('checked').deployedCommit, p.one, 'not the version that was taken back');
    const row = db.prepare("SELECT * FROM compose_deploys WHERE project = 'checked' ORDER BY id DESC").get();
    assert.match(row.error, new RegExp(`went back to ${p.one.slice(0, 7)}`), 'the list of deploys says what runs now');
    R.save('local', p.dir, { ...WHOLE, schedule: EVERY_MINUTE, settings: { ...quiet, onlyNew: true } }, rec.id);
    assert.equal((await R.checkNew(rec.id)).state, 'failed_before');
  } finally { srv.close(); }
});

// ---------------------------------------------------------------- the one card
test('the card of a project without an automatic deploy: by hand only, what can be turned on, the older address', async () => {
  shop('card', { more: true });
  const s = await get('card-db'); // from the page of any of its stacks
  assert.equal(s.recipe, null); assert.equal(s.push, false); assert.equal(s.schedule, null);
  assert.deepEqual([s.project, s.stacks, s.branch, s.canWhole], ['card', ['card', 'card-db'], 'main', true]);
  assert.deepEqual(s.oldHook, { project: 'card' });
  assert.ok(!JSON.stringify(s).includes('k3y'), 'no secret in it');
});

test('turned on: one recipe at the top of the project - push, a schedule for new commits, the check, going back', async () => {
  const p = shop('seton', { more: true });
  const s = await put('seton-db', { push: true, schedule: '*/15 * * * *', onlyNew: true, checkUrl: 'https://shop.example.com/health', back: true });
  const r = R.get(s.recipe.id);
  assert.equal(r.dir, p.dir);
  assert.deepEqual(r.steps.map(x => x.type), ['project_deploy', 'check_url']); assert.equal(r.steps[1].url, 'https://shop.example.com/health');
  assert.deepEqual(r.onFail.map(x => x.type), ['project_back']);
  assert.ok(r.hook); assert.equal(r.hookBranch, 'main'); assert.equal(r.schedule, '*/15 * * * *'); assert.equal(r.settings.onlyNew, true);
  const g = await get('seton');
  assert.deepEqual([g.push, g.schedule, g.onlyNew, g.checkUrl, g.back, g.whole, g.recipe.custom], [true, '*/15 * * * *', true, 'https://shop.example.com/health', true, true, false]);
  // one change leaves the rest - also the webhook that is in the repository
  const g2 = await put('seton', { checkUrl: '', schedule: null });
  assert.deepEqual([g2.push, g2.schedule, g2.checkUrl, g2.back], [true, null, '', true]);
  assert.equal(R.get(s.recipe.id).hook.id, r.hook.id); assert.equal(g2.recipe.id, s.recipe.id);
  const off = await put('seton', { push: false, back: false });
  assert.equal(off.push, false); assert.equal(R.get(s.recipe.id).hook, null); assert.deepEqual(R.get(s.recipe.id).onFail, []);
});

test('a wrong address to check or a wrong schedule is refused and changes nothing', async () => {
  const p = shop('wrong');
  for (const body of [{ push: true, checkUrl: 'shop.example.com' }, { push: true, schedule: 'now and then' }, { push: true, checkUrl: 'http://x/$(id) y' }]) {
    const r = await request(app).put(auto('wrong')).send(body);
    assert.equal(r.status, 400, JSON.stringify(body)); assert.ok(r.body.error);
  }
  assert.equal(R.list('local', p.dir).length, 0);
});

test('a recipe with steps of its own: the card changes when it runs, never its steps', async () => {
  const p = shop('custom');
  const steps = [{ type: 'project_deploy' }, { type: 'command', cmd: 'echo warm up' }];
  const rec = R.save('local', p.dir, { ...WHOLE, steps, settings: { notify: { fail: false, ok: true }, timeoutMin: 9 } });
  let s = await get('custom');
  assert.equal(s.recipe.custom, true); assert.equal(s.recipe.steps.length, 2);
  s = await put('custom', { push: true, schedule: '0 3 * * *', onlyNew: true, checkUrl: 'https://x.example', back: false });
  const r = R.get(rec.id);
  assert.deepEqual(r.steps.map(x => x.type), ['project_deploy', 'command']); assert.deepEqual(r.onFail.map(x => x.type), ['project_back']);
  assert.deepEqual([r.settings.timeoutMin, r.settings.notify.ok, r.settings.onlyNew, r.schedule, !!r.hook], [9, true, true, '0 3 * * *', true]);
});

test('a recipe of an earlier version updates its folder only: it becomes the deploy of the whole project when asked, not by itself', async () => {
  const p = shop('older');
  const rec = R.save('local', p.dir, { name: 'Deploy', steps: [{ type: 'git_pull', branch: 'main' }, { type: 'compose_up', build: false }], onFail: [{ type: 'git_back' }, { type: 'compose_up', build: false }], settings: quiet });
  let s = await put('older', { push: true, checkUrl: 'https://a.example' });
  assert.deepEqual(R.get(rec.id).steps.map(x => [x.type, x.branch, x.build].filter(v => v !== undefined)), [['git_pull', 'main'], ['compose_up', false], ['check_url']], 'its steps keep their own choices');
  assert.deepEqual([s.whole, s.canWhole, s.back], [false, true, true]);
  s = await put('older', { whole: true });
  assert.deepEqual(R.get(rec.id).steps.map(x => x.type), ['project_deploy', 'check_url']); assert.deepEqual(R.get(rec.id).onFail.map(x => x.type), ['project_back']);
  assert.equal(s.whole, true); assert.equal(s.push, true);
});

test('a stack DockGate did not clone: the folder the page gives, Git pull only when it is a Git checkout', async () => {
  const d = mk('dg-plain-');
  fs.writeFileSync(path.join(d, 'docker-compose.yml'), 'services: {}\n');
  const r = await request(app).put(auto('plainstack')).send({ dir: d, back: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(R.get(r.body.recipe.id).steps.map(x => x.type), ['compose_up']);
  assert.deepEqual([r.body.canWhole, r.body.back, r.body.oldHook], [false, false, null]);
  assert.equal((await request(app).get(`${auto('plainstack')}?dir=${encodeURIComponent(d)}`)).body.recipe.id, r.body.recipe.id);
  assert.equal((await request(app).get(auto('nothing-known'))).body.dir, null);
});

// ---------------------------------------------------------------- one history
test('every deploy of the project is in one list, on the page of each of its stacks, with what started it and its run', async () => {
  const p = shop('story', { more: true });
  const s = await put('story', { push: true, back: true });
  const h = R.hookSecret(s.recipe.id), to = p.push('two');
  const a = await deliver(`/api/hooks/deploy/${h.hookId}`, h.secret, github(to)); await finished(a.body.run);
  const m = await request(app).post(`/api/tasks/recipes/${s.recipe.id}/run`).send({}); await finished(m.body.id);
  let rows = [];
  for (let i = 0; i < 100 && rows.length < 2; i++) { rows = (await request(app).get('/api/compose/story-db/deploys')).body.deploys; if (rows.length < 2) await new Promise(r => setTimeout(r, 25)); }
  const what = rows.map(d => JSON.parse(d.details)).map(x => [x.trigger, x.run, x.by]);
  assert.deepEqual(what, [['manual', m.body.id, 'ali'], ['webhook:github', a.body.run, 'ali']]);
  assert.equal(rows[1].git_commit, to);
  assert.ok(rows.every(d => !d.has_files), 'the files of another stack are not offered here');
  assert.equal((await request(app).get('/api/compose/story/deploys')).body.deploys.length, 2);
});

test('an update from the window starts every stack: it is in the deploys of each of them, with who did it', async () => {
  const p = shop('winhist', { more: true }); p.push('two');
  const pv = await request(app).post('/api/compose/winhist/git/preview').send({});
  assert.ok(pv.body.previewId, JSON.stringify(pv.body));
  const up = await request(app).post('/api/compose/winhist/git/update').send({ previewId: pv.body.previewId, mode: 'pull', redeploy: true });
  assert.equal(up.status, 200, JSON.stringify(up.body)); // without a Docker daemon the start fails - a deploy that failed is listed too
  let rows = [];
  for (let i = 0; i < 600 && !rows.length; i++) { rows = (await request(app).get('/api/compose/winhist-db/deploys')).body.deploys; if (!rows.length) await new Promise(r => setTimeout(r, 50)); }
  assert.equal(rows.length, 1); assert.equal(JSON.parse(rows[0].details).by, 'ali');
});
