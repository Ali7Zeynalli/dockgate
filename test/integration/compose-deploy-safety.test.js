// Deploy safety (Deploy Phase 0): a first deploy never replaces an existing project or folder, Sync updates a
// checkout in place, nothing resets or deletes without force, background runs stay on their server.
// Local projects use the real file system and real git (file:// bare repos); the remote server is a fake.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-deploy-safety-test-'));

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');

const { stmts } = require('../../server/db');
const remoteCompose = require('../../server/remote-compose');
const { COMPOSE_DIR } = require('../../server/routes/compose-shared');

// ---- fake remote server: every command is recorded; `ls -A` answers from `remoteFolders`
const SERVER = { id: 'srvb', name: 'Server B', host: '203.0.113.20', port: 22, username: 'deploy', type: 'ssh' };
stmts.insertServer.run('srvb', 'ssh', SERVER.host, 22, 'deploy', null, null, null, '', 'Server B', 0);
let remoteActive = false;
let remoteFolders = {}; // path -> 'listing' ('' = empty folder)
const remoteCmds = [];
remoteCompose.getActiveRemoteServer = () => (remoteActive ? SERVER : null);
remoteCompose.checkComposeAvailable = async () => true;
remoteCompose.resolveRemotePath = async (s, p) => String(p).replace(/^~\//, '/home/deploy/');
remoteCompose.execRemote = async (s, cmd) => {
  remoteCmds.push(cmd);
  const m = /ls -A '([^']+)'/.exec(cmd);
  if (m) return { code: 0, stdout: remoteFolders[m[1]] || '', stderr: '' };
  return { code: 0, stdout: '', stderr: '' };
};
remoteCompose.runGitOnRemote = async (s, keyId, cwd, args) => { remoteCmds.push(`git ${args.join(' ')}`); return ''; };

const app = express();
app.use(express.json());
app.use('/api/compose', require('../../server/routes/compose'));

const project = (name, files) => {
  const dir = path.join(COMPOSE_DIR, name);
  for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); }
  return dir;
};
const YAML = 'services:\n  web:\n    image: nginx\n';

beforeEach(() => { remoteActive = false; remoteFolders = {}; remoteCmds.length = 0; });

