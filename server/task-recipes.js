// Deploy > Tasks > Recipes: a deploy as steps - git pull, a task of the folder, any command, docker compose up,
// checks (a URL answers, a container is healthy), a wait - then, when a step fails, the recovery steps (back to
// the commit before the pull, a rollback task, ...). One run covers one or more servers (one after another; stops
// at the first that fails unless told to go on). Triggers: Run, a schedule, a webhook (task-hooks.js), CI.
//   list / get / save / remove      the recipes of a folder
//   run(id, { trigger, by, git })   a run in the background -> { id }; git = { sha, branch, message, author } from a push
//     While the recipe runs, a push / CI call (or mode 'queue' | 'replace') waits as THE next run: one place per
//     recipe, a newer push takes it (the older one is marked skipped on its commit). It starts when the run ends.
//     A webhook or schedule with a commit the project runs already starts nothing -> { same, message }.
//   checkNew(id)                    a schedule "only when there is a new commit": ask the repository, then run or not
const { db, stmts } = require('./db');
const T = require('./task-parse');
const TK = require('./tasks');
const remoteExec = require('./remote-compose');
const secrets = require('./auth/secrets');
const { logAction } = require('./audit');
const shq = remoteExec.shq;

db.exec(`CREATE TABLE IF NOT EXISTS task_recipes (id INTEGER PRIMARY KEY AUTOINCREMENT, server_id TEXT NOT NULL, dir TEXT NOT NULL, name TEXT NOT NULL,
  steps TEXT NOT NULL, on_fail TEXT, settings TEXT, schedule TEXT, last_sched INTEGER, hook_id TEXT UNIQUE, hook_secret TEXT, hook_branch TEXT,
  status_token TEXT, created_at INTEGER, updated_at INTEGER)`);
const rule = db.prepare('INSERT OR IGNORE INTO notification_rules (event_type, description, cooldown_minutes, enabled, params) VALUES (?, ?, 0, 1, ?)');
rule.run('deploy_failed', 'Deploy failed', '{}');
rule.run('deploy_ok', 'Deploy finished', '{}');

