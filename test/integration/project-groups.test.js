// One project per repository: the stacks of one checkout are one project in the list (GET /api/compose: group), are
// started and stopped together (POST /:stack/stacks/:action), and a stack that was deleted stays deleted - the next
// update of the project must not start it again. The SSH server is faked; git and Compose calls are recorded.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-groups-'));

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { db, stmts } = require('../../server/db');
const remoteCompose = require('../../server/remote-compose');
const dockerService = require('../../server/docker');
const SS = require('../../server/swarm-stacks');
const { COMPOSE_DIR, managedDir, writeDeployMeta } = require('../../server/routes/compose-shared');

const A = { id: 'srva', name: 'Server A', host: '203.0.113.41' }, B = { id: 'srvb', name: 'Server B', host: '203.0.113.42' };
for (const s of [A, B]) stmts.insertServer.run(s.id, 'ssh', s.host, 22, 'deploy', null, null, null, '', s.name, 0);
let active = A, running = [], checkouts = {}, probes = 0, probeFails = false, failFor = new Set();
const use = (s) => { active = s; dockerService.setActiveServer(s.id); };
remoteCompose.getActiveRemoteServer = () => (active.id === 'local' ? null : active);
dockerService.listComposeProjects = async () => running.map(r => ({ services: ['web'], running: 1, stopped: 0, total: 1, configFiles: '', ...r }));
Object.defineProperty(dockerService, 'docker', { configurable: true, value: { listContainers: async () => [], listImages: async () => [] } }); // the servers are not there: no waiting for them
dockerService.getComposeProject = async () => ({ total: 0, workingDir: '' });
remoteCompose.resolveRemotePath = async (s, p) => String(p);
const C1 = 'c0ffee1234567890c0ffee1234567890c0ffee12';
let head = C1;
const calls = { compose: [], removed: [] };
remoteCompose.execRemote = async (s, cmd) => {
  if (!/dockgate-checkouts/.test(cmd)) return { code: 0, stdout: '', stderr: '' };
  probes++;
  if (probeFails) throw new Error('connection lost');
  // what the probe prints: "<folder>\t<its checkout>" for each folder asked
  return { code: 0, stdout: Object.entries(checkouts).filter(([d]) => cmd.includes(`'${d}'`)).map(([d, r]) => `${d}\t${r}\n`).join(''), stderr: '' };
};
remoteCompose.runGitOnRemote = async (s, keyId, cwd, args) => (args[0] === 'rev-parse' && args.includes('--show-toplevel') ? `${cwd}\n` : args.includes('--show-prefix') ? '\n' : args[0] === 'rev-parse' ? `${head}\n` : '');
remoteCompose.runComposeInRemoteDir = async (s, cwd, proj, args) => {
  calls.compose.push({ proj, cwd, verb: ['up', 'down', 'restart'].find(v => args.includes(v)) });
  if (failFor.has(proj)) throw Object.assign(new Error('exited with code 1: pull access denied'), { statusCode: 400 });
  return '';
};
remoteCompose.removeRemoteDir = async (s, p) => { calls.removed.push(p); return p; };