// ---------------------------------------------------------------- task 1
test('first deploy: the name of a stopped local project is refused by every way in, its files untouched', async () => {
  const dir = project('shop', { 'docker-compose.yml': YAML, 'data/keep.txt': 'precious', '.dockgate-deploy.json': JSON.stringify({ mode: 'local', serverId: 'local', workingDir: '/x', composeFile: 'docker-compose.yml', source: 'folder' }) });
  for (const [route, body] of [
    ['/create', { project: 'shop', yaml: YAML, up: false }],
    ['/deploy-folder-start', { project: 'shop' }],
    ['/deploy-git-prepare', { project: 'shop', repoUrl: 'https://example.invalid/r.git' }],
  ]) {
    const r = await request(app).post('/api/compose' + route).send(body);
    assert.strictEqual(r.status, 409, `${route}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /"shop" already exists/);
  }
  assert.strictEqual(fs.readFileSync(path.join(dir, 'data/keep.txt'), 'utf8'), 'precious');
  assert.ok(fs.existsSync(path.join(dir, 'docker-compose.yml')));
});

test('first deploy: a name recorded for another server is refused and the message names that server', async () => {
  project('api', { '.dockgate-deploy.json': JSON.stringify({ mode: 'remote', serverId: 'srvb', remotePath: '/home/deploy/.dockgate/projects/api', composeFile: 'docker-compose.yml', source: 'git' }) });
  const r = await request(app).post('/api/compose/deploy-folder-start').send({ project: 'api' });
  assert.strictEqual(r.status, 409);
  assert.match(r.body.error, /Server B/);
});

test('first deploy, remote Git: a non-empty folder on the server is refused - nothing is deleted there', async () => {
  remoteActive = true;
  remoteFolders['/home/deploy/.dockgate/projects/web'] = 'docker-compose.yml\n';
  const r = await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'web', repoUrl: 'https://example.invalid/r.git', target: { mode: 'remote' } });
  assert.strictEqual(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error, /not empty/);
  assert.match(r.body.error, /Adopt|Connect to Git/);
  assert.ok(!remoteCmds.some(c => /rm -rf/.test(c)), `no rm -rf: ${remoteCmds.join(' | ')}`);
  assert.ok(!remoteCmds.some(c => /^git clone/.test(c)), 'no clone over it');
});

test('first deploy, remote Git: an empty or missing folder still clones, without rm -rf', async () => {
  remoteActive = true;
  const r = await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'web2', repoUrl: 'https://example.invalid/r.git', target: { mode: 'remote' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(remoteCmds.some(c => /^git clone .* \/home\/deploy\/\.dockgate\/projects\/web2$/.test(c)), remoteCmds.join(' | '));
  assert.ok(!remoteCmds.some(c => /rm -rf/.test(c)), `no rm -rf: ${remoteCmds.join(' | ')}`);
  await request(app).post('/api/compose/deploy-folder-abort').send({ uploadId: r.body.uploadId });
});

test('first deploy, remote folder: a non-empty target folder is refused', async () => {
  remoteActive = true;
  remoteFolders['/srv/app'] = 'index.html\n';
  const r = await request(app).post('/api/compose/deploy-folder-start').send({ project: 'site', target: { mode: 'remote', remotePath: '/srv/app' } });
  assert.strictEqual(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error, /\/srv\/app .*not empty/);
});

test('first deploy, local: a folder that appeared during the upload is not replaced - the job fails, the folder stays', async () => {
  const s = await request(app).post('/api/compose/deploy-folder-start').send({ project: 'late' });
  assert.strictEqual(s.status, 200, JSON.stringify(s.body));
  await request(app).post('/api/compose/deploy-folder-file').send({ uploadId: s.body.uploadId, path: 'docker-compose.yml', b64: Buffer.from(YAML).toString('base64') });
  const dir = project('late', { 'notes.txt': 'mine' });
  const f = await request(app).post('/api/compose/deploy-folder-finish').send({ uploadId: s.body.uploadId, composeFile: 'docker-compose.yml', up: false });
  assert.strictEqual(f.status, 200, JSON.stringify(f.body));
  let job;
  for (let i = 0; i < 50; i++) { job = (await request(app).get(`/api/compose/deploy-job/${f.body.jobId}`)).body; if (job.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); }
  assert.strictEqual(job.status, 'error', JSON.stringify(job));
  assert.match(job.error, /already exists/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'mine');
  assert.ok(!fs.existsSync(path.join(dir, 'docker-compose.yml')), 'the upload did not land in it');
});

// ---------------------------------------------------------------- task 2: Sync updates a managed checkout in place
const { execSync } = require('node:child_process');
const dockerService = require('../../server/docker');
const sh = (cwd, cmd) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const G = 'git -c user.name=t -c user.email=t@t';

/** A bare repo with one commit, a shallow clone of it as a local DockGate-managed Git project; returns helpers. */
function managedGitProject(name, { branch = 'main', metaBranch = branch } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-sync-'));
  const bare = path.join(root, 'r.git'), src = path.join(root, 'src');
  sh(root, `git init -q --bare ${bare} && git init -q ${src}`);
  fs.writeFileSync(path.join(src, 'docker-compose.yml'), YAML);
  fs.writeFileSync(path.join(src, 'app.txt'), 'v1\n');
  sh(src, `${G} add -A && ${G} commit -qm one && git branch -M ${branch} && git push -q ${bare} ${branch}`);
  sh(root, `git --git-dir=${bare} symbolic-ref HEAD refs/heads/${branch}`);
  const dir = path.join(COMPOSE_DIR, name);
  sh(COMPOSE_DIR, `git clone -q --depth 1 file://${bare} ${dir}`);
  const c1 = sh(dir, 'git rev-parse HEAD');
  fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: `file://${bare}`, branch: metaBranch, serverId: 'local', deployMode: 'local', composeFile: 'docker-compose.yml', deployedCommit: c1 }));
  fs.writeFileSync(path.join(dir, '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: dir, composeFile: 'docker-compose.yml', source: 'git' }));
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=keep-me\n');
  fs.mkdirSync(path.join(dir, 'data')); fs.writeFileSync(path.join(dir, 'data', 'db.bin'), 'rows');
  const push = (text) => { fs.writeFileSync(path.join(src, 'app.txt'), text); sh(src, `${G} commit -qam next && git push -q ${bare} ${branch}`); return sh(src, 'git rev-parse HEAD'); };
  return { dir, c1, push, head: () => sh(dir, 'git rev-parse HEAD') };
}
async function syncJob(name, body = {}) {
  const r = await request(app).post(`/api/compose/${name}/git-sync`).send(body);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  let job;
  for (let i = 0; i < 200; i++) { job = (await request(app).get(`/api/compose/deploy-job/${r.body.jobId}`)).body; if (job.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); }
  return job;
}

test('sync, local managed: the checkout moves to the new commit in place - .env and data stay, no re-clone', async () => {
  const p = managedGitProject('lsync1');
  const ino = fs.statSync(p.dir).ino;
  const c2 = p.push('v2\n');
  const job = await syncJob('lsync1');
  assert.strictEqual(p.head(), c2, `checkout at the new commit: ${job.log}`);
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'app.txt'), 'utf8'), 'v2\n');
  assert.strictEqual(fs.readFileSync(path.join(p.dir, '.env'), 'utf8'), 'SECRET=keep-me\n', '.env kept');
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'data', 'db.bin'), 'utf8'), 'rows', 'data kept');
  assert.strictEqual(fs.statSync(p.dir).ino, ino, 'the same folder, not a new clone');
  // Compose can not start here (no Docker in the test container): the deployed commit stays the old one, so the
  // schedule tries again and the "update" badge stays until containers really run the new commit.
  assert.strictEqual(job.status, 'error');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(p.dir, '.dockgate-git.json'), 'utf8')).deployedCommit, p.c1, 'not recorded as deployed');
  assert.match(job.log, /app\.txt/, 'the change is shown');
});