const q = {
  list: db.prepare('SELECT * FROM task_recipes WHERE server_id = ? AND dir = ? ORDER BY name'),
  all: db.prepare('SELECT * FROM task_recipes'),
  get: db.prepare('SELECT * FROM task_recipes WHERE id = ?'),
  byHook: db.prepare('SELECT * FROM task_recipes WHERE hook_id = ?'),
  ins: db.prepare(`INSERT INTO task_recipes (server_id, dir, name, steps, on_fail, settings, schedule, hook_branch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  upd: db.prepare('UPDATE task_recipes SET name = ?, steps = ?, on_fail = ?, settings = ?, schedule = ?, hook_branch = ?, updated_at = ? WHERE id = ?'),
  del: db.prepare('DELETE FROM task_recipes WHERE id = ?'),
  sched: db.prepare('UPDATE task_recipes SET last_sched = ? WHERE id = ?'),
  hook: db.prepare('UPDATE task_recipes SET hook_id = ?, hook_secret = ? WHERE id = ?'),
  token: db.prepare('UPDATE task_recipes SET status_token = ? WHERE id = ?'),
};
const err = (msg, statusCode = 400, extra) => Object.assign(new Error(msg), { statusCode }, extra || {});

// ---------- steps ----------
const KINDS = {
  git_pull: { label: 'Git pull', fields: ['branch'] },
  task: { label: 'A task of the folder', fields: ['source', 'name', 'vars', 'args'] },
  command: { label: 'Command', fields: ['cmd'] },
  compose_up: { label: 'docker compose up', fields: ['build', 'pull'] },
  check_url: { label: 'Check a URL', fields: ['url', 'status', 'contains', 'tries', 'every'] },
  container_healthy: { label: 'Wait until a container is healthy', fields: ['container', 'timeout'] },
  wait: { label: 'Wait', fields: ['seconds'] },
  git_back: { label: 'Back to the commit before the pull', fields: [] },
  // a project DockGate deployed from Git, as a whole: routes/compose.js does the Git part (the same as Update from Git)
  project_deploy: { label: 'Update from Git and start the project', fields: [] },
  project_back: { label: 'Back to the version before, and start the project', fields: [] },
};
const RECOVERY_ONLY = ['git_back', 'project_back'];
const URL_RE = /^https?:\/\/[^\s'"`]+$/;
const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
function checkStep(s, i, where) {
  const n = `${where} step ${i + 1}`;
  if (!s || !KINDS[s.type]) throw err(`${n}: unknown kind`);
  if (s.type === 'task') { try { T.command({ source: s.source, name: s.name, params: s.params }, { vars: s.vars, args: s.args }); } catch (e) { throw err(`${n}: ${e.message}`); } }
  if (s.type === 'command' && !String(s.cmd || '').trim()) throw err(`${n}: a command is needed`);
  if (s.type === 'check_url' && !URL_RE.test(String(s.url || ''))) throw err(`${n}: an http(s) URL is needed`);
  if (s.type === 'container_healthy' && !CONTAINER_RE.test(String(s.container || ''))) throw err(`${n}: a container name is needed`);
  if (s.type === 'git_pull' && s.branch && !/^[\w./-]{1,200}$/.test(s.branch)) throw err(`${n}: bad branch name`);
  if (RECOVERY_ONLY.includes(s.type) && where !== 'Recovery') throw err(`${n}: "${KINDS[s.type].label}" is a recovery step`);
  return { ...s, runAs: s.runAs === 'root' ? 'root' : 'user' };
}
/** docker compose of one stack DockGate knows, under its own name and file (see _stacksIn in routes/compose.js). */
const stackCompose = (s) => `docker compose -p ${shq(s.name)} -f ${shq(s.file)}`;
/** The shell line that starts one stack of a project in its folder, the way Update from Git does. */
const stackUp = (s) => `cd ${shq(s.dir)} && ${stackCompose(s)} up -d --build --force-recreate${(s.services || []).map(x => ` ${shq(x)}`).join('')}`;
/**
 * The shell line of a step. ctx.before: the commit before git pull; ctx.stacks: the stacks of the folder. The steps of a
 * whole project (project_deploy, project_back) have none: projectStep below does them.
 */
function stepShell(s, ctx) {
  switch (s.type) {
    case 'git_pull': return s.branch ? `git fetch --prune origin ${shq(s.branch)} && git checkout ${shq(s.branch)} && git pull --ff-only origin ${shq(s.branch)}` : 'git pull --ff-only';
    case 'task': return T.command({ source: s.source, name: s.name, params: s.params, pm: s.pm, inventory: s.inventory }, { vars: s.vars, args: s.args });
    case 'command': return String(s.cmd);
    case 'compose_up': return (ctx.stacks && ctx.stacks.length ? ctx.stacks.map(stackCompose) : ['docker compose'])
      .map(dc => `${s.pull ? `${dc} pull && ` : ''}${dc} up -d --remove-orphans${s.build !== false ? ' --build' : ''}`).join(' && ');
    case 'check_url': {
      const tries = Math.max(1, Math.min(120, Number(s.tries) || 10)), every = Math.max(1, Math.min(60, Number(s.every) || 3));
      const st = String(s.status || '200-399'); const [lo, hi] = st.includes('-') ? st.split('-').map(Number) : [Number(st), Number(st)];
      return `for i in $(seq 1 ${tries}); do out=$(curl -sk --max-time 10 -w '\\n%{http_code}' ${shq(s.url)} 2>/dev/null); code=$(printf '%s' "$out" | tail -n1); `
        + `if [ "$code" -ge ${lo || 200} ] 2>/dev/null && [ "$code" -le ${hi || 399} ]${s.contains ? ` && printf '%s' "$out" | grep -qF ${shq(s.contains)}` : ''}; then echo "✓ ${String(s.url).replace(/["`$\\]/g, '')} answered $code"; exit 0; fi; `
        + `echo "... try $i: $code"; sleep ${every}; done; echo "✗ no good answer from the URL"; exit 1`;
    }
    case 'container_healthy': {
      const t = Math.max(5, Math.min(1800, Number(s.timeout) || 120));
      return `end=$(( $(date +%s) + ${t} )); while :; do st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' ${shq(s.container)} 2>/dev/null); `
        + `case "$st" in healthy|running) echo "✓ ${s.container} is $st"; exit 0;; unhealthy|exited|dead) echo "✗ ${s.container} is $st"; exit 1;; esac; [ $(date +%s) -ge $end ] && { echo "✗ ${s.container} is still \${st:-missing} after ${t} s"; exit 1; }; sleep 3; done`;
    }
    case 'wait': return `sleep ${Math.max(1, Math.min(3600, Number(s.seconds) || 10))}`;
    case 'git_back': return ctx.before ? `git reset --hard ${shq(ctx.before)} && echo "Back at ${ctx.before.slice(0, 10)}"` : 'echo "No commit to go back to (no git pull ran)"; exit 1';
    default: throw err('Unknown step');
  }
}
const describe = (s) => {
  switch (s.type) {
    case 'git_pull': return `git pull${s.branch ? ` (${s.branch})` : ''}`;
    case 'task': return `${s.source} ${s.name}`;
    case 'command': return String(s.cmd).split('\n')[0].slice(0, 80);
    case 'compose_up': return `docker compose up${s.build !== false ? ' --build' : ''}`;
    case 'check_url': return `check ${s.url}`;
    case 'container_healthy': return `${s.container} healthy`;
    case 'wait': return `wait ${s.seconds || 10} s`;
    case 'git_back': return 'back to the commit before the pull';
    case 'project_deploy': return 'update the project from Git and start it';
    case 'project_back': return 'back to the version before, and start it';
    default: return s.type;
  }
};

