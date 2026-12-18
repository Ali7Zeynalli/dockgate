// Settings > Backup > Import: a backup of another DockGate is added to this one, which is in use.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { source, PW } = require('../helpers/dg-source');

const DATA_DIR = process.env.DATA_DIR;
const { db, stmts } = require('../../server/db');
for (const m of ['schedules', 'task-recipes', 'uptime', 'scripts', 'git-access', 'compose-scale', 'agent/keys', 'tasks', 'pg-studio', 'proxy-edit', 'swarm-stacks', 'swarm-autoscale', 'security/iplists']) require(`../../server/${m}`);
const secrets = require('../../server/auth/secrets');
const index = require('../../server/projects-index');
const B = require('../../server/dg-backup');
const M = require('../../server/dg-merge');
const hold = require('../../server/automation-hold');

/* eslint-disable no-undef */
const seed = ({ db, stmts, secrets, dataDir, fs, path }) => {
  const server = db.prepare("INSERT INTO servers (id, type, host, port, username, key_path, password, name) VALUES (?, 'ssh', ?, ?, ?, ?, ?, ?)");
  fs.mkdirSync(path.join(dataDir, 'ssh-keys'), { recursive: true });
  for (const k of ['web.pem', 'same.pem', 'db.pem']) fs.writeFileSync(path.join(dataDir, 'ssh-keys', k), `KEY ${k} of the other`, { mode: 0o600 });
  server.run('new', '203.0.113.1', 22, 'deploy', 'web.pem', null, 'New one');
  server.run('samebox', 'SAME.example', 22, 'root', 'same.pem', null, 'Same box');
  server.run('web', '203.0.113.9', 2222, 'deploy', 'db.pem', secrets.encrypt('pw-of-other'), 'Other web');
  stmts.insertSshKey.run('GitHub', null, 'ed25519', secrets.encrypt('GIT NEW'), 'ssh-ed25519 NEW', 'SHA256:new');
  stmts.insertSshKey.run('Known', null, 'ed25519', secrets.encrypt('GIT KNOWN'), 'ssh-ed25519 KNOWN', 'SHA256:known');
  const keyId = (f) => String(db.prepare('SELECT id FROM ssh_keys WHERE fingerprint = ?').get(f).id);
  const project = (name, serverId, extra = {}) => {
    const dir = path.join(dataDir, 'compose', name); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.dockgate-deploy.json'), JSON.stringify(serverId === 'local' ? { mode: 'local', serverId, workingDir: dir } : { mode: 'remote', serverId, remotePath: `/home/deploy/${name}`, composeFile: 'compose.yml', source: 'git' }));
    fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: `git@github.com:o/${name}.git`, branch: 'main', secret: `secret-${name}`, serverId, deployMode: serverId === 'local' ? 'local' : 'remote', remotePath: `/home/deploy/${name}`, ...extra }));
  };
  project('shop', 'new', { keyId: keyId('SHA256:new') });
  project('blog', 'samebox', { keyId: keyId('SHA256:known') });
  project('clash', 'web');
  project('both', 'samebox');
  project('athome', 'local');
  db.prepare('INSERT INTO git_access (server_id, project, key_id, token, updated_at, host) VALUES (?, ?, ?, ?, 1, ?)').run('new', 'shop', keyId('SHA256:new'), null, null);
  db.prepare('INSERT INTO git_access (server_id, project, key_id, token, updated_at, host) VALUES (?, ?, ?, ?, 1, ?)').run('web', 'clash', null, secrets.encrypt('ghp_clash'), 'github.com');
  stmts.insertRegistry.run('GHCR', 'ghcr.io', 'other', secrets.encrypt('reg-other'));
  stmts.insertRegistry.run('Hub', 'docker.io', 'me', secrets.encrypt('reg-hub'));
  const sched = db.prepare("INSERT INTO schedules (name, kind, server_id, params, freq, at, enabled, next_run_at, created_at) VALUES (?, 'prune', ?, '{\"images\":true}', 'daily', '03:00', ?, 5, 1)");
  sched.run('Nightly', 'web', 1); sched.run('Off', 'new', 0); sched.run('Local', 'local', 1); sched.run('Known', 'samebox', 1);
  const rec = db.prepare("INSERT INTO task_recipes (server_id, dir, name, steps, settings, schedule, hook_id, hook_secret, created_at, updated_at) VALUES (?, ?, ?, '[]', ?, ?, ?, ?, 1, 1)");
  rec.run('web', '/srv/app', 'Deploy', JSON.stringify({ servers: ['web', 'new', 'local'] }), null, 'a'.repeat(24), secrets.encrypt('hook-secret'));
  db.prepare("INSERT INTO uptime_checks (name, type, target, config, created_at, state) VALUES ('Site', 'http', 'https://x.example', ?, 1, '{\"down\":true}')").run(JSON.stringify({ from: ['dockgate', 'web'], link: { server: 'web', kind: 'compose', name: 'clash' } }));
  db.prepare("INSERT INTO scripts (server_id, name, spec, updated_at) VALUES ('web', 'clean', '{\"kind\":\"code\"}', 1)").run();
  db.prepare("INSERT INTO compose_scaling (server_id, project, service, replicas, heal, updated_at) VALUES ('new', 'shop', 'app', 2, 1, 1)").run();
  db.prepare("INSERT INTO activity (resource_id, resource_type, action) VALUES ('x', 'system', 'other-log')").run();
  stmts.setSetting.run('timezone', 'America/New_York'); stmts.setSetting.run('auth_password_hash', 'other-admin');
  stmts.setSetting.run('swarm_unlock_key:web', secrets.encrypt('SWMKEY-1'));
};
/* eslint-enable no-undef */

