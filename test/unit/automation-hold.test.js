// After a backup came in, DockGate does nothing on its own until the user turns it on (Settings > Backup).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { db, stmts } = require('../../server/db');
const hold = require('../../server/automation-hold');
const S = require('../../server/schedules');
const R = require('../../server/task-recipes');
const control = require('../../server/agent/control');
require('../../server/compose-scale');

const schedule = (enabled = 1) => db.prepare('INSERT INTO schedules (name, kind, server_id, params, freq, at, enabled, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)')
  .run('Nightly', 'prune', 'gone-server', '{"images":true}', 'daily', '03:00', enabled, enabled ? 1 : null).lastInsertRowid;
const recipe = () => db.prepare("INSERT INTO task_recipes (server_id, dir, name, steps, settings, schedule, created_at, updated_at) VALUES ('local', ?, 'Deploy', '[]', '{\"servers\":[\"local\"]}', '* * * * *', 1, 1)").run(`/srv/${Math.random()}`).lastInsertRowid;

beforeEach(() => { stmts.setSetting.run('automation_paused', ''); db.exec('DELETE FROM schedules; DELETE FROM task_recipes; DELETE FROM compose_scaling;'); });

test('everything paused: no schedule and no recipe starts; turned on, the missed times are not run at once', () => {
  const s = schedule(), r = recipe();
  hold.pauseAll();
  S.tick(); R.tick(Date.now());
  assert.equal(S.isRunning(s), false);
  assert.equal(db.prepare('SELECT last_sched FROM task_recipes WHERE id = ?').get(r).last_sched, null);
  assert.equal(hold.list().all, true);
  hold.release('all');
  assert.equal(hold.allPaused(), false);
  assert.ok(S.q.get.get(s).next_run_at > Date.now(), 'the next time, not the missed one');
  assert.ok(db.prepare('SELECT last_sched FROM task_recipes WHERE id = ?').get(r).last_sched > 1);
});

test('only what came in waits: each item is turned on by itself', async () => {
  const s = schedule(0), mine = recipe(), came = recipe();
  hold.add([{ kind: 'schedule', id: s, serverId: 'web', label: 'Nightly' }, { kind: 'recipe', id: came, serverId: 'local', label: 'Deploy' }]);
  assert.equal(hold.recipePaused(mine), false);
  assert.equal(hold.recipePaused(came), true);
  const out = await R.run(came, { trigger: 'webhook:github' });
  assert.equal(out.held, true); assert.match(out.message, /Settings > Backup/);
  assert.deepEqual(hold.list().items.map(i => i.label), ['Nightly', 'Deploy']);
  hold.release(hold.list().items[0].key);
  assert.equal(S.q.get.get(s).enabled, 1);
  assert.deepEqual(hold.list().items.map(i => i.label), ['Deploy']);
  hold.release('all');
  assert.deepEqual(hold.list(), { all: false, since: null, items: [] });
  assert.throws(() => hold.release('recipe:local:99'), /turned on already/);
});

test('a schedule turned on on its own page is no longer listed', () => {
  const s = schedule(0);
  hold.add([{ kind: 'schedule', id: s, serverId: 'web', label: 'Nightly' }]);
  S.q.setEnabled.run(1, 5, s);
  assert.deepEqual(hold.list().items, []);
});

test('the list names the server the way the user knows it, not only by its ID', () => {
  db.prepare("INSERT OR REPLACE INTO servers (id, type, name) VALUES ('web-2', 'ssh', 'Web of A')").run();
  const s = schedule(0), t = schedule(0);
  hold.add([{ kind: 'schedule', id: s, serverId: 'web-2', label: 'One' }, { kind: 'schedule', id: t, serverId: 'local', label: 'Two' }]);
  assert.deepEqual(hold.list().items.map(i => i.server), ['Web of A', 'local']);
});

test('a paused project: its scaling rules are not run here and not sent to the agent', async () => {
  const add = db.prepare('INSERT INTO compose_scaling (server_id, project, service, replicas, updated_at) VALUES (?, ?, ?, ?, 1)');
  add.run('web', 'shop', 'app', 2); add.run('web', 'mine', 'app', 3);
  hold.add([{ kind: 'project', id: 'shop', serverId: 'web', label: 'shop' }]);
  assert.deepEqual(Object.keys(control.buildRules('web').projects), ['mine']);
  assert.equal(hold.projectPaused('web', 'shop'), true);
  assert.equal(hold.projectPaused('local', 'shop'), false);
  require('../../server/agent/keys').createKeyPair('web');
  assert.equal(await control.pushRules('web'), null);
});
