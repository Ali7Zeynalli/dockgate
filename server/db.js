const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// DATA_DIR override allows tests (and custom deploys) to use an isolated data directory
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, 'docker-panel.db'));

// Enable WAL mode for better performance
db.pragma('journal_mode = WAL');
// Deleted or replaced content is overwritten, not left in free pages (secrets: encrypted values replaced plain ones)
db.pragma('secure_delete = ON');

// Create tables
db.exec(`
  CREATE TABLE IF NOT EXISTS favorites (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL DEFAULT 'container',
    name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS notes (
    id TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'container',
    note TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, type)
  );

  CREATE TABLE IF NOT EXISTS tags (
    id TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'container',
    tag TEXT NOT NULL,
    color TEXT DEFAULT '#00d4aa',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, type, tag)
  );

  CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id TEXT NOT NULL,
    resource_type TEXT NOT NULL DEFAULT 'container',
    resource_name TEXT,
    action TEXT NOT NULL,
    details TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS build_history (
    id TEXT PRIMARY KEY,
    image_tag TEXT,
    dockerfile TEXT DEFAULT 'Dockerfile',
    context_url TEXT DEFAULT '',
    build_args TEXT DEFAULT '{}',
    nocache INTEGER DEFAULT 0,
    pull INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'building',
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME,
    duration_ms INTEGER,
    image_id TEXT,
    error TEXT,
    log TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS hidden_docker_builds (
    image_id TEXT PRIMARY KEY,
    hidden_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS smtp_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL UNIQUE,
    enabled INTEGER DEFAULT 1,
    description TEXT,
    cooldown_minutes INTEGER DEFAULT 5,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS notification_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    subject TEXT NOT NULL,
    recipient TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'sent',
    error TEXT,
    details TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS servers (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL DEFAULT 'ssh',
    host TEXT,
    port INTEGER DEFAULT 22,
    username TEXT,
    key_path TEXT,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS registries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    server_address TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL,
    password TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Repositories tracked per registry for the Browse/Inventory view. Populated automatically when an
  -- image is pushed (auto-track) and manually when the user pins a repo. No secrets here - just names.
  CREATE TABLE IF NOT EXISTS tracked_repos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    registry_id INTEGER NOT NULL,
    repo TEXT NOT NULL,
    last_pushed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(registry_id, repo)
  );

  CREATE TABLE IF NOT EXISTS ssh_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    key_type TEXT NOT NULL,
    private_key TEXT NOT NULL,
    public_key TEXT NOT NULL,
    fingerprint TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS provision_runs (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL,
    preset TEXT NOT NULL,
    distro TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    item_total INTEGER DEFAULT 0,
    item_ok INTEGER DEFAULT 0,
    item_failed INTEGER DEFAULT 0,
    source_ip TEXT,
    log TEXT DEFAULT '',
    error TEXT,
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME
  );

  CREATE TABLE IF NOT EXISTS provision_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    server_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    seq INTEGER,
    label TEXT,
    state TEXT NOT NULL,
    detect_cmd TEXT,
    install_cmd TEXT,
    verify_cmd TEXT,
    log TEXT DEFAULT '',
    duration_ms INTEGER,
    error TEXT,
    reason TEXT,
    finished_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS host_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id TEXT NOT NULL,
    ts DATETIME DEFAULT CURRENT_TIMESTAMP,
    cpu REAL, mem_pct REAL, disk_pct REAL, swap_pct REAL,
    load1 REAL, net_rx INTEGER, net_tx INTEGER, procs INTEGER
  );

  -- Per-server notification-channel overrides for the edge notifier agent. When a row exists
  -- the agent on that host uses these values instead of the global smtp_config. tg_token and
  -- smtp_pass are encrypted at rest (see the secret-encryption migration below).
  CREATE TABLE IF NOT EXISTS server_channels (
    server_id TEXT PRIMARY KEY,
    tg_token TEXT,
    tg_chat_id TEXT,
    smtp_host TEXT,
    smtp_port TEXT,
    smtp_user TEXT,
    smtp_pass TEXT,
    smtp_from TEXT,
    smtp_to TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Edge-notifier deploy jobs (install / update / remove / install-all). Persisted so the live
  -- log survives a closed modal / browser, mirroring provision_runs.
  CREATE TABLE IF NOT EXISTS agent_jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    server_id TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    total INTEGER DEFAULT 1,
    ok INTEGER DEFAULT 0,
    failed INTEGER DEFAULT 0,
    phase TEXT,
    servers TEXT DEFAULT '[]',
    log TEXT DEFAULT '',
    error TEXT,
    source_ip TEXT,
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME
  );
`);

// Idempotent additive migrations
// "duplicate column" is expected on repeat boots - silenced; other errors are logged
// so that genuine corruption / locked-DB problems aren't hidden silently.
function migrate(sql) {
  try { db.exec(sql); }
  catch (e) {
    if (!/duplicate column name|already exists/i.test(e.message)) {
      console.warn('[db migration]', e.message);
    }
  }
}