test('sync, local managed: a tracked file changed on the server stops Sync; force resets it and keeps untracked files', async () => {
  const p = managedGitProject('lsync2');
  p.push('v2\n');
  fs.writeFileSync(path.join(p.dir, 'app.txt'), 'edited here\n');
  const job = await syncJob('lsync2');
  assert.strictEqual(job.status, 'error');
  assert.match(job.error, /Changed here and in the update: app\.txt.*Force pull/);
  assert.strictEqual(p.head(), p.c1, 'not moved');
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'app.txt'), 'utf8'), 'edited here\n', 'the edit is not lost');
  const forced = await syncJob('lsync2', { force: true });
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'app.txt'), 'utf8'), 'v2\n', `force resets: ${forced.log}`);
  assert.strictEqual(fs.readFileSync(path.join(p.dir, '.env'), 'utf8'), 'SECRET=keep-me\n', '.env kept');
  assert.ok(fs.existsSync(path.join(p.dir, 'data', 'db.bin')), 'data kept');
});

test('sync, local managed: with a remote server in the header, Compose still runs on the local daemon', async () => {
  const p = managedGitProject('lsync3');
  p.push('v2\n');
  dockerService.setActiveServer('srvb');
  try {
    const job = await syncJob('lsync3');
    assert.match(job.log, /docker compose/, 'reached the compose step');
    assert.doesNotMatch(String(job.error || ''), /key-based SSH server/, 'not sent to the remote server in the header');
  } finally { dockerService.setActiveServer('local'); }
});

// ---------------------------------------------------------------- task 3: no automatic reset on divergence
/** A local folder project connected to Git (deploy meta source 'folder' + a checkout), not DockGate-managed. */
function connectedGitProject(name) {
  const p = managedGitProject(name);
  fs.unlinkSync(path.join(p.dir, '.dockgate-git.json'));
  fs.writeFileSync(path.join(p.dir, '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: p.dir, composeFile: 'docker-compose.yml', source: 'folder' }));
  return p;
}
async function waitJob(id) {
  let job;
  for (let i = 0; i < 300; i++) { job = (await request(app).get(`/api/compose/deploy-job/${id}`)).body; if (job.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); }
  return job;
}

test('sync, connected project: a diverged checkout stops Sync - no automatic reset; force resets', async () => {
  const p = connectedGitProject('conn1');
  p.push('v2\n');
  fs.writeFileSync(path.join(p.dir, 'local.txt'), 'x'); sh(p.dir, `${G} add local.txt && ${G} commit -qm 'made on the server'`);
  const mine = p.head();
  const job = await syncJob('conn1');
  assert.strictEqual(job.status, 'error', job.log);
  assert.match(job.error, /1 commit the repository does not have.*Force pull/);
  assert.strictEqual(p.head(), mine, 'the server commit is not thrown away');
  assert.doesNotMatch(job.log, /reset --hard/);
  await syncJob('conn1', { force: true });
  assert.notStrictEqual(p.head(), mine, 'force resets to the repository');
  assert.strictEqual(fs.readFileSync(path.join(p.dir, '.env'), 'utf8'), 'SECRET=keep-me\n', '.env kept');
});

test('sync all: a clean project is updated, a diverged one is skipped with the reason and left as it is', async () => {
  const clean = managedGitProject('all1');
  const c2 = clean.push('v2\n');
  const div = connectedGitProject('all2');
  div.push('v2\n');
  fs.writeFileSync(path.join(div.dir, 'local.txt'), 'x'); sh(div.dir, `${G} add local.txt && ${G} commit -qm 'made on the server'`);
  const mine = div.head();
  const r = await request(app).post('/api/compose/git-sync-all').send({});
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(clean.head(), c2, 'the clean one moved');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(clean.dir, '.dockgate-git.json'), 'utf8')).deployedCommit, clean.c1, 'compose failed here: not recorded as deployed');
  assert.strictEqual(div.head(), mine, 'the diverged one did not');
  assert.doesNotMatch(job.log, /reset --hard/);
  const step = job.steps.find(s => s.id === 'proj:all2');
  assert.strictEqual(step.status, 'skipped', JSON.stringify(job.steps));
  assert.match(job.log, /\[all2\] skipped: .*commit the repository does not have/);
});

