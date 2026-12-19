// Settings > Backup over HTTP: export with the admin password, restore on the setup screen, import into a DockGate in use.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const { source, PW } = require('../helpers/dg-source');
const { db, stmts } = require('../../server/db');

const app = express();
app.use(express.json());
app.set('trust proxy', 'loopback');
const auth = require('../../server/routes/auth');
app.use('/api/auth', auth);
app.use('/api', require('../../server/auth/middleware').requireAuth);
app.use('/api/dg-backup', require('../../server/routes/dg-backup'));
const intake = require('../../server/dg-backup-intake');
const restarts = []; intake._setRestart(async () => { restarts.push(1); return true; });

after(() => require('../../server/notifications/monitor-manager').stopAll()); // an import starts the monitor of each new server

const HERE = '192.168.1.20', INTERNET = '203.0.113.5';
const cookieOf = (res) => (res.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
let cookie = '';
const call = (method, url, body, ip = HERE) => { const r = request(app)[method](url).set('X-Forwarded-For', ip); if (cookie) r.set('Cookie', cookie); return body === undefined ? r : r.send(body); };
const raw = (url, file, headers = {}, ip = HERE) => { const r = request(app).post(url).set('X-Forwarded-For', ip).set('Content-Type', 'application/octet-stream'); if (cookie) r.set('Cookie', cookie); for (const [k, v] of Object.entries(headers)) r.set(k, v); return r.send(fs.readFileSync(file)); };
/** Start a job and wait for its end. */
async function job(res, base = '/api/dg-backup') {
  assert.equal(res.status, 200, JSON.stringify(res.body));
  for (;;) { const s = (await call('get', `${base}/job/${res.body.job}`)).body; if (s.status !== 'running') return s; await new Promise(r => setTimeout(r, 25)); }
}
const other = source(({ db, stmts }) => { // eslint-disable-line no-shadow
  const { salt, hash } = require('./server/auth/password').hashPassword('old-admin-pass');
  stmts.setSetting.run('auth_salt', salt); stmts.setSetting.run('auth_password_hash', hash); stmts.setSetting.run('admin_setup_done', 'true');
  db.prepare("INSERT INTO servers (id, type, host, port, username, name) VALUES ('web', 'ssh', '203.0.113.9', 22, 'root', 'Web')").run();
});
const files = () => { try { return fs.readdirSync(path.join(process.env.DATA_DIR, 'backup-work')); } catch (e) { return []; } };

test('setup screen: from the internet a restore needs the setup token, like the first password', async () => {
  const no = await raw('/api/auth/restore/upload', other.file, {}, INTERNET);
  assert.equal(no.status, 403); assert.match(no.body.error, /Setup token/);
  const yes = await raw('/api/auth/restore/upload', other.file, { 'X-Setup-Token': auth._test.SETUP_TOKEN }, INTERNET);
  assert.equal(yes.status, 200);
  assert.equal((await call('post', '/api/auth/restore/open', { id: yes.body.id, password: PW }, INTERNET)).status, 403);
});

test('setup screen: file and password -> what is in it -> everything is back, the old password signs in', async () => {
  const up = await raw('/api/auth/restore/upload', other.file); assert.equal(up.status, 200);
  const bad = await job(await call('post', '/api/auth/restore/open', { id: up.body.id, password: 'not the password' }), '/api/auth/restore');
  assert.equal(bad.status, 'error'); assert.match(bad.error, /Wrong backup password/);
  const seen = await job(await call('post', '/api/auth/restore/open', { id: up.body.id, password: PW }), '/api/auth/restore');
  assert.deepEqual(seen.result.servers.map(s => s.name), ['Web'], JSON.stringify(seen)); assert.ok(!JSON.stringify(seen).includes('masterKey'));
  const done = await job(await call('post', '/api/auth/restore/apply', { id: up.body.id }), '/api/auth/restore');
  assert.equal(done.status, 'done', done.error); assert.equal(done.result.restarting, true); assert.equal(restarts.length, 1);
  const login = await call('post', '/api/auth/login', { password: 'old-admin-pass' }); assert.equal(login.status, 200);
  cookie = cookieOf(login);
  assert.ok(stmts.getServer.get('web')); assert.deepEqual(files(), [], 'nothing decrypted stays on the disk');
});

test('once DockGate is set up, the setup screen restores nothing any more', async () => {
  assert.equal((await raw('/api/auth/restore/upload', other.file)).status, 409);
  assert.equal((await call('post', '/api/auth/restore/apply', { id: 'x' })).status, 409);
});

test('without signing in nothing of Settings > Backup answers', async () => {
  const c = cookie; cookie = '';
  for (const [m, u] of [['get', ''], ['post', '/export'], ['post', '/upload'], ['post', '/import'], ['post', '/restore'], ['post', '/hold/release']]) assert.equal((await call(m, `/api/dg-backup${u}`, m === 'post' ? {} : undefined)).status, 401, u);
  cookie = c;
});

let exported;
test('export: the admin password is asked; the file is downloaded once and is gone', async () => {
  assert.equal((await call('post', '/api/dg-backup/export', { password: PW })).status, 403);
  assert.equal((await call('post', '/api/dg-backup/export', { adminPassword: 'old-admin-pass', password: 'short' })).status, 400);
  const r = await job(await call('post', '/api/dg-backup/export', { adminPassword: 'old-admin-pass', password: PW }));
  assert.equal(r.status, 'done', r.error); assert.match(r.result.name, /^dockgate-backup-\d{4}-\d\d-\d\d-\d{4}\.dgbackup$/);
  const url = `/api/dg-backup/export/${r.result.id}`;
  const got = await call('get', url).buffer(true).parse((res, cb) => { const a = []; res.on('data', d => a.push(d)); res.on('end', () => cb(null, Buffer.concat(a))); });
  assert.equal(got.status, 200); assert.match(got.headers['content-disposition'], /dockgate-backup-/); assert.equal(got.body.length, r.result.size);
  assert.equal((await call('get', url)).status, 404); assert.deepEqual(files(), []);
  exported = path.join(process.env.DATA_DIR, 'got.dgbackup'); fs.writeFileSync(exported, got.body);
  assert.ok(db.prepare("SELECT 1 FROM activity WHERE action = 'backup_export'").get(), 'it is in the audit log');
});

test('export: the old copies can be left out; the page is told how large they are', async () => {
  const dir = path.join(process.env.DATA_DIR, 'backups'); fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true });
  fs.writeFileSync(path.join(dir, 'old.sql.gz'), 'x'.repeat(1234)); fs.writeFileSync(path.join(dir, 'dockgate-before-import-x.dgbackup'), 'not counted');
  assert.deepEqual((await call('get', '/api/dg-backup/old-copies')).body, { files: 1, bytes: 1234 });
  const make = async (body) => (await job(await call('post', '/api/dg-backup/export', { adminPassword: 'old-admin-pass', password: PW, ...body }))).result;
  const all = await make({}), less = await make({ backups: false });
  assert.equal(all.contents.find(c => c.name === 'backups').bytes, 1234); assert.equal(less.contents.find(c => c.name === 'backups'), undefined);
  for (const r of [all, less]) await call('get', `/api/dg-backup/export/${r.id}`);
  fs.rmSync(path.join(dir, 'old.sql.gz')); fs.rmSync(path.join(dir, 'dockgate-before-import-x.dgbackup'));
});