// ---------- storage ----------
const row = (r) => r && ({
  id: r.id, serverId: r.server_id, dir: r.dir, name: r.name, steps: JSON.parse(r.steps), onFail: JSON.parse(r.on_fail || '[]'), settings: JSON.parse(r.settings || '{}'),
  schedule: r.schedule || null, lastSched: r.last_sched, hook: r.hook_id ? { id: r.hook_id, branch: r.hook_branch || null } : null, hookBranch: r.hook_branch || null, hasStatusToken: !!r.status_token,
});
function list(serverId, dir) { const s = TK.server(serverId); return q.list.all(s.id, TK.okDir(dir)).map(row).map(x => { const p = pending.get(x.id); return { ...x, running: running.has(x.id) ? running.get(x.id) : null, waiting: p ? { trigger: p.trigger, what: short(p.git, p.trigger), since: p.queuedAt } : null }; }); }
function get(id) { const r = row(q.get.get(Number(id))); if (!r) throw err('Recipe not found', 404); return r; }
function save(serverId, dir, body, id = null) {
  const s = TK.server(serverId); const d = TK.okDir(dir);
  const name = String(body.name || '').trim().slice(0, 80); if (!name) throw err('A name is needed');
  const steps = (body.steps || []).map((x, i) => checkStep(x, i, 'Deploy')); if (!steps.length) throw err('Add at least one step');
  if (steps.length > 40) throw err('At most 40 steps');
  const onFail = (body.onFail || []).map((x, i) => checkStep(x, i, 'Recovery'));
  if (onFail.some(x => x.type === 'project_back') && !steps.some(x => x.type === 'project_deploy')) throw err(`Recovery: "${KINDS.project_back.label}" needs the step "${KINDS.project_deploy.label}"`);
  const servers = [...new Set((body.settings && body.settings.servers && body.settings.servers.length ? body.settings.servers : [s.id]).map(String))];
  servers.forEach(x => TK.server(x));
  const settings = { servers, continueServers: !!(body.settings && body.settings.continueServers), notify: { fail: body.settings?.notify?.fail !== false, ok: !!body.settings?.notify?.ok }, timeoutMin: Math.max(1, Math.min(720, Number(body.settings?.timeoutMin) || 60)), runAs: body.settings?.runAs === 'root' ? 'root' : 'user' };
  if (body.settings?.onlyNew) {
    if (!steps.some(x => x.type === 'project_deploy')) throw err(`"Only when there is a new commit" needs the step "${KINDS.project_deploy.label}"`);
    settings.onlyNew = true;
  }
  let schedule = body.schedule ? String(body.schedule).trim() : null;
  if (schedule) { try { require('./cron-parse').parseSchedule(schedule); } catch (e) { throw err(`Schedule: ${e.message}`); } }
  const branch = body.hookBranch ? String(body.hookBranch).trim().slice(0, 200) : null;
  const now = Date.now();
  if (id) { const cur = get(id); if (cur.serverId !== s.id || cur.dir !== d) throw err('Recipe not found', 404); q.upd.run(name, JSON.stringify(steps), JSON.stringify(onFail), JSON.stringify(settings), schedule, branch, now, cur.id); return get(cur.id); }
  return get(q.ins.run(s.id, d, name, JSON.stringify(steps), JSON.stringify(onFail), JSON.stringify(settings), schedule, branch, now, now).lastInsertRowid);
}
function remove(id) { const r = get(id); q.del.run(r.id); pending.delete(r.id); checks.delete(r.id); return { ok: true }; }

