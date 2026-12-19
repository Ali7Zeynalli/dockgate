'use strict';
/**
 * The backup file on its way in and out, shared by Settings > Backup (routes/dg-backup.js) and the first-run screen
 * (routes/auth.js): one uploaded file at a time, opened with its password, kept 30 minutes, removed after use.
 * What takes long runs as a job the page asks about, so no proxy cuts it. The password stays in memory only.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const B = require('./dg-backup');

const KEEP_MS = 30 * 60 * 1000, IDLE_MS = 2 * 60 * 1000;
const MAX_UPLOAD = 20 * 1024 * 1024 * 1024; // 20 GB
const SAVED = path.join(B.DATA_DIR, 'backups'), SAVED_NAME = /^dockgate-before-(import|restore)-[\w-]+\.dgbackup$/, KEEP_SAVED = 5;
const { err } = B;
const newId = () => crypto.randomBytes(16).toString('hex');

try { B.cleanWork(); } catch (e) { console.warn('[backup]', `files of an interrupted run were not removed: ${e.message}`); }

// ---------------------------------------------------------------- jobs
const jobs = new Map();
/** Run fn in the background; the page asks jobState(id). Finished jobs are forgotten after 30 minutes. */
function job(fn) {
  const id = newId(), j = { status: 'running', step: '' };
  jobs.set(id, j);
  (async () => fn((step) => { j.step = step; }))()
    .then((result) => Object.assign(j, { status: 'done', result }), (e) => { if (!e.statusCode) console.error('[backup]', e); Object.assign(j, { status: 'error', error: e.code === 'ENOSPC' ? 'The disk of DockGate is full' : e.message }); })
    .finally(() => setTimeout(() => jobs.delete(id), KEEP_MS).unref());
  return { job: id };
}
function jobState(id) { const j = jobs.get(String(id)); if (!j) throw err('This run is not known any more (DockGate was restarted?)', 404); return j; }

// ---------------------------------------------------------------- the file coming in
/** Remove the work folder when nothing is in it. */
function tidy() { try { fs.rmdirSync(B.WORK); } catch (e) { if (!['ENOENT', 'ENOTEMPTY'].includes(e.code)) console.warn('[backup]', e.message); } }
let cur = null; // { id, file, own (remove it after use), opened, password, timer, busy }
function drop(c = cur) {
  if (!c) return;
  clearTimeout(c.timer);
  if (c.opened) c.opened.close();
  if (c.own) fs.rmSync(c.file, { force: true });
  if (cur === c) cur = null;
  tidy();
}
function hold(file, own) {
  if (cur && cur.busy) throw err('Another backup is being used right now', 409);
  drop();
  const c = { id: newId(), file, own };
  c.timer = setTimeout(() => { if (!c.busy) drop(c); }, KEEP_MS); c.timer.unref();
  cur = c;
  return c;
}
function get(id, { opened = true } = {}) {
  if (!cur || cur.id !== String(id)) throw err('The backup file is not here any more: choose it again', 404);
  if (cur.busy) throw err('This backup is being used right now', 409);
  if (opened && !cur.opened) throw err('Open the backup with its password first', 409);
  return cur;
}
/** The raw body of a request as the uploaded file. */
async function receive(req) {
  if (cur && cur.busy) throw err('Another backup is being used right now', 409);
  const size = Number(req.headers['content-length'] || 0);
  fs.mkdirSync(B.WORK, { recursive: true, mode: 0o700 });
  const st = fs.statfsSync(B.WORK), free = st.bavail * st.bsize;
  if (size > MAX_UPLOAD) throw err('The file is larger than 20 GB', 413);
  if (size * 3 > free) throw err(`Not enough disk space in DockGate's data folder: about ${Math.ceil(size * 3 / 1048576)} MB are needed, ${Math.floor(free / 1048576)} MB are free`, 507);
  const file = path.join(B.WORK, `upload-${newId()}`);
  let n = 0;
  const limit = new Transform({ transform(chunk, _e, cb) { n += chunk.length; cb(n > MAX_UPLOAD ? err('The file is larger than 20 GB', 413) : null, chunk); } });
  req.setTimeout(IDLE_MS, () => req.destroy(err('The upload stopped', 408)));
  try { await pipeline(req, limit, fs.createWriteStream(file, { mode: 0o600, flags: 'wx' })); }
  catch (e) { fs.rmSync(file, { force: true }); throw e; }
  if (!n) { fs.rmSync(file, { force: true }); throw err('The file is empty'); }
  return { id: hold(file, true).id, size: n };
}
/** Use a copy DockGate made before an import or a restore. */
function useSaved(name) {
  if (!SAVED_NAME.test(String(name)) || !fs.existsSync(path.join(SAVED, name))) throw err('This copy is not here any more', 404);
  return { id: hold(path.join(SAVED, name), false).id };
}
/** Run fn(c) while the file can not be replaced or removed. */
async function using(c, fn) { c.busy = true; try { return await fn(c); } finally { c.busy = false; } }

