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

/** Users DockGate itself changed on this server since `sinceMs` (its user-* / deploy-user audit entries). */
function touchedSince(stmts, serverId, sinceMs) {
  const users = new Set();
  for (const a of stmts.getUserAuditSince.all(serverId, sqlTime(sinceMs))) {
    let d = {};
    try { d = JSON.parse(a.details || '{}'); } catch (e) { continue; } // best-effort: details of other actions may be plain text
    for (const k of ['name', 'username', 'from', 'to']) if (typeof d[k] === 'string') users.add(d[k]);
  }
  return users;
}

/**
 * Look at one SSH server, store the picture and send an alert per finding (rules ssh_root_login, user_added,
 * ssh_keys_changed). opts.read / deliver / now / ownFingerprint can be injected (tests). The first look of a
 * server only stores the picture. Only names, addresses and key fingerprints go into a message.
 */
async function checkServer(row, opts = {}) {
  if (!row || row.id === 'local' || row.type === 'local') return null;
  const { stmts } = require('../db');
  const P = require('./parse'), plans = require('./plans'), ACT = require('./activity'), svc = require('./service');
  const HM = require('../notifications/health-monitor');
  const read = opts.read || ((script) => require('./runner').read(svc.cfgOf(row), script));
  const deliver = opts.deliver || HM.deliver;
  const now = opts.now || Date.now();
  const prev = stmts.getUsersWatch.get(row.id);
  const sinceSec = Math.max(0, Math.floor((prev ? prev.checked_at : now) / 1000) - 60);
  const sec = P.sections(await read(plans.readWatchScript(sinceSec)));
  const st = P.usersState(sec);
  // keys with a forced command (git hosting adds them all the time) are not logins - left out of the picture
  const cur = Object.fromEntries(st.users.map(u => [u.name, u.keys.filter(k => !k.forced).map(k => k.fingerprint).sort()]));
  const asRoot = row.username === 'root';
  const d = diffWatch(prev ? JSON.parse(prev.users) : null, cur, {
    touched: prev ? touchedSince(stmts, row.id, prev.checked_at - 60000) : new Set(),
    rootLogins: ACT.parseAuthEvents(sec.root, new Date(now), String(sec.tz || '').trim()),
    lastRootLogin: prev ? prev.last_root_login || 0 : 0,
    ownFingerprint: asRoot ? (opts.ownFingerprint !== undefined ? opts.ownFingerprint : svc.connectionKeyFingerprint(row)) : null,
    rootAlertsOff: asRoot && !row.key_path,
  });
  stmts.setUsersWatch.run(row.id, JSON.stringify(cur), d.lastRootLogin || 0, now);
  const name = HM.serverLabel(row);
  for (const e of d.rootLogins) {
    const how = `${e.method === 'publickey' ? 'with a key' : 'with a password'} from ${e.ip}${e.fingerprint ? ` (key ${e.fingerprint})` : ''}`;
    await deliver('ssh_root_login', row, `${name}: root logged in over SSH`, `🔴 ${name}: root logged in over SSH\n${how}, ${new Date(e.time).toISOString()}`,
      `<p>Someone logged in as <b>root</b> on ${esc(name)} ${esc(how)} at ${esc(new Date(e.time).toISOString())}.</p><p>If that was not you, check Server Console > Users & keys > Activity.</p>`);
  }
  for (const u of d.addedUsers) {
    await deliver('user_added', row, `${name}: user ${u} added outside DockGate`, `🟠 ${name}: user ${u} added outside DockGate\nkeys: ${cur[u].length}`,
      `<p>A user account <b>${esc(u)}</b> appeared on ${esc(name)} that DockGate did not create (${cur[u].length} SSH key${cur[u].length === 1 ? '' : 's'}).</p><p>See Server Console > Users & keys.</p>`);
  }
  for (const c of d.keyChanges) {
    const what = [c.added.length ? `added: ${c.added.join(', ')}` : '', c.removed.length ? `removed: ${c.removed.join(', ')}` : ''].filter(Boolean).join('\n');
    await deliver('ssh_keys_changed', row, `${name}: SSH keys of ${c.user} changed outside DockGate`, `🟠 ${name}: SSH keys of ${c.user} changed outside DockGate\n${what}`,
      `<p>The SSH keys of <b>${esc(c.user)}</b> on ${esc(name)} changed outside DockGate.</p><p>${esc(what).replace(/\n/g, '<br>')}</p>`);
  }
  return d;
}

/** Every SSH server, one after another; an unreachable one is skipped (the reachability rule reports it). */
async function checkAll() {
  const { stmts } = require('../db');
  for (const row of stmts.getServers.all()) {
    if (row.id === 'local' || row.type === 'local') continue;
    try { await checkServer(row); } catch (e) { console.warn(`[users-watch] ${row.id}: ${e.message}`); }
  }
}

module.exports = { diffWatch, checkServer, checkAll };