// ---------- running ----------
const running = new Map(); // recipe id -> run id
const pending = new Map(); // recipe id -> the options of the run that waits (one place: the newest push wins)
const lastSha = new Map(); // recipe id -> { sha, at } of the last run started for a commit
const short = (g, trigger) => (g && g.sha ? `${g.branch || ''} ${String(g.sha).slice(0, 10)}${g.author ? ` (${g.author})` : ''}`.trim() : trigger === 'manual' ? 'a deploy by hand' : trigger || 'a run');
function enqueue(r, opts, curId) {
  const old = pending.get(r.id);
  if (old && old.status) old.status('skipped', `DockGate: ${r.name} - a newer push replaced this one`).catch(() => {});
  pending.set(r.id, { ...opts, mode: undefined, req: null, queuedAt: Date.now() });
  if (opts.status) opts.status('pending', `DockGate: ${r.name} waits for the running deploy`).catch(() => {});
  const cur = TK.jobs.get(curId);
  if (cur && cur.status === 'running') TK.append(cur, `\n⏳ Queued ${old ? '(replaces the one that waited) ' : ''}- ${opts.trigger}: ${short(opts.git, opts.trigger)} - starts when this run ends\n`);
  return { queued: true, id: curId, replaced: !!old };
}
/** Start the run that waits, when nothing runs in the recipe's folders any more. Called when a run ends and on each tick. */
function drain(id) {
  const p = pending.get(id); if (!p) return;
  pending.delete(id);
  run(id, p).catch((e) => { if (e.code === 'BUSY') pending.set(id, p); /* still busy: the next tick tries again */ else if (p.status) p.status('failure', `DockGate: ${e.message}`.slice(0, 140)).catch(() => {}); });
}
function sameCommitRecently(id, sha, ms = 120000) { const l = lastSha.get(Number(id)); return !!(sha && l && l.sha === sha && Date.now() - l.at < ms); }
async function run(id, opts = {}) {
  const { trigger = 'manual', by = null, user = null, git = null, status = null, req = null, mode = null } = opts;
  const r = get(id);
  const queueable = mode === 'queue' || mode === 'replace' || /^(webhook:|ci$)/.test(trigger);
  if (running.has(r.id)) {
    const curId = running.get(r.id); const j = TK.jobs.get(curId);
    if (j && j.status === 'running') {
      if (!queueable) throw err(`This recipe is running (run ${curId})`, 409, { code: 'BUSY', run: curId });
      const out = enqueue(r, { trigger, by, user, git, status }, curId);
      if (mode === 'replace') TK.cancel(curId).catch(() => {});
      return out;
    }
  }
  // a stack put back by hand (Go back / Undo in Update from Git) is held: a webhook, CI or schedule leaves it where it is
  if (/^(webhook:|ci$|schedule)/.test(trigger)) {
    const hold = require('./automation-hold'); // came in with a backup and is not turned on yet
    if (hold.recipePaused(r.id)) return { held: true, message: hold.MESSAGE };
    let held = null;
    try { held = require('./routes/compose')._holdForDir(r.serverId, r.dir); } catch (e) { console.warn('[recipes]', `the hold of ${r.dir} was not read: ${e.message}`); }
    if (held) {
      logAction({ server: r.serverId, resourceType: 'task', resourceName: r.dir, action: 'recipe_held', details: { recipe: r.name, trigger, project: held.project } });
      return { held: true, message: held.message };
    }
  }
  // the same commit again (a second webhook, a schedule after a push), or a push to a branch the project does not follow
  if (/^(webhook:|schedule)/.test(trigger) && git && git.sha && r.steps.some(x => x.type === 'project_deploy')) {
    const why = r.settings.servers.map(sid => require('./routes/compose')._projectHas(sid, r.dir, git));
    if (why.every(Boolean)) {
      if (status) status('success', `DockGate: ${r.name} - ${why[0]}`.slice(0, 140)).catch((e) => console.warn('[recipes]', `commit status not sent: ${e.message}`));
      return { same: true, message: why[0] };
    }
  }
  const main = TK.server(r.serverId);
  for (const sid of r.settings.servers) { const k = `${sid}|${r.dir}`; const j = TK.locks.has(k) && TK.jobs.get(TK.locks.get(k)); if (j && j.status === 'running') { if (queueable) { if (status) status('pending', `DockGate: ${r.name} waits for a task in the folder`).catch(() => {}); pending.set(r.id, { trigger, by, git, status, queuedAt: Date.now() }); return { queued: true, id: j.id }; } throw err(`Something runs in ${r.dir} on ${sid} already`, 409, { code: 'BUSY', run: j.id }); } }
  const job = TK.openRun(main, r.dir, { kind: 'recipe', name: r.name, trigger, by, meta: { recipe: r.id, servers: r.settings.servers, git } });
  Object.assign(job, { by, user }); // who started it (address, name): a project's Git history names them
  running.set(r.id, job.id);
  if (git && git.sha) lastSha.set(r.id, { sha: git.sha, at: Date.now() });
  r.settings.servers.forEach(sid => TK.locks.set(`${sid}|${r.dir}`, job.id));
  if (req) logAction({ req, server: main.id, resourceType: 'task', resourceName: r.dir, action: 'recipe_run', details: { recipe: r.name, trigger } });
  (async () => {
    const results = []; let ok = true;
    if (status) await status('pending', `DockGate: ${r.name} is running`).catch((e) => TK.append(job, `(commit status not sent: ${e.message})\n`));
    const t0 = Date.now();
    if (git && git.sha) TK.append(job, `Triggered by ${trigger}${git.author ? ` - ${git.author}` : ''}: ${git.branch || ''} ${String(git.sha).slice(0, 10)}${git.message ? ` “${String(git.message).split('\n')[0].slice(0, 120)}”` : ''}\n`);
    for (const sid of r.settings.servers) {
      if (job.cancelled) break;
      let s; try { s = TK.server(sid); } catch (e) { TK.append(job, `\n✗ server ${sid}: ${e.message}\n`); ok = false; results.push({ server: sid, ok: false }); if (!r.settings.continueServers) break; continue; }
      job.server = s; // the steps run on this server
      if (r.settings.servers.length > 1) TK.append(job, `\n━━━━ ${s.host || s.id} ━━━━\n`);
      const res = await runOn(job, r, s).catch((e) => { TK.append(job, `\n✗ ${e.message}\n`); return { ok: false }; }); // never let a run take the server down
      results.push({ server: sid, ok: res.ok, failedAt: res.failedAt });
      if (!res.ok) { ok = false; if (!r.settings.continueServers) { const rest = r.settings.servers.slice(r.settings.servers.indexOf(sid) + 1); if (rest.length) TK.append(job, `\nStopped: not deployed to ${rest.join(', ')}\n`); break; } }
    }
    job.server = main; job.meta.results = results;
    r.settings.servers.forEach(sid => { if (TK.locks.get(`${sid}|${r.dir}`) === job.id) TK.locks.delete(`${sid}|${r.dir}`); });
    running.delete(r.id);
    const status2 = job.cancelled ? (job.timedOut ? 'timeout' : 'cancelled') : ok ? 'ok' : 'failed';
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    TK.append(job, `\n${status2 === 'ok' ? '✓ Deployed' : status2 === 'cancelled' ? '■ Cancelled' : status2 === 'timeout' ? '⏱ Stopped (time limit)' : '✗ Deploy failed'}, ${secs} s\n`);
    TK.closeRun(job, status2, ok ? 0 : 1);
    if (ok && trigger !== 'schedule') checks.delete(r.id); // what the last look for a new commit said is out of date
    if ([...r.steps, ...r.onFail].some(x => x.type === 'compose_up' || x.type === 'project_deploy')) { // -> the stack's deploy history (Compose)
      try { require('./routes/compose')._recipeDeployed({ serverId: main.id, dir: r.dir, by: trigger === 'manual' ? user : /^(webhook:|ci$)/.test(trigger) ? (git && git.author) || null : null, ok, error: ok ? null : `recipe ${r.name}: ${status2}${job.meta.wentBack ? ` - went back to ${job.meta.wentBack.slice(0, 7)}, which runs now` : ''}`, recipe: r.name, trigger, runId: job.id, startedAt: t0, commit: job.meta.project ? job.meta.headAfter : (git && git.sha) || job.meta.headAfter || null, project: job.meta.project || null }); } catch (e) { /* history is optional */ }
    }
    if (status) await status(ok ? 'success' : 'failure', `DockGate: ${r.name} ${ok ? 'deployed' : 'failed'} in ${secs} s`).catch(() => {});
    logAction({ server: main.id, resourceType: 'task', resourceName: projectName(r.dir), action: 'deploy', details: { recipe: r.name, status: status2 } }); // keeps Uptime quiet a little longer
    notify(r, job, status2, secs).catch(() => {});
    if (pending.has(r.id)) setImmediate(() => drain(r.id));
  })();
  return { id: job.id };
}
const projectName = (dir) => String(dir).split('/').filter(Boolean).pop();

