// Deploy from Git must leave a whole project behind, whatever goes wrong on the way: a first start that fails, an
// answer that never reaches the browser, a name refused in step 2, the server in the top bar changing between the
// steps, a stack deleted while others share its clone. The SSH server is faked: its folders are a map, git and
// Compose calls are recorded.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-gitrel-test-'));

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { stmts } = require('../../server/db');
const remoteCompose = require('../../server/remote-compose');
const dockerService = require('../../server/docker');
const { COMPOSE_DIR } = require('../../server/routes/compose-shared');

const A = { id: 'srva', name: 'Server A', host: '203.0.113.41' };
const B = { id: 'srvb', name: 'Server B', host: '203.0.113.42' };
stmts.insertServer.run('srva', 'ssh', A.host, 22, 'deploy', null, null, null, '', 'Server A', 0);
stmts.insertServer.run('srvb', 'ssh', B.host, 22, 'deploy', null, null, null, '', 'Server B', 0);
let active = A;
/** Pick the server of the top bar (what another tab or person can change at any time). */
const use = (srv) => { active = srv; dockerService.setActiveServer(srv.id); };
use(A);
remoteCompose.getActiveRemoteServer = () => (active.id === 'local' ? null : active);
dockerService.getComposeProject = async () => ({ total: 0 });
remoteCompose.resolveRemotePath = async (s, p) => String(p).replace(/^~\//, '/home/deploy/');
remoteCompose.checkComposeAvailable = async () => true;
remoteCompose.checkGitAvailable = async () => true;

// ---- the fake server: `${server id}:${folder}` -> the names in it
const folders = new Map();
const key = (s, p) => `${s.id}:${String(p).replace(/\/+$/, '')}`;
const calls = { git: [], compose: [], removed: [], sshConfig: [] };
let failUp = false, pendingMarker = new Map(); // folder key -> the marker's text
const C1 = 'c0ffee1234567890c0ffee1234567890c0ffee12', C2 = 'beef001234567890beef001234567890beef0012';
const gitState = { head: C1, fetched: C1, remote: '' }; // the checkout's commit, what a fetch brings, what the repository answers
const unq = (s) => String(s).replace(/^'|'$/g, '');
const j64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const SCAN = ['F:./docker-compose.yml', `J:${j64({ services: { web: {} } })}`, 'F:./infra/docker-compose.yml', `J:${j64({ services: { db: {} } })}`, 'F:./api/docker-compose.yml', `J:${j64({ services: { api: {} } })}`].join('\n');
remoteCompose.execRemote = async (s, cmd) => {
  let m;
  if ((m = /^if \[ -e ('[^']+') \]; then ls -A/.exec(cmd))) { const l = folders.get(key(s, unq(m[1]))) || []; return { code: 0, stdout: l[0] ? `${l[0]}\n` : '', stderr: '' }; }
  if ((m = /^\[ -e ('[^']+') \] && echo yes/.exec(cmd))) return { code: 0, stdout: folders.has(key(s, unq(m[1]))) ? 'yes\n' : '', stderr: '' };
  if ((m = /cat ('[^']+\/\.git\/dockgate-pending')/.exec(cmd))) { const t = pendingMarker.get(key(s, unq(m[1]).replace(/\/\.git\/dockgate-pending$/, ''))); return { code: t ? 0 : 1, stdout: t || '', stderr: '' }; }
  if ((m = /> ('[^']+\/\.git\/dockgate-pending')/.exec(cmd))) { pendingMarker.set(key(s, unq(m[1]).replace(/\/\.git\/dockgate-pending$/, '')), (/printf %s ('[^']*')/.exec(cmd) || [])[1] ? unq(/printf %s ('[^']*')/.exec(cmd)[1]) : 'x'); return { code: 0, stdout: '', stderr: '' }; }
  if ((m = /rm -f ('[^']+\/\.git\/dockgate-pending')/.exec(cmd))) { pendingMarker.delete(key(s, unq(m[1]).replace(/\/\.git\/dockgate-pending$/, ''))); return { code: 0, stdout: '', stderr: '' }; }
  if (/^timeout 120 sh -c/.test(cmd)) return { code: 0, stdout: SCAN, stderr: '' };
  return { code: 0, stdout: '', stderr: '' };
};
remoteCompose.runGitOnRemote = async (s, keyId, cwd, args) => {
  calls.git.push({ server: s.id, keyId: keyId || '', cwd: cwd || '', args: args.join(' ') });
  if (args[0] === 'clone') { folders.set(key(s, args[args.length - 1]), ['.git', 'docker-compose.yml', 'infra', 'api']); return ''; }
  if (args[0] === 'rev-parse' && args.includes('--abbrev-ref')) return 'main\n';
  if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return `${cwd}\n`;
  if (args[0] === 'rev-parse' && args.includes('--show-prefix')) return '\n';
  if (args[0] === 'rev-parse' && args[1] === 'HEAD') return `${gitState.head}\n`;
  if (args[0] === 'rev-parse') return `${gitState.fetched}\n`;
  if (args[0] === 'ls-remote') return gitState.remote ? `${gitState.remote}\trefs/heads/main\n` : '';
  return '';
};
remoteCompose.runComposeInRemoteDir = async (s, cwd, proj, args) => {
  calls.compose.push({ server: s.id, cwd, proj, args: args.join(' ') });
  if (failUp && args.includes('up')) throw Object.assign(new Error('compose exited with code 1: pull access denied'), { statusCode: 400 });
  return '';
};
remoteCompose.removeRemoteDir = async (s, p) => { calls.removed.push(key(s, p)); for (const k of [...folders.keys()]) if (k === key(s, p) || k.startsWith(key(s, p) + '/')) folders.delete(k); pendingMarker.delete(key(s, p)); return p; };
remoteCompose.persistGitSshConfig = async (s, root, keyId) => { calls.sshConfig.push({ server: s.id, root, keyId: String(keyId) }); };

const app = express();
app.use(express.json());
app.use('/api/compose', require('../../server/routes/compose'));
const post = (u, b) => request(app).post('/api/compose' + u).send(b || {});
const REPO = 'git@github.com:acme/shop.git';
async function waitJob(id) {
  for (let i = 0; i < 200; i++) { const r = await request(app).get('/api/compose/deploy-job/' + id); if (r.body.status !== 'running') return r.body; await new Promise(res => setTimeout(res, 25)); }
  throw new Error('job did not finish');
}
const rec = (name, file) => { try { return JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, name, file), 'utf8')); } catch (e) { return null; } };
const prepare = (project, extra = {}) => post('/deploy-git-prepare', { repoUrl: REPO, branch: '', keyId: '7', project, target: { mode: 'remote', place: 'server' }, ...extra });
const stack = (name, file) => ({ name, composeFile: file, services: [], build: false, noCache: false, pull: false, noDeps: false });
const rootOf = (p) => p.body.files.find(f => f.path === 'docker-compose.yml').absFile;
const fileOf = (p, dir) => p.body.files.find(f => f.path === `${dir}/docker-compose.yml`).absFile;

test('a first start that fails still leaves the Git record, the key and the webhook secret - Update from Git and Up work afterwards', async () => {
  use(A); failUp = true; calls.sshConfig.length = 0;
  const p = await prepare('r1');
  assert.strictEqual(p.status, 200, JSON.stringify(p.body));
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('r1', rootOf(p))] } });
  const job = await waitJob(f.body.jobId);
  failUp = false;
  assert.strictEqual(job.status, 'error', 'the start failed');
  const gm = rec('r1', '.dockgate-git.json');
  assert.ok(gm, 'the Git record is written before the first start');
  assert.strictEqual(gm.repoUrl, REPO); assert.strictEqual(gm.keyId, '7'); assert.strictEqual(gm.serverId, 'srva');
  assert.strictEqual(gm.secret, p.body.webhookSecret, 'the webhook the wizard showed keeps working');
  assert.strictEqual(gm.remotePath, '/home/deploy/.dockgate/projects/r1');
  assert.strictEqual(gm.branch, 'main', 'an empty branch field is recorded as the branch that was cloned');
  assert.deepStrictEqual(calls.sshConfig, [{ server: 'srva', root: '/home/deploy/.dockgate/projects/r1', keyId: '7' }], 'the clone is told which key to use - git by hand works on the server');
  assert.ok(rec('r1', '.dockgate-deploy.json'), 'and the project is in the list, to be started again');
});

test('a first start that works writes the same record', async () => {
  use(A); calls.sshConfig.length = 0;
  const p = await prepare('r2', { branch: 'develop' });
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('r2', rootOf(p))] } });
  const job = await waitJob(f.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const gm = rec('r2', '.dockgate-git.json');
  assert.strictEqual(gm.branch, 'develop'); assert.strictEqual(gm.keyId, '7'); assert.strictEqual(gm.deployedCommit, 'c0ffee1234567890c0ffee1234567890c0ffee12');
  assert.strictEqual(calls.sshConfig.length, 1);
});

test('the server in the top bar changes between step 1 and step 2: the project is recorded on the server it was cloned to', async () => {
  use(A); calls.compose.length = 0;
  const p = await prepare('r3');
  use(B); // another tab, or another person, picked another server
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('r3', rootOf(p))] } });
  const job = await waitJob(f.body.jobId);
  use(A);
  assert.strictEqual(job.status, 'done', job.log);
  assert.strictEqual(rec('r3', '.dockgate-deploy.json').serverId, 'srva');
  assert.strictEqual(rec('r3', '.dockgate-git.json').serverId, 'srva');
  assert.deepStrictEqual(calls.compose.map(c => c.server), ['srva'], 'Compose ran where the files are');
});