function seedHere() {
  for (const t of ['servers', 'ssh_keys', 'registries', 'schedules', 'task_recipes', 'uptime_checks', 'scripts', 'git_access', 'compose_scaling', 'activity', 'settings']) db.prepare(`DELETE FROM ${t}`).run();
  for (const d of ['compose', 'ssh-keys', 'backups']) fs.rmSync(path.join(DATA_DIR, d), { recursive: true, force: true });
  fs.mkdirSync(path.join(DATA_DIR, 'ssh-keys'), { recursive: true });
  const server = db.prepare("INSERT INTO servers (id, type, host, port, username, key_path, name) VALUES (?, 'ssh', ?, ?, ?, ?, ?)");
  fs.writeFileSync(path.join(DATA_DIR, 'ssh-keys', 'web.pem'), 'MY WEB KEY', { mode: 0o600 });
  server.run('web', '198.51.100.7', 22, 'root', 'web.pem', 'My web');       // same id, another machine
  server.run('prod', 'same.example', 22, 'root', null, 'Prod');             // the same machine, another id
  stmts.insertSshKey.run('Filler', null, 'ed25519', secrets.encrypt('F'), 'ssh-ed25519 F', 'SHA256:f');
  stmts.insertSshKey.run('Known here', null, 'ed25519', secrets.encrypt('GIT KNOWN'), 'ssh-ed25519 KNOWN', 'SHA256:known');
  stmts.insertRegistry.run('GHCR', 'ghcr.io', 'mine', secrets.encrypt('reg-mine'));
  stmts.setSetting.run('timezone', 'Asia/Baku'); stmts.setSetting.run('auth_password_hash', 'my-admin');
  db.prepare("INSERT INTO schedules (name, kind, server_id, params, freq, at, enabled, next_run_at, created_at) VALUES ('Known', 'prune', 'prod', '{\"images\":true}', 'daily', '03:00', 1, 5, 1)").run();
  for (const [name, serverId, folder] of [['clash', 'prod', '/opt/clash'], ['both', 'prod', '/home/deploy/both']]) {
    const dir = path.join(DATA_DIR, 'compose', name); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.dockgate-deploy.json'), JSON.stringify({ mode: 'remote', serverId, remotePath: folder, mine: true }));
  }
  index.refresh();
}
const record = (p, kind = 'git') => JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'compose', p, `.dockgate-${kind}.json`), 'utf8'));
let made; const backup = () => (made = made || source(seed));
const opened = () => B.open({ file: backup().file, password: PW });
const state = (list, name) => (list.find(x => x.name === name || x.label === name || x.address === name || x.id === name) || {}).state;

test('the list: what is new, what is here already, what conflicts, what stays out and why', async () => {
  seedHere();
  const b = await opened(); const p = M.plan(b);
  assert.equal(state(p.servers, 'new'), 'new');
  assert.equal(state(p.servers, 'samebox'), 'same'); assert.equal(p.servers.find(s => s.id === 'samebox').hereId, 'prod');
  assert.equal(state(p.servers, 'web'), 'conflict'); assert.equal(p.servers.find(s => s.id === 'web').newId, 'web-2');
  assert.equal(state(p.projects, 'shop'), 'new'); assert.equal(state(p.projects, 'blog'), 'new');
  assert.equal(state(p.projects, 'both'), 'same', 'same machine, same folder');
  assert.equal(state(p.projects, 'clash'), 'conflict');
  assert.equal(state(p.projects, 'athome'), 'out'); assert.match(p.projects.find(x => x.name === 'athome').why, /own machine/);
  assert.equal(state(p.registries, 'ghcr.io'), 'conflict'); assert.equal(state(p.registries, 'docker.io'), 'new');
  assert.equal(state(p.sshKeys, 'GitHub'), 'new'); assert.equal(state(p.sshKeys, 'Known'), 'same');
  assert.equal(state(p.schedules, 'Nightly'), 'new'); assert.equal(state(p.schedules, 'Known'), 'same'); assert.equal(state(p.schedules, 'Local'), 'out');
  assert.ok(!JSON.stringify(p).match(/reg-other|GIT NEW|secret-shop|enc:v1/), 'no secret in the list');
  b.close();
});

