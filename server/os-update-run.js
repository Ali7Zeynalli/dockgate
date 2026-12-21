// Servers > Updates > Update: installs updates on the chosen servers, one after another, and restarts them when the user
// chose so. The first error stops the queue - what broke one server must not break the next.
//
// Everything is kept in the database, so a run goes on after DockGate itself was restarted (an update of its own machine
// does that): the package manager works on the server by itself (os-update-script.js), DockGate only looks at it.
// A server passes these stages: waiting > starting > installing > checking > rebooting > verifying > done.
const crypto = require('crypto');
const { db, stmts } = require('./db');
const S = require('./os-update-script');
const U = require('./os-updates');
const P = require('./security/parse');
const hold = require('./automation-hold');

db.exec(`CREATE TABLE IF NOT EXISTS os_update_runs (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL, stop INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS os_update_items (
  run_id TEXT NOT NULL, server_id TEXT NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL, what TEXT NOT NULL, docker INTEGER NOT NULL,
  reboot TEXT NOT NULL, reboot_time TEXT, status TEXT NOT NULL, stage TEXT NOT NULL, step TEXT, started_at INTEGER, finished_at INTEGER, error TEXT,
  reboot_at INTEGER, reboot_sent INTEGER, data TEXT, log TEXT, log_bytes INTEGER DEFAULT 0, PRIMARY KEY (run_id, server_id)
)`);
db.prepare('INSERT OR IGNORE INTO notification_rules (event_type, description, cooldown_minutes, enabled, params) VALUES (?, ?, 0, 1, ?)').run('os_update_run', 'Server update finished or failed', '{}');
const q = {
  addRun: db.prepare("INSERT INTO os_update_runs (id, created_at, status) VALUES (?, ?, 'running')"),
  run: db.prepare('SELECT * FROM os_update_runs WHERE id = ?'),
  runs: db.prepare('SELECT * FROM os_update_runs ORDER BY created_at DESC, id LIMIT ?'),
  active: db.prepare("SELECT * FROM os_update_runs WHERE status = 'running' ORDER BY created_at"),
  endRun: db.prepare('UPDATE os_update_runs SET status = ?, finished_at = ? WHERE id = ?'),
  stop: db.prepare('UPDATE os_update_runs SET stop = 1 WHERE id = ?'),
  add: db.prepare("INSERT INTO os_update_items (run_id, server_id, name, position, what, docker, reboot, reboot_time, status, stage, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', 'waiting', '{}')"),
  items: db.prepare('SELECT * FROM os_update_items WHERE run_id = ? ORDER BY position'),
  item: db.prepare('SELECT * FROM os_update_items WHERE run_id = ? AND server_id = ?'),
  planned: db.prepare("SELECT * FROM os_update_items WHERE status = 'planned' ORDER BY reboot_at, position"),
  log: db.prepare("UPDATE os_update_items SET log = COALESCE(log, '') || ?, log_bytes = log_bytes + ? WHERE run_id = ? AND server_id = ?"),
  trimItems: db.prepare('DELETE FROM os_update_items WHERE run_id NOT IN (SELECT id FROM os_update_runs)'),
  trimRuns: db.prepare("DELETE FROM os_update_runs WHERE status != 'running' AND id NOT IN (SELECT id FROM os_update_runs ORDER BY created_at DESC LIMIT 50) AND id NOT IN (SELECT run_id FROM os_update_items WHERE status = 'planned')"),
};
const COLUMNS = new Set(['status', 'stage', 'step', 'started_at', 'finished_at', 'error', 'reboot_at', 'reboot_sent', 'data']);
/** Write some columns of an item, in the row and in the database. */
function save(it, set) {
  const keys = Object.keys(set); for (const k of keys) if (!COLUMNS.has(k)) throw new Error(`Unknown column ${k}`);
  db.prepare(`UPDATE os_update_items SET ${keys.map(k => `${k} = @${k}`).join(', ')} WHERE run_id = @run_id AND server_id = @server_id`).run({ ...set, run_id: it.run_id, server_id: it.server_id });
  Object.assign(it, set);
}
const dataOf = (it) => { try { return JSON.parse(it.data || '{}'); } catch (e) { return {}; } };
const patch = (it, more) => save(it, { data: JSON.stringify({ ...dataOf(it), ...more }) });
const note = (it, text) => patch(it, { notes: [...(dataOf(it).notes || []), text] });

