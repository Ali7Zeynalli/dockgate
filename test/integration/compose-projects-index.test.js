// Deploy Phase 2c-1: the projects table follows the JSON records (server/projects-index.js), and the projects list can
// show every server's projects (?server=all) with their server.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-index-test-'));

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { stmts } = require('../../server/db');
const dockerService = require('../../server/docker');
const { managedDir, writeDeployMeta } = require('../../server/routes/compose-shared');
const index = require('../../server/projects-index');

stmts.insertServer.run('srvb', 'ssh', '203.0.113.40', 22, 'deploy', null, null, null, '', 'Server B', 0);
dockerService.listComposeProjects = async () => [];
const app = express();
app.use(express.json());
app.use('/api/compose', require('../../server/routes/compose'));

test('projects index: a row per record, with its server; a project whose records are gone leaves it', () => {
  writeDeployMeta('loc1', { mode: 'local', serverId: 'local', workingDir: managedDir('loc1'), composeFile: 'docker-compose.yml', source: 'folder' });
  writeDeployMeta('rem1', { mode: 'remote', serverId: 'srvb', remotePath: '/srv/rem1', composeFile: 'docker-compose.yml', source: 'git' });
  fs.writeFileSync(path.join(managedDir('rem1'), '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://tok123@example.invalid/r.git', branch: 'main', serverId: 'srvb', deployMode: 'remote', deployedCommit: 'abc' }));
  index.refresh();
  const rows = stmts.listProjects.all().map(r => [r.server_id, r.name, r.mode, r.folder, r.branch]);
  assert.deepStrictEqual(rows, [['local', 'loc1', 'local', managedDir('loc1'), null], ['srvb', 'rem1', 'remote', '/srv/rem1', 'main']]);
  assert.doesNotMatch(stmts.listProjects.all()[1].repo_url, /tok123/, 'no credentials in the table');
  fs.rmSync(managedDir('loc1'), { recursive: true, force: true });
  index.refresh();
  assert.deepStrictEqual(stmts.listProjects.all().map(r => r.name), ['rem1']);
});

test('projects list: ?server=all adds the projects of other servers, marked with their server', async () => {
  dockerService.setActiveServer('local');
  writeDeployMeta('here1', { mode: 'local', serverId: 'local', workingDir: managedDir('here1'), composeFile: 'docker-compose.yml', source: 'folder' });
  const only = await request(app).get('/api/compose');
  assert.ok(!only.body.some(p => p.name === 'rem1'), 'another server\'s project is not in the plain list');
  const all = await request(app).get('/api/compose?server=all');
  assert.strictEqual(all.status, 200, JSON.stringify(all.body));
  const r = all.body.find(p => p.name === 'rem1');
  assert.deepStrictEqual({ ...r.otherServer }, { id: 'srvb', name: 'Server B' });
  assert.ok(all.body.some(p => p.name === 'here1' && !p.otherServer));
});

// ---------------------------------------------------------------- review of 2c-1
test('review: a project of a server with an access password this session has not given - its actions answer 403 (the UI asks for the password)', async () => {
  require('../../server/db').db.prepare('UPDATE servers SET access_pass = ? WHERE id = ?').run('salt:hash', 'srvb');
  try {
    for (const [method, url] of [['post', '/api/compose/rem1/git/preview'], ['post', '/api/compose/rem1/git-sync'], ['get', '/api/compose/rem1/git/history'], ['post', '/api/compose/rem1/move']]) {
      const r = await request(app)[method](url).send({ to: 'dockgate' });
      assert.strictEqual(r.status, 403, `${url}: ${JSON.stringify(r.body)}`);
      assert.strictEqual(r.body.needsAccessPassword, true); assert.strictEqual(r.body.serverId, 'srvb');
    }
    const all = await request(app).get('/api/compose?server=all');
    const row = all.body.find(p => p.name === 'rem1');
    assert.strictEqual(row.locked, true);
    assert.ok(!row.workingDir && !row.gitInfo, 'no folder or repository of a locked server');
  } finally { require('../../server/db').db.prepare('UPDATE servers SET access_pass = NULL WHERE id = ?').run('srvb'); }
});

test('review: refresh does not rewrite unchanged rows; a local project in a folder of its own reads "own folder" everywhere', () => {
  const t1 = index.refresh().find(r => r.name === 'rem1').updated_at;
  const t2 = index.refresh().find(r => r.name === 'rem1').updated_at;
  assert.strictEqual(t2, t1);
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-own-'));
  writeDeployMeta('own1', { mode: 'local', serverId: 'local', workingDir: own, composeFile: 'docker-compose.yml', source: 'adopt' });
  assert.strictEqual(index.refresh().find(r => r.name === 'own1').place, 'other');
});

test('review: a repository URL with a token in its query keeps no credentials in the table', () => {
  writeDeployMeta('qtok', { mode: 'remote', serverId: 'srvb', remotePath: '/srv/qtok', composeFile: 'docker-compose.yml', source: 'git' });
  fs.writeFileSync(path.join(managedDir('qtok'), '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://gitlab.example/r.git?private_token=SECRET9', serverId: 'srvb', deployMode: 'remote' }));
  assert.doesNotMatch(index.refresh().find(r => r.name === 'qtok').repo_url, /SECRET9/);
});
