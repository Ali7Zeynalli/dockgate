// "Git by hand on the server": can a person who logs in to the server run `git pull` in a project's clone - and if
// not, put that right. Only for a project kept ON an SSH server (its clone and .git are there).
//
// What it may change, and nothing else: the clone's own .git/config (core.sshCommand -> the key DockGate keeps on
// the server, remote.origin.fetch -> every branch, origin -> its SSH form for a key) and the key file DockGate keeps
// in the SSH user's ~/.dockgate/keys. Never the files, the branch, a commit, ~/.ssh, sshd or another user; a token is
// never written to the server. A fix ends with the check a person would make (git ls-remote, with the clone's own
// settings and no help from DockGate); when that fails, every setting it wrote is put back.
//
// The server is reached through io.run(cmd) -> { code, stdout, stderr } (the kept SSH connection in DockGate, a
// local shell in the tests), the key through io.writeKey() (remote-compose.ensureRemoteKey).

const ALL_BRANCHES = '+refs/heads/*:refs/remotes/origin/*';
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

/** git@host:owner/repo for https://host/owner/repo (a key needs SSH). The same as git-access.toSsh. */
function sshFormOf(url) {
  const s = String(url || '').trim();
  const m = s.replace(/^(https:\/\/)[^@/]+@/i, '$1').match(/^https:\/\/([^/]+)\/(.+)$/i);
  return m ? `git@${m[1]}:${m[2].replace(/^\/+/, '')}` : s;
}
const isSshUrl = (u) => /^(ssh:\/\/|[\w.-]+@[\w.-]+:)/.test(String(u || ''));
/** The core.sshCommand DockGate writes - the same text as remote-compose.persistGitSshConfig. */
const sshCommandFor = (keyFile) => `ssh -i "${keyFile}" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`;

/** One round trip: who is logged in, who owns the clone, its settings, whether the key file is there. */
async function facts(io) {
  const keyTest = io.keyId ? `[ -f "$HOME/.dockgate/keys/dg_key_${String(io.keyId).replace(/[^\w-]/g, '')}" ] && echo yes || echo no` : 'echo no';
  const cmd = [
    `cd ${shq(io.root)} 2>/dev/null || { echo @@nofolder; exit 0; }`,
    '[ -d .git ] || { echo @@nogit; exit 0; }',
    'printf "user=%s\\n" "$(id -un)"',
    'printf "home=%s\\n" "$HOME"',
    'printf "owner=%s\\n" "$(stat -c %U .git 2>/dev/null || ls -ld .git | awk \'{print $3}\')"',
    'printf "origin=%s\\n" "$(git config --get remote.origin.url 2>/dev/null)"',
    'printf "sshcmd=%s\\n" "$(git config --get core.sshCommand 2>/dev/null)"',
    'printf "fetch=%s\\n" "$(git config --get-all remote.origin.fetch 2>/dev/null | tr \'\\n\' \'\\t\')"',
    `printf "key=%s\\n" "$(${keyTest})"`,
  ].join('; ');
  const r = await io.run(cmd);
  const out = String(r.stdout || '');
  if (/@@nofolder/.test(out)) return { folder: 'missing' };
  if (/@@nogit/.test(out)) return { folder: 'not-git' };
  const get = (k) => { const m = new RegExp(`^${k}=(.*)$`, 'm').exec(out); return m ? m[1].trim() : ''; };
  return {
    folder: 'ok', user: get('user'), home: get('home'), owner: get('owner'), origin: get('origin'), sshCommand: get('sshcmd'),
    fetch: get('fetch').split('\t').map(s => s.trim()).filter(Boolean), keyThere: get('key') === 'yes',
  };
}

/** The check a person would make: git ls-remote with the clone's own settings, nothing from DockGate. */
async function tryByHand(io) {
  const r = await io.run(`cd ${shq(io.root)} && env -u GIT_SSH_COMMAND -u GIT_ASKPASS -u SSH_ASKPASS GIT_TERMINAL_PROMPT=0 git ls-remote origin HEAD`);
  return r.code === 0 ? { ok: true } : { ok: false, problem: String(r.stderr || r.stdout || `git exited ${r.code}`).trim() };
}

/**
 * Read only: { applicable, works, blocked, reason, problem, user, owner, plan: [{ id, label, from, to }] }.
 * blocked: why DockGate may not put it right ('folder' | 'owner' | 'token' | 'no-key' | 'origin'), with reason.
 */
