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
const configFor = {}; // server folder -> its `compose config --format json`
remoteCompose.runComposeInRemoteDir = async (s, cwd, proj, args) => { composeCalls.push({ cwd, proj, args: args.join(' ') }); return args.includes('--format') ? `WARN a warning line\n${JSON.stringify(configFor[cwd] || { services: {} })}` : ''; };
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
app.use('/api/git-connect', require('../../server/routes/git-connect'));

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

// ---------------------------------------------------------------- Task 5: Git updates of a project kept in DockGate
async function deployMirroredGit(name) {
  const repo = bareRepo();
  await new Promise(r => setTimeout(r, 20));
  const prep = await request(app).post('/api/compose/deploy-git-prepare').send({ project: name, repoUrl: repo.url(), target: { mode: 'remote', place: 'dockgate' } });
  assert.strictEqual(prep.status, 200, JSON.stringify(prep.body));
  const fin = await request(app).post('/api/compose/deploy-folder-finish').send({ uploadId: prep.body.uploadId, up: true });
  assert.strictEqual((await waitJob(fin.body.jobId)).status, 'done');
  return { repo, remote: `/home/deploy/.dockgate/projects/${name}`, head: () => git(managedDir(name), 'rev-parse', 'HEAD') };
}

test('Git, kept in DockGate: Update from Git pulls DockGate\'s checkout, copies the new file to the server, starts it there', async () => {
  dockerService.setActiveServer('srvm');
  const p = await deployMirroredGit('mg5');
  const c2 = p.repo.push('app.txt', 'v2\n');
  composeCalls.length = 0;
  const pv = await request(app).post('/api/compose/mg5/git/preview').send({});
  assert.strictEqual(pv.status, 200, JSON.stringify(pv.body));
  const up = await request(app).post('/api/compose/mg5/git/update').send({ previewId: pv.body.previewId, mode: 'pull', redeploy: true });
  assert.strictEqual(up.status, 200, JSON.stringify(up.body));
  const job = await waitJob(up.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.strictEqual(p.head(), c2);
  assert.strictEqual(fs.readFileSync(path.join(serverDir(p.remote), 'app.txt'), 'utf8'), 'v2\n');
  assert.strictEqual(fs.readFileSync(path.join(serverDir(p.remote), '.dockgate-commit'), 'utf8').trim(), c2);
  assert.deepStrictEqual(composeCalls.map(c => [c.cwd, /up -d --build/.test(c.args)]), [[p.remote, true]]);
  const h = await request(app).get('/api/compose/mg5/git/history');
  assert.strictEqual(h.body.updates[0].server_id, 'srvm');
  // Sync (the button) the same way: the record keeps the project kept in DockGate
  p.repo.push('app.txt', 'v3\n');
  const s = await request(app).post('/api/compose/mg5/git-sync').send({});
  assert.strictEqual(s.status, 200, JSON.stringify(s.body));
  assert.strictEqual((await waitJob(s.body.jobId)).status, 'done');
  assert.strictEqual(fs.readFileSync(path.join(serverDir(p.remote), 'app.txt'), 'utf8'), 'v3\n');
  const meta = JSON.parse(fs.readFileSync(path.join(managedDir('mg5'), '.dockgate-deploy.json'), 'utf8'));
  assert.deepStrictEqual([meta.primary, meta.remotePath, meta.mirrorRoot], ['dockgate', p.remote, p.remote]);
});

test('Git, kept in DockGate: a change made by hand on the server - Update and Sync answer 409 before the checkout moves; a scheduled sync is skipped', async () => {
  dockerService.setActiveServer('srvm');
  const p = await deployMirroredGit('mg6');
  const c1 = p.head();
  fs.writeFileSync(path.join(serverDir(p.remote), 'docker-compose.yml'), 'services: {} # by hand\n');
  p.repo.push('app.txt', 'new\n');
  const pv = await request(app).post('/api/compose/mg6/git/preview').send({});
  const up = await request(app).post('/api/compose/mg6/git/update').send({ previewId: pv.body.previewId, mode: 'pull', redeploy: true });
  assert.strictEqual(up.status, 409, JSON.stringify(up.body));
  assert.deepStrictEqual(up.body.mirrorDrift, [{ path: 'docker-compose.yml', kind: 'changed' }]);
  const s = await request(app).post('/api/compose/mg6/git-sync').send({});
  assert.strictEqual(s.status, 409, JSON.stringify(s.body));
  assert.strictEqual(p.head(), c1, 'DockGate\'s checkout did not move');
  const out = await composeRoutes.scheduledGitSync('srvm', ['mg6']);
  assert.strictEqual(out[0].status, 'skipped', JSON.stringify(out));
  assert.match(out[0].message, /changed by hand/);
  assert.strictEqual(p.head(), c1);
  assert.match(fs.readFileSync(path.join(serverDir(p.remote), 'docker-compose.yml'), 'utf8'), /by hand/, 'the server\'s change stays');
  // the user chooses: overwrite - the update goes on
  const pv2 = await request(app).post('/api/compose/mg6/git/preview').send({});
  const up2 = await request(app).post('/api/compose/mg6/git/update').send({ previewId: pv2.body.previewId, mode: 'pull', redeploy: true, mirror: 'overwrite' });
  assert.strictEqual((await waitJob(up2.body.jobId)).status, 'done');
  assert.doesNotMatch(fs.readFileSync(path.join(serverDir(p.remote), 'docker-compose.yml'), 'utf8'), /by hand/);
});

test('kept in DockGate: Redeploy a version from the history writes it into DockGate\'s copy, which Up copies to the server', async () => {
  dockerService.setActiveServer('srvm');
  const p = mirrored('mhist');
  await waitJob((await request(app).post('/api/compose/mhist/up').send({})).body.jobId);
  const id = stmts.insertComposeDeploy.run({ project: 'mhist', server_id: 'srvm', kind: 'editor', source: 'editor', git_commit: null, status: 'done', error: null,
    files: JSON.stringify({ 'docker-compose.yml': 'services:\n  web:\n    image: httpd\n' }), files_hash: 'x', source_ip: null, started_at: Date.now(), finished_at: Date.now(), details: null }).lastInsertRowid;
  const r = await request(app).post(`/api/compose/mhist/deploys/${id}/redeploy`).send({});
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.match(fs.readFileSync(path.join(p.dir, 'docker-compose.yml'), 'utf8'), /httpd/, 'DockGate\'s copy has that version');
  assert.match(fs.readFileSync(path.join(p.there, 'docker-compose.yml'), 'utf8'), /httpd/, 'and the server got it');
});

// ---------------------------------------------------------------- Task 7: Move files between an SSH server and DockGate
const PM = require('../../server/project-move');
/** The server folder's files the way the move lists them (stands in for find + stat over SSH). */
composeRoutes.moveRemoteList = async (server, root) => {
  const base = serverDir(root), out = [];
  const walk = (d, rel) => { for (const n of fs.readdirSync(d)) { const a = path.join(d, n), r = rel ? `${rel}/${n}` : n; if (fs.statSync(a).isDirectory()) walk(a, r); else out.push({ rel: r, size: fs.statSync(a).size, mode: fs.statSync(a).mode & 0o777 }); } };
  walk(base, '');
  return out;
};

test('bindSourcesUnder: the writable bind mounts inside the project folder are its data (folders and single files); read-only ones are config; the whole folder mounted is flagged', () => {
  const cfg = { services: { db: { volumes: [{ type: 'bind', source: '/srv/p/data', target: '/x' }, { type: 'volume', source: 'pg', target: '/y' }] },
    web: { volumes: [{ type: 'bind', source: '/srv/p/acme.json', target: '/z' }, { type: 'bind', source: '/etc/hosts', target: '/h' }, { type: 'bind', source: '/srv/p/conf.d', target: '/c', read_only: true }] } } };
  assert.deepStrictEqual({ ...PM.bindSourcesUnder(JSON.stringify(cfg), '/srv/p') }, { data: ['acme.json', 'data'], rootMounted: false });
  cfg.services.app = { volumes: [{ type: 'bind', source: '/srv/p', target: '/var/www' }] };
  assert.strictEqual(PM.bindSourcesUnder(cfg, '/srv/p').rootMounted, true);
});

/** Files on the fake server folder `remote`. */
function serverFiles(remote, files) {
  const there = serverDir(remote);
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(there, rel)), { recursive: true }); fs.writeFileSync(path.join(there, rel), text); }
  return there;
}

