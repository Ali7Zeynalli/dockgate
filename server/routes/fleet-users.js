// Servers > Users: users and SSH keys across every remote server (server/security/fleet-users.js).
// Mounted under /api/fleet-users. These paths are not /api/servers/<id>/..., so the per-server access password
// gate (auth/server-gate.js) does not run on its own here: every server is checked for this session explicitly.
const express = require('express');
const router = express.Router();
const gate = require('../auth/server-gate');
const { logAction } = require('../audit');
const P = require('../security/parse');
const fleet = require('../security/fleet-users');

const send = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
};
/** May this request's session use server `id`? (its access password, typed in this session) */
const unlockedFor = (req) => { const key = gate.keyOfReq(req); return (id) => gate.isUnlocked(key, id); };
const requireConfirm = (body) => { if (!body || body.confirm !== true) throw P.httpError(409, 'Confirmation required'); };
// Same action names and fields as Users & keys on one server: the users watcher leaves DockGate's own changes out
// by these (users-watch.js touchedSince), so any other name would raise "changed outside DockGate" alerts.
const auditFor = (req, action) => (row, details) => logAction({ req, server: row.id, resourceType: 'server', resourceId: row.id, resourceName: row.name || row.id, action, details });

router.get('/', send(async (req) => ({ servers: await fleet.readAll(fleet.remoteServers(), { isUnlocked: unlockedFor(req) }) })));

// body { publicKey, user: null (the user DockGate connects as on each server) | name, serverIds: [..], confirm }
router.post('/keys/add', send(async (req) => {
  const b = req.body || {};
  requireConfirm(b);
  const key = P.assertPublicKey(b.publicKey);
  // Only null / absent means "the user DockGate connects as" (often an admin); an empty name is a mistake, not that.
  const user = b.user == null ? null : String(b.user);
  if (user !== null && !P.validExistingUsername(user)) throw P.httpError(400, user.trim() ? 'Invalid username' : 'Type the user name, or choose the user DockGate connects as');
  const results = await fleet.addKey(fleet.rowsFor(b.serverIds), { key, user, isUnlocked: unlockedFor(req), audit: auditFor(req, 'user-key-add') });
  return { fingerprint: key.fingerprint, results };
}));

// body { key: "SHA256:..." | public key line }
router.post('/keys/find', send(async (req) => {
  const fingerprint = fleet.fingerprintOf((req.body || {}).key);
  return fleet.findKey(fleet.remoteServers(), { fingerprint, isUnlocked: unlockedFor(req) });
}));

// body { fingerprint, targets: [{ serverId, user }], confirm }
router.post('/keys/remove', send(async (req) => {
  const b = req.body || {};
  requireConfirm(b);
  const fingerprint = fleet.fingerprintOf(b.fingerprint);
  const targets = Array.isArray(b.targets) ? b.targets : [];
  if (!targets.length) throw P.httpError(400, 'Choose at least one place to remove the key from');
  for (const t of targets) {
    // a name DockGate cannot use fails only its own target (fleet.removeKey), not the whole request
    if (!t || typeof t.serverId !== 'string' || typeof t.user !== 'string' || !t.user) throw P.httpError(400, 'Each target needs a server and a user');
  }
  return { results: await fleet.removeKey(targets, { fingerprint, isUnlocked: unlockedFor(req), audit: auditFor(req, 'user-key-remove') }) };
}));

module.exports = router;