const compose = require('../../server/routes/compose');
compose.mirrorAdapterFor = () => ({ list: async () => ({}), read: async () => '', write: async () => {}, remove: async () => {}, mkdir: async () => {} });
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.userId = 'ali'; next(); });
app.use('/api/compose', compose);
const post = (u, b) => request(app).post(`/api/compose${u}`).send(b || {});
const del = (name, q = '') => request(app).delete(`/api/compose/${name}${q}`).send({});
const list = async (q = '') => { const r = await request(app).get(`/api/compose${q}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const groupOf = (rows, name) => rows.find(p => p.name === name).group;
const gitRec = (name) => { try { return JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, name, '.dockgate-git.json'), 'utf8')); } catch (e) { return null; } };
async function job(id) {
  for (let i = 0; i < 200; i++) { const r = await request(app).get(`/api/compose/deploy-job/${id}`); if (r.body.status !== 'running') return r.body; await new Promise(r2 => setTimeout(r2, 20)); }
  throw new Error('the job did not finish');
}
/** A repository DockGate deployed on a server: stacks = { name: subfolder ('' = its top) }, in the order of the plan. */
function repo(owner, stacks, { server = A, root = `/srv/${owner}` } = {}) {
  for (const [n, sub] of Object.entries(stacks)) writeDeployMeta(n, { mode: 'remote', serverId: server.id, remotePath: path.posix.join(root, sub), composeFile: 'docker-compose.yml', source: 'git' });
  fs.mkdirSync(managedDir(owner), { recursive: true });
  fs.writeFileSync(path.join(managedDir(owner), '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://example.com/r.git', branch: 'main', serverId: server.id, deployMode: 'remote', remotePath: root, deployedCommit: 'aaaaaaa', secret: 's',
    plan: { createNets: [], stacks: Object.entries(stacks).map(([name, sub]) => ({ name, composeFile: path.posix.join(sub, 'docker-compose.yml') })) } }));
  return root;
}
beforeEach(() => {
  fs.rmSync(COMPOSE_DIR, { recursive: true, force: true }); fs.mkdirSync(COMPOSE_DIR, { recursive: true });
  use(A); running = []; checkouts = {}; probes = 0; probeFails = false; failFor = new Set(); head = C1;
  calls.compose.length = 0; calls.removed.length = 0; compose._forgetCheckouts?.();
});

// ---------------------------------------------------------------- the list
test('the stacks of one repository carry the same project, in the order of its deploy; a repository with one stack carries none', async () => {
  repo('shop', { shop: '', 'shop-db': 'db', 'shop-api': 'api' });
  repo('solo', { solo: '' });
  const rows = await list();
  const want = { id: 'shop', name: 'shop', dir: '/srv/shop', record: true, stacks: ['shop', 'shop-db', 'shop-api'], starts: ['shop', 'shop-db', 'shop-api'] };
  for (const n of want.stacks) assert.deepStrictEqual(groupOf(rows, n), want);
  assert.equal(groupOf(rows, 'solo'), undefined);
});

test('a stack of the checkout that is not in the deploy belongs to the project too, and is not one an update starts', async () => {
  repo('shop', { shop: '', 'shop-db': 'db' });
  writeDeployMeta('extra', { mode: 'remote', serverId: A.id, remotePath: '/srv/shop/tools', composeFile: 'docker-compose.yml', source: 'adopt' });
  const g = groupOf(await list(), 'extra');
  assert.deepStrictEqual(g.stacks, ['shop', 'shop-db', 'extra']); assert.deepStrictEqual(g.starts, ['shop', 'shop-db']);
});

test('not one project: a folder whose name only begins the same, and the same folder on another server', async () => {
  repo('shop', { shop: '', 'shop-db': 'db' });
  writeDeployMeta('other', { mode: 'remote', serverId: A.id, remotePath: '/srv/shop2', composeFile: 'docker-compose.yml', source: 'folder' });
  writeDeployMeta('far', { mode: 'remote', serverId: B.id, remotePath: '/srv/shop/api', composeFile: 'docker-compose.yml', source: 'folder' });
  const rows = await list();
  assert.equal(groupOf(rows, 'other'), undefined); assert.deepStrictEqual(groupOf(rows, 'shop').stacks, ['shop', 'shop-db']);
  assert.ok(!rows.some(p => p.name === 'far'));
});

test('kept in DockGate and copied to the server: one project as well', async () => {
  repo('mir', { mir: '', 'mir-db': 'db' });
  for (const [n, sub] of [['mir', ''], ['mir-db', 'db']]) writeDeployMeta(n, { mode: 'remote', serverId: A.id, remotePath: path.posix.join('/srv/mir', sub), composeFile: 'docker-compose.yml', source: 'git', primary: 'dockgate', localDir: managedDir('mir'), mirrorRoot: '/srv/mir' });
  assert.deepStrictEqual(groupOf(await list(), 'mir-db').stacks, ['mir', 'mir-db']);
});

test('this host: the stacks of a clone in DockGate\'s folder', async () => {
  use({ id: 'local' });
  const top = managedDir('loc');
  for (const sub of ['', 'api']) { fs.mkdirSync(path.join(top, sub), { recursive: true }); fs.writeFileSync(path.join(top, sub, 'docker-compose.yml'), 'services: {}\n'); }
  writeDeployMeta('loc', { mode: 'local', serverId: 'local', workingDir: top, composeFile: 'docker-compose.yml', source: 'git' });
  writeDeployMeta('loc-api', { mode: 'local', serverId: 'local', workingDir: path.join(top, 'api'), composeFile: 'docker-compose.yml', source: 'git' });
  fs.writeFileSync(path.join(top, '.dockgate-git.json'), JSON.stringify({ repoUrl: 'x', branch: 'main', serverId: 'local', localDir: top }));
  assert.deepStrictEqual(groupOf(await list(), 'loc-api').stacks, ['loc', 'loc-api']);
});

test('All servers: the projects of another server are grouped too; a locked one shows its names only', async () => {
  repo('far', { far: '', 'far-db': 'db' }, { server: B });
  assert.deepStrictEqual(groupOf(await list('?server=all'), 'far-db').stacks, ['far', 'far-db']);
  db.prepare('UPDATE servers SET access_pass = ? WHERE id = ?').run('salt:hash', B.id);
  try { assert.equal(groupOf(await list('?server=all'), 'far-db'), undefined); }
  finally { db.prepare('UPDATE servers SET access_pass = NULL WHERE id = ?').run(B.id); }
});

// ---------------------------------------------------------------- a checkout DockGate has no Git record of
test('stacks started by hand from one checkout are one project too, asked of the server once', async () => {
  running = [{ name: 'crm', workingDir: '/opt/crm' }, { name: 'crm-db', workingDir: '/opt/crm/db' }, { name: 'alone', workingDir: '/opt/alone' }];
  checkouts = { '/opt/crm': '/opt/crm', '/opt/crm/db': '/opt/crm', '/opt/alone': '/opt/alone' };
  const rows = await list();
  assert.deepStrictEqual(groupOf(rows, 'crm-db'), { id: '/opt/crm', name: 'crm', dir: '/opt/crm', record: false, stacks: ['crm', 'crm-db'], starts: [] });
  assert.equal(groupOf(rows, 'alone'), undefined);
  await list();
  assert.equal(probes, 1, 'the list is asked every 15 seconds: the answer is kept');
});

test('a checkout with no stack at its top is named after its folder', async () => {
  running = [{ name: 'web', workingDir: '/opt/crm/web' }, { name: 'db', workingDir: '/opt/crm/db' }];
  checkouts = { '/opt/crm/web': '/opt/crm', '/opt/crm/db': '/opt/crm' };
  const g = groupOf(await list(), 'web');
  assert.equal(g.name, 'crm'); assert.deepStrictEqual(g.stacks, ['db', 'web']);
});

test('a home folder or a folder like /opt kept in Git does not make one project of everything in it', async () => {
  running = [{ name: 'a', workingDir: '/home/deploy/a' }, { name: 'b', workingDir: '/home/deploy/b' }, { name: 'c', workingDir: '/opt/c' }, { name: 'd', workingDir: '/opt/d' }, { name: 'e', workingDir: '/root/e' }, { name: 'f', workingDir: '/root/f' }];
  checkouts = { '/home/deploy/a': '/home/deploy', '/home/deploy/b': '/home/deploy', '/opt/c': '/opt', '/opt/d': '/opt', '/root/e': '/root', '/root/f': '/root' };
  assert.ok((await list()).every(p => !p.group));
});

test('the server does not answer the question: the list is shown, without these projects', async () => {
  running = [{ name: 'crm', workingDir: '/opt/crm' }, { name: 'crm-db', workingDir: '/opt/crm/db' }]; probeFails = true;
  const rows = await list();
  assert.equal(rows.length, 2); assert.ok(rows.every(p => !p.group));
});

test('the question as a shell runs it: the checkout around a folder, nothing for one outside Git, names with quotes and spaces', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'dg probe\'s ')), repoDir = path.join(top, 'crm');
  for (const d of ['crm/.git', 'crm/db/deep', 'plain']) fs.mkdirSync(path.join(top, d), { recursive: true });
  try {
    const out = require('node:child_process').execFileSync('sh', ['-c', require('../../server/project-groups').probeLine([path.join(repoDir, 'db', 'deep'), repoDir, path.join(top, 'plain'), path.join(top, 'gone')])]).toString();
    assert.deepStrictEqual(out.trim().split('\n'), [`${path.join(repoDir, 'db', 'deep')}\t${repoDir}`, `${repoDir}\t${repoDir}`]);
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- all stacks together
test('Up starts every stack in order as one job, and the project runs the commit of its checkout then', async () => {
  repo('shop', { 'shop-db': 'db', shop: '' });
  const r = await post('/shop/stacks/up', { stacks: ['shop-db', 'shop'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const j = await job(r.body.jobId);
  assert.equal(j.status, 'done', j.log);
  assert.deepStrictEqual(calls.compose, [{ proj: 'shop-db', cwd: '/srv/shop/db', verb: 'up' }, { proj: 'shop', cwd: '/srv/shop', verb: 'up' }]);
  assert.deepStrictEqual(j.steps.map(s => [s.label, s.status]), [['shop-db', 'done'], ['shop', 'done']]);
  assert.equal(gitRec('shop').deployedCommit, C1);
});

test('one stack does not start: the others still do, the job says which one, the commit is not called deployed', async () => {
  repo('shop', { shop: '', 'shop-db': 'db', 'shop-api': 'api' }); failFor = new Set(['shop-db']);
  const j = await job((await post('/shop/stacks/up', { stacks: ['shop', 'shop-db', 'shop-api'] })).body.jobId);
  assert.equal(j.status, 'error'); assert.match(j.error, /shop-db/); assert.ok(!/shop-api/.test(j.error));
  assert.deepStrictEqual(j.steps.map(s => s.status), ['done', 'failed', 'done']);
  assert.equal(gitRec('shop').deployedCommit, 'aaaaaaa');
});

test('a part of the stacks was started: the commit is not called deployed', async () => {
  repo('shop', { shop: '', 'shop-db': 'db' });
  assert.equal((await job((await post('/shop/stacks/up', { stacks: ['shop'] })).body.jobId)).status, 'done');
  assert.equal(gitRec('shop').deployedCommit, 'aaaaaaa');
});

test('Up of one stack alone does not call the commit deployed for the whole project; of a project with one stack it does', async () => {
  repo('shop', { shop: '', 'shop-db': 'db' }); repo('solo', { solo: '' });
  await job((await post('/shop/up')).body.jobId); await job((await post('/solo/up')).body.jobId);
  assert.equal(gitRec('shop').deployedCommit, 'aaaaaaa'); assert.equal(gitRec('solo').deployedCommit, C1);
});

test('Down stops them in the opposite order', async () => {
  repo('shop', { 'shop-db': 'db', shop: '' });
  const j = await job((await post('/shop/stacks/down', { stacks: ['shop-db', 'shop'] })).body.jobId);
  assert.equal(j.status, 'done', j.log);
  assert.deepStrictEqual(calls.compose.map(c => [c.proj, c.verb]), [['shop', 'down'], ['shop-db', 'down']]);
});

test('a stack that runs on Swarm is left alone, and the log says so', async () => {
  repo('shop', { shop: '', 'shop-db': 'db' });
  const orig = SS.stackOfProject;
  SS.stackOfProject = (p) => (p === 'shop-db' ? { name: 'shop-db' } : null);
  try {
    const j = await job((await post('/shop/stacks/up', { stacks: ['shop', 'shop-db'] })).body.jobId);
    assert.equal(j.status, 'done', j.log); assert.match(j.log, /shop-db.*Swarm/);
    assert.deepStrictEqual(calls.compose.map(c => c.proj), ['shop']); assert.equal(j.steps[1].status, 'skipped');
  } finally { SS.stackOfProject = orig; }
});

test('refused: an action it does not have, no stacks, a name that is none, a stack of another server', async () => {
  repo('shop', { shop: '' }); repo('far', { far: '' }, { server: B });
  for (const [action, stacks] of [['rm', ['shop']], ['up', []], ['up', undefined], ['up', ['a b; rm']], ['up', ['shop', 'far']]]) {
    const r = await post(`/shop/stacks/${action}`, { stacks });
    assert.equal(r.status, 400, `${action} ${JSON.stringify(stacks)}: ${JSON.stringify(r.body)}`);
  }
  assert.deepStrictEqual(calls.compose, []);
});

test('Up of all stacks is in the history of each of them', async () => {
  repo('hist', { hist: '', 'hist-db': 'db' });
  await job((await post('/hist/stacks/up', { stacks: ['hist', 'hist-db'] })).body.jobId);
  await job((await post('/hist/stacks/down', { stacks: ['hist', 'hist-db'] })).body.jobId);
  let rows = [];
  for (let i = 0; i < 100 && !rows.length; i++) { rows = (await request(app).get('/api/compose/hist-db/deploys')).body.deploys; if (!rows.length) await new Promise(r => setTimeout(r, 50)); }
  assert.deepStrictEqual(rows.map(r => r.kind), ['up'], 'a Down is not a deploy');
});

// ---------------------------------------------------------------- delete
test('a deleted stack stays deleted: the next update of the project does not start it again', async () => {
  repo('shop', { shop: '', 'shop-db': 'db', 'shop-api': 'api' });
  assert.equal((await del('shop-db')).status, 200);
  assert.deepStrictEqual(gitRec('shop').plan.stacks.map(s => s.name), ['shop', 'shop-api']);
  assert.equal((await del('shop')).status, 200, 'the stack with the Git record: the record stays for the last one');
  assert.deepStrictEqual(gitRec('shop').plan.stacks.map(s => s.name), ['shop-api']);
  calls.compose.length = 0; head = 'beef001234567890beef001234567890beef0012';
  const j = await job((await post('/shop/git-sync')).body.jobId);
  assert.equal(j.status, 'done', j.log);
  assert.deepStrictEqual(calls.compose.map(c => c.proj), ['shop-api']);
});

test('the whole project: its stacks one by one, the one with the Git record last - nothing of it stays', async () => {
  const root = repo('shop', { shop: '', 'shop-db': 'db' });
  for (const n of ['shop-db', 'shop']) assert.equal((await del(n)).status, 200);
  assert.deepStrictEqual(calls.removed, [root]); assert.ok(!fs.existsSync(managedDir('shop')) && !fs.existsSync(managedDir('shop-db')));
});