test('move: an SSH server project to DockGate - code, .git and read-only config come over; writable bind-mount data (folders, single files) stays on the server', async () => {
  dockerService.setActiveServer('srvm');
  const remote = '/srv/onsrv';
  const there = serverFiles(remote, { 'docker-compose.yml': 'services: {}\n', 'run.sh': '#!/bin/sh\n', '.git/HEAD': 'ref: refs/heads/main\n', 'data/db.sqlite': 'DATA', 'acme.json': '{"certs":1}', 'conf.d/site.conf': 'server {}' });
  fs.chmodSync(path.join(there, 'run.sh'), 0o755);
  configFor[remote] = { services: { db: { volumes: [{ type: 'bind', source: `${remote}/data`, target: '/data' }] },
    proxy: { volumes: [{ type: 'bind', source: `${remote}/acme.json`, target: '/acme.json' }, { type: 'bind', source: `${remote}/conf.d`, target: '/etc/nginx/conf.d', read_only: true }] } } };
  writeDeployMeta('onsrv', { mode: 'remote', serverId: 'srvm', remotePath: remote, composeFile: 'docker-compose.yml', source: 'git' });
  fs.writeFileSync(path.join(managedDir('onsrv'), '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://example.invalid/r.git', serverId: 'srvm', deployMode: 'remote', remotePath: remote }));
  const r = await request(app).post('/api/compose/onsrv/move').send({ to: 'dockgate' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const dir = managedDir('onsrv');
  assert.ok(fs.existsSync(path.join(dir, 'docker-compose.yml')) && fs.existsSync(path.join(dir, '.git', 'HEAD')));
  assert.strictEqual(fs.statSync(path.join(dir, 'run.sh')).mode & 0o777, 0o755);
  assert.ok(!fs.existsSync(path.join(dir, 'data')), 'the data stays on the server');
  assert.ok(!fs.existsSync(path.join(dir, 'acme.json')), 'a writable single-file mount is live data too');
  assert.ok(fs.existsSync(path.join(dir, 'conf.d', 'site.conf')), 'a read-only config folder comes into DockGate');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, '.dockgate-deploy.json'), 'utf8'));
  assert.deepStrictEqual([meta.primary, meta.mirrorRoot, meta.localDir], ['dockgate', remote, dir]);
  const st = await request(app).get('/api/compose/onsrv/mirror');
  assert.deepStrictEqual([st.body.upload.length, st.body.remove.length, st.body.drift.length], [0, 0, 0], 'in step: nothing to copy, no drift');
  assert.strictEqual(fs.readFileSync(path.join(there, 'data/db.sqlite'), 'utf8'), 'DATA');
});

