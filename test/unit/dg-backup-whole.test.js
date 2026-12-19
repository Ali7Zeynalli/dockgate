// Settings > Backup takes the whole data folder: the old copies in backups/ and files no version of DockGate names too.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { source, PW } = require('../helpers/dg-source');

const DATA_DIR = process.env.DATA_DIR;
const { db, stmts } = require('../../server/db');
for (const m of ['schedules', 'task-recipes', 'uptime', 'scripts', 'git-access', 'compose-scale', 'agent/keys', 'tasks', 'pg-studio']) require(`../../server/${m}`);
const secrets = require('../../server/auth/secrets');
const B = require('../../server/dg-backup');
const F = require('../../server/dg-backup-file');

/* eslint-disable no-undef */
const seed = ({ db, stmts, secrets, dataDir, fs, path }) => {
  const put = (rel, text) => { const f = path.join(dataDir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode: 0o600 }); };
  stmts.setSetting.run('admin_setup_done', 'true');
  db.prepare("INSERT INTO servers (id, type, host, port, username, password, name) VALUES ('web', 'ssh', '203.0.113.5', 22, 'deploy', ?, 'Web')").run(secrets.encrypt('old-password'));
  put('compose/shop/docker-compose.yml', 'services: {}\n'); put('ssh-keys/web.pem', 'KEY');
  put('compose/.staging/x/f', '1'); put('compose/.docker-config/config.json', '{"auths":{}}'); put('compose/.ssh-wrap/web/ssh', '#!/bin/sh\n');
  fs.rmSync(path.join(dataDir, 'backups'), { recursive: true, force: true }); fs.mkdirSync(path.join(dataDir, 'backups')); // the copies of the first start
  db.prepare('VACUUM INTO ?').run(path.join(dataDir, 'backups', 'docker-panel-before-projects.db'));
  put('backups/records-removed-1/shop/.dockgate-git.json', JSON.stringify({ token: secrets.encrypt('ghp_removed') }));
  put('backups/postgres/db-all-1.sql.gz', 'DUMP OF THE OTHER');
  put('backups/dockgate-before-import-2026-01-01.dgbackup', 'A BACKUP IN A BACKUP');
  put('notes/my own.txt', 'MY NOTE'); put('top.txt', 'TOP');
  return { key: secrets.masterKeyHex() };
};
/* eslint-enable no-undef */
const here = (rel) => path.join(DATA_DIR, rel);
const read = (rel) => fs.readFileSync(here(rel), 'utf8');
const put = (rel, text) => { fs.mkdirSync(path.dirname(here(rel)), { recursive: true }); fs.writeFileSync(here(rel), text); };

test('export: the whole data folder is in the file, and the result says what is in it and what is not', async () => {
  const s = source(seed), b = await B.open({ file: s.file, password: PW });
  const has = (rel) => fs.existsSync(path.join(b.dir, rel));
  for (const f of ['backups/docker-panel-before-projects.db', 'backups/records-removed-1/shop/.dockgate-git.json', 'backups/postgres/db-all-1.sql.gz', 'other/notes/my own.txt', 'other/top.txt', 'compose/shop/docker-compose.yml', 'ssh-keys/web.pem']) assert.ok(has(f), `${f} is missing`);
  for (const f of ['backups/dockgate-before-import-2026-01-01.dgbackup', 'compose/.staging', 'compose/.docker-config', 'compose/.ssh-wrap', 'other/docker-panel.db', 'other/docker-panel.db-wal', 'other/.master.key', 'other/backup-work', 'other/made.dgbackup', 'other/ssh-keys', 'other/compose']) assert.ok(!has(f), `${f} must not be in it`);
  const c = Object.fromEntries(s.r.contents.map(x => [x.name, x]));
  assert.equal(c['backups'].files, 3); assert.equal(c['other'].files, 2); assert.equal(c['ssh-keys'].files, 1); assert.equal(c['db.sqlite'].files, 1);
  assert.equal(c['other'].bytes, 'MY NOTE'.length + 'TOP'.length); assert.ok(c['db.sqlite'].bytes > 10000);
  assert.equal(c['manifest.json'], undefined, 'it is not a file of the data folder');
  assert.match(s.r.left.join('\n'), /1 copy DockGate made before an import or a restore/);
  assert.equal(b.summary.counts.oldCopies, 3);
  b.close();
});

test('without the old copies they stay out, and the result says so', async () => {
  const s = source(seed, { backups: false }), b = await B.open({ file: s.file, password: PW });
  assert.equal(fs.existsSync(path.join(b.dir, 'backups')), false);
  assert.ok(fs.existsSync(path.join(b.dir, 'other/top.txt')));
  assert.match(s.r.left.join('\n'), /data\/backups/);
  b.close();
});

