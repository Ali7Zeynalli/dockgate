// Deploy Phase 2b: a project on an SSH server whose primary copy is in DockGate ("In DockGate", mirrored). Before a
// Compose verb that reads the files (up, build, restart ...) DockGate copies its changed files to the server folder.
// The server is faked: its folder is a temp folder behind the mirror's fsAdapter; Compose calls are recorded.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-mirror-test-'));

const { test } = require('node:test');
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
