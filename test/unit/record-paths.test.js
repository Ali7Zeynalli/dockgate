'use strict';
// A remote stack of a plan deployed before Deploy Phase 0 (2.93.64) recorded its folder doubled -
// /home/deploy/app + /home/deploy/app/infra -> /home/deploy/app/home/deploy/app/infra - so Git, Up and the rest went
// to a folder that does not exist. The record is read with the path repaired, and repaired once on disk (copy first).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../../server/routes/compose-shared');

test('undoubledPath: a path holding its own beginning twice is the inner one; other paths stay', () => {
  assert.equal(S.undoubledPath('/home/deploy/app/home/deploy/app/infra'), '/home/deploy/app/infra');
  assert.equal(S.undoubledPath('/home/deploy/app//home/deploy/app/infra'), '/home/deploy/app/infra');
  assert.equal(S.undoubledPath('/home/deploy/app/home/deploy/app'), '/home/deploy/app');
  assert.equal(S.undoubledPath('/home/deploy/app/infra'), '/home/deploy/app/infra');
  assert.equal(S.undoubledPath('/srv/home/srv/x'), '/srv/home/srv/x', 'only a repeat of the whole beginning counts');
  assert.equal(S.undoubledPath('/opt/opt/x'), '/opt/opt/x', 'one folder repeated is a real name (opt/opt) - not repaired');
  assert.equal(S.undoubledPath(''), '');
  assert.equal(S.undoubledPath(undefined), undefined);
});

test('a record with a doubled folder is read repaired, and repaired once on disk with a copy of the old one', () => {
  const dir = path.join(S.COMPOSE_DIR, 'dblstack');
  fs.mkdirSync(dir, { recursive: true });
  const bad = { mode: 'remote', serverId: 'srv1', remotePath: '/home/deploy/app/home/deploy/app/infra', composeFile: 'docker-compose.yml', source: 'git' };
  fs.writeFileSync(path.join(dir, '.dockgate-deploy.json'), JSON.stringify(bad));
  assert.equal(S.readDeployMeta('dblstack').remotePath, '/home/deploy/app/infra', '(a) read repaired');
  const n = S.repairDoubledRecordPaths();
  assert.equal(n, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.dockgate-deploy.json'), 'utf8')).remotePath, '/home/deploy/app/infra', '(b) on disk');
  const copies = fs.readdirSync(path.join(process.env.DATA_DIR, 'backups')).filter(f => f.startsWith('records-before-path-repair'));
  assert.equal(copies.length, 1);
  assert.match(fs.readFileSync(path.join(process.env.DATA_DIR, 'backups', copies[0], 'dblstack.json'), 'utf8'), /home\/deploy\/app\/home\/deploy\/app\/infra/, 'the old record is kept');
  assert.equal(S.repairDoubledRecordPaths(), 0, 'once');
});
