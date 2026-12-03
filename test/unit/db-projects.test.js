'use strict';
// Deploy Phase 2c-1: the projects table, git_updates.user, and the one-time backup before they are added.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-db2c-'));
process.env.DATA_DIR = dir;
const dbPath = require.resolve('../../server/db');

test('the database gets a projects table and a user column in the Git history; a backup is made before, once', () => {
  const { db, stmts } = require('../../server/db');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  assert.ok(tables.includes('projects'));
  assert.ok(db.prepare('PRAGMA table_info(git_updates)').all().some(c => c.name === 'user'));
  const backup = path.join(dir, 'backups', 'docker-panel-before-projects.db');
  assert.ok(fs.existsSync(backup), 'backup written');
  const t0 = fs.statSync(backup).mtimeMs;
  delete require.cache[dbPath];
  require('../../server/db'); // a second start: the table is there, no new backup
  assert.equal(fs.statSync(backup).mtimeMs, t0);
  stmts.upsertProject.run({ server_id: 'srvb', name: 'shop', mode: 'remote', folder: '/srv/shop', place: 'server', local_dir: null, mirror_root: null, compose_file: 'docker-compose.yml', source: 'git', repo_url: 'https://x/r.git', branch: 'main', deployed_commit: 'abc', updated_at: 1 });
  stmts.upsertProject.run({ server_id: 'srvb', name: 'shop', mode: 'remote', folder: '/srv/shop2', place: 'server', local_dir: null, mirror_root: null, compose_file: 'docker-compose.yml', source: 'git', repo_url: 'https://x/r.git', branch: 'main', deployed_commit: 'def', updated_at: 2 });
  const rows = stmts.listProjects.all();
  assert.equal(rows.length, 1); assert.equal(rows[0].folder, '/srv/shop2');
  stmts.deleteProjectRow.run('srvb', 'shop');
  assert.equal(stmts.listProjects.all().length, 0);
});
