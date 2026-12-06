// Deploy Phase 2a: where a new project's files go - "On the server" (local: STACKS_DIR/<name>, mounted at the same
// path in DockGate's container; remote: a folder on the server) or "In DockGate" (DockGate's data folder).
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-places-test-'));
const STACKS = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dg-stacks-')), 'stacks'); // created by a test
process.env.STACKS_DIR = STACKS;

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const remoteCompose = require('../../server/remote-compose');
const { stmts } = require('../../server/db');

stmts.insertServer.run('srvb', 'ssh', '203.0.113.20', 22, 'deploy', null, null, null, '', 'Server B', 0);
let remoteActive = false;
remoteCompose.getActiveRemoteServer = () => (remoteActive ? { id: 'srvb', name: 'Server B', host: '203.0.113.20' } : null);
remoteCompose.resolveRemotePath = async (s, p) => String(p).replace(/^~\//, '/home/deploy/');

const app = express();
app.use(express.json());
const composeRoutes = require('../../server/routes/compose');
app.use('/api/compose', composeRoutes);

test('places: without the stacks folder in the container, "On the server" is off locally with the reason and the default is In DockGate', async () => {
  remoteActive = false;
  const r = await request(app).get('/api/compose/places');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.server.available, false);
  assert.match(r.body.server.reason, /\/opt\/stacks|stacks/);
  assert.strictEqual(r.body.default, 'dockgate');
  const placeFor = composeRoutes.placeFor;
  await assert.rejects(placeFor({ place: 'server' }, null, 'a1'), e => e.statusCode === 400);
});

test('places: with the stacks folder, a local project goes to <stacks>/<name> by default', async () => {
  fs.mkdirSync(STACKS, { recursive: true });
  const r = await request(app).get('/api/compose/places');
  assert.strictEqual(r.body.server.available, true); assert.strictEqual(r.body.default, 'server');
  assert.strictEqual(r.body.server.folder, STACKS);
  const p = await composeRoutes.placeFor({}, null, 'shop');
  assert.deepStrictEqual({ ...p }, { place: 'server', remote: false, folder: path.join(STACKS, 'shop') });
  const d = await composeRoutes.placeFor({ place: 'dockgate' }, null, 'shop');
  assert.strictEqual(d.place, 'dockgate'); assert.strictEqual(d.folder, path.join(process.env.DATA_DIR, 'compose', 'shop'));
});

test('places: a chosen local folder must be inside the stacks folder and empty', async () => {
  fs.mkdirSync(STACKS, { recursive: true });
  const ok = await composeRoutes.placeFor({ place: 'server', folder: path.join(STACKS, 'apps', 'web') }, null, 'web');
  assert.strictEqual(ok.folder, path.join(STACKS, 'apps', 'web'));
  for (const bad of ['/etc', path.join(STACKS, '..', 'x'), STACKS, 'relative/path']) {
    await assert.rejects(composeRoutes.placeFor({ place: 'server', folder: bad }, null, 'web'), e => e.statusCode === 400, bad);
  }
  fs.mkdirSync(path.join(STACKS, 'busy'), { recursive: true }); fs.writeFileSync(path.join(STACKS, 'busy', 'x'), 'x');
  await assert.rejects(composeRoutes.placeFor({ place: 'server', folder: path.join(STACKS, 'busy') }, null, 'busy'), e => e.statusCode === 409 && /not empty/.test(e.message));
});

test('places: an SSH server - On the server in ~/.dockgate/projects/<name> by default; In DockGate keeps the files here and copies them there', async () => {
  remoteActive = true;
  const server = remoteCompose.getActiveRemoteServer();
  const r = await request(app).get('/api/compose/places');
  assert.strictEqual(r.body.remote, true); assert.strictEqual(r.body.server.available, true); assert.strictEqual(r.body.default, 'server');
  assert.strictEqual(r.body.dockgate.available, true);
  const p = await composeRoutes.placeFor({ mode: 'remote' }, server, 'api');
  assert.deepStrictEqual({ ...p }, { place: 'server', remote: true, folder: '/home/deploy/.dockgate/projects/api' });
  const d = await composeRoutes.placeFor({ mode: 'remote', place: 'dockgate' }, server, 'api');
  assert.deepStrictEqual({ ...d }, { place: 'dockgate', remote: true, folder: '/home/deploy/.dockgate/projects/api', localDir: path.join(process.env.DATA_DIR, 'compose', 'api') });
  await assert.rejects(composeRoutes.placeFor({ place: 'elsewhere' }, server, 'api'), e => e.statusCode === 400);
  await assert.rejects(composeRoutes.placeFor({ place: 'server', folder: '/srv/../etc' }, server, 'api'), e => e.statusCode === 400);
  remoteActive = false;
});

test('places: an SSH server says whether git is there (for Deploy from Git); a failed check is "unknown", not an error', async () => {
  remoteActive = true;
  const orig = remoteCompose.checkGitAvailable;
  try {
    remoteCompose.checkGitAvailable = async () => false;
    let r = await request(app).get('/api/compose/places');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.server.git, false); assert.strictEqual(r.body.default, 'server');
    remoteCompose.checkGitAvailable = async () => true;
    r = await request(app).get('/api/compose/places');
    assert.strictEqual(r.body.server.git, true);
    remoteCompose.checkGitAvailable = async () => { throw new Error('ssh down'); };
    r = await request(app).get('/api/compose/places');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.server.git, null); assert.strictEqual(r.body.default, 'server');
  } finally { remoteCompose.checkGitAvailable = orig; remoteActive = false; }
});