async function threeStacks(name) {
  const p = await prepare(name);
  const plan = { createNets: [], stacks: [stack(name, rootOf(p)), stack(`${name}-infra`, fileOf(p, 'infra')), stack(`${name}-api`, fileOf(p, 'api'))] };
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan });
  const job = await waitJob(f.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  return `/home/deploy/.dockgate/projects/${name}`;
}
const del = (name, q = '') => request(app).delete(`/api/compose/${name}${q}`).send({});

test('deleting the stack at the top of a clone keeps the files while other stacks of the deploy use them - and their Git access', async () => {
  use(A); calls.removed.length = 0;
  const root = await threeStacks('shop');
  const r = await del('shop'); // "Remove the project files" is ticked by default
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(calls.removed, [], 'nothing is removed on the server');
  assert.deepStrictEqual(r.body.keptFiles.sharedWith.sort(), ['shop-api', 'shop-infra']);
  assert.strictEqual(r.body.keptFiles.folder, root);
  assert.strictEqual(rec('shop', '.dockgate-deploy.json'), null, 'the stack itself is gone from the list');
  assert.strictEqual(rec('shop', '.dockgate-git.json').keyId, '7', 'the Git record stays: the other stacks fetch with it');
  assert.ok(rec('shop-infra', '.dockgate-deploy.json') && rec('shop-api', '.dockgate-deploy.json'));
});

