// Deploy Phase 2b: a project on an SSH server whose primary copy is in DockGate ("In DockGate", mirrored). Before a
// Compose verb that reads the files (up, build, restart ...) DockGate copies its changed files to the server folder.
// The server is faked: its folder is a temp folder behind the mirror's fsAdapter; Compose calls are recorded.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-mirror-test-'));

const { test, after } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { stmts } = require('../../server/db');
const remoteCompose = require('../../server/remote-compose');
const dockerService = require('../../server/docker');
const M = require('../../server/mirror');
const { managedDir, writeDeployMeta } = require('../../server/routes/compose-shared');

const SERVER = { id: 'srvm', name: 'Server M', host: '203.0.113.30' };
stmts.insertServer.run('srvm', 'ssh', SERVER.host, 22, 'deploy', null, null, null, '', 'Server M', 0);
remoteCompose.getActiveRemoteServer = () => SERVER;
remoteCompose.resolveRemotePath = async (s, p) => String(p).replace(/^~\//, '/home/deploy/');
const composeCalls = [];
remoteCompose.runComposeInRemoteDir = async (s, cwd, proj, args) => { composeCalls.push({ cwd, proj, args: args.join(' ') }); return ''; };
remoteCompose.execRemote = async () => ({ code: 0, stdout: '', stderr: '' }); // the server's folders are empty
remoteCompose.checkComposeAvailable = async () => true;
dockerService.getComposeProject = async () => ({ total: 0 });

const SERVER_DIRS = {}; // remote folder -> temp folder standing in for it
const serverDir = (remote) => (SERVER_DIRS[remote] = SERVER_DIRS[remote] || fs.mkdtempSync(path.join(os.tmpdir(), 'dg-srv-')));
const composeRoutes = require('../../server/routes/compose');
composeRoutes.mirrorAdapterFor = (server, root) => M.fsAdapter(serverDir(root));

const app = express();
app.use(express.json());
app.use('/api/compose', composeRoutes);

async function waitJob(id) {
  for (let i = 0; i < 200; i++) {
    const r = await request(app).get('/api/compose/deploy-job/' + id);
    if (r.body.status !== 'running') return r.body;
    await new Promise(res => setTimeout(res, 25));
  }
  throw new Error('job did not finish');
}

/** A mirrored project: files in DockGate's folder, meta pointing at /srv/<name> on srvm. */
function mirrored(name, files = { 'docker-compose.yml': 'services:\n  web:\n    image: nginx\n' }) {
  const dir = managedDir(name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  const remote = `/srv/${name}`;
  writeDeployMeta(name, { mode: 'remote', serverId: 'srvm', remotePath: remote, composeFile: 'docker-compose.yml', source: 'editor', primary: 'dockgate', localDir: dir, mirrorRoot: remote });
  return { dir, remote, there: serverDir(remote) };
}

test('mirror: Up copies the project to the server folder first, then Compose runs there', async () => {
  dockerService.setActiveServer('srvm');
  const p = mirrored('mup');
  composeCalls.length = 0;
  const r = await request(app).post('/api/compose/mup/up').send({});
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.match(fs.readFileSync(path.join(p.there, 'docker-compose.yml'), 'utf8'), /nginx/);
  assert.ok(fs.existsSync(path.join(p.there, '.dockgate-commit')));
  assert.deepStrictEqual(composeCalls.map(c => [c.cwd, c.args]), [[p.remote, '-f docker-compose.yml up -d']]);
  // an edit in DockGate's copy reaches the server on the next Up; Down copies nothing
  fs.writeFileSync(path.join(p.dir, 'docker-compose.yml'), 'services:\n  web:\n    image: caddy\n');
  await request(app).post('/api/compose/mup/down').send({});
  assert.match(fs.readFileSync(path.join(p.there, 'docker-compose.yml'), 'utf8'), /nginx/);
  await waitJob((await request(app).post('/api/compose/mup/up').send({})).body.jobId);
  assert.match(fs.readFileSync(path.join(p.there, 'docker-compose.yml'), 'utf8'), /caddy/);
});

test('mirror: a file changed by hand on the server - Up answers 409 with the list; overwrite or keep goes on', async () => {
  dockerService.setActiveServer('srvm');
  const p = mirrored('mdrift', { 'docker-compose.yml': 'services: {}\n', 'conf/app.ini': 'dockgate\n' });
  await waitJob((await request(app).post('/api/compose/mdrift/up').send({})).body.jobId);
  fs.writeFileSync(path.join(p.there, 'conf/app.ini'), 'by hand\n');
  composeCalls.length = 0;
  const r = await request(app).post('/api/compose/mdrift/up').send({});
  assert.strictEqual(r.status, 409, JSON.stringify(r.body));
  assert.deepStrictEqual(r.body.mirrorDrift, [{ path: 'conf/app.ini', kind: 'changed' }]);
  assert.strictEqual(composeCalls.length, 0, 'nothing ran');
  const rs = await request(app).post('/api/compose/mdrift/restart').send({});
  assert.strictEqual(rs.status, 409, 'a restart reads the files too');
  const st = await request(app).get('/api/compose/mdrift/mirror');
  assert.strictEqual(st.body.mirrored, true); assert.strictEqual(st.body.drift.length, 1);
  const k = await request(app).post('/api/compose/mdrift/up').send({ mirror: 'keep' });
  assert.strictEqual((await waitJob(k.body.jobId)).status, 'done');
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'conf/app.ini'), 'utf8'), 'by hand\n', 'the server\'s version came into DockGate');
});

