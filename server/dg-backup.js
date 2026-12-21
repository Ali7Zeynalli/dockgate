'use strict';
/**
 * Settings > Backup: everything DockGate knows in one encrypted file (dg-backup-file.js), and back.
 *   create()     -> the file: the whole data folder - the database, the master key, the login keys, the projects' records
 *                   and files, the old copies (backups/) and whatever else lies there (other/ in the file)
 *   open()       -> checks the password, the file and its version, unpacks it beside the data folder
 *   restoreAll() -> replaces what is here with the backup: rows and files, all or nothing
 * Rows are copied into the tables of this version, so a backup of an older DockGate fits. Stored secrets are
 * encrypted again with the key of this DockGate. dg-merge.js adds a backup to a DockGate that is in use.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { db, stmts } = require('./db');
const secrets = require('./auth/secrets');
const paths = require('./paths');
const F = require('./dg-backup-file');
const hold = require('./automation-hold');

const DATA_DIR = path.resolve(paths.DATA_DIR);
const WORK = path.join(DATA_DIR, 'backup-work');
const VERSION = require('../package.json').version;
const err = (message, statusCode = 400, code) => Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });

// Logs and measurements: left out when the user wants a small file. Deploy history and file versions (undo) stay.
const HISTORY = ['activity', 'host_metrics', 'notification_log', 'build_history', 'uptime_results', 'uptime_hourly', 'uptime_incidents',
  'compose_service_samples', 'swarm_service_samples', 'compose_scaling_log', 'swarm_autoscale_log', 'pg_wb_history', 'image_update_history',
  'agent_jobs', 'os_update_runs', 'os_update_items', 'task_runs', 'provision_runs', 'provision_items'];

// Folders with a name of their own in the file; a restore empties them first.
const KNOWN = [...F.FOLDERS].filter(f => f !== 'backups' && f !== 'other');
// At the top of the data folder, but not a file to copy: the live database (a clean copy of it goes in as db.sqlite), the
// master key (in the manifest), the work folder, and what has its own place in the backup. None of them may come in as "other".
const RESERVED = new Set(['docker-panel.db', 'docker-panel.db-wal', 'docker-panel.db-shm', 'docker-panel.db-journal', '.master.key', 'backup-work', 'backups', 'git-connect.json', ...KNOWN]);
// Made again whenever they are needed: unfinished uploads, the registry login and ssh wrapper of one docker command
const TEMPORARY = new Set(['compose/.staging', 'compose/.docker-config', 'compose/.ssh-wrap']);
// Copies DockGate made before an import or a restore: backups themselves - in the next one the file would grow each time
const OWN_COPY = /^backups\/dockgate-before-[^/]+\.dgbackup$/;

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;
const tablesOf = (d) => d.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
const columnsOf = (d, t) => d.prepare(`PRAGMA table_info(${qi(t)})`).all().map(c => c.name);

/** a > b for versions like 2.93.163 */
function newer(a, b) {
  const [x, y] = [a, b].map(v => String(v).split('.').map(n => parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
function workDir() { fs.mkdirSync(WORK, { recursive: true, mode: 0o700 }); return path.join(WORK, crypto.randomBytes(8).toString('hex')); }
/** Leftovers of a run that was cut (a restart): decrypted copies must not stay. Called at start. */
function cleanWork() { fs.rmSync(WORK, { recursive: true, force: true }); }

// ---------------------------------------------------------------- export
/** Every file and folder under dir as backup entries; sockets and pipes are named in warnings. */
function* walk(dir, name, warnings, skip = () => false) {
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { if (e.code !== 'ENOENT') warnings.push(`${name} could not be read (${e.code})`); return; }
  for (const ent of list) {
    const abs = path.join(dir, ent.name), n = `${name}/${ent.name}`;
    if (skip(n, abs)) continue;
    if (ent.isDirectory()) {
      let st; try { st = fs.statSync(abs); } catch (e) { warnings.push(`${n} could not be read (${e.code})`); continue; }
      yield { name: n, dir: true, mode: st.mode & 0o7777, uid: st.uid, gid: st.gid };
      yield* walk(abs, n, warnings, skip);
    } else if (ent.isSymbolicLink()) yield { name: n, link: fs.readlinkSync(abs) };
    else if (ent.isFile()) yield { name: n, file: abs };
    else warnings.push(`${n} is a socket or a pipe: left out`);
  }
}
/** The old copies in data/backups as they go into an export: { files, bytes }. */
function oldCopies() {
  let files = 0, bytes = 0;
  for (const e of walk(path.join(DATA_DIR, 'backups'), 'backups', [], (n) => OWN_COPY.test(n))) {
    if (e.file) try { bytes += fs.statSync(e.file).size; files++; } catch (x) { /* removed meanwhile, or not readable: the export names it */ }
  }
  return { files, bytes };
}
const freeSpace = () => { const st = fs.statfsSync(DATA_DIR); return st.bavail * st.bsize; };
let making = false;
/**
 * Make the backup file `out`. history: with logs and measurements; backups: with the old copies in data/backups.
 * Returns { size, warnings, contents, left } - contents: [{ name, files, bytes }], left: what is not in it, in words.
 */
async function create({ password, out, history = true, backups = true, _free = freeSpace }) {
  F.checkPassword(password);
  if (making) throw err('A backup is already being made', 409);
  const old = oldCopies(), mb = (n) => Math.ceil(n / 1048576);
  if (backups && old.bytes > _free()) throw err(`Not enough disk space in DockGate's data folder: the old copies in data/backups alone are ${mb(old.bytes)} MB, ${mb(_free())} MB are free. Export without them.`, 507);
  making = true;
  const work = workDir();
  try {
    fs.mkdirSync(work, { mode: 0o700 });
    const copy = path.join(work, 'db.sqlite');
    db.prepare('VACUUM INTO ?').run(copy);
    fs.chmodSync(copy, 0o600);
    const c = new Database(copy);
    const warnings = [];
    try {
      c.prepare("DELETE FROM settings WHERE key = 'session_secret'").run();
      if (!history) { const have = new Set(tablesOf(c).map(t => t.name)); for (const t of HISTORY) if (have.has(t)) c.prepare(`DELETE FROM ${qi(t)}`).run(); }
      c.exec('VACUUM');
      for (const [what, rows] of [['server', c.prepare('SELECT id, key_path FROM servers WHERE key_path IS NOT NULL').all()], ['user key of', c.prepare('SELECT server_id AS id, key_path FROM generated_keys').all()]]) {
        for (const r of rows) if (path.isAbsolute(r.key_path) && !r.key_path.startsWith(DATA_DIR + path.sep)) warnings.push(`The login key of ${what} ${r.id} is outside DockGate's data folder (${r.key_path}): not in the backup`);
      }
    } finally { c.close(); }
    const manifest = { app: 'dockgate', format: F.FORMAT, version: VERSION, createdAt: new Date().toISOString(), dataDir: DATA_DIR, history, masterKey: secrets.masterKeyHex() };
    const left = [];
    if (!history) left.push('Logs and measurements');
    if (!backups && old.files) left.push(`The old copies in data/backups (${old.files} file${old.files === 1 ? '' : 's'})`);
    let own = 0;
    const skip = (n, abs) => { if (abs === out || TEMPORARY.has(n)) return true; if (OWN_COPY.test(n)) { own++; return true; } return false; };
    const entries = function* () {
      yield { name: 'manifest.json', data: JSON.stringify(manifest) };
      yield { name: 'db.sqlite', file: copy };
      const reg = path.join(DATA_DIR, 'git-connect.json');
      if (fs.existsSync(reg)) yield { name: 'git-connect.json', file: reg };
      const keys = new Set();
      for (const e of walk(paths.SSH_KEYS_DIR, 'ssh-keys', warnings, skip)) { keys.add(e.name); yield e; }
      // keys of versions before 2.9 lie in another folder when DATA_DIR is set
      if (paths.LEGACY_SSH_KEYS_DIR !== paths.SSH_KEYS_DIR) for (const e of walk(paths.LEGACY_SSH_KEYS_DIR, 'ssh-keys', warnings)) if (!keys.has(e.name)) yield e;
      for (const f of KNOWN) if (f !== 'ssh-keys') yield* walk(path.join(DATA_DIR, f), f, warnings, skip);
      if (backups) yield* walk(path.join(DATA_DIR, 'backups'), 'backups', warnings, skip);
      yield* walk(DATA_DIR, 'other', warnings, (n, abs) => RESERVED.has(n.slice('other/'.length)) || skip(n, abs));
    };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const r = await F.pack({ out, password, entries: entries() });
    if (own) left.push(`${own} ${own === 1 ? 'copy' : 'copies'} DockGate made before an import or a restore`);
    return { size: r.size, warnings: [...warnings, ...r.warnings], contents: r.contents.filter(c => c.name !== 'manifest.json'), left };
  } finally { making = false; fs.rmSync(work, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- open
const RECORD = /^\.dockgate-.*\.json$/; // DockGate's own records in a project's folder
/** A text of the backup as it must read here: secrets with this DockGate's key, paths in this data folder. */
function translator(manifest) {
  const t = { unreadable: 0 };
  const from = String(manifest.dataDir || '').replace(/\/+$/, '');
  const re = from && from !== DATA_DIR ? new RegExp(`(^|")${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|"|$)`, 'g') : null;
  t.secrets = (s) => secrets.rekey(s, manifest.masterKey, () => { t.unreadable++; });
  t.paths = (s) => (re && typeof s === 'string' ? s.replace(re, (_, q) => q + DATA_DIR) : s);
  return t;
}
/** Translate DockGate's own JSON records in an opened backup (the projects' files are not touched). */
function translateRecords(dir, t) {
  const files = [path.join(dir, 'git-connect.json')];
  const compose = path.join(dir, 'compose');
  if (fs.existsSync(compose)) for (const p of fs.readdirSync(compose, { withFileTypes: true })) {
    if (p.isDirectory()) for (const f of fs.readdirSync(path.join(compose, p.name), { withFileTypes: true })) if (f.isFile() && RECORD.test(f.name)) files.push(path.join(compose, p.name, f.name));
  }
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, 'utf8'), next = t.paths(t.secrets(text));
    if (next !== text) fs.writeFileSync(f, next, { mode: 0o600 });
  }
}

/**
 * The old copies in an opened backup with this DockGate's master key: the database copies and the records of projects.
 * One that can not be read stays as it is - it is only a copy, the restore goes on.
 */
function translateOldCopies(dir, manifest) {
  if (manifest.masterKey === secrets.masterKeyHex()) return;
  let unreadable = 0;
  const own = (s) => secrets.rekey(s, manifest.masterKey, () => { unreadable++; });
  for (const e of walk(path.join(dir, 'backups'), 'backups', [])) {
    if (!e.file) continue;
    try {
      if (/^backups\/docker-panel-[^/]+\.db$/.test(e.name)) rekeyDatabase(e.file, own);
      else if (/\.json$/.test(e.name) && (/^backups\/records-/.test(e.name) || RECORD.test(path.basename(e.name)) || path.basename(e.name) === 'git-connect.json')) {
        const text = fs.readFileSync(e.file, 'utf8'), next = own(text);
        if (next !== text) fs.writeFileSync(e.file, next);
      }
    } catch (x) { console.warn('[backup]', `the old copy ${e.name} keeps the master key of the other DockGate (${x.message})`); }
  }
  if (unreadable) console.warn('[backup]', `${unreadable} secret(s) in the old copies could not be read`);
}
function rekeyDatabase(file, own) {
  const d = new Database(file);
  try {
    d.transaction(() => {
      for (const { name } of tablesOf(d)) for (const c of columnsOf(d, name)) {
        const rows = d.prepare(`SELECT rowid AS id, ${qi(c)} AS v FROM ${qi(name)} WHERE typeof(${qi(c)}) = 'text' AND instr(${qi(c)}, 'enc:v1:') > 0`).all();
        const put = d.prepare(`UPDATE ${qi(name)} SET ${qi(c)} = ? WHERE rowid = ?`);
        for (const r of rows) put.run(own(r.v), r.id);
      }
    })();
  } finally { d.close(); }
}

/**
 * Open a backup: the password, the checksum, the version and the database are checked before it is used.
 * Returns { dir, dbFile, manifest, t, summary, close() }; summary is what the page may show (no secret in it).
 */
async function open({ file, password, _version = VERSION }) {
  const dir = workDir();
  await F.unpack({ file, password, dir });
  try {
    let m; try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch (e) { throw err('The backup has no description of itself: it can not be used', 400, 'DAMAGED'); }
    if (m.app !== 'dockgate' || !/^[0-9a-f]{64}$/.test(String(m.masterKey))) throw err('The backup is not complete: it can not be used', 400, 'DAMAGED');
    if (newer(m.version, _version)) throw err(`This backup was made by DockGate ${m.version}, this one is ${_version}. Update this DockGate first.`, 409, 'NEWER_VERSION');
    const others = path.join(dir, 'other');
    if (fs.existsSync(others) && fs.readdirSync(others).some(n => RESERVED.has(n))) throw err('The backup file is damaged (a file that does not belong in it). Nothing was changed.', 400, 'DAMAGED');
    const dbFile = path.join(dir, 'db.sqlite');
    if (!fs.existsSync(dbFile)) throw err('The backup has no database: it can not be used', 400, 'DAMAGED');
    const d = new Database(dbFile, { readonly: true });
    let servers, has;
    try {
      if ((d.prepare('PRAGMA quick_check').get() || {}).quick_check !== 'ok') throw err('The database in the backup is damaged', 400, 'DAMAGED');
      has = new Set(tablesOf(d).map(x => x.name));
      servers = d.prepare("SELECT * FROM servers WHERE id != 'local' AND type != 'local' ORDER BY id").all().map(s => ({ id: s.id, name: s.name || s.id, address: `${s.username || 'root'}@${s.host}:${s.port || 22}` }));
      const count = (t) => (has.has(t) ? d.prepare(`SELECT COUNT(*) AS n FROM ${qi(t)}`).get().n : 0);
      const compose = path.join(dir, 'compose');
      const projects = fs.existsSync(compose) ? fs.readdirSync(compose).filter(n => /^[a-zA-Z0-9_-]+$/.test(n) && fs.readdirSync(path.join(compose, n)).some(f => RECORD.test(f) || /^(docker-)?compose\.ya?ml$/.test(f))).sort() : [];
      const t = translator(m);
      translateRecords(dir, t);
      return {
        dir, dbFile, manifest: m, t,
        summary: { version: m.version, createdAt: m.createdAt, history: m.history !== false, servers, projects,
          counts: { sshKeys: count('ssh_keys'), registries: count('registries'), schedules: count('schedules'), recipes: count('task_recipes'), uptime: count('uptime_checks'), scripts: count('scripts'), oldCopies: [...walk(path.join(dir, 'backups'), 'backups', [])].filter(e => e.file).length } },
        close: () => fs.rmSync(dir, { recursive: true, force: true }),
      };
    } finally { d.close(); }
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
}

// ---------------------------------------------------------------- restore
/** Columns that may hold a path inside the data folder. */
const PATH_COLUMNS = { servers: ['key_path'], generated_keys: ['key_path'], compose_overrides: ['path'], projects: ['folder', 'local_dir'], swarm_stacks: ['location'] };
/** A row of the backup for the table `t` here: known columns only, secrets and paths translated. */
function rowFor(table, row, cols, t) {
  const out = {};
  for (const c of cols) {
    if (row[c] === undefined) continue;
    let v = row[c];
    if (typeof v === 'string') { v = t.secrets(v); if ((PATH_COLUMNS[table] || []).includes(c)) v = t.paths(v); }
    out[c] = v;
  }
  return out;
}
function insertRow(table, row) {
  const k = Object.keys(row);
  return db.prepare(`INSERT INTO ${qi(table)} (${k.map(qi).join(', ')}) VALUES (${k.map(() => '?').join(', ')})`).run(...k.map(c => row[c]));
}
/** Move a file or folder; across file systems (a folder mounted on its own) it is copied. */
function move(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}
/** File moves that can be taken back. replace(): what is at `to` is kept in aside, under its name in the data folder. */
function fileMoves(aside) {
  const did = [];
  return {
    replace(from, to) {
      if (fs.existsSync(to) || fs.lstatSync(to, { throwIfNoEntry: false })) { fs.mkdirSync(aside, { recursive: true, mode: 0o700 }); const old = path.join(aside, path.relative(DATA_DIR, to)); move(to, old); did.push(() => move(old, to)); }
      if (from) { move(from, to); did.push(() => move(to, from)); } // back where it came from: the import can be tried again
    },
    undo() { const problems = []; for (const f of did.reverse()) { try { f(); } catch (e) { problems.push(e.message); } } if (!problems.length) fs.rmSync(aside, { recursive: true, force: true }); return problems; },
  };
}
/** Run fn(moves) in one transaction: an error takes back the rows and the files. What was replaced stays in aside. */
function allOrNothing(fn, aside) {
  const moves = fileMoves(aside);
  let out;
  try { out = db.transaction(() => { db.pragma('defer_foreign_keys = ON'); return fn(moves); })(); }
  catch (e) {
    const problems = moves.undo();
    if (problems.length) throw Object.assign(new Error(`${e.message}. Some files could not be put back (${problems.join('; ')}): they are in ${aside}`), { cause: e, statusCode: 500 });
    throw e;
  }
  return out;
}

/** Put a folder into another one: what is here stays, a file of the same name is kept aside. */
function mergeFolder(moves, from, to) {
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, ent.name), b = path.join(to, ent.name), have = fs.lstatSync(b, { throwIfNoEntry: false });
    if (ent.isDirectory() && have && have.isDirectory()) mergeFolder(moves, a, b); else moves.replace(a, b);
  }
}

/**
 * Replace everything here with the opened backup; DockGate has to start again after it. The old copies (backups/) and
 * other files are added to those here: the copy made before this restore is one of them. Returns { unreadable, replaced }.
 */
function restoreAll(b, { _beforeCommit = () => {} } = {}) {
  translateOldCopies(b.dir, b.manifest);
  const src = new Database(b.dbFile, { readonly: true });
  // the replaced folders are kept: a container may still use one (its data inside a project's folder)
  const aside = path.join(DATA_DIR, 'backups', `replaced-${stamp()}`);
  try {
    allOrNothing((moves) => {
      const keep = stmts.getSetting.get('session_secret');
      const version = Number((stmts.getSetting.get('session_version') || {}).value || 0);
      for (const t of tablesOf(db)) db.prepare(`DELETE FROM ${qi(t.name)}`).run();
      const here = new Set(tablesOf(db).map(x => x.name));
      for (const t of tablesOf(src)) {
        if (!here.has(t.name)) db.exec(t.sql); // its module has not made it yet
        const cols = columnsOf(db, t.name);
        for (const row of src.prepare(`SELECT * FROM ${qi(t.name)}`).iterate()) insertRow(t.name, rowFor(t.name, row, cols, b.t));
      }
      if (keep) stmts.setSetting.run('session_secret', keep.value);
      stmts.setSetting.run('session_version', String(Math.max(version, Number((stmts.getSetting.get('session_version') || {}).value || 0)) + 1)); // everyone signs in again
      db.prepare("DELETE FROM settings WHERE key = 'deploy_history_cleanup_v1'").run(); // its hashes are keyed: made again at start
      hold.pauseAll();
      // the files: folder by folder, so a data/compose that is mounted on its own works too
      for (const f of KNOWN) {
        const to = path.join(DATA_DIR, f), from = path.join(b.dir, f);
        for (const n of fs.existsSync(to) ? fs.readdirSync(to) : []) moves.replace(null, path.join(to, n));
        for (const n of fs.existsSync(from) ? fs.readdirSync(from) : []) moves.replace(path.join(from, n), path.join(to, n));
      }
      const reg = path.join(b.dir, 'git-connect.json');
      moves.replace(fs.existsSync(reg) ? reg : null, path.join(DATA_DIR, 'git-connect.json'));
      for (const [f, to] of [['backups', path.join(DATA_DIR, 'backups')], ['other', DATA_DIR]]) if (fs.existsSync(path.join(b.dir, f))) mergeFolder(moves, path.join(b.dir, f), to);
      _beforeCommit();
    }, aside);
  } finally { src.close(); }
  return { unreadable: b.t.unreadable, replaced: fs.existsSync(aside) ? aside : null };
}

module.exports = { create, oldCopies, open, restoreAll, cleanWork, allOrNothing, rowFor, insertRow, columnsOf, tablesOf, qi, HISTORY, RECORD, WORK, DATA_DIR, stamp, err };