test('deleting a stack in a subfolder of a shared clone does not cut that folder out of the checkout', async () => {
  use(A); calls.removed.length = 0;
  const r = await del('shop-api');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(calls.removed, []);
  assert.deepStrictEqual(r.body.keptFiles.sharedWith, ['shop-infra']);
});

test('deleting the last stack of a clone removes the whole clone and the Git record that was kept for it', async () => {
  use(A); calls.removed.length = 0;
  const r = await del('shop-infra');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(calls.removed, [key(A, '/home/deploy/.dockgate/projects/shop')], 'the clone root, not only the subfolder');
  assert.strictEqual(r.body.keptFiles, undefined);
  assert.ok(!fs.existsSync(path.join(COMPOSE_DIR, 'shop')), 'the kept Git record goes with the last stack');
  assert.ok(!fs.existsSync(path.join(COMPOSE_DIR, 'shop-infra')));
});

test('a project that shares nothing is deleted with its folder, as before', async () => {
  use(A); calls.removed.length = 0;
  const p = await prepare('solo');
  await waitJob((await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('solo', rootOf(p))] } })).body.jobId);
  const r = await del('solo');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(calls.removed, [key(A, '/home/deploy/.dockgate/projects/solo')]);
  assert.ok(!fs.existsSync(path.join(COMPOSE_DIR, 'solo')));
  // and with "Remove the project files" unticked nothing on the server goes
  calls.removed.length = 0;
  const q = await prepare('solo2');
  await waitJob((await post('/deploy-folder-finish', { uploadId: q.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('solo2', rootOf(q))] } })).body.jobId);
  await del('solo2', '?files=0');
  assert.deepStrictEqual(calls.removed, []);
});