const MIN = 60000;
// how often to look and how long to wait, in ms
const T = { poll: 2000, localPoll: 5000, bootPoll: 5000, containerPoll: 5000, containersFor: 4 * MIN, bootFor: 15 * MIN, lostFor: 15 * MIN, runFor: 3 * 60 * MIN, silentLooks: 5, late: 30 * MIN, callFor: 45000 };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const LOG_MAX = 1024 * 1024;

/** One command on the server; after a failure the kept connection is thrown away, as it may lead to a server that restarted. */
async function on(id, cmd) {
  try { return await U.execOn(id, cmd, T.callFor); }
  catch (e) { if (id !== 'local') { try { require('./ssh-pool').invalidate(id); } catch (e2) { console.warn('[os-updates]', e2.message); } } throw e; }
}
const facts = async (id) => S.parseFacts(await on(id, S.FACTS));

// ---------------------------------------------------------------- the stages
async function start(it) {
  save(it, { stage: 'starting', status: 'running', started_at: Date.now(), step: 'Connecting' });
  const f = await facts(it.server_id);
  patch(it, { before: { boot: f.boot, containers: f.containers } });
  if (it.what === 'none') return save(it, { stage: 'checking' });
  save(it, { stage: 'installing', step: 'Starting' }); // from here on a restart of DockGate looks for the run, it does not start it again
  S.parseStart(await on(it.server_id, S.startCommand(it.run_id, { mode: it.what, docker: !!it.docker }, { needUnit: it.server_id === 'local' })));
}

/** Look at the run on the server until it ended; the log is stored as it grows. */
async function install(it) {
  const began = Date.now(); let seen = Date.now(), silent = 0;
  for (;;) {
    let p;
    try { p = S.parsePoll(await on(it.server_id, S.pollCommand(it.run_id, it.log_bytes || 0))); seen = Date.now(); }
    catch (e) {
      if (Date.now() - seen > T.lostFor) throw new Error(`The server no longer answers (${e.message}). The update may still be running there; its log is in /var/lib/dockgate/updates/${it.run_id}`);
      save(it, { step: `No answer from the server, trying again - ${String(e.message).slice(0, 120)}` });
      await sleep(T.bootPoll); continue;
    }
    if (p.state === 'missing') throw new Error('The update was not started, or its folder on the server was removed');
    if (p.log.length) {
      const text = (it.log_bytes || 0) < LOG_MAX ? p.log.toString('utf8') : '';
      q.log.run(text, p.log.length, it.run_id, it.server_id); it.log_bytes = (it.log_bytes || 0) + p.log.length;
    }
    if (p.step && p.step !== it.step) save(it, { step: p.step });
    if (p.state === 'ended' && !p.more) {
      patch(it, { changes: p.changes, code: p.code });
      try { await on(it.server_id, S.cleanCommand(it.run_id)); } catch (e) { note(it, `The folder /var/lib/dockgate/updates/${it.run_id} could not be removed: ${e.message}`); }
      save(it, { stage: 'checking', ...(p.code ? { error: p.why || `The package manager ended with exit ${p.code}` } : {}) });
      return;
    }
    // systemd needs a moment to start it, so one silent look is no proof
    silent = p.state === 'silent' ? silent + 1 : 0;
    if (silent >= T.silentLooks) throw new Error('The update ended without a result: the server was restarted, or its process was killed');
    if (Date.now() - began > T.runFor) throw new Error(`Not finished after ${T.runFor / 60 / MIN} hours. It may still be running on the server; its log is in /var/lib/dockgate/updates/${it.run_id}`);
    if (!p.more) await sleep(it.server_id === 'local' ? T.localPoll : T.poll);
  }
}