migrate('ALTER TABLE build_history ADD COLUMN context_url TEXT DEFAULT ""');
migrate('ALTER TABLE build_history ADD COLUMN build_args TEXT DEFAULT "{}"');
migrate('ALTER TABLE build_history ADD COLUMN nocache INTEGER DEFAULT 0');
migrate('ALTER TABLE build_history ADD COLUMN pull INTEGER DEFAULT 0');
migrate('ALTER TABLE notification_log ADD COLUMN channel TEXT DEFAULT "email"');
migrate('ALTER TABLE servers ADD COLUMN password TEXT');
migrate('ALTER TABLE servers ADD COLUMN passphrase TEXT'); // SSH key passphrase - support for encrypted private keys
migrate('ALTER TABLE servers ADD COLUMN name TEXT');       // optional friendly display name (the id stays the immutable key)
migrate('ALTER TABLE servers ADD COLUMN access_pass TEXT'); // optional per-server access password (stored as salt:scryptHash) - a 2nd gate required to switch to this server
migrate('ALTER TABLE servers ADD COLUMN notifications_enabled INTEGER DEFAULT 1'); // per-server alert notification toggle (1 = on, 0 = muted)
migrate('ALTER TABLE servers ADD COLUMN host_key TEXT');      // pinned SSH host key fingerprint (SHA256:...) - trust-on-first-use, then enforced
migrate('ALTER TABLE servers ADD COLUMN host_key_blob TEXT'); // pinned host key, base64 wire format (for a known_hosts line used by the docker/ssh CLI)
migrate('ALTER TABLE servers ADD COLUMN host_key_at DATETIME'); // when the host key was pinned
// SSH key pairs DockGate generated for server users (deploy user / Users > Add key). The private key file
// lives in data/ssh-keys (0600); the row lets the UI mark the key as DockGate's and offer its download.
migrate(`CREATE TABLE IF NOT EXISTS generated_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL,
  username TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  key_path TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
)`);
migrate('CREATE INDEX IF NOT EXISTS idx_generated_keys_server ON generated_keys (server_id, username)');
migrate('ALTER TABLE activity ADD COLUMN server TEXT');     // audit: which host the action was performed on (multi-host context)
migrate('ALTER TABLE activity ADD COLUMN source_ip TEXT');  // audit: where from (the only "who" signal, since there's no auth)
migrate('ALTER TABLE registries ADD COLUMN last_test_status TEXT');  // 'ok' | 'fail' - cached Test-login result for the status pill
migrate('ALTER TABLE registries ADD COLUMN last_test_at DATETIME');  // when the cached test ran

// Default notification rules / Defolt bildiriş qaydaları
const defaultRules = [
  ['container_die', 'Container stopped or died', 5],
  ['container_restart', 'Container restarted', 5],
  ['container_oom', 'Container killed by OOM (out of memory)', 5],
  ['container_unhealthy', 'Container health check failing', 10],
  ['disk_threshold', 'Disk usage exceeds threshold', 30],
  ['build_failed', 'Image build failed', 5],
  ['image_update', 'Newer image available', 1440],
  ['schedule_failed', 'Scheduled task failed', 60],
  ['container_start', 'Container started', 5],
  ['container_pause', 'Container paused', 5],
  ['container_unpause', 'Container unpaused', 5],
];
const insertRule = db.prepare('INSERT OR IGNORE INTO notification_rules (event_type, description, cooldown_minutes) VALUES (?, ?, ?)');
defaultRules.forEach(([type, desc, cd]) => insertRule.run(type, desc, cd));

// Rule limits (JSON) and server-health rules. The health monitor (notifications/health-monitor.js) checks
// every server once a minute; a server can use its own limits or turn a rule off (alert_overrides).
// Compose deploy history: every deploy of a stack with the compose files it used (last 20 per stack).
migrate(`CREATE TABLE IF NOT EXISTS compose_deploys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  server_id TEXT,
  kind TEXT,
  source TEXT,
  git_commit TEXT,
  status TEXT,
  error TEXT,
  files TEXT,
  files_hash TEXT,
  source_ip TEXT,
  started_at INTEGER,
  finished_at INTEGER
)`);
migrate('CREATE INDEX IF NOT EXISTS idx_compose_deploys_project ON compose_deploys (project, id)');
migrate('ALTER TABLE compose_deploys ADD COLUMN details TEXT'); // e.g. image update: service and versions
// Deploy > Update from Git: every Git update of a compose project (preview -> Pull / Force pull / branch / back / undo),
// with what changed, the backup a force kept and whether the redeploy after it worked.
migrate(`CREATE TABLE IF NOT EXISTS git_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  server_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  source TEXT NOT NULL,
  branch TEXT,
  from_commit TEXT,
  to_commit TEXT,
  files TEXT,
  result TEXT NOT NULL,
  message TEXT,
  backup_branch TEXT,
  backup_patch TEXT,
  deploy TEXT,
  source_ip TEXT,
  created_at INTEGER NOT NULL
)`);
migrate('CREATE INDEX IF NOT EXISTS idx_git_updates_project ON git_updates (server_id, project, id)');
// Deploy Phase 2c-1: before the project records and the "who" of Git updates are added (additive only), a copy of the
// database as it was - once, on the first start of this version (VACUUM INTO is consistent while the file is open).
// Written to a .tmp name, checked (quick_check), then renamed: a start killed half-way leaves a .tmp (replaced next
// time), never a truncated file under the final name. A failed backup is reported loudly; the migration still goes on
// - it only adds a table and a column, nothing is changed or removed.
/**
 * A copy of the database in data/backups/<fileName>, once (an existing copy is kept). Written to a .tmp name, checked
 * (quick_check), then renamed: a start killed half-way leaves a .tmp, never a truncated copy under the final name.
 * Returns true when the copy exists; false (reported loudly with `why`) when it could not be made.
 */
