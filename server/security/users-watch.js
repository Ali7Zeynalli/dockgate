// Account alerts: every few minutes DockGate looks at each SSH server's users and SSH keys and at root's SSH
// logins, and alerts on what changed since the last look - except what DockGate itself changed.
'use strict';

/**
 * What changed between two looks at a server. Pure.
 * prev, cur: { [user]: [key fingerprint] } - prev null on the first look (then only the picture is stored).
 * touched: users DockGate itself changed since the last look (its audit entries) - left out.
 * rootLogins: parsed SSH events (security/activity parseAuthEvents); only accepted root logins newer than
 * lastRootLogin count. ownFingerprint: the key DockGate logs in with as root - its own logins are left out.
 * rootAlertsOff: DockGate logs in as root with a password, so root logins cannot be told apart.
 * Returns { addedUsers, keyChanges: [{ user, added, removed }], rootLogins, lastRootLogin }.
 */
function diffWatch(prev, cur, { touched = new Set(), rootLogins = [], lastRootLogin = 0, ownFingerprint = null, rootAlertsOff = false } = {}) {
  const roots = rootLogins.filter(e => e.kind === 'accepted' && e.user === 'root' && e.time);
  const newest = roots.reduce((m, e) => Math.max(m, e.time), lastRootLogin || 0);
  if (!prev) return { addedUsers: [], keyChanges: [], rootLogins: [], lastRootLogin: newest };
  const addedUsers = Object.keys(cur).filter(u => !(u in prev) && !touched.has(u)).sort();
  const keyChanges = [];
  for (const user of Object.keys(cur).sort()) {
    if (!(user in prev) || touched.has(user)) continue;
    const before = new Set(prev[user]), now = new Set(cur[user]);
    const added = [...now].filter(f => !before.has(f)), removed = [...before].filter(f => !now.has(f));
    if (added.length || removed.length) keyChanges.push({ user, added, removed });
  }
  const fresh = rootAlertsOff ? [] : roots.filter(e => e.time > (lastRootLogin || 0) && !(ownFingerprint && e.fingerprint === ownFingerprint));
  return { addedUsers, keyChanges, rootLogins: fresh, lastRootLogin: newest };
}

// ---------------------------------------------------------------- the watcher
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sqlTime = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19); // activity.created_at form
const RULES = ['ssh_root_login', 'user_added', 'ssh_keys_changed'];
// Keys git hosting adds with a forced command all the time - not logins. Any other forced key (command="/bin/bash",
// a backup script...) counts: it runs a program, possibly a shell.
const GIT_HOSTING_CMD = /(gitlab-shell|gitea|forgejo|gogs|gitolite|git-shell)/;
const ROOT_WINDOW_MS = 30 * 60000; // root logins: look back this far before the last look (clock skew); dedupe by time
const MAX_LINES = 20; // per message

/** Users DockGate itself changed on this server since `sinceMs` (its user-* / deploy-user* audit entries). */
function touchedSince(stmts, serverId, sinceMs) {
  const users = new Set();
  for (const a of stmts.getUserAuditSince.all(serverId, sqlTime(sinceMs))) {
    let d = {};
    try { d = JSON.parse(a.details || '{}'); } catch (e) { continue; } // best-effort: details of other actions may be plain text
    for (const k of ['name', 'username', 'from', 'to']) if (typeof d[k] === 'string') users.add(d[k]);
  }
  return users;
}

/** A finished, privileged read: the end marker and root's passwd line (root is always listed). */
const completeRead = (sec) => sec.end !== undefined && /^[^:\n]+:[^:\n]*:0:/m.test(String(sec.passwd || ''));
const listLines = (items) => (items.length > MAX_LINES ? [...items.slice(0, MAX_LINES), `... and ${items.length - MAX_LINES} more`] : items);
const methodText = (m) => (m === 'publickey' ? 'with a key' : m === 'password' || m === 'keyboard-interactive' ? 'with a password' : `with ${m}`);

/**
 * Look at one SSH server, store the picture and send one alert per kind of finding (rules ssh_root_login,
 * user_added, ssh_keys_changed). Skipped (null) when its alerts are off or a DockGate job is changing it right
 * now. A read that did not finish throws and changes nothing. The first look (or another machine behind the
 * same id) only stores the picture. Messages hold only names, addresses, key fingerprints and times.
 * opts.read / deliver / now / ownFingerprint: injectable (tests).
 */
