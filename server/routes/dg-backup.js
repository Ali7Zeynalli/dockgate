// Settings > Backup: export DockGate's own data, import a backup into this DockGate, or replace everything with one.
// The restore on a new, empty DockGate is in routes/auth.js (the first-run screen has no session yet).
const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const B = require('../dg-backup');
const F = require('../dg-backup-file');
const I = require('../dg-backup-intake');
const hold = require('../automation-hold');
const { stmts } = require('../db');
const { verifyPassword } = require('../auth/password');
const { logAction } = require('../audit');

const send = (fn) => async (req, res) => { try { res.json(await fn(req, res)); } catch (e) { if (!e.statusCode) console.error('[backup]', e); if (!res.headersSent) res.status(e.statusCode || 500).json({ error: e.message }); } };
const audit = (req, action, details) => logAction({ req, server: 'local', resourceType: 'system', resourceName: 'backup', action, details });
/** The file holds every login key DockGate has, so an open browser alone is not enough. */
function checkAdmin(req) {
  if (require('./auth')._tooMany(req)) throw B.err('Too many attempts - try again later', 429);
  const given = (req.body || {}).adminPassword;
  if (!given || !verifyPassword(String(given), (stmts.getSetting.get('auth_salt') || {}).value, (stmts.getSetting.get('auth_password_hash') || {}).value)) {
    audit(req, 'backup_denied'); throw B.err('That is not the password you sign in to DockGate with', 403);
  }
  require('./auth')._clearAttempts(req);
}
const ready = new Map(); // made, not downloaded yet: id -> { file, name }

router.get('/', send(() => ({ hold: hold.list(), saved: I.saved(), minPassword: F.MIN_PASSWORD })));
router.get('/job/:id', send((req) => I.jobState(req.params.id)));

router.get('/old-copies', send(() => B.oldCopies()));
// body { adminPassword, password, history, backups }
router.post('/export', send((req) => {
  const { password, history, backups } = req.body || {};
  checkAdmin(req); F.checkPassword(password);
  return I.job(async () => {
    const id = require('crypto').randomBytes(16).toString('hex'), file = path.join(B.WORK, `export-${id}`);
    const now = new Date(), two = (n) => String(n).padStart(2, '0');
    const name = `dockgate-backup-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}.dgbackup`;
    const r = await B.create({ password: String(password), out: file, history: history !== false, backups: backups !== false });
    if (r.size > I.MAX_UPLOAD) r.warnings.push('The file is larger than 20 GB: DockGate does not take back one of this size. Export without the old copies');
    ready.set(id, { file, name }); setTimeout(() => forget(id), 30 * 60 * 1000).unref();
    audit(req, 'backup_export', { size: r.size, history: history !== false, oldCopies: backups !== false });
    return { id, name, ...r };
  });
}));
function forget(id) { const x = ready.get(id); if (!x) return; ready.delete(id); fs.rmSync(x.file, { force: true }); I.tidy(); }
router.get('/export/:id', (req, res) => {
  const x = ready.get(req.params.id);
  if (!x) return res.status(404).json({ error: 'This file was downloaded already or is too old: export again' });
  res.download(x.file, x.name, { dotfiles: 'allow' }, (e) => { if (!e) forget(req.params.id); else if (!res.headersSent) res.status(500).json({ error: e.message }); }); // a cut download can be tried again
});

router.post('/upload', send((req) => I.receive(req)));
router.post('/use-saved', send((req) => I.useSaved((req.body || {}).name)));
router.post('/open', send((req) => I.startOpen((req.body || {}).id, (req.body || {}).password)));
router.delete('/saved/:name', send((req) => { const r = I.removeSaved(req.params.name); audit(req, 'backup_copy_delete', { file: req.params.name }); return r; }));
router.post('/cancel', send((req) => { I.get((req.body || {}).id, { opened: false }); I.drop(); return { ok: true }; }));

// body { id, choices } - the list, nothing is changed
router.post('/plan', send((req) => require('../dg-merge').plan(I.get((req.body || {}).id).opened, (req.body || {}).choices || {})));
router.post('/import', send((req) => {
  const { id, choices } = req.body || {};
  const c = I.get(id);
  return I.job(async (step) => {
    const r = await I.using(c, async () => {
      step('Copying what is here');
      const copy = await I.saveHere('import', c.password);
      step('Adding the backup');
      return { ...require('../dg-merge').apply(c.opened, choices || {}), saved: copy };
    });
    I.drop(c);
    const M = require('../notifications/monitor-manager');
    for (const s of r.newServers) { try { M.startMonitor(s); } catch (e) { console.warn('[backup]', `${s}: its monitor did not start (${e.message})`); } }
    audit(req, 'backup_import', { added: r.added, copy: r.saved });
    return r;
  });
}));
// body { id, adminPassword, confirm: 'RESTORE' } - everything here is replaced
router.post('/restore', send((req) => {
  const { id, confirm } = req.body || {};
  checkAdmin(req);
  if (confirm !== 'RESTORE') throw B.err('Type RESTORE to confirm');
  return I.startRestore(id, { keepCopy: true, done: (r) => audit(req, 'backup_restore', { copy: r.saved }) });
}));

// body { key } - one thing that waits, or 'all'
router.post('/hold/release', send((req) => {
  const { key } = req.body || {};
  const was = hold.list(), r = hold.release(String(key));
  for (const s of new Set(was.items.map(i => i.serverId))) require('../agent/control').pushSoon(s);
  audit(req, 'automation_resume', { what: key === 'all' ? 'all' : (was.items.find(i => i.key === key) || {}).label });
  return r;
}));

module.exports = router;