function backupDatabase(fileName, why) {
  const dir = path.join(dataDir, 'backups');
  const file = path.join(dir, fileName), tmp = `${file}.tmp`;
  try {
    if (fs.existsSync(file)) return true;
    fs.mkdirSync(dir, { recursive: true });
    fs.rmSync(tmp, { force: true });
    const t0 = Date.now();
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const check = new Database(tmp, { readonly: true });
    const ok = check.prepare('PRAGMA quick_check').get();
    check.close();
    if (!ok || ok.quick_check !== 'ok') throw new Error(`the copy did not pass its check (${ok ? ok.quick_check : 'no answer'})`);
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600); // a copy of the database holds what it holds: DockGate's user only
    console.log('[db migration]', `backup ${why}: ${file} (${Math.round(fs.statSync(file).size / 1024)} KB, ${Date.now() - t0} ms)`);
    return true;
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* best-effort: cleanup, the failure is reported below */ }
    console.error('[db migration]', `NO BACKUP was made ${why} (${e.message})`);
    return false;
  }
}
// The copies made before (older versions made them readable to others): DockGate's user only
try {
  const dir = path.join(dataDir, 'backups');
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) { const fp = path.join(dir, f); if (fs.statSync(fp).isFile() && (fs.statSync(fp).mode & 0o077)) fs.chmodSync(fp, 0o600); }
} catch (e) { console.warn('[db]', `the database copies in backups/ keep their permissions: ${e.message}`); }
// Before the project records and the "who" of Git updates are added (additive only: the change goes on without it)
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get()) {
  backupDatabase('docker-panel-before-projects.db', 'before the projects table - the change only adds a table and a column');
}
migrate('ALTER TABLE git_updates ADD COLUMN user TEXT'); // who ran a Git update (button); empty for webhook / schedule
// One row per project DockGate keeps, per server - mirrors the .dockgate-deploy.json / .dockgate-git.json records (the
// files stay the source of truth in this version); lists every server's projects (Projects > Server: All servers).
migrate(`CREATE TABLE IF NOT EXISTS projects (
  server_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mode TEXT,
  folder TEXT,
  place TEXT,
  local_dir TEXT,
  mirror_root TEXT,
  compose_file TEXT,
  source TEXT,
  repo_url TEXT,
  branch TEXT,
  deployed_commit TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, name)
)`);
// A project put back by hand (Go back / Undo) is held there: schedules, webhooks and Update all leave it until
// someone updates it in Update from Git.
migrate(`CREATE TABLE IF NOT EXISTS git_holds (
  server_id TEXT NOT NULL,
  project TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, project)
)`);
migrate('ALTER TABLE notification_rules ADD COLUMN params TEXT');
migrate(`CREATE TABLE IF NOT EXISTS alert_overrides (
  server_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'default',
  params TEXT,
  PRIMARY KEY (server_id, event_type)
)`);
const healthRules = [
  // [type, description, cooldown, enabled, params]
  ['server_down', 'Server not reachable', 30, 1, { minutes: 3 }],
  ['server_up', 'Server is reachable again', 0, 1, {}],
  ['host_disk', 'Disk almost full', 60, 1, { percent: 85 }],
  ['host_mem', 'Memory high', 30, 1, { percent: 90, minutes: 5 }],
  ['host_cpu', 'CPU high', 30, 0, { percent: 90, minutes: 10 }],
];
const insertHealthRule = db.prepare('INSERT OR IGNORE INTO notification_rules (event_type, description, cooldown_minutes, enabled, params) VALUES (?, ?, ?, ?, ?)');
healthRules.forEach(([t, d, cd, en, pr]) => insertHealthRule.run(t, d, cd, en, JSON.stringify(pr)));
// Results of an image update started in DockGate: a failure / automatic roll back alerts by default,
// a successful update is opt-in.
insertHealthRule.run('image_update_failed', 'Image update failed or rolled back', 0, 1, '{}');
insertHealthRule.run('image_updated', 'Image updated', 0, 0, '{}');
// Swarm (server/swarm-monitor.js checks the cluster every 30 s): state changes, so no quiet period.
insertHealthRule.run('swarm_service_down', 'Swarm service below its replicas', 0, 1, JSON.stringify({ minutes: 2 }));
insertHealthRule.run('swarm_node_down', 'Swarm server down or back', 0, 1, '{}');
insertHealthRule.run('swarm_update_rollback', 'Swarm update rolled back or paused', 0, 1, '{}');
insertHealthRule.run('swarm_quorum', 'Swarm managers lost their majority', 0, 1, '{}');
insertHealthRule.run('swarm_autoscale', 'Swarm autoscale changed a service', 0, 1, '{}');
// Compose without Swarm: auto-heal restarted a container, or gave up (the agent sends these itself when it runs the rules).
insertHealthRule.run('compose_heal', 'Auto-heal restarted a Compose container', 0, 1, '{}');
// Account alerts (server/security/users-watch.js, every 10 minutes per SSH server): each finding is new, so no quiet period.
insertHealthRule.run('ssh_root_login', 'Root logged in over SSH', 0, 1, '{}');
insertHealthRule.run('user_added', 'User account added outside DockGate', 0, 1, '{}');
insertHealthRule.run('ssh_keys_changed', 'SSH keys changed outside DockGate', 0, 1, '{}');
// Last picture per server for those alerts: { user: [key fingerprints] }, newest root login seen, when checked.
migrate(`CREATE TABLE IF NOT EXISTS users_watch (
  server_id TEXT PRIMARY KEY,
  users TEXT NOT NULL,
  last_root_login INTEGER,
  checked_at INTEGER NOT NULL
)`);
migrate('ALTER TABLE users_watch ADD COLUMN target TEXT'); // host:port - another machine behind the same id starts a new picture
insertHealthRule.run('compose_autoscale', 'Auto Scaling changed a Compose service, or the server was full', 0, 1, '{}');
// "Newer image available" is opt-in: it was just inserted by defaultRules (enabled = 1) on databases that
// did not have it yet - turn it off once, then leave it to the user.
try {
  const seen = db.prepare("SELECT value FROM settings WHERE key = 'image_update_rule_init'").get();
  if (!seen) {
    db.prepare("UPDATE notification_rules SET enabled = 0 WHERE event_type = 'image_update'").run();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('image_update_rule_init', '1')").run();
  }
} catch (e) { /* best effort */ }
// The old "Disk usage exceeds threshold" rule measures how much space Docker uses (GB), not how full the
// disk is - name it for what it does and store its limit (was a fixed 50 GB in code).
try {
  db.prepare("UPDATE notification_rules SET description = 'Docker uses a lot of disk space' WHERE event_type = 'disk_threshold' AND description = 'Disk usage exceeds threshold'").run();
  db.prepare("UPDATE notification_rules SET params = ? WHERE event_type = 'disk_threshold' AND params IS NULL").run(JSON.stringify({ gb: 50 }));
} catch (e) { /* best effort */ }