/**
 * Before 2.93.165 a recipe's docker compose up gave no name, so a stack whose name is not its folder's ran as a second
 * Compose project named after the folder. Where only that copy has containers it is the one in use, with its volumes:
 * it is kept under that name. Where both have containers the stack's own is started. Both are said in the log.
 */
async function runningNames(job, s, dir, stacks, root) {
  const old = projectName(dir).toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const i = stacks.findIndex(x => /^(docker-)?compose\.ya?ml$/.test(x.file)); // the only file Compose finds by itself
  if (i < 0 || !old || stacks.some(x => x.name === old)) return stacks;
  const q1 = await TK.exec(s, `${root && !s.local ? 'sudo -n ' : ''}docker ps -a --filter ${shq(`label=com.docker.compose.project.working_dir=${dir}`)} --format '{{.Label "com.docker.compose.project"}}'`);
  const there = new Set(String((q1 && q1.stdout) || '').split('\n').map(x => x.trim()).filter(Boolean));
  if (!there.has(old)) return stacks;
  const own = stacks[i].name;
  if (there.has(own)) {
    TK.append(job, `⚠ A second copy named "${old}" has containers from this folder: an earlier run started them under the folder's name. ${own} is the stack in DockGate. Look at what is in the copy before you remove it (docker compose -p ${old} down).\n`);
    return stacks;
  }
  TK.append(job, `⚠ This stack is "${own}" in DockGate, but it runs as "${old}" (the folder's name), with the volumes of that name. It is kept as it runs.\n`);
  return stacks.map((x, k) => (k === i ? { ...x, name: old } : x));
}

