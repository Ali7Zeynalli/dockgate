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

module.exports = { diffWatch };
