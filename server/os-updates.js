// Servers > Updates: what every server can update - packages, security updates, a needed restart - checked once a day
// and on demand, with one message when there is something new. Nothing is installed from here.
//
// Checked over the server's kept SSH connection; DockGate's own machine through local-host.js. A check that fails is
// stored as failed with its reason and never as "no updates" (see os-scan.js).
const { db, stmts } = require('./db');
const { mapLimit } = require('./security/fleet-users');
const scan = require('./os-scan');

db.exec(`CREATE TABLE IF NOT EXISTS os_updates (
  server_id TEXT PRIMARY KEY, checked_at INTEGER NOT NULL, ok_at INTEGER, status TEXT NOT NULL, kind TEXT, error TEXT, data TEXT, announced TEXT
)`);
db.prepare('INSERT OR IGNORE INTO notification_rules (event_type, description, cooldown_minutes, enabled, params) VALUES (?, ?, 0, 1, ?)').run('os_updates', 'Server updates available', '{}');
const q = {
  all: db.prepare('SELECT * FROM os_updates'),
  get: db.prepare('SELECT * FROM os_updates WHERE server_id = ?'),
  put: db.prepare(`INSERT INTO os_updates (server_id, checked_at, ok_at, status, kind, error, data) VALUES (@server_id, @checked_at, @ok_at, @status, @kind, @error, @data)
    ON CONFLICT(server_id) DO UPDATE SET checked_at = excluded.checked_at, ok_at = COALESCE(excluded.ok_at, ok_at), status = excluded.status, kind = excluded.kind, error = excluded.error, data = excluded.data`),
  announced: db.prepare('UPDATE os_updates SET announced = ? WHERE server_id = ?'),
  del: db.prepare('DELETE FROM os_updates WHERE server_id = ?'),
};
const DAILY_KEY = 'os_updates_daily';
const HOUR = 3600000, DAY = 24 * HOUR;
const CHECK_TIMEOUT = 5 * 60000; // apt-get update on a slow mirror takes minutes
const CONCURRENCY = 4;

const json = (t, d) => { try { return t ? JSON.parse(t) : d; } catch (e) { return d; } };

/** Every server that can be asked: DockGate's own machine (unless its host access is off) and the SSH servers. */
function targets() {
  const own = require('./local-host').enabled() ? [{ id: 'local', name: 'Local' }] : [];
  return [...own, ...stmts.getServers.all().filter(s => s.id !== 'local' && s.type !== 'local').map(s => ({ id: s.id, name: s.name || s.host || s.id }))];
}

/** Run a command on a server ('local': DockGate's own machine) and return what it printed. */
async function execOn(id, cmd, timeout, what = 'The answer of the server') {
  if (id !== 'local') {
    const row = stmts.getServer.get(id); if (!row) throw new Error('This server is no longer in DockGate');
    return (await require('./ssh-read').readOnServer(row, cmd, timeout, what)).stdout;
  }
  const host = require('./local-host').forLocal(require('./docker').createLocalClient());
  if (!host) throw new Error('DockGate has no access to its own machine (DG_HOST_ACCESS is off)');
  return (await host.exec(cmd, { timeout })).stdout;
}
const ask = (id) => execOn(id, scan.scanCommand({ refresh: true }), CHECK_TIMEOUT, 'The check for updates');

const running = new Map(); // server id -> promise of its check
/** Check one server and store the answer; never throws. A second call while it runs waits for the same check. */
function checkServer(id) {
  if (running.has(id)) return running.get(id);
  const p = (async () => {
    let r, kind = 'check';
    try { r = scan.parseScan(await ask(id)); }
    catch (e) { kind = 'connect'; r = { status: 'error', error: String(e.message || e).split('\n')[0].slice(0, 300) }; }
    const now = Date.now();
    if (id === 'local' || stmts.getServer.get(id)) q.put.run({ server_id: id, checked_at: now, ok_at: r.status === 'ok' ? now : null, status: r.status, kind: r.status === 'error' ? kind : null, error: r.error || null, data: JSON.stringify(r) });
  })().catch(e => console.warn(`[os-updates] ${id}:`, e.message)).finally(() => running.delete(id));
  running.set(id, p);
  return p;
}
const checkMany = (ids) => mapLimit(ids, CONCURRENCY, checkServer);
const waiting = new Set(); // asked for, not started yet
/** Start checking `ids` in the background. */
function startChecks(ids) {
  for (const id of ids) waiting.add(id);
  mapLimit(ids, CONCURRENCY, (id) => { const p = checkServer(id); waiting.delete(id); return p; }).catch(e => console.warn('[os-updates]', e.message));
}
/** Resolves when no check runs or waits (tests, shutdown). */
async function idle() { while (running.size || waiting.size) { await Promise.all([...running.values()]); await new Promise(r => setImmediate(r)); } }

