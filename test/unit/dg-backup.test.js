// Settings > Backup: export everything DockGate knows, put it back on another DockGate (other folder, other master key).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { source, PW } = require('../helpers/dg-source');

const DATA_DIR = process.env.DATA_DIR;
const { db, stmts } = require('../../server/db');
for (const m of ['schedules', 'task-recipes', 'uptime', 'scripts', 'git-access', 'compose-scale', 'agent/keys', 'tasks', 'pg-studio']) require(`../../server/${m}`);
const secrets = require('../../server/auth/secrets');
const B = require('../../server/dg-backup');
const hold = require('../../server/automation-hold');

/* eslint-disable no-undef */
const seed = ({ db, stmts, secrets, dataDir, fs, path }) => {
  stmts.setSetting.run('admin_setup_done', 'true'); stmts.setSetting.run('auth_salt', 'old-salt'); stmts.setSetting.run('auth_password_hash', 'old-hash');
  stmts.setSetting.run('session_secret', 'the-old-session-secret'); stmts.setSetting.run('timezone', 'Asia/Baku');
  fs.mkdirSync(path.join(dataDir, 'ssh-keys'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'ssh-keys', 'web.pem'), 'PRIVATE KEY OF WEB', { mode: 0o600 });
  db.prepare("INSERT INTO servers (id, type, host, port, username, key_path, password, name) VALUES ('web', 'ssh', '203.0.113.5', 22, 'deploy', 'web.pem', ?, 'Web')").run(secrets.encrypt('ssh-password'));
  const dir = path.join(dataDir, 'compose', 'shop'); fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services:\n  web:\n    image: nginx\n');
  fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: 'https://github.com/o/shop.git', branch: 'main', secret: 'hook-secret', token: secrets.encrypt('ghp_old'), localDir: dir, serverId: 'local' }));
  fs.mkdirSync(path.join(dataDir, 'compose', '.staging', 'x'), { recursive: true }); fs.writeFileSync(path.join(dataDir, 'compose', '.staging', 'x', 'f'), '1');
  db.prepare('INSERT INTO schedules (name, kind, server_id, params, freq, at, enabled, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1)').run('Nightly', 'prune', 'web', '{"images":true}', 'daily', '03:00');
  db.prepare("INSERT INTO activity (resource_id, resource_type, action) VALUES ('x', 'system', 'old-entry')").run();
  db.prepare("INSERT INTO host_metrics (server_id, cpu) VALUES ('local', 5)").run();
  stmts.insertSshKey.run('GitHub', null, 'ed25519', secrets.encrypt('GIT PRIVATE'), 'ssh-ed25519 AAAA', 'SHA256:abc');
  return { key: secrets.masterKeyHex() };
};
/* eslint-enable no-undef */

test('restore: everything is back, readable with this DockGate\'s own key, automation paused', async () => {
  const s = source(seed);
  const before = stmts.getSetting.get('session_secret');
  stmts.setSetting.run('session_secret', 'the-secret-here');
  db.prepare("INSERT INTO servers (id, type, host) VALUES ('leftover', 'ssh', '198.51.100.1')").run();

  const b = await B.open({ file: s.file, password: PW });
  assert.equal(b.summary.version, require('../../package.json').version);
  assert.deepEqual(b.summary.servers, [{ id: 'web', name: 'Web', address: 'deploy@203.0.113.5:22' }]);
  assert.deepEqual(b.summary.projects, ['shop']);
  assert.equal(b.summary.masterKey, undefined, 'the summary never carries the key');
  const r = B.restoreAll(b);

  const web = stmts.getServer.get('web');
  assert.equal(secrets.decrypt(web.password, { strict: true }), 'ssh-password');
  assert.equal(stmts.getServer.get('leftover'), undefined, 'a full restore replaces what is here');
  assert.equal(fs.readFileSync(path.join(DATA_DIR, 'ssh-keys', 'web.pem'), 'utf8'), 'PRIVATE KEY OF WEB');
  assert.equal(fs.statSync(path.join(DATA_DIR, 'ssh-keys', 'web.pem')).mode & 0o777, 0o600);
  const rec = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'compose/shop/.dockgate-git.json'), 'utf8'));
  assert.equal(secrets.decrypt(rec.token, { strict: true }), 'ghp_old');
  assert.equal(rec.localDir, path.join(DATA_DIR, 'compose', 'shop'), 'paths of the old data folder point to the one here');
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'compose/shop/.git')), 'an empty folder too');
  assert.equal(fs.existsSync(path.join(DATA_DIR, 'compose/.staging')), false);
  assert.equal(stmts.getSetting.get('auth_password_hash').value, 'old-hash', 'the old admin password signs in');
  assert.equal(stmts.getSetting.get('session_secret').value, 'the-secret-here');
  assert.equal(stmts.getSetting.get('timezone').value, 'Asia/Baku');
  assert.equal(stmts.getSetting.get('deploy_history_cleanup_v1'), undefined, 'the keyed file hashes are made again at the next start');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity WHERE action = 'old-entry'").get().n, 1);
  assert.equal(hold.allPaused(), true);
  assert.equal(r.unreadable, 0);
  assert.ok(before === undefined || before);
  b.close();
  assert.equal(fs.existsSync(b.dir), false);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM settings').all()).includes(s.out.key), 'the old master key is stored nowhere');
});

