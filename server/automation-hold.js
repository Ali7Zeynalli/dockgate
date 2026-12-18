'use strict';
/**
 * What waits after a backup came in (Settings > Backup): DockGate does nothing on its own until the user turns it on,
 * because the DockGate the backup was made on may still be running and would do the same work a second time.
 * After a restore everything waits (all); after an import only what came in with it (items). Kept in one setting.
 * item: { kind: 'schedule' | 'recipe' | 'project' | 'cert' | 'autoscale', id, serverId, label } - one key per item.
 */
const { db, stmts } = require('./db');

const SETTING = 'automation_paused';
const KINDS = ['schedule', 'recipe', 'project', 'cert', 'autoscale'];
const MESSAGE = 'Paused after a backup was brought in: turn it on in Settings > Backup';

function read() {
  const row = stmts.getSetting.get(SETTING);
  if (!row || !row.value) return { all: false, since: null, items: [] };
  const v = JSON.parse(row.value); // written only here: a broken value must be seen, not read as "nothing is paused"
  return { all: !!v.all, since: v.since || null, items: Array.isArray(v.items) ? v.items : [] };
}
const write = (v) => stmts.setSetting.run(SETTING, v.all || v.items.length ? JSON.stringify(v) : '');
const keyOf = (i) => `${i.kind}:${i.serverId || ''}:${i.id}`;
const has = (kind, id, serverId) => { const v = read(); return v.all || v.items.some(i => i.kind === kind && String(i.id) === String(id) && (serverId === undefined || i.serverId === serverId)); };

const allPaused = () => read().all;
const recipePaused = (id) => has('recipe', id);
const projectPaused = (serverId, project) => has('project', project, serverId || 'local');
/** Does anything that came in wait on this server? Its agent then keeps the rules it has. */
const serverPaused = (serverId) => { const v = read(); return v.all || v.items.some(i => i.kind === 'project' && i.serverId === serverId); };

function pauseAll() { write({ ...read(), all: true, since: Date.now() }); }
function add(items) {
  const v = read(), have = new Set(v.items.map(keyOf));
  for (const i of items) { if (!KINDS.includes(i.kind)) throw new Error(`Unknown kind ${i.kind}`); if (!have.has(keyOf(i))) { v.items.push(i); have.add(keyOf(i)); } }
  write({ ...v, since: v.since || Date.now() });
}
/** What still waits: an item turned on or deleted on its own page is no longer listed. */
function list() {
  const v = read();
  const off = {
    schedule: (i) => { const r = db.prepare('SELECT enabled FROM schedules WHERE id = ?').get(i.id); return r && !r.enabled; },
    recipe: (i) => !!db.prepare('SELECT 1 FROM task_recipes WHERE id = ?').get(i.id),
    cert: (i) => { const r = db.prepare('SELECT auto FROM proxy_certs WHERE id = ?').get(i.id); return r && !r.auto; },
    autoscale: (i) => { const [c, s] = String(i.id).split('|'); const r = db.prepare('SELECT enabled FROM swarm_autoscale WHERE cluster_id = ? AND service_id = ?').get(c, s); return r && !r.enabled; },
    project: (i) => !!stmts.listProjects.all().find(p => p.server_id === i.serverId && p.name === i.id) || !!db.prepare('SELECT 1 FROM compose_scaling WHERE server_id = ? AND project = ?').get(i.serverId, i.id),
  };
  return { all: v.all, since: v.since, items: v.items.filter(i => off[i.kind](i)).map(i => ({ ...i, key: keyOf(i), server: (stmts.getServer.get(i.serverId || '') || {}).name || i.serverId || '' })) };
}
/** Turn on what waits: 'all' (everything), or one item by its key. */
function release(key) {
  const v = read();
  const chosen = key === 'all' ? v.items : v.items.filter(i => keyOf(i) === key);
  if (key !== 'all' && !chosen.length) throw Object.assign(new Error('This is turned on already'), { statusCode: 404 });
  db.transaction(() => {
    for (const i of chosen) {
      if (i.kind === 'schedule') {
        const S = require('./schedules'); const s = S.q.get.get(i.id);
        if (s) S.q.setEnabled.run(1, S.nextRun({ ...s, enabled: 1 }), s.id);
      } else if (i.kind === 'cert') db.prepare('UPDATE proxy_certs SET auto = 1 WHERE id = ?').run(i.id);
      else if (i.kind === 'autoscale') db.prepare('UPDATE swarm_autoscale SET enabled = 1 WHERE cluster_id = ? AND service_id = ?').run(...String(i.id).split('|'));
      // a recipe whose time passed while it waited runs at its next time, not at once
      else if (i.kind === 'recipe') db.prepare('UPDATE task_recipes SET last_sched = ? WHERE id = ?').run(Date.now(), i.id);
    }
    if (key === 'all' && v.all) {
      db.prepare('UPDATE task_recipes SET last_sched = ?').run(Date.now());
      const S = require('./schedules');
      for (const s of S.q.all.all()) if (s.enabled) S.q.setNext.run(S.nextRun(s), s.id);
    }
    write(key === 'all' ? { all: false, since: null, items: [] } : { ...v, items: v.items.filter(i => !chosen.includes(i)) });
  })();
  return list();
}

module.exports = { MESSAGE, allPaused, recipePaused, projectPaused, serverPaused, pauseAll, add, list, release };
