// The Git engine behind Deploy > "Update from Git": preview, Pull (fast-forward), Force pull (backup first, Undo),
// branch change. Every function works through `git(args) -> Promise<stdout>`, bound to ONE checkout folder: local
// (`git -C <root>`) or a server over SSH (runGitOnRemote) - the engine never knows which, so it is tested on real
// repositories. It never deletes untracked or ignored files (no `git clean`), and never overwrites one: an update
// that would write over an untracked file is refused (git reset --hard would do it silently).

const httpError = (code, message, extra = {}) => Object.assign(new Error(message), { statusCode: code, ...extra });
const BRANCH_RE = /^[\w.][\w./-]{0,99}$/;
const MAX_IN_THE_WAY_CHECK = 500; // paths per `git ls-files` call of the in-the-way check (all paths are checked)
const DOCKGATE_RECORD = /(^|\/)\.dockgate-[^/]*$/;

/** A git error as text, without credentials in URLs. */
const gitText = (e) => String((e && (e.stderr || e.message)) || e).replace(/\/\/[^@/\s]+@/g, '//***@').trim();

/**
 * The folder must be the top level of its own checkout: never walk up into another repository (DockGate's own,
 * when DATA_DIR sits inside it) or work on a folder that is not a checkout.
 */
async function assertRoot(git) {
  let prefix;
  try { prefix = (await git(['rev-parse', '--show-prefix'])).trim(); }
  catch (e) { throw httpError(400, `This folder is not a Git checkout: ${gitText(e).split('\n').pop()}`); }
  if (prefix) throw httpError(400, `This folder is not the top of its Git checkout (it is ${prefix.replace(/\/$/, '')} inside another repository) - DockGate does not update it`);
}

function assertBranch(branch) {
  if (!BRANCH_RE.test(branch) || branch.includes('..') || /\.lock$|\/$/.test(branch)) throw httpError(400, `"${branch}" is not a valid branch name`);
}

/**
 * Fetch the branch to update to. branch '' = the checkout's own branch, or the repository's default when the
 * checkout is detached. src: 'origin' or a URL carrying the credentials. The fetched commit is also kept as
 * refs/remotes/origin/<branch>, so `git status` on the server tells the truth.
 * Returns { fetched, branch }. A branch the repository does not have -> 400, nothing changed.
 */