test('this host, kept in DockGate: the stack at the top is deleted, the files and the Git record stay for the stack in its subfolder; the last one takes them', async () => {
  const { managedDir, writeDeployMeta } = require('../../server/routes/compose-shared');
  use({ id: 'local' });
  try {
    const top = managedDir('loc');
    fs.mkdirSync(path.join(top, 'api'), { recursive: true });
    fs.writeFileSync(path.join(top, 'docker-compose.yml'), 'services:\n  web:\n    image: nginx\n');
    fs.writeFileSync(path.join(top, 'api', 'docker-compose.yml'), 'services:\n  api:\n    image: node\n');
    writeDeployMeta('loc', { mode: 'local', serverId: 'local', workingDir: top, composeFile: 'docker-compose.yml', source: 'git' });
    fs.writeFileSync(path.join(top, '.dockgate-git.json'), JSON.stringify({ repoUrl: REPO, branch: 'main', keyId: '7', serverId: 'local', secret: 's' }));
    writeDeployMeta('loc-api', { mode: 'local', serverId: 'local', workingDir: path.join(top, 'api'), composeFile: 'docker-compose.yml', source: 'git' });
    let r = await del('loc');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.keptFiles.sharedWith, ['loc-api']);
    assert.ok(fs.existsSync(path.join(top, 'api', 'docker-compose.yml')), 'the other stack keeps its files');
    assert.strictEqual(rec('loc', '.dockgate-deploy.json'), null);
    assert.strictEqual(rec('loc', '.dockgate-git.json').keyId, '7');
    r = await del('loc-api');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.ok(!fs.existsSync(top) && !fs.existsSync(managedDir('loc-api')), 'the last stack takes the clone and the kept record');
  } finally { use(A); }
});

test('step 2 refused for a name that exists: the clone and the session stay, and the same step works with the name fixed', async () => {
  use(A); calls.removed.length = 0; calls.git.length = 0;
  const p = await prepare('k1');
  const bad = { createNets: [], stacks: [stack('k1', rootOf(p)), stack('r2', fileOf(p, 'infra'))] }; // r2 is a project already
  const f1 = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: bad });
  assert.strictEqual(f1.status, 409, JSON.stringify(f1.body));
  assert.strictEqual(f1.body.sessionKept, true, 'the answer says the choice can be made again');
  assert.deepStrictEqual(calls.removed, [], 'the clone is not removed for a name');
  bad.stacks[1].name = 'k1-infra';
  const f2 = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: bad });
  assert.strictEqual(f2.status, 200, JSON.stringify(f2.body));
  assert.strictEqual((await waitJob(f2.body.jobId)).status, 'done');
  assert.strictEqual(calls.git.filter(c => c.args.startsWith('clone')).length, 1, 'cloned once');
});

test('the answer of step 1 never reached the browser: the same request again continues with the clone that is there', async () => {
  use(A); calls.git.length = 0;
  const p1 = await prepare('k2');
  assert.strictEqual(p1.status, 200);
  const p2 = await prepare('k2'); // the user presses Deploy again
  assert.strictEqual(p2.status, 200, JSON.stringify(p2.body));
  assert.strictEqual(p2.body.uploadId, p1.body.uploadId);
  assert.strictEqual(p2.body.resumed, true);
  assert.strictEqual(p2.body.files.length, 3);
  assert.strictEqual(p2.body.webhookSecret, p1.body.webhookSecret);
  assert.strictEqual(calls.git.filter(c => c.args.startsWith('clone')).length, 1, 'no second clone');
  // another repository for the same name is not the same request: refused, as a folder that is not empty
  const other = await prepare('k2', { repoUrl: 'git@github.com:acme/other.git' });
  assert.strictEqual(other.status, 409, JSON.stringify(other.body));
  await post('/deploy-folder-abort', { uploadId: p1.body.uploadId });
});