// Indexes for frequently queried columns / Tez-tez sorğulanan sütunlar üçün indekslər
migrate('CREATE INDEX IF NOT EXISTS idx_activity_resource ON activity (resource_id, resource_type)');
migrate('CREATE INDEX IF NOT EXISTS idx_activity_created ON activity (created_at)');
migrate('CREATE INDEX IF NOT EXISTS idx_builds_started ON build_history (started_at)');
migrate('CREATE INDEX IF NOT EXISTS idx_notif_log_created ON notification_log (created_at)');
migrate('CREATE INDEX IF NOT EXISTS idx_prov_runs_server ON provision_runs (server_id, started_at)');
migrate('CREATE INDEX IF NOT EXISTS idx_prov_items_run ON provision_items (run_id)');
migrate('CREATE INDEX IF NOT EXISTS idx_prov_items_server_item ON provision_items (server_id, item_id, id)');
migrate('CREATE INDEX IF NOT EXISTS idx_host_metrics_server ON host_metrics (server_id, id)');
// Retention - keep the last 200 provision runs; drop items whose run was trimmed
migrate('DELETE FROM provision_runs WHERE id NOT IN (SELECT id FROM provision_runs ORDER BY started_at DESC LIMIT 200)');
migrate('DELETE FROM provision_items WHERE run_id NOT IN (SELECT id FROM provision_runs)');

// Retention - keep only last 1000 activity records and 100 builds
// Saxlama - yalnız son 1000 fəaliyyət qeydi və 100 build saxla
migrate('DELETE FROM activity WHERE id NOT IN (SELECT id FROM activity ORDER BY created_at DESC LIMIT 10000)');
migrate('DELETE FROM build_history WHERE id NOT IN (SELECT id FROM build_history ORDER BY started_at DESC LIMIT 100)');

// Default settings
const defaultSettings = {
  theme: 'dark',
  refreshInterval: '5000',
  defaultView: 'table',
  sidebarCollapsed: 'false',
  logTimestamps: 'false',
  terminalShell: '/bin/sh',
  timezone: 'auto', // display timezone - 'auto' = browser/host; otherwise an IANA zone (e.g. Asia/Baku)
  active_server: 'local',
  // App Templates catalog source. Empty = the default community catalog (500+ apps, auto-loaded by
  // the backend); a URL = custom catalog; the sentinel 'bundled' = the offline ~15 set only.
  template_url: '',
  // Auth: first-run setup writes auth_password_hash + auth_salt into settings; this flag gates the setup screen.
  admin_setup_done: 'false',
};

const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
Object.entries(defaultSettings).forEach(([k, v]) => insertSetting.run(k, v));