test('move: a Git project whose compose file is in a subfolder - the whole repository moves, the stack keeps its subfolder both ways', async () => {
  dockerService.setActiveServer('srvm');
  const root = '/srv/subrepo', cwd = `${root}/deploy`;
  serverFiles(root, { '.git/HEAD': 'ref: refs/heads/main\n', 'deploy/docker-compose.yml': 'services: {}\n', 'README.md': 'x' });
  writeDeployMeta('subrepo', { mode: 'remote', serverId: 'srvm', remotePath: cwd, composeFile: 'docker-compose.yml', source: 'git' });
  fs.writeFileSync(path.join(managedDir('subrepo'), '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://example.invalid/r.git', serverId: 'srvm', deployMode: 'remote', remotePath: root, composeFile: 'deploy/docker-compose.yml' }));
  const job = await waitJob((await request(app).post('/api/compose/subrepo/move').send({ to: 'dockgate' })).body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const dir = managedDir('subrepo');
  assert.ok(fs.existsSync(path.join(dir, '.git', 'HEAD')) && fs.existsSync(path.join(dir, 'deploy', 'docker-compose.yml')), 'the repository root came over');
  let meta = JSON.parse(fs.readFileSync(path.join(dir, '.dockgate-deploy.json'), 'utf8'));
  assert.deepStrictEqual([meta.mirrorRoot, meta.remotePath], [root, cwd]);
  const back = await waitJob((await request(app).post('/api/compose/subrepo/move').send({ to: 'server' })).body.jobId);
  assert.strictEqual(back.status, 'done', back.log);
  meta = JSON.parse(fs.readFileSync(path.join(dir, '.dockgate-deploy.json'), 'utf8'));
  assert.strictEqual(meta.remotePath, cwd, 'Up still finds the compose file in its subfolder');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, '.dockgate-git.json'), 'utf8')).remotePath, root);
});