test('a server that is not wanted takes everything on it along', async () => {
  seedHere();
  const b = await opened(); const p = M.plan(b, { servers: { new: 'skip' } });
  assert.equal(state(p.projects, 'shop'), 'out'); assert.match(p.projects.find(x => x.name === 'shop').why, /New one/);
  assert.equal(state(p.schedules, 'Off'), 'out');
  b.close();
});

test('the import: added beside what is here; ids, keys and secrets fit; nothing of mine changes', async () => {
  seedHere();
  const b = await opened(); const r = M.apply(b, {});
  // servers
  assert.equal(stmts.getServer.get('web').host, '198.51.100.7'); assert.equal(fs.readFileSync(path.join(DATA_DIR, 'ssh-keys/web.pem'), 'utf8'), 'MY WEB KEY');
  const web2 = stmts.getServer.get('web-2'); assert.equal(web2.host, '203.0.113.9'); assert.equal(secrets.decrypt(web2.password, { strict: true }), 'pw-of-other');
  assert.equal(fs.readFileSync(path.join(DATA_DIR, 'ssh-keys', web2.key_path), 'utf8'), 'KEY db.pem of the other');
  const nw = stmts.getServer.get('new'); assert.notEqual(nw.key_path, 'web.pem'); assert.equal(fs.readFileSync(path.join(DATA_DIR, 'ssh-keys', nw.key_path), 'utf8'), 'KEY web.pem of the other');
  assert.equal(stmts.getServer.get('samebox'), undefined);
  assert.deepEqual(r.newServers.sort(), ['new', 'web-2']);
  // keys: ids follow
  const newKey = db.prepare("SELECT id FROM ssh_keys WHERE fingerprint = 'SHA256:new'").get().id, known = db.prepare("SELECT id FROM ssh_keys WHERE fingerprint = 'SHA256:known'").get().id;
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ssh_keys WHERE fingerprint = 'SHA256:known'").get().n, 1);
  assert.equal(secrets.decrypt(db.prepare('SELECT private_key FROM ssh_keys WHERE id = ?').get(newKey).private_key, { strict: true }), 'GIT NEW');
  assert.equal(record('shop').keyId, String(newKey)); assert.equal(record('blog').keyId, String(known));
  assert.equal(db.prepare("SELECT key_id FROM git_access WHERE server_id = 'new' AND project = 'shop'").get().key_id, String(newKey));
  // projects
  assert.equal(record('blog').serverId, 'prod'); assert.equal(record('blog', 'deploy').serverId, 'prod');
  assert.equal(record('clash', 'deploy').mine, true, 'a conflict keeps what is here unless chosen otherwise');
  assert.equal(db.prepare("SELECT 1 FROM git_access WHERE project = 'clash'").get(), undefined);
  assert.equal(fs.existsSync(path.join(DATA_DIR, 'compose/athome')), false);
  assert.ok(stmts.listProjects.all().find(x => x.name === 'shop' && x.server_id === 'new'), 'the projects list knows it at once');
  // registries
  assert.equal(stmts.getRegistryByHost.get('ghcr.io').username, 'mine'); assert.equal(secrets.decrypt(stmts.getRegistryByHost.get('docker.io').password), 'reg-hub');
  // schedules come in turned off
  const night = db.prepare("SELECT * FROM schedules WHERE name = 'Nightly'").get(); assert.equal(night.enabled, 0); assert.equal(night.server_id, 'web-2'); assert.equal(night.next_run_at, null);
  assert.equal(db.prepare("SELECT enabled FROM schedules WHERE name = 'Known'").get().enabled, 1);
  // recipe, uptime check, script
  const rec = db.prepare('SELECT * FROM task_recipes').get(); assert.equal(rec.server_id, 'web-2'); assert.deepEqual(JSON.parse(rec.settings).servers, ['web-2', 'new']);
  assert.equal(secrets.decrypt(rec.hook_secret, { strict: true }), 'hook-secret'); assert.equal(hold.recipePaused(rec.id), true);
  const up = db.prepare('SELECT * FROM uptime_checks').get(); assert.deepEqual(JSON.parse(up.config).from, ['dockgate', 'web-2']); assert.equal(JSON.parse(up.config).link.server, 'web-2'); assert.equal(up.state, null);
  assert.equal(db.prepare('SELECT server_id FROM scripts').get().server_id, 'web-2');
  assert.equal(secrets.decrypt(stmts.getSetting.get('swarm_unlock_key:web-2').value, { strict: true }), 'SWMKEY-1');
  // what stays mine
  assert.equal(stmts.getSetting.get('timezone').value, 'Asia/Baku'); assert.equal(stmts.getSetting.get('auth_password_hash').value, 'my-admin');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity WHERE action = 'other-log'").get().n, 0);
  // what waits, and the webhook addresses to change
  assert.equal(hold.allPaused(), false);
  assert.deepEqual(hold.list().items.map(i => `${i.kind} ${i.label}`).sort(), ['project blog', 'project shop', 'recipe Deploy', 'schedule Nightly']);
  assert.deepEqual(r.webhooks.map(w => w.path).sort(), ['/api/compose/webhook/blog', '/api/compose/webhook/shop', `/api/hooks/deploy/${'a'.repeat(24)}`]);
  assert.equal(r.added.projects, 2); assert.equal(r.added.servers, 2);
  assert.ok(!JSON.stringify(r).match(/secret-shop|hook-secret|enc:v1/));
  b.close();
});