test('a clone left by a deploy that never finished (DockGate restarted) is recognized by its marker and replaced; any other folder is never touched', async () => {
  use(A); calls.removed.length = 0; calls.git.length = 0;
  const left = '/home/deploy/.dockgate/projects/k3';
  folders.set(key(A, left), ['.git', 'docker-compose.yml']); pendingMarker.set(key(A, left), 'k3'); // no session knows it
  const p = await prepare('k3');
  assert.strictEqual(p.status, 200, JSON.stringify(p.body));
  assert.deepStrictEqual(calls.removed, [key(A, left)], 'the unfinished clone is removed');
  assert.strictEqual(calls.git.filter(c => c.args.startsWith('clone')).length, 1, 'and cloned again');
  assert.strictEqual(pendingMarker.get(key(A, left)), 'k3', 'the new clone is marked until its deploy is recorded');
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('k3', rootOf(p))] } });
  assert.strictEqual((await waitJob(f.body.jobId)).status, 'done');
  assert.strictEqual(pendingMarker.has(key(A, left)), false, 'a recorded project is not "unfinished" any more');
  // a folder with files and no marker, or the marker of another project: refused, nothing removed
  calls.removed.length = 0;
  folders.set(key(A, '/home/deploy/.dockgate/projects/k4'), ['data.db']);
  assert.strictEqual((await prepare('k4')).status, 409);
  folders.set(key(A, '/home/deploy/.dockgate/projects/k5'), ['.git']); pendingMarker.set(key(A, '/home/deploy/.dockgate/projects/k5'), 'someone-else');
  assert.strictEqual((await prepare('k5')).status, 409);
  assert.deepStrictEqual(calls.removed, []);
});

const ALL_BRANCHES = 'config remote.origin.fetch +refs/heads/*:refs/remotes/origin/*';

test('the clone knows every branch of the repository (it is --depth 1 of one): git fetch and checkout by hand work', async () => {
  use(A); calls.git.length = 0;
  const p = await prepare('m1');
  assert.strictEqual(p.status, 200, JSON.stringify(p.body));
  assert.ok(calls.git.some(c => c.cwd === '/home/deploy/.dockgate/projects/m1' && c.args === ALL_BRANCHES), JSON.stringify(calls.git.map(c => c.args)));
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('m1', rootOf(p))] } });
  assert.strictEqual((await waitJob(f.body.jobId)).status, 'done');
});

test('a `git pull` typed by hand on the server reads "pulled, not started" - not an update to offer again', async () => {
  use(A);
  const st = async () => (await request(app).get('/api/compose/m1/git-status?fresh=1')).body;
  gitState.remote = C2; gitState.head = C1;
  let r = await st();
  assert.strictEqual(r.behind, true); assert.strictEqual(r.pulled, false);
  gitState.head = C2; // someone pulled by hand: the files are the new commit, the containers still the old one
  r = await st();
  assert.strictEqual(r.pulled, true, JSON.stringify(r)); assert.strictEqual(r.behind, false);
  gitState.remote = ''; gitState.head = C1;
});

test('Git > Access with an SSH key tells the clone which key to use; so does an update from the Update from Git window', async () => {
  use(A); calls.sshConfig.length = 0;
  // a stack DockGate did not clone (no key of its own): the key chosen in Access is the one it fetches with
  const { writeDeployMeta } = require('../../server/routes/compose-shared');
  folders.set(key(A, '/srv/adopted'), ['.git', 'docker-compose.yml']);
  writeDeployMeta('adopted1', { mode: 'remote', serverId: 'srva', remotePath: '/srv/adopted', composeFile: 'docker-compose.yml', source: 'adopt' });
  const a = await request(app).put('/api/compose/adopted1/git-access').send({ method: 'key', keyId: '9' });
  assert.strictEqual(a.status, 200, JSON.stringify(a.body));
  assert.deepStrictEqual(calls.sshConfig, [{ server: 'srva', root: '/srv/adopted', keyId: '9' }]);
  // a stack DockGate cloned with its own key: that key stays the one it fetches with - Access must not point the
  // clone at another one (git by hand and DockGate would then use two different keys)
  calls.sshConfig.length = 0;
  const b = await request(app).put('/api/compose/m1/git-access').send({ method: 'key', keyId: '9' });
  assert.strictEqual(b.status, 200, JSON.stringify(b.body));
  assert.deepStrictEqual(calls.sshConfig, [], 'the clone stays on the key it was cloned with');
  calls.sshConfig.length = 0;
  const pv = await post('/m1/git/preview', {});
  assert.strictEqual(pv.status, 200, JSON.stringify(pv.body));
  assert.deepStrictEqual(calls.sshConfig, [], 'a preview writes nothing');
  const up = await post('/m1/git/update', { previewId: pv.body.previewId, mode: 'pull', redeploy: false });
  assert.strictEqual(up.status, 200, JSON.stringify(up.body));
  await waitJob(up.body.jobId);
  assert.ok(calls.sshConfig.some(c => c.root === '/home/deploy/.dockgate/projects/m1'), 'the update leaves the clone usable by hand');
});