test('import: the list first, a copy of what is here is made before, the result names what waits', async () => {
  const two = source(({ db }) => { // eslint-disable-line no-shadow
    db.prepare("INSERT INTO servers (id, type, host, port, username, name) VALUES ('db', 'ssh', '203.0.113.20', 22, 'root', 'Db')").run();
    db.prepare("INSERT INTO schedules (name, kind, server_id, params, freq, at, enabled, next_run_at, created_at) VALUES ('Nightly', 'prune', 'db', '{\"images\":true}', 'daily', '03:00', 1, 5, 1)").run();
  });
  await call('post', '/api/dg-backup/hold/release', { key: 'all' });
  const up = await raw('/api/dg-backup/upload', two.file);
  const o = await job(await call('post', '/api/dg-backup/open', { id: up.body.id, password: PW })); assert.equal(o.status, 'done', o.error);
  const plan = await call('post', '/api/dg-backup/plan', { id: up.body.id, choices: {} });
  assert.equal(plan.body.servers[0].state, 'new'); assert.equal(stmts.getServer.get('db'), undefined, 'the list changes nothing');
  const r = await job(await call('post', '/api/dg-backup/import', { id: up.body.id, choices: {} }));
  assert.equal(r.status, 'done', r.error); assert.equal(r.result.added.servers, 1); assert.ok(stmts.getServer.get('db'));
  const st = (await call('get', '/api/dg-backup')).body;
  assert.deepEqual(st.hold.items.map(i => i.label), ['Nightly']); assert.equal(st.saved.length, 1); assert.match(st.saved[0].name, /^dockgate-before-import-/);
  assert.deepEqual(files(), []);
  const rel = await call('post', '/api/dg-backup/hold/release', { key: st.hold.items[0].key }); assert.deepEqual(rel.body.items, []);
});

test('taking the import back: restore the copy made before it', async () => {
  const name = (await call('get', '/api/dg-backup')).body.saved[0].name;
  assert.equal((await call('post', '/api/dg-backup/use-saved', { name: '../docker-panel.db' })).status, 404);
  const use = await call('post', '/api/dg-backup/use-saved', { name }); assert.equal(use.status, 200);
  await job(await call('post', '/api/dg-backup/open', { id: use.body.id, password: PW }));
  assert.equal((await call('post', '/api/dg-backup/restore', { id: use.body.id, adminPassword: 'wrong', confirm: 'RESTORE' })).status, 403);
  assert.equal((await call('post', '/api/dg-backup/restore', { id: use.body.id, adminPassword: 'old-admin-pass' })).status, 400);
  const r = await call('post', '/api/dg-backup/restore', { id: use.body.id, adminPassword: 'old-admin-pass', confirm: 'RESTORE' });
  const done = await job(r, '/api/auth/restore'); // the sessions end with the restore: its state is asked on the open route
  assert.equal(done.status, 'done', done.error);
  assert.equal(stmts.getServer.get('db'), undefined); assert.ok(stmts.getServer.get('web'));
  assert.equal((await call('get', '/api/dg-backup')).status, 401);
  cookie = cookieOf(await call('post', '/api/auth/login', { password: 'old-admin-pass' }));
  const saved = (await call('get', '/api/dg-backup')).body.saved; assert.ok(saved.some(s => s.name === name), 'the copy itself stays');
  assert.equal((await call('delete', `/api/dg-backup/saved/${name}`)).status, 200);
  assert.ok(!(await call('get', '/api/dg-backup')).body.saved.some(s => s.name === name));
});

test('an upload that is no backup is refused and removed', async () => {
  const f = path.join(process.env.DATA_DIR, 'junk'); fs.writeFileSync(f, 'x'.repeat(2000));
  const up = await raw('/api/dg-backup/upload', f);
  const r = await job(await call('post', '/api/dg-backup/open', { id: up.body.id, password: PW }));
  assert.match(r.error, /not a DockGate backup/); assert.deepEqual(files(), []);
});