test('move: refused when the server folder is a Git checkout DockGate does not keep (Connect to Git), or its whole folder is mounted writable', async () => {
  dockerService.setActiveServer('srvm');
  serverFiles('/srv/connected', { '.git/HEAD': 'ref\n', 'docker-compose.yml': 'services: {}\n' });
  writeDeployMeta('connected', { mode: 'remote', serverId: 'srvm', remotePath: '/srv/connected', composeFile: 'docker-compose.yml', source: 'folder' });
  const j1 = await waitJob((await request(app).post('/api/compose/connected/move').send({ to: 'dockgate' })).body.jobId);
  assert.strictEqual(j1.status, 'error'); assert.match(j1.error, /Git/);
  assert.deepStrictEqual(fs.readdirSync(managedDir('connected')).filter(n => !n.startsWith('.dockgate-')), [], 'nothing came down');
  serverFiles('/srv/webroot', { 'index.php': '<?php', 'docker-compose.yml': 'services: {}\n' });
  configFor['/srv/webroot'] = { services: { php: { volumes: [{ type: 'bind', source: '/srv/webroot', target: '/var/www' }] } } };
  writeDeployMeta('webroot', { mode: 'remote', serverId: 'srvm', remotePath: '/srv/webroot', composeFile: 'docker-compose.yml', source: 'folder' });
  const j2 = await waitJob((await request(app).post('/api/compose/webroot/move').send({ to: 'dockgate' })).body.jobId);
  assert.strictEqual(j2.status, 'error'); assert.match(j2.error, /whole folder/);
});

test('kept in DockGate: no Git on the server copy is used - Connect to Git is refused, a webhook recipe of the server folder is not run', async () => {
  dockerService.setActiveServer('srvm');
  mirrored('mnogit');
  const c = await request(app).post('/api/git-connect/check').send({ project: 'mnogit' });
  assert.strictEqual(c.status, 400, JSON.stringify(c.body)); assert.match(c.body.error, /kept in DockGate/);
  const TR = require('../../server/task-recipes');
  const origList = TR.list, origRun = TR.run; let ran = 0;
  TR.list = () => [{ id: 'r1', name: 'server recipe' }]; TR.run = async () => { ran++; return { id: 'x' }; };
  try {
    fs.writeFileSync(path.join(managedDir('mnogit'), '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://example.invalid/r.git', serverId: 'srvm', deployMode: 'remote', secret: 'k1' }));
    const w = await request(app).post('/api/compose/webhook/mnogit?key=k1').send({});
    assert.strictEqual(ran, 0, 'the recipe of the server folder did not run');
    assert.ok(w.body.jobId, JSON.stringify(w.body));
  } finally { TR.list = origList; TR.run = origRun; }
});