const EMPTY = { os: null, manager: null, pending: null, security: null, docker: 0, held: [], reboot: false, rebootWhy: [], release: null, refreshError: null, error: null };
/** One row of the page. isUnlocked(id): may this session see inside the server? */
function view(t, isUnlocked) {
  if (!isUnlocked(t.id)) return { id: t.id, name: t.name, status: 'locked' };
  const row = q.get.get(t.id), base = { id: t.id, name: t.name, ...EMPTY, checking: running.has(t.id) || waiting.has(t.id) };
  if (!row) return { ...base, status: 'never', checkedAt: null, okAt: null };
  const { packages = [], ...d } = json(row.data, {});
  return { ...base, ...d, docker: packages.filter(p => p.docker).length, status: row.status, checkedAt: row.checked_at, okAt: row.ok_at };
}
const list = (isUnlocked = () => true) => targets().map(t => view(t, isUnlocked));
const packages = (id) => { const row = q.get.get(id); return row ? json(row.data, {}).packages || [] : []; };

const daily = () => { const r = stmts.getSetting.get(DAILY_KEY); return !r || r.value !== '0'; };
const setDaily = (on) => stmts.setSetting.run(DAILY_KEY, on ? '1' : '0');

// ---------------------------------------------------------------- the message
const secKeys = (d) => (d.packages || []).filter(p => p.security).map(p => `${p.name}@${p.to}`);
/**
 * Is there something in this row that was not told yet? First updates, a new security update, a restart that became
 * needed, a newer release, a check that began to fail. Ordinary updates on top of told ones are not news - on an
 * Ubuntu server that would be a message every day. A server that cannot be reached is the health monitor's to report.
 */
function isNews(row, d, told) {
  if (row.status === 'error') return row.kind === 'check' && !told.failed;
  if (row.status !== 'ok') return false;
  const known = new Set(told.sec || []);
  return (d.pending > 0 && !told.any) || secKeys(d).some(k => !known.has(k)) || (d.reboot && !told.reboot) || (!!d.release && d.release !== told.release);
}
/** What counts as told once a row was looked at. A failed check keeps what was known before it. */
const toldOf = (row, d, told) => (row.status === 'ok' ? { any: d.pending > 0, sec: secKeys(d), reboot: d.reboot, release: d.release || told.release || null, failed: false }
  : row.status === 'error' && row.kind === 'check' ? { ...told, failed: true } : told);

/** "Server web: 24 updates, 6 security, reboot needed" */
function sentence(name, row, d) {
  if (row.status === 'error') return `${name}: could not be checked - ${row.error}`;
  const p = [d.pending ? `${d.pending} update${d.pending === 1 ? '' : 's'}` : 'no updates'];
  if (d.security) p.push(`${d.security} security`);
  if (d.reboot) p.push(`reboot needed${d.rebootWhy.length ? ` (${d.rebootWhy.slice(0, 3).join(', ')})` : ''}`);
  if (d.release) p.push(`release ${d.release} is available`);
  return `${name}: ${p.join(', ')}`;
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Send what is new on all servers as one message. What no channel took is new again at the next tick. */
async function announce() {
  const HM = require('./notifications/health-monitor');
  const news = [], settled = [];
  for (const t of targets()) {
    const row = q.get.get(t.id); if (!row || !HM.notificationsOn(t.id)) continue;
    const d = json(row.data, {}), told = json(row.announced, {}), next = JSON.stringify(toldOf(row, d, told));
    if (isNews(row, d, told)) news.push({ id: t.id, next, text: sentence(t.name, row, d) });
    else if (next !== row.announced) settled.push({ id: t.id, next }); // e.g. the restart was done: the next one is news again
  }
  for (const s of settled) q.announced.run(s.next, s.id);
  if (!news.length) return false;
  const on = (stmts.getRule.get('os_updates') || {}).enabled;
  const subject = `Updates on ${news.length} server${news.length === 1 ? '' : 's'}`;
  const sent = on && await HM.deliver('os_updates', { id: 'os-updates', name: 'Servers' }, subject,
    `🔵 ${subject}\n${news.map(n => n.text).join('\n')}\nSee Servers > Updates.`,
    `<ul>${news.map(n => `<li>${esc(n.text)}</li>`).join('')}</ul><p>See DockGate > Servers > Updates.</p>`, { always: true });
  if (sent || !on) for (const n of news) q.announced.run(n.next, n.id);
  return !!sent;
}

let ticking = false;
/** Every hour: check the servers whose last check is a day old, then tell what is new. */
async function tick() {
  if (ticking || !daily()) return; ticking = true;
  try {
    const due = targets().filter(t => { const r = q.get.get(t.id); return !r || Date.now() - r.checked_at > DAY - HOUR / 2; }).map(t => t.id);
    await checkMany(due);
    await announce();
  } catch (e) { console.warn('[os-updates]', e.message); } finally { ticking = false; }
}
let timer = null;
function start() { if (!timer) { timer = setInterval(tick, HOUR); if (timer.unref) timer.unref(); setTimeout(tick, 5 * 60000).unref(); } }

/** A server was removed from DockGate. */
function forget(id) { q.del.run(id); }

module.exports = { execOn, targets, checkServer, checkMany, startChecks, idle, list, packages, daily, setDaily, announce, tick, start, forget };