test('three stacks, the first does not start: the other two are in the list too (not started), not lost', async () => {
  use(A); failUp = true;
  const p = await prepare('trio');
  const plan = { createNets: [], stacks: [stack('trio', rootOf(p)), stack('trio-infra', fileOf(p, 'infra')), stack('trio-api', fileOf(p, 'api'))] };
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan });
  const job = await waitJob(f.body.jobId);
  failUp = false;
  assert.strictEqual(job.status, 'error');
  for (const n of ['trio', 'trio-infra', 'trio-api']) assert.ok(rec(n, '.dockgate-deploy.json'), `${n} is recorded`);
  assert.strictEqual(rec('trio-api', '.dockgate-deploy.json').remotePath, '/home/deploy/.dockgate/projects/trio/api');
});

module.exports = { app, post, prepare, stack, rootOf, fileOf, waitJob, rec, calls, folders, pendingMarker, A, B, setActive: use, setFailUp: (v) => { failUp = v; }, key };

test('git by hand: the window checks a project on the server, Fix runs on that project\'s server, clone and key - and a project kept in DockGate is told why it does not apply', async () => {
  const GBH = require('../../server/git-by-hand');
  const SR = require('../../server/ssh-read');
  const seen = [];
  const origCheck = GBH.check, origFix = GBH.fix, origRead = SR.readOnServer;
  GBH.check = async (io) => { seen.push({ op: 'check', root: io.root, keyId: io.keyId, token: io.token }); await io.run('echo hi'); return { applicable: true, works: false, blocked: null, plan: [{ id: 'sshCommand' }] }; };
  GBH.fix = async (io) => { seen.push({ op: 'fix', root: io.root, keyId: io.keyId }); return { works: true, changed: [{ id: 'sshCommand' }], rolledBack: false, problem: '' }; };
  SR.readOnServer = async (server, cmd) => { seen.push({ op: 'run', server: server.id, cmd }); return { code: 0, stdout: '', stderr: '', out: '' }; };
  try {
    use(A);
    const g = await request(app).get('/api/compose/m1/git/by-hand');
    assert.strictEqual(g.status, 200, JSON.stringify(g.body));
    // the key DockGate itself fetches with: the one m1 was cloned with (Git > Access does not replace it, by design)
    assert.deepStrictEqual(seen[0], { op: 'check', root: '/home/deploy/.dockgate/projects/m1', keyId: '7', token: '' });
    assert.deepStrictEqual(seen[1], { op: 'run', server: 'srva', cmd: 'echo hi' }, 'on the project\'s own server, over the kept connection');
    const f = await post('/m1/git/by-hand');
    assert.strictEqual(f.status, 200, JSON.stringify(f.body));
    assert.strictEqual(f.body.works, true);
    // Git health check: a column for it
    const h = await request(app).get('/api/compose/git-health?server=srva');
    const row = (h.body.projects || []).find(p => p.project === 'm1');
    assert.ok(row && row.byHand, JSON.stringify(h.body).slice(0, 300));
    assert.strictEqual(row.byHand.canFix, true);
  } finally { GBH.check = origCheck; GBH.fix = origFix; SR.readOnServer = origRead; }
});

test('an update of a repository with several stacks leaves each stack its own folder and compose file', async () => {
  use(A);
  const p = await prepare('order');
  const plan = { createNets: [], stacks: [stack('order-api', fileOf(p, 'api')), stack('order', rootOf(p))] }; // the top stack is not the first
  await waitJob((await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan })).body.jobId);
  const before = rec('order', '.dockgate-deploy.json');
  assert.deepStrictEqual([before.remotePath, before.composeFile], ['/home/deploy/.dockgate/projects/order', 'docker-compose.yml']);
  const job = await waitJob((await post('/order/git-sync')).body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.deepStrictEqual(rec('order', '.dockgate-deploy.json'), before, 'Up of the top stack still runs its own file, not the first one of the plan');
});

test('an update of a repository whose stacks all have other names makes no extra project', async () => {
  use(A);
  const p = await prepare('mono');
  const plan = { createNets: [], stacks: [stack('mono-api', fileOf(p, 'api')), stack('mono-infra', fileOf(p, 'infra'))] };
  await waitJob((await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan })).body.jobId);
  assert.strictEqual(rec('mono', '.dockgate-deploy.json'), null);
  const job = await waitJob((await post('/mono/git-sync')).body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.strictEqual(rec('mono', '.dockgate-deploy.json'), null, 'no stack named mono appears in the list');
});