/** The containers that ran before run again? Those without a restart policy are only named: Docker does not start them. */
async function containersBack(it) {
  const before = (dataOf(it).before || {}).containers; if (!before || !before.length) return;
  save(it, { step: 'Waiting for the containers' });
  const until = Date.now() + T.containersFor; let missing = before, why = '';
  for (;;) {
    try { const now = (await facts(it.server_id)).containers; why = now ? '' : 'Docker does not answer'; const have = new Set((now || []).map(c => c.name)); missing = before.filter(c => !have.has(c.name)); }
    catch (e) { why = e.message; }
    const must = missing.filter(c => c.restarts);
    if ((!must.length && !why) || Date.now() > until) {
      const left = missing.filter(c => !c.restarts).map(c => c.name);
      if (left.length && !why) note(it, `Not running any more: ${left.join(', ')} (no restart policy - start ${left.length === 1 ? 'it' : 'them'} by hand if needed)`);
      if (must.length || why) throw new Error(why ? `The containers could not be checked: ${why}` : `${must.length === 1 ? 'This container' : 'These containers'} did not start again: ${must.map(c => c.name).join(', ')}`);
      return;
    }
    await sleep(T.containerPoll);
  }
}

const stateOf = (id) => U.list().find(s => s.id === id) || {};
async function check(it) {
  save(it, { step: 'Checking what is left' });
  await U.checkServer(it.server_id);
  const s = stateOf(it.server_id);
  if (s.status !== 'ok') note(it, `The check after the update failed: ${s.error || 'no answer'}`);
  patch(it, { left: s.pending, rebootNeeded: !!s.reboot, rebootWhy: s.rebootWhy || [] });
  return s;
}

/** Restart the server and wait until it is back; after a restart of DockGate it only waits. */
async function reboot(it) {
  if (!it.reboot_sent) {
    const f = await facts(it.server_id); // what runs now: a planned reboot is hours after the update
    patch(it, { before: { boot: f.boot, containers: f.containers } });
    save(it, { stage: 'rebooting', status: 'running', step: 'Restarting the server', reboot_sent: Date.now() });
    S.parseStart(await on(it.server_id, S.rebootCommand({ needUnit: it.server_id === 'local' })));
  }
  const old = (dataOf(it).before || {}).boot, until = it.reboot_sent + T.bootFor;
  for (;;) {
    let boot = null; try { boot = (await facts(it.server_id)).boot; } catch (e) { /* down while it restarts: what this loop waits for */ }
    if (boot && boot !== old) break;
    if (Date.now() > until) throw new Error(boot ? `The server did not restart within ${Math.round(T.bootFor / MIN)} minutes` : `The server did not come back within ${Math.round(T.bootFor / MIN)} minutes after its reboot`);
    await sleep(T.bootPoll);
  }
  patch(it, { rebooted: true }); save(it, { stage: 'verifying' });
}

/** When the server's clock shows the chosen time. A time that came while the update still worked is not put off for a day. */
function rebootTime(it, clock) {
  const now = Date.now(), next = now + S.nextAt(clock, it.reboot_time) - clock.epoch * 1000, passed = next - 24 * 60 * MIN;
  return passed >= q.run.get(it.run_id).created_at && now - passed < T.late - MIN ? passed : next;
}