async function fetch(git, { src = 'origin', branch = '' } = {}) {
  let b = String(branch || '').trim();
  if (!b) {
    try { b = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch (e) { b = ''; }
    if (!b || b === 'HEAD') {
      let out = '';
      try { out = await git(['ls-remote', '--symref', src, 'HEAD']); } catch (e) { throw httpError(502, `Reading the repository failed: ${gitText(e)}`); }
      const m = /^ref:\s+refs\/heads\/(\S+)\s+HEAD/m.exec(out);
      if (!m) throw httpError(400, 'The checkout is not on a branch and the repository does not name a default branch - choose a branch');
      b = m[1];
    }
  }
  assertBranch(b);
  try { await git(['fetch', '--quiet', src, `+refs/heads/${b}:refs/remotes/origin/${b}`]); }
  catch (e) {
    const t = gitText(e);
    if (/couldn't find remote ref|no such ref|not our ref/i.test(t)) throw httpError(400, `The repository has no branch "${b}"`);
    throw httpError(502, `Fetching ${b} failed: ${t}`);
  }
  const fetched = (await git(['rev-parse', `refs/remotes/origin/${b}`])).trim();
  return { fetched, branch: b };
}

const lines = (s) => String(s || '').split('\n').filter(Boolean);
const zParts = (s) => String(s || '').split('\0').filter(Boolean);

async function isAncestor(git, a, b) {
  try { await git(['merge-base', '--is-ancestor', a, b]); return true; } catch (e) { return false; }
}

/** Tracked files changed in the folder (not committed) and the number of untracked entries (folders count once). */
async function localState(git) {
  const st = zParts(await git(['status', '--porcelain=v1', '-z', '--untracked-files=normal']));
  const changedHere = [], untracked = [];
  for (let i = 0; i < st.length; i++) {
    const e = st[i], x = e.slice(0, 2), p = e.slice(3);
    if (x === '??') { if (!DOCKGATE_RECORD.test(p)) untracked.push(p); } // DockGate's own .dockgate-* records are not the user's files
    else if (x !== '!!') { changedHere.push(p); if (x[0] === 'R' || x[0] === 'C') i++; } // a rename carries its old path next
  }
  return { changedHere, untracked: untracked.length };
}

/**
 * Untracked or ignored things in the folder an update would write over (git reset --hard does it silently):
 * a file at a path the update adds, a file where the update needs a folder (it adds data/seed.sql, the folder has
 * a file called data), or a folder where the update adds a file of that name. Returns those paths.
 */
async function untrackedInTheWay(git, files) {
  const added = files.filter(f => f.status === 'A').map(f => f.path);
  if (!added.length) return [];
  const candidates = new Set();
  for (const p of added) {
    const parts = p.split('/');
    for (let i = 1; i <= parts.length; i++) candidates.add(parts.slice(0, i).join('/'));
  }
  // the pathspecs list untracked / ignored files AT those paths and INSIDE folders of those names - in batches, so
  // an update adding thousands of files is checked whole (a file missed here would be overwritten by Force pull)
  const list = [...candidates], others = [];
  for (let i = 0; i < list.length; i += MAX_IN_THE_WAY_CHECK) others.push(...zParts(await git(['ls-files', '--others', '-z', '--', ...list.slice(i, i + MAX_IN_THE_WAY_CHECK)])));
  const hit = new Set(others.filter(o => candidates.has(o)));          // a file sits at an added path or a needed folder
  // a folder sits where a file comes: the folders that hold untracked files, as a set (thousands of files x thousands
  // of new paths compared one by one blocked the event loop for seconds)
  const otherDirs = new Set();
  for (const o of new Set(others)) { const parts = o.split('/'); for (let i = 1; i < parts.length; i++) otherDirs.add(parts.slice(0, i).join('/')); }
  for (const p of added) if (otherDirs.has(p)) hit.add(p);
  return [...hit].sort();
}

/**
 * Of the files in the way, the ones whose content is exactly what the update brings (copied here by hand, an
 * earlier copy of the newer code) and the ones that differ. A folder in the way counts as different.
 */
async function sameAsUpdate(git, fetched, paths) {
  const want = new Set(paths);
  const files = [];
  for (let i = 0; i < paths.length; i += MAX_IN_THE_WAY_CHECK) {
    for (const f of zParts(await git(['ls-files', '--others', '-z', '--', ...paths.slice(i, i + MAX_IN_THE_WAY_CHECK)]))) if (want.has(f)) files.push(f);
  }
  const blobs = new Map();
  for (let i = 0; i < files.length; i += MAX_IN_THE_WAY_CHECK) {
    for (const e of zParts(await git(['ls-tree', '-z', fetched, '--', ...files.slice(i, i + MAX_IN_THE_WAY_CHECK)]))) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.*)$/s.exec(e); if (m) blobs.set(m[2], m[1]);
    }
  }
  const same = new Set();
  const withBlob = files.filter(f => blobs.has(f));
  for (let i = 0; i < withBlob.length; i += MAX_IN_THE_WAY_CHECK) {
    const part = withBlob.slice(i, i + MAX_IN_THE_WAY_CHECK);
    const hashes = lines(await git(['hash-object', '--', ...part]));
    part.forEach((f, k) => { if (hashes[k] && hashes[k].trim() === blobs.get(f)) same.add(f); });
  }
  return { same: paths.filter(p => same.has(p)), different: paths.filter(p => !same.has(p)) };
}

