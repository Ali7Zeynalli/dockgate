// Images > Build from a private Git repository. The token used to go into the context URL
// (https://<token>@github.com/...), and the Docker daemon cloned that URL itself - so the token was in the argv of the
// daemon's git (visible in `ps` on the Docker host) and could reach the daemon's logs. Now DockGate clones the
// repository with its credential helper (git-cred.js: the token only in that git's environment) and sends the files
// as a tar context, the same way the daemon would have used them.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const GC = require('./git-cred');

const CLONE_TIMEOUT_MS = 10 * 60 * 1000;
const REF_RE = /^[\w][\w./@+-]*$/; // a branch, tag or commit; never an option (no leading '-')

/**
 * A Docker remote Git URL: `<repo>#<ref>:<folder>` (both parts optional).
 * @returns {{repo:string, ref:string, subdir:string}}
 * @throws on a folder outside the repository or a ref that is not a plain name
 */
function parseGitUrl(url) {
  const s = String(url || '').trim();
  const hash = s.indexOf('#');
  const repo = hash >= 0 ? s.slice(0, hash) : s;
  const frag = hash >= 0 ? s.slice(hash + 1) : '';
  const colon = frag.indexOf(':');
  const ref = colon >= 0 ? frag.slice(0, colon) : frag;
  const subdir = (colon >= 0 ? frag.slice(colon + 1) : '').replace(/\/+$/, '');
  if (ref && !REF_RE.test(ref)) throw new Error(`Not a valid Git ref (branch, tag or commit): ${ref}`);
  if (subdir && (subdir.startsWith('/') || subdir.split('/').includes('..'))) throw new Error(`The folder must be inside the repository: ${subdir}`);
  return { repo, ref, subdir };
}

/** Runs git (argv) and rejects with its stderr. */
function runGit(argv, { cwd, env }) {
  return new Promise((resolve, reject) => {
    execFile('git', argv, { cwd, env, timeout: CLONE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`git ${argv.find(a => !a.startsWith('-') && !a.includes('=')) || ''} failed: ${String(stderr || err.message).trim()}`));
      resolve(stdout);
    });
  });
}

/**
 * Clones `url` (Docker remote syntax) into a temp folder and returns its build context as a tar stream.
 * @param {string} url      https://host/owner/repo.git[#ref[:folder]]
 * @param {string|null} token  the access token (user:password or a bare token); null for a public repository
 * @param {{run?:Function, tmpRoot?:string}} [opts]  run(argv, {cwd, env}) replaces git (tests)
 * @returns {Promise<{stream: import('stream').Readable, dir: string, cleanup: () => void}>}
 *          the folder is removed when the stream ends or fails; call cleanup() if the stream is never read
 * @throws when git fails or the folder is not in the repository
 */
async function gitBuildContext(url, token, opts = {}) {
  const run = opts.run || runGit;
  const { repo, ref, subdir } = parseGitUrl(url);
  const cred = token ? GC.credForUrl(token, repo) : null;
  const dir = fs.mkdtempSync(path.join(opts.tmpRoot || os.tmpdir(), 'dg-build-'));
  let removed = false;
  const cleanup = () => { if (!removed) { removed = true; fs.rmSync(dir, { recursive: true, force: true }); } };
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...GC.env(cred) };
  const git = (...a) => run([...GC.args(cred), ...a], { cwd: dir, env });
  try {
    // init + fetch one commit: works for a branch, a tag and a commit id alike (clone --branch takes no commit)
    await git('init', '-q', dir);
    await git('fetch', '-q', '--depth', '1', '--', repo, ref || 'HEAD');
    await git('checkout', '-q', '--detach', 'FETCH_HEAD');
    if (fs.existsSync(path.join(dir, '.gitmodules'))) await git('submodule', 'update', '-q', '--init', '--recursive', '--depth', '1');
    const root = path.join(dir, subdir);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`The folder "${subdir}" is not in the repository`);
    // .git stays out, as BuildKit leaves it out of a Git context
    const stream = require('tar-fs').pack(root, { ignore: (name) => path.relative(root, name).split(path.sep)[0] === '.git' });
    stream.once('end', cleanup);
    stream.once('error', cleanup);
    stream.once('close', cleanup);
    return { stream, dir, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

module.exports = { parseGitUrl, gitBuildContext };