async function checkServer(row, opts = {}) {
  if (!row || row.id === 'local' || row.type === 'local' || row.notifications_enabled === 0) return null;
  const { stmts } = require('../db');
  if (RULES.every(t => { const r = stmts.getRule.get(t); return r && !r.enabled; })) return null;
  if (require('./runner').runningFor(row.id)) return null; // its audit comes when the job ends - look next time
  const P = require('./parse'), plans = require('./plans'), ACT = require('./activity'), svc = require('./service');
  const HM = require('../notifications/health-monitor');
  const read = opts.read || ((script) => require('./runner').read(svc.cfgOf(row), script));
  const deliver = opts.deliver || HM.deliver;
  const now = opts.now || Date.now();
  const target = `${row.host}:${row.port || 22}`;
  const stored = stmts.getUsersWatch.get(row.id);
  const prev = stored && (!stored.target || stored.target === target) ? stored : null; // another machine: start over
  const fromMs = prev ? Math.min(prev.checked_at, prev.last_root_login || Infinity) - ROOT_WINDOW_MS : now - ROOT_WINDOW_MS;
  const sec = P.sections(await read(plans.readWatchScript(Math.max(0, Math.floor(fromMs / 1000)))));
  if (!completeRead(sec)) throw new Error('incomplete read (timed out, sudo refused or cut off) - nothing changed');
  const prevUsers = prev ? JSON.parse(prev.users) : null;
  const cur = {};
  for (const u of P.usersState(sec).users) {
    // a key file that could not be read keeps the last known keys (not "all removed")
    if (sec[`keyerr ${u.name}`] !== undefined) { cur[u.name] = prevUsers && prevUsers[u.name] ? prevUsers[u.name] : []; continue; }
    // DSA keys cannot log in on today's OpenSSH (and were not listed before) - left out like git-hosting keys
    cur[u.name] = u.keys.filter(k => k.type !== 'ssh-dss' && !(k.forced && GIT_HOSTING_CMD.test(k.forcedCommand || ''))).map(k => k.fingerprint).sort();
  }
  const asRoot = row.username === 'root';
  const ownFp = asRoot && row.key_path ? (opts.ownFingerprint !== undefined ? opts.ownFingerprint : svc.connectionKeyFingerprint(row)) : null;
  // DockGate as root with a password, or with a key it cannot read: its own root logins cannot be told apart
  const rootAlertsOff = asRoot && (!row.key_path || !ownFp);
  const d = diffWatch(prevUsers, cur, {
    touched: prev ? touchedSince(stmts, row.id, prev.checked_at - 60000) : new Set(),
    rootLogins: ACT.parseAuthEvents(sec.root, new Date(now), String(sec.tz || '').trim()),
    lastRootLogin: prev ? prev.last_root_login || 0 : 0,
    ownFingerprint: ownFp,
    rootAlertsOff,
  });
  stmts.setUsersWatch.run(row.id, JSON.stringify(cur), d.lastRootLogin || 0, now, target);
  const name = HM.serverLabel(row);
  const send = (type, title, lines, html) => deliver(type, row, `${name}: ${title}`, `${esc(`${type === 'ssh_root_login' ? '🔴' : '🟠'} ${name}: ${title}`)}\n${listLines(lines).map(esc).join('\n')}`,
    `<p>${esc(`${title} on ${name}.`)}</p><p>${listLines(lines).map(esc).join('<br>')}</p><p>${esc(html)}</p>`, { retry: true });
  if (d.rootLogins.length) {
    await send('ssh_root_login', d.rootLogins.length === 1 ? 'root logged in over SSH' : `root logged in over SSH ${d.rootLogins.length} times`,
      d.rootLogins.map(e => `${new Date(e.time).toISOString()} ${methodText(e.method)} from ${e.ip}${e.fingerprint ? ` (key ${e.fingerprint})` : ''}`),
      'If that was not you, see Server Console > Users & keys > Activity.');
  }
  if (d.addedUsers.length) {
    await send('user_added', d.addedUsers.length === 1 ? `user ${d.addedUsers[0]} added outside DockGate` : `${d.addedUsers.length} users added outside DockGate`,
      d.addedUsers.map(u => `${u} (${cur[u].length} SSH key${cur[u].length === 1 ? '' : 's'})`), 'See Server Console > Users & keys.');
  }
  if (d.keyChanges.length) {
    await send('ssh_keys_changed', d.keyChanges.length === 1 ? `SSH keys of ${d.keyChanges[0].user} changed outside DockGate` : `SSH keys of ${d.keyChanges.length} users changed outside DockGate`,
      d.keyChanges.flatMap(c => [...c.added.map(f => `${c.user}: added: ${f}`), ...c.removed.map(f => `${c.user}: removed: ${f}`)]), 'See Server Console > Users & keys.');
  }
  return d;
}

let running = false;
const failing = new Set(); // servers whose last look failed - logged once, not every 10 minutes
/** Every SSH server, one after another. A run still going when the next starts is not doubled. */
async function checkAll(opts = {}) {
  if (running) return;
  running = true;
  try {
    const { stmts } = require('../db');
    for (const row of stmts.getServers.all()) {
      if (row.id === 'local' || row.type === 'local') continue;
      try { await checkServer(row, opts); failing.delete(row.id); }
      catch (e) { if (!failing.has(row.id)) { failing.add(row.id); console.warn(`[users-watch] ${row.id}: ${e.message}`); } }
    }
  } finally { running = false; }
}

module.exports = { diffWatch, checkServer, checkAll };
