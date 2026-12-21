// Servers > Updates: what every server can update (server/os-updates.js). Mounted under /api/os-updates.
// These paths are not /api/servers/<id>/..., so the access password of a server is checked here for this session.
const express = require('express');
const router = express.Router();
const gate = require('../auth/server-gate');
const { logAction } = require('../audit');
const P = require('../security/parse');
const U = require('../os-updates');

const send = (fn) => (req, res) => { try { res.json(fn(req)); } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); } };
const unlockedFor = (req) => { const key = gate.keyOfReq(req); return (id) => gate.isUnlocked(key, id); };
const LOCKED = 'This server needs its access password in this session - open it first';

router.get('/', send((req) => ({ servers: U.list(unlockedFor(req)), daily: U.daily() })));

// body { serverIds: [..] } - without it every server this session may use; the page asks GET / until they are done
router.post('/check', send((req) => {
  const ids = (req.body || {}).serverIds, all = U.targets(), open = unlockedFor(req);
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length)) throw P.httpError(400, 'Choose at least one server');
  const want = ids ? [...new Set(ids)].map(id => { const t = all.find(x => x.id === id); if (!t) throw P.httpError(400, `Unknown server: ${id}`); return t; }) : all;
  const locked = want.filter(t => !open(t.id)), go = want.filter(t => open(t.id));
  if (ids && locked.length) throw P.httpError(423, `${locked[0].name}: ${LOCKED}`);
  U.startChecks(go.map(t => t.id));
  for (const t of go) logAction({ req, server: t.id, resourceType: 'server', resourceId: t.id, resourceName: t.name, action: 'updates-check' });
  return { started: go.map(t => t.id), locked: locked.map(t => t.id) };
}));

router.put('/settings', send((req) => {
  const { daily } = req.body || {};
  if (typeof daily !== 'boolean') throw P.httpError(400, 'daily must be true or false');
  U.setDaily(daily);
  logAction({ req, server: 'local', resourceType: 'settings', resourceName: 'os-updates-daily', action: 'update', details: { daily } });
  return { daily };
}));

router.get('/:id/packages', send((req) => {
  const t = U.targets().find(x => x.id === req.params.id);
  if (!t) throw P.httpError(404, 'Server not found');
  if (!unlockedFor(req)(t.id)) throw P.httpError(423, LOCKED);
  return { id: t.id, name: t.name, packages: U.packages(t.id) };
}));

module.exports = router;
