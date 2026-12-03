// Deploy Phase 2a: new projects on DockGate's own host go "On the server" - into STACKS_DIR/<name> (mounted at the
// same path in DockGate's container) - for folder and Git deploys; delete with files removes only that folder.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-stacks-test-'));
const STACKS = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-stacks-'));
process.env.STACKS_DIR = STACKS;
process.env.GIT_SSL_NO_VERIFY = 'true'; // the HTTPS test server below is self-signed (read when compose.js loads)

const { test, after } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { execSync } = require('node:child_process');
const { COMPOSE_DIR } = require('../../server/routes/compose-shared');

const app = express();
app.use(express.json());
app.use('/api/compose', require('../../server/routes/compose'));

const sh = (cwd, cmd) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const G = 'git -c user.name=t -c user.email=t@t';
const YAML = 'services:\n  web:\n    image: nginx\n    volumes:\n      - ./data:/data\n';
const api = (p) => `/api/compose/${p}`;
async function waitJob(id) {
  let job;
  for (let i = 0; i < 300; i++) { job = (await request(app).get(api(`deploy-job/${id}`))).body; if (job.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); }
  return job;
}

// a read-only "dumb HTTP" Git server for a bare repository (the deploy form takes http(s) / ssh URLs only)
const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-httpgit-'));
const bare = path.join(repoRoot, 'r.git'), src = path.join(repoRoot, 'src');
sh(repoRoot, `git init -q --bare ${bare} && git --git-dir=${bare} symbolic-ref HEAD refs/heads/main && git init -q ${src}`);
fs.writeFileSync(path.join(src, 'docker-compose.yml'), YAML); fs.writeFileSync(path.join(src, 'app.txt'), 'v1\n');
sh(src, `${G} add -A && ${G} commit -qm one && git branch -M main && git push -q ${bare} main && git --git-dir=${bare} update-server-info`);
const push = (text) => { fs.writeFileSync(path.join(src, 'app.txt'), text); sh(src, `${G} commit -qam next && git push -q ${bare} main && git --git-dir=${bare} update-server-info`); return sh(src, 'git rev-parse HEAD'); };
const gitHttp = express(); gitHttp.use('/', express.static(repoRoot, { dotfiles: 'allow' }));
let httpSrv, base;
const ready = new Promise(r => { httpSrv = gitHttp.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${httpSrv.address().port}`; r(); }); });
after(() => httpSrv.close());

test('folder deploy on this host goes to <stacks>/<name>; DockGate keeps only its record', async () => {
  const s = await request(app).post(api('deploy-folder-start')).send({ project: 'site1' });
  assert.strictEqual(s.status, 200, JSON.stringify(s.body));
  await request(app).post(api('deploy-folder-file')).send({ uploadId: s.body.uploadId, path: 'docker-compose.yml', b64: Buffer.from(YAML).toString('base64') });
  await request(app).post(api('deploy-folder-file')).send({ uploadId: s.body.uploadId, path: 'data/seed.txt', b64: Buffer.from('seed').toString('base64') });
  const f = await request(app).post(api('deploy-folder-finish')).send({ uploadId: s.body.uploadId, composeFile: 'docker-compose.yml', up: false });
  assert.strictEqual(f.status, 200, JSON.stringify(f.body));
  const job = await waitJob(f.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const dir = path.join(STACKS, 'site1');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'data', 'seed.txt'), 'utf8'), 'seed');
  const meta = JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, 'site1', '.dockgate-deploy.json'), 'utf8'));
  assert.strictEqual(meta.mode, 'local'); assert.strictEqual(meta.workingDir, dir); assert.strictEqual(meta.createdFolder, true);
  assert.deepStrictEqual(fs.readdirSync(path.join(COMPOSE_DIR, 'site1')), ['.dockgate-deploy.json'], 'only the record in DockGate');
});

test('Git deploy on this host clones straight into <stacks>/<name>, and Update from Git works there', async () => {
  await ready;
  const prep = await request(app).post(api('deploy-git-prepare')).send({ project: 'gshop', repoUrl: `${base}/r.git` });
  assert.strictEqual(prep.status, 200, JSON.stringify(prep.body));
  const f = await request(app).post(api('deploy-folder-finish')).send({ uploadId: prep.body.uploadId, composeFile: 'docker-compose.yml', up: false });
  assert.strictEqual(f.status, 200, JSON.stringify(f.body));
  const job = await waitJob(f.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const dir = path.join(STACKS, 'gshop');
  assert.ok(fs.existsSync(path.join(dir, '.git')), 'a checkout in the stacks folder');
  assert.ok(!fs.existsSync(path.join(COMPOSE_DIR, 'gshop', 'app.txt')), 'no copy in DockGate');
  const c2 = push('v2\n');
  const pv = (await request(app).post(api('gshop/git/preview')).send({})).body;
  assert.strictEqual(pv.canPull, true, JSON.stringify(pv));
  const u = await request(app).post(api('gshop/git/update')).send({ previewId: pv.previewId, mode: 'pull' });
  assert.strictEqual((await waitJob(u.body.jobId)).status, 'done');
  assert.strictEqual(sh(dir, 'git rev-parse HEAD'), c2);
});

test('delete with files removes exactly <stacks>/<name>; a folder DockGate did not make is kept', async () => {
  const dir = path.join(STACKS, 'site1');
  assert.ok(fs.existsSync(dir));
  const r = await request(app).delete(api('site1') + '?files=1');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(!fs.existsSync(dir), 'the project folder is gone');
  assert.ok(fs.existsSync(STACKS), 'the stacks folder stays');
  // a record that points at a folder DockGate did not create (e.g. adopted / hand-made): files stay
  const mine = path.join(STACKS, 'handmade'); fs.mkdirSync(mine); fs.writeFileSync(path.join(mine, 'docker-compose.yml'), YAML);
  fs.mkdirSync(path.join(COMPOSE_DIR, 'handmade'), { recursive: true });
  fs.writeFileSync(path.join(COMPOSE_DIR, 'handmade', '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: mine, composeFile: 'docker-compose.yml', source: 'folder' }));
  await request(app).delete(api('handmade') + '?files=1');
  assert.ok(fs.existsSync(path.join(mine, 'docker-compose.yml')), 'not created by DockGate - kept');
});

// ---------------------------------------------------------------- task 3: editor / template projects
const remoteCompose = require('../../server/remote-compose');
const fileManager = require('../../server/file-manager');
const { stmts } = require('../../server/db');
const PLAIN = 'services:\n  web:\n    image: nginx\n';

test('editor project on this host goes to <stacks>/<name>; Edit YAML and the Files tab work on that folder', async () => {
  const r = await request(app).post(api('create')).send({ project: 'ed1', yaml: PLAIN, up: false });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const dir = path.join(STACKS, 'ed1');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8'), PLAIN);
  const meta = JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, 'ed1', '.dockgate-deploy.json'), 'utf8'));
  assert.deepStrictEqual([meta.mode, meta.workingDir, meta.source, meta.createdFolder], ['local', dir, 'editor', true]);
  const g = await request(app).get(api('ed1/file'));
  assert.strictEqual(g.status, 200, JSON.stringify(g.body)); assert.strictEqual(g.body.yaml, PLAIN);
  const edited = PLAIN + '  cache:\n    image: redis\n';
  const p = await request(app).put(api('ed1/file')).send({ yaml: edited, up: false });
  assert.strictEqual(p.status, 200, JSON.stringify(p.body));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8'), edited, 'saved in the project folder');
  assert.ok(!fs.existsSync(path.join(COMPOSE_DIR, 'ed1', 'docker-compose.yml')), 'not in DockGate');
  fs.writeFileSync(path.join(dir, 'nginx.conf'), 'x');
  const tree = await request(app).get(api('ed1/tree'));
  assert.ok(tree.body.files.some(f => f.path === 'nginx.conf'), JSON.stringify(tree.body));
});

test('editor project on an SSH server is written there over SFTP and checked there - no DOCKER_HOST=ssh', async () => {
  stmts.insertServer.run('srvb', 'ssh', '203.0.113.20', 22, 'deploy', null, null, null, '', 'Server B', 0);
  const server = { id: 'srvb', name: 'Server B', host: '203.0.113.20' };
  const calls = [];
  const o = { a: remoteCompose.getActiveRemoteServer, b: remoteCompose.resolveRemotePath, c: remoteCompose.execRemote, d: remoteCompose.runComposeInRemoteDir, e: fileManager.writeFileText };
  remoteCompose.getActiveRemoteServer = () => server;
  remoteCompose.resolveRemotePath = async (s, p) => String(p).replace(/^~\//, '/home/deploy/');
  remoteCompose.execRemote = async (s, cmd) => { calls.push(`exec ${cmd}`); return { code: 0, stdout: '', stderr: '' }; };
  remoteCompose.runComposeInRemoteDir = async (s, cwd, proj, args) => { calls.push(`compose@${cwd} ${args.join(' ')}`); return ''; };
  fileManager.writeFileText = async (s, p, text) => { calls.push(`write ${p}`); };
  try {
    const r = await request(app).post(api('create')).send({ project: 'red1', yaml: PLAIN, up: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const folder = '/home/deploy/.dockgate/projects/red1';
    assert.ok(calls.includes(`write ${folder}/docker-compose.yml`), calls.join(' | '));
    assert.ok(calls.some(c => c === `compose@${folder} -f docker-compose.yml config -q`), calls.join(' | '));
    assert.ok(calls.some(c => c === `compose@${folder} -f docker-compose.yml up -d`), calls.join(' | '));
    const meta = JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, 'red1', '.dockgate-deploy.json'), 'utf8'));
    assert.deepStrictEqual([meta.mode, meta.serverId, meta.remotePath, meta.source], ['remote', 'srvb', folder, 'editor']);
    assert.ok(!fs.existsSync(path.join(COMPOSE_DIR, 'red1', 'docker-compose.yml')), 'no copy in DockGate');
  } finally { Object.assign(remoteCompose, { getActiveRemoteServer: o.a, resolveRemotePath: o.b, execRemote: o.c, runComposeInRemoteDir: o.d }); fileManager.writeFileText = o.e; }
});

test('editor project kept In DockGate still works the old way (DockGate folder)', async () => {
  const r = await request(app).post(api('create')).send({ project: 'ed2', yaml: PLAIN, up: false, target: { place: 'dockgate' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(fs.existsSync(path.join(COMPOSE_DIR, 'ed2', 'docker-compose.yml')));
  assert.ok(!fs.existsSync(path.join(STACKS, 'ed2')));
});

// ---------------------------------------------------------------- final review fixes
async function gitDeployWithPlan(project, stacks) {
  await ready;
  const prep = await request(app).post(api('deploy-git-prepare')).send({ project, repoUrl: `${base}/r.git` });
  assert.strictEqual(prep.status, 200, JSON.stringify(prep.body));
  const f = await request(app).post(api('deploy-folder-finish')).send({ uploadId: prep.body.uploadId, up: false, plan: { createNets: [], stacks } });
  assert.strictEqual(f.status, 200, JSON.stringify(f.body));
  const job = await waitJob(f.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
}

test('Git deploy "On the server" with a plan (what the UI sends): Sync / webhook keep using the stacks folder and the record', async () => {
  await gitDeployWithPlan('gplan', [{ name: 'gplan', composeFile: 'docker-compose.yml', services: [] }]);
  const dir = path.join(STACKS, 'gplan');
  const metaOf = () => JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, 'gplan', '.dockgate-deploy.json'), 'utf8'));
  assert.strictEqual(metaOf().workingDir, dir); assert.strictEqual(metaOf().createdFolder, true);
  const c2 = push('v2-plan\n');
  const r = await request(app).post(api('gplan/redeploy')).send({});
  const job = await waitJob(r.body.jobId);
  assert.doesNotMatch(job.log + (job.error || ''), /docker-compose\.yml: no such file/i, job.log); // the bug: DockGate's empty folder
  assert.match(job.log, new RegExp(`Files are in place \\(${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`), 'runs in the stacks folder');
  assert.strictEqual(sh(dir, 'git rev-parse HEAD'), c2, 'pulled in the stacks folder');
  assert.strictEqual(metaOf().workingDir, dir, 'the record still points at the stacks folder');
  assert.strictEqual(metaOf().createdFolder, true, 'and still knows DockGate made it');
});

test('Git deploy "On the server" whose stacks are all in subfolders: Sync pulls in the clone root', async () => {
  fs.mkdirSync(path.join(src, 'api'), { recursive: true }); fs.writeFileSync(path.join(src, 'api', 'docker-compose.yml'), YAML);
  sh(src, `${G} add -A && ${G} commit -qm api && git push -q ${bare} main && git --git-dir=${bare} update-server-info`);
  await gitDeployWithPlan('gsub', [{ name: 'gsub-api', composeFile: 'api/docker-compose.yml', services: [] }]);
  const dir = path.join(STACKS, 'gsub');
  const c3 = push('v3-sub\n');
  const r = await request(app).post(api('gsub/redeploy')).send({});
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(sh(dir, 'git rev-parse HEAD'), c3, `pulled: ${job.log}`);
});

test('a Git deploy with an access token "On the server": the token is not written into the project folder (.git/config)', async () => {
  // an HTTPS git server (self-signed; GIT_SSL_NO_VERIFY for this test) - DockGate puts a token into https:// URLs only
  const https = require('node:https');
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-cert-'));
  sh(certDir, 'openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 1 -subj /CN=127.0.0.1 2>/dev/null');
  const tls = https.createServer({ key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) }, gitHttp);
  await new Promise(r => tls.listen(0, '127.0.0.1', r));
  try {
    const url = `https://127.0.0.1:${tls.address().port}/r.git`;
    const prep = await request(app).post(api('deploy-git-prepare')).send({ project: 'gtok', repoUrl: url, token: 'tok-SECRET-123' });
    assert.strictEqual(prep.status, 200, JSON.stringify(prep.body));
    const f = await request(app).post(api('deploy-folder-finish')).send({ uploadId: prep.body.uploadId, composeFile: 'docker-compose.yml', up: false });
    await waitJob(f.body.jobId);
    const cfg = fs.readFileSync(path.join(STACKS, 'gtok', '.git', 'config'), 'utf8');
    assert.doesNotMatch(cfg, /tok-SECRET-123/, 'no token in the folder the containers can mount');
    push('v-tok\n');
    const pv = (await request(app).post(api('gtok/git/preview')).send({})).body;
    assert.ok(pv.previewId, `fetching still works with the token DockGate keeps: ${JSON.stringify(pv)}`);
  } finally { tls.close(); }
});

test('a failed Git clone "On the server" leaves a folder it did not make (an empty one made by hand) where it was', async () => {
  await ready;
  const mine = path.join(STACKS, 'gfail'); fs.mkdirSync(mine);
  const r = await request(app).post(api('deploy-git-prepare')).send({ project: 'gfail', repoUrl: `${base}/missing.git` });
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.ok(fs.existsSync(mine), 'the folder made by hand is still there');
  const r2 = await request(app).post(api('deploy-git-prepare')).send({ project: 'gfail2', repoUrl: `${base}/missing.git` });
  assert.strictEqual(r2.status, 400);
  assert.ok(!fs.existsSync(path.join(STACKS, 'gfail2')), 'a folder this deploy made is removed again');
});

test('a chosen folder may not sit inside (or around) another project\'s folder, nor leave the stacks folder through a symlink', async () => {
  const { placeFor } = require('../../server/routes/compose');
  assert.ok(fs.existsSync(path.join(STACKS, 'gshop')), 'gshop was deployed above');
  await assert.rejects(placeFor({ place: 'server', folder: path.join(STACKS, 'gshop', 'new') }, null, 'inner'), e => e.statusCode === 409 && /gshop/.test(e.message));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-outside-'));
  fs.symlinkSync(outside, path.join(STACKS, 'escape'));
  await assert.rejects(placeFor({ place: 'server', folder: path.join(STACKS, 'escape', 'proj') }, null, 'proj'), e => e.statusCode === 400 && /inside/.test(e.message));
  const ok = await placeFor({ place: 'server', folder: path.join(STACKS, 'teams', 'web') }, null, 'web');
  assert.strictEqual(ok.folder, path.join(STACKS, 'teams', 'web'));
});

// ---------------------------------------------------------------- Deploy Phase 4: tokens in git-access only
test('Phase 4: a Git deploy with a token keeps it encrypted in git-access - not in the record, not in .git/config (both places)', async () => {
  const https = require('node:https');
  const GA = require('../../server/git-access');
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-cert-'));
  sh(certDir, 'openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 1 -subj /CN=127.0.0.1 2>/dev/null');
  const tls = https.createServer({ key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) }, gitHttp);
  await new Promise(r => tls.listen(0, '127.0.0.1', r));
  try {
    const url = `https://127.0.0.1:${tls.address().port}/r.git`;
    for (const [project, target, folder] of [['ptok1', { place: 'server' }, path.join(STACKS, 'ptok1')], ['ptok2', { place: 'dockgate' }, path.join(process.env.DATA_DIR, 'compose', 'ptok2')]]) {
      const prep = await request(app).post(api('deploy-git-prepare')).send({ project, repoUrl: url, token: 'tok-PHASE4-777', target });
      assert.strictEqual(prep.status, 200, JSON.stringify(prep.body));
      const f = await request(app).post(api('deploy-folder-finish')).send({ uploadId: prep.body.uploadId, composeFile: 'docker-compose.yml', up: false });
      const job = await waitJob(f.body.jobId);
      assert.strictEqual(job.status, 'done', job.log);
      const record = fs.readFileSync(path.join(process.env.DATA_DIR, 'compose', project, '.dockgate-git.json'), 'utf8');
      assert.doesNotMatch(record, /tok-PHASE4-777/, `${project}: no token in the record`);
      assert.doesNotMatch(fs.readFileSync(path.join(folder, '.git', 'config'), 'utf8'), /tok-PHASE4-777/, `${project}: no token in .git/config`);
      assert.strictEqual(GA.get('local', project).token, 'tok-PHASE4-777', `${project}: kept in git-access`);
      push(`v-${project}\n`);
      const pv = (await request(app).post(api(`${project}/git/preview`)).send({})).body;
      assert.ok(pv.previewId, `${project}: fetching still works: ${JSON.stringify(pv)}`);
    }
  } finally { tls.close(); }
});

