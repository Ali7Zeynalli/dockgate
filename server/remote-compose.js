// Remote-native compose (deploy target = the remote server itself). When a remote SSH server is active,
// a project's files live ON THE REMOTE host (in a chosen folder) and `docker compose` runs there via SSH
// exec - so bind-mounts/build-contexts resolve on the remote and the files persist where they run.
// Reuses the same ssh2 auth as host-terminal.js / file-manager.js.
const fs = require('fs');
const path = require('path');
const { Client } = require('ssh2');
const { stmts } = require('./db');
const dockerService = require('./docker');
const { decrypt } = require('./auth/secrets');

const paths = require('./paths');

function authFor(s) {
  const opts = { host: s.host, port: s.port || 22, username: s.username, readyTimeout: 20000, hostVerifier: require('./ssh-hostkey').verifierFor(s) };
  if (s.key_path) {
    const keyPath = paths.keyPath(s.key_path);
    if (!fs.existsSync(keyPath)) throw new Error(`SSH key not found: ${keyPath}`);
    opts.privateKey = fs.readFileSync(keyPath);
    if (s.passphrase) opts.passphrase = decrypt(s.passphrase);
  } else if (s.password) {
    opts.password = decrypt(s.password);
  }
  return opts;
}

// The active server config if it's a remote SSH host, else null (Local).
function getActiveRemoteServer() {
  const id = dockerService.getActiveServerId();
  if (!id || id === 'local') return null;
  return stmts.getServer.get(id) || null;
}

function withConn(server, fn) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let settled = false;
    const finish = (err, val) => { if (settled) return; settled = true; try { conn.end(); } catch (e) { } err ? reject(err) : resolve(val); };
    conn.on('ready', () => { Promise.resolve(fn(conn)).then(v => finish(null, v)).catch(finish); });
    conn.on('error', finish);
    try { conn.connect(authFor(server)); } catch (e) { finish(e); }
  });
}

/** Run fn(sftp) over one SSH connection (many file transfers, one handshake); resolves with fn's result. */
function withSftp(server, fn) {
  return withConn(server, conn => new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => { if (err) return reject(err); Promise.resolve(fn(sftp)).then(resolve, reject); });
  }));
}

// Single-quote a string for safe use in a remote shell command.
function shq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

// Run a shell command on the remote host. Returns { code, stdout, stderr }.
// onData (optional): called with each output chunk as it arrives, for live streaming to a job log.
// opts.stdin (optional): text written to the command's stdin, then closed - how a secret reaches a command without
// being part of it (the command line is visible to every user of the server in `ps`).
// Runs on a connection of the per-server pool (ssh-pool.js) - one login serves many commands. Before, every command
// opened a connection of its own (and a git command two: one more for `command -v git`), so one Update from Git preview
// logged in ~40 times; slow, and over sshd's MaxStartups a source of random handshake failures. A command whose
// channel could not be opened (a connection that died while idle) is tried once more on a fresh connection; one that
// started is never run twice.
async function execRemote(server, cmd, onData, opts = {}) {
  const pool = require('./ssh-pool');
  for (let attempt = 0; ; attempt++) {
    const lease = await pool.acquire(server);
    let opened = false;
    try {
      const r = await execOn(lease.conn, cmd, onData, opts, () => { opened = true; });
      pool.release(lease);
      return r;
    } catch (e) {
      pool.destroyLease(lease);
      if (!opened && attempt === 0) continue;
      throw e;
    }
  }
}
function execOn(conn, cmd, onData, { stdin = null } = {}, onOpen = () => {}) {
  return new Promise((resolve, reject) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return reject(err);
      onOpen();
      if (stdin != null) stream.end(stdin);
      let out = '', errout = '';
      stream.on('data', d => { const s = d.toString(); out += s; if (onData) onData(s); });
      stream.stderr.on('data', d => { const s = d.toString(); errout += s; if (onData) onData(s); });
      stream.on('close', (code) => resolve({ code: code || 0, stdout: out, stderr: errout }));
    });
  });
}

// Resolve a leading "~" to the remote user's $HOME so SFTP (which doesn't expand ~) gets an absolute path.
async function resolveRemotePath(server, p) {
  let s = String(p || '').trim();
  if (!s) s = '~/.dockgate/projects';
  if (s.startsWith('~')) {
    const r = await execRemote(server, 'printf %s "$HOME"');
    const home = (r.stdout || '').trim() || `/home/${server.username}`;
    s = s.replace(/^~(?=\/|$)/, home);
  }
  // collapse any accidental double slashes, strip trailing slash
  return ('/' + s).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
}