/** Take one server from the stage it is in to its end; throws the first error. */
async function carry(it) {
  if (it.stage === 'waiting' || it.stage === 'starting') await start(it);
  if (it.stage === 'installing') await install(it);
  if (it.stage === 'checking') {
    const failed = it.error, s = await check(it);
    if (failed) throw new Error(failed);
    const want = it.what === 'none' || s.reboot;
    if (it.reboot === 'at' && want) {
      const at = rebootTime(it, (await facts(it.server_id)).clock);
      await containersBack(it);
      return save(it, { status: 'planned', reboot_at: at, step: null, finished_at: Date.now() });
    }
    if (it.reboot === 'now' && want) await reboot(it); else save(it, { stage: 'verifying' });
  }
  if (it.stage === 'rebooting') await reboot(it);
  if (it.stage === 'verifying') {
    await containersBack(it);
    if (dataOf(it).rebooted) await check(it);
    save(it, { stage: 'done', status: 'done', step: null, finished_at: Date.now() });
  }
}
async function attempt(it) {
  try { await carry(it); return true; }
  catch (e) { save(it, { status: 'failed', step: null, error: String(e.message || e).slice(0, 600), finished_at: Date.now() }); return false; }
}

// ---------------------------------------------------------------- the queue
let working = null; // promise of the run in work
function work(id) {
  working = (async () => {
    let status = 'done';
    for (const it of q.items.all(id)) {
      if (!['waiting', 'running'].includes(it.status)) { if (it.status === 'failed') status = 'failed'; continue; }
      const stop = !!(q.run.get(id) || {}).stop;
      if (it.status === 'waiting' && (stop || status === 'failed')) {
        save(it, { status: 'skipped', finished_at: Date.now(), error: status === 'failed' ? 'Not started: the server before it failed' : 'Not started: you stopped the run' });
        if (status === 'done') status = 'stopped';
        continue;
      }
      if (!(await attempt(it))) status = 'failed';
    }
    q.endRun.run(status, Date.now(), id); q.trimRuns.run(); q.trimItems.run();
    await tell(q.items.all(id), { done: 'Servers updated', stopped: 'Server update stopped', failed: 'Server update failed' }[status], status !== 'failed');
  })().catch(e => console.error('[os-updates] run', id, e)).finally(() => { working = null; });
  return working;
}
const busyWith = () => q.active.all()[0] || null;

/** Check the choices and start. items: [{ serverId, what: 'security' | 'all' | 'none', docker, reboot: 'no' | 'now' | 'at', time }] */
function startRun(items) {
  if (!Array.isArray(items) || !items.length) throw P.httpError(400, 'Choose at least one server');
  const servers = new Map(U.list().map(s => [s.id, s])), ids = new Set();
  const clean = items.map((x) => {
    const s = servers.get(x && x.serverId); if (!s) throw P.httpError(400, `Unknown server: ${x && x.serverId}`);
    if (ids.has(s.id)) throw P.httpError(400, `${s.name} is chosen twice`); ids.add(s.id);
    const { what, reboot, time } = x;
    if (![...S.MODES, 'none'].includes(what)) throw P.httpError(400, `${s.name}: choose security updates or everything`);
    if (!['no', 'now', 'at'].includes(reboot)) throw P.httpError(400, `${s.name}: choose what happens with a reboot`);
    if (reboot === 'at' && !S.TIME_RE.test(String(time || ''))) throw P.httpError(400, `${s.name}: the reboot time must be HH:MM (24-hour), e.g. 04:00`);
    if (what === 'none' && reboot === 'no') throw P.httpError(400, `${s.name}: nothing to do`);
    if (what !== 'none' && s.status !== 'ok') throw P.httpError(400, `${s.name}: check it first - DockGate does not know what it would install`);
    if (what === 'security' && s.security == null) throw P.httpError(400, `${s.name}: this system does not say which updates are security updates - choose everything`);
    const job = s.id === 'local' ? null : require('./security/runner').runningFor(s.id) || require('./provision/provision-runner').runningJobFor(s.id);
    if (job) throw P.httpError(409, `${s.name}: ${job.title ? `"${job.title}"` : 'Setup'} is still running on this server - wait for it to finish`);
    return { s, what, docker: x.docker === true, reboot, time: reboot === 'at' ? time : null };
  }).sort((a, b) => (a.s.id === 'local') - (b.s.id === 'local')); // DockGate's own machine last: its update can restart DockGate
  if (busyWith()) throw P.httpError(409, 'An update is running already - wait until it is finished');
  const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  db.transaction(() => {
    q.addRun.run(id, Date.now());
    clean.forEach((c, i) => q.add.run(id, c.s.id, c.s.name, i, c.what, c.docker ? 1 : 0, c.reboot, c.time));
    for (const c of clean) for (const p of q.planned.all()) if (p.server_id === c.s.id) dropPlan(p, 'Replaced by a newer update'); // one plan per server
  })();
  work(id);
  return id;
}
function stopRun(id) { const r = q.run.get(id); if (!r || r.status !== 'running') throw P.httpError(404, 'This run is not running'); q.stop.run(id); }