// ---- files in the way, set aside on the user's word ("Move them to a backup and continue" in Update from Git)
// They go into the checkout's own .git (<git dir>/dockgate-aside/<backup branch>/, their paths kept), never deleted;
// Undo of that update puts them back. io: { git, sh } - sh(script) runs a shell script in the checkout's top folder
// and resolves { code, stdout, stderr }.
const ASIDE_NAME = /^dockgate-backup-[\w.-]+$/;
const qs = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const asideDir = 'A="$(git rev-parse --absolute-git-dir)/dockgate-aside/';
function assertAsideName(name) {
  if (!ASIDE_NAME.test(String(name || '')) || String(name).includes('..')) throw httpError(400, `Not a backup name of DockGate: ${name}`);
}

/** Move `paths` (relative to the checkout) into the kept copy `name`; resolves how many were moved. */
async function setAside(io, paths, name) {
  assertAsideName(name);
  if (!paths.length) return 0;
  for (const p of paths) if (!p || p.startsWith('/') || p.split('/').includes('..')) throw httpError(400, `Not a path inside the checkout: ${p}`);
  const lines2 = [`${asideDir}${name}"`, 'mkdir -p "$A" || exit 3'];
  for (const p of paths) {
    const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    lines2.push(`[ -e ${qs(p)} ] || [ -L ${qs(p)} ] || { echo "@@missing ${p.replace(/[\n"$`\\]/g, '')}"; exit 4; }`);
    lines2.push(`${dir ? `mkdir -p "$A"/${qs(dir)} && ` : ''}mv -- ${qs(p)} "$A"/${qs(p)} || { echo "@@failed ${p.replace(/[\n"$`\\]/g, '')}"; exit 5; }`);
  }
  const r = await io.sh(lines2.join('\n'));
  if (r.code !== 0) {
    await restoreAside(io, name).catch(() => { /* the error below says what failed; what moved is in .git/dockgate-aside */ });
    const what = /@@(missing|failed) (.*)/.exec(String(r.stdout || ''));
    throw httpError(409, what
      ? `${what[2]} ${what[1] === 'missing' ? 'is not there any more' : 'could not be moved'} - nothing was set aside, preview again`
      : `The files could not be set aside: ${String(r.stderr || r.stdout || `exit ${r.code}`).trim()}`);
  }
  return paths.length;
}

/** Put the kept copy `name` back into the checkout and remove it. false when there is none. */
async function restoreAside(io, name) {
  assertAsideName(name);
  const r = await io.sh([`${asideDir}${name}"`, '[ -d "$A" ] || { echo @@none; exit 0; }',
    'top="$(pwd)"', '(cd "$A" && tar cf - .) | (cd "$top" && tar xf -) || exit 6', 'rm -rf "$A"'].join('\n'));
  if (r.code !== 0) throw httpError(500, `The files kept for ${name} could not be put back (they are still in .git/dockgate-aside/${name}): ${String(r.stderr || r.stdout).trim()}`);
  return !/@@none/.test(String(r.stdout || ''));
}

/**
 * What an update to `fetched` would do, without changing anything.
 * canPull: fast-forward possible, no file changed here is in the update, nothing untracked in the way.
 */