// Is `docker compose` (v2) available on the remote host?
async function checkComposeAvailable(server) {
  const r = await execRemote(server, 'docker compose version --short 2>/dev/null || docker compose version 2>/dev/null');
  return r.code === 0 && !!(r.stdout || '').trim();
}

// Is `git` available on the remote host? A yes is kept for a while per server (asked before every git command it cost
// one more login each time); a no is asked again, so installing git works at once.
const gitThere = new Map(); // server key -> time it was seen
const GIT_SEEN_MS = 10 * 60 * 1000;
const serverKey = (s) => `${s.id || ''}|${s.host}|${s.port || 22}|${s.username}`;
async function checkGitAvailable(server) {
  const k = serverKey(server), at = gitThere.get(k);
  if (at && Date.now() - at < GIT_SEEN_MS) return true;
  const r = await execRemote(server, 'command -v git 2>/dev/null');
  const ok = r.code === 0 && !!(r.stdout || '').trim();
  if (ok) gitThere.set(k, Date.now()); else gitThere.delete(k);
  return ok;
}

// Provision an SSH private key from Dockgate store to the remote server at ~/.dockgate/keys/dg_key_<id> (mode 0600)
// Written once per server and key for a while (it was written again before every git command - one more login each)
const keyWritten = new Map(); // server key + key id -> time
async function ensureRemoteKey(server, keyId) {
  if (!keyId) return null;
  const wk = `${serverKey(server)}|${keyId}`, at = keyWritten.get(wk);
  if (at && Date.now() - at < GIT_SEEN_MS) return `$HOME/.dockgate/keys/dg_key_${keyId}`;
  const { getDecryptedPrivateKey } = require('./ssh-keys');
  const { privateKey } = getDecryptedPrivateKey(keyId);
  const remoteDir = '$HOME/.dockgate/keys';
  const remoteFile = `${remoteDir}/dg_key_${keyId}`;
  // the folder by a command (no secret in it); the key itself over SFTP - it was base64 in the command line, which
  // every user of the server could read in `ps` while it ran
  const r = await execRemote(server, `mkdir -p ${remoteDir} && chmod 700 ${remoteDir}`);
  if (r.code !== 0) throw new Error('Failed to install SSH key on remote server: ' + (r.stderr || r.stdout || ''));
  await require('./ssh-pool').withSftp(server, (sftp) => new Promise((resolve, reject) => {
    sftp.realpath('.', (e, home) => { // an SFTP session starts in the user's home
      if (e) return reject(e);
      const file = `${home.replace(/\/+$/, '')}/.dockgate/keys/dg_key_${keyId}`;
      const data = privateKey.endsWith('\n') ? privateKey : `${privateKey}\n`;
      sftp.writeFile(file, data, { mode: 0o600 }, (e2) => {
        if (e2) return reject(new Error(`Failed to install SSH key on remote server: ${e2.message}`));
        sftp.chmod(file, 0o600, (e3) => (e3 ? reject(e3) : resolve())); // an existing file keeps its mode on write
      });
    });
  }));
  keyWritten.set(wk, Date.now());
  return remoteFile;
}

// Remove an SSH key from the remote server
async function removeRemoteKey(server, keyId) {
  if (!keyId) return;
  keyWritten.delete(`${serverKey(server)}|${keyId}`);
  try {
    await execRemote(server, `rm -f "$HOME/.dockgate/keys/dg_key_${keyId}"`);
  } catch (e) { }
}

/**
 * The shell line that runs `git args` in cwd as the owner of its .git (sudo -n -H -u: the owner's own HOME and config).
 * An access token comes on stdin and goes to a 0600 file only the owner reads (GIT_CONFIG_PARAMETERS names it), a deploy
 * key to a copy the owner reads; both are removed after. Exit 97: no passwordless sudo to that user.
 */
