// A deploy recipe and the stacks DockGate knows: "docker compose up" runs under the stack's own name and compose file,
// and "Update from Git and start the project" updates the checkout through the engine of Update from Git, then starts
// every stack of the repository. Real Git repositories; the docker commands are recorded, not run.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-recipe-project-'));

const { test, after } = require('node:test');
const assert = require('node:assert');
const { execSync } = require('node:child_process');
const { db } = require('../../server/db');
const TK = require('../../server/tasks');
const R = require('../../server/task-recipes');
const compose = require('../../server/routes/compose');
const { COMPOSE_DIR, writeDeployMeta } = require('../../server/routes/compose-shared');

const ups = []; let failUps = 0; // docker commands; how many of the next ones fail
const realShell = TK.runShell;
TK.runShell = async (job, cmd, opts) => {
  if (!/docker compose/.test(cmd)) return realShell(job, cmd, opts);
  ups.push({ cmd, env: (opts.env || []).map(e => e.key) });
  if (failUps > 0) { failUps--; return 1; }
  return 0;
};
const sh = (cwd, cmd) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const AS = '-c user.name=t -c user.email=t@t';
const tmp = [];
const mk = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); tmp.push(d); return d; };
after(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });
async function finished(id) { for (let i = 0; i < 400; i++) { const l = TK.runLog(id); if (l.status !== 'running') return l; await new Promise(r => setTimeout(r, 25)); } throw new Error('the run did not end'); }
const gitRecord = (name) => JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, name, '.dockgate-git.json'), 'utf8'));
const updates = (name) => db.prepare('SELECT * FROM git_updates WHERE project = ? ORDER BY id').all(name);

/** A repository with three stacks (two files at the top, one in db/) deployed on this host as <name>, -prod and -db. */
function shop(name) {
  const bare = path.join(mk('dg-bare-'), 'r.git'), src = mk('dg-src-');
  sh(os.tmpdir(), `git init -q --bare ${bare}`);
  fs.mkdirSync(path.join(src, 'db'));
  for (const f of ['docker-compose.yml', 'docker-compose.prod.yml', 'db/docker-compose.yml']) fs.writeFileSync(path.join(src, f), 'services: {}\n');
  fs.writeFileSync(path.join(src, 'app.conf'), 'a=1\n');
  sh(src, `git init -q && git add . && git ${AS} commit -qm one && git branch -M main && git push -q ${bare} main`);
  const dir = path.join(COMPOSE_DIR, name);
  fs.mkdirSync(COMPOSE_DIR, { recursive: true });
  sh(COMPOSE_DIR, `git clone -q -b main ${bare} ${dir}`);
  const stacks = [{ name: `${name}-db`, composeFile: 'db/docker-compose.yml' }, { name, composeFile: 'docker-compose.yml' }, { name: `${name}-prod`, composeFile: 'docker-compose.prod.yml' }];
  for (const s of stacks) writeDeployMeta(s.name, { mode: 'local', serverId: 'local', workingDir: path.join(dir, path.dirname(s.composeFile)), composeFile: path.basename(s.composeFile), source: 'git' });
  const one = sh(dir, 'git rev-parse HEAD');
  fs.writeFileSync(path.join(dir, '.dockgate-git.json'), JSON.stringify({ repoUrl: `file://${bare}`, branch: 'main', serverId: 'local', deployMode: 'local', localDir: dir, deployedCommit: one, secret: 'k3y', composeFile: 'db/docker-compose.yml', plan: { createNets: [], stacks } }));
  const push = (text) => { fs.writeFileSync(path.join(src, 'docker-compose.yml'), `services: {} # ${text}\n`); sh(src, `git add . && git ${AS} commit -qm ${text} && git push -q ${bare} main`); return sh(src, 'git rev-parse HEAD'); };
  return { name, dir, one, push, head: () => sh(dir, 'git rev-parse HEAD') };
}
const quiet = { notify: { fail: false } };
const DEPLOY = { steps: [{ type: 'project_deploy' }], onFail: [{ type: 'project_back' }], settings: quiet };
async function runRecipe(dir, body, opts = { trigger: 'webhook:github' }) {
  ups.length = 0;
  const rec = R.save('local', dir, { name: 'Deploy', ...body });
  try { const r = await R.run(rec.id, opts); return await finished(r.id); } finally { R.remove(rec.id); }
}

test('docker compose up in the folder of a stack runs under the name of that stack, not the name of the folder', async () => {
  const p = shop('named');
  const l = await runRecipe(path.join(p.dir, 'db'), { steps: [{ type: 'compose_up' }], settings: quiet });
  assert.equal(l.status, 'ok', l.text);
  assert.equal(ups.length, 1);
  assert.match(ups[0].cmd, /docker compose -p 'named-db' -f 'docker-compose\.yml' up -d/);
});

test('docker compose up in a folder with two stacks starts each with its own compose file', async () => {
  const p = shop('twofiles');
  await runRecipe(p.dir, { steps: [{ type: 'compose_up', pull: true }], settings: quiet });
  const all = ups.map(u => u.cmd).join('\n');
  assert.match(all, /-p 'twofiles' -f 'docker-compose\.yml' pull/);
  assert.match(all, /-p 'twofiles' -f 'docker-compose\.yml' up -d/); assert.match(all, /-p 'twofiles-prod' -f 'docker-compose\.prod\.yml' up -d/);
  assert.ok(!/twofiles-db/.test(all), 'the stack of another folder is left alone');
});

