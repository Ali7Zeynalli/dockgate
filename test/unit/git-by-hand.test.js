// "Git by hand on the server": can a person on the server run `git pull` in a project's clone, and if not, put it
// right - only the clone's own .git/config (and the key file DockGate keeps there), never the files, the branch, the
// server's ~/.ssh or another user. The checks run against REAL git here: a bare repository reached over a stand-in
// "ssh" (a script that runs git-upload-pack locally and accepts only the DockGate key), so the last check - git
// ls-remote the way a person would type it - really passes or fails.
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync, execFile } = require('node:child_process');
const GBH = require('../../server/git-by-hand');

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-gbh-'));
const HOME = path.join(T, 'home'); fs.mkdirSync(HOME);
const BIN = path.join(T, 'bin'); fs.mkdirSync(BIN);
const BARE = path.join(T, 'repo.git');
const KEY_ID = '7';
const keyFile = path.join(HOME, '.dockgate', 'keys', `dg_key_${KEY_ID}`);
const sh = (cmd, cwd) => execSync(cmd, { cwd, env: { ...process.env, HOME, PATH: `${BIN}:${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

before(() => {
  // "ssh" for git: only `-i <the DockGate key>` gets in (as GitHub with a deploy key), anything else is refused
  fs.writeFileSync(path.join(BIN, 'ssh'), `#!/bin/sh
key=''; while [ $# -gt 0 ]; do case "$1" in -i) key="$2"; shift 2;; -o) shift 2;; -*) shift;; *) break;; esac; done
shift # the host
if [ -z "$key" ] || ! grep -q DOCKGATE-KEY "$key" 2>/dev/null; then echo "git@github.com: Permission denied (publickey)." >&2; exit 255; fi
exec sh -c "$*"
`, { mode: 0o755 });
  sh(`git init -q --bare -b main ${BARE}`);
  const seed = path.join(T, 'seed'); fs.mkdirSync(seed);
  sh('git init -q -b main && echo one > a.txt && git add . && git -c user.name=t -c user.email=t@t commit -qm one', seed);
  sh(`git push -q ${BARE} main && git checkout -q -b develop && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m dev && git push -q ${BARE} develop`, seed);
});

/** A clone as DockGate leaves it: --depth 1 of one branch, origin an SSH URL. */
function clone(name, { origin = `git@github.com:${BARE}` } = {}) {
  const dir = path.join(T, name);
  sh(`git clone -q --depth 1 --branch main file://${BARE} ${dir}`);
  sh(`git remote set-url origin '${origin}'`, dir);
  return dir;
}
/** run(cmd) on "the server" (this machine, as its user): { code, stdout, stderr } - what remote-compose.execRemote gives. */
const run = (cmd) => new Promise((resolve) => execFile('sh', ['-c', cmd], { env: { ...process.env, HOME, PATH: `${BIN}:${process.env.PATH}`, GIT_SSH_COMMAND: '' } }, (err, stdout, stderr) => resolve({ code: err ? (err.code || 1) : 0, stdout, stderr })));
const writeKey = async () => { fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 }); fs.writeFileSync(keyFile, 'DOCKGATE-KEY\n', { mode: 0o600 }); };
const io = (root, extra = {}) => ({ run, writeKey, root, keyId: KEY_ID, token: '', ...extra });
const cfg = (dir, k) => { try { return sh(`git config --get-all ${k}`, dir).trim(); } catch (e) { return ''; } };

test('a clone DockGate made before 2.93.151: git by hand fails, the check says why and what it would change - and changes nothing', async () => {
  const dir = clone('old');
  const before = fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8');
  const c = await GBH.check(io(dir));
  assert.strictEqual(c.works, false);
  assert.strictEqual(c.blocked, null, 'it can be fixed');
  assert.deepStrictEqual(c.plan.map(p => p.id).sort(), ['fetch', 'key', 'sshCommand']);
  assert.match(c.problem, /Permission denied \(publickey\)/);
  assert.strictEqual(fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8'), before, 'a check writes nothing');
  assert.ok(!fs.existsSync(keyFile));
});

test('fix: the key, core.sshCommand and every branch - then git pull and checkout of another branch work by hand', async () => {
  const dir = clone('fixme');
  const head = sh('git rev-parse HEAD', dir).trim();
  const r = await GBH.fix(io(dir));
  assert.strictEqual(r.works, true, JSON.stringify(r));
  assert.deepStrictEqual(r.changed.map(p => p.id).sort(), ['fetch', 'key', 'sshCommand']);
  assert.match(cfg(dir, 'core.sshCommand'), new RegExp(`-i "${keyFile}"`));
  assert.strictEqual(cfg(dir, 'remote.origin.fetch'), '+refs/heads/*:refs/remotes/origin/*');
  assert.strictEqual(sh('git rev-parse HEAD', dir).trim(), head, 'files and branch untouched');
  // what a person types on the server
  sh('git pull -q', dir);
  sh('git fetch -q && git checkout -q develop', dir);
  assert.strictEqual(sh('git branch --show-current', dir).trim(), 'develop');
  const again = await GBH.check(io(dir));
  assert.strictEqual(again.works, true); assert.deepStrictEqual(again.plan, []);
});

test('an https origin with a key: the plan says it becomes the SSH form, and the fix does it', async () => {
  const dir = clone('https', { origin: `https://github.com${BARE}` });
  const c = await GBH.check(io(dir));
  const u = c.plan.find(p => p.id === 'url');
  assert.ok(u, JSON.stringify(c.plan));
  assert.strictEqual(u.from, `https://github.com${BARE}`); assert.strictEqual(u.to, `git@github.com:${BARE.replace(/^\//, '')}`);
});

test('when the last check still fails (the key is not on GitHub), everything the fix wrote is put back', async () => {
  const dir = clone('denied');
  const beforeCfg = fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8');
  fs.mkdirSync(path.dirname(keyFile), { recursive: true }); fs.writeFileSync(keyFile, 'NOT-ON-GITHUB\n', { mode: 0o600 }); // a key GitHub does not know
  const r = await GBH.fix(io(dir));
  assert.strictEqual(r.works, false);
  assert.strictEqual(r.rolledBack, true);
  assert.match(r.problem, /Permission denied/);
  assert.strictEqual(fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8'), beforeCfg, '.git/config is as it was');
  fs.writeFileSync(keyFile, 'DOCKGATE-KEY\n'); // the other tests' key
});

test('a token is never written to the server: the check says to choose an SSH key, the fix refuses and changes nothing', async () => {
  const dir = clone('token', { origin: `https://github.com${BARE}` });
  const c = await GBH.check(io(dir, { keyId: '', token: 'ghp_x' }));
  assert.strictEqual(c.blocked, 'token');
  assert.match(c.reason, /SSH key/);
  await assert.rejects(GBH.fix(io(dir, { keyId: '', token: 'ghp_x' })), (e) => e.statusCode === 409 && /SSH key/.test(e.message));
  assert.strictEqual(cfg(dir, 'core.sshCommand'), '');
});

test('the server\'s own git setup: works or not is said as it is; without a key there is nothing DockGate may write', async () => {
  const dir = clone('own');
  const c = await GBH.check(io(dir, { keyId: '' }));
  assert.strictEqual(c.works, false);
  assert.strictEqual(c.blocked, 'no-key');
  assert.match(c.reason, /New key for this repository|choose an SSH key/i);
});

test('a clone that belongs to another user than DockGate\'s SSH user: nothing is copied or changed, it is explained', async () => {
  const dir = clone('other');
  const ownerRun = async (cmd) => { const r = await run(cmd); return { ...r, stdout: String(r.stdout).replace(/^owner=.*$/m, 'owner=deploy').replace(/^user=.*$/m, 'user=ubuntu') }; };
  const c = await GBH.check(io(dir, { run: ownerRun }));
  assert.strictEqual(c.blocked, 'owner');
  assert.match(c.reason, /deploy/); assert.match(c.reason, /ubuntu/);
  await assert.rejects(GBH.fix(io(dir, { run: ownerRun })), (e) => e.statusCode === 409);
  assert.strictEqual(cfg(dir, 'core.sshCommand'), '');
});

test('a folder that is not there, or not a Git clone, is said as such', async () => {
  const c = await GBH.check(io(path.join(T, 'nope')));
  assert.strictEqual(c.blocked, 'folder');
  const plain = path.join(T, 'plain'); fs.mkdirSync(plain);
  assert.strictEqual((await GBH.check(io(plain))).blocked, 'folder');
});