// ---------------------------------------------------------------- task 4: Sync all / Pull all only on their server
test('sync all / pull all with another server in the header do not touch this host\'s projects', async () => {
  const p = managedGitProject('scope1');
  p.push('v2\n');
  dockerService.setActiveServer('srvb');
  remoteActive = true;
  try {
    for (const route of ['/git-sync-all', '/git-pull-all']) {
      const r = await request(app).post('/api/compose' + route).send({});
      if (r.status === 200 && r.body.jobId) await waitJob(r.body.jobId);
      assert.strictEqual(p.head(), p.c1, `${route}: the local project was not updated from server B's list (${r.status} ${JSON.stringify(r.body).slice(0, 200)})`);
    }
  } finally { dockerService.setActiveServer('local'); }
});

// ---------------------------------------------------------------- task 5: the two suspected bugs
test('remote Git deploy: the plan\'s absolute compose path (what the scan returns) runs Compose in the clone folder', async () => {
  remoteActive = true;
  const composeCalls = [];
  const orig = remoteCompose.runComposeInRemoteDir;
  remoteCompose.runComposeInRemoteDir = async (s, cwd, proj, args) => { composeCalls.push({ cwd, args }); return ''; };
  try {
    const prep = await request(app).post('/api/compose/deploy-git-prepare').send({ project: 'web3', repoUrl: 'https://example.invalid/r.git', target: { mode: 'remote' } });
    assert.strictEqual(prep.status, 200, JSON.stringify(prep.body));
    const root = '/home/deploy/.dockgate/projects/web3';
    const fin = await request(app).post('/api/compose/deploy-folder-finish').send({ uploadId: prep.body.uploadId, up: true, plan: { createNets: [], stacks: [{ name: 'web3', composeFile: `${root}/docker-compose.yml`, services: [], build: false }] } });
    assert.strictEqual(fin.status, 200, JSON.stringify(fin.body));
    const job = await waitJob(fin.body.jobId);
    assert.ok(composeCalls.length, `compose ran: ${job.log}`);
    assert.strictEqual(composeCalls[0].cwd, root, 'in the clone folder, not a nested copy of its path');
    assert.deepStrictEqual(composeCalls[0].args.slice(0, 2), ['-f', 'docker-compose.yml']);
  } finally { remoteCompose.runComposeInRemoteDir = orig; }
});

test('remote server, project written in the editor (files in DockGate): Up / Restart run from DockGate\'s folder, not cd over SSH', async () => {
  const dir = project('ed1', { 'docker-compose.yml': YAML });
  const orig = dockerService.getComposeProject;
  dockerService.getComposeProject = async () => ({ total: 1, running: 1, configFiles: path.join(dir, 'docker-compose.yml'), workingDir: dir });
  dockerService.setActiveServer('srvb');
  remoteActive = true;
  try {
    const { composeHelpers } = require('../../server/routes/compose');
    const r = await composeHelpers.resolveComposeFiles('ed1');
    assert.strictEqual(r.remote, false, `DockGate's own folder: ${JSON.stringify(r)}`);
    assert.strictEqual(r.cwd, dir);
  } finally { dockerService.getComposeProject = orig; dockerService.setActiveServer('local'); }
});