test('containers started under the folder name by an earlier version: the copy that runs is kept, with a word about it', async () => {
  const p = shop('legacy'), dbDir = path.join(p.dir, 'db'), realExec = TK.exec;
  let there = [];
  TK.exec = async (s, cmd) => (/docker ps/.test(cmd) ? { code: 0, stdout: there.map(n => `${n}\n`).join(''), stderr: '' } : realExec(s, cmd));
  try {
    const up = { steps: [{ type: 'compose_up' }], settings: quiet };
    there = ['db'];
    let l = await runRecipe(dbDir, up);
    assert.match(ups[0].cmd, /-p 'db' -f/, 'its volumes may hold the data in use: not replaced by an empty legacy-db');
    assert.match(l.text, /runs as "db"/);
    there = ['db', 'legacy-db'];
    l = await runRecipe(dbDir, up);
    assert.match(ups[0].cmd, /-p 'legacy-db' -f/); assert.match(l.text, /second copy/);
    there = ['legacy-db'];
    l = await runRecipe(dbDir, up);
    assert.match(ups[0].cmd, /-p 'legacy-db' -f/); assert.ok(!/copy|runs as/.test(l.text), l.text);
  } finally { TK.exec = realExec; }
});

test('docker compose up in a folder DockGate does not know stays as it was', async () => {
  const d = mk('dg-plain-');
  await runRecipe(d, { steps: [{ type: 'compose_up', build: false }], settings: quiet });
  assert.deepEqual(ups.map(u => u.cmd), ['docker compose up -d --remove-orphans']);
});

test('Update from Git and start the project: the new commit, then every stack in its own folder - from any folder of the project', async () => {
  const p = shop('whole');
  for (const where of [p.dir, path.join(p.dir, 'db')]) {
    const to = p.push(`v${where.length}`);
    const l = await runRecipe(where, DEPLOY);
    assert.equal(l.status, 'ok', l.text);
    assert.equal(p.head(), to);
    assert.deepEqual(ups.map(u => (/-p '([^']+)' -f '([^']+)' up -d/.exec(u.cmd) || []).slice(1)), [['whole-db', 'docker-compose.yml'], ['whole', 'docker-compose.yml'], ['whole-prod', 'docker-compose.prod.yml']]);
    assert.ok(ups[0].cmd.includes(`cd '${path.join(p.dir, 'db')}'`) && ups[1].cmd.includes(`cd '${p.dir}'`), ups.map(u => u.cmd).join('\n'));
    assert.equal(gitRecord('whole').deployedCommit, to);
    const u = updates('whole').pop();
    assert.deepEqual([u.source, u.result, u.deploy, u.to_commit], ['recipe', 'done', 'done', to]);
  }
});

test('it fails: back at the commit before, every stack started again, changes made by hand stay', async () => {
  const p = shop('backs');
  fs.writeFileSync(path.join(p.dir, 'app.conf'), 'a=2 # by hand\n');
  const to = p.push('bad');
  failUps = 1; // the first stack of the new version does not start
  const l = await runRecipe(p.dir, DEPLOY);
  assert.equal(l.status, 'failed');
  assert.equal(p.head(), p.one, 'back at the commit before');
  assert.equal(fs.readFileSync(path.join(p.dir, 'app.conf'), 'utf8'), 'a=2 # by hand\n');
  assert.equal(ups.length, 4, 'one that failed, then the three of the version before');
  assert.equal(gitRecord('backs').deployedCommit, p.one);
  const rows = updates('backs').map(u => [u.mode, u.from_commit, u.to_commit, u.deploy]);
  assert.deepEqual(rows, [['pull', p.one, to, 'failed'], ['back', to, p.one, 'done']]);
});

test('the update itself is refused: nothing is restarted, the recovery leaves the project as it is', async () => {
  const p = shop('refused');
  fs.writeFileSync(path.join(p.dir, 'docker-compose.yml'), 'services: {} # changed here\n');
  p.push('other');
  const l = await runRecipe(p.dir, DEPLOY);
  assert.equal(l.status, 'failed'); assert.equal(ups.length, 0, ups.map(u => u.cmd).join('\n'));
  assert.equal(p.head(), p.one);
  assert.match(l.text, /stays as it is/);
});

test('a folder without a project of DockGate, and a recovery step without its deploy step, say so', async () => {
  const d = mk('dg-none-');
  const l = await runRecipe(d, { steps: [{ type: 'project_deploy' }], settings: quiet });
  assert.equal(l.status, 'failed'); assert.match(l.text, /no project .*from Git/i);
  assert.throws(() => R.save('local', d, { name: 'x', steps: [{ type: 'compose_up' }], onFail: [{ type: 'project_back' }] }), /needs the step/);
  assert.throws(() => R.save('local', d, { name: 'x', steps: [{ type: 'project_deploy' }, { type: 'project_back' }] }), /recovery step/);
});

test('who ran it: a deploy by hand is in the Git history with the name, as Update from Git', async () => {
  const p = shop('byhand'); p.push('two');
  const l = await runRecipe(p.dir, DEPLOY, { trigger: 'manual', by: '203.0.113.7', user: 'ali' });
  assert.equal(l.status, 'ok', l.text);
  const u = updates('byhand').pop();
  assert.deepEqual([u.source, u.user, u.source_ip], ['button', 'ali', '203.0.113.7']);
});

test('the project of a folder: its name, its top folder and its stacks', () => {
  const p = shop('asked');
  const want = { name: 'asked', dir: p.dir, stacks: ['asked-db', 'asked', 'asked-prod'] };
  assert.deepEqual(compose._projectIn('local', p.dir), want);
  assert.deepEqual(compose._projectIn('local', path.join(p.dir, 'db')), want);
  assert.equal(compose._projectIn('local', '/nowhere/at/all'), null);
});