test('restore: the old copies come back beside those that are here; the same name keeps both', async () => {
  const s = source(seed);
  put('backups/docker-panel-before-projects.db', 'MINE'); put('backups/postgres/db-all-2.sql.gz', 'DUMP OF MINE'); put('backups/dockgate-before-import-mine.dgbackup', 'MY COPY');
  put('top.txt', 'MY TOP'); put('stay.txt', 'STAY');
  const b = await B.open({ file: s.file, password: PW });
  const r = B.restoreAll(b); b.close();
  assert.equal(read('backups/postgres/db-all-1.sql.gz'), 'DUMP OF THE OTHER'); assert.equal(read('backups/postgres/db-all-2.sql.gz'), 'DUMP OF MINE');
  assert.equal(read('backups/dockgate-before-import-mine.dgbackup'), 'MY COPY', 'the way back is never removed');
  assert.equal(fs.readFileSync(path.join(r.replaced, 'backups/docker-panel-before-projects.db'), 'utf8'), 'MINE');
  assert.equal(read('notes/my own.txt'), 'MY NOTE'); assert.equal(read('top.txt'), 'TOP'); assert.equal(read('stay.txt'), 'STAY');
  assert.equal(fs.readFileSync(path.join(r.replaced, 'top.txt'), 'utf8'), 'MY TOP');
  // the secrets in the old copies can be read with the key of this DockGate
  const old = new Database(here('backups/docker-panel-before-projects.db'), { readonly: true });
  assert.equal(secrets.decrypt(old.prepare("SELECT password FROM servers WHERE id = 'web'").get().password, { strict: true }), 'old-password'); old.close();
  assert.equal(secrets.decrypt(JSON.parse(read('backups/records-removed-1/shop/.dockgate-git.json')).token, { strict: true }), 'ghp_removed');
  assert.ok(!fs.readdirSync(here('backups')).some(f => /-(wal|shm|journal)$/.test(f)));
});

test('restore: an error halfway puts the old copies and the other files back as they were', async () => {
  const s = source(seed);
  fs.rmSync(here('backups'), { recursive: true, force: true }); fs.rmSync(here('notes'), { recursive: true, force: true });
  put('backups/postgres/db-all-2.sql.gz', 'DUMP OF MINE'); put('top.txt', 'MY TOP');
  const b = await B.open({ file: s.file, password: PW });
  assert.throws(() => B.restoreAll(b, { _beforeCommit: () => { throw new Error('boom'); } }), /boom/);
  assert.deepEqual(fs.readdirSync(here('backups')), ['postgres']); assert.deepEqual(fs.readdirSync(here('backups/postgres')), ['db-all-2.sql.gz']);
  assert.equal(read('top.txt'), 'MY TOP'); assert.equal(fs.existsSync(here('notes')), false);
  b.close();
});

test('an old copy that is no database does not stop the restore', async () => {
  const s = source(({ stmts, dataDir, fs, path }) => { // eslint-disable-line no-shadow
    stmts.setSetting.run('timezone', 'Asia/Baku'); fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'backups', 'docker-panel-before-x.db'), 'no database enc:v1:00:00:00');
  });
  const b = await B.open({ file: s.file, password: PW }); B.restoreAll(b); b.close();
  assert.match(read('backups/docker-panel-before-x.db'), /^no database/);
  assert.equal(stmts.getSetting.get('timezone').value, 'Asia/Baku');
});

test('a file that would replace DockGate\'s own database or master key is refused', async () => {
  for (const name of ['other/.master.key', 'other/docker-panel.db-wal', 'other/compose/x', 'other/backup-work/x']) {
    const out = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'dgbad-')), 'b');
    const copy = `${out}.db`; db.prepare('VACUUM INTO ?').run(copy);
    await F.pack({ out, password: PW, entries: [{ name: 'manifest.json', data: JSON.stringify({ app: 'dockgate', version: '1.0.0', masterKey: 'a'.repeat(64) }) }, { name: 'db.sqlite', file: copy }, { name, data: 'x' }] });
    await assert.rejects(B.open({ file: out, password: PW }), (e) => e.code === 'DAMAGED', name);
  }
});

test('a backup made by 2.93.165 (the format before) is opened and restored', async () => {
  const b = await B.open({ file: path.join(__dirname, '../fixtures/backup-v2.93.165.dgbackup'), password: PW });
  assert.equal(b.summary.version, '2.93.165'); assert.deepEqual(b.summary.projects, ['shop']); assert.equal(b.summary.counts.oldCopies, 0);
  put('backups/keep.txt', 'KEEP');
  B.restoreAll(b); b.close();
  assert.equal(secrets.decrypt(stmts.getServer.get('web').password, { strict: true }), 'ssh-password');
  assert.equal(read('ssh-keys/web.pem'), 'TEST KEY OF WEB'); assert.equal(read('backups/keep.txt'), 'KEEP');
});

test('a new file says its format, so an older DockGate asks for an update instead of calling it damaged', async () => {
  const s = source(seed);
  assert.equal(fs.readFileSync(s.file)[16], 2); assert.equal(F.FORMAT, 2);
});

test('old copies larger than the free space are refused before anything is written', async () => {
  put('backups/big.bin', 'x'.repeat(5000));
  const out = here('never.dgbackup');
  await assert.rejects(B.create({ password: PW, out, _free: () => 1000 }), (e) => e.statusCode === 507 && /old copies/.test(e.message));
  assert.equal(fs.existsSync(out), false);
  await B.create({ password: PW, out, backups: false, _free: () => 1000 }); fs.rmSync(out);
});