test('kept in DockGate: a recipe that updates the project pulls in the copy of DockGate, copies it to the server, then starts it there', async () => {
  dockerService.setActiveServer('srvm');
  const sh = (cwd, cmd) => require('node:child_process').execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  const bare = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dg-mbare-')), 'r.git'), src = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-msrc-'));
  sh(os.tmpdir(), `git init -q --bare ${bare}`);
  fs.writeFileSync(path.join(src, 'docker-compose.yml'), 'services: {}\n');
  const push = (m) => sh(src, `git add . && git -c user.name=t -c user.email=t@t commit -qm ${m} && git push -q ${bare} HEAD:main`);
  sh(src, 'git init -q'); push('one');
  const dir = managedDir('mrecipe');
  sh(os.tmpdir(), `git clone -q -b main ${bare} ${dir}`);
  const m = mirrored('mrecipe', {});
  fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: `file://${bare}`, branch: 'main', serverId: 'srvm', deployMode: 'remote', remotePath: m.remote, secret: 'k1' }));
  fs.writeFileSync(path.join(src, 'docker-compose.yml'), 'services: {} # two\n'); push('two');
  const TR = require('../../server/task-recipes'), TK = require('../../server/tasks');
  const orig = { run: TK.runShell, exec: TK.exec }, ran = [];
  TK.exec = async () => ({ code: 1, stdout: '', stderr: '' });
  TK.runShell = async (job, cmd) => { ran.push({ server: job.server.id, cmd, copied: fs.readFileSync(path.join(m.there, 'docker-compose.yml'), 'utf8') }); return 0; };
  const rec = TR.save('srvm', m.remote, { name: 'Deploy', steps: [{ type: 'project_deploy' }], onFail: [{ type: 'project_back' }], settings: { notify: { fail: false } } });
  try {
    const w = await request(app).post('/api/compose/webhook/mrecipe?key=k1').send({});
    assert.strictEqual(w.body.recipe, 'Deploy', JSON.stringify(w.body));
    let l; for (let i = 0; i < 200; i++) { l = TK.runLog(w.body.run); if (l.status !== 'running') break; await new Promise(r => setTimeout(r, 25)); }
    assert.strictEqual(l.status, 'ok', l.text);
    assert.deepStrictEqual(ran.map(r => [r.server, r.copied]), [['srvm', 'services: {} # two\n']], 'the new file is on the server before the start');
    assert.ok(ran[0].cmd.startsWith(`cd '${m.remote}' && docker compose -p 'mrecipe' -f 'docker-compose.yml' up -d`), ran[0].cmd);
  } finally { TR.remove(rec.id); Object.assign(TK, { runShell: orig.run, exec: orig.exec }); }
});

