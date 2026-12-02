// Servers > Users: users and SSH keys across every remote server (server/security/fleet-users.js).
// Mounted under /api/fleet-users. These paths are not /api/servers/<id>/..., so the per-server access password
// gate (auth/server-gate.js) does not run on its own here: every server is checked for this session explicitly.
const express = require('express');
const router = express.Router();
const gate = require('../auth/server-gate');
const fleet = require('../security/fleet-users');

const send = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
};
/** May this request's session use server `id`? (its access password, typed in this session) */
const unlockedFor = (req) => { const key = gate.keyOfReq(req); return (id) => gate.isUnlocked(key, id); };

router.get('/', send(async (req) => ({ servers: await fleet.readAll(fleet.remoteServers(), { isUnlocked: unlockedFor(req) }) })));

module.exports = router;