// ---------------------------------------------------------------- final review fixes
test('sync: a project deployed with the branch field left empty follows the repository\'s default branch (master)', async () => {
  const p = managedGitProject('defbr1', { branch: 'master', metaBranch: '' });
  const c2 = p.push('v2\n');
  const job = await syncJob('defbr1');
  assert.doesNotMatch(String(job.error || ''), /couldn't find remote ref/, job.log);
  assert.strictEqual(p.head(), c2);
});

test('sync, connected local project: with a remote server in the header, Compose still runs on the local daemon', async () => {
  const p = connectedGitProject('conn3');
  p.push('v2\n');
  dockerService.setActiveServer('srvb');
  try {
    const job = await syncJob('conn3');
    assert.match(job.log, /docker compose/, `reached the compose step: ${job.log}`);
    assert.doesNotMatch(String(job.error || ''), /key-based SSH server/, 'not sent to the remote server in the header');
  } finally { dockerService.setActiveServer('local'); }
});

test('first deploy, several stacks: a stack named like an existing project is refused, that project untouched', async () => {
  const other = project('taken1', { 'docker-compose.yml': YAML, 'data/keep.txt': 'precious', '.dockgate-deploy.json': JSON.stringify({ mode: 'local', serverId: 'local', workingDir: '/x', composeFile: 'docker-compose.yml', source: 'folder' }) });
  const s = await request(app).post('/api/compose/deploy-folder-start').send({ project: 'multi1' });
  assert.strictEqual(s.status, 200, JSON.stringify(s.body));
  for (const f of ['a/docker-compose.yml', 'b/docker-compose.yml']) await request(app).post('/api/compose/deploy-folder-file').send({ uploadId: s.body.uploadId, path: f, b64: Buffer.from(YAML).toString('base64') });
  const f = await request(app).post('/api/compose/deploy-folder-finish').send({ uploadId: s.body.uploadId, up: false, plan: { createNets: [], stacks: [{ name: 'multi1', composeFile: 'a/docker-compose.yml', services: [] }, { name: 'taken1', composeFile: 'b/docker-compose.yml', services: [] }] } });
  assert.strictEqual(f.status, 409, JSON.stringify(f.body));
  assert.match(f.body.error, /"taken1" already exists/);
  assert.strictEqual(fs.readFileSync(path.join(other, 'data/keep.txt'), 'utf8'), 'precious');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(other, '.dockgate-deploy.json'), 'utf8')).workingDir, '/x', 'its record is not rewritten');
});

test('sync and sync all, remote Git project with several stacks: every stack is started in its own folder', async () => {
  const root = '/home/deploy/.dockgate/projects/rp1';
  project('rp1', {
    '.dockgate-git.json': JSON.stringify({ repoUrl: 'https://example.invalid/r.git', branch: 'main', serverId: 'srvb', deployMode: 'remote', remotePath: root, composeFile: 'deploy/docker-compose.yml', deployedCommit: '', plan: { createNets: [], stacks: [{ name: 'rp1', composeFile: 'deploy/docker-compose.yml', services: [] }, { name: 'rp1-worker', composeFile: 'worker/compose.yml', services: [] }] } }),
    '.dockgate-deploy.json': JSON.stringify({ mode: 'remote', serverId: 'srvb', remotePath: `${root}/deploy`, composeFile: 'docker-compose.yml', source: 'git' }),
  });
  remoteActive = true;
  const calls = [];
  const orig = remoteCompose.runComposeInRemoteDir;
  remoteCompose.runComposeInRemoteDir = async (s, cwd, proj, args) => { calls.push(`${proj}@${cwd} ${args.slice(0, 2).join(' ')}`); return ''; };
  dockerService.setActiveServer('srvb');
  try {
    await syncJob('rp1');
    assert.deepStrictEqual(calls, [`rp1@${root}/deploy -f docker-compose.yml`, `rp1-worker@${root}/worker -f compose.yml`], 'Sync');
    calls.length = 0;
    const r = await request(app).post('/api/compose/git-sync-all').send({});
    await waitJob(r.body.jobId);
    assert.deepStrictEqual(calls.filter(c => c.startsWith('rp1')), [`rp1@${root}/deploy -f docker-compose.yml`, `rp1-worker@${root}/worker -f compose.yml`], 'Sync all');
  } finally { remoteCompose.runComposeInRemoteDir = orig; dockerService.setActiveServer('local'); }
});