test('the same backup a second time adds nothing', async () => {
  seedHere(); let b = await opened(); M.apply(b, {}); b.close();
  const count = () => ['servers', 'ssh_keys', 'registries', 'schedules', 'task_recipes', 'uptime_checks', 'scripts', 'git_access', 'compose_scaling'].map(t => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  const before = count(), files = fs.readdirSync(path.join(DATA_DIR, 'ssh-keys')).sort();
  b = await opened(); const r = M.apply(b, {}); b.close();
  assert.deepEqual(count(), before); assert.deepEqual(fs.readdirSync(path.join(DATA_DIR, 'ssh-keys')).sort(), files);
  assert.deepEqual(Object.values(r.added).filter(Boolean), []);
});

test('a conflict taken from the backup replaces mine; mine is kept aside', async () => {
  seedHere();
  const b = await opened(); const r = M.apply(b, { projects: { clash: 'backup' }, registries: { 'ghcr.io': 'backup' } }); b.close();
  assert.equal(record('clash', 'deploy').serverId, 'web-2'); assert.equal(record('clash', 'deploy').mine, undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.replaced, 'compose/clash/.dockgate-deploy.json'), 'utf8')).mine, true);
  assert.equal(secrets.decrypt(db.prepare("SELECT token FROM git_access WHERE server_id = 'web-2' AND project = 'clash'").get().token, { strict: true }), 'ghp_clash');
  const reg = stmts.getRegistryByHost.get('ghcr.io'); assert.equal(reg.username, 'other'); assert.equal(secrets.decrypt(reg.password), 'reg-other');
});

test('a project whose files run here is never replaced: its containers use that folder', async () => {
  seedHere();
  const dir = path.join(DATA_DIR, 'compose/clash');
  fs.writeFileSync(path.join(dir, '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: dir, mine: true })); index.refresh();
  const b = await opened();
  const p = M.plan(b, { projects: { clash: 'backup' } }).projects.find(x => x.name === 'clash');
  assert.equal(p.canReplace, false); assert.equal(p.take, false);
  M.apply(b, { projects: { clash: 'backup' } }); b.close();
  assert.equal(record('clash', 'deploy').mine, true);
});

test('an error halfway changes nothing, and the import can be tried again', async () => {
  seedHere();
  const dump = () => JSON.stringify([db.prepare('SELECT * FROM servers').all(), db.prepare('SELECT * FROM ssh_keys').all(), db.prepare('SELECT * FROM settings').all(), fs.readdirSync(path.join(DATA_DIR, 'ssh-keys')).sort(), fs.readdirSync(path.join(DATA_DIR, 'compose')).sort(), record('clash', 'deploy')]);
  const before = dump(); const b = await opened(); const ch = { projects: { clash: 'backup' } };
  assert.throws(() => M.apply(b, ch, { _beforeCommit: () => { throw new Error('boom'); } }), /boom/);
  assert.equal(dump(), before);
  const r = M.apply(b, ch); b.close();
  assert.equal(r.added.projects, 3);
});

test('a login key that is not in the backup is said, the server still comes', async () => {
  seedHere();
  const b = await opened(); fs.rmSync(path.join(b.dir, 'ssh-keys', 'db.pem'));
  const r = M.apply(b, {}); b.close();
  assert.ok(stmts.getServer.get('web-2')); assert.match(r.warnings.join('\n'), /login key of Other web is not in the backup/);
});
