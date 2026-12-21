// Servers > Updates: what every server can update (server/os-updates.js). Mounted under /api/os-updates.
// These paths are not /api/servers/<id>/..., so the access password of a server is checked here for this session.
const express = require('express');
const router = express.Router();
const gate = require('../auth/server-gate');
const { logAction } = require('../audit');
const P = require('../security/parse');
const U = require('../os-updates');
const RUN = require('../os-update-run');

const send = (fn) => (req, res) => { try { res.json(fn(req)); } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); } };
const unlockedFor = (req) => { const key = gate.keyOfReq(req); return (id) => gate.isUnlocked(key, id); };
const LOCKED = 'This server needs its access password in this session - unlock it first';

router.get('/', send((req) => {
  const open = unlockedFor(req), plans = RUN.plans();
  return { servers: U.list(open).map(s => (s.status === 'locked' ? s : { ...s, plannedAt: plans[s.id] || null })), daily: U.daily(), run: RUN.activeRun(open) };
}));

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

// ---------------------------------------------------------------- installing (server/os-update-run.js)
// body { items: [{ serverId, what: 'security' | 'all' | 'none', docker, reboot: 'no' | 'now' | 'at', time: 'HH:MM' }], confirm: true }
router.post('/run', send((req) => {
  const { items, confirm } = req.body || {}, open = unlockedFor(req), all = U.targets();
  if (confirm !== true) throw P.httpError(409, 'Confirmation required');
  for (const x of Array.isArray(items) ? items : []) { const t = x && all.find(s => s.id === x.serverId); if (t && !open(t.id)) throw P.httpError(423, `${t.name}: ${LOCKED}`); }
  const id = RUN.startRun(items);
  for (const x of items) logAction({ req, server: x.serverId, resourceType: 'server', resourceId: x.serverId, resourceName: all.find(t => t.id === x.serverId).name, action: x.what === 'none' ? 'reboot' : 'updates-install', details: { run: id, what: x.what, docker: x.docker === true, reboot: x.reboot, ...(x.reboot === 'at' ? { time: x.time } : {}) } });
  return { id };
}));
router.get('/runs', send((req) => ({ runs: RUN.history(unlockedFor(req)) })));
router.get('/runs/:run', send((req) => RUN.getRun(req.params.run, unlockedFor(req))));
router.get('/runs/:run/log/:id', send((req) => {
  if (!unlockedFor(req)(req.params.id)) throw P.httpError(423, LOCKED);
  return { log: RUN.getLog(req.params.run, req.params.id) };
}));
router.post('/runs/:run/stop', send((req) => { RUN.stopRun(req.params.run); return { success: true }; }));
router.post('/planned/:id/cancel', send((req) => {
  if (!unlockedFor(req)(req.params.id)) throw P.httpError(423, LOCKED);
  RUN.cancelPlan(req.params.id);
  logAction({ req, server: req.params.id, resourceType: 'server', resourceId: req.params.id, resourceName: req.params.id, action: 'reboot-cancel' });
  return { success: true };
}));

module.exports = router;