async function preview(git, { fetched }) {
  const head = (await git(['rev-parse', 'HEAD'])).trim();
  const fmt = '--format=%H%x09%an%x09%aI%x09%s';
  const incoming = head === fetched ? [] : lines(await git(['log', fmt, `${head}..${fetched}`])).map(l => { const [hash, author, date, ...s] = l.split('\t'); return { hash, author, date, subject: s.join('\t') }; });
  // local: in no remote branch (made here by hand) - going back loses it from every branch except the backup
  const localOnly = head === fetched ? new Set() : new Set(lines(await git(['log', '--format=%H', `${fetched}..${head}`, '--not', '--remotes'])));
  const ahead = head === fetched ? [] : lines(await git(['log', '--format=%H%x09%s', `${fetched}..${head}`])).map(l => { const [hash, ...s] = l.split('\t'); return { hash, subject: s.join('\t'), local: localOnly.has(hash) }; });
  const files = [];
  if (head !== fetched) {
    const d = zParts(await git(['diff', '--name-status', '-z', '--no-renames', head, fetched]));
    for (let i = 0; i + 1 < d.length; i += 2) files.push({ status: d[i][0], path: d[i + 1] });
  }
  const { changedHere, untracked } = await localState(git);
  const inTheWay = await untrackedInTheWay(git, files);
  const { same: inTheWaySame, different: inTheWayDifferent } = inTheWay.length ? await sameAsUpdate(git, fetched, inTheWay) : { same: [], different: [] };
  const fastForward = head === fetched || await isAncestor(git, head, fetched);
  const touched = new Set(files.map(f => f.path));
  const conflict = changedHere.filter(p => touched.has(p));
  let reason = '';
  if (head === fetched) reason = 'Already at the newest commit';
  else if (!fastForward) reason = `This copy has ${ahead.length} commit${ahead.length === 1 ? '' : 's'} the repository does not have - Pull can only move forward`;
  else if (conflict.length) reason = `Changed here and in the update: ${conflict.slice(0, 10).join(', ')}${conflict.length > 10 ? ` and ${conflict.length - 10} more` : ''}`;
  else if (inTheWay.length) reason = `The update adds files that exist here outside Git: ${inTheWay.slice(0, 10).join(', ')} - move them away first`;
  return { head, fetched, incoming, ahead, files, changedHere, untracked, untrackedInTheWay: inTheWay, inTheWaySame, inTheWayDifferent, upToDate: head === fetched, canPull: !reason, reason };
}

/** Pull: fast-forward only. Refused (409) with the preview's reason when that is not possible. */
async function pull(git, { fetched }) {
  const p = await preview(git, { fetched });
  if (p.upToDate) return { before: p.head, after: p.head, changed: false };
  if (!p.canPull) throw httpError(409, `${p.reason}. Use Force pull to replace this copy with the repository's (a backup is kept).`, { preview: p });
  try { await git(['merge', '--ff-only', fetched]); } catch (e) { throw httpError(409, `Pull failed: ${gitText(e)}`); }
  return { before: p.head, after: (await git(['rev-parse', 'HEAD'])).trim(), changed: true };
}

