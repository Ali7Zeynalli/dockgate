// Deploy Phase 2a: new projects on DockGate's own host go "On the server" - into STACKS_DIR/<name> (mounted at the
// same path in DockGate's container) - for folder and Git deploys; delete with files removes only that folder.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-stacks-test-'));
const STACKS = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-stacks-'));
process.env.STACKS_DIR = STACKS;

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
