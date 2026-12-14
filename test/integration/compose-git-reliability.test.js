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
remoteCompose.getActiveRemoteServer = () => active;
dockerService.getActiveServerId = () => active.id;
dockerService.getComposeProject = async () => ({ total: 0 });
remoteCompose.resolveRemotePath = async (s, p) => String(p).replace(/^~\//, '/home/deploy/');
remoteCompose.checkComposeAvailable = async () => true;
remoteCompose.checkGitAvailable = async () => true;

// ---- the fake server: `${server id}:${folder}` -> the names in it
const folders = new Map();
const key = (s, p) => `${s.id}:${String(p).replace(/\/+$/, '')}`;
const calls = { git: [], compose: [], removed: [], sshConfig: [] };
let failUp = false, pendingMarker = new Map(); // folder key -> the marker's text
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
  if (args[0] === 'rev-parse') return 'c0ffee1234567890c0ffee1234567890c0ffee12\n';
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
  active = A; failUp = true; calls.sshConfig.length = 0;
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
  active = A; calls.sshConfig.length = 0;
  const p = await prepare('r2', { branch: 'develop' });
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('r2', rootOf(p))] } });
  const job = await waitJob(f.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const gm = rec('r2', '.dockgate-git.json');
  assert.strictEqual(gm.branch, 'develop'); assert.strictEqual(gm.keyId, '7'); assert.strictEqual(gm.deployedCommit, 'c0ffee1234567890c0ffee1234567890c0ffee12');
  assert.strictEqual(calls.sshConfig.length, 1);
});

test('the server in the top bar changes between step 1 and step 2: the project is recorded on the server it was cloned to', async () => {
  active = A; calls.compose.length = 0;
  const p = await prepare('r3');
  active = B; // another tab, or another person, picked another server
  const f = await post('/deploy-folder-finish', { uploadId: p.body.uploadId, up: true, plan: { createNets: [], stacks: [stack('r3', rootOf(p))] } });
  const job = await waitJob(f.body.jobId);
  active = A;
  assert.strictEqual(job.status, 'done', job.log);
  assert.strictEqual(rec('r3', '.dockgate-deploy.json').serverId, 'srva');
  assert.strictEqual(rec('r3', '.dockgate-git.json').serverId, 'srva');
  assert.deepStrictEqual(calls.compose.map(c => c.server), ['srva'], 'Compose ran where the files are');
});

module.exports = { app, post, prepare, stack, rootOf, fileOf, waitJob, rec, calls, folders, pendingMarker, A, B, setActive: (s) => { active = s; }, setFailUp: (v) => { failUp = v; }, key };