async function runOn(job, r, s) {
  // the folder's env as set on the recipe's server, for every server; a server's own values for that folder win
  const own = s.id === r.serverId ? [] : TK.envValues(s.id, r.dir);
  const env = TK.mergeEnv(await TK.envFileVars(s, r.dir, r.serverId, job), [...TK.envValues(r.serverId, r.dir).filter(e => !own.some(o => o.key === e.key)), ...own]); // env files of the folder, then DockGate's values
  const compose = require('./routes/compose');
  const ctx = {};
  const gitCred = await TK.gitCredFor(s, r.dir);
  logAction({ server: s.id, resourceType: 'task', resourceName: projectName(r.dir), action: 'deploy', details: { recipe: r.name } }); // Uptime: busy, no false alarms
  const shell = (cmd, st, cred = null) => TK.runShell(job, cmd, { runAs: st.runAs === 'root' || r.settings.runAs === 'root' ? 'root' : 'user', env, timeoutMin: r.settings.timeoutMin, gitCred: cred });
  /** The steps of a whole project: Git by the engine of Update from Git, each stack's start as a command of this run. */
  const projectStep = async (st) => {
    const log = (m) => TK.append(job, String(m)), manual = job.trigger === 'manual';
    const how = { serverId: s.id, source: manual ? 'button' : 'recipe', user: manual ? job.user : null, ip: manual ? job.by : null, log,
      run: (stack) => { if (job.cancelled) return 1; const cmd = stackUp(stack); log(`\n[${stack.name}] ${cmd}\n`); return shell(cmd, st); } };
    if (st.type === 'project_deploy') {
      ctx.project = await compose._projectDeploy({ ...how, dir: r.dir });
      ctx.before = ctx.project.before;
      Object.assign(job.meta, { project: ctx.project.project, headAfter: ctx.project.after });
      return ctx.project.code;
    }
    if (!ctx.project) { log('The update from Git did not happen: the project stays as it is\n'); return 0; }
    const back = await compose._projectBack({ ...how, ...ctx.project });
    if (back === 0 && ctx.project.before !== ctx.project.after) job.meta.wentBack = ctx.project.before;
    return back;
  };
  const exec1 = async (st, i, label) => {
    TK.append(job, `\n▶ ${label} ${i + 1}. ${describe(st)}\n`);
    if (st.type === 'project_deploy' || st.type === 'project_back') {
      let code; try { code = await projectStep(st); } catch (e) { TK.append(job, `✗ ${e.message}\n`); code = 1; }
      if (code !== 0) TK.append(job, `✗ step ${i + 1} failed (exit ${code})\n`);
      return code;
    }
    if (st.type === 'compose_up') ctx.stacks = await runningNames(job, s, r.dir, compose._stacksIn(s.id, r.dir), st.runAs === 'root' || r.settings.runAs === 'root');
    let cmd; try { cmd = stepShell(st, ctx); } catch (e) { TK.append(job, `✗ ${e.message}\n`); return 1; }
    if (st.type === 'git_pull') { const b = await TK.exec(s, `cd ${shq(r.dir)} && git rev-parse HEAD`); ctx.before = String(b.stdout).trim().split('\n').pop() || null; }
    // every git of every step - Git pull, a task, a command - gets the access token DockGate keeps for this checkout
    // (Phase 4 review C1, second review I-e): tasks.runShell gives it through a 0600 file of the run
    const code = await shell(cmd, st, gitCred);
    if (st.type === 'git_pull' && code === 0) { const a = await TK.exec(s, `cd ${shq(r.dir)} && git log -1 --format='%h %s'`); TK.append(job, `   now at ${String(a.stdout).trim()}${ctx.before ? ` (was ${ctx.before.slice(0, 7)})` : ''}\n`); try { const h = await TK.exec(s, `cd ${shq(r.dir)} && git rev-parse HEAD`); job.meta.headAfter = String(h.stdout).trim().split('\n').pop() || null; } catch (e) { /* only for the history */ } }
    if (code !== 0) TK.append(job, `✗ step ${i + 1} failed (exit ${code})\n`);
    return code;
  };
  for (let i = 0; i < r.steps.length; i++) {
    if (job.cancelled) return { ok: false, failedAt: i };
    const code = await exec1(r.steps[i], i, 'Step');
    if (code !== 0) {
      if (r.onFail.length && !job.cancelled) {
        TK.append(job, `\n↺ Recovering (${r.onFail.length} step${r.onFail.length > 1 ? 's' : ''})\n`);
        for (let k = 0; k < r.onFail.length; k++) await exec1(r.onFail[k], k, 'Recovery');
      }
      return { ok: false, failedAt: i };
    }
  }
  return { ok: true };
}