// Prepared statements
const stmts = {
  // Favorites
  getFavorites: db.prepare('SELECT * FROM favorites ORDER BY created_at DESC'),
  getFavoritesByType: db.prepare('SELECT * FROM favorites WHERE type = ? ORDER BY created_at DESC'),
  isFavorite: db.prepare('SELECT 1 FROM favorites WHERE id = ? AND type = ?'),
  addFavorite: db.prepare('INSERT OR IGNORE INTO favorites (id, type, name) VALUES (?, ?, ?)'),
  removeFavorite: db.prepare('DELETE FROM favorites WHERE id = ? AND type = ?'),

  // Notes
  getNotes: db.prepare('SELECT * FROM notes ORDER BY updated_at DESC'),
  getNote: db.prepare('SELECT * FROM notes WHERE id = ? AND type = ?'),
  setNote: db.prepare(`INSERT INTO notes (id, type, note, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(id, type) DO UPDATE SET note = excluded.note, updated_at = CURRENT_TIMESTAMP`),
  deleteNote: db.prepare('DELETE FROM notes WHERE id = ? AND type = ?'),

  // Tags
  getTags: db.prepare('SELECT * FROM tags ORDER BY created_at DESC'),
  getTagsForResource: db.prepare('SELECT * FROM tags WHERE id = ? AND type = ?'),
  addTag: db.prepare('INSERT OR IGNORE INTO tags (id, type, tag, color) VALUES (?, ?, ?, ?)'),
  removeTag: db.prepare('DELETE FROM tags WHERE id = ? AND type = ? AND tag = ?'),

  // Activity
  getActivity: db.prepare('SELECT * FROM activity ORDER BY created_at DESC LIMIT ?'),
  logActivity: db.prepare('INSERT INTO activity (resource_id, resource_type, resource_name, action, details) VALUES (?, ?, ?, ?, ?)'),
  // Audit - with server + source_ip (used by logAction() in server/audit.js)
  logActivityFull: db.prepare('INSERT INTO activity (resource_id, resource_type, resource_name, action, details, server, source_ip) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  clearActivity: db.prepare('DELETE FROM activity'),
  // Retention - keep only last N records / Saxlama - yalnız son N qeydi saxla
  trimActivity: db.prepare('DELETE FROM activity WHERE id NOT IN (SELECT id FROM activity ORDER BY created_at DESC LIMIT 10000)'),
  trimBuilds: db.prepare('DELETE FROM build_history WHERE id NOT IN (SELECT id FROM build_history ORDER BY started_at DESC LIMIT 100)'),

  // Settings
  getSettings: db.prepare('SELECT * FROM settings'),
  getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
  setSetting: db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)'),

  // Build History - store build records / Build tarixçəsini saxlamaq üçün
  getBuilds: db.prepare('SELECT * FROM build_history ORDER BY started_at DESC LIMIT ?'),
  getBuild: db.prepare('SELECT * FROM build_history WHERE id = ?'),
  insertBuild: db.prepare('INSERT INTO build_history (id, image_tag, dockerfile, context_url, build_args, nocache, pull, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  updateBuildStatus: db.prepare('UPDATE build_history SET status = ?, finished_at = CURRENT_TIMESTAMP, duration_ms = ?, image_id = ?, error = ? WHERE id = ?'),
  appendBuildLog: db.prepare('UPDATE build_history SET log = log || ? WHERE id = ?'),
  deleteBuild: db.prepare('DELETE FROM build_history WHERE id = ?'),
  clearBuilds: db.prepare('DELETE FROM build_history'),

  // Hidden Docker Builds - images hidden from build history / Build history-dən gizlədilmiş image-lər
  getHiddenBuilds: db.prepare('SELECT image_id FROM hidden_docker_builds'),
  hideBuild: db.prepare('INSERT OR IGNORE INTO hidden_docker_builds (image_id) VALUES (?)'),
  unhideBuild: db.prepare('DELETE FROM hidden_docker_builds WHERE image_id = ?'),
  clearHiddenBuilds: db.prepare('DELETE FROM hidden_docker_builds'),

  // SMTP Config
  getSmtpConfig: db.prepare('SELECT * FROM smtp_config'),
  setSmtpConfig: db.prepare('INSERT OR REPLACE INTO smtp_config (key, value) VALUES (?, ?)'),
  deleteSmtpConfig: db.prepare('DELETE FROM smtp_config'),

  // Notification Rules
  getNotificationRules: db.prepare('SELECT * FROM notification_rules ORDER BY id'),
  getRule: db.prepare('SELECT * FROM notification_rules WHERE event_type = ?'),
  setRuleEnabled: db.prepare('UPDATE notification_rules SET enabled = ? WHERE event_type = ?'),
  setRuleCooldown: db.prepare('UPDATE notification_rules SET cooldown_minutes = ? WHERE event_type = ?'),
  setRuleParams: db.prepare('UPDATE notification_rules SET params = ? WHERE event_type = ?'),
  setGitUpdateUser: db.prepare('UPDATE git_updates SET user = ? WHERE id = ?'),
  upsertProject: db.prepare(`INSERT INTO projects (server_id, name, mode, folder, place, local_dir, mirror_root, compose_file, source, repo_url, branch, deployed_commit, updated_at)
    VALUES (@server_id, @name, @mode, @folder, @place, @local_dir, @mirror_root, @compose_file, @source, @repo_url, @branch, @deployed_commit, @updated_at)
    ON CONFLICT(server_id, name) DO UPDATE SET mode = excluded.mode, folder = excluded.folder, place = excluded.place, local_dir = excluded.local_dir,
      mirror_root = excluded.mirror_root, compose_file = excluded.compose_file, source = excluded.source, repo_url = excluded.repo_url,
      branch = excluded.branch, deployed_commit = excluded.deployed_commit, updated_at = excluded.updated_at`),
  deleteProjectRow: db.prepare('DELETE FROM projects WHERE server_id = ? AND name = ?'),
  listProjects: db.prepare('SELECT * FROM projects ORDER BY server_id, name'),
  insertGitUpdate: db.prepare('INSERT INTO git_updates (project, server_id, mode, source, branch, from_commit, to_commit, files, result, message, backup_branch, backup_patch, deploy, source_ip, created_at) VALUES (@project, @server_id, @mode, @source, @branch, @from_commit, @to_commit, @files, @result, @message, @backup_branch, @backup_patch, @deploy, @source_ip, @created_at)'),
  setGitUpdateDeploy: db.prepare('UPDATE git_updates SET deploy = ? WHERE id = ?'),
  getGitUpdates: db.prepare('SELECT * FROM git_updates WHERE server_id = ? AND project = ? ORDER BY id DESC LIMIT ?'),
  getGitUpdate: db.prepare('SELECT * FROM git_updates WHERE id = ?'),
  setGitHold: db.prepare('INSERT OR REPLACE INTO git_holds (server_id, project, commit_sha, reason, created_at) VALUES (?, ?, ?, ?, ?)'),
  getGitHold: db.prepare('SELECT * FROM git_holds WHERE server_id = ? AND project = ?'),
  clearGitHold: db.prepare('DELETE FROM git_holds WHERE server_id = ? AND project = ?'),
  insertComposeDeploy: db.prepare('INSERT INTO compose_deploys (project, server_id, kind, source, git_commit, status, error, files, files_hash, source_ip, started_at, finished_at, details) VALUES (@project, @server_id, @kind, @source, @git_commit, @status, @error, @files, @files_hash, @source_ip, @started_at, @finished_at, @details)'),
  getComposeDeploys: db.prepare('SELECT id, project, server_id, kind, source, git_commit, status, error, files_hash, source_ip, started_at, finished_at, details, files IS NOT NULL AS has_files FROM compose_deploys WHERE project = ? AND (server_id = ? OR server_id IS NULL) ORDER BY id DESC LIMIT ?'),
  getComposeDeploy: db.prepare('SELECT * FROM compose_deploys WHERE id = ? AND project = ?'),
  trimComposeDeploys: db.prepare('DELETE FROM compose_deploys WHERE project = ? AND server_id IS ? AND id NOT IN (SELECT id FROM compose_deploys WHERE project = ? AND server_id IS ? ORDER BY id DESC LIMIT 20)'),
  getAlertOverrides: db.prepare('SELECT * FROM alert_overrides WHERE server_id = ?'),
  getAlertOverride: db.prepare('SELECT * FROM alert_overrides WHERE server_id = ? AND event_type = ?'),
  setAlertOverride: db.prepare('INSERT INTO alert_overrides (server_id, event_type, mode, params) VALUES (?, ?, ?, ?) ON CONFLICT(server_id, event_type) DO UPDATE SET mode = excluded.mode, params = excluded.params'),
  deleteAlertOverrides: db.prepare('DELETE FROM alert_overrides WHERE server_id = ?'),

  // Notification Log
  insertNotificationLog: db.prepare('INSERT INTO notification_log (event_type, subject, recipient, status, error, channel) VALUES (?, ?, ?, ?, ?, ?)'),
  getNotificationLogs: db.prepare('SELECT * FROM notification_log ORDER BY created_at DESC LIMIT ?'),
  getLastNotification: db.prepare('SELECT * FROM notification_log WHERE event_type = ? AND status = ? ORDER BY created_at DESC LIMIT 1'),
  clearNotificationLogs: db.prepare('DELETE FROM notification_log'),
  trimNotificationLogs: db.prepare('DELETE FROM notification_log WHERE id NOT IN (SELECT id FROM notification_log ORDER BY created_at DESC LIMIT 10000)'),

  // Servers (SSH multi-host)
  getServers: db.prepare('SELECT * FROM servers ORDER BY id'),
  getServer: db.prepare('SELECT * FROM servers WHERE id = ?'),
  insertServer: db.prepare('INSERT INTO servers (id, type, host, port, username, key_path, password, passphrase, description, name, notifications_enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  updateServer: db.prepare('UPDATE servers SET host = ?, port = ?, username = ?, key_path = ?, password = ?, passphrase = ?, description = ?, name = ?, notifications_enabled = ? WHERE id = ?'),
  setServerNotifications: db.prepare('UPDATE servers SET notifications_enabled = ? WHERE id = ?'),
  setServerAccessPass: db.prepare('UPDATE servers SET access_pass = ? WHERE id = ?'),
  setServerHostKey: db.prepare('UPDATE servers SET host_key = ?, host_key_blob = ?, host_key_at = CURRENT_TIMESTAMP WHERE id = ? AND host_key IS NULL'),
  clearServerHostKey: db.prepare('UPDATE servers SET host_key = NULL, host_key_blob = NULL, host_key_at = NULL WHERE id = ?'),
  setServerConnection: db.prepare('UPDATE servers SET username = ?, key_path = ?, passphrase = NULL WHERE id = ?'),
  setServerPort: db.prepare('UPDATE servers SET port = ? WHERE id = ?'),
  insertGeneratedKey: db.prepare('INSERT INTO generated_keys (server_id, username, fingerprint, key_path) VALUES (?, ?, ?, ?)'),
  getGeneratedKeys: db.prepare('SELECT * FROM generated_keys WHERE server_id = ?'),
  getUsersWatch: db.prepare('SELECT * FROM users_watch WHERE server_id = ?'),
  setUsersWatch: db.prepare('INSERT OR REPLACE INTO users_watch (server_id, users, last_root_login, checked_at, target) VALUES (?, ?, ?, ?, ?)'),
  deleteUsersWatch: db.prepare('DELETE FROM users_watch WHERE server_id = ?'),
  // DockGate's own user / key changes on a server since a time (created_at is "YYYY-MM-DD HH:MM:SS" UTC)
  getUserAuditSince: db.prepare("SELECT action, details FROM activity WHERE server = ? AND created_at >= ? AND (action LIKE 'user-%' OR action LIKE 'deploy-user%')"), // deploy-user-failed leaves the user too
  renameGeneratedKeys: db.prepare('UPDATE generated_keys SET username = ? WHERE server_id = ? AND username = ?'), // Users > Rename
  getGeneratedKey: db.prepare('SELECT * FROM generated_keys WHERE server_id = ? AND username = ? AND fingerprint = ?'),
  deleteGeneratedKey: db.prepare('DELETE FROM generated_keys WHERE id = ?'),
  deleteGeneratedKeysForServer: db.prepare('DELETE FROM generated_keys WHERE server_id = ?'),
  deleteServer: db.prepare('DELETE FROM servers WHERE id = ?'),

  // Registries (private image registry credentials - used to authenticate pull/push)
  getRegistries: db.prepare('SELECT * FROM registries ORDER BY server_address'),
  getRegistry: db.prepare('SELECT * FROM registries WHERE id = ?'),
  getRegistryByHost: db.prepare('SELECT * FROM registries WHERE server_address = ?'),
  insertRegistry: db.prepare('INSERT INTO registries (name, server_address, username, password) VALUES (?, ?, ?, ?)'),
  updateRegistry: db.prepare('UPDATE registries SET name = ?, server_address = ?, username = ?, password = ? WHERE id = ?'),
  deleteRegistry: db.prepare('DELETE FROM registries WHERE id = ?'),
  updateRegistryTest: db.prepare('UPDATE registries SET last_test_status = ?, last_test_at = CURRENT_TIMESTAMP WHERE id = ?'),

  // Tracked repositories per registry (Browse/Inventory - auto-tracked on push + user-pinned)
  getTrackedRepos: db.prepare('SELECT * FROM tracked_repos WHERE registry_id = ? ORDER BY repo'),
  countTrackedByRegistry: db.prepare('SELECT registry_id, COUNT(*) AS n FROM tracked_repos GROUP BY registry_id'),
  insertTrackedRepo: db.prepare('INSERT OR IGNORE INTO tracked_repos (registry_id, repo, last_pushed_at) VALUES (?, ?, ?)'),
  touchTrackedRepo: db.prepare('UPDATE tracked_repos SET last_pushed_at = ? WHERE registry_id = ? AND repo = ?'),
  deleteTrackedRepo: db.prepare('DELETE FROM tracked_repos WHERE registry_id = ? AND repo = ?'),
  deleteTrackedReposByRegistry: db.prepare('DELETE FROM tracked_repos WHERE registry_id = ?'),

  // SSH keys (named, reusable - git deploy keys / machine-user keys). private_key is AES-encrypted.
  getSshKeys: db.prepare('SELECT * FROM ssh_keys ORDER BY created_at DESC'),
  getSshKey: db.prepare('SELECT * FROM ssh_keys WHERE id = ?'),
  insertSshKey: db.prepare('INSERT INTO ssh_keys (name, description, key_type, private_key, public_key, fingerprint) VALUES (?, ?, ?, ?, ?, ?)'),
  renameSshKey: db.prepare('UPDATE ssh_keys SET name = ?, description = ? WHERE id = ?'),
  deleteSshKey: db.prepare('DELETE FROM ssh_keys WHERE id = ?'),

  // Provisioning runs + items (server-setup history)
  insertProvisionRun: db.prepare('INSERT INTO provision_runs (id, server_id, preset, distro, status, item_total, source_ip) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  updateProvisionRunStatus: db.prepare('UPDATE provision_runs SET status = ?, item_ok = ?, item_failed = ?, error = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?'),
  appendProvisionRunLog: db.prepare('UPDATE provision_runs SET log = log || ? WHERE id = ?'),
  getProvisionRuns: db.prepare('SELECT id, server_id, preset, distro, status, item_total, item_ok, item_failed, started_at, finished_at FROM provision_runs WHERE server_id = ? ORDER BY started_at DESC LIMIT ?'),
  getProvisionRun: db.prepare('SELECT * FROM provision_runs WHERE id = ?'),
  insertProvisionItem: db.prepare('INSERT INTO provision_items (run_id, server_id, item_id, seq, label, state, detect_cmd, install_cmd, verify_cmd, log, duration_ms, error, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  getProvisionItems: db.prepare('SELECT * FROM provision_items WHERE run_id = ? ORDER BY seq'),
  // Matrix - the latest recorded state of each item_id for a server (newest row per item).
  getLatestItemsPerServer: db.prepare('SELECT pi.* FROM provision_items pi WHERE pi.server_id = ? AND pi.id = (SELECT MAX(pi2.id) FROM provision_items pi2 WHERE pi2.server_id = pi.server_id AND pi2.item_id = pi.item_id)'),
  trimProvisionRuns: db.prepare('DELETE FROM provision_runs WHERE id NOT IN (SELECT id FROM provision_runs ORDER BY started_at DESC LIMIT 200)'),

  // Host metrics (time-series - opportunistic samples taken whenever /host/stats is fetched)
  insertHostMetric: db.prepare('INSERT INTO host_metrics (server_id, cpu, mem_pct, disk_pct, swap_pct, load1, net_rx, net_tx, procs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  getHostMetrics: db.prepare('SELECT ts, cpu, mem_pct, disk_pct, swap_pct, load1, net_rx, net_tx, procs FROM host_metrics WHERE server_id = ? ORDER BY id DESC LIMIT ?'),
  trimHostMetrics: db.prepare('DELETE FROM host_metrics WHERE server_id = ? AND id NOT IN (SELECT id FROM host_metrics WHERE server_id = ? ORDER BY id DESC LIMIT ?)'),
  deleteHostMetrics: db.prepare('DELETE FROM host_metrics WHERE server_id = ?'),
  // Monitoring keeps 48 hours per server (one sample a minute); a row cap guards against a wrong clock.
  trimHostMetricsAge: db.prepare("DELETE FROM host_metrics WHERE server_id = ? AND (ts < datetime('now', '-48 hours') OR id NOT IN (SELECT id FROM host_metrics WHERE server_id = ? ORDER BY id DESC LIMIT 6000))"),
  // Last 48 hours in 5-minute buckets: average + peak per metric (Monitoring > Last 48 hours).
  getHostHistory: db.prepare(`SELECT CAST(strftime('%s', ts) AS INTEGER) / 300 * 300 AS b, COUNT(*) AS n,
    AVG(cpu) AS cpu, MAX(cpu) AS cpu_max, AVG(mem_pct) AS mem, MAX(mem_pct) AS mem_max, AVG(disk_pct) AS disk, MAX(disk_pct) AS disk_max,
    AVG(net_rx) AS rx, MAX(net_rx) AS rx_max, AVG(net_tx) AS tx, MAX(net_tx) AS tx_max, AVG(load1) AS load1, MAX(load1) AS load1_max
    FROM host_metrics WHERE server_id = ? AND ts >= datetime('now', '-48 hours') GROUP BY b ORDER BY b`),
  getHostHistoryFirst: db.prepare("SELECT MIN(ts) AS first, COUNT(*) AS n FROM host_metrics WHERE server_id = ? AND ts >= datetime('now', '-48 hours')"),

  // Per-server notification-channel overrides (edge notifier agent). Secrets encrypted at rest.
  getServerChannel: db.prepare('SELECT * FROM server_channels WHERE server_id = ?'),
  upsertServerChannel: db.prepare(`INSERT INTO server_channels (server_id, tg_token, tg_chat_id, smtp_host, smtp_port, smtp_user, smtp_pass, smtp_from, smtp_to, updated_at)
    VALUES (@server_id, @tg_token, @tg_chat_id, @smtp_host, @smtp_port, @smtp_user, @smtp_pass, @smtp_from, @smtp_to, CURRENT_TIMESTAMP)
    ON CONFLICT(server_id) DO UPDATE SET tg_token=@tg_token, tg_chat_id=@tg_chat_id, smtp_host=@smtp_host, smtp_port=@smtp_port, smtp_user=@smtp_user, smtp_pass=@smtp_pass, smtp_from=@smtp_from, smtp_to=@smtp_to, updated_at=CURRENT_TIMESTAMP`),
  deleteServerChannel: db.prepare('DELETE FROM server_channels WHERE server_id = ?'),

  // Edge-notifier deploy jobs (install / update / remove / install-all) - re-openable progress.
  insertAgentJob: db.prepare('INSERT INTO agent_jobs (id, kind, server_id, status, total, source_ip) VALUES (?, ?, ?, ?, ?, ?)'),
  updateAgentJobProgress: db.prepare('UPDATE agent_jobs SET ok = ?, failed = ?, phase = ? WHERE id = ?'),
  finishAgentJob: db.prepare('UPDATE agent_jobs SET status = ?, ok = ?, failed = ?, error = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?'),
  setAgentJobServers: db.prepare('UPDATE agent_jobs SET servers = ? WHERE id = ?'),
  appendAgentJobLog: db.prepare('UPDATE agent_jobs SET log = log || ? WHERE id = ?'),
  getAgentJob: db.prepare('SELECT * FROM agent_jobs WHERE id = ?'),
  getAgentJobs: db.prepare('SELECT id, kind, server_id, status, total, ok, failed, started_at, finished_at FROM agent_jobs ORDER BY started_at DESC, rowid DESC LIMIT ?'),
  trimAgentJobs: db.prepare('DELETE FROM agent_jobs WHERE id NOT IN (SELECT id FROM agent_jobs ORDER BY started_at DESC LIMIT 200)'),
};

// One-time at-rest encryption of stored secrets (idempotent - already-encrypted rows are skipped, so
// this is safe to run on every boot). Late require to avoid load-order coupling.
try {
  const { encrypt, isEncrypted } = require('./auth/secrets');
  const updS = db.prepare('UPDATE servers SET password = ?, passphrase = ? WHERE id = ?');
  for (const s of db.prepare('SELECT id, password, passphrase FROM servers').all()) {
    if ((s.password && !isEncrypted(s.password)) || (s.passphrase && !isEncrypted(s.passphrase))) {
      updS.run(s.password ? encrypt(s.password) : s.password, s.passphrase ? encrypt(s.passphrase) : s.passphrase, s.id);
    }
  }
  const updR = db.prepare('UPDATE registries SET password = ? WHERE id = ?');
  for (const r of db.prepare('SELECT id, password FROM registries').all()) {
    if (r.password && !isEncrypted(r.password)) updR.run(encrypt(r.password), r.id);
  }
  // smtp_config: encrypt the two secret keys (Telegram bot token + SMTP password) at rest.
  const updCfg = db.prepare('UPDATE smtp_config SET value = ? WHERE key = ?');
  for (const row of db.prepare("SELECT key, value FROM smtp_config WHERE key IN ('tg_token','smtp_pass')").all()) {
    if (row.value && !isEncrypted(row.value)) updCfg.run(encrypt(row.value), row.key);
  }
  // server_channels: encrypt per-server secret overrides (token + smtp password).
  const updSc = db.prepare('UPDATE server_channels SET tg_token = ?, smtp_pass = ? WHERE server_id = ?');
  for (const sc of db.prepare('SELECT server_id, tg_token, smtp_pass FROM server_channels').all()) {
    if ((sc.tg_token && !isEncrypted(sc.tg_token)) || (sc.smtp_pass && !isEncrypted(sc.smtp_pass))) {
      updSc.run(sc.tg_token ? encrypt(sc.tg_token) : sc.tg_token, sc.smtp_pass ? encrypt(sc.smtp_pass) : sc.smtp_pass, sc.server_id);
    }
  }
} catch (e) { console.warn('[db] secret encryption migration failed:', e.message); }

module.exports = { db, stmts, backupDatabase };