function gitAsOwnerLine(cwd, gitArgs, { cred = null, remoteKey = null } = {}) {
  const GC = require('./git-cred');
  const tag = require('crypto').randomBytes(6).toString('hex');
  const credFile = `/tmp/dg-git-${tag}`, keyFile = `/tmp/dg-key-${tag}`;
  const ssh = `ssh ${remoteKey ? `-i ${keyFile} -o IdentitiesOnly=yes ` : ''}-o BatchMode=yes -o StrictHostKeyChecking=accept-new`;
  return `cd ${shq(cwd)} || exit 1; o=$(stat -c %U .git 2>/dev/null || stat -c %U .); `
    + `{ [ -n "$o" ] && [ "$o" != "$(id -un)" ] && sudo -n -H -u "$o" true 2>/dev/null; } || exit 97; umask 077; `
    + (cred ? `${GC.READ} printf '%s\n%s\n%s\n' "$DG_GIT_HOST" "$DG_GIT_USER" "$DG_GIT_TOKEN" > ${credFile} && sudo -n chown "$o" ${credFile} || exit 1; ` : '')
    + (remoteKey ? `cp ${remoteKey} ${keyFile} && sudo -n chown "$o" ${keyFile} || exit 1; ` : '')
    + `sudo -n -H -u "$o" env GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND=${shq(ssh)}${cred ? ` GIT_CONFIG_PARAMETERS=${shq(GC.configParams(credFile))}` : ''} git ${gitArgs.map(shq).join(' ')}; `
    + `rc=$?; sudo -n rm -f ${credFile} ${keyFile}; exit $rc`;
}

// Run a git command natively on the remote host with the specified SSH deploy key (if any)
async function runGitOnRemote(server, keyId, cwd, gitArgs, onData, cred = null) {
  const hasGit = await checkGitAvailable(server);
  if (!hasGit) {
    const e = new Error(`git is not installed on the remote server ("${server.host || 'remote'}"). Please install git (e.g. apt-get install -y git / dnf install -y git) on the server.`);
    e.statusCode = 400;
    throw e;
  }
  let env = 'GIT_TERMINAL_PROMPT=0';
  let remoteKey = null;
  if (keyId) {
    remoteKey = await ensureRemoteKey(server, keyId);
    const sshCmd = `ssh -i ${remoteKey} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`;
    env += ` GIT_SSH_COMMAND=${shq(sshCmd)}`;
  } else {
    const sshCmd = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new';
    env += ` GIT_SSH_COMMAND=${shq(sshCmd)}`;
  }
  const argsStr = gitArgs.map(shq).join(' ');
  let cmd = `${env} git ${argsStr}`;
  if (cwd) {
    cmd = `cd ${shq(cwd)} && ${env} git ${argsStr}`;
  }
  // an access token (git-cred): read from stdin, given to git by DockGate's credential helper - not in the command
  const GC = require('./git-cred');
  if (cred) cmd = GC.remote(cmd, cred).cmd;
  let r = await execRemote(server, cmd, onData, { stdin: GC.stdin(cred) });
  // git refuses a checkout of another user ("dubious ownership"): run it again as that user, when the SSH user may
  // (passwordless sudo) - git's check stays on. Otherwise the error goes up as it is (it says what to do).
  if (r.code !== 0 && cwd && /dubious ownership/i.test(`${r.stderr}${r.stdout}`)) {
    const again = await execRemote(server, gitAsOwnerLine(cwd, gitArgs, { cred, remoteKey }), onData, { stdin: GC.stdin(cred) });
    if (again.code !== 97) r = again; // 97: no sudo to the owner - the first error says why
  }
  if (r.code !== 0) {
    const msg = (r.stderr || r.stdout || ('git exited ' + r.code)).trim();
    const er = new Error(onData ? msg : ('git failed: ' + msg));
    er.code = r.code;
    er.statusCode = 400;
    throw er;
  }
  return r.stdout || '';
}