async function notify(r, job, status, secs) {
  if (status === 'ok' && !r.settings.notify.ok) return;
  if (status !== 'ok' && !r.settings.notify.fail) return;
  const HM = require('./notifications/health-monitor');
  const tail = TK.runLog(job.id).text.split('\n').filter(Boolean).slice(-12).join('\n');
  const type = status === 'ok' ? 'deploy_ok' : 'deploy_failed';
  const subject = status === 'ok' ? `Deployed - ${r.name}` : `Deploy failed - ${r.name}`;
  const text = `${status === 'ok' ? '🟢' : '🔴'} ${subject}\n${r.dir} on ${r.settings.servers.join(', ')}, ${secs} s, run ${job.id}\n${status === 'ok' ? '' : tail}`;
  const esc = (x) => String(x).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  await HM.deliver(type, { id: `recipe:${r.id}`, name: r.name }, subject, text, `<p><b>${esc(subject)}</b><br>${esc(r.dir)}, ${secs} s, run ${job.id}</p>${status === 'ok' ? '' : `<pre>${esc(tail)}</pre>`}`, { always: true, retry: true });
}

// ---------- webhook / CI token ----------
const crypto = require('crypto');
/** Make (or make new) the recipe's hook id and secret. The secret is shown to the admin to paste into the provider. */
function enableHook(id) { const r = get(id); const hid = crypto.randomBytes(12).toString('hex'); const sec = crypto.randomBytes(24).toString('base64url'); q.hook.run(hid, secrets.encrypt(sec), r.id); return { hookId: hid, secret: sec }; }
function disableHook(id) { const r = get(id); q.hook.run(null, null, r.id); return { ok: true }; }
function hookSecret(id) { const x = q.get.get(Number(id)); if (!x || !x.hook_id) throw err('No webhook for this recipe', 404); return { hookId: x.hook_id, secret: secrets.decrypt(x.hook_secret) }; }
function setStatusToken(id, token) { const r = get(id); q.token.run(token ? secrets.encrypt(String(token).trim()) : null, r.id); return { ok: true }; }
function hookTarget(hookId) { const x = q.byHook.get(String(hookId)); if (!x) return null; return { recipe: row(x), secret: secrets.decrypt(x.hook_secret), statusToken: x.status_token ? secrets.decrypt(x.status_token) : null }; }