test('Phase 4: an older record with its token, and a checkout whose origin carries it, are moved to git-access', async () => {
  const GA = require('../../server/git-access');
  const dir = path.join(process.env.DATA_DIR, 'compose', 'oldtok');
  sh(path.dirname(dir), `git clone -q ${bare} oldtok`); // from disk: a synchronous clone over this process's own HTTP server would wait for itself
  sh(dir, 'git remote set-url origin https://oauth2:tok-OLD-555@example.invalid/r.git');
  fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://example.invalid/r.git', token: 'tok-OLD-555', serverId: 'local', deployMode: 'local' }));
  const n = require('../../server/routes/compose').migrateGitTokens();
  assert.ok(n >= 1);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.dockgate-git.json'), 'utf8'), /tok-OLD-555/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8'), /tok-OLD-555/);
  assert.strictEqual(GA.get('local', 'oldtok').token, 'tok-OLD-555');
});

test('two stacks of one deploy with the same name: refused, and the answer names it', async () => {
  const s = await request(app).post(api('deploy-folder-start')).send({ project: 'dupnames' });
  assert.strictEqual(s.status, 200, JSON.stringify(s.body));
  for (const p of ['infra/docker-compose.yml', 'infra/docker-compose.prod.yml']) {
    await request(app).post(api('deploy-folder-file')).send({ uploadId: s.body.uploadId, path: p, b64: Buffer.from(YAML).toString('base64') });
  }
  const f = await request(app).post(api('deploy-folder-finish')).send({ uploadId: s.body.uploadId, up: false, plan: { stacks: [
    { name: 'dupnames-infra', composeFile: 'infra/docker-compose.yml' }, { name: 'dupnames-infra', composeFile: 'infra/docker-compose.prod.yml' }] } });
  assert.strictEqual(f.status, 400, JSON.stringify(f.body));
  assert.match(f.body.error, /dupnames-infra/);
});