test('move: a project kept in DockGate back to its SSH server - files and .git uploaded, the records point at the server', async () => {
  dockerService.setActiveServer('srvm');
  const p = mirrored('backsrv', { 'docker-compose.yml': 'services: {}\n', '.git/HEAD': 'ref: refs/heads/main\n' });
  await waitJob((await request(app).post('/api/compose/backsrv/up').send({})).body.jobId);
  fs.writeFileSync(path.join(p.dir, 'docker-compose.yml'), 'services: {} # newer\n');
  const r = await request(app).post('/api/compose/backsrv/move').send({ to: 'server' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.match(fs.readFileSync(path.join(p.there, 'docker-compose.yml'), 'utf8'), /newer/);
  assert.ok(fs.existsSync(path.join(p.there, '.git', 'HEAD')), '.git is on the server now');
  const meta = JSON.parse(fs.readFileSync(path.join(p.dir, '.dockgate-deploy.json'), 'utf8'));
  assert.deepStrictEqual([meta.mode, meta.remotePath, meta.primary, meta.localDir, meta.mirrorRoot], ['remote', p.remote, undefined, undefined, undefined]);
  assert.ok(!fs.existsSync(path.join(p.dir, 'docker-compose.yml')), 'DockGate\'s copy is set aside');
  assert.strictEqual((await request(app).get('/api/compose/backsrv/mirror')).body.mirrored, false);
});

test('kept in DockGate: Delete with "keep the files" keeps DockGate\'s copy (it is the primary one) in a kept folder', async () => {
  dockerService.setActiveServer('srvm');
  const p = mirrored('mdel', { 'docker-compose.yml': 'services: {}\n', 'edited.txt': 'not copied yet\n', '.git/HEAD': 'ref\n' });
  const r = await request(app).delete('/api/compose/mdel?files=0');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.keptCopy, JSON.stringify(r.body));
  assert.strictEqual(fs.readFileSync(path.join(r.body.keptCopy, 'edited.txt'), 'utf8'), 'not copied yet\n');
  assert.ok(fs.existsSync(path.join(r.body.keptCopy, '.git', 'HEAD')));
  assert.ok(!fs.existsSync(p.dir), 'the name is free again');
});

// ---------------------------------------------------------------- minors: deploy routes
test('an abandoned remote Git clone: after the upload time-out the next deploy works and the clone folder DockGate made is removed', async () => {
  dockerService.setActiveServer('srvm');
  const removed = [];
  const origGit = remoteCompose.runGitOnRemote, origRm = remoteCompose.removeRemoteDir, origNow = Date.now;
  remoteCompose.runGitOnRemote = async () => '';
  remoteCompose.removeRemoteDir = async (s, p) => { removed.push(p); return p; };
  try {
    const a = await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'gcold', repoUrl: 'https://example.invalid/r.git', target: { mode: 'remote' } });
    assert.strictEqual(a.status, 200, JSON.stringify(a.body));
    Date.now = () => origNow() + 31 * 60 * 1000;
    const b = await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'gcnew', repoUrl: 'https://example.invalid/r.git', target: { mode: 'remote' } });
    assert.strictEqual(b.status, 200, JSON.stringify(b.body));
    assert.deepStrictEqual(removed, ['/home/deploy/.dockgate/projects/gcold']);
  } finally { Date.now = origNow; remoteCompose.runGitOnRemote = origGit; remoteCompose.removeRemoteDir = origRm; }
});

test('a name taken by an old remote record without its server says so (not "this DockGate host")', async () => {
  dockerService.setActiveServer('srvm');
  writeDeployMeta('oldrec', { mode: 'remote', remotePath: '/srv/oldrec', composeFile: 'docker-compose.yml', source: 'folder' });
  const r = await request(app).post('/api/compose/create').send({ project: 'oldrec', yaml: 'services: {}\n', target: { mode: 'remote' } });
  assert.strictEqual(r.status, 409);
  assert.doesNotMatch(r.body.error, /this DockGate host/);
  assert.match(r.body.error, /SSH server/);
});

test('Git status: after a files-only update the project is "pulled, not started" - not offered as an update again', async () => {
  dockerService.setActiveServer('srvm');
  const p = await deployMirroredGit('mbadge');
  p.repo.push('app.txt', 'v2\n');
  const st0 = await request(app).get('/api/compose/mbadge/git-status?fresh=1');
  assert.strictEqual(st0.body.behind, true, JSON.stringify(st0.body));
  const pv = await request(app).post('/api/compose/mbadge/git/preview').send({});
  const up = await request(app).post('/api/compose/mbadge/git/update').send({ previewId: pv.body.previewId, mode: 'pull', redeploy: false });
  assert.strictEqual((await waitJob(up.body.jobId)).status, 'done');
  const st = await request(app).get('/api/compose/mbadge/git-status');
  assert.deepStrictEqual([st.body.behind, st.body.pulled], [false, true], 'not the cached "behind" either');
});