// Recursively upload a local directory's contents into a remote directory (SFTP). Dirs are pre-created
// with one `mkdir -p`. Returns the number of files uploaded.
async function uploadDirToRemote(server, localDir, remoteDir, onProgress) {
  const files = [];
  const dirs = new Set();
  const walk = (cur, rel) => {
    for (const name of fs.readdirSync(cur).sort()) {
      const full = path.join(cur, name);
      const r = rel ? rel + '/' + name : name;
      if (fs.statSync(full).isDirectory()) { dirs.add(r); walk(full, r); }
      else files.push({ full, rel: r });
    }
  };
  walk(localDir, '');
  const mkCmd = `mkdir -p ${shq(remoteDir)} ` + [...dirs].map(d => shq(remoteDir + '/' + d)).join(' ');
  const mk = await execRemote(server, mkCmd);
  if (mk.code !== 0) throw new Error('Remote mkdir failed: ' + (mk.stderr || mk.stdout || ''));
  await withConn(server, conn => new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => {
      if (err) return reject(err);
      (async () => {
        let done = 0;
        for (const f of files) {
          await new Promise((res, rej) => {
            const ws = sftp.createWriteStream(remoteDir + '/' + f.rel);
            ws.on('close', res); ws.on('error', rej);
            fs.createReadStream(f.full).on('error', rej).pipe(ws);
          });
          done++;
          if (onProgress && (done % 20 === 0 || done === files.length)) onProgress(done, files.length);
        }
        resolve();
      })().catch(reject);
    });
  }));
  return files.length;
}

// Run `docker compose` for a project in its remote folder. actionArgs is an array, e.g. ['up','-d'].
// Uses a DockGate-owned, WRITABLE DOCKER_CONFIG so `--build` doesn't fail when the user's ~/.docker is
// root-owned (e.g. a host previously used by Coolify/root -> "buildx/.lock: permission denied"). Any
// existing registry auth (~/.docker/config.json) is copied in so private-image pulls still work.
/**
 * The line of compose output that says why it failed ("pull access denied ...", "env file ... not found",
 * "no such service: ..."), so the error message carries the reason and not only the exit code.
 */
function composeReason(out) {
  const lines = String(out || '').replace(/\r/g, '\n').split('\n').map(l => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim()).filter(Boolean);
  const hit = [...lines].reverse().find(l => /\b(error|denied|not found|no such|invalid|unauthorized|failed|cannot|refused|toomanyrequests|permission|conflict|already in use|allocated)\b/i.test(l)) || lines[lines.length - 1];
  return hit ? `: ${hit.slice(0, 300)}` : '';
}

async function runComposeInRemoteDir(server, remoteDir, project, actionArgs, onData) {
  const args = ['compose', '-p', project, ...actionArgs].map(shq).join(' ');
  const cfg = '"$HOME/.dockgate/.docker-config"';
  const prep = `mkdir -p ${cfg} && { cp -f "$HOME/.docker/config.json" ${cfg}/config.json 2>/dev/null; true; }`;
  const r = await execRemote(server, `cd ${shq(remoteDir)} && ${prep} && DOCKER_CONFIG=${cfg} docker ${args} 2>&1`, onData);
  if (r.code !== 0) {
    // When streaming, the full output already reached the job log - keep the thrown error short to avoid duplicating it.
    const e = new Error(onData ? ('compose exited with code ' + r.code + composeReason(r.stdout || r.stderr)) : (r.stdout || r.stderr || 'compose failed').trim());
    e.statusCode = 400; throw e;
  }
  return r.stdout || r.stderr || '';
}

// Recursively delete a remote directory. SAFETY: only deep, absolute paths (≥3 segments) - never '/',
// '/home', '/home/<user>', '/opt', etc. Always called with the path DockGate itself stored at deploy time.
async function removeRemoteDir(server, remoteDir) {
  const p = String(remoteDir || '').replace(/\/+$/, '');
  const segs = p.split('/').filter(Boolean);
  if (!p.startsWith('/') || p.includes('..') || segs.length < 3) {
    const e = new Error(`Refusing to delete an unsafe path: ${p || '(empty)'}`); e.statusCode = 400; throw e;
  }
  const r = await execRemote(server, `rm -rf ${shq(p)}`);
  if (r.code === 0) return p;
  // Some leftovers are root-owned: Docker bind-mount data dirs (postgres_data, caddy_data, ...) created by
  // containers running as root, which the SSH user can't remove. Fall back to a throwaway root container -
  // the Docker daemon runs as root - to delete them. Mount the PARENT and remove the target inside it.
  const parent = p.replace(/\/[^/]+$/, '') || '/';
  const base = p.split('/').pop();
  const dr = await execRemote(server, `docker run --rm -v ${shq(parent)}:/t alpine rm -rf ${shq('/t/' + base)} 2>&1`);
  if (dr.code !== 0) {
    const e = new Error('Remote rm failed (SSH user + root container both denied): ' + (dr.stdout || dr.stderr || r.stderr || r.stdout || '').trim());
    e.statusCode = 500; throw e;
  }
  return p;
}