async function check(io) {
  const f = await facts(io);
  if (f.folder !== 'ok') {
    return { applicable: true, works: false, blocked: 'folder', plan: [],
      reason: f.folder === 'missing' ? `The folder ${io.root} is not on the server` : `${io.root} is not a Git clone (no .git folder)` };
  }
  const base = { applicable: true, user: f.user, owner: f.owner, origin: f.origin, plan: [] };
  if (f.owner && f.user && f.owner !== f.user) {
    // B: nothing of DockGate's is copied to another user - its key would then be readable by that user too
    return { ...base, works: false, blocked: 'owner',
      reason: `The clone belongs to ${f.owner}; DockGate logs in to this server as ${f.user}. Run git by hand as ${f.user} (sudo -iu ${f.user}), or let DockGate log in as ${f.owner} (Servers > edit). DockGate does not copy its key to another user.` };
  }
  if (!f.origin) return { ...base, works: false, blocked: 'origin', reason: 'The clone has no origin (git remote add origin <url>)' };
  const now = await tryByHand(io);
  if (io.token && !io.keyId) {
    return { ...base, works: now.ok, problem: now.problem || '', blocked: now.ok ? null : 'token',
      reason: now.ok ? '' : 'This project reaches its repository with an access token, which DockGate keeps to itself and never writes to the server. For git by hand there, choose an SSH key for it: Git > Access > New key for this repository.' };
  }
  if (!io.keyId) {
    return { ...base, works: now.ok, problem: now.problem || '', blocked: now.ok ? null : 'no-key',
      reason: now.ok ? '' : 'The server\'s own git setup does not reach the repository, and no DockGate key is chosen for it. Choose an SSH key: Git > Access > New key for this repository.' };
  }
  const keyFile = `${f.home}/.dockgate/keys/dg_key_${io.keyId}`;
  const want = sshCommandFor(keyFile);
  const plan = [];
  if (!f.keyThere) plan.push({ id: 'key', label: `Put DockGate's key for this project on the server: ${keyFile} (mode 0600)`, from: '', to: keyFile });
  if (f.sshCommand !== want) plan.push({ id: 'sshCommand', label: 'Tell the clone to use that key (core.sshCommand)', from: f.sshCommand, to: want });
  if (!(f.fetch.length === 1 && f.fetch[0] === ALL_BRANCHES)) plan.push({ id: 'fetch', label: 'Let the clone see every branch (remote.origin.fetch)', from: f.fetch.join(' '), to: ALL_BRANCHES });
  if (!isSshUrl(f.origin)) plan.push({ id: 'url', label: 'Use the SSH address of the repository - a key works over SSH only', from: f.origin, to: sshFormOf(f.origin) });
  return { ...base, works: now.ok, problem: now.problem || '', blocked: null, reason: '', plan: now.ok && !plan.length ? [] : plan };
}

/**
 * Put it right: what check() planned, then the check a person would make. { works, changed, rolledBack, problem }.
 * Refuses (409) what check() calls blocked. When the last check fails, the settings written are put back.
 */
async function fix(io) {
  const c = await check(io);
  if (c.blocked) throw httpError(409, c.reason);
  if (c.works && !c.plan.length) return { works: true, changed: [], rolledBack: false, problem: '' };
  const git = async (args) => {
    const r = await io.run(`cd ${shq(io.root)} && git ${args.map(shq).join(' ')}`);
    if (r.code !== 0) throw httpError(500, `git ${args.slice(0, 2).join(' ')} failed: ${String(r.stderr || r.stdout).trim()}`);
  };
  const undo = []; // in reverse order
  const changed = [];
  try {
    for (const p of c.plan) {
      if (p.id === 'key') { await io.writeKey(); }
      else if (p.id === 'sshCommand') {
        await git(['config', 'core.sshCommand', p.to]);
        undo.push(() => (p.from ? git(['config', 'core.sshCommand', p.from]) : git(['config', '--unset', 'core.sshCommand'])));
      } else if (p.id === 'fetch') {
        await git(['config', '--replace-all', 'remote.origin.fetch', ALL_BRANCHES]);
        const old = p.from ? p.from.split(' ').filter(Boolean) : [];
        undo.push(async () => {
          await git(['config', '--unset-all', 'remote.origin.fetch']).catch(() => {}); // best-effort: nothing set
          for (const v of old) await git(['config', '--add', 'remote.origin.fetch', v]);
        });
      } else if (p.id === 'url') {
        await git(['remote', 'set-url', 'origin', p.to]);
        undo.push(() => git(['remote', 'set-url', 'origin', p.from]));
      }
      changed.push(p);
    }
  } catch (e) {
    for (const u of undo.reverse()) await u().catch((err) => console.warn('[git-by-hand]', `${io.root}: a setting was not put back (${err.message})`));
    throw e;
  }
  const after = await tryByHand(io);
  if (after.ok) return { works: true, changed, rolledBack: false, problem: '' };
  for (const u of [...undo].reverse()) await u().catch((err) => console.warn('[git-by-hand]', `${io.root}: a setting was not put back (${err.message})`));
  return { works: false, changed: [], rolledBack: undo.length > 0, problem: after.problem };
}

module.exports = { check, fix, sshCommandFor, sshFormOf, ALL_BRANCHES };