/** Open the held file with its password -> job with the summary. A file that is no backup is removed. */
function startOpen(id, password) {
  const c = get(id, { opened: false });
  return job(() => using(c, async () => {
    if (c.opened) { c.opened.close(); c.opened = null; }
    try { c.opened = await B.open({ file: c.file, password: String(password || '') }); c.password = String(password); return c.opened.summary; }
    catch (e) { if (e.code !== 'WRONG_PASSWORD') setImmediate(() => drop(c)); throw e; }
  }));
}

// ---------------------------------------------------------------- copies made before an import / a restore
function saved() {
  let names = []; try { names = fs.readdirSync(SAVED); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return names.filter(n => SAVED_NAME.test(n)).map((name) => { const st = fs.statSync(path.join(SAVED, name)); return { name, size: st.size, at: st.mtimeMs }; }).sort((a, b) => b.at - a.at);
}
function removeSaved(name) { if (!saved().some(s => s.name === name)) throw err('This copy is not here any more', 404); fs.rmSync(path.join(SAVED, name)); return { ok: true }; }
/** Copy what is here (with the password of the backup that comes in). The newest five are kept. */
async function saveHere(what, password) {
  const name = `dockgate-before-${what}-${B.stamp()}.dgbackup`;
  await B.create({ password, out: path.join(SAVED, name), history: true, backups: false }); // a restore leaves data/backups as it is
  for (const s of saved().slice(KEEP_SAVED)) fs.rmSync(path.join(SAVED, s.name), { force: true });
  return name;
}

// ---------------------------------------------------------------- restore
/** Restart DockGate's own container in a moment. False: DockGate does not run in a container it can restart. */
let restart = async () => {
  const docker = require('./docker');
  try { const c = await docker.getAppContainer(); await c.inspect(); setTimeout(() => c.restart({ t: 5 }).catch(e => console.error('[backup]', `DockGate could not restart itself: ${e.message}`)), 2500); return true; }
  catch (e) { console.warn('[backup]', `restart DockGate by hand: it can not restart itself (${e.message})`); return false; }
};
/** Replace everything with the opened backup -> job { restarting, unreadable, replaced, saved }. */
function startRestore(id, { keepCopy, done = () => {} }) {
  const c = get(id);
  return job(async (step) => {
    const r = await using(c, async () => {
      let copy = null;
      if (keepCopy) { step('Copying what is here'); copy = await saveHere('restore', c.password); }
      step('Restoring');
      return { ...B.restoreAll(c.opened), saved: copy };
    });
    drop(c); done(r);
    return { ...r, restarting: await restart() };
  });
}

module.exports = { MAX_UPLOAD, job, jobState, tidy, get, receive, useSaved, using, drop, startOpen, startRestore, saved, removeSaved, saveHere, _setRestart: (fn) => { restart = fn; } };