// Write `core.sshCommand` into a remote repo's .git/config so that `git pull` works
// both from DockGate and from a manual terminal session on the server.
// Resolves $HOME to an absolute path so git can always find the key.
async function persistGitSshConfig(server, repoRoot, keyId) {
  if (!keyId || !repoRoot) return;
  await ensureRemoteKey(server, keyId);
  // Resolve absolute home path (git config stores literals, no shell expansion)
  const homeResult = await execRemote(server, 'printf %s "$HOME"');
  const home = (homeResult.stdout || '').trim();
  const absKeyPath = `${home}/.dockgate/keys/dg_key_${keyId}`;
  const sshCmd = `ssh -i "${absKeyPath}" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`;
  try {
    await execRemote(server, `cd ${shq(repoRoot)} && git config core.sshCommand ${shq(sshCmd)}`);
  } catch (e) {
    console.warn('[remote] Failed to persist git SSH config:', e.message);
  }
}

/**
 * Run a docker CLI command ON the remote host over the SSH session (works with password, key or key with
 * passphrase - the docker CLI's own ssh:// transport needs a key without passphrase). files: { name: text }
 * are written with SFTP into a private temp folder first (never on the command line), and "@name" in args
 * is replaced by that file's path. vars: { KEY: value } are exported from a file for ${KEY} in a stack file.
 * registryJson: a Docker config.json used for this command only. Returns { code, out }.
 */
function runDockerRemote(server, args, { files = {}, vars = null, registryJson = null } = {}, onData) {
  const run = (conn, cmd) => new Promise((resolve, reject) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return reject(err);
      let out = '';
      const on = (d) => { const t = d.toString(); out += t; if (onData) onData(t); };
      stream.on('data', on); stream.stderr.on('data', on);
      stream.on('close', (code) => resolve({ code: code || 0, out }));
    });
  });
  const quiet = (conn, cmd) => new Promise((resolve, reject) => {
    conn.exec(cmd, (err, stream) => { if (err) return reject(err); let o = ''; stream.on('data', d => { o += d; }); stream.stderr.on('data', () => {}); stream.on('close', (code) => resolve({ code, out: o.trim() })); });
  });
  return withConn(server, async (conn) => {
    const t = await quiet(conn, 'umask 077 && mktemp -d "${TMPDIR:-/tmp}/dockgate.XXXXXX"');
    if (t.code !== 0 || !t.out.startsWith('/')) throw new Error('Could not make a temp folder on the server');
    const dir = t.out;
    try {
      const put = { ...files };
      if (registryJson) put['config.json'] = registryJson;
      if (vars && Object.keys(vars).length) put.vars = Object.entries(vars).map(([k, v]) => `export ${k}=${shq(v)}`).join('\n') + '\n';
      if (Object.keys(put).length) {
        const sftp = await new Promise((res, rej) => conn.sftp((e, x) => (e ? rej(e) : res(x))));
        for (const [n, text] of Object.entries(put)) await new Promise((res, rej) => sftp.writeFile(`${dir}/${n}`, String(text), { mode: 0o600 }, (e) => (e ? rej(e) : res())));
        try { sftp.end(); } catch (e) { /* closed */ }
      }
      const argv = args.map(a => (typeof a === 'string' && a.startsWith('@') && files[a.slice(1)] !== undefined ? shq(`${dir}/${a.slice(1)}`) : shq(a))).join(' ');
      const pre = `${put.vars ? `. ${shq(dir + '/vars')} && ` : ''}${registryJson ? `DOCKER_CONFIG=${shq(dir)} ` : ''}`;
      return await run(conn, `${pre}docker ${argv}`);
    } finally { await quiet(conn, `rm -rf ${shq(dir)}`).catch(() => {}); }
  });
}

module.exports = { composeReason, runDockerRemote,
  getActiveRemoteServer, execRemote, resolveRemotePath, checkComposeAvailable, checkGitAvailable,
  ensureRemoteKey, removeRemoteKey, runGitOnRemote, persistGitSshConfig,
  uploadDirToRemote, runComposeInRemoteDir, removeRemoteDir, shq, withSftp,
};

