'use strict';
/**
 * Settings > Backup > Import: add a backup of another DockGate to this one, which is in use.
 *   plan(b, choices)  -> what is new, what is here already, what conflicts, what stays out and why (nothing is written)
 *   apply(b, choices) -> does exactly that, all or nothing (dg-backup.allOrNothing)
 * choices: { servers: { <id in the backup>: 'skip' }, projects: { <name>: 'skip' | 'backup' }, registries: { <address>: 'backup' } }
 * What is here wins unless the user chose the backup. The same machine (address, port, user) is one server: what
 * belongs to it goes to the server here. Schedules, recipes, webhooks, scaling and certificate renewal come in turned
 * off (automation-hold.js) - the other DockGate may still run them. Not brought in: the admin password, the general
 * settings, logs and measurements, and what ran on the other DockGate's own machine ("local" is another machine here).
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { db, stmts } = require('./db');
const secrets = require('./auth/secrets');
const paths = require('./paths');
const B = require('./dg-backup');
const hold = require('./automation-hold');
const { COMPOSE_DIR, validateProjectName } = require('./routes/compose-shared');

const { qi } = B;
const HOOK_STACK = '/api/compose/webhook/', HOOK_RECIPE = '/api/hooks/deploy/';
const addressOf = (s) => `${s.username || 'root'}@${String(s.host || '').toLowerCase()}:${s.port || 22}`;
const parse = (s, def) => { try { return JSON.parse(s); } catch (e) { return def; } }; // a column that holds no JSON counts as empty
const trimEnd = (p) => String(p || '').replace(/\/+$/, '');

/** The tables of the backup, read through the translator (secrets with this DockGate's key). A missing table is empty. */
function reader(b) {
  const d = new Database(b.dbFile, { readonly: true });
  const have = new Set(B.tablesOf(d).map(t => t.name));
  const here = new Set(B.tablesOf(db).map(t => t.name));
  return {
    rows: (table) => (have.has(table) && here.has(table) ? d.prepare(`SELECT * FROM ${qi(table)}`).all().map(r => B.rowFor(table, r, B.columnsOf(db, table), b.t)) : []),
    close: () => d.close(),
  };
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw B.err(`${path.basename(path.dirname(f))}: its record can not be read (${e.message})`, 400, 'DAMAGED'); } };
/** The projects in a compose folder: { name, git, deploy, serverId, folder }. */
function projectsIn(dir) {
  let names = []; try { names = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return names.filter(n => validateProjectName(n) && fs.statSync(path.join(dir, n)).isDirectory()).sort().map((name) => {
    const git = readJson(path.join(dir, name, '.dockgate-git.json')), deploy = readJson(path.join(dir, name, '.dockgate-deploy.json'));
    const remote = (deploy && deploy.mode === 'remote') || (git && git.deployMode === 'remote');
    return { name, git, deploy, serverId: (deploy && deploy.serverId) || (git && git.serverId) || (remote ? '' : 'local'),
      folder: trimEnd(remote ? (deploy && deploy.remotePath) || (git && git.remotePath) : (deploy && deploy.workingDir) || (git && git.localDir) || path.join(COMPOSE_DIR, name)) };
  });
}
function freeId(id, taken) {
  if (!taken.has(id)) return id;
  for (let n = 2; ; n++) { const x = `${id.slice(0, 60)}-${n}`; if (!taken.has(x)) return x; }
}

const LOCAL_WHY = "it runs on the other DockGate's own machine. Add that machine in Servers: DockGate then finds its projects";
/** The whole decision, with what apply() needs. plan() shows the part without secrets. */
function decide(b, choices = {}) {
  const src = reader(b);
  try {
    const ch = { servers: {}, projects: {}, registries: {}, ...choices };
    const mine = stmts.getServers.all().filter(s => s.id !== 'local' && s.type !== 'local');
    const byAddress = new Map(mine.map(s => [addressOf(s), s.id]));
    const taken = new Set(['local', ...mine.map(s => s.id)]);
    const map = new Map(), nameOf = new Map([['local', "the other DockGate's own machine"]]); // id in the backup -> id here
    const serverRows = src.rows('servers').filter(s => s.id !== 'local' && s.type !== 'local');
    const inBackup = new Set(serverRows.map(s => s.id));
    const servers = serverRows.map((row) => {
      const address = addressOf(row), hereId = byAddress.get(address);
      const s = { id: row.id, name: row.name || row.id, address, row };
      nameOf.set(row.id, s.name);
      if (hereId) { map.set(row.id, hereId); return { ...s, state: 'same', hereId, take: false }; }
      // the new id must not be one of the backup's other servers either
      const newId = freeId(row.id, taken.has(row.id) ? new Set([...taken, ...inBackup]) : taken);
      const take = ch.servers[row.id] !== 'skip';
      if (take) { map.set(row.id, newId); taken.add(newId); }
      return { ...s, state: newId === row.id ? 'new' : 'conflict', newId, take };
    });
    const whyOut = (id) => (id === 'local' ? LOCAL_WHY : !id ? 'its record does not name its server' : nameOf.has(id) ? `its server ${nameOf.get(id)} is not brought in` : `its server ${id} is not in the backup`);
    const out = (id) => ({ state: 'out', why: whyOut(id), take: false });

    const myKeys = new Map(stmts.getSshKeys.all().map(k => [k.fingerprint || k.public_key, k.id]));
    const sshKeys = src.rows('ssh_keys').map(row => { const hereId = myKeys.get(row.fingerprint || row.public_key); return { name: row.name, state: hereId ? 'same' : 'new', hereId, take: !hereId, row }; });

    const registries = src.rows('registries').map((row) => {
      const here = stmts.getRegistryByHost.get(row.server_address);
      const same = here && here.username === row.username && secrets.decrypt(here.password) === secrets.decrypt(row.password);
      return { name: row.name, address: row.server_address, username: row.username, ...(here ? { hereUsername: here.username, hereId: here.id } : {}),
        state: !here ? 'new' : same ? 'same' : 'conflict', take: !here || (!same && ch.registries[row.server_address] === 'backup'), row };
    });

    const myProjects = new Map(projectsIn(COMPOSE_DIR).map(p => [p.name, p]));
    const hereName = (id) => { const s = id === 'local' ? null : stmts.getServer.get(id); return id === 'local' ? "DockGate's own machine" : s ? s.name || s.id : id; };
    const projects = projectsIn(path.join(b.dir, 'compose')).map((p) => {
      const base = { name: p.name, server: nameOf.get(p.serverId) || p.serverId, folder: p.folder, rec: p };
      const target = map.get(p.serverId);
      if (!target) return { ...base, ...out(p.serverId) };
      const here = myProjects.get(p.name);
      if (!here) return { ...base, target, state: 'new', take: ch.projects[p.name] !== 'skip' };
      if (here.serverId === target && here.folder === p.folder) return { ...base, target, state: 'same', take: false };
      // its containers here use files inside that folder: replacing it would take their data away
      const canReplace = !(here.serverId === 'local' && `${here.folder}/`.startsWith(`${path.join(COMPOSE_DIR, p.name)}/`));
      return { ...base, target, state: 'conflict', here: { server: hereName(here.serverId), folder: here.folder }, canReplace, take: canReplace && ch.projects[p.name] === 'backup' };
    });

    const sameRow = (list, f) => list.some(f);
    const mySchedules = db.prepare('SELECT * FROM schedules').all(), myRecipes = db.prepare('SELECT * FROM task_recipes').all();
    const myChecks = db.prepare('SELECT * FROM uptime_checks').all(), myScripts = db.prepare('SELECT server_id, name FROM scripts').all();
    const onServer = (row, label, isHere) => {
      const target = map.get(row.server_id), base = { label, server: nameOf.get(row.server_id) || row.server_id, row };
      if (!target) return { ...base, ...out(row.server_id) };
      const have = isHere(target);
      return { ...base, target, state: have ? 'same' : 'new', take: !have };
    };
    const schedules = src.rows('schedules').map(r => onServer(r, r.name, (t) => sameRow(mySchedules, x => x.name === r.name && x.kind === r.kind && x.server_id === t && x.params === r.params)));
    const recipes = src.rows('task_recipes').map(r => onServer(r, r.name, (t) => sameRow(myRecipes, x => x.name === r.name && x.dir === r.dir && x.server_id === t)));
    const scripts = src.rows('scripts').map(r => onServer(r, r.name, (t) => sameRow(myScripts, x => x.name === r.name && x.server_id === t)));
    const uptime = src.rows('uptime_checks').map((r) => { const have = sameRow(myChecks, x => x.name === r.name && x.type === r.type && x.target === r.target); return { label: r.name, state: have ? 'same' : 'new', take: !have, row: r }; });
    return { servers, sshKeys, registries, projects, schedules, recipes, uptime, scripts, map };
  } finally { src.close(); }
}

const LISTS = ['servers', 'projects', 'sshKeys', 'registries', 'schedules', 'recipes', 'uptime', 'scripts'];
/** What the page shows: the decision without the rows (they hold secrets). */
function plan(b, choices) {
  const d = decide(b, choices);
  return Object.fromEntries(LISTS.map(k => [k, d[k].map(({ row, rec, hereId, ...x }) => (k === 'servers' && hereId ? { ...x, hereId, hereName: (stmts.getServer.get(hereId) || {}).name || hereId } : x))])); // eslint-disable-line no-unused-vars
}

/** Rows that belong to a server: [table, the columns that make a row the same one, options]. What is here stays. */
const SERVER_TABLES = [
  ['alert_overrides', ['server_id', 'event_type'], { newOnly: true }], ['server_channels', ['server_id'], { newOnly: true }], ['agent_keys', ['server_id'], { newOnly: true }],
  ['pg_connections', ['server_id', 'container']], ['pg_wb_saved', ['server_id', 'container', 'folder', 'name'], { id: true }], ['fw_rule_desc', ['server_id', 'rule_key']],
  ['task_projects', ['server_id', 'dir'], { id: true }], ['task_env', ['server_id', 'dir', 'key']], ['task_env_files', ['server_id', 'dir']],
  ['swarm_stacks', ['server_id', 'name']], ['swarm_node_servers', ['cluster_id', 'node_id']],
  ['git_access', ['server_id', 'project'], { project: 'project' }], ['git_holds', ['server_id', 'project'], { project: 'project' }],
  ['compose_scaling', ['server_id', 'project', 'service'], { project: 'project' }], ['compose_overrides', ['server_id', 'project'], { project: 'project' }],
];

/** Do what plan() shows. b stays usable when it fails. Returns { added, newServers, webhooks, warnings, replaced, unreadable }. */
function apply(b, choices, { _beforeCommit = () => {} } = {}) {
  const aside = path.join(B.DATA_DIR, 'backups', `replaced-${B.stamp()}`);
  const added = Object.fromEntries(LISTS.map(k => [k, 0]));
  const warnings = [], webhooks = [], held = [], newServers = [];
  const src = reader(b);
  try {
    B.allOrNothing((moves) => {
      const d = decide(b, choices);
      const isNew = new Set(d.servers.filter(s => s.take).map(s => s.newId));
      const sid = (id) => d.map.get(id);
      const tmp = path.join(b.dir, 'import'); fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { mode: 0o700 });
      const exists = (table, row, cols) => db.prepare(`SELECT 1 FROM ${qi(table)} WHERE ${cols.map(c => `${qi(c)} IS ?`).join(' AND ')}`).get(...cols.map(c => (row[c] === undefined ? null : row[c])));
      const withoutId = ({ id, ...row }) => row; // eslint-disable-line no-unused-vars
      let fileNo = 0;
      /** Put a login key of the backup into the key folder under a free name; returns the name or null. */
      const keyFile = (keyPath, what) => {
        const name = path.basename(keyPath), from = path.join(b.dir, 'ssh-keys', name);
        if (!fs.existsSync(from)) { warnings.push(`The login key of ${what} is not in the backup: set it again`); return null; }
        const ext = path.extname(name), stem = path.basename(name, ext);
        let free = name; for (let n = 2; fs.existsSync(path.join(paths.SSH_KEYS_DIR, free)); n++) free = `${stem}-${n}${ext}`;
        const copy = path.join(tmp, String(fileNo++)); fs.copyFileSync(from, copy); fs.chmodSync(copy, 0o600); // the opened backup stays whole
        paths.ensureKeysDir(); moves.replace(copy, path.join(paths.SSH_KEYS_DIR, free));
        return free;
      };

      for (const s of d.servers) if (s.take) {
        B.insertRow('servers', { ...s.row, id: s.newId, key_path: s.row.key_path ? keyFile(s.row.key_path, s.name) : null, name: s.row.name || (s.newId === s.id ? null : s.id) });
        newServers.push(s.newId); added.servers++;
      }
      const keyMap = new Map();
      for (const k of d.sshKeys) {
        if (k.take) { keyMap.set(String(k.row.id), String(B.insertRow('ssh_keys', withoutId(k.row)).lastInsertRowid)); added.sshKeys++; } else keyMap.set(String(k.row.id), String(k.hereId));
      }
      const regMap = new Map();
      for (const r of d.registries) {
        if (r.take && r.hereId) stmts.updateRegistry.run(r.row.name, r.row.server_address, r.row.username, r.row.password, r.hereId);
        regMap.set(r.row.id, r.take && !r.hereId ? B.insertRow('registries', withoutId(r.row)).lastInsertRowid : r.hereId);
        if (r.take) added.registries++;
      }
      for (const r of src.rows('tracked_repos')) { const row = withoutId({ ...r, registry_id: regMap.get(r.registry_id) }); if (row.registry_id && !exists('tracked_repos', row, ['registry_id', 'repo'])) B.insertRow('tracked_repos', row); }

      // ---- projects: the folder with DockGate's records (and the files of a project kept in DockGate)
      const decided = new Map(d.projects.map(p => [p.name, p]));
      for (const p of d.projects) if (p.take) {
        const copy = path.join(tmp, `p-${p.name}`);
        fs.cpSync(path.join(b.dir, 'compose', p.name), copy, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
        for (const f of fs.readdirSync(copy)) if (B.RECORD.test(f)) {
          const rec = readJson(path.join(copy, f));
          if (rec.serverId) rec.serverId = sid(rec.serverId) || p.target;
          if (rec.keyId) { const k = keyMap.get(String(rec.keyId)); if (!k) warnings.push(`${p.name}: its SSH key is not in the backup. Choose one in Git > Access`); rec.keyId = k || ''; }
          fs.writeFileSync(path.join(copy, f), JSON.stringify(rec, null, 2), { mode: 0o600 });
        }
        if (p.state === 'conflict') for (const [t, , o] of SERVER_TABLES) if (o && o.project) db.prepare(`DELETE FROM ${qi(t)} WHERE project = ?`).run(p.name);
        moves.replace(copy, path.join(COMPOSE_DIR, p.name));
        added.projects++;
        if (p.rec.git && p.rec.git.secret) {
          webhooks.push({ kind: 'project', name: p.name, path: HOOK_STACK + p.name, repo: String(p.rec.git.repoUrl || '').replace(/\/\/[^@/]+@/, '//') });
          held.push({ kind: 'project', id: p.name, serverId: p.target, label: p.name });
        }
      }

      // ---- what belongs to a server or a project
      for (const [table, cols, o = {}] of SERVER_TABLES) for (const r of src.rows(table)) {
        const server_id = sid(r.server_id);
        if (!server_id || (o.newOnly && !isNew.has(server_id))) continue;
        const p = o.project && decided.get(r[o.project]);
        if (p && !p.take) continue; // the project stays as it is here, or stays out
        const row = { ...(o.id ? withoutId(r) : r), server_id };
        if (table === 'git_access' && row.key_id) { row.key_id = keyMap.get(String(row.key_id)); if (!row.key_id) continue; }
        if (table === 'swarm_stacks' && row.location) { const l = parse(row.location, null); if (l && l.serverId) row.location = JSON.stringify({ ...l, serverId: sid(l.serverId) || server_id }); }
        if (exists(table, row, cols)) continue;
        B.insertRow(table, row);
        if (table === 'compose_scaling' && ((row.mode && row.mode !== 'off') || row.heal || row.keep_running)) held.push({ kind: 'project', id: row.project, serverId: server_id, label: row.project });
      }
      for (const r of src.rows('generated_keys')) {
        const server_id = sid(r.server_id); const row = withoutId({ ...r, server_id });
        if (!server_id || exists('generated_keys', row, ['server_id', 'username', 'fingerprint'])) continue;
        row.key_path = keyFile(r.key_path, `the user ${r.username}`);
        if (row.key_path) B.insertRow('generated_keys', row);
      }
      for (const r of src.rows('proxy_certs')) {
        const server_id = sid(r.server_id); const row = withoutId({ ...r, server_id, auto: 0 });
        if (!server_id || exists('proxy_certs', row, ['server_id', 'proxy', 'cert_path'])) continue;
        const id = B.insertRow('proxy_certs', row).lastInsertRowid;
        if (r.auto) held.push({ kind: 'cert', id, serverId: server_id, label: (parse(r.names, null) || [r.cert_path]).join(', ') });
      }
      for (const r of src.rows('swarm_autoscale')) {
        const server_id = sid(r.server_id); const row = { ...r, server_id, enabled: 0 };
        if (!server_id || exists('swarm_autoscale', row, ['cluster_id', 'service_id'])) continue;
        B.insertRow('swarm_autoscale', row);
        if (r.enabled) held.push({ kind: 'autoscale', id: `${r.cluster_id}|${r.service_id}`, serverId: server_id, label: r.service_name || r.service_id });
      }
      for (const r of src.rows('settings')) {
        const m = /^(swarm_unlock_key|swarm_overlay_encrypt):(.+)$/.exec(r.key); if (!m || !r.value) continue;
        const to = m[1] === 'swarm_unlock_key' ? sid(m[2]) : m[2];
        if (to && !(stmts.getSetting.get(`${m[1]}:${to}`) || {}).value) stmts.setSetting.run(`${m[1]}:${to}`, r.value);
      }
      for (const r of src.rows('ip_lists')) if (!exists('ip_lists', r, ['id']) && !exists('ip_lists', r, ['name'])) B.insertRow('ip_lists', r);
      for (const [t, cols] of [['notes', ['id', 'type']], ['tags', ['id', 'type', 'tag']]]) for (const r of src.rows(t)) if (!exists(t, r, cols)) B.insertRow(t, r);

      // ---- what runs by itself: in, but turned off
      for (const s of d.schedules) if (s.take) {
        const id = B.insertRow('schedules', { ...withoutId(s.row), server_id: s.target, enabled: 0, next_run_at: null, last_run_at: null, last_status: null, last_message: null, last_duration_ms: null }).lastInsertRowid;
        if (s.row.enabled) held.push({ kind: 'schedule', id, serverId: s.target, label: s.label });
        added.schedules++;
      }
      for (const r of d.recipes) if (r.take) {
        const set = parse(r.row.settings, {}) || {};
        const servers = [...new Set((set.servers || [r.row.server_id]).map(sid).filter(Boolean))];
        if (servers.length < (set.servers || []).length) warnings.push(`Recipe ${r.label}: some of its servers are not here, it deploys to ${servers.join(', ') || r.target}`);
        const free = r.row.hook_id && !exists('task_recipes', r.row, ['hook_id']);
        const id = B.insertRow('task_recipes', { ...withoutId(r.row), server_id: r.target, settings: JSON.stringify({ ...set, servers: servers.length ? servers : [r.target] }), last_sched: null, ...(free ? {} : { hook_id: null, hook_secret: null }) }).lastInsertRowid;
        if (r.row.schedule || free) held.push({ kind: 'recipe', id, serverId: r.target, label: r.label });
        if (free) webhooks.push({ kind: 'recipe', name: r.label, path: HOOK_RECIPE + r.row.hook_id, repo: '' });
        added.recipes++;
      }
      for (const c of d.uptime) if (c.take) {
        const cfg = parse(c.row.config, {}) || {};
        if (Array.isArray(cfg.from)) { cfg.from = [...new Set(cfg.from.map(x => (x === 'dockgate' ? x : sid(x))).filter(Boolean))]; if (!cfg.from.length) cfg.from = ['dockgate']; }
        if (cfg.link) { const t = sid(cfg.link.server); if (t) cfg.link = { ...cfg.link, server: t }; else delete cfg.link; }
        B.insertRow('uptime_checks', { ...withoutId(c.row), config: JSON.stringify(cfg), state: null }); added.uptime++;
      }
      for (const s of d.scripts) if (s.take) { B.insertRow('scripts', { ...withoutId(s.row), server_id: s.target }); added.scripts++; }

      hold.add(held);
      _beforeCommit();
    }, aside);
  } finally { src.close(); fs.rmSync(path.join(b.dir, 'import'), { recursive: true, force: true }); }
  require('./projects-index').refresh();
  return { added, newServers, webhooks, warnings, unreadable: b.t.unreadable, replaced: fs.existsSync(aside) ? aside : null };
}

module.exports = { plan, apply };