// ---------------------------------------------------------------- planned reboots
function dropPlan(it, why) { note(it, why); save(it, { status: 'done', stage: 'done', reboot_at: null }); }
function cancelPlan(serverId) {
  const l = q.planned.all().filter(x => x.server_id === serverId); if (!l.length) throw P.httpError(404, 'No reboot is planned for this server');
  for (const it of l) dropPlan(it, 'The planned reboot was cancelled');
}
let rebooting = null;
/** Every 30 s: the planned reboots whose time has come, one after another; one that fails keeps the others from starting. */
function tick() {
  if (rebooting) return rebooting;
  const now = Date.now(), due = q.planned.all().filter(it => it.reboot_at <= now);
  if (!due.length || working) return Promise.resolve();
  rebooting = (async () => {
    let failed = null; const told = [];
    for (const it of due) {
      if (q.item.get(it.run_id, it.server_id).status !== 'planned') continue; // cancelled meanwhile
      if (hold.allPaused()) { dropPlan(it, 'Not rebooted: this plan came in with a backup'); continue; }
      if (now - it.reboot_at > T.late) dropPlan(it, 'Not rebooted: the planned time was over by more than 30 minutes - DockGate was not running, or another update was still working');
      else if (failed) dropPlan(it, `Not rebooted: ${failed} did not come through its reboot`);
      else {
        save(it, { reboot_at: null, status: 'running', stage: 'rebooting', reboot_sent: null });
        if (it.what !== 'none' && !(await check(it)).reboot && stateOf(it.server_id).status === 'ok') dropPlan(it, 'No reboot was needed any more at the planned time');
        else if (!(await attempt(it))) failed = it.name;
      }
      told.push(q.item.get(it.run_id, it.server_id));
    }
    if (told.length) await tell(told, failed ? 'Planned reboot failed' : 'Planned reboot', !failed);
  })().catch(e => console.error('[os-updates] planned reboot', e)).finally(() => { rebooting = null; });
  return rebooting;
}