// ---------- schedule ----------
function offsetMin(tz, at = Date.now()) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(at)).map(x => [x.type, x.value]));
    return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - at) / 60000);
  } catch (e) { return 0; }
}
const checks = new Map(); // recipe id -> { at, state, sha, message, run } of the last check for a new commit
const checking = new Set();
const lastCheck = (id) => checks.get(Number(id)) || null;
/**
 * A schedule "only when there is a new commit": asks the repository of the project on each of the recipe's servers,
 * and runs the recipe when one has a commit to deploy. state: started (run) | same | held | failed_before (this commit
 * failed here: only a newer one or a deploy by hand) | refused (the copy has changes of its own) | busy | error.
 */
async function checkNew(id) {
  const r = get(id), before = lastCheck(r.id);
  if (checking.has(r.id) || running.has(r.id)) return { state: 'busy' };
  checking.add(r.id);
  let out;
  try {
    const seen = [];
    for (const sid of r.settings.servers) seen.push(await require('./routes/compose')._projectNews(sid, r.dir));
    const fresh = seen.find(x => x.state === 'new');
    if (!fresh) out = seen.find(x => x.state !== 'same') || seen[0];
    else {
      const x = await run(r.id, { trigger: 'schedule', by: 'schedule', git: { sha: fresh.sha, branch: fresh.branch } });
      out = x.id ? { state: 'started', sha: fresh.sha, run: x.id } : { state: x.held ? 'held' : 'same', sha: fresh.sha, message: x.message };
    }
  } catch (e) { out = { state: e.code === 'BUSY' || e.statusCode === 409 ? 'busy' : 'error', message: e.message }; }
  finally { checking.delete(r.id); }
  checks.set(r.id, { at: Date.now(), ...out });
  // once, not at every check until somebody has put it right
  if (out.state === 'error' && !(before && before.state === 'error') && r.settings.notify.fail) notifyCheck(r, out.message).catch((e) => console.warn('[recipes]', `alert not sent: ${e.message}`));
  return out;
}
async function notifyCheck(r, message) {
  const subject = `Looking for a new commit failed - ${r.name}`, esc = (x) => String(x).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  await require('./notifications/health-monitor').deliver('deploy_failed', { id: `recipe:${r.id}`, name: r.name }, subject, `🔴 ${subject}\n${r.dir}\n${message}`, `<p><b>${esc(subject)}</b><br>${esc(r.dir)}</p><pre>${esc(message)}</pre>`, { always: true, retry: true });
}
let timer = null;
function tick(now = Date.now()) {
  for (const id of [...pending.keys()]) { if (!running.has(id)) drain(id); else if (Date.now() - pending.get(id).queuedAt > 6 * 3600000) pending.delete(id); }
  const C = require('./cron-parse');
  const tz = require('./schedules').timezone();
  for (const x of q.all.all()) {
    if (!x.schedule || require('./automation-hold').recipePaused(x.id)) continue;
    try {
      const from = x.last_sched || x.updated_at || x.created_at || now;
      const next = C.nextRuns(x.schedule, from, offsetMin(tz, now), 1)[0];
      if (next && next <= now) { q.sched.run(now, x.id); 
        if (running.has(x.id)) continue;
        if (row(x).settings.onlyNew) checkNew(x.id).catch((e) => console.warn('[recipes]', `the check of recipe ${x.id} failed: ${e.message}`));
        else run(x.id, { trigger: 'schedule', by: 'schedule' }).catch(() => {});
      }
    } catch (e) { /* a bad schedule waits for an edit */ }
  }
}
function start() { if (!timer) { timer = setInterval(() => { try { tick(); } catch (e) {} }, 30000); if (timer.unref) timer.unref(); } }
function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { KINDS, list, get, save, remove, run, tick, checkNew, lastCheck, pending, sameCommitRecently, start, stop, stepShell, describe, offsetMin, running, enableHook, disableHook, hookSecret, setStatusToken, hookTarget };