// ---------------------------------------------------------------- minors: projects kept in DockGate
test('kept in DockGate: Redeploy from the history leaves the server\'s .env where it is (not made DockGate\'s file)', async () => {
  dockerService.setActiveServer('srvm');
  const p = mirrored('menv');
  await waitJob((await request(app).post('/api/compose/menv/up').send({})).body.jobId);
  const id = stmts.insertComposeDeploy.run({ project: 'menv', server_id: 'srvm', kind: 'editor', source: 'editor', git_commit: null, status: 'done', error: null,
    files: JSON.stringify({ 'docker-compose.yml': 'services:\n  web:\n    image: httpd\n', '.env': 'SECRET=server\n' }), files_hash: 'x', source_ip: null, started_at: Date.now(), finished_at: Date.now(), details: null }).lastInsertRowid;
  const job = await waitJob((await request(app).post(`/api/compose/menv/deploys/${id}/redeploy`).send({})).body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.ok(!fs.existsSync(path.join(p.dir, '.env')), 'the .env stays the server\'s');
  assert.match(fs.readFileSync(path.join(p.dir, 'docker-compose.yml'), 'utf8'), /httpd/);
});

test('kept in DockGate, several stacks share one copy: the main stack is not deleted while the others use it', async () => {
  dockerService.setActiveServer('srvm');
  const p = mirrored('mstk');
  writeDeployMeta('mstk-api', { mode: 'remote', serverId: 'srvm', remotePath: `${p.remote}/api`, composeFile: 'docker-compose.yml', source: 'folder', primary: 'dockgate', localDir: p.dir, mirrorRoot: p.remote });
  const r = await request(app).delete('/api/compose/mstk?files=0');
  assert.strictEqual(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error, /mstk-api/);
  assert.ok(fs.existsSync(path.join(p.dir, 'docker-compose.yml')));
});

// ---------------------------------------------------------------- review of the minors pass
test('review: the clean-up of an abandoned clone never removes a folder a project now uses, or one that was there before', async () => {
  dockerService.setActiveServer('srvm');
  const removed = [];
  const origGit = remoteCompose.runGitOnRemote, origRm = remoteCompose.removeRemoteDir, origNow = Date.now, origExec = remoteCompose.execRemote;
  remoteCompose.runGitOnRemote = async () => '';
  remoteCompose.removeRemoteDir = async (s, p) => { removed.push(p); return p; };
  try {
    await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'gcown', repoUrl: 'https://example.invalid/r.git', target: { mode: 'remote' } });
    writeDeployMeta('gcadopted', { mode: 'remote', serverId: 'srvm', remotePath: '/home/deploy/.dockgate/projects/gcown', composeFile: 'docker-compose.yml', source: 'adopt' });
    // a folder that existed (empty) before its clone
    remoteCompose.execRemote = async (s, cmd) => ({ code: 0, stdout: /echo yes/.test(cmd) ? 'yes\n' : '', stderr: '' });
    await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'gcthere', repoUrl: 'https://example.invalid/r.git', target: { mode: 'remote' } });
    remoteCompose.execRemote = origExec;
    Date.now = () => origNow() + 31 * 60 * 1000;
    const b = await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'gcnext2', repoUrl: 'https://example.invalid/r.git', target: { mode: 'remote' } });
    assert.strictEqual(b.status, 200, JSON.stringify(b.body));
    assert.deepStrictEqual(removed, [], 'neither the adopted folder nor the one that was there before');
  } finally { Date.now = origNow; remoteCompose.runGitOnRemote = origGit; remoteCompose.removeRemoteDir = origRm; remoteCompose.execRemote = origExec; }
});

test('review: after a files-only update, Up starts the pulled commit - the NOT STARTED badge goes away', async () => {
  dockerService.setActiveServer('srvm');
  const p = await deployMirroredGit('mstart');
  p.repo.push('app.txt', 'v2\n');
  const pv = await request(app).post('/api/compose/mstart/git/preview').send({});
  await waitJob((await request(app).post('/api/compose/mstart/git/update').send({ previewId: pv.body.previewId, mode: 'pull', redeploy: false })).body.jobId);
  assert.strictEqual((await request(app).get('/api/compose/mstart/git-status?fresh=1')).body.pulled, true);
  const up = await waitJob((await request(app).post('/api/compose/mstart/up').send({})).body.jobId);
  assert.strictEqual(up.status, 'done', up.log);
  const st = await request(app).get('/api/compose/mstart/git-status');
  assert.deepStrictEqual([st.body.pulled, st.body.behind], [false, false], JSON.stringify(st.body));
});