// ---------------------------------------------------------------- report
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function sentence(it) {
  const d = dataOf(it), out = [];
  if (it.status === 'failed') return `${it.name}: failed - ${it.error}`;
  if (it.status === 'skipped') return `${it.name}: not started`;
  if (it.what !== 'none') out.push((d.changes || []).length ? `${plural(d.changes.length, 'package')} updated` : 'nothing to update');
  if (d.rebooted) out.push('rebooted, containers checked'); else if (it.status === 'planned') out.push(`reboot at ${it.reboot_time} by its clock${it.what === 'none' ? '' : ', if still needed'}`); else if (d.rebootNeeded) out.push('a reboot is still needed');
  return `${it.name}: ${[...out, ...(d.notes || [])].join(', ') || 'done'}`;
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
async function tell(items, subject, good) {
  const HM = require('./notifications/health-monitor'), l = items.filter(it => HM.notificationsOn(it.server_id)).map(sentence);
  if (!l.length) return;
  await HM.deliver('os_update_run', { id: 'os-updates', name: 'Servers' }, subject, `${good ? '🟢' : '🔴'} ${subject}\n${l.join('\n')}\nSee Servers > Updates.`,
    `<ul>${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul><p>See DockGate > Servers > Updates.</p>`, { always: true, retry: true });
}

function itemView(it, open) {
  if (!open(it.server_id)) return { serverId: it.server_id, name: it.name, status: 'locked' };
  const d = dataOf(it);
  return { serverId: it.server_id, name: it.name, what: it.what, docker: !!it.docker, reboot: it.reboot, time: it.reboot_time, status: it.status, stage: it.stage, step: it.step, startedAt: it.started_at, finishedAt: it.finished_at,
    error: it.error, rebootAt: it.reboot_at, changes: d.changes || [], left: d.left == null ? null : d.left, rebootNeeded: !!d.rebootNeeded, rebootWhy: d.rebootWhy || [], rebooted: !!d.rebooted, notes: d.notes || [] };
}
const view = (r, open) => ({ id: r.id, createdAt: r.created_at, finishedAt: r.finished_at, status: r.status, stopping: r.status === 'running' && !!r.stop, items: q.items.all(r.id).map(it => itemView(it, open)) });
function getRun(id, open) { const r = q.run.get(id); if (!r) throw P.httpError(404, 'This run is no longer kept'); return view(r, open); }
/** The last runs, without their package lists. */
const history = (open) => q.runs.all(50).map(r => { const v = view(r, open); return { ...v, items: v.items.map(({ changes, ...i }) => (changes ? { ...i, changed: changes.length } : i)) }; });
function getLog(id, serverId) { const it = q.item.get(id, serverId); if (!it) throw P.httpError(404, 'No log'); return it.log || ''; }
const activeRun = (open) => { const r = busyWith(); return r ? view(r, open) : null; };
/** server id -> time of its planned reboot */
const plans = () => Object.fromEntries(q.planned.all().map(it => [it.server_id, it.reboot_at]));

// ---------------------------------------------------------------- start and end
/** DockGate started: go on with what was in work. A run that came in with a restored backup is not this DockGate's. */
function resume() {
  const foreign = hold.allPaused();
  for (const r of q.active.all()) {
    if (foreign) {
      for (const it of q.items.all(r.id)) if (['waiting', 'running'].includes(it.status)) save(it, { status: 'failed', step: null, finished_at: Date.now(), error: 'Not followed: this run came in with a backup' });
      q.endRun.run('failed', Date.now(), r.id);
    } else if (!working) { work(r.id); }
  }
  // a planned reboot that was in work when DockGate stopped belongs to a finished run
  if (!foreign && !working) {
    const left = db.prepare("SELECT i.* FROM os_update_items i JOIN os_update_runs r ON r.id = i.run_id WHERE i.status = 'running' AND r.status != 'running'").all();
    if (left.length) rebooting = (async () => { for (const it of left) await attempt(it); await tell(left, left.some(i => i.status === 'failed') ? 'Planned reboot failed' : 'Planned reboot', left.every(i => i.status !== 'failed')); })()
      .catch(e => console.error('[os-updates] planned reboot', e)).finally(() => { rebooting = null; });
  }
}
let timer = null;
function startTimer() { if (timer) return; resume(); timer = setInterval(tick, 30000); if (timer.unref) timer.unref(); }
/** Resolves when nothing is in work (tests). */
async function idle() { while (working || rebooting) await (working || rebooting); }
/** A server was removed from DockGate: its planned reboot goes with it. */
function forget(id) { for (const it of q.planned.all()) if (it.server_id === id) dropPlan(it, 'The server was removed from DockGate'); }

module.exports = { startRun, stopRun, cancelPlan, tick, resume, start: startTimer, idle, forget, getRun, history, getLog, activeRun, plans, _t: T };