const stamp = (now) => { const d = new Date(now || Date.now()); const p = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`; };

/**
 * Keep what a force would replace: branch dockgate-backup-<time> at HEAD, and the uncommitted changes of tracked
 * files as a patch inside .git (git writes it itself: --output, at --git-path). Returns { branch, patch|null }.
 */
async function backup(git, now) {
  // a new name every time: two backups in the same second must not overwrite each other
  let name = `dockgate-backup-${stamp(now)}`;
  for (let i = 2; ; i++) {
    try { await git(['branch', name, 'HEAD']); break; }
    catch (e) { if (i > 50) throw httpError(500, `Could not make a backup branch: ${gitText(e)}`); name = `dockgate-backup-${stamp(now)}-${i}`; }
  }
  const dirty = lines(await git(['status', '--porcelain=v1', '--untracked-files=no']));
  let patch = null;
  if (dirty.length) {
    patch = (await git(['rev-parse', '--git-path', `${name}.patch`])).trim();
    await git(['diff', '--binary', 'HEAD', `--output=${patch}`]);
  }
  return { branch: name, patch };
}

/**
 * Force pull: back up, then make the checkout exactly `target` (tracked files). Untracked / ignored files stay;
 * an update that would write over one is refused (409).
 */
async function forcePull(git, { target, now, backup: given = null }) {
  const p = await preview(git, { fetched: target });
  if (p.untrackedInTheWay.length) throw httpError(409, `The update adds files that exist here outside Git: ${p.untrackedInTheWay.slice(0, 10).join(', ')} - move them away first, nothing was changed`);
  const b = given || await backup(git, now); // given: made before the files in the way were set aside under its name
  try { await git(['reset', '--hard', target]); } catch (e) { throw httpError(500, `Force pull failed (backup kept as ${b.branch}): ${gitText(e)}`); }
  return { before: p.head, after: (await git(['rev-parse', 'HEAD'])).trim(), backup: b };
}

/**
 * Undo a force: back to the backup branch, then the saved uncommitted changes on top. What the copy has now (also
 * changes made after the force) is kept in a new backup first, so an Undo loses nothing and can itself be undone.
 */
async function undo(git, { backup: b, now }) {
  if (!b || !b.branch) throw httpError(400, 'This update kept no backup');
  try { await git(['rev-parse', '--verify', `refs/heads/${b.branch}`]); } catch (e) { throw httpError(410, `The backup ${b.branch} is not in this checkout any more`); }
  const before = (await git(['rev-parse', 'HEAD'])).trim();
  const kept = await backup(git, now);
  await git(['reset', '--hard', b.branch]);
  if (b.patch) { try { await git(['apply', '--binary', b.patch]); } catch (e) { throw httpError(409, `Back at ${b.branch}, but the saved changes did not apply: ${gitText(e)} (what the copy had before the undo is in ${kept.branch})`); } }
  return { before, after: (await git(['rev-parse', 'HEAD'])).trim(), backup: kept };
}

/** Change the checkout to `branch` at `fetched`. Without force it refuses local changes (git's own check). */
async function switchBranch(git, { branch, fetched, force = false, now }) {
  assertBranch(branch);
  const before = (await git(['rev-parse', 'HEAD'])).trim();
  let b = null, branchBackup = null;
  if (force) {
    const p = await preview(git, { fetched });
    if (p.untrackedInTheWay.length) throw httpError(409, `The branch has files that exist here outside Git: ${p.untrackedInTheWay.slice(0, 10).join(', ')} - move them away first`);
    b = await backup(git, now);
    // `checkout -B` resets the target branch too: its own commits (not in the repository) get a backup branch of their own
    let local = '';
    try { local = (await git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).trim(); } catch (e) { /* no local branch of that name */ }
    if (local && (await git(['rev-list', '-n', '1', `${fetched}..${local}`])).trim()) {
      branchBackup = `${b.branch}-${branch.replace(/[^\w.-]/g, '-')}`;
      try { await git(['branch', branchBackup, local]); } catch (e) { throw httpError(500, `Could not back up the local branch ${branch}: ${gitText(e)}`); }
    }
  } else {
    // `checkout -B` resets a local branch of that name: its own commits (not in the repository) would be dropped
    // without a backup - refuse; Force backs them up first
    let local = '';
    try { local = (await git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).trim(); } catch (e) { /* no local branch of that name */ }
    if (local) {
      const own = (await git(['rev-list', '--oneline', `${fetched}..${local}`])).trim();
      if (own) throw httpError(409, `The local branch ${branch} has commits that are not in the repository (${own.split('\n').slice(0, 3).join('; ')}) - use Force to change to it (they are kept in a backup)`);
    }
  }
  try { await git(['checkout', '-q', ...(force ? ['-f'] : []), '-B', branch, fetched]); }
  catch (e) { throw httpError(409, `Changing to ${branch} was refused: ${gitText(e)}${force ? '' : ' - use Force to replace the changed files (a backup is kept)'}`); }
  try { await git(['branch', '-q', `--set-upstream-to=origin/${branch}`, branch]); } catch (e) { /* tracking is a convenience for manual git use */ }
  return { before, after: (await git(['rev-parse', 'HEAD'])).trim(), branch, backup: b, branchBackup };
}

module.exports = { assertRoot, fetch, preview, pull, forcePull, undo, switchBranch, stamp, backup, setAside, restoreAside, sameAsUpdate };