test('without logs and measurements the file has none, everything else is there', async () => {
  const s = source(seed, { history: false });
  const b = await B.open({ file: s.file, password: PW });
  const D = require('better-sqlite3')(b.dbFile, { readonly: true });
  assert.equal(D.prepare('SELECT COUNT(*) AS n FROM activity').get().n, 0);
  assert.equal(D.prepare('SELECT COUNT(*) AS n FROM host_metrics').get().n, 0);
  assert.equal(D.prepare('SELECT COUNT(*) AS n FROM schedules').get().n, 1);
  assert.equal(D.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'session_secret'").get().n, 0, 'the session secret stays at home');
  D.close(); b.close();
});

test('restore: an error halfway changes nothing - neither the database nor the files', async () => {
  const s = source(seed);
  const keyFile = path.join(DATA_DIR, 'ssh-keys', 'mine.pem');
  fs.writeFileSync(keyFile, 'MINE'); stmts.setSetting.run('timezone', 'Europe/Berlin');
  const before = fs.existsSync(path.join(DATA_DIR, 'backups')) ? fs.readdirSync(path.join(DATA_DIR, 'backups')).length : 0;
  const b = await B.open({ file: s.file, password: PW });
  assert.throws(() => B.restoreAll(b, { _beforeCommit: () => { throw new Error('boom'); } }), /boom/);
  assert.equal(fs.readFileSync(keyFile, 'utf8'), 'MINE');
  assert.equal(stmts.getSetting.get('timezone').value, 'Europe/Berlin');
  assert.equal(fs.existsSync(path.join(DATA_DIR, 'backups')) && fs.readdirSync(path.join(DATA_DIR, 'backups')).length > before, false, 'nothing is kept aside');
  b.close();
});

test('a backup of an older DockGate (a missing column, a missing table) is taken; one of a newer DockGate is refused', async () => {
  const s = source(({ db, stmts }) => { // eslint-disable-line no-shadow
    stmts.setSetting.run('timezone', 'UTC');
    db.prepare("INSERT INTO servers (id, type, host, port, username) VALUES ('old', 'ssh', 'old.example', 22, 'root')").run();
    db.exec('ALTER TABLE servers DROP COLUMN host_key_at'); db.exec('DROP TABLE ssh_keys');
  });
  const b = await B.open({ file: s.file, password: PW });
  B.restoreAll(b); b.close();
  assert.equal(stmts.getServer.get('old').host, 'old.example');
  assert.equal(stmts.getSshKeys.all().length, 0);
  await assert.rejects(B.open({ file: s.file, password: PW, _version: '2.0.0' }), (e) => e.code === 'NEWER_VERSION' && /Update this DockGate first/.test(e.message));
});

test('restore on a DockGate in use: the folders of its projects are kept aside, not deleted', async () => {
  const s = source(seed);
  const mine = path.join(DATA_DIR, 'compose', 'mine', 'data'); fs.mkdirSync(mine, { recursive: true }); fs.writeFileSync(path.join(mine, 'pg'), 'LIVE DATA');
  const b = await B.open({ file: s.file, password: PW });
  const r = B.restoreAll(b); b.close();
  assert.ok(r.replaced.startsWith(path.join(DATA_DIR, 'backups', 'replaced-')));
  assert.equal(fs.readFileSync(path.join(r.replaced, 'compose/mine/data/pg'), 'utf8'), 'LIVE DATA');
  assert.equal(fs.existsSync(path.join(DATA_DIR, 'compose/mine')), false);
});

test('only one backup is made at a time', async () => {
  const one = B.create({ password: PW, out: path.join(DATA_DIR, 'a.dgbackup') });
  await assert.rejects(B.create({ password: PW, out: path.join(DATA_DIR, 'b.dgbackup') }), /already being made/);
  await one;
});
