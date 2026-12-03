'use strict';
// Review of 2c-1: the backup before the projects table is written to a temporary name, checked, then renamed - a start
// killed half-way leaves a .tmp, never a truncated file under the final name.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-dbbak-'));
fs.mkdirSync(path.join(dir, 'backups'));
fs.writeFileSync(path.join(dir, 'backups', 'docker-panel-before-projects.db.tmp'), 'half a file from a killed start');
process.env.DATA_DIR = dir;

test('the backup is complete and valid; a leftover .tmp from a killed start is replaced', () => {
  require('../../server/db');
  const file = path.join(dir, 'backups', 'docker-panel-before-projects.db');
  assert.ok(fs.existsSync(file));
  assert.ok(!fs.existsSync(file + '.tmp'));
  const Database = require('better-sqlite3');
  const b = new Database(file, { readonly: true });
  assert.equal(b.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  b.close();
});
