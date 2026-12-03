// Deploy Phase 2b: Move files - a local project kept in DockGate's data folder moves to STACKS_DIR/<name>, where its
// relative bind mounts (./data) are real host folders. The docker CLI is a fake on PATH that records every call.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-move-test-'));
const STACKS = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dg-mstacks-')), 'stacks');
fs.mkdirSync(STACKS);
process.env.STACKS_DIR = STACKS;
const BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-fakebin-'));
const LOG = path.join(BIN, 'calls.log');
fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/sh\necho "$PWD|$*" >> ${LOG}\n[ -f ${BIN}/slow ] && sleep 1\nif [ -f ${BIN}/fail-on ] && echo "$*" | grep -q "$(cat ${BIN}/fail-on)"; then echo "boom: $(cat ${BIN}/fail-on)" >&2; exit 1; fi\nexit 0\n`, { mode: 0o755 });
process.env.PATH = `${BIN}:${process.env.PATH}`;

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const dockerService = require('../../server/docker');
const { managedDir, writeDeployMeta } = require('../../server/routes/compose-shared');
const PM = require('../../server/project-move');

let running = true;
dockerService.getComposeProject = async () => (running ? { total: 1, running: 1 } : { total: 0 });
const app = express();
app.use(express.json());
app.use('/api/compose', require('../../server/routes/compose'));

const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean) : []);
const clearCalls = () => fs.rmSync(LOG, { force: true });
async function waitJob(id) {
  for (let i = 0; i < 200; i++) {
    const r = await request(app).get('/api/compose/deploy-job/' + id);
    if (r.body.status !== 'running') return r.body;
    await new Promise(res => setTimeout(res, 25));
  }
  throw new Error('job did not finish');
}
/** A local project kept in DockGate's folder (compose file, a script, .git, records). */
function inDockGate(name, { git = true } = {}) {
  const dir = managedDir(name);
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services:\n  web:\n    image: nginx\n    volumes: ["./data:/data"]\n');
  fs.writeFileSync(path.join(dir, 'app', 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
  if (git) { fs.mkdirSync(path.join(dir, '.git')); fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n'); }
  writeDeployMeta(name, { mode: 'local', serverId: 'local', workingDir: dir, composeFile: 'docker-compose.yml', source: 'folder' });
  if (git) fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://example.invalid/r.git', token: 'SECRET', serverId: 'local' }));
  return dir;
}

test('hostDataCopyArgs: the old folder read-only, merged into the new one by tar - files already there are skipped (busybox cp -n skipped whole folders), records removed', () => {
  assert.deepStrictEqual(PM.hostDataCopyArgs('/app/data/compose/shop', '/opt/stacks/shop'), [
    'run', '--rm', '--mount', 'type=bind,source=/app/data/compose/shop,target=/from,readonly',
    '--mount', 'type=bind,source=/opt/stacks/shop,target=/to', 'alpine', 'sh', '-c',
    'cd /to && find . ! -type d > /tmp/skip && tar -C /from -X /tmp/skip -cf - . | tar -C /to -xpf - && rm -rf /to/.dockgate-*']);
});

test('movableEntries: everything but the top-level .dockgate-* records and moved-aside folders', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-me-'));
  for (const n of ['a.yml', '.git', '.env', '.dockgate-deploy.json', '.dockgate-moved-1']) fs.writeFileSync(path.join(d, n), 'x');
  assert.deepStrictEqual(PM.movableEntries(d).sort(), ['.env', '.git', 'a.yml']);
});

test('move to the server: stop, copy (with .git, not the records), host data, down, records, up - old files set aside', async () => {
  running = true;
  const old = inDockGate('shop');
  clearCalls();
  const r = await request(app).post('/api/compose/shop/move').send({ to: 'server' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const now = path.join(STACKS, 'shop');
  assert.ok(fs.existsSync(path.join(now, 'docker-compose.yml')));
  assert.ok(fs.existsSync(path.join(now, '.git', 'HEAD')));
  assert.strictEqual(fs.statSync(path.join(now, 'app', 'run.sh')).mode & 0o777, 0o755);
  assert.ok(!fs.existsSync(path.join(now, '.dockgate-git.json')), 'the token record stays in DockGate');
  const dm = JSON.parse(fs.readFileSync(path.join(old, '.dockgate-deploy.json'), 'utf8'));
  assert.deepStrictEqual([dm.workingDir, dm.createdFolder], [now, true]);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(old, '.dockgate-git.json'), 'utf8')).localDir, now);
  assert.ok(!fs.existsSync(path.join(old, 'docker-compose.yml')), 'the old files are set aside');
  assert.ok(fs.readdirSync(old).some(n => n.startsWith('.dockgate-moved-')));
  const c = calls();
  const at = (re) => c.findIndex(l => re.test(l));
  assert.ok(at(/compose -p shop .*stop/) >= 0, c.join('\n'));
  assert.ok(at(/^.*\|run --rm --mount type=bind,source=.*compose\/shop,target=\/from,readonly/) > at(/stop/));
  assert.ok(at(/compose -p shop .*down/) > at(/run --rm/));
  const up = c.findIndex(l => /compose -p shop .*up -d/.test(l));
  assert.ok(up > at(/down/)); assert.ok(c[up].startsWith(now + '|'), 'up runs in the new folder');
});

test('move to the server: refused for a project already there, a multi-stack plan, and a taken folder', async () => {
  inDockGate('plan1');
  fs.writeFileSync(path.join(managedDir('plan1'), '.dockgate-git.json'), JSON.stringify({ repoUrl: 'x', plan: { stacks: [{ name: 'a' }, { name: 'b' }] } }));
  assert.strictEqual((await request(app).post('/api/compose/plan1/move').send({ to: 'server' })).status, 400);
  inDockGate('busy');
  fs.mkdirSync(path.join(STACKS, 'busy')); fs.writeFileSync(path.join(STACKS, 'busy', 'x'), 'x');
  assert.strictEqual((await request(app).post('/api/compose/busy/move').send({ to: 'server' })).status, 409);
  const there = path.join(STACKS, 'there'); fs.mkdirSync(there); fs.writeFileSync(path.join(there, 'docker-compose.yml'), 'services: {}\n');
  writeDeployMeta('there', { mode: 'local', serverId: 'local', workingDir: there, composeFile: 'docker-compose.yml' });
  const r = await request(app).post('/api/compose/there/move').send({ to: 'server' });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /already/);
});

test('move to the server: a failure before the records change - the new folder goes, the old project starts again', async () => {
  running = true;
  const old = inDockGate('fails', { git: false });
  clearCalls();
  fs.writeFileSync(path.join(BIN, 'fail-on'), 'run --rm');
  try {
    const job = await waitJob((await request(app).post('/api/compose/fails/move').send({ to: 'server' })).body.jobId);
    assert.strictEqual(job.status, 'error');
    assert.ok(!fs.existsSync(path.join(STACKS, 'fails')), 'the new folder was removed');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(old, '.dockgate-deploy.json'), 'utf8')).workingDir, old);
    assert.ok(fs.existsSync(path.join(old, 'docker-compose.yml')));
    const lastUp = calls().filter(l => /compose -p fails .*up -d/.test(l)).pop();
    assert.ok(lastUp && lastUp.startsWith(old + '|'), 'started again in the old folder');
  } finally { fs.rmSync(path.join(BIN, 'fail-on'), { force: true }); }
});

test('the projects list says where each project\'s files live and where they can move', async () => {
  dockerService.listComposeProjects = async () => [];
  inDockGate('fl1', { git: false });
  const r = await request(app).get('/api/compose');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const fl = r.body.find(p => p.name === 'fl1').filesLive;
  assert.deepStrictEqual({ ...fl }, { place: 'dockgate', remote: false, folder: managedDir('fl1'), move: 'server' });
  const sh = r.body.find(p => p.name === 'shop').filesLive; // moved by the test above
  assert.deepStrictEqual({ ...sh }, { place: 'server', remote: false, folder: path.join(STACKS, 'shop'), move: null });
});

test('move to the server: a stopped project (containers there, none running) stays stopped', async () => {
  const orig = dockerService.getComposeProject;
  dockerService.getComposeProject = async () => ({ total: 2, running: 0 });
  try {
    inDockGate('stopped1', { git: false });
    clearCalls();
    const job = await waitJob((await request(app).post('/api/compose/stopped1/move').send({ to: 'server' })).body.jobId);
    assert.strictEqual(job.status, 'done', job.log);
    assert.ok(!calls().some(l => /compose -p stopped1 .*up -d/.test(l)), calls().join('\n'));
  } finally { dockerService.getComposeProject = orig; }
});

test('a new project On the server: a copy into /opt/stacks that fails halfway leaves no half folder behind', async () => {
  running = false; // a new name: no containers
  const s = await request(app).post('/api/compose/deploy-folder-start').send({ project: 'half', target: { place: 'server' } });
  assert.strictEqual(s.status, 200, JSON.stringify(s.body));
  for (const [p, t] of [['docker-compose.yml', 'services:\n  web:\n    image: nginx\n'], ['zz-unreadable.txt', 'x']]) {
    const f = await request(app).post('/api/compose/deploy-folder-file').send({ uploadId: s.body.uploadId, path: p, b64: Buffer.from(t).toString('base64') });
    assert.strictEqual(f.status, 200, JSON.stringify(f.body));
  }
  // the staged copy of one file can not be read: the copy into /opt/stacks stops halfway
  const find = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const a = path.join(d, n.name); if (n.isDirectory()) { const r = find(a); if (r) return r; } else if (n.name === 'zz-unreadable.txt') return a; } return null; };
  fs.chmodSync(find(process.env.DATA_DIR), 0o000);
  const fin = await request(app).post('/api/compose/deploy-folder-finish').send({ uploadId: s.body.uploadId, composeFile: 'docker-compose.yml', up: false });
  assert.strictEqual(fin.status, 200, JSON.stringify(fin.body));
  const job = await waitJob(fin.body.jobId);
  assert.strictEqual(job.status, 'error', job.log);
  assert.ok(!fs.existsSync(path.join(STACKS, 'half')), 'no half-copied folder in /opt/stacks');
});

test('move to the server: a project whose compose file is in a subfolder of DockGate\'s folder moves whole and runs from that subfolder', async () => {
  running = false;
  const dir = managedDir('subloc');
  fs.mkdirSync(path.join(dir, 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'deploy', 'docker-compose.yml'), 'services: {}\n'); fs.writeFileSync(path.join(dir, 'README.md'), 'x');
  writeDeployMeta('subloc', { mode: 'local', serverId: 'local', workingDir: path.join(dir, 'deploy'), composeFile: 'docker-compose.yml', source: 'folder' });
  const r = await request(app).get('/api/compose');
  assert.strictEqual(r.body.find(p => p.name === 'subloc').filesLive.move, 'server');
  const job = await waitJob((await request(app).post('/api/compose/subloc/move').send({ to: 'server' })).body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.ok(fs.existsSync(path.join(STACKS, 'subloc', 'README.md')));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, '.dockgate-deploy.json'), 'utf8')).workingDir, path.join(STACKS, 'subloc', 'deploy'));
});

test('move to the server: while a move runs, a Git update of that project (Sync, webhook) waits - 409', async () => {
  running = true;
  inDockGate('lockme');
  fs.writeFileSync(path.join(BIN, 'slow'), '');
  try {
    const m = await request(app).post('/api/compose/lockme/move').send({ to: 'server' });
    assert.strictEqual(m.status, 200, JSON.stringify(m.body));
    const s = await request(app).post('/api/compose/lockme/git-sync').send({});
    assert.strictEqual(s.status, 409, JSON.stringify(s.body));
    await waitJob(m.body.jobId);
  } finally { fs.rmSync(path.join(BIN, 'slow'), { force: true }); }
});

// ---------------------------------------------------------------- Deploy Phase 3: Adopt on this host
test('Adopt on this host: a compose project already in /opt/stacks is found, adopted in place and started there; Delete keeps its folder', async () => {
  running = false;
  dockerService.listComposeProjects = async () => [];
  const dir = path.join(STACKS, 'existing-app');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services:\n  web:\n    image: nginx\n'); fs.writeFileSync(path.join(dir, 'data', 'x'), 'mine');
  const s = await request(app).post('/api/compose/adopt-scan').send({ root: STACKS });
  assert.strictEqual(s.status, 200, JSON.stringify(s.body));
  const f = s.body.files.find(x => x.dir === dir);
  assert.ok(f, JSON.stringify(s.body.files));
  assert.strictEqual(f.suggestedName, 'existing-app');
  assert.strictEqual((await request(app).post('/api/compose/adopt-scan').send({ root: '/etc' })).status, 400, 'only inside the host folder DockGate sees');
  clearCalls();
  const fin = await request(app).post('/api/compose/adopt-finish').send({ up: true, stacks: [{ name: 'existing-app', composeFile: path.join(dir, 'docker-compose.yml') }] });
  assert.strictEqual(fin.status, 200, JSON.stringify(fin.body));
  const job = await waitJob(fin.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  const meta = JSON.parse(fs.readFileSync(path.join(managedDir('existing-app'), '.dockgate-deploy.json'), 'utf8'));
  assert.deepStrictEqual([meta.mode, meta.workingDir, meta.source], ['local', dir, 'adopt']);
  assert.ok(calls().some(l => l.startsWith(dir + '|') && /compose -p existing-app -f docker-compose.yml up -d/.test(l)), calls().join('\n'));
  const d = await request(app).delete('/api/compose/existing-app');
  assert.strictEqual(d.status, 200, JSON.stringify(d.body));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'data', 'x'), 'utf8'), 'mine', 'an adopted folder is never removed');
});

// ---------------------------------------------------------------- review of the minors pass
test('review: Delete of a project adopted on this host drops DockGate\'s record (the folder stays)', async () => {
  running = false;
  const dir = path.join(STACKS, 'adopt-del');
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services: {}\n');
  writeDeployMeta('adopt-del', { mode: 'local', serverId: 'local', workingDir: dir, composeFile: 'docker-compose.yml', source: 'adopt' });
  const d = await request(app).delete('/api/compose/adopt-del');
  assert.strictEqual(d.status, 200, JSON.stringify(d.body));
  assert.ok(fs.existsSync(path.join(dir, 'docker-compose.yml')), 'the folder stays');
  assert.ok(!fs.existsSync(managedDir('adopt-del')), 'the name is free again');
});

test('review: Adopt on this host refuses a folder inside another project\'s folder and the name of a project kept in DockGate', async () => {
  running = false;
  const owner = path.join(STACKS, 'owner');
  fs.mkdirSync(path.join(owner, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(owner, 'docker-compose.yml'), 'services: {}\n'); fs.writeFileSync(path.join(owner, 'sub', 'docker-compose.yml'), 'services: {}\n');
  writeDeployMeta('owner', { mode: 'local', serverId: 'local', workingDir: owner, composeFile: 'docker-compose.yml', source: 'folder', createdFolder: true });
  const a = await request(app).post('/api/compose/adopt-finish').send({ stacks: [{ name: 'ownersub', composeFile: path.join(owner, 'sub', 'docker-compose.yml') }] });
  assert.strictEqual(a.status, 409, JSON.stringify(a.body)); assert.match(a.body.error, /owner/);
  // an editor project kept in DockGate has no deploy record, only its folder
  fs.mkdirSync(managedDir('edited'), { recursive: true }); fs.writeFileSync(path.join(managedDir('edited'), 'docker-compose.yml'), 'services: {}\n');
  const other = path.join(STACKS, 'other-app'); fs.mkdirSync(other, { recursive: true }); fs.writeFileSync(path.join(other, 'docker-compose.yml'), 'services: {}\n');
  const b = await request(app).post('/api/compose/adopt-finish').send({ stacks: [{ name: 'edited', composeFile: path.join(other, 'docker-compose.yml') }] });
  assert.strictEqual(b.status, 409, JSON.stringify(b.body));
});

test('review: a move that can not even start gives its Git lock back', async () => {
  running = false;
  inDockGate('lockback');
  const orig = dockerService.withServer;
  dockerService.withServer = () => { throw new Error('no docker client'); };
  try {
    const r = await request(app).post('/api/compose/lockback/move').send({ to: 'server' });
    assert.strictEqual(r.status, 500, JSON.stringify(r.body));
  } finally { dockerService.withServer = orig; }
  const again = await request(app).post('/api/compose/lockback/move').send({ to: 'server' });
  assert.notStrictEqual(again.status, 409, JSON.stringify(again.body));
  if (again.body.jobId) await waitJob(again.body.jobId);
});

test('review: while an update or move holds a project\'s Git lock, opening its history notes no "outside" change', async () => {
  running = true;
  const { execFileSync } = require('node:child_process');
  const g = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: managedDir('lockgit'), encoding: 'utf8' }).trim();
  const dir = managedDir('lockgit'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services: {}\n');
  g('init', '-q'); g('add', 'docker-compose.yml'); g('commit', '-qm', 'one');
  const c1 = g('rev-parse', 'HEAD');
  writeDeployMeta('lockgit', { mode: 'local', serverId: 'local', workingDir: dir, composeFile: 'docker-compose.yml', source: 'git' });
  fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://example.invalid/r.git', serverId: 'local', deployMode: 'local', deployedCommit: c1, checkoutCommit: c1 }));
  fs.writeFileSync(path.join(BIN, 'slow'), '');
  try {
    const m = await request(app).post('/api/compose/lockgit/move').send({ to: 'server' });
    assert.strictEqual(m.status, 200, JSON.stringify(m.body));
    fs.writeFileSync(path.join(dir, 'x.txt'), 'x'); g('add', 'x.txt'); g('commit', '-qm', 'in the middle');
    const h = await request(app).get('/api/compose/lockgit/git/history');
    assert.strictEqual((h.body.updates || []).filter(r => r.mode === 'outside').length, 0, JSON.stringify(h.body));
    await waitJob(m.body.jobId);
  } finally { fs.rmSync(path.join(BIN, 'slow'), { force: true }); }
});

// ---------------------------------------------------------------- Deploy Phase 4: the deploy history is encrypted
test('Phase 4: a deploy\'s saved files (with the .env) are encrypted in the database; the history still shows them', async () => {
  const { db } = require('../../server/db');
  const dir = inDockGate('hist1', { git: false });
  fs.writeFileSync(path.join(dir, '.env'), 'DB_PASSWORD=very-SECRET-4\n');
  await require('../../server/routes/compose').composeHelpers.recordDeploy({ project: 'hist1', kind: 'deploy', status: 'done', startedAt: Date.now() });
  const row = db.prepare("SELECT id, files FROM compose_deploys WHERE project = 'hist1' ORDER BY id DESC").get();
  assert.ok(row && row.files, 'files were saved');
  assert.match(row.files, /^enc:v1:/); assert.doesNotMatch(row.files, /very-SECRET-4/);
  const r = await request(app).get(`/api/compose/hist1/deploys/${row.id}`);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.files['.env'], /very-SECRET-4/);
});

test('Phase 4: older plain history rows are encrypted once, after a copy of the database', () => {
  const { db, stmts } = require('../../server/db');
  const id = stmts.insertComposeDeploy.run({ project: 'hist2', server_id: 'local', kind: 'deploy', source: 'folder', git_commit: null, status: 'done', error: null,
    files: JSON.stringify({ '.env': 'TOKEN=plain-OLD-8\n' }), files_hash: 'x', source_ip: null, started_at: 1, finished_at: 1, details: null }).lastInsertRowid;
  const n = require('../../server/routes/compose').encryptDeployHistory();
  assert.ok(n >= 1);
  const files = db.prepare('SELECT files FROM compose_deploys WHERE id = ?').get(id).files;
  assert.match(files, /^enc:v1:/); assert.doesNotMatch(files, /plain-OLD-8/);
  assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, 'backups', 'docker-panel-before-history-encryption.db')));
  assert.strictEqual(require('../../server/routes/compose').encryptDeployHistory(), 0, 'once');
});

// ---------------------------------------------------------------- Phase 4 review: history (I6, minors 4, 5, 8)
test('review: the files hash is keyed - the same files give the same hash, but it is not a plain sha of them', async () => {
  const { db } = require('../../server/db');
  const crypto = require('node:crypto');
  const dir = inDockGate('hist3', { git: false });
  fs.writeFileSync(path.join(dir, '.env'), 'DB_PASSWORD=guess-ME-5\n');
  const rec = () => require('../../server/routes/compose').composeHelpers.recordDeploy({ project: 'hist3', kind: 'deploy', status: 'done', startedAt: Date.now() });
  await rec(); await rec();
  const rows = db.prepare("SELECT files, files_hash FROM compose_deploys WHERE project = 'hist3' ORDER BY id DESC LIMIT 2").all();
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].files_hash, rows[1].files_hash, 'same files, same hash');
  const plain = require('../../server/auth/secrets').decrypt(rows[0].files);
  assert.notStrictEqual(rows[0].files_hash, crypto.createHash('sha256').update(plain).digest('hex').slice(0, 16), 'not checkable offline with a guess');
});

test('review: saved files that can not be decrypted (another master key) say so - no "Unexpected token"', async () => {
  const { stmts } = require('../../server/db');
  const id = stmts.insertComposeDeploy.run({ project: 'hist4', server_id: 'local', kind: 'deploy', source: 'folder', git_commit: null, status: 'done', error: null,
    files: 'enc:v1:00:00:00', files_hash: 'x', source_ip: null, started_at: 1, finished_at: 1, details: null }).lastInsertRowid;
  const r = await request(app).get(`/api/compose/hist4/deploys/${id}`);
  assert.strictEqual(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error, /master key/);
});

test('review: after the history is encrypted, the old plain text is gone from the database file; backups are 0600', () => {
  const { db, stmts } = require('../../server/db');
  stmts.insertComposeDeploy.run({ project: 'hist5', server_id: 'local', kind: 'deploy', source: 'folder', git_commit: null, status: 'done', error: null,
    files: JSON.stringify({ '.env': 'TOKEN=plain-LEFT-9\n' }), files_hash: 'x', source_ip: null, started_at: 1, finished_at: 1, details: null });
  db.pragma('wal_checkpoint(TRUNCATE)'); // the plain row is in the database file now, as it was before Phase 4
  assert.ok(require('../../server/routes/compose').encryptDeployHistory() >= 1);
  const dbFile = path.join(process.env.DATA_DIR, 'docker-panel.db');
  for (const f of [dbFile, `${dbFile}-wal`]) if (fs.existsSync(f)) assert.ok(!fs.readFileSync(f).includes('plain-LEFT-9'), `no plain text left in ${path.basename(f)}`);
  const dir = path.join(process.env.DATA_DIR, 'backups');
  for (const f of fs.readdirSync(dir)) assert.strictEqual(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600, `${f} is readable by its owner only`);
});

test('second review I-d + minor 13: a history encrypted by 2.93.118 (not compacted) is compacted once; older rows get the keyed hash', () => {
  const { db, stmts } = require('../../server/db');
  const S = require('../../server/auth/secrets');
  db.prepare("DELETE FROM settings WHERE key = 'deploy_history_cleanup_v1'").run();
  const plain = JSON.stringify({ '.env': 'TOKEN=v118-LEFT-7\n' });
  const id = stmts.insertComposeDeploy.run({ project: 'hist6', server_id: 'local', kind: 'deploy', source: 'folder', git_commit: null, status: 'done', error: null,
    files: plain, files_hash: 'plainsha', source_ip: null, started_at: 1, finished_at: 1, details: null }).lastInsertRowid;
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.pragma('secure_delete = OFF'); // what 2.93.118 did: encrypted in place, the old text left in free pages
  db.prepare('UPDATE compose_deploys SET files = ? WHERE id = ?').run(S.encrypt(plain), id);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.pragma('secure_delete = ON');
  const C = require('../../server/routes/compose');
  assert.strictEqual(C.historyCleanupOnce(), true);
  const dbFile = path.join(process.env.DATA_DIR, 'docker-panel.db');
  for (const f of [dbFile, `${dbFile}-wal`]) if (fs.existsSync(f)) assert.ok(!fs.readFileSync(f).includes('v118-LEFT-7'), `no plain text left in ${path.basename(f)}`);
  assert.strictEqual(db.prepare('SELECT files_hash FROM compose_deploys WHERE id = ?').get(id).files_hash, S.fingerprint(plain).slice(0, 16));
  assert.strictEqual(C.historyCleanupOnce(), false, 'once');
});