test('mirror: GET /mirror lists what the next deploy copies; POST /mirror copies without Compose; Files edit DockGate\'s copy', async () => {
  dockerService.setActiveServer('srvm');
  const p = mirrored('mstat');
  const s0 = await request(app).get('/api/compose/mstat/mirror');
  assert.deepStrictEqual([s0.body.mirrored, s0.body.upload, s0.body.mirrorRoot], [true, ['docker-compose.yml'], p.remote]);
  const put = await request(app).put('/api/compose/mstat/file').send({ yaml: 'services:\n  db:\n    image: postgres\n' });
  assert.strictEqual(put.status, 200, JSON.stringify(put.body));
  assert.match(fs.readFileSync(path.join(p.dir, 'docker-compose.yml'), 'utf8'), /postgres/, 'the editor wrote DockGate\'s copy');
  composeCalls.length = 0;
  const push = await request(app).post('/api/compose/mstat/mirror').send({});
  assert.strictEqual(push.status, 200, JSON.stringify(push.body));
  assert.strictEqual(push.body.uploaded, 1);
  assert.strictEqual(composeCalls.length, 0);
  assert.match(fs.readFileSync(path.join(p.there, 'docker-compose.yml'), 'utf8'), /postgres/);
  const notMirrored = await request(app).get('/api/compose/nosuch/mirror');
  assert.strictEqual(notMirrored.body.mirrored, false);
});

// ---------------------------------------------------------------- Task 4: new projects kept in DockGate
const { execFileSync } = require('node:child_process');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
/**
 * A bare repository with one commit, served over dumb HTTP (the deploy form takes http(s) / SSH URLs only).
 * Returns { url(), work, push(file, text) -> commit }.
 */
function bareRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-mrepo-'));
  const bare = path.join(base, 'r.git'), work = path.join(base, 'w');
  git(base, 'init', '-q', '--bare', bare); git(base, '--git-dir=' + bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(base, 'clone', '-q', bare, work); git(work, 'checkout', '-q', '-b', 'main');
  const push = (file, text) => {
    fs.writeFileSync(path.join(work, file), text);
    git(work, 'add', '.'); git(work, 'commit', '-q', '-m', file); git(work, 'push', '-q', 'origin', 'main');
    git(base, '--git-dir=' + bare, 'update-server-info');
    return git(work, 'rev-parse', 'HEAD');
  };
  push('docker-compose.yml', 'services:\n  web:\n    image: nginx\n');
  const srv = express().use('/', express.static(base, { dotfiles: 'allow' })).listen(0, '127.0.0.1');
  after(() => srv.close());
  return { url: () => `http://127.0.0.1:${srv.address().port}/r.git`, work, push };
}

test('new project: the editor on an SSH server, In DockGate - the file is kept in DockGate, copied to the server folder, started there', async () => {
  dockerService.setActiveServer('srvm');
  composeCalls.length = 0;
  const r = await request(app).post('/api/compose/create').send({ project: 'medit', yaml: 'services:\n  web:\n    image: nginx\n', up: true, target: { mode: 'remote', place: 'dockgate' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const remote = '/home/deploy/.dockgate/projects/medit';
  assert.ok(fs.existsSync(path.join(managedDir('medit'), 'docker-compose.yml')), 'kept in DockGate');
  assert.match(fs.readFileSync(path.join(serverDir(remote), 'docker-compose.yml'), 'utf8'), /nginx/, 'copied to the server');
  const meta = JSON.parse(fs.readFileSync(path.join(managedDir('medit'), '.dockgate-deploy.json'), 'utf8'));
  assert.deepStrictEqual([meta.mode, meta.primary, meta.mirrorRoot, meta.localDir], ['remote', 'dockgate', remote, managedDir('medit')]);
  assert.deepStrictEqual(composeCalls.map(c => [c.cwd, c.args]), [[remote, '-f docker-compose.yml config -q'], [remote, '-f docker-compose.yml up -d']]);
});

test('new project: Git on an SSH server, In DockGate - cloned in DockGate, the server folder gets the files but no .git', async () => {
  dockerService.setActiveServer('srvm');
  const repo = bareRepo();
  await new Promise(r => setTimeout(r, 20)); // the HTTP server listens
  composeCalls.length = 0;
  const prep = await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'mgit', repoUrl: repo.url(), target: { mode: 'remote', place: 'dockgate' } });
  assert.strictEqual(prep.status, 200, JSON.stringify(prep.body));
  const fin = await request(app).post('/api/compose/deploy-folder-finish').send({ uploadId: prep.body.uploadId, up: true });
  assert.strictEqual(fin.status, 200, JSON.stringify(fin.body));
  const job = await waitJob(fin.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const remote = '/home/deploy/.dockgate/projects/mgit';
  assert.ok(fs.existsSync(path.join(managedDir('mgit'), '.git')), 'the checkout is in DockGate');
  assert.ok(fs.existsSync(path.join(serverDir(remote), 'docker-compose.yml')));
  assert.ok(!fs.existsSync(path.join(serverDir(remote), '.git')), 'no .git on the server');
  assert.strictEqual(fs.readFileSync(path.join(serverDir(remote), '.dockgate-commit'), 'utf8').trim(), git(repo.work, 'rev-parse', 'HEAD'));
  const gm = JSON.parse(fs.readFileSync(path.join(managedDir('mgit'), '.dockgate-git.json'), 'utf8'));
  assert.deepStrictEqual([gm.serverId, gm.deployMode, gm.primary, gm.localDir], ['srvm', 'remote', 'dockgate', managedDir('mgit')]);
  assert.deepStrictEqual(composeCalls.map(c => c.cwd), [remote]);
});

test('Update from folder is refused for a project kept in DockGate (its files are edited there)', async () => {
  dockerService.setActiveServer('srvm');
  mirrored('mupd');
  const r = await request(app).post('/api/compose/deploy-folder-start').send({ project: 'mupd', update: true });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /Files/);
});
