const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const dockerService = require('../docker');
const { logAction } = require('../audit');
const { execFile, spawn } = require('child_process');
const util = require('util');
const crypto = require('crypto');
const execFileAsync = util.promisify(execFile);
const { buildCliEnv } = require('../remote-cli-env');
const remoteCompose = require('../remote-compose');
const fileManager = require('../file-manager');
const sshKeys = require('../ssh-keys');
const {
  COMPOSE_DIR, COMPOSE_FILENAMES, validateProjectName, managedDir, safeRelPath, findComposeFile, findComposeFiles,
  readDeployMeta, writeDeployMeta, deployMetaPath, remoteProjectCtx, STACKS_DIR, stacksAvailable, localStacksFolder, projectFilesDir, mirrorOf, filesLiveOf,
} = require('./compose-shared');
const Mirror = require('../mirror');
const { sshAdapter } = require('../mirror-ssh');

// ---- Git deploy (#2-B) helpers ----
// Non-interactive git (no credential/host prompts). An access token is never part of a URL or a command line: git
// gets it from DockGate's credential helper, out of the environment of that one git run (git-cred, Phase 4 review I3).
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new' };
const GC = require('../git-cred');
// Deploy Phase 4: a Git access token lives in git-access only (encrypted in the database) - never in a record file
// (.dockgate-git.json) or a checkout's .git/config, where the project's containers or a server login could read it -
// and it is given to the host of its repository only (Phase 4 review I2).
/** Keep a project's token, bound to the host of repoUrl. A failure is logged: what was deployed stays deployed. */
function keepToken(serverId, project, token, repoUrl) {
  if (!token) return;
  try { require('../git-access').set(serverId || 'local', project, { method: 'token', token, host: GC.hostOf(repoUrl) }); }
  catch (e) { console.warn('[git-tokens]', `${project}: the access token was not kept (${e.message})`); }
}
/** The token of a project as text (to hide it in messages): an older record's own (until migrated), else git-access's. */
function tokenOf(serverId, project, meta) {
  return (meta && meta.token) || require('../git-access').get(serverId || 'local', project).token || '';
}
/** The credentials (git-cred) for a token typed with a repository URL: an https URL only. */
const credOfToken = (token, url) => GC.credForUrl(token, url);
/** A record of DockGate's for this project (a token without its host may be bound to it on first use). */
const hasRecord = (name) => !!(readGitMeta(name) || readDeployMeta(name));
/** An older record's own token, for the host of the record's repository only (second review, minor 3). */
function legacyCred(token, recordUrl, url) {
  const GA = require('../git-access');
  const want = GA.toHttps(url);
  return GC.hostOf(want) && GC.hostOf(want) === GC.hostOf(GA.toHttps(recordUrl)) ? credOfToken(token, want) : null;
}
/** A project's credentials for fetching `url`: an older record's own token (until migrated), else git-access's - for its own host. */
function projectCred(serverId, project, url, meta) {
  const GA = require('../git-access');
  if (meta && meta.token) return legacyCred(meta.token, meta.repoUrl, url);
  return GA.credFor(serverId || 'local', project, url, { bind: hasRecord(project) });
}
/** git here, with credentials (git-cred) or an SSH key from the store (gitWithKey) - never a token in the arguments. */
function gitCred(keyId, cred, args, opts = {}) {
  if (keyId) return gitWithKey(keyId, args, opts);
  return gitRun([...GC.args(cred), ...args], { ...opts, env: { ...GIT_ENV, ...GC.env(cred) } });
}
/** A URL without its user:password@ part. */
const plainUrl = (url) => String(url || '').replace(/^(https?:\/\/)[^/@]+@/i, '$1');
/**
 * A URL and the credentials inside it: https://user:token@host/... -> { url: 'https://host/...', token }. The token is
 * user:token, or the token alone under a user name hosts use for tokens; a user name alone is no token (dropped).
 */
function splitUrlCred(repoUrl) {
  const s = String(repoUrl || '').trim();
  const m = /^(https?:\/\/)([^/@]+)@(.*)$/i.exec(s);
  if (!m) return { url: s, token: '', user: '' };
  let cred = m[2];
  try { cred = decodeURIComponent(cred); } catch (e) { /* a raw % stays as it was typed */ }
  // a user name alone stays in the URL (Bitbucket / GitLab clone URLs; a server's helper may key on it) - user: that
  // name, which in an origin written by DockGate up to 2.93.116 IS the token (https://<token>@host)
  if (!cred.includes(':')) return { url: s, token: '', user: cred };
  return { url: m[1] + m[3], token: cred.replace(/^(oauth2|x-access-token|x-token-auth):/i, ''), user: '' };
}
const httpErr = (statusCode, message) => Object.assign(new Error(message), { statusCode });
/**
 * A repository URL and token as the deploy form sends them (Phase 4 review I7): credentials typed into the URL
 * (https://user:token@host/...) are taken out - the URL is kept plain everywhere, they become the token. A token is
 * checked as git-access checks it, and goes over https only. Returns { repoUrl, token }.
 */
function gitInput({ repoUrl, token = '', keyId = '' }) {
  const split = splitUrlCred(repoUrl);
  const url = split.url;
  let t = String(token || '').trim();
  if (!t && !keyId) t = split.token;
  if (keyId) return { repoUrl: url, token: '' };
  if (t && (/\s/.test(t) || t.length > 500)) throw httpErr(400, 'That does not look like an access token');
  if (t && /^http:\/\//i.test(url)) throw httpErr(400, 'An access token is sent over https only - use the repository\'s https:// URL');
  return { repoUrl: url, token: /^https:\/\//i.test(url) ? t : '' }; // an SSH URL: a token has no use there (as before)
}
/**
 * At start: every record that still holds a token - in its token field, or typed into its repository URL (I7) - gives
 * it to git-access (bound to the repository's host) and loses it; the local checkout's origin gets the plain URL when
 * it carries that same token (other credentials there are not DockGate's to remove). A remote checkout's origin is
 * cleaned on its next fetch (gitSourceFor) - no SSH at start. A token git-access kept before hosts were kept gets the
 * record's host. An http:// repository keeps what it has: a token is never sent over plain http, and taking it away
 * would cut the stack off its repository (the log says to use https). Returns how many records moved.
 */
function migrateGitTokens() {
  let moved = 0, names = [];
  try { names = fs.readdirSync(COMPOSE_DIR); } catch (e) { return 0; } // no projects yet
  const GA = require('../git-access');
  const { execFileSync } = require('child_process');
  const git = (args) => String(execFileSync('git', args, { encoding: 'utf8', timeout: 15000, env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] })).trim();
  for (const name of names) {
    if (!validateProjectName(name)) continue;
    const gm = readGitMeta(name);
    if (!gm) continue;
    try {
      const dm = readDeployMeta(name);
      const sid = gm.serverId || (dm && dm.serverId) || 'local';
      const split = splitUrlCred(gm.repoUrl);
      const token = gm.token || split.token;
      if (!token) { if (gm.repoUrl) GA.bindHost(sid, name, split.url); continue; }
      if (!/^https:\/\//i.test(split.url)) { console.warn('[git-tokens]', `${name}: the repository is reached over plain http with credentials in DockGate's record - change it to https`); continue; }
      GA.set(sid, name, { method: 'token', token, host: GC.hostOf(split.url) }); // throws: the record keeps its token
      const { token: _t, ...rest } = gm; // eslint-disable-line no-unused-vars
      fs.writeFileSync(gitMetaPath(name), JSON.stringify({ ...rest, repoUrl: split.url }, null, 2), { mode: 0o600 });
      moved++;
      // the checkout: its top folder (a single stack's record may point at a subfolder of it)
      const local = sid === 'local' ? (gm.localDir || (dm && dm.workingDir) || managedDir(name)) : (mirrorOf(name) || {}).localDir;
      if (!local || !fs.existsSync(local)) continue;
      let root = ''; try { root = git(['-C', local, 'rev-parse', '--show-toplevel']); } catch (e) { continue; } // not a checkout (any more)
      const origin = git(['-C', root, 'config', '--get', 'remote.origin.url']);
      const o = splitUrlCred(origin); // the token, or the token as the user name (how DockGate wrote it up to 2.93.116)
      if (o.token === token || o.user === token) git(['-C', root, 'remote', 'set-url', 'origin', plainUrl(origin)]);
    } catch (e) { console.warn('[git-tokens]', `${name}: ${GA.hideUrlAuth(e.message)}`); }
  }
  if (moved) console.log('[git-tokens]', `${moved} access token(s) moved out of the project records into DockGate's encrypted store`);
  return moved;
}

function redactToken(s, token) {
  return token ? String(s).split(token).join('***') : String(s);
}
// A project's record names its server, and its actions go there even while another server is in use (Git update,
// Sync, Move files, the mirror ...): that server's access password (auth/server-gate) must be given in this session too -
// the app-wide gate only checks the server in use. 403 { needsAccessPassword } -> the page asks for it (api.js).
router.use((req, res, next) => {
  const seg = String(req.path || '').split('/')[1] || '';
  if (!validateProjectName(seg)) return next();
  const dm = readDeployMeta(seg), gm = readGitMeta(seg);
  const sid = (dm && dm.serverId) || (gm && gm.serverId) || '';
  if (!sid || sid === 'local') return next();
  const gate = require('../auth/server-gate');
  if (gate.isUnlocked(gate.keyOfReq(req), sid)) return next();
  const row = require('../db').stmts.getServer.get(sid);
  const name = (row && (row.name || row.host)) || sid;
  res.status(403).json({ error: `This server (${name}) needs its access password in this session`, needsAccessPassword: true, serverId: sid, serverName: name });
});

function gitMetaPath(project) { return path.join(managedDir(project), '.dockgate-git.json'); }
function readGitMeta(project) {
  try { return JSON.parse(fs.readFileSync(gitMetaPath(project), 'utf8')); } catch (e) { return null; }
}

/**
 * A project DockGate already keeps under this name (its folder in COMPOSE_DIR is not empty), running or not, on any
 * server - names are one namespace for every server. null when the name is free. A first deploy must never land
 * on it: the local deploy used to rmSync the folder and the remote clone ran rm -rf on its folder.
 */
function existingProject(name) {
  let entries;
  try { entries = fs.readdirSync(managedDir(name)); } catch (e) { return null; }
  if (!entries.length) return null;
  const dm = readDeployMeta(name), gm = readGitMeta(name);
  const remoteRecord = (dm && dm.mode === 'remote') || (gm && gm.deployMode === 'remote');
  const serverId = (dm && dm.serverId) || (gm && gm.serverId) || (remoteRecord ? '' : 'local');
  if (!serverId) return { serverId: '', serverName: 'an SSH server (an old record that does not name it)' };
  let serverName = 'this DockGate host';
  if (serverId !== 'local') { try { const row = require('../db').stmts.getServer.get(serverId); serverName = (row && (row.name || row.host)) || serverId; } catch (e) { serverName = serverId; } }
  return { serverId, serverName };
}
function existingProjectError(name, hit) {
  return Object.assign(new Error(`A project named "${name}" already exists (on ${hit.serverName}, running or not) - pick another name, or delete that project first.`), { statusCode: 409, projectExists: true });
}

/** Throws 409 when a local folder exists and is not empty (a first deploy never writes into one). */
function assertLocalFolderFree(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (e) { return; } // missing: fine
  if (entries.length) throw Object.assign(new Error(`The folder ${dir} is not empty - DockGate does not overwrite it. Pick another folder, or use Connect to Git for a folder that is there.`), { statusCode: 409 });
}

const STACKS_MISSING = `"On the server" for this host needs the folder ${STACKS_DIR} inside DockGate's container: add "- ${STACKS_DIR}:${STACKS_DIR}" under volumes in DockGate's docker-compose.yml and restart DockGate`;

/**
 * Where a new project's files go (Deploy Phase 2a). target: { mode?: 'remote', place?: 'server' | 'dockgate', folder? };
 * server: the active SSH server, or null for this host. Returns { place, remote, folder[, localDir] }.
 * Local: 'server' = STACKS_DIR/<name> (or a folder inside STACKS_DIR), the default when STACKS_DIR is mounted;
 * 'dockgate' = DockGate's own folder. Remote: 'server' = ~/.dockgate/projects/<name> or a chosen absolute folder;
 * 'dockgate' = kept in DockGate (localDir) and copied to that server folder before each deploy (Phase 2b).
 * Folders must be missing or empty.
 */
/** A project recorded in STACKS_DIR whose folder contains `folder` or lies inside it, or null. */
function stacksProjectAround(folder) {
  let names = [];
  try { names = fs.readdirSync(COMPOSE_DIR); } catch (e) { return null; }
  for (const name of names) {
    if (!validateProjectName(name)) continue;
    const m = readDeployMeta(name);
    if (!m || m.mode !== 'local' || !m.workingDir) continue;
    const dir = path.resolve(m.workingDir);
    if (!dir.startsWith(STACKS_DIR + path.sep)) continue;
    if (folder === dir || folder.startsWith(dir + path.sep)) return { name, dir, inside: true };
    if (dir.startsWith(folder + path.sep)) return { name, dir, inside: false };
  }
  return null;
}

async function placeFor(target, server, name) {
  const t = target || {};
  if (server) {
    if (t.place !== undefined && t.place !== 'server' && t.place !== 'dockgate') throw Object.assign(new Error('place must be "server" or "dockgate"'), { statusCode: 400 });
    const want = t.folder || t.remotePath || `~/.dockgate/projects/${name}`;
    const folder = await remoteCompose.resolveRemotePath(server, want);
    if (!isSafeHostPath(folder) || folder.split('/').includes('..')) throw Object.assign(new Error('The folder on the server must be an absolute path without ".." (letters, digits, . _ - / @ + : =)'), { statusCode: 400 });
    // In DockGate (Deploy Phase 2b): DockGate's folder is the primary copy, `folder` on the server gets a copy before each deploy
    if (t.place === 'dockgate') return { place: 'dockgate', remote: true, folder, localDir: managedDir(name) };
    return { place: 'server', remote: true, folder };
  }
  const place = t.place || (stacksAvailable() ? 'server' : 'dockgate');
  if (place === 'dockgate') return { place, remote: false, folder: managedDir(name) };
  if (place !== 'server') throw Object.assign(new Error('place must be "server" or "dockgate"'), { statusCode: 400 });
  if (!stacksAvailable()) throw Object.assign(new Error(STACKS_MISSING), { statusCode: 400 });
  let folder = localStacksFolder(name);
  if (t.folder) {
    const f = String(t.folder);
    if (!path.isAbsolute(f) || f.split(/[\\/]/).includes('..')) throw Object.assign(new Error(`The folder must be an absolute path inside ${STACKS_DIR}`), { statusCode: 400 });
    folder = path.resolve(f);
    if (!folder.startsWith(STACKS_DIR + path.sep)) throw Object.assign(new Error(`The folder must be inside ${STACKS_DIR} (the folder this host shares with DockGate)`), { statusCode: 400 });
  }
  // no way out through a symlink: the nearest existing folder must really be inside STACKS_DIR
  let probe = folder;
  while (!fs.existsSync(probe) && probe !== STACKS_DIR) probe = path.dirname(probe);
  const realStacks = fs.realpathSync(STACKS_DIR), realProbe = fs.realpathSync(probe);
  if (realProbe !== realStacks && !realProbe.startsWith(realStacks + path.sep)) throw Object.assign(new Error(`The folder must be inside ${STACKS_DIR} - ${probe} leads somewhere else`), { statusCode: 400 });
  // not inside (or around) another project's folder: deleting one would remove the other
  const other = stacksProjectAround(folder);
  if (other) throw Object.assign(new Error(`${folder} is ${other.inside ? 'inside' : 'around'} the folder of project "${other.name}" (${other.dir}) - pick a folder of its own`), { statusCode: 409 });
  assertLocalFolderFree(folder);
  return { place: 'server', remote: false, folder };
}

/**
 * Throws 409 when `remotePath` on the server exists and is not empty: a first deploy never writes into (or clones
 * over) a folder that already holds something - DockGate used to rm -rf it.
 */
async function assertRemoteFolderFree(server, remotePath) {
  const p = remoteCompose.shq(remotePath);
  const r = await remoteCompose.execRemote(server, `if [ -e ${p} ]; then ls -A ${p} | head -n 1; fi`);
  if (String(r.stdout || '').trim()) {
    throw Object.assign(new Error(`The folder ${remotePath} on ${server.name || server.host} is not empty - DockGate does not overwrite it. Pick another folder, or use "Already on the server" (Adopt) for a project that is there, or Connect to Git for a folder without Git.`), { statusCode: 409 });
  }
}
// Run a git command; if a shallow (--depth) op is rejected by the server (dumb HTTP / old git), retry full.
async function gitRun(args, opts = {}) {
  const { onData, ...rest } = opts;
  if (onData) {
    // Streaming path (live progress) - git clone/fetch progress goes to stderr.
    return await new Promise((resolve, reject) => {
      const child = spawn('git', args, { env: GIT_ENV, ...rest });
      let out = ''; const ch = d => { const s = d.toString(); out += s; onData(s); };
      child.stdout.on('data', ch); child.stderr.on('data', ch);
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve({ stdout: out }) : reject(Object.assign(new Error(out.trim() || ('git exited ' + code)), { code })));
    });
  }
  try { return await execFileAsync('git', args, { env: GIT_ENV, maxBuffer: 16 * 1024 * 1024, ...rest }); }
  catch (e) {
    const msg = (e.stderr || e.message || '').toString();
    if (/shallow|dumb http/i.test(msg) && args.includes('--depth')) {
      const i = args.indexOf('--depth');
      const full = args.filter((_, idx) => idx !== i && idx !== i + 1);
      return await execFileAsync('git', full, { env: GIT_ENV, maxBuffer: 16 * 1024 * 1024, ...rest });
    }
    throw e;
  }
}

// Run a git command using a named SSH key from the store: materialize it to a temp 0600 file, point
// GIT_SSH_COMMAND at it, run, then shred. No keyId -> ordinary gitRun (token-in-URL / public repo).
async function gitWithKey(keyId, args, opts = {}) {
  if (!keyId) return gitRun(args, opts);
  const k = sshKeys.materializeToTemp(keyId);
  try {
    // git run as a checkout's owner (asOwner) must be able to read the key: it is that user's for this one run
    if (opts.uid != null) fs.chownSync(k.path, opts.uid, opts.gid);
    const env = { ...GIT_ENV, ...(opts.env || {}), GIT_SSH_COMMAND: `ssh -i ${k.path} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new` };
    return await gitRun(args, { ...opts, env });
  } finally { k.cleanup(); }
}

/**
 * git in a checkout here as the checkout's owner: DockGate runs as root in its container, and git refuses a folder of
 * another user ("detected dubious ownership") - DockGate does not turn that check off (a repository of another user
 * could then run commands as root through its config); it runs git as that user instead, so what git writes stays
 * theirs too. {} when there is nothing to change (not root, or the checkout is root's). The owner is the one of .git.
 */
function asOwner(dir) {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return {};
  let st;
  try { st = fs.statSync(path.join(dir, '.git')); } catch (e) { try { st = fs.statSync(dir); } catch (e2) { return {}; } }
  if (st.uid === 0) return {};
  // a home of that user's own: git reads $HOME/.gitconfig, and root's home is not readable for it
  const home = path.join(require('os').tmpdir(), `dg-git-home-${st.uid}`);
  try { fs.mkdirSync(home, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const h = fs.lstatSync(home);
  if (!h.isDirectory() || h.isSymbolicLink()) throw new Error(`${home} is not a folder DockGate made - git as uid ${st.uid} is not run`);
  if (h.uid !== st.uid) fs.chownSync(home, st.uid, st.gid);
  return { uid: st.uid, gid: st.gid, env: { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') } };
}

// DockGate-managed compose projects live here (created/edited from the UI).
// Best-effort extraction of services / external networks / build-flag from one compose file, via
// `docker compose config --format json`. Resilient: a parse failure (e.g. missing ${VAR}) is reported,
// not thrown, so the user can still pick the file.
async function scanComposeFile(baseDir, relPath) {
  const cwd = path.join(baseDir, path.posix.dirname(relPath));
  const file = path.posix.basename(relPath);
  const info = { path: relPath, dir: path.posix.dirname(relPath), services: [], externalNets: [], hasBuild: false, parseError: null };
  try {
    const { stdout } = await execFileAsync('docker', ['compose', '-f', file, 'config', '--format', 'json'], { cwd, maxBuffer: 8 * 1024 * 1024 });
    const cfg = JSON.parse(stdout);
    const svc = cfg.services || {};
    info.services = Object.keys(svc);
    info.hasBuild = info.services.some(s => svc[s] && svc[s].build);
    const nets = cfg.networks || {};
    info.externalNets = Object.entries(nets).filter(([, v]) => v && v.external).map(([k, v]) => (v && v.name) || k);
  } catch (e) {
    info.parseError = (e.stderr || e.message || 'parse failed').toString().split('\n')[0].slice(0, 200);
  }
  return info;
}

// Validate a compose file with `docker compose config -q` (throws with stderr if invalid)
async function validateComposeFile(cwd, file = 'docker-compose.yml') {
  await execFileAsync('docker', ['compose', '-f', file, 'config', '-q'], { cwd });
}

// Run docker compose command safely using execFile (no shell injection).
// env: registry creds (private image pull) + DOCKER_HOST=ssh when the active server is remote.
async function runCompose(project, action, cwd, onData) {
  const { env } = buildCliEnv(dockerService.getActiveServerId(), 'compose');
  const args = ['compose', '-p', project, ...action];
  if (!onData) {
    const { stdout, stderr } = await execFileAsync('docker', args, { cwd, env, maxBuffer: 4 * 1024 * 1024 });
    return stdout || stderr;
  }
  // Streaming variant - live output for the deploy console. Every other caller keeps the buffered path.
  return await new Promise((resolve, reject) => {
    const child = spawn('docker', args, { cwd, env });
    let out = '';
    const onChunk = (d) => { const s = d.toString(); out += s; onData(s); };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    child.on('error', reject);
    child.on('close', (code) => { if (code === 0) return resolve(out); const e = new Error('docker compose exited with code ' + code + remoteCompose.composeReason(out)); e.statusCode = 400; reject(e); });
  });
}

// Per stack: services whose image has a newer version (registry check, or already pulled but not recreated),
// and the last image update / roll back from DockGate - shown on the Compose stacks list.
async function annotateImageUpdates(list) {
  try {
    const IU = require('../image-updates');
    const serverId = dockerService.getActiveServerId() || 'local';
    const checks = new Map(IU.resultsFor(serverId).map(r => [r.image, r]));
    const stale = await IU.staleContainers(dockerService.docker).catch(() => new Map());
    const containers = await dockerService.docker.listContainers({ all: true });
    const { db } = require('../db');
    const lastRow = db.prepare("SELECT container_name, service, kind, status, from_version, to_version, from_image_id, to_image_id, error, finished_at FROM image_update_history WHERE server_id = ? AND project = ? AND status != 'running' ORDER BY id DESC LIMIT 1");
    for (const p of list) {
      const seen = new Set(); const ups = [];
      for (const c of containers) {
        const l = c.Labels || {};
        if (l['com.docker.compose.project'] !== p.name) continue;
        const svc = l['com.docker.compose.service'];
        if (!svc || seen.has(svc)) continue;
        const st = stale.get(c.Id), ck = checks.get(c.Image);
        if (st) { seen.add(svc); ups.push({ service: svc, pulled: true, to: st.version || null }); }
        else if (ck && ck.status === 'update') { seen.add(svc); ups.push({ service: svc, from: ck.local_version || null, to: ck.remote_version || null }); }
      }
      p.imageUpdates = ups;
      p.lastImageUpdate = lastRow.get(serverId, p.name) || null;
    }
  } catch (e) { /* the list works without it */ }
  return list;
}

/**
 * Sets the group of the rows of one server. server: the SSH server to ask where the checkouts of stacks without a Git
 * record are; undefined: not asked, null: this host.
 */
async function groupStacks(serverId, rows, server = undefined) {
  const PG = require('../project-groups');
  try {
    const checkouts = checkoutsOf(serverId);
    const dirOf = (p) => { const f = validateProjectName(p.name) ? projectFolder(p.name) : null; return (f && f.serverId === serverId && f.dir) || p.workingDir || ''; };
    const aroundOf = (dir) => checkoutIn(checkouts, dir);
    const unknown = rows.map(dirOf).filter(d => d && !aroundOf(d));
    const roots = server === undefined || unknown.length < 2 ? new Map()
      : await PG.checkoutRoots(serverId, unknown, { run: server ? (cmd) => remoteCompose.execRemote(server, cmd) : null });
    PG.groupRows(rows, { aroundOf, dirOf, planOf: (owner) => stacksOfProject(owner).map(s => s.name), rootOf: (dir) => roots.get(noSlash(dir)) || '' });
  } catch (e) { console.warn('[project-groups]', e.message); } // the list is shown without projects of several stacks
  return rows;
}
router._forgetCheckouts = () => require('../project-groups').forget();

router.get('/', async (req, res) => {
  try {
    const list = await annotateImageUpdates(await dockerService.listComposeProjects());
    // Projects moved to Swarm: marked (and listed, since their compose containers are gone).
    try {
      const SS = require('../swarm-stacks');
      for (const r of SS.stackRows()) {
        if (r.origin !== 'compose') continue; // stack files and containers moved to Swarm are not compose projects
        const part = SS.partialOf(r);
        const name = part ? part.project : r.name;
        const p = list.find(x => x.name === name);
        if (p) { p.onSwarm = true; if (part) p.swarmPart = { stack: r.name, services: part.services }; }
        else list.push({ name, onSwarm: true, services: [], running: 0, stopped: 0, total: 0, workingDir: (JSON.parse(r.location || '{}') || {}).cwd || '', configFiles: '' });
      }
    } catch (e) { /* Swarm off */ }
    const activeId = dockerService.getActiveServerId();
    if (fs.existsSync(COMPOSE_DIR)) {
      // Annotate running remote folder-deployed projects so the UI can show Update/etc.
      if (activeId !== 'local') for (const p of list) {
        const meta = readDeployMeta(p.name);
        if (meta && meta.mode === 'remote' && meta.serverId === activeId) { p.remote = true; p.deploySource = meta.source || 'folder'; }
      }
      // Annotate RUNNING LOCAL projects too, so a local git/folder deploy shows its git badge + ⤓ Pull / Update.
      // (Without this a running local project - already in the daemon list - never gets deploySource and the
      // git affordances stay hidden.)
      if (activeId === 'local') for (const p of list) {
        const meta = readDeployMeta(p.name);
        if (meta && meta.mode === 'local') p.deploySource = meta.source || 'folder';
      }
      // Merge in DOWN deploy-pointer projects for the active server (no containers -> not in the daemon list).
      // Covers staged (deployed with up:false) and stopped projects, both remote AND local.
      const seen = new Set(list.map(p => p.name));
      for (const name of fs.readdirSync(COMPOSE_DIR)) {
        if (seen.has(name) || !validateProjectName(name)) continue;
        const meta = readDeployMeta(name);
        if (!meta) continue;
        if (meta.mode === 'remote' && meta.serverId === activeId) {
          list.push({ name, workingDir: meta.remotePath, configFiles: meta.composeFile || '', services: [], running: 0, stopped: 0, total: 0, remote: true, deploySource: meta.source || 'folder' });
        } else if (meta.mode === 'local' && activeId === 'local') {
          list.push({ name, workingDir: meta.workingDir || '', configFiles: meta.composeFile || '', services: [], running: 0, stopped: 0, total: 0, deploySource: meta.source || 'folder' });
        }
      }
    }

    // Enrich all projects with accurate Git status (managed & external)
    for (const p of list) {
      // a project of this host whose recorded folder is gone (deleted or moved outside DockGate): said on its row
      const rec = activeId === 'local' && !p.otherServer ? readDeployMeta(p.name) : null;
      if (rec && rec.mode === 'local' && rec.workingDir && !fs.existsSync(rec.workingDir)) p.folderGone = true;
      const gitMeta = readGitMeta(p.name);
      if (gitMeta) {
        const targetServerId = gitMeta.serverId || 'local';
        if (targetServerId === activeId || (targetServerId === 'local' && activeId === 'local')) {
          p.isGit = true;
          p.deploySource = 'git';
          p.gitInfo = {
            repoUrl: gitMeta.repoUrl,
            branch: gitMeta.branch || 'main',
            deployedCommit: (gitMeta.deployedCommit || '').slice(0, 7),
            subdir: gitMeta.subdir || '',
            external: false
          };
        }
      } else if (p.deploySource === 'git') {
        p.isGit = true;
      } else if (activeId === 'local' && p.workingDir) {
        try {
          if (fs.existsSync(path.join(p.workingDir, '.git'))) {
            p.isGit = true;
            p.deploySource = p.deploySource || 'adopt';
            p.gitExternal = true;
            p.gitInfo = { external: true };
            // the same check Update from Git makes: git must read the checkout, else the row says why
            try { await gitInDir(null, p.workingDir, ['rev-parse', '--show-toplevel']); }
            catch (e) { p.gitProblem = gitProblem(e, p.workingDir, { hasGitDir: true }); }
          }
        } catch (e) { }
      } else {
        const cached = externalGitCache.get(activeId + ':' + p.name);
        if (cached && cached.result && cached.result.isGit && !cached.result.managed) {
          p.isGit = true;
          p.deploySource = p.deploySource || 'adopt';
          p.gitExternal = true;
          p.gitInfo = {
            repoUrl: cached.result.remoteUrl,
            branch: cached.result.branch || 'HEAD',
            external: true
          };
        }
      }
    }

    // Where each project's files live and where Move files can take them (Deploy Phase 2b)
    for (const p of list) { if (validateProjectName(p.name)) p.filesLive = filesLiveOf(p.name); }

    // One project per repository: the stacks of one checkout carry the same group (project-groups.js)
    await groupStacks(activeId || 'local', list, remoteCompose.getActiveRemoteServer());

    // Deploy Phase 2c-1: the projects table follows the records; ?server=all adds the other servers' projects (from
    // their records - no container state, the page offers to switch to that server)
    let rows = [];
    try { rows = require('../projects-index').refresh(); } catch (e) { console.warn('[projects-index]', e.message); }
    if (req.query.server === 'all') {
      const here = activeId || 'local';
      const names = {};
      for (const r of rows) {
        if (r.server_id === here) continue;
        if (!(r.server_id in names)) { const s = r.server_id === 'local' ? null : require('../db').stmts.getServer.get(r.server_id); names[r.server_id] = r.server_id === 'local' ? 'This DockGate host' : ((s && (s.name || s.host)) || r.server_id); }
        // a server with an access password not given in this session: its name only - no folders, no repositories
        const gate = require('../auth/server-gate');
        if (!gate.isUnlocked(gate.keyOfReq(req), r.server_id)) { list.push({ name: r.name, otherServer: { id: r.server_id, name: names[r.server_id] }, locked: true, services: [], running: 0, stopped: 0, total: 0 }); continue; }
        list.push({ name: r.name, otherServer: { id: r.server_id, name: names[r.server_id] }, workingDir: r.folder, configFiles: r.compose_file || '', services: [], running: 0, stopped: 0, total: 0,
          remote: r.mode === 'remote', deploySource: r.source || 'folder', isGit: !!r.repo_url, gitInfo: r.repo_url ? { repoUrl: r.repo_url, branch: r.branch || '', deployedCommit: String(r.deployed_commit || '').slice(0, 7) } : undefined,
          filesLive: { place: r.place, remote: r.mode === 'remote', folder: r.place === 'dockgate' && r.local_dir ? r.local_dir : r.folder, ...(r.mirror_root ? { serverFolder: r.mirror_root } : {}), move: null } });
      }
      // theirs too, from the records alone: a server that is not the one in use is not asked
      const others = list.filter(p => p.otherServer && !p.locked);
      for (const sid of new Set(others.map(p => p.otherServer.id))) await groupStacks(sid, others.filter(p => p.otherServer.id === sid));
    }

    res.json(list);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Where a new project's files can go on the server in use (Deploy Phase 2a) - the wizard's "Files live" choice.
router.get('/places', async (req, res) => {
  const server = remoteCompose.getActiveRemoteServer();
  if (server) {
    // whether git is on the server (cached a while): Deploy from Git says so where "On the server" is chosen. null = could not ask.
    const git = await remoteCompose.checkGitAvailable(server).catch((e) => { console.warn(`[places] git check on ${server.name || server.host} failed: ${e.message}`); return null; });
    return res.json({ remote: true, default: 'server', server: { available: true, folder: '~/.dockgate/projects', git }, dockgate: { available: true } });
  }
  const ok = stacksAvailable();
  res.json({ remote: false, default: ok ? 'server' : 'dockgate', server: { available: ok, folder: STACKS_DIR, ...(ok ? {} : { reason: STACKS_MISSING }) }, dockgate: { available: true } });
});

// List all background deploy jobs (running + recent) - powers the "Deploys" console on the Compose page.
// Defined BEFORE /:project so the literal path isn't captured as a project name. (deployJobs is defined
// further down but referenced at call time, which is always after module load.)
router.get('/deploy-jobs', (req, res) => {
  gcDeployJobs();
  const jobs = [...deployJobs.values()]
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(j => ({ id: j.id, project: j.project, status: j.status, phase: j.phase, steps: j.steps || [], startedAt: j.startedAt, finishedAt: j.finishedAt }));
  res.json(jobs);
});

// ---------------------------------------------------------------- an SSH key on another GitHub repository
// GitHub takes one SSH key as a deploy key into ONE repository only ("Key already in use"); the store lets a key be
// chosen for many projects, and every other repository then answers "Permission denied (publickey)". Where the key
// is used already is said wherever it is chosen and when git is refused. (A key on a GitHub account works for all
// of its repositories - DockGate can not tell, so it says it, it does not refuse.)
/** github.com/owner/repo (lower case, no .git) of a repository URL, '' when it can not be read. */
function repoIdOf(url) {
  const h = require('../git-access').toHttps(url);
  const m = /^https:\/\/(?:[^@/]*@)?([^/]+)\/(.+?)(?:\.git)?\/?$/i.exec(String(h || '').trim());
  return m ? `${m[1].toLowerCase()}/${m[2].toLowerCase()}` : '';
}
/**
 * The projects that use SSH key keyId for another GitHub repository than repoUrl: [{ project, serverId, repo }], and a
 * message that says where - '' when none. Only GitHub (GitLab, Bitbucket and Gitea take one key into many repositories).
 */
function keyUsedElsewhere(keyId, repoUrl, { except = null } = {}) {
  const want = repoIdOf(repoUrl);
  if (!keyId || !want.startsWith('github.com/')) return { others: [], message: '' };
  const found = new Map();
  let names = [];
  try { names = fs.readdirSync(COMPOSE_DIR); } catch (e) { names = []; } // no projects yet
  for (const name of names) {
    if (!validateProjectName(name) || name === except) continue;
    const gm = readGitMeta(name);
    if (gm && String(gm.keyId || '') === String(keyId) && gm.repoUrl) found.set(name, { project: name, serverId: gm.serverId || 'local', repo: repoIdOf(gm.repoUrl) });
  }
  for (const r of require('../git-access').projectsWithKey(keyId)) {
    if (r.project === except || found.has(r.project) || r.project.startsWith('dir:')) continue;
    const gm = readGitMeta(r.project);
    if (gm && gm.repoUrl) found.set(r.project, { project: r.project, serverId: r.serverId, repo: repoIdOf(gm.repoUrl) }); // no record of its repository: not compared
  }
  const others = [...found.values()].filter(o => o.repo && o.repo.startsWith('github.com/') && o.repo !== want);
  if (!others.length) return { others, message: '' };
  const where = others.slice(0, 5).map(o => `${o.project} (${o.repo.replace(/^github\.com\//, '')})`).join(', ') + (others.length > 5 ? ` and ${others.length - 5} more` : '');
  return { others, message: `This SSH key is already connected to ${where}. GitHub lets one deploy key into one repository only - choose or create another key for ${want.replace(/^github\.com\//, '')}, or use an access token. (A key on your GitHub account, not a deploy key, works for all your repositories.)` };
}
router._keyUsedElsewhere = keyUsedElsewhere;
router.get('/key-usages', (req, res) => {
  try {
    const q = req.query || {};
    res.json(keyUsedElsewhere(String(q.key || ''), String(q.repo || ''), { except: validateProjectName(String(q.project || '')) ? String(q.project) : null }));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ---------------------------------------------------------------- a key for one repository
// GitHub takes a deploy key into one repository only, so DockGate makes a key of its own for each repository: the
// public half is shown with the page of the host where it is added (read access is enough), then Test.
/** The page where a deploy key of the repository is added on its host; '' for another host. */
function deployKeyPage(url) {
  const id = repoIdOf(url);
  const m = /^([^/]+)\/(.+)$/.exec(id);
  if (!m) return '';
  const [, host, repo] = m;
  if (host === 'github.com') return `https://github.com/${repo}/settings/keys/new`;
  if (host === 'gitlab.com') return `https://gitlab.com/${repo}/-/settings/repository`;
  if (host === 'bitbucket.org') return `https://bitbucket.org/${repo}/admin/access-keys/`;
  return '';
}
// body { repoUrl } -> { key: { id, name, public_key, fingerprint }, repoUrl (its SSH form), addUrl }
router.post('/repo-key', async (req, res) => {
  try {
    const GA = require('../git-access');
    const raw = String((req.body || {}).repoUrl || '').trim();
    const sshUrl = GA.toSsh(raw);
    const id = repoIdOf(sshUrl);
    if (!id || !/^(ssh:\/\/|[\w.-]+@[\w.-]+:)/.test(sshUrl)) return res.status(400).json({ error: 'Type the repository URL first (git@github.com:owner/repo.git or https://github.com/owner/repo)' });
    const repo = id.replace(/^[^/]+\//, '');
    const key = await require('../ssh-keys').generate({ name: `deploy ${repo}`.slice(0, 80), description: `Deploy key for ${id} - made by DockGate for this one repository` });
    logAction({ req, resourceType: 'ssh-key', resourceId: String(key.id), resourceName: key.name, action: 'generate', details: { repository: id, forOneRepository: true } });
    res.json({ key, repoUrl: /\.git$/.test(sshUrl) ? sshUrl : `${sshUrl}.git`, addUrl: deployKeyPage(sshUrl) });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// ---------------------------------------------------------------- old records (Deploy Phase 5)
// DockGate's records of a server whose folder is gone (deleted or moved outside DockGate). The check asks the server once
// (an SSH call with every folder, one docker ps); removing takes DockGate's record only - a copy is kept first.
function recordsOf(serverId) {
  let names = [];
  try { names = fs.readdirSync(COMPOSE_DIR); } catch (e) { return []; }
  const out = [];
  for (const name of names) {
    if (!validateProjectName(name)) continue;
    const gm = readGitMeta(name), dm = readDeployMeta(name), mo = mirrorOf(name);
    if (!gm && !dm) continue;
    const sid = (gm && gm.serverId) || (dm && dm.serverId) || 'local';
    if (sid !== serverId) continue;
    // where its files are: DockGate's copy for a project kept in DockGate, else its folder on the server / this host
    const local = !!mo || sid === 'local';
    const folder = mo ? mo.localDir : sid === 'local' ? ((gm && gm.localDir) || (dm && dm.workingDir) || managedDir(name)) : ((dm && dm.remotePath) || (gm && gm.remotePath) || '');
    if (folder) out.push({ project: name, folder, local });
  }
  return out;
}
/** { project, folder, state: 'gone' | 'gone-running' | 'stopped', containers } for the records of a server that need a look. */
async function staleRecords(serverId) {
  const recs = recordsOf(serverId);
  if (!recs.length) return [];
  const server = serverId === 'local' ? null : require('../db').stmts.getServer.get(serverId);
  if (serverId !== 'local' && !server) throw httpErr(404, 'Server not found');
  // the folders on the server: one SSH call
  const remote = recs.filter(r => !r.local);
  const there = new Map(recs.filter(r => r.local).map(r => [r.project, fs.existsSync(r.folder)]));
  if (remote.length) {
    const r = await remoteCompose.execRemote(server, remote.map(x => `if [ -d ${remoteCompose.shq(x.folder)} ]; then echo Y; else echo N; fi`).join('; '));
    const ans = String(r.stdout || '').trim().split('\n');
    if (ans.length !== remote.length) throw httpErr(502, `The server did not answer for every folder (${(r.stderr || '').trim().slice(0, 200)})`);
    remote.forEach((x, i) => there.set(x.project, ans[i] === 'Y'));
  }
  // its containers (any state), by Compose project name
  const count = new Map();
  try {
    if (server) {
      const r = await remoteCompose.execRemote(server, `docker ps -a --format '{{.Label "com.docker.compose.project"}}'`);
      for (const n of String(r.stdout || '').split('\n').map(x => x.trim()).filter(Boolean)) count.set(n, (count.get(n) || 0) + 1);
    } else {
      for (const p of await dockerService.withServer('local', () => dockerService.listComposeProjects())) count.set(p.name, p.total || 0);
    }
  } catch (e) { throw httpErr(502, `The containers of the server could not be listed: ${e.message}`); }
  const out = [];
  for (const r of recs) {
    const containers = count.get(r.project) || 0, ok = there.get(r.project);
    if (!ok) out.push({ ...r, containers, state: containers ? 'gone-running' : 'gone' });
    else if (!containers) out.push({ ...r, containers, state: 'stopped' });
  }
  return out;
}
const staleServer = (req) => String((req.query && req.query.server) || (req.body && req.body.server) || dockerService.getActiveServerId() || 'local');
function staleGate(req, res, sid) {
  const gate = require('../auth/server-gate');
  if (sid !== 'local' && !gate.isUnlocked(gate.keyOfReq(req), sid)) { res.status(403).json({ error: 'This server needs its access password first', needsAccessPassword: true, server: sid }); return false; }
  return true;
}
// ---------------------------------------------------------------- Git health check (Deploy Phase 5)
// Every Git project of a server in one table: where its Git is, how DockGate reaches the repository, a key that is on
// another GitHub repository, and whether the repository answers now (git ls-remote, read only - nothing is changed).
async function gitHealthOf(project) {
  const ctx = await resolveProjectGitContext(project);
  if (!ctx || !ctx.isGit) {
    if (ctx && ctx.gitError) return { project, state: /not there any more/.test(ctx.gitError) ? 'gone' : 'error', problem: ctx.gitError, reach: null };
    return null; // not a Git project
  }
  const out = { project, ...gitCardFacts(project, ctx), state: 'ok', reach: null, problem: '' };
  const git = engineGitFor(ctx);
  try { await assertRootFor(ctx, git); } catch (e) { out.state = e.folderGone ? 'gone' : 'error'; out.problem = e.message; return out; }
  if (ctx.keyId) { const u = keyUsedElsewhere(ctx.keyId, ctx.repoUrl, { except: project }); if (u.message) out.keyConflict = u.message; }
  try { await git(['ls-remote', await gitSourceFor(ctx, git, { readOnly: true }), 'HEAD']); out.reach = 'ok'; }
  catch (e) {
    out.reach = 'failed';
    out.problem = require('../git-access').explain(redactToken(String(e.stderr || e.message || e), ctx.token)) + (out.keyConflict ? `\n > ${out.keyConflict}` : '');
  }
  // can a person on the server run git there (read only here; the window's Fix puts it right)
  try {
    const b = await byHandOf(ctx);
    out.byHand = b.applicable ? { works: !!b.works, blocked: b.blocked || null, reason: b.reason || '', canFix: !b.works && !b.blocked && b.plan.length > 0 } : { applicable: false };
  } catch (e) { out.byHand = { works: false, blocked: 'error', reason: e.message, canFix: false }; }
  return out;
}
// ---------------------------------------------------------------- git by hand on the server (git-by-hand.js)
/** Why "git by hand on the server" does not apply to this project, or '' when it does. */
function byHandNotApplicable(ctx) {
  if (ctx.mirror) return 'Kept in DockGate: the server gets the files only, with no .git - its Git runs in DockGate (Update from Git).';
  if (!ctx.server) return "On DockGate's own host git by hand uses that host user's own setup; DockGate's keys stay inside its container.";
  return '';
}
/** git-by-hand's io for a project on an SSH server: its kept connection, its key. */
function byHandIo(ctx) {
  return {
    root: ctx.repoRoot, keyId: ctx.keyId || '', token: ctx.keyId ? '' : (ctx.token || ''),
    run: (cmd) => require('../ssh-read').readOnServer(ctx.server, cmd, 45000, 'git by hand'),
    writeKey: () => remoteCompose.ensureRemoteKey(ctx.server, ctx.keyId, { force: true }),
  };
}
async function byHandOf(ctx) {
  const na = byHandNotApplicable(ctx);
  if (na) return { applicable: false, reason: na, plan: [] };
  return require('../git-by-hand').check(byHandIo(ctx));
}
// GET -> what check() says (read only). POST -> fix(): only the clone's .git/config and DockGate's key file.
router.get('/:project/git/by-hand', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const ctx = await resolveProjectGitContext(req.params.project);
    if (!ctx || !ctx.isGit) return res.status(400).json({ error: notGitMessage(ctx) });
    res.json(await byHandOf(ctx));
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});
router.post('/:project/git/by-hand', async (req, res) => {
  const project = req.params.project;
  let release = () => {};
  try {
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const ctx = await resolveProjectGitContext(project);
    if (!ctx || !ctx.isGit) return res.status(400).json({ error: notGitMessage(ctx) });
    const na = byHandNotApplicable(ctx);
    if (na) return res.status(400).json({ error: na });
    release = takeGitLock(ctx.serverId, project); // not while an update moves the same checkout
    const r = await require('../git-by-hand').fix(byHandIo(ctx));
    logAction({ req, server: ctx.serverId, resourceId: project, resourceType: 'compose', resourceName: project, action: 'git-by-hand', details: { works: r.works, changed: r.changed.map(p => p.id), rolledBack: r.rolledBack } });
    res.json(r);
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
  finally { release(); }
});

router.get('/git-health', async (req, res) => {
  try {
    const sid = staleServer(req);
    if (!staleGate(req, res, sid)) return;
    const names = recordsOf(sid).map(r => r.project);
    const out = [];
    let next = 0;
    const worker = async () => { while (next < names.length) { const n = names[next++]; try { const r = await gitHealthOf(n); if (r) out.push(r); } catch (e) { out.push({ project: n, state: 'error', problem: e.message, reach: null }); } } };
    await Promise.all([worker(), worker(), worker()]);
    out.sort((a, b) => a.project.localeCompare(b.project));
    res.json({ server: sid, projects: out });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

router.get('/stale', async (req, res) => {
  try {
    const sid = staleServer(req);
    if (!staleGate(req, res, sid)) return;
    res.json({ server: sid, records: await staleRecords(sid) });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});
// body { server, projects } -> { removed, refused: [{ project, reason }], backup }. Each is checked again here: only a
// record whose folder is gone and that has no containers goes, and only when DockGate's folder of it holds nothing else.
router.post('/stale/remove', async (req, res) => {
  try {
    const sid = staleServer(req);
    if (!staleGate(req, res, sid)) return;
    const want = [...new Set((Array.isArray((req.body || {}).projects) ? req.body.projects : []).map(String))].filter(validateProjectName);
    if (!want.length) return res.status(400).json({ error: 'Choose the records to remove' });
    const state = new Map((await staleRecords(sid)).map(r => [r.project, r]));
    const removed = [], refused = [];
    let backup = null;
    for (const name of want) {
      const r = state.get(name);
      if (!r || r.state !== 'gone') { refused.push({ project: name, reason: !r ? 'its folder is there' : r.state === 'gone-running' ? 'it still has containers' : 'its folder is there' }); continue; }
      const dir = managedDir(name);
      const own = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
      if (own.some(f => !/^\.dockgate-/.test(f))) { refused.push({ project: name, reason: `DockGate's folder of it (${dir}) holds other files - use Delete` }); continue; }
      try {
        if (!backup) { backup = path.join(path.dirname(COMPOSE_DIR), 'backups', `records-removed-${Date.now()}`); fs.mkdirSync(backup, { recursive: true, mode: 0o700 }); }
        fs.mkdirSync(path.join(backup, name), { mode: 0o700 });
        for (const f of own) fs.copyFileSync(path.join(dir, f), path.join(backup, name, f));
        require('../git-access').remove(sid, name);
        try { require('../db').stmts.clearGitHold.run(sid, name); } catch (e) { console.warn('[records]', `${name}: its hold was not cleared (${e.message})`); }
        fs.rmSync(dir, { recursive: true, force: true });
        removed.push(name);
        logAction({ req, server: sid, resourceId: name, resourceType: 'compose', resourceName: name, action: 'remove-record', details: { folder: r.folder, copy: path.join(backup, name) } });
      } catch (e) { refused.push({ project: name, reason: e.message }); }
    }
    if (removed.length) { try { require('../projects-index').refresh(); } catch (e) { console.warn('[projects-index]', e.message); } }
    res.json({ removed, refused, backup });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

router.get('/:project', async (req, res) => {
  try { res.json(await dockerService.getComposeProject(req.params.project)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// Compose commands run the host `docker compose` CLI in a working dir on DockGate's filesystem.
// Local -> the local daemon. Remote SSH host > DOCKER_HOST=ssh:// (buildCliEnv) targets that daemon,
// but the compose file must be local, so only DockGate-managed projects can be (re)deployed remotely.
// Resolve where a compose project's command runs (remote-native folder, legacy remote-managed, or local
// working/managed dir) and execute it - STREAMED when onData is given. Throws (with statusCode) on bad state.
// Resolve the compose file(s) + cwd to drive a per-project action - so every action passes `-f <file>` and
// works regardless of the file's NAME (docker-compose.greennec.yaml) or LOCATION (a subdir). Without this,
// `docker compose -p <project> <action>` auto-detects only the 4 standard names in the cwd and fails with
// "no configuration file provided: not found" for everything else. Precedence (most authoritative first):
//   1) deploy-meta .composeFile (survives a fully-down project)  2) git-meta .composeFile (+subdir)
//   3) docker config_files label (CSV -> multi -f; running only; UNTRUSTED -> isSafeHostPath-validated)
//   4) filesystem discovery (findComposeFile -> recursive findComposeFiles; local only)  5) fail-closed.
// Each file is reduced to (cwd = its dir, -f = basename) so relative build contexts / bind-mounts resolve
// exactly as they did at deploy time.
// Every compose command DockGate runs goes through here, so DockGate's override (replicas and the fixes a replica
// needs - server/compose-scale.js) is appended last; the user's files are never written.
async function resolveComposeFiles(project) {
  const r = await resolveComposeFilesBase(project);
  if (r && r.files && r.files.length) {
    const CS = require('../compose-scale');
    // After an up with the override, Compose lists it in the container labels too; that entry is dropped here
    // (the label gives it relative to the project folder) and the real path is added once.
    r.files = r.files.filter(f => path.posix.basename(f) !== CS.FILE);
    const ov = CS.overrideFor(dockerService.getActiveServerId() || 'local', project);
    if (ov) { r.files = [...r.files, ov]; r.override = ov; }
    if (!r.files.length) return { files: [], reason: r.reason || 'DockGate can not find the compose files of this project' };
  }
  return r;
}
async function resolveComposeFilesBase(project) {
  const isLocal = dockerService.isLocalActive();
  const server = remoteCompose.getActiveRemoteServer();
  const activeId = dockerService.getActiveServerId();
  const proj = await dockerService.getComposeProject(project).catch(() => ({}));
  const meta = readDeployMeta(project);
  const gitMeta = readGitMeta(project);
  const mDir = managedDir(project);
  const norm = (file, baseCwd) => {
    const abs = path.posix.isAbsolute(file) ? file : path.posix.join(String(baseCwd || '').replace(/\/+$/, ''), file);
    return { cwd: path.posix.dirname(abs), file: path.posix.basename(abs), abs };
  };
  // 1) deploy-meta
  if (meta && meta.composeFile) {
    if (meta.mode === 'remote' && server && meta.serverId === activeId) {
      const n = norm(meta.composeFile, meta.remotePath || '');
      const mo = mirrorOf(project); // kept in DockGate: the runners copy it to the server before Compose reads the files
      return { files: [n.file], cwd: n.cwd || meta.remotePath, server, remote: true, source: 'deploy metadata', ...(mo ? { mirror: { server, localDir: mo.localDir, mirrorRoot: mo.mirrorRoot } } : {}) };
    }
    if (meta.mode === 'local' && isLocal) {
      const n = norm(meta.composeFile, meta.workingDir || mDir);
      return { files: [n.file], cwd: n.cwd, server: null, remote: false, source: 'deploy metadata' };
    }
  }
  // 2) git-meta (local managed git)
  if (gitMeta && gitMeta.composeFile && isLocal) {
    const n = norm(gitMeta.composeFile, gitMeta.subdir ? path.join(mDir, gitMeta.subdir) : mDir);
    return { files: [n.file], cwd: n.cwd, server: null, remote: false, source: 'git metadata' };
  }
  // 3) docker config_files label (running project) - CSV; untrusted -> validate
  const cfg = String(proj.configFiles || '').split(',').map(s => s.trim()).filter(Boolean);
  const wd = proj.workingDir;
  if (cfg.length && wd) {
    const normd = cfg.map(f => norm(f, wd));
    if (!isSafeHostPath(wd) || !normd.every(n => isSafeHostPath(n.abs))) return { files: [], reason: 'The compose file path in the container labels is not safe to operate on.' };
    // A project written in the editor / from a template on a remote server keeps its files in DockGate (it was
    // started with DOCKER_HOST=ssh), so its label points at DockGate's own folder: run it from there, not cd over SSH.
    const inDockGate = path.resolve(wd) === mDir || path.resolve(wd).startsWith(mDir + path.sep);
    const remote = !isLocal && !(inDockGate && fs.existsSync(wd));
    return { files: normd.map(n => n.file), cwd: normd[0].cwd, server: remote ? (server || null) : null, remote, source: 'docker label' };
  }
  // 4) filesystem discovery (LOCAL only - can't fs-scan an unknown remote path here)
  if (isLocal) {
    const base = (wd && isSafeHostPath(wd)) ? wd : (findComposeFile(mDir) ? mDir : null);
    if (base) {
      const std = findComposeFile(base);
      if (std) return { files: [std], cwd: base, server: null, remote: false, source: 'discovered on disk' };
      const found = findComposeFiles(base);
      if (found.length) { const n = norm(found[0], base); return { files: [n.file], cwd: n.cwd, server: null, remote: false, source: 'discovered on disk' }; }
    }
  }
  // 5) fail-closed - never fall through to a bare `docker compose` (the old cryptic-error bug)
  return { files: [], reason: `DockGate cannot determine which compose file to use for "${project}". It is down/external and there is no record - bring it up once from its folder, or adopt/redeploy it, so the compose file is recorded.` };
}

// ---- Projects kept in DockGate for an SSH server (Deploy Phase 2b): copied to the server before Compose reads files ----
// Compose verbs that read the project's files on the server; down / ps / logs / config ... copy nothing.
const MIRROR_VERBS = new Set(['up', 'create', 'build', 'pull', 'restart', 'start', 'run']);
const FLAGS_WITH_VALUE = new Set(['-f', '--file', '-p', '--project-name', '--profile', '--env-file', '--project-directory']);
/** The Compose verb of an argument list (`-f x up -d` -> up). */
function composeVerb(args) {
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (FLAGS_WITH_VALUE.has(a)) { i++; continue; }
    if (!a.startsWith('-')) return a;
  }
  return '';
}
/** The mirror adapter of a server folder - replaced in tests (a local folder stands in for the server). */
router.mirrorAdapterFor = (server, root) => sshAdapter(server, root);
/** The mirror of a project by its record (any server, not only the active one): { server, localDir, mirrorRoot } or null. */
function mirrorFor(project) {
  const mo = mirrorOf(project);
  if (!mo) return null;
  const server = require('../db').stmts.getServer.get(mo.serverId);
  if (!server) throw Object.assign(new Error(`The server of ${project} ("${mo.serverId}") is not in DockGate any more`), { statusCode: 400 });
  return { server, localDir: mo.localDir, mirrorRoot: mo.mirrorRoot };
}
/**
 * Copy DockGate's copy of a mirrored project to its server folder (one copy per folder at a time). choice: undefined
 * (a change made by hand on the server refuses with 409 { mirrorDrift }), 'overwrite' or 'keep'.
 */
async function pushMirror(mirror, { choice, onData } = {}) {
  const release = Mirror.lockMirror(`${mirror.server.id}:${mirror.mirrorRoot}`);
  try {
    let commit = '';
    if (fs.existsSync(path.join(mirror.localDir, '.git'))) { try { commit = (await gitRun(['-C', mirror.localDir, 'rev-parse', 'HEAD'])).stdout.trim(); } catch (e) { /* no commit yet: .dockgate-commit stays empty */ } }
    return await Mirror.applyMirror(router.mirrorAdapterFor(mirror.server, mirror.mirrorRoot), mirror.localDir, { choice, commit, log: (m) => { if (onData) onData(m); } });
  } finally { release(); }
}
/** Before a job starts: a mirrored project with a change made by hand on the server and no choice -> 409 now, not in the job. */
async function mirrorPrecheck(project, choice) {
  if (choice || !validateProjectName(project)) return;
  const mirror = mirrorFor(project);
  if (!mirror) return;
  const plan = await Mirror.checkMirror(router.mirrorAdapterFor(mirror.server, mirror.mirrorRoot), mirror.localDir);
  if (plan.drift.length) throw Object.assign(new Error(`The server copy of ${project} was changed by hand since DockGate last copied it - choose to overwrite it or keep the server's version`), { statusCode: 409, mirrorDrift: plan.drift });
}
/** An error as the JSON answer, with the drift list when there is one. */
const errorBody = (err) => ({ error: err.message, ...(err.mirrorDrift ? { mirrorDrift: err.mirrorDrift } : {}) });

async function execComposeAction(projectName, action, onData, opts = {}) {
  const r = await resolveComposeFiles(projectName);
  if (!r.files.length) { const e = new Error(r.reason || 'Cannot determine the compose file for this project.'); e.statusCode = 400; throw e; }
  return runResolved(r, projectName, action, onData, opts);
}
// Run compose against an already resolved location (Swarm keeps it, because after `compose down` the
// container labels that point at the files are gone). opts.mirror: the choice for a mirrored project's drift.
async function runResolved(r, projectName, action, onData, opts = {}) {
  if (r.mirror && MIRROR_VERBS.has(composeVerb(action))) await pushMirror(r.mirror, { choice: opts.mirror, onData });
  const fullAction = [...r.files.flatMap(f => ['-f', f]), ...action];
  if (r.remote) return await remoteCompose.runComposeInRemoteDir(r.server, r.cwd, projectName, fullAction, onData);
  return await runCompose(projectName, fullAction, r.cwd, onData);
}

// Synchronous compose action (fast ops: down/restart) -> run and return the output as JSON.
async function runComposeAction(req, res, action, label) {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const output = await execComposeAction(req.params.project, action, null, { mirror: (req.body || {}).mirror });
    logAction({ req, server: dockerService.isLocalActive() ? undefined : dockerService.getActiveServerId(), resourceId: req.params.project, resourceType: 'compose', resourceName: req.params.project, action: label, details: output });
    res.json({ success: true, output });
  } catch (err) { res.status(err.statusCode || 500).json(errorBody(err)); }
}

/**
 * A Git project DockGate keeps was started (Up / Rebuild) from its checkout: the checkout's commit is the deployed one
 * now - a "pulled, not started" commit stops being offered (the NOT STARTED badge goes). Best-effort, logged.
 */
async function markStarted(project) {
  try {
    const ctx = await resolveProjectGitContext(project);
    if (!ctx || !ctx.isGit || ctx.type !== 'managed') return;
    const head = (await engineGitFor(ctx)(['rev-parse', 'HEAD'])).trim();
    if (head) { writeManagedGitMeta(project, { deployedCommit: head, checkoutCommit: head }); gitStatusCache.delete(project); }
  } catch (e) { console.warn('[git-status]', `could not record the started commit of ${project}: ${e.message}`); }
}

// Background compose action (long ops: up/pull/build/rebuild) -> live per-step console (deployJobs), like deploy.
async function startComposeActionJob(req, res, action, label) {
  if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
  const choice = (req.body || {}).mirror;
  if (MIRROR_VERBS.has(composeVerb(action))) {
    try { await mirrorPrecheck(req.params.project, choice); } catch (err) { return res.status(err.statusCode || 500).json(errorBody(err)); }
  }
  gcDeployJobs();
  const projectName = req.params.project, reqIp = req.ip;
  const job = { id: crypto.randomBytes(8).toString('hex'), project: projectName, status: 'running', phase: 'starting', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null };
  deployJobs.set(job.id, job);
  (async () => {
    const stream = (c) => jobStream(job, c);
    job.steps = [{ id: 'action', label, status: 'pending' }];
    try {
      setStep(job, 'action', 'running'); job.phase = label; jobLog(job, `$ docker compose ${action.join(' ')}`);
      await execComposeAction(projectName, action, stream, { mirror: choice });
      // Up / Rebuild started the checkout's commit - of a project with several stacks only this one runs it
      if (composeVerb(action) === 'up' && planStacks(projectName).length < 2) await markStarted(projectName);
      setStep(job, 'action', 'done'); job.phase = 'done'; job.status = 'done'; jobLog(job, '✓ Done'); job.finishedAt = Date.now();
      logAction({ sourceIp: reqIp, server: dockerService.isLocalActive() ? 'local' : dockerService.getActiveServerId(), resourceId: projectName, resourceType: 'compose', resourceName: projectName, action: label });
    } catch (err) {
      setStep(job, 'action', 'failed'); job.status = 'error'; job.phase = 'error'; job.error = (err.stderr || err.message || 'failed').toString(); jobLog(job, '✗ ' + job.error); job.finishedAt = Date.now();
    }
  })();
  res.json({ jobId: job.id, project: projectName });
}

/**
 * Up / Down / Restart of several stacks as one job - the buttons of a project with several stacks. body.stacks: the names
 * the person saw, in order (Down goes backwards). A stack that fails does not hold up the others; the job says which.
 * :project - the name with the Git record, else the first stack.
 */
const STACKS_ACTIONS = { up: ['up', '-d'], down: ['down'], restart: ['restart'] };
const MAX_STACKS = 50;
router.post('/:project/stacks/:action', async (req, res) => {
  let job = null;
  try {
    const project = req.params.project, verb = req.params.action, { stacks, mirror: choice } = req.body || {};
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    if (!Object.hasOwn(STACKS_ACTIONS, verb)) return res.status(400).json({ error: 'Unknown action' });
    if (!Array.isArray(stacks) || !stacks.length || stacks.length > MAX_STACKS || !stacks.every(n => typeof n === 'string' && validateProjectName(n))) return res.status(400).json({ error: 'Which stacks?' });
    const sid = dockerService.getActiveServerId() || 'local';
    const elsewhere = [project, ...stacks].find(n => { const f = projectFolder(n); return f && f.serverId !== sid; });
    if (elsewhere) return res.status(400).json({ error: `${elsewhere} is on another server - switch to it first` });
    if (projectBusy(project)) return res.status(409).json({ error: `A job for ${project} is running - wait for it to finish` });
    const action = STACKS_ACTIONS[verb], names = [...new Set(stacks)];
    if (verb === 'down') names.reverse();
    if (MIRROR_VERBS.has(verb)) for (const n of names) await mirrorPrecheck(n, choice);
    gcDeployJobs();
    job = { id: crypto.randomBytes(8).toString('hex'), project, kind: verb, status: 'running', phase: verb, log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null,
      steps: names.map(n => ({ id: n, label: n, status: 'pending' })), details: { trigger: 'manual', by: req.userId || null, whole: true }, sourceIp: req.ip,
      _recorded: verb !== 'up' }; // the deploy history lists what was started, not a Down
    deployJobs.set(job.id, job);
    res.json({ jobId: job.id, project });
    const failed = [];
    for (const n of names) {
      if (verb !== 'down' && require('../swarm-stacks').stackOfProject(n)) { setStep(job, n, 'skipped'); jobLog(job, `${n}: runs on Swarm - manage it in Swarm > Stacks\n`); continue; }
      setStep(job, n, 'running'); jobLog(job, `\n$ [${n}] docker compose ${action.join(' ')}`);
      try {
        if (verb === 'down') await require('../compose-scale').pauseKeep(sid, n); // "stop it": Keep running must not make it again
        await dockerService.withServer(sid, () => execComposeAction(n, action, (c) => jobStream(job, c), { mirror: choice }));
        setStep(job, n, 'done');
      } catch (e) { failed.push(n); setStep(job, n, 'failed'); jobLog(job, `✗ ${n}: ${String(e.stderr || e.message || 'failed')}`); }
    }
    const started = new Set(job.steps.filter(s => s.status === 'done').map(s => s.id));
    if (verb === 'up' && !failed.length && stacksOfProject(project).every(s => started.has(s.name))) await dockerService.withServer(sid, () => markStarted(project));
    if (failed.length) Object.assign(job, { status: 'error', phase: 'error', error: `${failed.join(', ')}: ${verb} failed - the log says why` });
    else { job.status = 'done'; job.phase = 'done'; jobLog(job, '\n✓ Done'); }
    job.finishedAt = Date.now();
    logAction({ sourceIp: req.ip, server: sid, resourceId: project, resourceType: 'compose', resourceName: project, action: verb, details: { stacks: names, ...(failed.length ? { failed } : {}) } });
  } catch (err) {
    if (!res.headersSent) return res.status(err.statusCode || 500).json(errorBody(err));
    Object.assign(job, { status: 'error', phase: 'error', error: String(err.message || err), finishedAt: Date.now() }); jobLog(job, `✗ ${job.error}`);
  }
});

// A project kept in DockGate for an SSH server: what the next deploy copies ({ upload, remove, drift }), and a copy
// without Compose (body { mirror?: 'overwrite' | 'keep' }).
router.get('/:project/mirror', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const mirror = mirrorFor(req.params.project);
    if (!mirror) return res.json({ mirrored: false });
    const plan = await Mirror.checkMirror(router.mirrorAdapterFor(mirror.server, mirror.mirrorRoot), mirror.localDir);
    res.json({ mirrored: true, server: { id: mirror.server.id, name: mirror.server.name || mirror.server.host }, mirrorRoot: mirror.mirrorRoot, ...plan });
  } catch (err) { res.status(err.statusCode || 500).json(errorBody(err)); }
});
router.post('/:project/mirror', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const mirror = mirrorFor(req.params.project);
    if (!mirror) return res.status(400).json({ error: 'This project is not kept in DockGate for a server' });
    const r = await pushMirror(mirror, { choice: (req.body || {}).mirror });
    logAction({ req, server: mirror.server.id, resourceId: req.params.project, resourceType: 'compose', resourceName: req.params.project, action: 'mirror-copy', details: { uploaded: r.uploaded, removed: r.removed, kept: r.kept } });
    res.json(r);
  } catch (err) { res.status(err.statusCode || 500).json(errorBody(err)); }
});

// A project that runs on Swarm must not be started by Compose too (two copies on the same ports and volumes).
const SWARM_BLOCKED = new Set(['up', 'restart', 'rebuild', 'redeploy', 'git-sync']);
// ---- Scaling & health (replicas without Swarm; server/compose-scale.js) ----
router.get('/:project/scaling', async (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    try { const row = require('../swarm-stacks').stackOfProject(project); if (row) return res.json({ onSwarm: true, stack: row.name, services: [] }); } catch (e) { /* no Swarm */ }
    const CS = require('../compose-scale'), T = require('../compose-traffic');
    const r = await resolveComposeFiles(project);
    if (!r.files || !r.files.length) return res.json({ unresolved: r.reason || 'DockGate can not find the compose files of this project', services: [] });
    const [cfg, version] = await Promise.all([CS.configOf(r, project), CS.composeVersion(r)]);
    const sid = dockerService.getActiveServerId() || 'local';
    const rules = CS.readRules(sid, project);
    const c = dockerService.docker;
    const proxies = await T.findProxies(c, project).catch(() => []);
    // What each nginx does with new replicas: read its whole config once.
    const confs = {};
    for (const p of proxies.filter(x => x.kind === 'nginx')) {
      try {
        const ex = await c.getContainer(p.id).exec({ Cmd: ['nginx', '-T'], AttachStdout: true, AttachStderr: true });
        const st = await ex.start({ hijack: true, stdin: false });
        confs[p.id] = await new Promise((resolve) => { let b = ''; st.on('data', d => { b += d.toString('utf8'); }); st.on('end', () => resolve(b)); setTimeout(() => resolve(b), 8000); });
      } catch (e) { confs[p.id] = ''; }
    }
    // A port the agent can check: from the compose file, or EXPOSE in the image.
    const imageExposes = async (cl, image) => { if (!image) return false; try { const i = await cl.getImage(image).inspect(); return Object.keys((i.Config && i.Config.ExposedPorts) || {}).some(k => k.endsWith('/tcp')); } catch (e) { return false; } };
    const services = [];
    for (const [name, s] of Object.entries(cfg.services || {})) {
      const running = (await CS.replicasOf(c, project, name)).length;
      const rule = rules[name] || {};
      const auto = require('../compose-autoscale').ruleOf(sid, project, name); // under Auto Scaling the number moves within min-max
      const wanted = rule.replicas ?? (s.deploy && Number.isInteger(s.deploy.replicas) ? s.deploy.replicas : 1);
      const behind = proxies.filter(p => p.kind === 'nginx' && new RegExp(`https?://${name}[:/;]`).test(confs[p.id] || '')).map(p => ({ name: p.name, usesResolver: T.nginxUsesResolver(confs[p.id], name), connectTimeout: T.connectTimeoutOf(confs[p.id]) }));
      services.push({ name, image: s.image || null, heal: !!rule.heal, keepRunning: !!rule.keepRunning, healthcheck: !!(s.healthcheck && !s.healthcheck.disable && s.healthcheck.test), exposed: (s.expose || []).length > 0 || (s.ports || []).length > 0 || await imageExposes(c, s.image), replicas: running, wanted, limits: CS.limitsOf(s), scalable: CS.checkScalable(s, name, version), fixes: { dropPorts: !!rule.dropPorts, dropName: !!rule.dropName }, ports: (s.ports || []).filter(p => p.published).map(p => `${p.host_ip ? `${p.host_ip}:` : ''}${p.published} -> ${p.target}`), containerName: s.container_name || null, aliases: rule.aliases || [], behind, auto, rollable: running > 0 && CS.checkScalable(s, name, version).ok && CS.checkScalable(s, name, version).fixes.every(f => rule[f]), drift: auto ? (running < auto.min || running > auto.max) : (rule.replicas !== undefined && rule.replicas !== null && running !== rule.replicas) });
    }
    res.json({ services, composeVersion: version, proxies: proxies.map(p => ({ name: p.name, kind: p.kind })), override: !!r.override, drift: services.some(x => x.drift), control: require('../agent/control').statusOf(sid) });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
router.put('/:project/scaling/:service/replicas', async (req, res) => {
  const out = [];
  try {
    const n = Number((req.body || {}).replicas);
    const r = await require('../compose-scale').setReplicas(req.params.project, req.params.service, n, { acceptFixes: !!(req.body || {}).acceptFixes, sourceIp: req.ip, log: (l) => out.push(l) });
    res.json({ ...r, log: out.join('\n') });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message, needFixes: e.needFixes, rolledBack: e.rolledBack, log: out.join('\n') }); }
});
// Auto Scaling: the rule of a service, what it did (and would do), and applying a suggestion.
router.put('/:project/scaling/:service/rule', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    res.json(await require('../compose-autoscale').saveRule(req.params.project, req.params.service, req.body || {}, { sourceIp: req.ip }));
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
router.get('/:project/scaling/:service/suggest', async (req, res) => {
  try { res.json(await require('../compose-autoscale').suggest(req.params.project, req.params.service)); } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
router.get('/:project/scaling/history', async (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const CA = require('../compose-autoscale');
    const sid = dockerService.getActiveServerId() || 'local';
    if (require('../agent/control').executorFor(sid) === 'agent') await CA.importAgent(sid).catch(() => {});
    res.json({ history: CA.history(sid, project) });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
router.post('/:project/scaling/:service/apply', async (req, res) => {
  const out = [];
  try {
    const { project, service } = req.params;
    const n = Number((req.body || {}).to);
    const auto = require('../compose-autoscale').ruleOf(dockerService.getActiveServerId() || 'local', project, service);
    if (auto && (n < auto.min || n > auto.max)) return res.status(400).json({ error: `Outside the rule's ${auto.min}-${auto.max} replicas` });
    const r = await require('../compose-scale').setReplicas(project, service, n, { sourceIp: req.ip, log: (l) => out.push(l) });
    res.json({ ...r, log: out.join('\n') });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message, log: out.join('\n') }); }
});
// Rolling update: new replicas with the current config (and image), one at a time, without downtime.
router.post('/:project/scaling/:service/rollout', async (req, res) => {
  const out = [];
  try {
    const r = await require('../compose-rollout').rollout(req.params.project, req.params.service, { pull: !!(req.body || {}).pull, sourceIp: req.ip, log: (l) => out.push(l) });
    res.json({ ...r, log: out.join('\n') });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message, kept: e.kept, log: out.join('\n') }); }
});
router.put('/:project/scaling/:service/keep', (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    res.json(require('../compose-scale').setKeep(req.params.project, req.params.service, !!(req.body || {}).on, { sourceIp: req.ip }));
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
router.put('/:project/scaling/:service/heal', (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    res.json(require('../compose-scale').setHeal(project, req.params.service, !!(req.body || {}).on, { sourceIp: req.ip, perHour: Number((req.body || {}).perHour) || undefined }));
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
router.get('/:project/scaling/override', async (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const CS = require('../compose-scale');
    const sid = dockerService.getActiveServerId() || 'local';
    const ov = CS.overrideFor(sid, project);
    let text = '';
    if (ov) {
      if (dockerService.isLocalActive()) text = fs.readFileSync(ov, 'utf8');
      else { const x = await remoteCompose.execRemote(remoteCompose.getActiveRemoteServer(), `cat ${remoteCompose.shq(ov)} 2>/dev/null`); text = x.stdout || ''; }
    }
    res.json({ path: ov, text });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
// Back to the compose files as they are: the override goes, compose brings the services to what the files say.
router.delete('/:project/scaling', async (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const CS = require('../compose-scale');
    const sid = dockerService.getActiveServerId() || 'local';
    const r0 = await resolveComposeFiles(project);
    await CS.removeAll(r0, sid, project);
    const r = await resolveComposeFiles(project);
    const t0 = Date.now();
    await runResolved(r, project, ['up', '-d'], null);
    recordDeploy({ project, kind: 'scale-reset', status: 'done', sourceIp: req.ip, startedAt: t0, finishedAt: Date.now() });
    logAction({ req, server: sid, resourceId: project, resourceType: 'compose', resourceName: project, action: 'compose_scale_reset', details: {} });
    res.json({ ok: true });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post('/:project/:action', (req, res, next) => {
  if (!SWARM_BLOCKED.has(req.params.action)) return next();
  try {
    const row = require('../swarm-stacks').stackOfProject(req.params.project);
    if (row && row.name !== req.params.project) return res.status(409).json({ error: `Part of ${req.params.project} runs on Swarm as stack ${row.name} - Compose would start those services a second time. Manage it in Swarm > Stacks (Redeploy, or Move back to Compose)` });
    if (row) return res.status(409).json({ error: `${req.params.project} runs on Swarm now - manage it in Swarm > Stacks (Redeploy, or Move back to Compose)` });
  } catch (e) { /* Swarm module not ready: let Compose handle it */ }
  next();
});
// ?orphans=1 also removes containers of services no longer in the file; ?recreate=<service> makes that one service's
// containers again (compose up leaves a running container alone when only its network aliases or address drifted).
router.post('/:project/up', (req, res) => {
  const svc = req.query.recreate;
  if (svc !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(String(svc))) return res.status(400).json({ error: 'Invalid service name' });
  const args = svc ? ['up', '-d', '--force-recreate', '--no-deps', String(svc)] : req.query.orphans === '1' ? ['up', '-d', '--remove-orphans'] : ['up', '-d'];
  return startComposeActionJob(req, res, args, svc ? `recreate ${svc}` : 'up');
});
router.post('/:project/down', async (req, res) => {
  // a Down from DockGate means "stop it": Keep running must not make it again
  if (validateProjectName(req.params.project)) await require('../compose-scale').pauseKeep(dockerService.getActiveServerId() || 'local', req.params.project).catch(() => {});
  return runComposeAction(req, res, ['down'], 'down');
});
router.post('/:project/restart', (req, res) => runComposeAction(req, res, ['restart'], 'restart'));
router.post('/:project/pull', (req, res) => startComposeActionJob(req, res, ['pull'], 'pull'));
// docker compose build - compose faylındakı `build:` bölməli servislərin image-lərini qurur
router.post('/:project/build', (req, res) => startComposeActionJob(req, res, ['build'], 'build'));
// Parse a list of service names (?services=a,b or body.services=[...]) - safe charset only.
function parseServices(src) {
  let raw = src || [];
  if (typeof raw === 'string') raw = raw.split(',');
  return (Array.isArray(raw) ? raw : []).map(s => String(s).trim()).filter(s => /^[a-zA-Z0-9._-]+$/.test(s));
}
// Rebuild = rebuild images from source + force-recreate so the new image lands in the container.
// A `plan` body { stacks:[{ file, services[], noCache, force }] } rebuilds the EXACT compose file(s) the
// user picked (different name/location/services). Without a plan: ?services=a,b -> rebuild only those via
// the resolved file(s) (+ --no-deps); empty -> the whole project. Both pass -f (via execComposeAction / plan).
router.post('/:project/rebuild', (req, res) => {
  if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
  const plan = req.body && req.body.plan;
  if (plan && Array.isArray(plan.stacks) && plan.stacks.length) return startRebuildPlanJob(req, res, plan);
  const svc = parseServices((req.body && req.body.services) || (req.query && req.query.services));
  const action = ['up', '-d', '--build', '--force-recreate'];
  if (svc.length) action.push('--no-deps', ...svc);
  return startComposeActionJob(req, res, action, 'rebuild');
});

// Scan the project's tree for ALL compose files (any *.yml/.yaml with a services: block - non-standard names
// and subdirs included), each with its services, sorted shallowest-first, so the Rebuild picker can show
// "which services in which file". Scan root = the git repo root (if a checkout) else the resolved cwd.
// Local -> fs walk (findComposeFiles); remote -> one SSH grep + `docker compose config --services` per file.
async function scanComposeFilesForRebuild(project) {
  const r = await resolveComposeFiles(project);
  const server = remoteCompose.getActiveRemoteServer();
  const currentAbs = new Set();
  if (r.files && r.cwd) r.files.forEach(f => currentAbs.add(path.posix.join(r.cwd, f)));
  let scanRoot = r.cwd || null;
  if (!scanRoot) return { ok: false, reason: r.reason || 'Could not locate this project on the host' };
  try { const top = (await gitInDir(server, scanRoot, ['rev-parse', '--show-toplevel'])).trim(); if (top && isSafeHostPath(top)) scanRoot = top; } catch (e) { }
  const entries = [];
  if (!server) {
    for (const rel of findComposeFiles(scanRoot).slice(0, 40)) {
      let services = [];
      try { const sc = await scanComposeFile(scanRoot, rel); services = sc.services || []; } catch (e) { }
      entries.push({ path: rel, file: path.posix.join(scanRoot, rel), services });
    }
  } else {
    // Portable (busybox + GNU): find candidate *.yml/.yaml (pruning junk dirs), keep those with a top-level
    // services:, emit F:<path> + S:<service> lines. `< /dev/null` keeps `docker compose` from eating the loop's stdin.
    const inner = `cd ${remoteCompose.shq(scanRoot)} 2>/dev/null && find . -type d \\( -name .git -o -name node_modules -o -name .next -o -name dist -o -name build -o -name .dockgate \\) -prune -o -type f \\( -name '*.yml' -o -name '*.yaml' \\) -print 2>/dev/null | head -60 | while read f; do if head -c 65536 "$f" 2>/dev/null | grep -qE '^services:'; then echo "F:$f"; docker compose -f "$f" config --services < /dev/null 2>/dev/null | sed 's/^/S:/'; fi; done`;
    const out = await remoteCompose.execRemote(server, 'timeout 90 sh -c ' + remoteCompose.shq(inner));
    let cur = null;
    for (const line of String(out.stdout || '').split('\n')) {
      if (line.startsWith('F:')) { const rel = line.slice(2).replace(/^\.\//, ''); cur = { path: rel, file: scanRoot.replace(/\/+$/, '') + '/' + rel, services: [] }; entries.push(cur); }
      else if (line.startsWith('S:') && cur) { const s = line.slice(2).trim(); if (s) cur.services.push(s); }
    }
  }
  entries.forEach(e => { e.current = currentAbs.has(e.file); });
  entries.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
  return { ok: entries.length > 0, remote: !!server, scanRoot, source: r.source, files: entries, reason: entries.length ? '' : `No compose files (with a services: block) found under ${scanRoot}.` };
}

router.get('/:project/compose-files', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    res.json(await scanComposeFilesForRebuild(req.params.project));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Rebuild the EXACT files/services the user picked -> docker compose -p <project> -f <file> up -d --build
// [--force-recreate] [--no-deps svc...], optionally a `build --no-cache` first. Untrusted paths validated.
async function startRebuildPlanJob(req, res, plan) {
  gcDeployJobs();
  const project = req.params.project, reqIp = req.ip;
  const stacks = (plan.stacks || []).filter(s => s && typeof s.file === 'string' && isSafeHostPath(s.file));
  if (!stacks.length) return res.status(400).json({ error: 'No valid compose file selected.' });
  const choice = (req.body || {}).mirror;
  try { await mirrorPrecheck(project, choice); } catch (err) { return res.status(err.statusCode || 500).json(errorBody(err)); }
  const job = { id: crypto.randomBytes(8).toString('hex'), project, status: 'running', phase: 'starting', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null, steps: stacks.map((s, i) => ({ id: 'stack:' + i, label: 'rebuild ' + path.posix.basename(s.file), status: 'pending' })) };
  deployJobs.set(job.id, job);
  runRebuildPlanJob(job, { project, stacks, reqIp, mirror: choice });
  res.json({ jobId: job.id, project });
}

async function runRebuildPlanJob(job, p) {
  const stream = (c) => jobStream(job, c);
  try {
    const server = remoteCompose.getActiveRemoteServer();
    const mirror = mirrorFor(p.project); // kept in DockGate: the server gets the files first
    if (mirror) await pushMirror(mirror, { choice: p.mirror, onData: stream });
    for (let i = 0; i < p.stacks.length; i++) {
      const st = p.stacks[i];
      const cwd = path.posix.dirname(st.file), file = path.posix.basename(st.file);
      const svc = (st.services || []).filter(s => /^[a-zA-Z0-9._-]+$/.test(s));
      setStep(job, 'stack:' + i, 'running'); job.phase = 'rebuild';
      const exec = async (args, echo) => { jobLog(job, '\n$ docker compose -p ' + p.project + ' ' + echo + '\n'); if (server) await remoteCompose.runComposeInRemoteDir(server, cwd, p.project, args, stream); else await runCompose(p.project, args, cwd, stream); };
      if (st.noCache) await exec(['-f', file, 'build', '--no-cache', ...svc], '-f ' + file + ' build --no-cache ' + svc.join(' '));
      const up = ['-f', file, 'up', '-d', '--build'];
      if (st.force) up.push('--force-recreate');
      if (svc.length) up.push('--no-deps', ...svc);
      await exec(up, up.join(' '));
      setStep(job, 'stack:' + i, 'done');
    }
    job.phase = 'done'; job.status = 'done'; jobLog(job, '\n✓ Done'); job.finishedAt = Date.now();
    logAction({ sourceIp: p.reqIp, server: remoteCompose.getActiveRemoteServer() ? dockerService.getActiveServerId() : 'local', resourceId: p.project, resourceType: 'compose', resourceName: p.project, action: 'rebuild', details: { files: p.stacks.map(s => path.posix.basename(s.file)) } });
  } catch (err) {
    job.status = 'error'; job.phase = 'error'; job.error = (err.stderr || err.message || 'rebuild failed').toString();
    const r = (job.steps || []).find(s => s.status === 'running'); if (r) r.status = 'failed';
    jobLog(job, '\n✗ ' + job.error); job.finishedAt = Date.now();
  }
}

// Delete a whole project: stop+remove containers (compose down), optionally remove data volumes (-v),
// optionally remove the project FILES (the remote folder, or the local managed dir), and drop DockGate's
// tracking. ?volumes=1 also removes named volumes (data loss). ?files=0 keeps the files.
router.delete('/:project', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const project = req.params.project;
    // kept in DockGate, several stacks of one deploy share this project's folder: it goes only after the others
    const mo = mirrorOf(project);
    if (mo && mo.localDir === managedDir(project)) {
      const others = fs.readdirSync(COMPOSE_DIR).filter(n => n !== project && validateProjectName(n) && (mirrorOf(n) || {}).localDir === mo.localDir);
      if (others.length) return res.status(409).json({ error: `The stacks ${others.join(', ')} use this project's files in DockGate - delete them first` });
    }
    await require('../compose-scale').pauseKeep(dockerService.getActiveServerId() || 'local', project).catch(() => {}); // nothing is made again while it goes
    // A deleted stack takes DockGate's replica choices and override file with it.
    const sidAtStart = dockerService.getActiveServerId() || 'local', remoteAtStart = !dockerService.isLocalActive() ? remoteCompose.getActiveRemoteServer() : null;
    res.on('finish', () => { if (res.statusCode < 300) require('../compose-scale').removeAll({ remote: !!remoteAtStart, server: remoteAtStart }, sidAtStart, project).catch(() => {}); });
    // the projects table follows the records: a deleted project leaves it now, not at the next list (Phase 2c-1)
    res.on('finish', () => { if (res.statusCode < 300) { try { require('../projects-index').refresh(); } catch (e) { console.warn('[projects-index]', e.message); } } });
    // the access DockGate kept for it goes with it: a new project of this name - perhaps from another host - must
    // never be given its token (Phase 4 review I2). The records name the server; read them before they go.
    const accessSids = [...new Set([sidAtStart, (readGitMeta(project) || {}).serverId, (readDeployMeta(project) || {}).serverId].filter(Boolean))];
    let keepAccess = false; // set below: other stacks of the deploy still fetch with this project's key or token
    res.on('finish', () => { if (res.statusCode < 300 && !keepAccess) { try { for (const sid of accessSids) require('../git-access').remove(sid, project); } catch (e) { console.warn('[git-access]', `${project}: the saved access was not removed (${e.message})`); } } });
    const removeVolumes = req.query.volumes === '1' || req.query.volumes === 'true';
    const removeFiles = !(req.query.files === '0' || req.query.files === 'false'); // default: remove files
    const downArgs = removeVolumes ? ['down', '-v'] : ['down'];
    const isLocal = dockerService.isLocalActive();
    const proj = await dockerService.getComposeProject(project).catch(() => ({ workingDir: '' }));
    const mDir = managedDir(project);
    const meta = readDeployMeta(project);
    // ADOPTED-IN-PLACE projects point at the USER'S OWN existing folder (source:'adopt'). A normal delete
    // (removeFiles default true -> removeRemoteDir -> rm -rf) would destroy their data. NEVER remove files for
    // an adopted project: `docker compose down` + drop DockGate's pointer only (untrack). Non-overridable.
    const isAdopted = !!(meta && meta.source === 'adopt');
    const removeFilesEff = isAdopted ? false : removeFiles;

    if (!isLocal) {
      const server = remoteCompose.getActiveRemoteServer();
      const remoteDir = (meta && meta.mode === 'remote' && meta.serverId === dockerService.getActiveServerId() ? meta.remotePath : null) || proj.workingDir;
      if (!server || !remoteDir) return res.status(400).json({ error: 'Cannot resolve the remote project to delete.' });
      try { await remoteCompose.runComposeInRemoteDir(server, remoteDir, project, downArgs); } catch (e) { /* may already be down */ }
      let removedPath = null, keptCopy = null, keptFiles = null;
      // A clone shared by the stacks of one deploy goes with its LAST stack, and then whole. Deleting the stack at its
      // top removed the whole clone (the other stacks then read "folder gone" and could not restart); deleting one in
      // a subfolder cut that folder out of the Git checkout.
      const around = checkoutAround(sidAtStart, remoteDir);
      const scope = around ? around.root : remoteDir;
      const sharing = projectsSharing(sidAtStart, project, scope);
      if (removeFilesEff && sharing.length) keptFiles = { folder: scope, sharedWith: sharing };
      else if (removeFilesEff) removedPath = await remoteCompose.removeRemoteDir(server, scope);
      else if (mirrorOf(project)) {
        // kept in DockGate: its folder is the primary copy (.git, edits not copied yet) - "keep the files" keeps it,
        // outside the compose folder so the name is free again
        keptCopy = path.join(path.dirname(COMPOSE_DIR), 'compose-kept', `${project}-${Date.now()}`);
        fs.mkdirSync(keptCopy, { recursive: true });
        for (const n of PM.movableEntries(mDir)) fs.renameSync(path.join(mDir, n), path.join(keptCopy, n));
      }
      keepAccess = dropProjectRecords(project, { sharing }); // drop the local pointer -> untrack
      if (sharing.length) leavePlan(around, project); else dropKeptOwner(sidAtStart, around, project);
      logAction({ req, server: dockerService.getActiveServerId(), resourceId: project, resourceType: 'compose', resourceName: project, action: 'delete', details: { removeVolumes, removeFiles: removeFilesEff && !keptFiles, adopted: isAdopted, remoteDir: removedPath || remoteDir, ...(keptCopy ? { keptCopy } : {}), ...(keptFiles ? { keptFiles } : {}) } });
      return res.json({ success: true, removedPath, ...(keptCopy ? { keptCopy } : {}), ...(keptFiles ? { keptFiles } : {}) });
    }

    // Local daemon.
    const cwd = proj.workingDir || (meta && meta.mode === 'local' && meta.workingDir) || (fs.existsSync(mDir) ? mDir : null);
    if (cwd) { try { await runCompose(project, downArgs, cwd); } catch (e) { /* may already be down */ } }
    // mDir is always managedDir(project) - i.e. under COMPOSE_DIR - so removing the whole managed folder is
    // safe. The old `findComposeFile(mDir)` guard skipped subdir / non-standard-named compose layouts (e.g. a
    // repo whose compose file is deploy/docker-compose.greennec.yaml), leaving the folder behind.
    // the same rule as on an SSH server: a clone shared by the stacks of one deploy goes with its last stack
    const ownDir = meta && meta.workingDir ? path.resolve(meta.workingDir) : mDir;
    const lAround = checkoutAround('local', ownDir);
    const lScope = lAround ? lAround.root : ownDir;
    const lSharing = projectsSharing('local', project, lScope);
    if (lSharing.length) {
      const inOwnFolder = ownDir === mDir || ownDir.startsWith(mDir + path.sep); // its files are DockGate's folder itself
      keepAccess = dropProjectRecords(project, { sharing: lSharing, keepFiles: inOwnFolder });
      leavePlan(lAround, project);
      const keptFiles = removeFilesEff ? { folder: lScope, sharedWith: lSharing } : null;
      logAction({ req, resourceId: project, resourceType: 'compose', resourceName: project, action: 'delete', details: { removeVolumes, removeFiles: false, adopted: isAdopted, ...(keptFiles ? { keptFiles } : {}) } });
      return res.json({ success: true, ...(keptFiles ? { keptFiles } : {}) });
    }
    if (removeFilesEff && fs.existsSync(mDir)) fs.rmSync(mDir, { recursive: true, force: true });
    else if (meta && meta.workingDir && fs.existsSync(mDir)) {
      // the files are kept (or adopted) in a folder of their own: DockGate's folder holds only its records - they go,
      // so the stack leaves the list and the name is free (a project whose files ARE in DockGate's folder keeps them)
      const wd = path.resolve(meta.workingDir);
      if (wd !== mDir && !wd.startsWith(mDir + path.sep)) fs.rmSync(mDir, { recursive: true, force: true });
    }
    // "On the server" for this host: the project's folder in STACKS_DIR - removed only when DockGate made it
    // (createdFolder) and it is a folder INSIDE STACKS_DIR, never the stacks folder itself or anything above it.
    let removedStack = null;
    if (removeFilesEff && meta && meta.mode === 'local' && meta.createdFolder && meta.workingDir) {
      const wd = path.resolve(meta.workingDir);
      if (wd.startsWith(STACKS_DIR + path.sep) && fs.existsSync(wd)) { fs.rmSync(wd, { recursive: true, force: true }); removedStack = wd; }
    }
    // the last stack of a clone was one in a subfolder: the clone DockGate made goes whole (a folder inside STACKS_DIR,
    // or the record owner's folder in DockGate - dropKeptOwner), not only that subfolder
    if (removeFilesEff && !isAdopted && lAround && lAround.root !== ownDir) {
      const r = path.resolve(lAround.root);
      if (r.startsWith(STACKS_DIR + path.sep) && fs.existsSync(r)) { fs.rmSync(r, { recursive: true, force: true }); removedStack = r; }
      dropKeptOwner('local', lAround, project);
    }
    logAction({ req, resourceId: project, resourceType: 'compose', resourceName: project, action: 'delete', details: { removeVolumes, removeFiles: removeFilesEff, adopted: isAdopted, ...(removedStack ? { folder: removedStack } : {}) } });
    res.json({ success: true });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// ---- DockGate-managed compose files (create / read / edit) - local host only ----

// Create a new managed project: write YAML -> validate -> up -d
router.post('/create', async (req, res) => {
  try {
    // Where it goes (Deploy Phase 2a): "On the server" - an SSH server's folder (written over SFTP, checked and
    // started there - no DOCKER_HOST=ssh), or this host's STACKS_DIR/<name>; "In DockGate" - DockGate's folder.
    const { project, yaml, up = true, target } = req.body || {};
    if (!validateProjectName(project || '')) return res.status(400).json({ error: 'Invalid project name (only a-z, 0-9, _, -)' });
    if (!yaml || !yaml.trim()) return res.status(400).json({ error: 'Compose YAML is required' });
    if (await dockerService.getComposeProject(project).then(p => p.total > 0).catch(() => false)) {
      return res.status(409).json({ error: `A project named "${project}" already exists` });
    }
    const taken = existingProject(project);
    if (taken) { const e = existingProjectError(project, taken); return res.status(409).json({ error: e.message, projectExists: true }); }
    const server = remoteCompose.getActiveRemoteServer();
    const pl = await placeFor(target, server, project);
    const name = 'docker-compose.yml';
    if (pl.remote && pl.place === 'dockgate') {
      // Kept in DockGate: written here, copied to the server folder, checked and started there
      await assertRemoteFolderFree(server, pl.folder);
      const mirror = { server, localDir: pl.localDir, mirrorRoot: pl.folder };
      fs.mkdirSync(mirror.localDir, { recursive: true });
      fs.writeFileSync(path.join(mirror.localDir, name), yaml, 'utf8');
      writeDeployMeta(project, { mode: 'remote', serverId: server.id, remotePath: pl.folder, composeFile: name, source: 'editor', createdFolder: true, primary: 'dockgate', localDir: mirror.localDir, mirrorRoot: pl.folder });
      try {
        await pushMirror(mirror);
        await remoteCompose.runComposeInRemoteDir(server, pl.folder, project, ['-f', name, 'config', '-q']);
      } catch (e) {
        await remoteCompose.removeRemoteDir(server, pl.folder).catch(() => { /* best-effort: the folder was free before, the 400 below says why */ });
        fs.rmSync(mirror.localDir, { recursive: true, force: true });
        return res.status(400).json({ error: 'Invalid compose file: ' + (e.message || e) });
      }
      let output = '';
      if (up) output = await remoteCompose.runComposeInRemoteDir(server, pl.folder, project, ['-f', name, 'up', '-d']);
      if (up) recordDeploy({ project, kind: 'editor', status: 'done', sourceIp: req.ip, startedAt: Date.now(), serverId: server.id });
      logAction({ req, server: server.id, resourceId: project, resourceType: 'compose', resourceName: project, action: 'create', details: { up, folder: pl.folder, place: 'dockgate' } });
      return res.json({ success: true, output, place: 'dockgate', folder: pl.folder });
    }
    if (pl.remote) {
      await assertRemoteFolderFree(server, pl.folder);
      await remoteCompose.execRemote(server, `mkdir -p ${remoteCompose.shq(pl.folder)}`);
      await fileManager.writeFileText(server, `${pl.folder}/${name}`, yaml);
      try { await remoteCompose.runComposeInRemoteDir(server, pl.folder, project, ['-f', name, 'config', '-q']); }
      catch (e) { await remoteCompose.removeRemoteDir(server, pl.folder).catch(() => { }); return res.status(400).json({ error: 'Invalid compose file: ' + (e.message || e) }); }
      writeDeployMeta(project, { mode: 'remote', serverId: server.id, remotePath: pl.folder, composeFile: name, source: 'editor', createdFolder: true });
      let output = '';
      if (up) output = await remoteCompose.runComposeInRemoteDir(server, pl.folder, project, ['-f', name, 'up', '-d']);
      if (up) recordDeploy({ project, kind: 'editor', status: 'done', sourceIp: req.ip, startedAt: Date.now(), serverId: server.id });
      logAction({ req, server: server.id, resourceId: project, resourceType: 'compose', resourceName: project, action: 'create', details: { up, folder: pl.folder } });
      return res.json({ success: true, output, place: 'server', folder: pl.folder });
    }
    const dir = pl.folder;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), yaml, 'utf8');
    try { await validateComposeFile(dir); }
    catch (e) { if (pl.place === 'server') fs.rmSync(dir, { recursive: true, force: true }); else fs.rmSync(path.join(dir, name), { force: true }); return res.status(400).json({ error: 'Invalid compose file: ' + (e.stderr || e.message) }); }
    if (pl.place === 'server') writeDeployMeta(project, { mode: 'local', serverId: 'local', workingDir: dir, composeFile: name, source: 'editor', createdFolder: true });
    let output = '';
    if (up) output = await runCompose(project, ['up', '-d'], dir);
    if (up) recordDeploy({ project, kind: 'editor', status: 'done', sourceIp: req.ip, startedAt: Date.now() });
    logAction({ req, resourceId: project, resourceType: 'compose', resourceName: project, action: 'create', details: { up, ...(pl.place === 'server' ? { folder: dir } : {}) } });
    res.json({ success: true, output, place: pl.place, folder: dir });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// Read a managed project's YAML (for the editor) - finds ANY standard compose filename (.yml/.yaml).
// Remote folder-deployed project -> the compose file lives on the SERVER, so read it over SFTP (otherwise
// the editor came back empty, because the local managed dir only holds the .dockgate-deploy.json pointer).
router.get('/:project/file', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const rc = remoteProjectCtx(req.params.project);
    if (rc) {
      const name = rc.composeFile || 'docker-compose.yml';
      const abs = rc.remotePath.replace(/\/+$/, '') + '/' + name;
      const r = await fileManager.readFileText(rc.server, abs);
      if (r.isBinary || r.content == null) return res.status(404).json({ error: `Could not read ${name} on the server` });
      return res.json({ project: req.params.project, yaml: r.content, managed: true, file: name, remote: true });
    }
    const dir = projectFilesDir(req.params.project); // its STACKS_DIR folder, or DockGate's
    const name = findComposeFile(dir);
    if (!name) return res.status(404).json({ error: 'No DockGate-managed compose file for this project' });
    res.json({ project: req.params.project, yaml: fs.readFileSync(path.join(dir, name), 'utf8'), managed: true, file: name });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Overwrite a managed project's YAML -> validate -> (optional) re-up.
// Writes back to the project's EXISTING compose filename (e.g. docker-compose.yaml) - otherwise a
// second .yml file would shadow/be shadowed and edits would silently not apply.
router.put('/:project/file', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const { yaml, up = false } = req.body || {};
    if (!yaml || !yaml.trim()) return res.status(400).json({ error: 'Compose YAML is required' });
    // Remote folder-deployed project -> write the compose file on the SERVER over SFTP, validate + (re)up THERE.
    const rc = remoteProjectCtx(req.params.project);
    if (rc) {
      const name = rc.composeFile || 'docker-compose.yml';
      await fileManager.writeFileText(rc.server, rc.remotePath.replace(/\/+$/, '') + '/' + name, yaml);
      try { await remoteCompose.runComposeInRemoteDir(rc.server, rc.remotePath, req.params.project, ['-f', name, 'config', '-q']); }
      catch (e) { return res.status(400).json({ error: 'Invalid compose file: ' + (e.message || e) }); }
      let output = '';
      if (up) output = await remoteCompose.runComposeInRemoteDir(rc.server, rc.remotePath, req.params.project, ['-f', name, 'up', '-d']);
      if (up) recordDeploy({ project: req.params.project, kind: 'editor', status: 'done', sourceIp: req.ip, startedAt: Date.now() });
      logAction({ req, server: dockerService.getActiveServerId(), resourceId: req.params.project, resourceType: 'compose', resourceName: req.params.project, action: 'edit', details: { up, remote: true } });
      return res.json({ success: true, output });
    }
    const dir = projectFilesDir(req.params.project); // its STACKS_DIR folder, or DockGate's
    fs.mkdirSync(dir, { recursive: true });
    const name = findComposeFile(dir) || 'docker-compose.yml';
    fs.writeFileSync(path.join(dir, name), yaml, 'utf8');
    // Kept in DockGate for an SSH server: the file is checked where it runs (its .env may exist only there) - the
    // up copies it over and Compose on the server rejects a broken file.
    const mirror = mirrorOf(req.params.project);
    if (!mirror) {
      try { await validateComposeFile(dir, name); }
      catch (e) { return res.status(400).json({ error: 'Invalid compose file: ' + (e.stderr || e.message) }); }
    }
    let output = '';
    if (up) output = mirror ? await execComposeAction(req.params.project, ['up', '-d'], null, { mirror: req.body.mirror }) : await runCompose(req.params.project, ['up', '-d'], dir);
    if (up) recordDeploy({ project: req.params.project, kind: 'editor', status: 'done', sourceIp: req.ip, startedAt: Date.now(), ...(mirror ? { serverId: mirror.serverId } : {}) });
    logAction({ req, resourceId: req.params.project, resourceType: 'compose', resourceName: req.params.project, action: 'edit', details: { up } });
    res.json({ success: true, output });
  } catch (err) { res.status(err.statusCode || 500).json(errorBody(err)); }
});

// ---- Managed project file tree: see compose-files.js (mounted here, same route order) ----
router.use(require('./compose-files'));

// Deploy a whole project FOLDER (uploaded from the browser as base64 files) -> write to the managed
// dir -> up. Works on the active daemon (local or remote via DOCKER_HOST=ssh, #2-A). Image-based
// compose is ideal; build contexts upload to the daemon, bind-mount paths resolve on the daemon's host.
router.post('/deploy-folder', async (req, res) => {
  try {
    const { project, files, up = true } = req.body || {};
    if (!validateProjectName(project || '')) return res.status(400).json({ error: 'Invalid project name (a-z, 0-9, _, -)' });
    if (!Array.isArray(files) || !files.length) return res.status(400).json({ error: 'No files uploaded' });
    if (await dockerService.getComposeProject(project).then(p => p.total > 0).catch(() => false)) {
      return res.status(409).json({ error: `A project named "${project}" already exists` });
    }
    const taken = existingProject(project);
    if (taken) { const e = existingProjectError(project, taken); return res.status(409).json({ error: e.message, projectExists: true }); }
    const dir = managedDir(project);
    fs.mkdirSync(dir, { recursive: true });
    let total = 0;
    for (const f of files) {
      if (!f || typeof f.path !== 'string' || typeof f.b64 !== 'string') continue;
      const rel = safeRelPath(f.path);
      if (!rel) continue;
      const dest = path.join(dir, rel);
      if (dest !== dir && !dest.startsWith(dir + path.sep)) continue; // traversal guard
      const buf = Buffer.from(f.b64, 'base64');
      total += buf.length;
      if (total > 1024 * 1024 * 1024) return res.status(400).json({ error: 'Folder exceeds the 1GB upload limit - use pre-built images or git-based deploy for large projects' });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    }
    const composeFile = findComposeFile(dir);
    if (!composeFile) return res.status(400).json({ error: 'No docker-compose.yml (or compose.yaml) found in the folder' });
    try { await execFileAsync('docker', ['compose', '-f', composeFile, 'config', '-q'], { cwd: dir }); }
    catch (e) { return res.status(400).json({ error: 'Invalid compose file: ' + (e.stderr || e.message) }); }
    let output = '';
    if (up) output = await runCompose(project, ['up', '-d'], dir);
    logAction({ req, resourceId: project, resourceType: 'compose', resourceName: project, action: 'deploy-folder', details: { files: files.length, composeFile } });
    res.json({ success: true, output, composeFile });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// ---- Per-file folder deploy (#2-A v2: live progress) ----
// The UI uploads files ONE BY ONE into a staging dir so it can show a real "12/45 uploaded" list,
// then finish validates the compose file and brings the project up. The single-shot /deploy-folder
// above stays for API compatibility.
const STAGING_DIR = path.join(COMPOSE_DIR, '.staging');
const folderUploads = new Map(); // uploadId -> { project, dir, total, files, created }
const UPLOAD_TTL_MS = 30 * 60 * 1000;
const UPLOAD_MAX_BYTES = 1024 * 1024 * 1024; // 1GB total project size (uploaded file-by-file). Single file is JSON/V8-capped near ~384MB.

// Drop stale sessions (browser closed mid-upload) so staging dirs don't accumulate.
/** A project of `serverId` (deploy or Git record) uses `dir`, a folder inside it, or a folder around it. */
function folderInUse(serverId, dir) {
  const d = String(dir || '').replace(/\/+$/, '');
  if (!d || !fs.existsSync(COMPOSE_DIR)) return false;
  const near = (p) => { const q = String(p || '').replace(/\/+$/, ''); return !!q && (q === d || q.startsWith(d + '/') || d.startsWith(q + '/')); };
  for (const name of fs.readdirSync(COMPOSE_DIR)) {
    if (!validateProjectName(name)) continue;
    const dm = readDeployMeta(name) || {}, gm = readGitMeta(name) || {};
    if ((dm.serverId || 'local') === serverId && [dm.remotePath, dm.workingDir, dm.mirrorRoot].some(near)) return true;
    if ((gm.serverId || 'local') === serverId && [gm.remotePath, gm.localDir].some(near)) return true;
  }
  return false;
}

/**
 * The Git checkout DockGate recorded on a server that `dir` is, or is inside: { root, owner } - owner is the project
 * that holds the Git record (the name typed in the wizard; its stacks may all have other names). null when none.
 */
function checkoutAround(serverId, dir) {
  return String(dir || '').replace(/\/+$/, '') ? checkoutIn(checkoutsOf(serverId), dir) : null;
}
/** The checkouts DockGate has the Git records of on a server: [{ root, owner }]. */
function checkoutsOf(serverId) {
  const out = [];
  if (!fs.existsSync(COMPOSE_DIR)) return out;
  for (const name of fs.readdirSync(COMPOSE_DIR)) {
    if (!validateProjectName(name)) continue;
    const gm = readGitMeta(name);
    if (!gm || (gm.serverId || 'local') !== serverId) continue;
    const root = String((serverId === 'local' ? (gm.localDir || managedDir(name)) : gm.remotePath) || '').replace(/\/+$/, '');
    if (root) out.push({ root, owner: name });
  }
  return out;
}
/** The one of them a folder is in: the outermost. */
function checkoutIn(checkouts, dir) {
  const d = String(dir || '').replace(/\/+$/, '');
  return checkouts.filter(c => d === c.root || d.startsWith(c.root + '/')).reduce((best, c) => (!best || c.root.length < best.root.length ? c : best), null);
}
/**
 * The other projects of a server whose folder is `dir`, inside it or around it. The stacks of one deploy share one
 * clone (the stack at its top and the ones in its subfolders): what one of them is deleted with must not take the
 * others' files.
 */
function projectsSharing(serverId, project, dir) {
  const d = String(dir || '').replace(/\/+$/, '');
  if (!d || !fs.existsSync(COMPOSE_DIR)) return [];
  const near = (p) => { const q = String(p || '').replace(/\/+$/, ''); return !!q && (q === d || q.startsWith(d + '/') || d.startsWith(q + '/')); };
  const out = [];
  for (const name of fs.readdirSync(COMPOSE_DIR)) {
    if (name === project || !validateProjectName(name)) continue;
    const dm = readDeployMeta(name);
    if (!dm || (dm.serverId || 'local') !== serverId) continue;
    const places = [dm.remotePath, dm.workingDir, dm.mirrorRoot];
    if (serverId === 'local' && !dm.workingDir) places.push(managedDir(name)); // kept in DockGate's own folder
    if (places.some(near)) out.push(name);
  }
  return out.sort();
}
/**
 * Drop a deleted project's records. While other stacks share its clone, its Git record stays (they fetch with its
 * key, token and webhook secret) and only the rest goes - returns true then, and the saved access must stay too.
 * keepFiles: the project's files are in DockGate's folder itself and stay for the others.
 */
function dropProjectRecords(project, { sharing = [], keepFiles = false } = {}) {
  const mDir = managedDir(project);
  if (!fs.existsSync(mDir)) return false;
  const keepGit = sharing.length > 0 && !!readGitMeta(project);
  if (keepFiles) { fs.rmSync(deployMetaPath(project), { force: true }); return keepGit; }
  if (!keepGit) { fs.rmSync(mDir, { recursive: true, force: true }); return false; }
  for (const n of fs.readdirSync(mDir)) if (n !== path.basename(gitMetaPath(project))) fs.rmSync(path.join(mDir, n), { recursive: true, force: true });
  return true;
}
/** A deleted stack leaves the deploy it came with: the next update of the project started it again. */
function leavePlan(around, project) {
  const gm = around && readGitMeta(around.owner), list = (gm && gm.plan && gm.plan.stacks) || [];
  if (!Array.isArray(list) || !list.some(s => s.name === project) || list.length < 2) return;
  writeManagedGitMeta(around.owner, { plan: { ...gm.plan, stacks: list.filter(s => s.name !== project) } });
}
/** The last stack of a clone is gone: the Git record kept under a project name that has no stack goes with it. */
function dropKeptOwner(serverId, around, project) {
  if (!around || around.owner === project || readDeployMeta(around.owner)) return;
  fs.rmSync(managedDir(around.owner), { recursive: true, force: true });
  try { require('../git-access').remove(serverId, around.owner); } catch (e) { console.warn('[git-access]', `${around.owner}: the saved access was not removed (${e.message})`); }
}

// ---- a Git deploy that stopped between its two steps
// Step 1 clones inside the request and its session lives in memory. When the answer never reached the browser (a
// proxy timeout, a closed tab) the clone stayed and the same deploy again was refused: "the folder is not empty" -
// for 30 minutes, or for good after a restart of DockGate. Two answers to that:
//  - the same request again (project, repository, branch, access, folder) continues with the session that is there;
//  - a clone carries a marker inside .git until its deploy is recorded: a marked clone of this project that no
//    session and no project knows is an unfinished deploy, and is replaced. A folder without it is never touched.
const PENDING_MARK = '.git/dockgate-pending';
/** The wizard session that already cloned this - { id, u } - or null. q: { project, repoUrl, branch, keyId, token, serverId, folder }. */
function sameGitSession(q) {
  for (const [id, u] of folderUploads) {
    const g = u.git;
    if (!g || u.project !== q.project || !u.scanFiles) continue;
    if (g.repoUrl !== q.repoUrl || (g.branch || '') !== (q.branch || '') || String(g.keyId || '') !== String(q.keyId || '') || (g.token || '') !== (q.keyId ? '' : (q.token || ''))) continue;
    const here = q.serverId === 'local'
      ? (u.inPlace && u.dir === q.folder)
      : (u.remoteReady && u.deploy && u.deploy.serverId === q.serverId && u.deploy.remotePath === q.folder);
    if (here) return { id, u };
  }
  return null;
}
/** A wizard session (any repository) still holds a clone in that folder: it is that session's, not an unfinished deploy's. */
function sessionHoldsFolder(serverId, dir) {
  for (const u of folderUploads.values()) {
    if (serverId === 'local' ? (u.inPlace && u.dir === dir) : (u.remoteReady && u.deploy && u.deploy.serverId === serverId && u.deploy.remotePath === dir)) return true;
  }
  return false;
}
/** Remove the clone an unfinished deploy of `project` left in `dir` on the server; false when dir is not one. */
async function dropUnfinishedRemoteClone(server, dir, project) {
  if (sessionHoldsFolder(server.id, dir)) return false;
  const r = await remoteCompose.execRemote(server, `cat ${remoteCompose.shq(`${dir}/${PENDING_MARK}`)} 2>/dev/null`);
  if (r.code !== 0 || String(r.stdout || '').trim() !== project || folderInUse(server.id, dir)) return false;
  await remoteCompose.removeRemoteDir(server, dir);
  return true;
}
/** The same on this host, for a folder inside STACKS_DIR. */
function dropUnfinishedLocalClone(dir, project) {
  if (!dir.startsWith(STACKS_DIR + path.sep) || sessionHoldsFolder('local', dir)) return false;
  let mark = '';
  try { mark = fs.readFileSync(path.join(dir, PENDING_MARK), 'utf8').trim(); } catch (e) { return false; } // no marker: not ours to remove
  if (mark !== project || folderInUse('local', dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

function gcFolderUploads() {
  const now = Date.now();
  for (const [id, u] of folderUploads) {
    if (now - u.created <= UPLOAD_TTL_MS) continue;
    folderUploads.delete(id);
    // an abandoned upload: its staging folder, or a clone DockGate made (in STACKS_DIR / on the server) - never a folder
    // that was there before the clone or that a project uses by now (adopted after the tab was closed). A remote clone
    // has no local folder (rmSync(undefined) used to throw here and fail every later deploy).
    const ownClone = (serverId, dir) => u.madeHere && !folderInUse(serverId, dir);
    if (u.dir && (!u.inPlace || ownClone('local', u.dir))) { try { fs.rmSync(u.dir, { recursive: true, force: true }); } catch (e) { console.warn('[deploy-upload]', `could not remove ${u.dir}: ${e.message}`); } }
    if (u.remoteReady && u.deploy && u.deploy.server && u.deploy.remotePath && ownClone(u.deploy.server.id, u.deploy.remotePath)) {
      remoteCompose.removeRemoteDir(u.deploy.server, u.deploy.remotePath).catch(e => console.warn('[deploy-upload]', `could not remove ${u.deploy.remotePath} on the server: ${e.message}`));
    }
  }
}

// ---- Background deploy jobs ----
// Once the post-upload phase starts (SFTP to the remote + docker compose up), it runs as a tracked
// job that keeps going even if the browser/modal closes. The UI polls GET /deploy-job/:id for live
// phase + log, and can safely close at any time.
const deployJobs = new Map();
const DEPLOY_JOB_TTL_MS = 30 * 60 * 1000;
function gcDeployJobs() {
  const now = Date.now();
  for (const [id, j] of deployJobs) { if (j.finishedAt && now - j.finishedAt > DEPLOY_JOB_TTL_MS) deployJobs.delete(id); }
}
function jobLog(job, line) { job.log += line + '\n'; }

// ---- Deploy history ----
// Every finished deploy of a stack is recorded with the compose files (and .env) it used, so a stack can be
// compared with and brought back to an earlier version. Jobs are picked up from deployJobs when they
// finish (all deploy paths: folder, Git, sync, Up, Rebuild); the editor's synchronous deploys call
// recordDeploy directly. pull/build-only jobs change nothing that runs, so they are not recorded.
const HISTORY_MAX_BYTES = 256 * 1024;
async function captureComposeFiles(project) {
  const r = await resolveComposeFiles(project).catch(() => null);
  if (!r || !r.files || !r.files.length) return null;
  const names = [...new Set([...r.files.filter(f => f !== r.override).map(f => path.posix.basename(f)), '.env'])]; // DockGate's override is not the project's file
  const out = {}; let total = 0;
  for (const name of names) {
    let content = null;
    try {
      if (r.remote) {
        const x = await remoteCompose.execRemote(r.server, `cat ${remoteCompose.shq(path.posix.join(r.cwd, name))} 2>/dev/null`);
        if (x.code === 0) content = x.stdout;
      } else {
        const fp = path.join(r.cwd, name);
        if (fs.existsSync(fp) && fs.statSync(fp).isFile()) content = fs.readFileSync(fp, 'utf8');
      }
    } catch (e) { content = null; }
    if (content == null) continue;
    total += Buffer.byteLength(content);
    if (total > HISTORY_MAX_BYTES) return null; // too big to keep - the entry is stored without files
    out[name] = content;
  }
  return Object.keys(out).length ? out : null;
}
async function recordDeploy({ project, kind, status, error, sourceIp, startedAt, finishedAt, details = null, serverId: sid = null, noFiles = false, gitCommit = null }) {
  try {
    if (!validateProjectName(project)) return;
    const files = status === 'done' && !noFiles ? await captureComposeFiles(project).catch(() => null) : null; // no files when Docker can not be asked - the entry is kept
    const git = readGitMeta(project), dm = readDeployMeta(project);
    const source = git ? 'git' : (dm && dm.source) || kind || 'deploy';
    const json = files ? JSON.stringify(files) : null;
    const { stmts } = require('../db');
    const serverId = sid || dockerService.getActiveServerId() || 'local';
    const commit = gitCommit || (git && git.deployedCommit) || null;
    stmts.insertComposeDeploy.run({ project, server_id: serverId, kind: kind || 'deploy', source, git_commit: commit ? String(commit).slice(0, 40) : null,
      // the saved files carry the .env (passwords, keys): encrypted like every other secret (Phase 4); the hash only
      // tells two deploys' files apart - keyed, so it can not be used to check a guessed password offline (review)
      status, error: error ? String(error).slice(0, 500) : null, files: json ? require('../auth/secrets').encrypt(json) : null, files_hash: json ? require('../auth/secrets').fingerprint(json).slice(0, 16) : null,
      source_ip: sourceIp || null, started_at: startedAt || null, finished_at: finishedAt || Date.now(), details: details ? JSON.stringify(details).slice(0, 2000) : null });
    stmts.trimComposeDeploys.run(project, serverId, project, serverId);
  } catch (e) { console.warn('[deploy-history]', e.message); }
}
const SKIP_HISTORY = /^(pull|build)$/;
setInterval(() => {
  for (const job of deployJobs.values()) {
    if (!job.finishedAt || job._recorded) continue;
    job._recorded = true;
    const label = job.kind || ((job.steps || []).length === 1 && job.steps[0].id === 'action' ? job.steps[0].label : 'deploy');
    if (SKIP_HISTORY.test(label) || !job.project || job.project === 'all-git-projects') continue;
    recordDeploy({ project: job.project, kind: label, status: job.status === 'done' ? 'done' : 'error', error: job.error, sourceIp: job.sourceIp, startedAt: job.startedAt, finishedAt: job.finishedAt, details: job.details || null });
  }
}, 2000).unref();

// Append streamed command output verbatim (control chars like \r preserved for the terminal viewer).
function jobStream(job, chunk) { job.log += chunk; }
// Update one step's status in the job's per-step list (drives the UI status indicators).
function setStep(job, id, status) { const s = (job.steps || []).find(x => x.id === id); if (s) s.status = status; }

// Ensure an external network exists on the deploy's target daemon (idempotent) - so stacks sharing an
// `external: true` network don't fail with "network ... not found". Failure (already exists) is ignored.
async function ensureNetwork(deploy, name, stream) {
  if (deploy && deploy.mode === 'remote') {
    const q = remoteCompose.shq(name);
    await remoteCompose.execRemote(deploy.server, `docker network inspect ${q} >/dev/null 2>&1 || docker network create ${q}`, stream);
    return;
  }
  // Local: create via the same CLI env/transport compose uses; swallow the "already exists" error.
  const { env } = buildCliEnv(dockerService.getActiveServerId(), 'compose');
  await new Promise((resolve) => {
    const child = spawn('docker', ['network', 'create', name], { env });
    let out = ''; const ch = d => { out += d.toString(); };
    child.stdout.on('data', ch); child.stderr.on('data', ch);
    child.on('error', () => { if (stream) stream(`network ${name}: create skipped\n`); resolve(); });
    child.on('close', () => { if (stream) stream(/already exists/i.test(out) ? `network ${name} already exists\n` : `network ${name} ready\n`); resolve(); });
  });
}

// The async worker: upload to the remote (or promote locally), then either run a multi-stack PLAN
// (user-selected compose files + services + build flags, each its own project) or the classic single up.
/** A stack's record says DockGate made its folder: on the first deploy into STACKS_DIR (its root stack), or kept from before. */
function keepsCreatedFolder(u, name, cwd, baseDir) {
  if (u.deploy && u.deploy.localDir && cwd === baseDir && name === u.project) return true;
  const prev = readDeployMeta(name);
  return !!(prev && prev.createdFolder && prev.workingDir && path.resolve(prev.workingDir) === path.resolve(cwd));
}

async function runDeployJob(job, u, composeFile, up, reqIp) {
  const isRemote = !!(u.deploy && u.deploy.mode === 'remote');
  const isMirror = isRemote && u.deploy.primary === 'dockgate' && !u.deploy.update; // kept in DockGate, copied to the server
  // the record fields of a mirrored project (every stack of a plan shares DockGate's folder and the server folder)
  const mirrorMeta = isMirror ? { primary: 'dockgate', localDir: managedDir(u.project), mirrorRoot: u.deploy.remotePath } : {};
  const isUpdate = !!(u.deploy && u.deploy.update);
  const wantClean = !!(u.deploy && u.deploy.clean);
  const plan = (u.plan && Array.isArray(u.plan.stacks) && u.plan.stacks.length) ? u.plan : null;
  // Per-step status list so the UI shows exactly WHERE the deploy is (mirrors the provisioning step view).
  job.steps = [];
  if (isRemote && isUpdate && wantClean) job.steps.push({ id: 'clean', label: 'Clean remote folder', status: 'pending' });
  job.steps.push({ id: 'upload', label: (isRemote && u.remoteReady) ? 'Verify project on server' : (isRemote ? 'Upload files to the server' : (u.inPlace ? 'Files in place' : 'Stage project files')), status: 'pending' });
  if (plan) {
    for (const n of (plan.createNets || [])) job.steps.push({ id: 'net:' + n, label: 'Ensure network ' + n, status: 'pending' });
    if (up) for (const s of plan.stacks) job.steps.push({ id: 'stack:' + s.name, label: 'Deploy ' + s.name + (s.services && s.services.length ? ' (' + s.services.join(', ') + ')' : ''), status: 'pending' });
  } else if (up) {
    job.steps.push({ id: 'deploy', label: isUpdate ? 'docker compose up --build --force-recreate' : 'docker compose up -d', status: 'pending' });
  }
  let current = null;
  const stream = (chunk) => jobStream(job, chunk);
  try {
    const server = isRemote ? u.deploy.server : null;
    // the server the deploy was started for (step 1), not the one in the top bar now: another tab or another person
    // can change that between the steps, and the records then named a server the files are not on
    const serverId = (server && server.id) || dockerService.getActiveServerId();

    /**
     * The project's Git record: repository, branch, key, webhook secret and the commit in the checkout; the token goes
     * to git-access (encrypted), never into the record (Phase 4). first: the first deploy of the project - an empty
     * branch field is recorded as the branch that was cloned (root: the checkout, on `where`).
     */
    const recordGit = async ({ first = false, where = null, root = '' } = {}) => {
      fs.mkdirSync(managedDir(u.project), { recursive: true });
      const gitComposeFile = plan ? ((plan.stacks[0] && plan.stacks[0].composeFile) || composeFile) : composeFile;
      // Record the commit we just deployed -> the baseline a future redeploy diffs against ("what changed").
      let deployedCommit = u.git.deployedCommit || '';
      try { if (u.dir) deployedCommit = (await gitRun(['-C', u.dir, 'rev-parse', 'HEAD'])).stdout.trim() || deployedCommit; } catch (e) { }
      const { token: gitToken, ...gitRecord } = u.git;
      if (first && !gitRecord.branch && root) {
        try { const b = String(await gitInDir(where, root, ['rev-parse', '--abbrev-ref', 'HEAD'], null, null)).trim(); if (b && b !== 'HEAD') gitRecord.branch = b; }
        catch (e) { console.warn('[deploy]', `${u.project}: the cloned branch was not read (${e.message}) - the record names none`); }
      }
      keepToken(isRemote ? serverId : 'local', u.project, gitToken, u.git.repoUrl);
      const { token: _oldToken, ...prevRecord } = readGitMeta(u.project) || {}; // eslint-disable-line no-unused-vars
      fs.writeFileSync(gitMetaPath(u.project), JSON.stringify({ ...prevRecord, ...gitRecord, serverId: isRemote ? serverId : 'local', deployedCommit, plan: plan || null, deployMode: isRemote ? 'remote' : 'local', remotePath: isRemote ? u.deploy.remotePath : '', composeFile: gitComposeFile, ...(isMirror ? { primary: 'dockgate', localDir: mirrorMeta.localDir } : {}) }, null, 2), { mode: 0o600 });
    };

    // --- 1. Prepare files: upload to the remote, or promote into the local managed dir ---
    let baseDir, uploaded = u.files;
    if (isMirror) {
      // In DockGate for an SSH server (Phase 2b): the staged files become DockGate's copy, which is copied to the server
      const { remotePath } = u.deploy;
      current = 'upload'; setStep(job, 'upload', 'running'); job.phase = 'upload';
      const taken = existingProject(u.project);
      if (taken) throw existingProjectError(u.project, taken);
      const dir = managedDir(u.project);
      fs.rmSync(dir, { recursive: true, force: true }); // an empty leftover folder only
      fs.renameSync(u.dir, dir);
      jobLog(job, `Copying the files to ${remotePath} on the server...\n`);
      const r = await pushMirror({ server, localDir: dir, mirrorRoot: remotePath }, { onData: stream });
      uploaded = r.uploaded;
      setStep(job, 'upload', 'done');
      baseDir = remotePath;
    } else if (isRemote) {
      const { remotePath, update, clean } = u.deploy;
      if (u.remoteReady) {
        // Remote-native Git: repository was already cloned directly on the remote server -> NO SFTP upload needed!
        current = 'upload'; setStep(job, 'upload', 'running'); job.phase = 'upload';
        jobLog(job, `✓ Code ready on server (${server.host || 'remote'} at ${remotePath})\n`);
        setStep(job, 'upload', 'done');
        baseDir = remotePath;
      } else {
        if (update && clean) { current = 'clean'; setStep(job, 'clean', 'running'); job.phase = 'clean'; jobLog(job, `Cleaning ${remotePath} on the server...`); try { await remoteCompose.removeRemoteDir(server, remotePath); } catch (e) { } setStep(job, 'clean', 'done'); }
        current = 'upload'; setStep(job, 'upload', 'running'); job.phase = 'upload'; jobLog(job, `Uploading files to ${remotePath} on the server...\n`);
        uploaded = await remoteCompose.uploadDirToRemote(server, u.dir, remotePath, (d, t) => jobStream(job, `\ruploaded ${d}/${t} files`));
        jobLog(job, `\nUploaded ${uploaded} file(s).`); setStep(job, 'upload', 'done');
        if (u.dir) try { fs.rmSync(u.dir, { recursive: true, force: true }); } catch (e) { }
        baseDir = remotePath;
      }
    } else if (u.inPlace) {
      // Sync of a local Git project: the checkout was updated where it is - nothing to stage or promote.
      current = 'upload'; setStep(job, 'upload', 'running'); job.phase = 'promote';
      baseDir = u.workingDir || managedDir(u.project);
      jobLog(job, `\nFiles are in place (${baseDir}).`); setStep(job, 'upload', 'done');
    } else {
      const dir = managedDir(u.project);
      current = 'upload'; setStep(job, 'upload', 'running'); job.phase = 'promote'; jobLog(job, 'Staging project files...');
      // Never replace a project folder that holds something (it appeared after the name check) - fail instead.
      const taken = existingProject(u.project);
      if (taken) throw existingProjectError(u.project, taken);
      if (u.deploy && u.deploy.localDir) {
        // On the server (STACKS_DIR): another mount - copy, never rename across filesystems
        assertLocalFolderFree(u.deploy.localDir);
        fs.mkdirSync(u.deploy.localDir, { recursive: true });
        // a copy that stops halfway (disk full, a file it can not read) leaves no half folder: it was free before
        try { fs.cpSync(u.dir, u.deploy.localDir, { recursive: true }); }
        catch (e) { fs.rmSync(u.deploy.localDir, { recursive: true, force: true }); throw e; }
        fs.rmSync(u.dir, { recursive: true, force: true });
        baseDir = u.deploy.localDir;
      } else {
        fs.rmSync(dir, { recursive: true, force: true }); // an empty leftover folder only
        fs.renameSync(u.dir, dir);
        baseDir = dir;
      }
      setStep(job, 'upload', 'done');
    }

    // A first Git deploy is recorded NOW, before anything starts: when the first `docker compose up` failed (a wrong
    // image, a port in use, a missing .env) the clone stayed on the server without a record - the key or token chosen
    // in the wizard and the webhook secret were lost, Update from Git answered "Permission denied", and a later Up
    // never brought them back. The clone is also told which key to use, so git by hand works in it.
    if (u.git && !readGitMeta(u.project)) {
      const where = isRemote && !isMirror ? server : null;       // the checkout: on the server, or in DockGate (mirror / this host)
      const root = isMirror ? managedDir(u.project) : baseDir;
      await recordGit({ first: true, where, root });
      if (u.git.keyId) await persistSshConfigForRepo(where, root, u.git.keyId);
      // recorded: the clone is a project's now, not an unfinished deploy's (PENDING_MARK)
      try {
        if (where) await remoteCompose.execRemote(where, `rm -f ${remoteCompose.shq(`${root}/${PENDING_MARK}`)}`);
        else fs.rmSync(path.join(root, PENDING_MARK), { force: true });
      } catch (e) { console.warn('[deploy]', `${u.project}: the unfinished-deploy marker stayed in ${root} (${e.message})`); }
    }

    // --- 2/3. PLAN (multi-stack) OR the classic single-compose path ---
    if (plan) {
      for (const netName of (plan.createNets || [])) {
        current = 'net:' + netName; setStep(job, current, 'running'); job.phase = 'network'; jobLog(job, `\n$ ensure network ${netName}`);
        await ensureNetwork(u.deploy, netName, stream);
        setStep(job, current, 'done');
      }
      const deployed = [];
      const source = u.git ? 'git' : 'folder';
      const placeOf = (s) => {
        const fileBase = path.posix.basename(s.composeFile);
        const subdir = path.posix.dirname(s.composeFile);
        const cwd = isRemote
          ? (subdir === '.' ? baseDir : baseDir.replace(/\/+$/, '') + '/' + subdir)
          : (subdir === '.' ? baseDir : path.join(baseDir, subdir));
        return { fileBase, cwd };
      };
      // Track EVERY selected stack before any of them starts, so a STAGED deploy shows in the list and can be Up'd
      // later - and so does the rest of a deploy whose first stack did not start. (The record was written in the loop
      // below, just before each start: after a failure the stacks behind it were in the clone but nowhere in DockGate.)
      for (const s of plan.stacks) {
        const { fileBase, cwd } = placeOf(s);
        writeDeployMeta(s.name, isRemote
          ? { mode: 'remote', serverId, remotePath: cwd, composeFile: fileBase, source, ...mirrorMeta }
          : { mode: 'local', serverId: 'local', workingDir: cwd, composeFile: fileBase, source, ...(keepsCreatedFolder(u, s.name, cwd, baseDir) ? { createdFolder: true } : {}) });
      }
      for (const s of plan.stacks) {
        const { fileBase, cwd } = placeOf(s);
        if (!up) continue; // staged only - files are placed, nothing started
        current = 'stack:' + s.name; setStep(job, current, 'running'); job.phase = 'up';
        const upArgs = ['-f', fileBase, 'up', '-d'];
        if (s.build && !s.noCache) upArgs.push('--build');
        if (s.pull) upArgs.push('--pull', 'always');
        if (s.noDeps) upArgs.push('--no-deps');
        if (Array.isArray(s.services) && s.services.length) upArgs.push(...s.services);
        jobLog(job, `\n$ [${s.name}] docker compose ${upArgs.join(' ')}`);
        if (isRemote) {
          if (s.build && s.noCache) await remoteCompose.runComposeInRemoteDir(server, cwd, s.name, ['-f', fileBase, 'build', '--no-cache', ...(s.services || [])], stream);
          await remoteCompose.runComposeInRemoteDir(server, cwd, s.name, upArgs, stream);
        } else {
          if (s.build && s.noCache) await runCompose(s.name, ['-f', fileBase, 'build', '--no-cache', ...(s.services || [])], cwd, stream);
          await runCompose(s.name, upArgs, cwd, stream);
        }
        setStep(job, current, 'done'); deployed.push(s.name);
      }
      const allNames = plan.stacks.map(s => s.name);
      job.result = { plan: true, staged: !up, stacks: up ? deployed : allNames, nets: plan.createNets || [] };
      if (!up) jobLog(job, `\n✓ Staged ${allNames.length} stack(s) - not started. Deploy each from the Compose list (Up) when ready.`);
      logAction({ sourceIp: reqIp, server: isRemote ? serverId : undefined, resourceId: u.project, resourceType: 'compose', resourceName: u.project, action: up ? 'deploy-folder-plan' : 'stage-folder-plan', details: { stacks: allNames, nets: plan.createNets || [], staged: !up } });
    } else if (isRemote) {
      const { remotePath, update } = u.deploy;
      writeDeployMeta(u.project, { mode: 'remote', serverId, remotePath, composeFile, source: u.git ? 'git' : 'folder', ...mirrorMeta });
      if (up) {
        // On update: rebuild AND force-recreate so the new image/files actually land in the running container.
        // u.rebuildServices (optional) -> rebuild ONLY those services (+ --no-deps so deps aren't recreated).
        const upArgs = update ? ['up', '-d', '--build', '--force-recreate'] : ['up', '-d'];
        if (update && u.rebuildServices && u.rebuildServices.length) upArgs.push('--no-deps', ...u.rebuildServices);
        current = 'deploy'; setStep(job, 'deploy', 'running'); job.phase = 'up'; jobLog(job, `$ docker compose ${upArgs.join(' ')}`);
        await remoteCompose.runComposeInRemoteDir(server, remotePath, u.project, upArgs, stream);
        setStep(job, 'deploy', 'done');
      }
      job.result = { composeFile, remotePath, updated: !!update };
      logAction({ sourceIp: reqIp, server: serverId, resourceId: u.project, resourceType: 'compose', resourceName: u.project, action: update ? 'update-folder' : 'deploy-folder', details: { files: uploaded, composeFile, remotePath, clean: !!wantClean } });
    } else {
      // Local, single (non-plan) deploy -> record the pointer so it shows as git/folder-managed (badge, Pull, delete-files).
      writeDeployMeta(u.project, { mode: 'local', serverId: 'local', workingDir: baseDir, composeFile, source: u.git ? 'git' : 'folder', ...(u.deploy && u.deploy.localDir ? { createdFolder: true } : (u.inPlace && readDeployMeta(u.project) && readDeployMeta(u.project).createdFolder ? { createdFolder: true } : {})) });
      if (up) {
        const upArgs = (u.git || u.redeploy || isUpdate) ? ['up', '-d', '--build', '--force-recreate'] : ['up', '-d'];
        current = 'deploy'; setStep(job, 'deploy', 'running'); job.phase = 'up'; jobLog(job, `$ docker compose ${upArgs.join(' ')}`); await runCompose(u.project, upArgs, baseDir, stream); setStep(job, 'deploy', 'done');
      }
      job.result = { composeFile };
      logAction({ sourceIp: reqIp, resourceId: u.project, resourceType: 'compose', resourceName: u.project, action: 'deploy-folder', details: { files: u.files, composeFile } });
    }
    // Git-sourced deploy -> remember the repo + the deployed plan so Redeploy can re-clone + re-apply it.
    if (u.git) await recordGit();
    job.phase = 'done'; job.status = 'done'; jobLog(job, '✓ Done'); job.finishedAt = Date.now();
  } catch (err) {
    if (current) setStep(job, current, 'failed');
    job.status = 'error'; job.phase = 'error'; job.error = (err.stderr || err.message || 'deploy failed').toString();
    jobLog(job, '✗ ' + job.error); job.finishedAt = Date.now();
    // a staging folder goes; a folder the project lives in (updated or cloned in place) stays for a retry
    if (!u.inPlace) { try { fs.rmSync(u.dir, { recursive: true, force: true }); } catch (e) { /* staging already gone */ } }
    // a mirrored first deploy that failed before its record was written: DockGate's folder goes, so the name is free again
    if (isMirror && !readDeployMeta(u.project)) { try { fs.rmSync(managedDir(u.project), { recursive: true, force: true }); } catch (e) { jobLog(job, `(could not remove ${managedDir(u.project)}: ${e.message})`); } }
  }
}

// Poll a deploy job's live status + log.
router.get('/deploy-job/:id', (req, res) => {
  const job = deployJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Deploy job not found (it may have finished and expired)' });
  res.json({ id: job.id, project: job.project, status: job.status, phase: job.phase, steps: job.steps || [], log: job.log, error: job.error, result: job.result });
});

router.post('/deploy-folder-start', async (req, res) => {
  try {
    gcFolderUploads();
    const { project, target, update } = req.body || {};
    if (!validateProjectName(project || '')) return res.status(400).json({ error: 'Invalid project name (a-z, 0-9, _, -)' });
    let deploy = { mode: 'local' };

    if (update) {
      // Re-upload an EXISTING remote folder-deployed project to its stored path, then rebuild.
      const meta = readDeployMeta(project);
      if (!meta || meta.mode !== 'remote') return res.status(400).json({ error: 'Update from folder is only for remote folder-deployed projects.' });
      // ADOPTED projects point at the USER'S OWN folder - re-uploading (and especially clean-replace, which
      // rm -rf's remotePath first) would destroy their files. Never update an adopted project in place; the
      // guard here mirrors the DELETE guard so no path can rm -rf an adopted folder. Edit on the server instead.
      if (meta.source === 'adopt') return res.status(400).json({ error: 'This project was adopted in place - DockGate never re-uploads or cleans an adopted folder. Edit the files on the server directly.' });
      // Kept in DockGate: an upload straight to the server would be overwritten by (or drift from) DockGate's copy
      if (mirrorOf(project)) return res.status(400).json({ error: 'This project is kept in DockGate - change its files in the Files tab (upload or edit there), then Up copies them to the server.' });
      const server = remoteCompose.getActiveRemoteServer();
      if (!server || meta.serverId !== dockerService.getActiveServerId()) {
        return res.status(400).json({ error: 'Switch to the server this project was deployed to, then update.' });
      }
      deploy = { mode: 'remote', server, remotePath: meta.remotePath, update: true, clean: !!(target && target.clean), source: meta.source || 'folder' };
    } else {
      if (await dockerService.getComposeProject(project).then(p => p.total > 0).catch(() => false)) {
        return res.status(409).json({ error: `A project named "${project}" already exists` });
      }
      const taken = existingProject(project);
      if (taken) { const e = existingProjectError(project, taken); return res.status(409).json({ error: e.message, projectExists: true }); }
      // target: { mode: 'remote', remotePath } -> files land on the active remote host. Default: local (DockGate).
      if (target && target.mode === 'remote') {
        const server = remoteCompose.getActiveRemoteServer();
        if (!server) return res.status(400).json({ error: 'Remote deploy needs a remote SSH server active in the header.' });
        if (!(await remoteCompose.checkComposeAvailable(server))) {
          return res.status(400).json({ error: 'docker compose (v2) is not available on the remote host - install it there first.' });
        }
        const pl = await placeFor(target, server, project);
        const remotePath = pl.folder;
        await assertRemoteFolderFree(server, remotePath); // a first deploy never writes into a folder that holds something
        deploy = { mode: 'remote', server, remotePath, source: 'folder', ...(pl.place === 'dockgate' ? { primary: 'dockgate' } : {}) };
      } else {
        // this host: "On the server" = STACKS_DIR/<name> (the default when it is mounted), or DockGate's own folder
        const pl = await placeFor(target, null, project);
        if (pl.place === 'server') deploy = { mode: 'local', localDir: pl.folder, source: 'folder' };
      }
    }

    const uploadId = crypto.randomBytes(16).toString('hex');
    const dir = path.join(STAGING_DIR, `${project}-${uploadId}`);
    fs.mkdirSync(dir, { recursive: true });
    folderUploads.set(uploadId, { project, dir, total: 0, files: 0, created: Date.now(), deploy });
    res.json({ uploadId, target: deploy.mode, remotePath: deploy.remotePath, update: !!deploy.update });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

router.post('/deploy-folder-file', (req, res) => {
  try {
    const { uploadId, path: relPath, b64 } = req.body || {};
    const u = folderUploads.get(uploadId);
    if (!u) return res.status(410).json({ error: 'Upload session expired - start over' });
    const rel = safeRelPath(relPath);
    if (!rel) return res.status(400).json({ error: 'Invalid file path' });
    const dest = path.join(u.dir, rel);
    if (!dest.startsWith(u.dir + path.sep)) return res.status(400).json({ error: 'Invalid file path' }); // traversal guard
    const buf = Buffer.from(String(b64 || ''), 'base64');
    u.total += buf.length;
    if (u.total > UPLOAD_MAX_BYTES) {
      fs.rmSync(u.dir, { recursive: true, force: true });
      folderUploads.delete(uploadId);
      return res.status(400).json({ error: 'Folder exceeds the 1GB upload limit - use pre-built images or git-based deploy for large projects' });
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    u.files++;
    res.json({ success: true, files: u.files, bytes: u.total });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// After upload, scan the staged tree for ALL compose files + their services/networks so the UI can let the
// user PICK which file(s), which services, and how to build - instead of auto-detecting a single root file.
router.post('/deploy-folder-scan', async (req, res) => {
  try {
    const u = folderUploads.get((req.body || {}).uploadId);
    if (!u) return res.status(410).json({ error: 'Upload session expired - start over' });
    if (!u.files) return res.status(400).json({ error: 'No files uploaded yet' });
    const files = findComposeFiles(u.dir);
    const scanned = [];
    for (const f of files) scanned.push(await scanComposeFile(u.dir, f));
    res.json({ files: scanned });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/deploy-folder-finish', async (req, res) => {
  const u = folderUploads.get((req.body || {}).uploadId);
  try {
    gcDeployJobs();
    const { uploadId, up = true, plan = null } = req.body || {};
    if (!u) return res.status(410).json({ error: 'Upload session expired - start over' });
    if (!u.files) return res.status(400).json({ error: 'No files uploaded' });
    // On an update, an optional services list rebuilds ONLY those services (see runDeployJob).
    if (u.deploy && u.deploy.update) u.rebuildServices = parseServices(req.body && req.body.services);

    let composeFile;
    if (plan && Array.isArray(plan.stacks) && plan.stacks.length) {
      // Each stack becomes a project of its own name: on a first deploy none of them may take over an existing
      // project (its record, its containers, later its folder on Delete) - the start only checked u.project.
      const names = plan.stacks.map(s => String((s && s.name) || ''));
      const twice = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
      if (twice.length) throw Object.assign(new Error(`Two stacks have the same name (${twice.join(', ')}) - give each one its own name`), { statusCode: 400 });
      if (!(u.deploy && u.deploy.update)) {
        for (const n of names.filter(x => x !== u.project && validateProjectName(x))) {
          if (await dockerService.getComposeProject(n).then(p => p.total > 0).catch(() => false)) throw Object.assign(new Error(`A project named "${n}" already exists - give this stack another name`), { statusCode: 409, projectExists: true });
          const taken = existingProject(n);
          if (taken) throw existingProjectError(n, taken);
        }
      }
      // Multi-stack PLAN: validate each selected stack's compose file (exists in staging + parses).
      for (const s of plan.stacks) {
        if (!validateProjectName(s.name || '')) throw Object.assign(new Error(`Invalid stack name "${s.name}" (a-z, 0-9, _, -)`), { statusCode: 400 });
        const rel = safeRelPath(s.composeFile || '');
        if (u.remoteReady) {
          // The remote scan gives absolute paths inside the clone (absFile); keep them relative to the clone folder -
          // safeRelPath alone only drops the leading "/" and the job then ran in <clone>/<clone path> (Deploy Phase 0).
          const root = String(u.deploy.remotePath || '').replace(/\/+$/, '');
          const raw = String(s.composeFile || '');
          if (path.posix.isAbsolute(raw)) {
            const inClone = root && raw.startsWith(root + '/') ? path.posix.relative(root, raw) : '';
            if (!inClone || inClone.split('/').includes('..')) throw Object.assign(new Error(`The compose file ${raw} is not inside the cloned folder ${root}`), { statusCode: 400 });
            s.composeFile = inClone;
          } else {
            s.composeFile = rel || path.posix.basename(raw || 'docker-compose.yml');
          }
        } else {
          const abs = path.join(u.dir, rel);
          if (!rel || !(abs === u.dir || abs.startsWith(u.dir + path.sep)) || !fs.existsSync(abs)) throw Object.assign(new Error(`Compose file not found in upload: ${s.composeFile}`), { statusCode: 400 });
          s.composeFile = rel; // normalized POSIX-relative
          try { await execFileAsync('docker', ['compose', '-f', path.posix.basename(rel), 'config', '-q'], { cwd: path.join(u.dir, path.posix.dirname(rel)) }); }
          catch (e) { throw Object.assign(new Error(`Invalid compose (${rel}): ` + (e.stderr || e.message)), { statusCode: 400 }); }
        }
      }
      u.plan = { createNets: Array.isArray(plan.createNets) ? plan.createNets.filter(n => typeof n === 'string' && n) : [], stacks: plan.stacks };
      composeFile = plan.stacks[0].composeFile;
    } else if (u.remoteReady) {
      composeFile = u.composeFile || 'docker-compose.yml';
    } else {
      composeFile = findComposeFile(u.dir);
      if (!composeFile) {
        if (!up) {
          composeFile = 'compose.yaml';
          try { fs.writeFileSync(path.join(u.dir, composeFile), `# DockGate - ${u.project}\nservices:\n  app:\n    image: alpine\n    command: echo "Configure services in compose.yaml"\n`); } catch (e) { }
        } else {
          throw Object.assign(new Error('No docker-compose.yml (or compose.yaml) found in the folder'), { statusCode: 400 });
        }
      }
      // Validate synchronously if bringing up
      if (up && composeFile) {
        try { await execFileAsync('docker', ['compose', '-f', composeFile, 'config', '-q'], { cwd: u.dir }); }
        catch (e) { throw Object.assign(new Error(`Invalid compose file: ` + (e.stderr || e.message)), { statusCode: 400 }); }
      }
    }

    // Hand the staging session to a background job: the upload + `docker compose up` continue on the
    // backend even if the client/modal closes. Return the job id immediately so the UI can poll it.
    folderUploads.delete(uploadId); // the job now owns u.dir
    const job = { id: crypto.randomBytes(8).toString('hex'), project: u.project, status: 'running', phase: 'starting', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null,
      ...(up && u.git && u.plan && u.plan.stacks.length > 1 ? { details: { trigger: 'manual', by: req.userId || null, whole: true } } : {}) };
    deployJobs.set(job.id, job);
    runDeployJob(job, u, composeFile, up, req.ip); // not awaited - runs in the background
    res.json({ jobId: job.id, project: u.project });
  } catch (err) {
    // A refusal the user can fix in the same window - a name that exists, two stacks with one name, a compose file
    // that does not parse - keeps the clone and the session: the step is sent again. It used to remove the clone,
    // and the corrected choice then answered "Upload session expired - start over". The window's Cancel (abort) and
    // the session's time limit still clean up.
    const fixable = !!u && (err.statusCode === 400 || err.statusCode === 409);
    if (fixable) return res.status(err.statusCode).json({ error: (err.stderr || err.message || '').toString(), sessionKept: true, ...(err.projectExists ? { projectExists: true } : {}) });
    // Any other failure -> clean the staging dir so a retry starts fresh.
    if (u) {
      if (u.dir) try { fs.rmSync(u.dir, { recursive: true, force: true }); } catch (e) { }
      if (u.remoteReady && u.deploy && u.deploy.server && u.deploy.remotePath) {
        remoteCompose.removeRemoteDir(u.deploy.server, u.deploy.remotePath).catch(() => { });
      }
      folderUploads.delete((req.body || {}).uploadId);
    }
    res.status(err.statusCode || 500).json({ error: (err.stderr || err.message || '').toString() });
  }
});

// Cancel/close mid-upload - drop the staging dir or remote staged folder.
router.post('/deploy-folder-abort', (req, res) => {
  const u = folderUploads.get((req.body || {}).uploadId);
  if (u) {
    if (u.dir) try { fs.rmSync(u.dir, { recursive: true, force: true }); } catch (e) { }
    if (u.remoteReady && u.deploy && u.deploy.server && u.deploy.remotePath) {
      remoteCompose.removeRemoteDir(u.deploy.server, u.deploy.remotePath).catch(() => { });
    }
    folderUploads.delete((req.body || {}).uploadId);
  }
  res.json({ success: true });
});

// ---- Adopt from server (existing on-server folder) ----
// Register a compose file that ALREADY lives on the active remote host IN PLACE (a deploy-meta pointer at
// its own path, source:'adopt') - no upload, no copy. Bind-mounts + relative .env resolve exactly as a hand
// `docker compose up` in that folder would. Unlike Deploy-from-folder (uploads FROM the user's computer) and
// Deploy-from-git (clones), the files are the user's own - so DELETE must NEVER remove them (see the guard).

// Scan an arbitrary on-server ROOT for every compose file (name-agnostic: any *.yml/*.yaml with a top-level
// `services:`), returning each with its ABSOLUTE path + services. ONE bounded remote command (no per-file SSH
// fan-out -> no pool exhaustion), depth/count-limited + `timeout`. Mirrors the remote branch of
// scanComposeFilesForRebuild, generalized to a caller-supplied root.
async function remoteScanComposeFiles(server, root, opts = {}) {
  const maxdepth = Math.min(Math.max(parseInt(opts.maxdepth, 10) || 6, 1), 12);
  const cap = Math.min(Math.max(parseInt(opts.cap, 10) || 80, 1), 200);
  const base = String(root).replace(/\/+$/, '') || '/';
  // ONE bounded remote command. For each candidate *.yml/*.yaml with a top-level `services:`, emit F:<path>
  // then J:<base64 of `docker compose config --format json`> - parsed in Node (robust; no fragile shell JSON)
  // to recover services + external networks + build flags, exactly like scanComposeFile does for local/folder.
  // Truncation is measured on the CANDIDATE stream (pre-filter): fetch cap+1 and emit T:1 if the extra exists.
  // `< /dev/null` stops `docker compose` from consuming the loop's stdin.
  const inner = `cd ${remoteCompose.shq(base)} 2>/dev/null && find . -maxdepth ${maxdepth} -type d \\( -name .git -o -name node_modules -o -name .next -o -name dist -o -name build -o -name .dockgate \\) -prune -o -type f \\( -name '*.yml' -o -name '*.yaml' \\) -print 2>/dev/null | head -$((${cap}+1)) | { i=0; while read f; do i=$((i+1)); if [ "$i" -gt ${cap} ]; then echo 'T:1'; break; fi; if head -c 65536 "$f" 2>/dev/null | grep -qE '^services:'; then echo "F:$f"; printf 'J:'; docker compose -f "$f" config --format json < /dev/null 2>/dev/null | base64 2>/dev/null | tr -d '\\n'; echo; fi; done; }`;
  const out = await remoteCompose.execRemote(server, 'timeout 120 sh -c ' + remoteCompose.shq(inner));
  const files = []; let cur = null, truncated = false;
  for (const line of String(out.stdout || '').split('\n')) {
    if (line === 'T:1') { truncated = true; continue; }
    if (line.startsWith('F:')) {
      const rel = line.slice(2).replace(/^\.\//, '');
      const absFile = path.posix.join(base, rel);
      cur = { absFile, dir: path.posix.dirname(absFile), path: rel, services: [], externalNets: [], hasBuild: false, parseError: null };
      files.push(cur);
    } else if (line.startsWith('J:') && cur) {
      try {
        const cfg = JSON.parse(Buffer.from(line.slice(2).trim(), 'base64').toString('utf8'));
        const svc = cfg.services || {};
        cur.services = Object.keys(svc);
        cur.hasBuild = cur.services.some(s => svc[s] && svc[s].build);
        const nets = cfg.networks || {};
        cur.externalNets = Object.entries(nets).filter(([, v]) => v && v.external).map(([k, v]) => (v && v.name) || k);
      } catch (e) { cur.parseError = 'compose config could not be parsed (unresolved ${VAR} / missing .env?) - you can still adopt it'; }
      cur = null;
    }
  }
  files.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
  return { files, truncated };
}

// POST /adopt-scan { root, maxdepth?, cap? } -> find compose files under an on-server folder, each annotated
// with a suggested unique project name, whether DockGate already manages that folder, and whether a compose
// project is already RUNNING there (so the UI can reuse its exact -p name and avoid a duplicate stack).
/** Adopt on this host (Deploy Phase 3): the folder to scan, inside STACKS_DIR (the only host folder DockGate sees). */
function localAdoptRoot(want) {
  if (!stacksAvailable()) throw Object.assign(new Error(STACKS_MISSING), { statusCode: 400 });
  const root = path.resolve(String(want || STACKS_DIR));
  const real = fs.existsSync(root) ? fs.realpathSync(root) : '';
  const realStacks = fs.realpathSync(STACKS_DIR);
  if (!real || (real !== realStacks && !real.startsWith(realStacks + path.sep))) throw Object.assign(new Error(`Adopt on this host looks inside ${STACKS_DIR} only (the host folder DockGate's container sees)`), { statusCode: 400 });
  return root;
}

router.post('/adopt-scan', async (req, res) => {
  try {
    const server = remoteCompose.getActiveRemoteServer();
    const activeId = dockerService.getActiveServerId();
    let root, files, truncated = false;
    if (server) {
      root = String((req.body && req.body.root) || '').trim();
      if (!isSafeHostPath(root)) return res.status(400).json({ error: 'Invalid or unsafe folder path.' });
      if (!(await remoteCompose.checkComposeAvailable(server))) return res.status(400).json({ error: 'docker compose (v2) is not available on the remote host.' });
      ({ files, truncated } = await remoteScanComposeFiles(server, root, req.body || {}));
    } else {
      // this host: the compose files of a folder inside STACKS_DIR, the same shape as the remote scan
      root = localAdoptRoot(req.body && req.body.root);
      files = [];
      for (const rel of findComposeFiles(root)) {
        const info = await scanComposeFile(root, rel);
        info.absFile = path.join(root, rel); info.dir = path.dirname(info.absFile);
        files.push(info);
      }
    }

    const managedByDir = new Map();          // project folder (normalized) -> managing project name (on this server)
    const reserved = new Set();              // names already taken: managed-here + EVERY running project
    if (fs.existsSync(COMPOSE_DIR)) for (const name of fs.readdirSync(COMPOSE_DIR)) {
      if (!validateProjectName(name)) continue;
      reserved.add(name); // COMPOSE_DIR is a GLOBAL namespace - a managed project of ANY mode/server takes the name
      const meta = readDeployMeta(name);
      if (server && meta && meta.mode === 'remote' && meta.serverId === activeId && meta.remotePath) managedByDir.set(String(meta.remotePath).replace(/\/+$/, ''), name);
      if (!server && meta && meta.mode === 'local' && meta.workingDir) managedByDir.set(path.resolve(meta.workingDir), name);
    }
    let running = [];
    try { running = await dockerService.listComposeProjects(); } catch (e) { /* daemon list is best-effort for badges */ }
    const runningByDir = new Map();
    running.forEach(p => { reserved.add(p.name); if (p.workingDir) runningByDir.set(String(p.workingDir).replace(/\/+$/, ''), p.name); });

    const sanitize = (s) => (String(s).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project');
    const uniq = (b) => { let n = b, i = 2; while (reserved.has(n)) n = `${b}-${i++}`; reserved.add(n); return n; };
    for (const f of files) {
      const dirNorm = String(f.dir).replace(/\/+$/, '');
      f.alreadyManaged = managedByDir.get(dirNorm) || null;   // project name already pointing at this folder
      f.runningProject = runningByDir.get(dirNorm) || null;   // a compose project already up in this folder
      // (1) already-managing name -> idempotent re-adopt; (2) the EXACT -p name of a project running in THIS
      // folder > Up/Down hit the same containers (no duplicate stack); (3) else the folder basename, uniquified
      // against managed + running names so it never clashes with an unrelated project.
      f.suggestedName = f.alreadyManaged || f.runningProject || uniq(sanitize(path.posix.basename(dirNorm)));
    }
    res.json({ root, files, truncated });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// POST /adopt-finish { up, createNets, stacks:[{ name, composeFile(ABSOLUTE), services, build, noCache, pull, noDeps }] }
// Registers each selected compose file as an adopted project (pointer at its own folder) and - if up - runs
// `docker compose up -d [...]` in that folder over SSH. Per-stack isolation: one failure never blocks the rest.
router.post('/adopt-finish', async (req, res) => {
  try {
    gcDeployJobs();
    const server = remoteCompose.getActiveRemoteServer(); // none: Adopt on this host, inside STACKS_DIR (Phase 3)
    const serverId = server ? dockerService.getActiveServerId() : 'local';
    const up = !!(req.body && req.body.up);
    const createNets = (Array.isArray(req.body && req.body.createNets) ? req.body.createNets : []).filter(n => /^[a-zA-Z0-9._-]+$/.test(n));
    const rawStacks = (req.body && Array.isArray(req.body.stacks)) ? req.body.stacks : [];

    const stacks = [];
    const seen = new Set();
    for (const s of rawStacks) {
      if (!s || typeof s.composeFile !== 'string' || !isSafeHostPath(s.composeFile)) return res.status(400).json({ error: 'A selected compose file has an invalid or unsafe path.' });
      const name = String(s.name || '').trim();
      if (!validateProjectName(name)) return res.status(400).json({ error: `Invalid project name: "${name}" (only a-z, 0-9, _, -).` });
      if (seen.has(name)) return res.status(400).json({ error: `Duplicate project name in the selection: "${name}".` });
      seen.add(name);
      // Re-validate uniqueness vs an EXISTING project - allow only an idempotent re-adopt of the SAME folder.
      const existing = readDeployMeta(name);
      const wantDir = path.posix.dirname(s.composeFile).replace(/\/+$/, '');
      if (!server) {
        // this host: the folder must be inside STACKS_DIR and hold that compose file
        try { localAdoptRoot(wantDir); } catch (e) { return res.status(e.statusCode || 400).json({ error: e.message }); }
        if (!fs.existsSync(s.composeFile)) return res.status(400).json({ error: `${s.composeFile} is not there` });
      }
      const same = existing && (server
        ? existing.mode === 'remote' && existing.serverId === serverId && String(existing.remotePath).replace(/\/+$/, '') === wantDir
        : existing.mode === 'local' && path.resolve(existing.workingDir || '') === path.resolve(wantDir));
      if (existing && !same) {
        return res.status(409).json({ error: `A different project named "${name}" already exists - rename this one.` });
      }
      if (!server) {
        // a project kept in DockGate without a deploy record (written in the editor) takes the name too
        const taken = !existing && existingProject(name);
        if (taken) return res.status(409).json({ error: existingProjectError(name, taken).message });
        // not inside (or around) another project's folder: deleting that one with its files would remove this one
        const around = stacksProjectAround(path.resolve(wantDir));
        if (around && around.name !== name) return res.status(409).json({ error: `${wantDir} is ${around.inside ? 'inside' : 'around'} the folder of project "${around.name}" (${around.dir}) - adopt that project, or pick a folder of its own` });
      }
      stacks.push({ name, composeFile: s.composeFile, services: parseServices(s.services), build: !!s.build, noCache: !!s.noCache, pull: !!s.pull, noDeps: !!s.noDeps });
    }
    if (!stacks.length) return res.status(400).json({ error: 'No valid compose files selected.' });

    const job = { id: crypto.randomBytes(8).toString('hex'), project: stacks.map(s => s.name).join(', '), status: 'running', phase: 'starting', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null, steps: [] };
    for (const n of createNets) job.steps.push({ id: 'net:' + n, label: 'Ensure network ' + n, status: 'pending' });
    for (const s of stacks) job.steps.push({ id: 'stack:' + s.name, label: (up ? 'Adopt & deploy ' : 'Track ') + s.name, status: 'pending' });
    deployJobs.set(job.id, job);
    const p = { server, serverId, up, createNets, stacks, reqIp: req.ip };
    if (server) runAdoptJob(job, p); else dockerService.withServer('local', () => runAdoptJob(job, p));
    res.json({ jobId: job.id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Worker: per-stack, write the in-place pointer then (optionally) run compose in the stack's own remote folder.
// This is runDeployJob's per-stack loop MINUS the upload step (files already on the server), mirroring
// runRebuildPlanJob's remote path. A stack whose `up` fails still keeps its pointer, so it lists as DOWN.
async function runAdoptJob(job, p) {
  const stream = (c) => jobStream(job, c);
  const deploy = p.server ? { mode: 'remote', server: p.server } : { mode: 'local' };
  // Compose in the stack's own folder: over SSH, or on this host's daemon (Adopt on this host, Phase 3)
  const compose = (cwd, name, args) => (p.server ? remoteCompose.runComposeInRemoteDir(p.server, cwd, name, args, stream) : runCompose(name, args, cwd, stream));
  try {
    for (const netName of p.createNets) {
      setStep(job, 'net:' + netName, 'running'); job.phase = 'network'; jobLog(job, `\n$ ensure network ${netName}`);
      try { await ensureNetwork(deploy, netName, stream); } catch (e) { jobLog(job, `\nnetwork ${netName}: ${e.message}`); }
      setStep(job, 'net:' + netName, 'done');
    }
    const tracked = [], deployed = [], failed = [];
    for (const s of p.stacks) {
      const cwd = path.posix.dirname(s.composeFile);
      const fileBase = path.posix.basename(s.composeFile);
      setStep(job, 'stack:' + s.name, 'running');
      try {
        // In-place pointer. source:'adopt' -> the DELETE guard refuses to remove the user's own folder.
        writeDeployMeta(s.name, p.server
          ? { mode: 'remote', serverId: p.serverId, remotePath: cwd, composeFile: fileBase, source: 'adopt' }
          : { mode: 'local', serverId: 'local', workingDir: cwd, composeFile: fileBase, source: 'adopt' });
        tracked.push(s.name);
        if (p.up) {
          job.phase = 'up';
          const upArgs = ['-f', fileBase, 'up', '-d'];
          if (s.build && !s.noCache) upArgs.push('--build');
          if (s.pull) upArgs.push('--pull', 'always');
          if (s.noDeps) upArgs.push('--no-deps');
          if (s.services.length) upArgs.push(...s.services);
          jobLog(job, `\n$ [${s.name}] docker compose ${upArgs.join(' ')}`);
          if (s.build && s.noCache) await compose(cwd, s.name, ['-f', fileBase, 'build', '--no-cache', ...s.services]);
          await compose(cwd, s.name, upArgs);
          deployed.push(s.name);
        }
        setStep(job, 'stack:' + s.name, 'done');
      } catch (e) {
        // Pointer is already written -> the stack still lists (DOWN) and can be started later. Isolate the failure.
        failed.push(s.name);
        setStep(job, 'stack:' + s.name, 'failed');
        jobLog(job, `\n✗ [${s.name}] ${(e.stderr || e.message || 'failed').toString()}`);
      }
    }
    job.result = { adopt: true, up: p.up, tracked, deployed, failed };
    // tracked = pointers written (a failed-`up` stack is still tracked -> lists as DOWN, startable later).
    const parts = [`${tracked.length} adopted`];
    if (p.up) parts.push(`${deployed.length} deployed`);
    if (failed.length) parts.push(`${failed.length} failed`);
    jobLog(job, `\n${failed.length ? '⚠' : '✓'} ${parts.join(', ')}.`);
    job.status = failed.length ? 'error' : 'done'; job.phase = job.status; job.finishedAt = Date.now();
    logAction({ sourceIp: p.reqIp, server: p.serverId, resourceType: 'compose', resourceName: job.project, action: p.up ? 'adopt-deploy' : 'adopt-track', details: { tracked, deployed, failed, up: p.up } });
  } catch (err) {
    job.status = 'error'; job.phase = 'error'; job.error = (err.stderr || err.message || 'adopt failed').toString();
    jobLog(job, '\n✗ ' + job.error); job.finishedAt = Date.now();
  }
}

// Step 1 of the unified Git deploy (same pipeline as folder deploy): clone the repo into a staging
// session, scan it for ALL compose files, and return them so the UI can show the "Choose what to deploy"
// picker (multi-stack). Step 2 is the shared POST /deploy-folder-finish with the chosen plan.
router.post('/deploy-git-prepare', async (req, res) => {
  const { keyId = '', branch = '', project, target } = req.body || {};
  let token = String((req.body || {}).token || '');
  try {
    gcFolderUploads();
    let repoUrl; ({ repoUrl, token } = gitInput({ repoUrl: (req.body || {}).repoUrl, token, keyId }));
    if (!validateProjectName(project || '')) return res.status(400).json({ error: 'Invalid project name (a-z, 0-9, _, -)' });
    const isHttp = /^https?:\/\//i.test(repoUrl || '');
    const isSsh = /^(ssh:\/\/|[\w.-]+@[\w.-]+:)/.test(repoUrl || '');
    if (!repoUrl || !(isHttp || isSsh)) return res.status(400).json({ error: 'A git URL is required (https://... or git@host:owner/repo.git for an SSH key)' });
    if (keyId && !isSsh) return res.status(400).json({ error: 'With an SSH key, use the SSH clone URL (git@host:owner/repo.git)' });
    if (await dockerService.getComposeProject(project).then(p => p.total > 0).catch(() => false)) {
      return res.status(409).json({ error: `A project named "${project}" already exists`, projectExists: true, project });
    }
    const taken = existingProject(project);
    if (taken) return res.status(409).json({ error: existingProjectError(project, taken).message, projectExists: true, project });
    const uploadId = crypto.randomBytes(16).toString('hex');
    const secret = crypto.randomBytes(18).toString('hex');

    // Remote server deploy -> clone directly ON THE REMOTE SERVER (native, superfast, no SFTP upload needed later!)
    if (target && target.mode === 'remote') {
      const server = remoteCompose.getActiveRemoteServer();
      if (!server) return res.status(400).json({ error: 'Remote deploy needs a remote SSH server active in the header.' });
      if (!(await remoteCompose.checkComposeAvailable(server))) return res.status(400).json({ error: 'docker compose (v2) is not available on the remote host - install it there first.' });

      const pl = await placeFor(target, server, project);
      const remotePath = pl.folder;
      const deploy = { mode: 'remote', server, remotePath, source: 'git', serverId: server.id };

      if (pl.place !== 'dockgate') {
        // this same deploy again (its answer was lost): go on with the clone that is there
        const again = sameGitSession({ project, repoUrl, branch, keyId, token, serverId: server.id, folder: remotePath });
        if (again) {
          again.u.created = Date.now();
          return res.json({ uploadId: again.id, files: again.u.scanFiles, target: 'remote', remotePath, webhookSecret: again.u.git.secret, resumed: true });
        }
        await dropUnfinishedRemoteClone(server, remotePath, project); // a clone no session knows any more (DockGate restarted)
      }
      // Clone only into a missing or empty folder - never rm -rf what is there (Deploy Phase 0)
      await assertRemoteFolderFree(server, remotePath);
      // made by this clone (missing before): only such a folder is removed again when the deploy is abandoned
      const madeHere = !/yes/.test(String((await remoteCompose.execRemote(server, `[ -e ${remoteCompose.shq(remotePath)} ] && echo yes`)).stdout || ''));

      // In DockGate (Phase 2b): cloned here like a local In DockGate project; the deploy job copies it to remotePath
      if (pl.place === 'dockgate') {
        const c = await cloneToStaging(project, uploadId, { repoUrl, branch, keyId, token });
        if (c.error) return res.status(400).json({ error: c.error });
        folderUploads.set(uploadId, { project, dir: c.dir, total: 0, files: 1, created: Date.now(), deploy: { ...deploy, primary: 'dockgate' }, git: { repoUrl, branch, keyId: keyId || '', token: keyId ? '' : token, secret, deployedCommit: c.deployedCommit, serverId: server.id } });
        return res.json({ uploadId, files: c.scanned, target: 'remote', place: 'dockgate', remotePath, webhookSecret: secret });
      }
      await remoteCompose.execRemote(server, `mkdir -p ${remoteCompose.shq(path.posix.dirname(remotePath))}`);

      const cloneArgs = ['clone', '--depth', '1'];
      if (branch) cloneArgs.push('--branch', branch);
      // a plain URL: no access token in the server checkout's .git/config (a login on the server could read it) nor in
      // the command line - it comes on stdin, for the credential helper (Phase 4 + review I3)
      cloneArgs.push(repoUrl, remotePath);

      // Clone natively ON THE REMOTE SERVER (superfast gigabit network!)
      await remoteCompose.runGitOnRemote(server, keyId, null, cloneArgs, null, keyId ? null : credOfToken(token, repoUrl));

      await knowAllBranches(server, remotePath);

      // Scan compose files directly on the remote server
      const { files } = await remoteScanComposeFiles(server, remotePath, { maxdepth: 6 });
      let deployedCommit = '';
      try { deployedCommit = (await remoteCompose.runGitOnRemote(server, null, remotePath, ['rev-parse', 'HEAD'])).trim(); } catch (e) { }

      // marked until the deploy is recorded (runDeployJob): see PENDING_MARK
      const marked = await remoteCompose.execRemote(server, `printf %s ${remoteCompose.shq(project)} > ${remoteCompose.shq(`${remotePath}/${PENDING_MARK}`)}`);
      if (marked.code !== 0) console.warn('[deploy]', `${project}: the clone was not marked as unfinished (${String(marked.stderr || '').trim()})`);
      folderUploads.set(uploadId, { project, remoteReady: true, madeHere, scanFiles: files, total: 0, files: 1, created: Date.now(), deploy, git: { repoUrl, branch, keyId: keyId || '', token: keyId ? '' : token, secret, deployedCommit, serverId: server.id } });
      return res.json({ uploadId, files, target: deploy.mode, remotePath: deploy.remotePath, webhookSecret: secret });
    }

    // This host, "On the server" (STACKS_DIR): clone straight into the project's folder - it is another mount, so
    // no staging + rename; the job then runs there in place (Deploy Phase 2a).
    let pl;
    try { pl = await placeFor(target, null, project); }
    catch (e) {
      // the folder is not empty: this same deploy again, or the clone of one that never finished? (see PENDING_MARK)
      const t = target || {};
      const wanted = e.statusCode === 409 && t.place !== 'dockgate' && stacksAvailable() ? (t.folder ? path.resolve(String(t.folder)) : localStacksFolder(project)) : '';
      if (!wanted) throw e;
      const again = sameGitSession({ project, repoUrl, branch, keyId, token, serverId: 'local', folder: wanted });
      if (again) {
        again.u.created = Date.now();
        return res.json({ uploadId: again.id, files: again.u.scanFiles, target: 'local', place: 'server', folder: wanted, webhookSecret: again.u.git.secret, resumed: true });
      }
      if (!dropUnfinishedLocalClone(wanted, project)) throw e;
      pl = await placeFor(target, null, project);
    }
    if (pl.place === 'server') {
      fs.mkdirSync(path.dirname(pl.folder), { recursive: true });
      // claim the folder: made here (removed again on failure), or an empty one that was there (left as it is)
      let madeHere = false;
      try { fs.mkdirSync(pl.folder); madeHere = true; } catch (e) { if (e.code !== 'EEXIST') throw e; assertLocalFolderFree(pl.folder); }
      const giveBack = () => { if (madeHere) fs.rmSync(pl.folder, { recursive: true, force: true }); };
      const cloneArgs = ['clone', '--depth', '1'];
      if (branch) cloneArgs.push('--branch', branch);
      // The folder is the project's own (its services may mount it): no access token in its .git/config - cloned from
      // the plain URL, the token comes from the credential helper; DockGate keeps it in git-access for each fetch.
      cloneArgs.push(repoUrl, pl.folder);
      try { await gitCred(keyId, credOfToken(token, repoUrl), cloneArgs); }
      catch (e) { giveBack(); return res.status(400).json({ error: 'git clone failed: ' + redactToken(e.stderr || e.message, token) }); }
      await knowAllBranches(null, pl.folder);
      const files = findComposeFiles(pl.folder);
      const scanned = [];
      for (const f of files) scanned.push(await scanComposeFile(pl.folder, f));
      let deployedCommit = '';
      try { deployedCommit = (await gitRun(['-C', pl.folder, 'rev-parse', 'HEAD'])).stdout.trim(); } catch (e) { /* the record says nothing */ }
      // dir = the folder itself (validation reads it there); inPlace: the job does not copy or remove it
      try { fs.writeFileSync(path.join(pl.folder, PENDING_MARK), project); } // marked until the deploy is recorded
      catch (e) { console.warn('[deploy]', `${project}: the clone was not marked as unfinished (${e.message})`); }
      folderUploads.set(uploadId, { project, dir: pl.folder, inPlace: true, madeHere, scanFiles: scanned, workingDir: pl.folder, total: 0, files: 1, created: Date.now(), deploy: { mode: 'local', source: 'git', serverId: 'local', localDir: pl.folder }, git: { repoUrl, branch, keyId: keyId || '', token: keyId ? '' : token, secret, deployedCommit, serverId: 'local', localDir: pl.folder } });
      return res.json({ uploadId, files: scanned, target: 'local', place: 'server', folder: pl.folder, webhookSecret: secret });
    }

    // Local daemon deploy, In DockGate:
    const c = await cloneToStaging(project, uploadId, { repoUrl, branch, keyId, token });
    if (c.error) return res.status(400).json({ error: c.error });
    const deploy = { mode: 'local', source: 'git', serverId: 'local' };
    folderUploads.set(uploadId, { project, dir: c.dir, total: 0, files: 1, created: Date.now(), deploy, git: { repoUrl, branch, keyId: keyId || '', token: keyId ? '' : token, secret, deployedCommit: c.deployedCommit, serverId: 'local' } });
    res.json({ uploadId, files: c.scanned, target: deploy.mode, remotePath: deploy.remotePath, webhookSecret: secret });
  } catch (err) { res.status(err.statusCode || 500).json({ error: redactToken(err.message, token) }); }
});

/**
 * Clone a repository into a staging folder in DockGate (the deploy job moves it into the project's folder).
 * Returns { dir, scanned, deployedCommit }, or { error } when the clone failed (the folder is gone again).
 */
async function cloneToStaging(project, uploadId, { repoUrl, branch, keyId, token }) {
  const dir = path.join(STAGING_DIR, `${project}-${uploadId}`);
  fs.mkdirSync(dir, { recursive: true });
  const cloneArgs = ['clone', '--depth', '1'];
  if (branch) cloneArgs.push('--branch', branch);
  // the plain URL: no access token in the checkout's .git/config - the credential helper gives it (Phase 4, review I3)
  cloneArgs.push(repoUrl, dir);
  try { await gitCred(keyId, credOfToken(token, repoUrl), cloneArgs); }
  catch (e) { fs.rmSync(dir, { recursive: true, force: true }); return { error: 'git clone failed: ' + redactToken(e.stderr || e.message, token) }; }
  await knowAllBranches(null, dir);
  const scanned = [];
  for (const f of findComposeFiles(dir)) scanned.push(await scanComposeFile(dir, f));
  let deployedCommit = '';
  try { deployedCommit = (await gitRun(['-C', dir, 'rev-parse', 'HEAD'])).stdout.trim(); } catch (e) { /* the record says nothing */ }
  return { dir, scanned, deployedCommit };
}

// Git info for a project (used by the UI to show redeploy + webhook). No token returned.
router.get('/:project/git', async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const ctx = await resolveProjectGitContext(req.params.project);
    if (!ctx || !ctx.isGit) return res.json({ gitManaged: false, ...(ctx && ctx.gitError ? { gitError: ctx.gitError } : {}) });
    // its folder may be gone (deleted or moved outside DockGate): the page says so, with what to do
    let folderGone = null;
    try { await assertRootFor(ctx, engineGitFor(ctx)); } catch (e) { if (e.folderGone) folderGone = e.message; }
    res.json({
      gitManaged: true,
      ...(folderGone ? { folderGone: true, gitError: folderGone } : {}),
      repoUrl: redactRemoteUrl(ctx.repoUrl), // an http record keeps its credentials (a token is never sent over http): not shown
      branch: ctx.branch || 'HEAD',
      subdir: ctx.subdir || '',
      hasToken: !!ctx.token,
      hasKey: !!ctx.keyId,
      webhookSecret: ctx.secret || '',
      deployedCommit: ctx.deployedCommit || '',
      serverId: ctx.serverId || 'local',
      type: ctx.type,
      repoRoot: ctx.repoRoot,
      ...gitCardFacts(req.params.project, ctx),
    });
  } catch (err) { res.json({ gitManaged: false, error: (err.message || '').toString() }); }
});

/**
 * What the Git card says of a project (Deploy Phase 5): where its Git is - this host, an SSH server, or DockGate with
 * the files copied to the server (no Git there) -, how DockGate reaches the repository, and its last update.
 * Never a token.
 */
function gitCardFacts(project, ctx) {
  const { stmts } = require('../db');
  const sid = ctx.serverId || 'local';
  const serverName = (id) => { if (!id || id === 'local') return 'this DockGate host'; const s = stmts.getServer.get(id); return s ? (s.name || s.host) : id; };
  let where;
  if (ctx.mirror) where = { kind: 'dockgate', folder: ctx.repoRoot, serverName: serverName(sid), serverFolder: ctx.mirror.mirrorRoot, label: `In DockGate (${ctx.repoRoot}) - the files are copied to ${serverName(sid)}, ${ctx.mirror.mirrorRoot}, when the stack starts; there is no Git on the server` };
  else if (ctx.server) where = { kind: 'server', folder: ctx.repoRoot, serverName: serverName(sid), label: `On the server ${serverName(sid)}: ${ctx.repoRoot}` };
  else where = { kind: 'host', folder: ctx.repoRoot, serverName: serverName('local'), label: `On this DockGate host: ${ctx.repoRoot}` };
  let access;
  if (ctx.keyId) {
    const k = stmts.getSshKey ? stmts.getSshKey.get(ctx.keyId) : null;
    access = { method: 'key', keyId: String(ctx.keyId), label: `SSH key ${k ? k.name : ctx.keyId}${ctx.accessFrom ? ' (Git > Access)' : ''}` };
  } else if (ctx.token) {
    const host = ctx.legacyToken ? '' : require('../git-access').get(sid, ctx.accessProject || project).host;
    access = { method: 'token', label: `Access token${host ? ` for ${host}` : ''}` };
  } else access = { method: 'server', label: "The server's own git setup (its user's SSH key or credential helper)" };
  const last = stmts.getGitUpdates.all(sid, project, 1)[0];
  return { where, access, lastUpdate: last ? { result: last.result, mode: last.mode, at: last.created_at, message: last.message || '' } : null };
}

// Cheap "is the repo ahead of what we deployed?" check via `git ls-remote` (no clone). Cached 5 min/project
// so the list can poll it without hammering the remote. Powers the "update" badge on git projects.
const gitStatusCache = new Map();
const GIT_STATUS_TTL = 5 * 60 * 1000;
router.get('/:project/git-status', async (req, res) => {
  const project = req.params.project;
  try {
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const cached = gitStatusCache.get(project); // before the context: the list polls this for every stack
    if (cached && Date.now() - cached.at < GIT_STATUS_TTL && req.query.fresh !== '1') return res.json(cached.result);
    const ctx = await resolveProjectGitContext(project);
    if (!ctx || !ctx.isGit) return res.json({ gitManaged: false });
    const deployedSHA = (ctx.deployedCommit || '').trim();
    const ref = (ctx.branch && ctx.branch !== 'HEAD') ? ctx.branch : 'HEAD';
    let remoteSHA = '';
    try {
      // the checkout's origin with the access DockGate keeps for it, here or on the SSH server (Phase 4 review I4:
      // origin no longer carries a token - the credential helper gives it)
      const git = engineGitFor(ctx);
      const out = await git(['ls-remote', await gitSourceFor(ctx, git, { readOnly: true }), ref]);
      remoteSHA = ((String(out || '').split('\n').find(Boolean) || '').split(/\s+/)[0] || '').trim();
    } catch (e) { /* unreachable / auth - report unknown, not behind */ }
    // a files-only update (Update from Git without starting) moved the checkout: the new commit is pulled but not
    // started - that is not "an update to offer" (the window would say "already at the newest commit")
    let checkoutSHA = ctx.type === 'managed' ? String((readGitMeta(project) || {}).checkoutCommit || '').trim() : '';
    // ...and so did a `git pull` typed by hand on the server, which DockGate's record does not know yet: the checkout
    // itself is asked (only when the repository is ahead of what runs). The list offered such a project as an update
    // while the Update window said "nothing new" - the files are new, the containers are not: it is to be started.
    if (remoteSHA && deployedSHA !== remoteSHA && checkoutSHA !== remoteSHA) {
      try { checkoutSHA = String(await engineGitFor(ctx)(['rev-parse', 'HEAD'])).trim() || checkoutSHA; }
      catch (e) { console.warn('[git-status]', `${project}: the checkout's commit was not read (${e.message})`); }
    }
    const pulled = !!(remoteSHA && checkoutSHA === remoteSHA && deployedSHA !== remoteSHA);
    const result = { gitManaged: true, deployedSHA, remoteSHA, hasBaseline: !!deployedSHA, behind: !pulled && !!(deployedSHA && remoteSHA && deployedSHA !== remoteSHA), pulled };
    gitStatusCache.set(project, { at: Date.now(), result });
    res.json(result);
  } catch (err) { res.json({ gitManaged: false, error: (err.message || '').toString() }); }
});

// Re-deploy a Git project: re-clone fresh -> re-apply the stored plan/compose (re-transfer for remote) via
// the shared runDeployJob -> live console. Works for single AND multi-stack git deploys.
/**
 * Sync a DockGate-managed Git project: bring its EXISTING checkout to the newest commit of its branch (engineUpdate -
 * fast-forward, or reset --hard only when the user asked for force), show what changed, then run Compose there.
 * Never re-clones and never deletes the folder: untracked files (.env, data) stay (Deploy Phase 0). A checkout with
 * its own changes stops the job with engineUpdate's 409 text. Local projects always run on the local daemon, whatever
 * server the header has (webhooks and schedules call this too).
 */
function gitRedeployJob(project, reqIp, { force = false, source = 'button', mirror = undefined, user = null, by = null } = {}) {
  const meta = readGitMeta(project);
  if (!meta) { const e = new Error('Not a Git-managed project'); e.statusCode = 400; throw e; }
  const release = takeGitLock(meta.serverId || 'local', project); // 409 when an update of this stack is running
  gcDeployJobs();
  const job = { id: crypto.randomBytes(8).toString('hex'), project, status: 'running', phase: 'starting', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null,
    details: { trigger: { webhook: 'webhook:compose', schedule: 'schedule:git-sync' }[source] || 'manual', by: by || user, whole: true } }; // for the deploy history
  deployJobs.set(job.id, job);

  (async () => {
    try {
      const ctx = await resolveProjectGitContext(project);
      if (!ctx || !ctx.isGit) throw Object.assign(new Error('Not a Git-managed project'), { statusCode: 400 });
      const wantRemote = ctx.serverId !== 'local' || meta.deployMode === 'remote';
      const server = ctx.mirror ? ctx.mirror.server : ctx.server; // kept in DockGate: Git here, Compose on that server
      if (wantRemote && !server) throw Object.assign(new Error(`Target server ("${meta.serverId || 'unknown'}") was not found in the database.`), { statusCode: 400 });
      // a change made by hand on the server stops the update before DockGate's checkout moves (automatic runs never choose)
      if (ctx.mirror) await mirrorPrecheck(project, mirror);

      job.phase = 'pull';
      if (force) jobLog(job, 'Force sync: tracked files changed on the server are replaced by the repository version; untracked files (.env, data) stay.\n');
      const { before, after, historyId } = await engineUpdate(project, ctx, { force, source, ip: reqIp, user, haveLock: true, log: (m) => jobLog(job, (server ? `[${server.host}] ` : '') + m) });
      job.gitHistoryId = historyId;
      await logGitChanges(job, ctx.server, ctx.repoRoot, before, after, ctx.keyId);
      const dm = readDeployMeta(project);
      // deployedCommit is written only once Compose succeeded: a failed start keeps the old one, so the schedule
      // tries again and the update badge stays (locally runDeployJob writes it at its end).

      if (wantRemote) {
        const composeFile = meta.composeFile || 'docker-compose.yml';
        job.phase = 'up';
        jobLog(job, `\n[${server.host}]`);
        try { await upAfterGitUpdate(project, ctx, meta, (c) => jobStream(job, c), (m) => jobLog(job, m), { mirror }); }
        catch (e) { setHistoryDeploy(historyId, 'failed'); throw e; }
        setHistoryDeploy(historyId, 'done');
        const remotePath = ctx.mirror ? ctx.mirror.mirrorRoot : ctx.repoRoot;
        const keep = ctx.mirror ? { primary: 'dockgate', localDir: ctx.mirror.localDir, mirrorRoot: ctx.mirror.mirrorRoot } : {};
        fs.writeFileSync(gitMetaPath(project), JSON.stringify({ ...readGitMeta(project), serverId: server.id, deployedCommit: after || before, deployMode: 'remote', remotePath }, null, 2), { mode: 0o600 });
        // a deploy of several stacks: each has its own record since the deploy. Written here, the project's name got the
        // top folder with the FIRST stack's compose file (its Up then ran another stack's file), or a stack that is none
        if (!(meta.plan && Array.isArray(meta.plan.stacks) && meta.plan.stacks.length)) writeDeployMeta(project, { mode: 'remote', serverId: server.id, remotePath, composeFile, source: 'git', ...keep });
        job.phase = 'done'; job.status = 'done';
        jobLog(job, '\n✓ Redeploy completed successfully');
        job.finishedAt = Date.now();
        logAction({ sourceIp: reqIp, server: server.id, resourceId: project, resourceType: 'compose', resourceName: project, action: 'redeploy', details: { commit: after, force } });
      } else {
        // Compose runs in the folder as it is now (no staging, no promote) and on the local daemon.
        const u = { project, inPlace: true, files: 0, deploy: { mode: 'local', source: 'git' }, git: { repoUrl: meta.repoUrl, branch: meta.branch, keyId: meta.keyId, token: tokenOf(meta.serverId, project, meta), secret: meta.secret, serverId: 'local', deployedCommit: after || before, ...(meta.localDir ? { localDir: meta.localDir } : {}) }, plan: meta.plan || null };
        // where the checkout is: its clone root in STACKS_DIR (Phase 2a), else the single stack's folder / DockGate's
        if (meta.localDir) u.workingDir = meta.localDir;
        else if (dm && dm.workingDir && !u.plan) u.workingDir = dm.workingDir;
        await dockerService.withServer('local', () => runDeployJob(job, u, meta.composeFile, true, reqIp));
        setHistoryDeploy(historyId, job.status === 'done' ? 'done' : 'failed');
      }
    } catch (err) {
      if (err.skipped || err.mirrorDrift) job.skipped = true; // a change made by hand on the server waits for the user's choice
      if (err.held) job.held = true;
      job.status = 'error'; job.phase = 'error'; job.error = redactToken((err.stderr || err.message || 'redeploy failed').toString(), tokenOf(meta.serverId, project, meta)); jobLog(job, '✗ ' + job.error); job.finishedAt = Date.now();
    } finally { release(); }
  })();
  return job;
}

/**
 * Start a Git project after its checkout was updated, the way it was deployed: every stack of its stored plan in
 * that stack's folder, or its one compose file in the project folder. Remote over SSH; local on the local daemon.
 */
async function upAfterGitUpdate(project, ctx, meta, onData, log, opts = {}) {
  let server = ctx.server, root = ctx.repoRoot, workDir = ctx.workingDir;
  if (ctx.mirror) {
    // kept in DockGate: copy the updated checkout to the server folder first (opts.mirror: the drift choice), run there
    if (!ctx.mirror.server) throw Object.assign(new Error(`The server of ${project} is not in DockGate any more`), { statusCode: 400 });
    await pushMirror(ctx.mirror, { choice: opts.mirror, onData });
    server = ctx.mirror.server; root = ctx.mirror.mirrorRoot;
    workDir = ctx.subdir ? path.posix.join(root, ctx.subdir) : root;
  }
  const up = (name, cwd, args) => (server
    ? remoteCompose.runComposeInRemoteDir(server, cwd, name, args, onData)
    : dockerService.withServer('local', () => runCompose(name, args, cwd, onData)));
  const plan = meta && meta.plan && Array.isArray(meta.plan.stacks) && meta.plan.stacks.length ? meta.plan : null;
  if (plan) {
    for (const s of plan.stacks) {
      const rel = safeRelPath(s.composeFile || '') || 'docker-compose.yml';
      const sub = path.posix.dirname(rel);
      const cwd = sub === '.' ? root : (server ? path.posix.join(root, sub) : path.join(root, sub));
      const args = ['-f', path.posix.basename(rel), 'up', '-d', '--build', '--force-recreate', ...(Array.isArray(s.services) ? s.services : [])];
      log(`\n$ [${s.name}] docker compose ${args.join(' ')} (in ${cwd})\n`);
      await up(s.name, cwd, args);
    }
    return;
  }
  const composeFile = ctx.composeFile || (meta && meta.composeFile) || 'docker-compose.yml';
  const args = ['-f', server ? path.posix.basename(composeFile) : composeFile, 'up', '-d', '--build', '--force-recreate'];
  log(`\n$ docker compose ${args.join(' ')} (in ${workDir})\n`);
  await up(project, workDir, args);
}

/** Log the files that changed between two commits of a checkout (both present after the update). */
async function logGitChanges(job, server, root, before, after, keyId) {
  if (!after || before === after) { jobLog(job, `\n✓ Already at the latest commit ${String(after || before).slice(0, 7)} - nothing new pulled.\n`); return; }
  let names = '', stat = '';
  try { names = String(await gitInDir(server, root, ['diff', '--name-status', before, after], null, keyId)).trim(); } catch (e) { /* only the list is missing */ }
  try { stat = String(await gitInDir(server, root, ['diff', '--shortstat', before, after], null, keyId)).trim(); } catch (e) { /* only the summary is missing */ }
  jobLog(job, `\n📦 Changes pulled (${before.slice(0, 7)} -> ${after.slice(0, 7)}):\n`);
  const icon = (x) => (x.startsWith('A') ? '✚' : x.startsWith('D') ? '🗑' : x.startsWith('R') ? '➟' : '✎');
  for (const line of names.split('\n').filter(Boolean)) { const parts = line.split('\t'); jobLog(job, `   ${icon(parts[0])} ${parts.slice(1).join(' -> ')}\n`); }
  if (stat) jobLog(job, `  ${stat}\n`);
}

const DEPLOYS_LISTED = 20;
/** For the history: a job that starts every stack of a project with several is a deploy of each of them. */
const wholeDetails = (project, req) => (planStacks(project).length > 1 ? { details: { trigger: 'manual', by: req.userId || null, whole: true } } : {});
/**
 * The deploys of the whole project a stack belongs to: they are kept under the name with the Git record, and started
 * this stack too. Without their compose files, which are the other stack's.
 */
function deploysOfItsProject(project, serverId) {
  const f = projectFolder(project), around = f && f.dir && f.serverId === serverId ? checkoutAround(f.serverId, f.dir) : null;
  if (!around || around.owner === project || !planStacks(around.owner).some(s => s.name === project)) return [];
  const isWhole = (d) => { try { return !!(JSON.parse(d.details || 'null') || {}).whole; } catch (e) { return false; /* cut short when it was stored: not one of these */ } };
  return require('../db').stmts.getComposeDeploys.all(around.owner, serverId, DEPLOYS_LISTED).filter(isWhole).map(d => ({ ...d, has_files: 0, files_hash: null }));
}
// GET /api/compose/:project/deploys - the stack's deploy history on the active server (newest first).
router.get('/:project/deploys', (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const { stmts } = require('../db'), serverId = dockerService.getActiveServerId() || 'local';
    const deploys = [...stmts.getComposeDeploys.all(req.params.project, serverId, DEPLOYS_LISTED), ...deploysOfItsProject(req.params.project, serverId)];
    res.json({ deploys: deploys.sort((a, b) => (b.finished_at || 0) - (a.finished_at || 0) || b.id - a.id).slice(0, DEPLOYS_LISTED) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
// GET /api/compose/:project/deploys/:id - the compose files that deploy used.
router.get('/:project/deploys/:id', (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const row = require('../db').stmts.getComposeDeploy.get(Number(req.params.id), req.params.project);
    if (!row) return res.status(404).json({ error: 'Deploy not found' });
    res.json({ ...row, files: row.files ? historyFiles(row.files) : null });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});
// POST /api/compose/:project/deploys/:id/redeploy - put that deploy's compose files back and `up -d`.
// Volumes are untouched; for a Git stack the next sync deploys the latest commit again.
router.post('/:project/deploys/:id/redeploy', async (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const row = require('../db').stmts.getComposeDeploy.get(Number(req.params.id), project);
    if (!row || !row.files) return res.status(404).json({ error: 'This deploy has no saved files' });
    const files = historyFiles(row.files);
    const r = await resolveComposeFiles(project);
    if (!r.files.length) return res.status(400).json({ error: r.reason || 'Cannot find where this stack lives' });
    const choice = (req.body || {}).mirror;
    if (r.mirror) { try { await mirrorPrecheck(project, choice); } catch (err) { return res.status(err.statusCode || 500).json(errorBody(err)); } }
    gcDeployJobs();
    const job = { id: crypto.randomBytes(8).toString('hex'), project, kind: 'redeploy', status: 'running', phase: 'starting', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null };
    job.steps = [{ id: 'files', label: 'Restore the compose files of that deploy', status: 'pending' }, { id: 'up', label: 'docker compose up -d', status: 'pending' }];
    deployJobs.set(job.id, job);
    (async () => {
      const stream = (c) => jobStream(job, c);
      const writeFile = async (base, content) => {
        if (r.mirror) {
          // kept in DockGate: the version goes into DockGate's copy (same subfolder), the up below copies it to the server.
          // Not an env file: the history holds the server's .env, which stays the server's own (never in the copy)
          if (/^\.env/.test(base)) { jobLog(job, `${base}: the server's own file - left as it is there`); return false; }
          const dir = path.join(r.mirror.localDir, path.posix.relative(r.mirror.mirrorRoot, r.cwd));
          if (dir !== r.mirror.localDir && !dir.startsWith(r.mirror.localDir + path.sep)) throw new Error(`The compose folder ${r.cwd} is outside the project's folder`);
          fs.writeFileSync(path.join(dir, base), content);
        } else if (r.remote) {
          const b64 = Buffer.from(content).toString('base64');
          const x = await remoteCompose.execRemote(r.server, `printf %s ${remoteCompose.shq(b64)} | base64 -d > ${remoteCompose.shq(path.posix.join(r.cwd, base))}`);
          if (x.code !== 0) throw new Error(`Writing ${base} on the server failed: ${x.stderr || x.code}`);
        } else fs.writeFileSync(path.join(r.cwd, base), content);
      };
      // The files in use now, put back if the older version does not come up.
      const before = await captureComposeFiles(project).catch(() => null);
      try {
        setStep(job, 'files', 'running');
        for (const [name, content] of Object.entries(files)) {
          const base = path.posix.basename(name);
          if (base !== name || base.startsWith('..')) throw new Error(`Unsafe file name in history: ${name}`);
          if (await writeFile(base, content) !== false) jobLog(job, `restored ${base}`);
        }
        setStep(job, 'files', 'done'); setStep(job, 'up', 'running'); job.phase = 'up';
        await execComposeAction(project, ['up', '-d', '--remove-orphans'], stream, { mirror: choice });
        setStep(job, 'up', 'done'); job.status = 'done'; job.phase = 'done'; jobLog(job, '✓ Done'); job.finishedAt = Date.now();
      } catch (err) {
        (job.steps || []).forEach(st => { if (st.status === 'running') st.status = 'failed'; });
        job.error = (err.stderr || err.message || 'redeploy failed').toString(); jobLog(job, '✗ ' + job.error);
        if (before) {
          try { for (const [n, c] of Object.entries(before)) await writeFile(n, c); jobLog(job, 'The previous compose files were put back; run Up to start them again if containers stopped.'); }
          catch (e2) { jobLog(job, 'Could not put the previous files back: ' + e2.message); }
        }
        job.status = 'error'; job.phase = 'error'; job.finishedAt = Date.now();
      }
    })();
    logAction({ req, server: dockerService.getActiveServerId(), resourceId: project, resourceType: 'compose', resourceName: project, action: 'redeploy_version', details: { deployId: row.id, commit: row.git_commit } });
    res.json({ jobId: job.id, project });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// Manual re-deploy -> live per-step console.
router.post('/:project/redeploy', (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    const job = gitRedeployJob(req.params.project, req.ip, { user: req.userId });
    logAction({ req, resourceId: req.params.project, resourceType: 'compose', resourceName: req.params.project, action: 'redeploy' });
    res.json({ jobId: job.id, project: req.params.project });
  } catch (err) { res.status(err.statusCode || 500).json({ error: (err.stderr || err.message || '').toString() }); }
});

// Webhook: push-triggered re-deploy. Secured by the per-project secret in ?key= (no session needed).
// Automatically targets the server recorded in the project's metadata.
// ---- deploy recipes (task-recipes.js) and Compose stacks: one way to deploy ----
/** The folder of a stack and its server: from the deploy / Git records. */
function projectFolder(project) {
  const dm = readDeployMeta(project);
  if (dm) return { serverId: dm.serverId || 'local', dir: dm.mode === 'remote' ? dm.remotePath : (dm.workingDir || managedDir(project)) };
  const gm = readGitMeta(project);
  if (gm) return { serverId: gm.serverId || 'local', dir: gm.deployMode === 'remote' ? gm.remotePath : (gm.subdir ? path.join(managedDir(project), gm.subdir) : managedDir(project)) };
  return null;
}
/**
 * The deploy recipes of a stack: of its own folder and of the top folder of its project from Git. { recipe: the one that
 * is its automatic deploy (auto-deploy.js), others, around }. place: { serverId, dir } of the stack.
 */
function stackRecipes(project, place) {
  const R = require('../task-recipes'), AD = require('../auto-deploy');
  const around = checkoutAround(place.serverId, place.dir);
  const own = R.list(place.serverId, place.dir), top = around && around.root !== noSlash(place.dir) ? R.list(place.serverId, around.root) : [];
  // kept in DockGate: a recipe that pulls in the server copy's folder would pull and run it there. One that updates the
  // project does it through DockGate's copy
  const usable = mirrorOf(project) ? AD.isWhole : () => true;
  const recipe = AD.pick(own.filter(usable), top.filter(usable));
  return { recipe, others: [...top, ...own].filter(r => r !== recipe), around };
}
/** The recipe that is the automatic deploy of a stack, or null. */
function folderRecipe(project) {
  const f = projectFolder(project);
  if (!f || !f.dir) return null;
  try { return stackRecipes(project, f).recipe; } catch (e) { console.warn('[recipes]', `${project}: its deploy recipes were not read (${e.message})`); return null; }
}
const noSlash = (p) => String(p || '').replace(/\/+$/, '');
/** The stacks of a Git record deployed as several: [{ name, dir, file, services }]; [] when it was deployed as one. */
function planStacks(project) {
  const gm = readGitMeta(project), list = (gm && gm.plan && gm.plan.stacks) || [];
  if (!Array.isArray(list) || !list.length) return [];
  const mo = mirrorOf(list[0].name) || mirrorOf(project);
  const root = noSlash(mo ? mo.mirrorRoot : gm.deployMode === 'remote' ? gm.remotePath : (gm.localDir || managedDir(project)));
  return list.map(s => {
    const rel = safeRelPath(s.composeFile || '') || 'docker-compose.yml', sub = path.posix.dirname(rel);
    return { name: s.name, dir: sub === '.' ? root : path.posix.join(root, sub), file: path.posix.basename(rel), services: Array.isArray(s.services) ? s.services : [] };
  });
}
/** The stack of a project's own record: { name, dir, file, services }, or null. */
function ownStack(project) {
  const f = projectFolder(project);
  if (!f || !f.dir) return null;
  const rec = readDeployMeta(project) || readGitMeta(project);
  return { name: project, dir: noSlash(f.dir), file: path.posix.basename(rec.composeFile || 'docker-compose.yml'), services: [] };
}
const recordedProjects = () => (fs.existsSync(COMPOSE_DIR) ? fs.readdirSync(COMPOSE_DIR).filter(validateProjectName) : []);
/**
 * The stacks DockGate knows in exactly this folder of a server: what "docker compose up" of a recipe there starts. A
 * stack is a Compose project of its own name, which is often not the folder's name: started without it, Compose made a
 * second project named after the folder.
 */
router._stacksIn = (serverId, dir) => {
  const names = recordedProjects().filter(n => ((projectFolder(n) || {}).serverId || 'local') === serverId);
  const plans = names.map(n => ({ owner: n, stacks: planStacks(n) })).filter(p => p.stacks.length);
  const out = plans.flatMap(p => p.stacks).filter(s => s.dir === noSlash(dir));
  for (const n of names) {
    if (plans.some(p => p.owner === n || p.stacks.some(s => s.name === n))) continue; // its plan says it better
    const s = ownStack(n);
    if (s && s.dir === noSlash(dir)) out.push(s);
  }
  return out;
};
/** The project from Git a folder belongs to - its top folder or one inside: the name that has the Git record, or null. */
function projectAround(serverId, dir) {
  const d = noSlash(dir), around = checkoutAround(serverId, d);
  if (around) return around.owner;
  return recordedProjects().find(n => { const f = projectFolder(n); return f && f.serverId === serverId && noSlash(f.dir) === d; }) || null;
}
const stacksOfProject = (project) => { const l = planStacks(project); return l.length ? l : [ownStack(project)].filter(Boolean); };
/** For the recipe pages: { name, dir (its top folder), stacks: [names] } of a project DockGate deployed from Git, or null. */
router._projectIn = (serverId, dir) => {
  const around = checkoutAround(serverId, noSlash(dir));
  return around ? { name: around.owner, dir: around.root, stacks: stacksOfProject(around.owner).map(s => s.name) } : null;
};
/** Start every stack of a project: a mirrored project's files are copied first. run(stack) -> exit code, the first that is not 0 ends it. */
async function startProjectStacks(project, ctx, { run, log }) {
  if (ctx.mirror) {
    if (!ctx.mirror.server) throw Object.assign(new Error(`The server of ${project} is not in DockGate any more`), { statusCode: 400 });
    await pushMirror(ctx.mirror, { onData: log });
  }
  for (const s of stacksOfProject(project)) { const code = await run(s); if (code !== 0) return code; }
  return 0;
}
/**
 * A recipe's "Update from Git and start the project": the update of Update from Git (fast-forward only, its history, the
 * hold), then every stack of the project. start: { run, log } of the recipe's run. Throws when the update is refused -
 * nothing was started then; else { project, before, after, code } - code of the start.
 */
router._projectDeploy = async ({ serverId, dir, source, user = null, ip = null, run, log }) => {
  const project = projectAround(serverId, dir);
  if (!project) throw new Error(`There is no project DockGate deployed from Git in ${dir} on this server`);
  const release = takeGitLock(serverId, project);
  try {
    const ctx = await resolveProjectGitContext(project);
    if (!ctx || !ctx.isGit) throw new Error(notGitMessage(ctx));
    if (ctx.mirror) await mirrorPrecheck(project);
    const u = await engineUpdate(project, ctx, { source, user, ip, haveLock: true, log });
    let code = 1;
    try { code = await startProjectStacks(project, ctx, { run, log }); }
    catch (e) { log(`✗ ${redactToken(String(e.message || e), ctx.token)}\n`); }
    setHistoryDeploy(u.historyId, code === 0 ? 'done' : 'failed');
    if (code === 0 && ctx.type === 'managed') writeManagedGitMeta(project, { deployedCommit: u.after });
    return { project, before: u.before, after: u.after, code };
  } finally { release(); }
};
const shortSha = (sha) => String(sha).slice(0, 7);
/** Is this commit what the project runs? deployed: the record's deployedCommit (an older record may hold a short one). */
const runsCommit = (gm, sha) => !!(gm.deployedCommit && gm.deployedCommit.length >= 7 && sha.startsWith(gm.deployedCommit) && (!gm.checkoutCommit || gm.checkoutCommit === sha));
/**
 * Why a push needs no deploy of the project (its recipe's webhook, the older address, a schedule): the commit is live
 * already, or the branch is not the one the project follows. null: deploy. git: { sha, branch }.
 */
function nothingToDeploy(gm, git) {
  if (!gm || !git || !git.sha) return null;
  if (gm.branch && git.branch && git.branch !== gm.branch) return `branch ${git.branch} - this project follows ${gm.branch}`;
  return runsCommit(gm, String(git.sha)) ? `commit ${shortSha(git.sha)} is deployed already` : null;
}
router._projectHas = (serverId, dir, git) => { const project = projectAround(serverId, dir); return project ? nothingToDeploy(readGitMeta(project), git) : null; };
/**
 * Was this commit tried here already, with nothing changed since? A schedule would try it again at every run.
 * { state: 'failed_before' | 'refused', message }, or null. The newest row of the Git history about the commit says it.
 */
async function triedBefore(ctx, project, sha) {
  const row = require('../db').stmts.getGitUpdates.all(ctx.serverId || 'local', project, 50)
    .find(r => (r.mode === 'back' && r.from_commit === sha) || r.to_commit === sha);
  if (!row) return null;
  if ((row.mode === 'back' && row.from_commit === sha) || row.deploy === 'failed') return { state: 'failed_before', message: `Commit ${shortSha(sha)} failed here before. A newer commit is deployed by itself; to try this one again, deploy by hand` };
  if (row.result !== 'skipped') return null;
  // the copy had changes of its own: is that still so?
  const p = await GE.preview(engineGitFor(ctx), { fetched: sha });
  return p.canPull || p.upToDate ? null : { state: 'refused', message: `${p.reason} - open Update from Git` };
}
/**
 * For a schedule "only when there is a new commit": { state: 'new' | 'same' | 'held' | 'failed_before' | 'refused',
 * sha, branch, message } of the project in this folder. Throws when its repository can not be asked.
 */
router._projectNews = async (serverId, dir) => {
  const project = projectAround(serverId, dir);
  if (!project) throw new Error(`There is no project DockGate deployed from Git in ${dir} on this server`);
  const hold = gitHoldOf(serverId, project);
  if (hold) return { state: 'held', message: heldMessage(hold) };
  const ctx = await resolveProjectGitContext(project);
  if (!ctx || !ctx.isGit) throw new Error(notGitMessage(ctx));
  const git = engineGitFor(ctx), branch = ctx.branch && ctx.branch !== 'HEAD' ? ctx.branch : '';
  let out;
  try { out = await git(['ls-remote', await gitSourceFor(ctx, git, { readOnly: true }), branch ? `refs/heads/${branch}` : 'HEAD']); }
  catch (e) { throw new Error(require('../git-access').explain(redactToken(String(e.stderr || e.message || e), ctx.token))); }
  const sha = String(out || '').trim().split(/\s+/)[0] || '';
  if (!sha) throw new Error(`The repository has no branch "${branch || 'HEAD'}"`);
  if (runsCommit(readGitMeta(project) || {}, sha)) return { state: 'same', sha, branch };
  return { sha, branch, ...(await triedBefore(ctx, project, sha) || { state: 'new' }) };
};
/**
 * The recovery after it: the checkout back at the commit before (git reset --keep: changes made here by hand stay),
 * then every stack started again. Returns the exit code of the start.
 */
router._projectBack = async ({ serverId, project, before, after, source, user = null, ip = null, run, log }) => {
  const release = takeGitLock(serverId, project);
  try {
    const ctx = await resolveProjectGitContext(project);
    if (!ctx || !ctx.isGit) throw new Error(notGitMessage(ctx));
    let historyId = null;
    if (before !== after) {
      const git = engineGitFor(ctx);
      const head = (await git(['rev-parse', 'HEAD'])).trim();
      if (head !== after) throw new Error(`The checkout is at ${head.slice(0, 7)}, not at the commit this run brought: it was changed meanwhile and stays as it is`);
      await git(['reset', '--keep', before]);
      log(`Back at ${before.slice(0, 7)}\n`);
      if (ctx.type === 'managed') writeManagedGitMeta(project, { checkoutCommit: before });
      historyId = gitHistoryAdd(ctx, project, { mode: 'back', source, user, ip, branch: ctx.branch, from: after, to: before, result: 'done', message: 'The deploy of the newer commit failed' });
    } else log('The update brought nothing new: the same commit is started again\n');
    const code = await startProjectStacks(project, ctx, { run, log });
    setHistoryDeploy(historyId, code === 0 ? 'done' : 'failed');
    // the newer commit had started (a check after it failed): what runs now is the one before
    if (code === 0 && before !== after && ctx.type === 'managed') writeManagedGitMeta(project, { deployedCommit: before });
    return code;
  } finally { release(); }
};
/** Which stack lives in a folder of a server (deploy / Git records, then the running containers). */
async function projectForDir(serverId, dir) {
  if (fs.existsSync(COMPOSE_DIR)) for (const name of fs.readdirSync(COMPOSE_DIR)) {
    if (!validateProjectName(name)) continue;
    const f = projectFolder(name);
    if (f && f.serverId === serverId && String(f.dir).replace(/\/+$/, '') === dir) return name;
  }
  if ((dockerService.getActiveServerId() || 'local') === serverId) {
    try { const p = (await dockerService.listComposeProjects()).find(x => x.workingDir === dir); if (p) return p.name; } catch (e) { /* not reachable */ }
  }
  return null;
}
// A recipe that ran docker compose up in a stack's folder -> the stack's deploy history (task-recipes.js calls this).
router._recipeDeployed = async ({ serverId, dir, ok, error, recipe, trigger, runId, startedAt, commit, by = null, project: known = null }) => {
  try {
    const project = known || await projectForDir(serverId, dir);
    if (!project) return;
    const active = (dockerService.getActiveServerId() || 'local') === serverId;
    await recordDeploy({ project, kind: 'recipe', status: ok ? 'done' : 'error', error, startedAt, finishedAt: Date.now(), details: { recipe, trigger, run: runId, dir, by, whole: !!known }, serverId, noFiles: !active, gitCommit: commit || null });
    if (ok && commit) { const gm = readGitMeta(project); if (gm) fs.writeFileSync(gitMetaPath(project), JSON.stringify({ ...gm, deployedCommit: commit }, null, 2), { mode: 0o600 }); }
  } catch (e) { console.warn('[recipe-deploy]', e.message); }
};

// ---- the one automatic deploy of a project (stack page > Automation); its form and rules: auto-deploy.js ----
/** Where the automatic deploy of a stack lives: { serverId, dir } of the stack; from the page when DockGate has no record. */
function autoDeployPlace(project, dirHint) {
  const f = projectFolder(project);
  if (f && f.dir) return { serverId: f.serverId, dir: noSlash(f.dir) };
  return dirHint ? { serverId: dockerService.getActiveServerId() || 'local', dir: require('../tasks').okDir(dirHint) } : null;
}
/** What the card shows; no secret in it. */
function autoDeployState(project, dirHint) {
  const R = require('../task-recipes'), AD = require('../auto-deploy');
  const place = autoDeployPlace(project, dirHint);
  if (!place) return { project, dir: null, recipe: null, others: [], stacks: [], branch: null, canWhole: false, whole: false, push: false, schedule: null, onlyNew: false, checkUrl: '', back: false, lastCheck: null, oldHook: null, syncs: [] };
  const { recipe: r, others, around } = stackRecipes(project, place);
  const gm = around ? readGitMeta(around.owner) : null, form = r ? AD.shape(r) : null;
  const syncs = around ? require('../schedules').q.all.all().filter(s => s.kind === 'git_sync' && s.enabled && (s.server_id || 'local') === place.serverId)
    .filter(s => { const list = JSON.parse(s.params || '{}').projects || []; return !list.length || list.includes(around.owner); }).map(s => ({ id: s.id, name: s.name })) : [];
  const brief = (x) => ({ id: x.id, name: x.name, dir: x.dir, push: !!x.hook, schedule: x.schedule, steps: x.steps.map(R.describe) });
  return {
    project: around ? around.owner : project, dir: around ? around.root : place.dir, stacks: around ? stacksOfProject(around.owner).map(s => s.name) : [project], branch: (gm && gm.branch) || null,
    recipe: r ? { ...brief(r), custom: form.custom, git: form.base !== 'up', running: r.running, waiting: !!r.waiting } : null, others: others.map(brief),
    canWhole: !!around, whole: !!r && AD.isWhole(r), push: !!(r && r.hook), schedule: r ? r.schedule : null, onlyNew: !!(r && r.settings.onlyNew), checkUrl: form ? form.checkUrl : '', back: !!(form && form.back),
    lastCheck: r ? R.lastCheck(r.id) : null, oldHook: gm && gm.secret ? { project: around.owner } : null, syncs,
  };
}
// GET ?dir= (the folder, for a stack DockGate did not deploy) -> autoDeployState
router.get('/:project/auto-deploy', (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(400).json({ error: 'Invalid project name' });
    res.json(autoDeployState(req.params.project, req.query.dir));
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});
// PUT { push, schedule (cron | null), onlyNew, checkUrl, back, whole, dir } - what is left out stays as it is
router.put('/:project/auto-deploy', async (req, res) => {
  try {
    const project = req.params.project, want = req.body || {};
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const R = require('../task-recipes'), place = autoDeployPlace(project, want.dir);
    if (!place) return res.status(400).json({ error: 'DockGate does not know the folder of this stack' });
    const { recipe: now, around } = stackRecipes(project, place);
    const gm = around ? readGitMeta(around.owner) : null;
    let git = null;
    if (!now && !around) {
      try { git = (await require('../tasks').discover(place.serverId, place.dir)).git; }
      catch (e) { throw Object.assign(new Error(`DockGate can not read the folder ${place.dir}: ${e.message}`), { statusCode: e.statusCode || 502 }); }
    }
    const body = require('../auto-deploy').body(now, want, { canWhole: !!around, gitRemote: !!(git && git.remote), branch: gm ? gm.branch : git && git.remote && git.branch !== 'HEAD' ? git.branch : null });
    const r = now ? R.save(now.serverId, now.dir, body, now.id) : R.save(place.serverId, around ? around.root : place.dir, body);
    if (want.push === true && !r.hook) R.enableHook(r.id);
    if (want.push === false && r.hook) R.disableHook(r.id);
    const state = autoDeployState(project, want.dir);
    logAction({ req, server: place.serverId, resourceId: state.project, resourceType: 'compose', resourceName: state.project, action: 'auto-deploy', details: { recipe: r.name, push: state.push, schedule: state.schedule, onlyNew: state.onlyNew, check: !!state.checkUrl, back: state.back, whole: state.whole } });
    res.json(state);
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// GitHub sends its webhooks form-encoded (payload=...) unless JSON is chosen: parsed here, the raw body kept for the
// signature - as the recipes' webhook does (Phase 4 review I5). A delivery is taken once (its id, 24 h), like there.
const webhookForm = express.urlencoded({ extended: false, limit: '5mb', verify: (req, _res, buf) => { req.rawBody = buf; } });
const WEBHOOK_DELIVERY_TTL = 24 * 3600000;
const webhookDeliveries = (() => {
  const { db } = require('../db');
  db.exec('CREATE TABLE IF NOT EXISTS task_hook_deliveries (id TEXT PRIMARY KEY, at INTEGER NOT NULL)'); // routes/hooks.js prunes it
  return { has: db.prepare('SELECT 1 FROM task_hook_deliveries WHERE id = ? AND at > ?'), put: db.prepare('INSERT OR REPLACE INTO task_hook_deliveries (id, at) VALUES (?, ?)') };
})();
/** a === b in constant time (the ?key= of the old webhook URL): no answer time tells how much of a guess was right. */
const sameSecret = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

router.post('/webhook/:project', webhookForm, async (req, res) => {
  try {
    if (!validateProjectName(req.params.project)) return res.status(404).json({ error: 'not found' });
    const meta = readGitMeta(req.params.project);
    if (!meta || !meta.secret) return res.status(403).json({ error: 'invalid webhook key' });
    // Phase 4: signed like the recipes' webhook - GitHub / Gitea HMAC, GitLab token, Bitbucket signature or
    // "Authorization: Bearer <secret>" from CI - over the raw body; the push must be for the stack's branch.
    // The old ?key=<secret> URL still works for now (the key travels in the URL and lands in logs): marked deprecated.
    const legacy = req.query.key !== undefined;
    let deliveryKey = null, pushed = null; // pushed: { sha, branch, author ... } of the push, when the request tells it
    const H = require('../task-hooks');
    if (legacy) {
      if (!sameSecret(req.query.key, meta.secret)) return res.status(403).json({ error: 'invalid webhook key' });
      let body = req.body || {};
      if (typeof body.payload === 'string') { try { body = JSON.parse(body.payload); } catch (x) { body = {}; /* this form never needed a body: it deploys without knowing the commit */ } }
      const ev = H.parse(H.provider(req.headers), req.headers['x-github-event'] || req.headers['x-gitlab-event'] || req.headers['x-event-key'] || req.headers['x-gitea-event'] || null, body);
      if (ev && ev.push) pushed = ev;
    } else {
      const v = H.verify(req.headers, req.rawBody || Buffer.from(''), meta.secret);
      if (!v.ok) return res.status(401).json({ error: 'bad signature or token' });
      let body = req.body || {};
      if (typeof body.payload === 'string') { try { body = JSON.parse(body.payload); } catch (x) { return res.status(400).json({ error: 'payload is not JSON' }); } }
      const ev = H.parse(v.provider, v.event, body);
      if (ev.ping) return res.json({ success: true, ping: true });
      if (ev.ignored) return res.json({ success: true, ignored: ev.ignored });
      // the branch the stack follows: its record's, else the checkout's own - the repository's default when it was
      // cloned (an empty branch let a push to ANY branch redeploy - Phase 4 review)
      let follows = meta.branch || '';
      if (!follows && ev.branch) {
        try {
          const c = await resolveProjectGitContext(req.params.project);
          const b = c && c.isGit ? (await engineGitFor(c)(['rev-parse', '--abbrev-ref', 'HEAD'])).trim() : '';
          if (b && b !== 'HEAD') follows = b;
        } catch (e) { console.warn('[webhook]', `${req.params.project}: the checkout's branch is not known (${e.message}) - any branch deploys`); }
      }
      pushed = ev;
      if (follows && ev.branch && !H.branchMatch(follows, ev.branch)) return res.json({ success: true, ignored: `branch ${ev.branch} (this stack follows ${follows})` });
      // the same delivery again (a redelivery, or a replay of a request someone captured): taken once - marked when a
      // deploy starts, so a Redeliver after a held stack still deploys
      const did = H.deliveryId(req.headers);
      if (did) {
        deliveryKey = `compose:${req.params.project}:${did}`;
        if (webhookDeliveries.has.get(deliveryKey, Date.now() - WEBHOOK_DELIVERY_TTL)) return res.json({ success: true, duplicate: true, ignored: 'this delivery was taken already' });
      }
    }
    const taken = () => { if (deliveryKey) webhookDeliveries.put.run(deliveryKey, Date.now()); };
    const deprecated = legacy ? { deprecated: true, notice: 'The ?key= webhook URL is deprecated - set the webhook up with its secret (signed) instead: the stack page > Automation' } : {};
    const hold = gitHoldOf(meta.serverId || 'local', req.params.project);
    if (hold) return res.json({ success: true, held: true, message: heldMessage(hold), ...deprecated }); // put back by hand: a push does not move it
    const waits = require('../automation-hold'); // came in with a backup and is not turned on yet
    if (waits.projectPaused(meta.serverId || 'local', req.params.project)) return res.json({ success: true, held: true, message: waits.MESSAGE, ...deprecated });
    // The stack's folder has a deploy recipe -> the recipe deploys (its checks and recovery), not the simple redeploy.
    const rec = folderRecipe(req.params.project), R = require('../task-recipes');
    const commit = pushed && pushed.sha ? { sha: pushed.sha, branch: pushed.branch, message: pushed.message, author: pushed.author, repo: pushed.repo } : null;
    const nothing = (why) => { taken(); return res.json({ success: true, ignored: why, ...deprecated }); }; // another webhook or a schedule was first
    if (rec) {
      if (commit && R.sameCommitRecently(rec.id, commit.sha)) return nothing(`commit ${shortSha(commit.sha)} was deployed less than 2 minutes ago`);
      const r = await R.run(rec.id, { trigger: 'webhook:compose', mode: 'queue', by: commit && commit.author, git: commit });
      if (r.held) return res.json({ success: true, held: true, message: r.message, ...deprecated });
      if (r.same) return nothing(r.message);
      taken();
      logAction({ req, server: meta.serverId || 'local', resourceId: req.params.project, resourceType: 'compose', resourceName: req.params.project, action: 'webhook-recipe', details: { recipe: rec.name } });
      return res.json({ success: true, recipe: rec.name, run: r.id || null, queued: !!r.queued, ...deprecated });
    }
    const live = nothingToDeploy(meta, commit);
    if (live) return nothing(live);
    const job = gitRedeployJob(req.params.project, req.ip, { source: 'webhook', by: commit && commit.author }); // never forces: a diverged checkout is recorded as skipped
    taken();
    logAction({ req, server: meta.serverId || 'local', resourceId: req.params.project, resourceType: 'compose', resourceName: req.params.project, action: 'webhook-redeploy', details: { signed: !legacy } });
    res.json({ success: true, jobId: job.id, ...deprecated });
  } catch (err) { res.status(err.statusCode || 500).json({ error: (err.stderr || err.message || '').toString() }); }
});

// A new webhook secret for a stack cloned by DockGate (the old one stops working at once - also an old ?key= URL that
// landed in logs): the repository's webhook needs the new one.
router.post('/:project/webhook-secret', async (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const gm = readGitMeta(project);
    if (!gm || !gm.secret) return res.status(400).json({ error: 'This stack has no webhook of its own' });
    const secret = crypto.randomBytes(18).toString('hex');
    writeManagedGitMeta(project, { secret });
    logAction({ req, server: gm.serverId || 'local', resourceId: project, resourceType: 'compose', resourceName: project, action: 'webhook-secret', details: { rotated: true } });
    res.json({ webhookSecret: secret });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// ============================================================================================
// Unified Git Context & External/Adopted Git Management
// ============================================================================================

// Docker labels (working_dir / config_files) are UNTRUSTED - anyone who can start a container can set
// them. Validate hard before a value reaches a shell, on top of shq() quoting.
function isSafeHostPath(p) {
  return typeof p === 'string' && p.length > 1 && p.length < 4096
    && p.startsWith('/') && !p.includes('..') && !/[\n\r\0]/.test(p) && /^[\w./@+ :=-]+$/.test(p);
}

// Run a git command in `cwd` on the project's host: local fs (server null) or the active remote (SSH).
// `args` are constant git tokens; `cwd` is validated. Returns stdout; throws (statusCode 400) on non-zero exit.
// cred (git-cred): an access token for DockGate's credential helper - never in args.
async function gitInDir(server, cwd, args, onData, keyId, cred = null) {
  if (!server) {
    const own = asOwner(cwd); // a checkout of another user: git runs as that user
    if (keyId) {
      return (await gitWithKey(keyId, ['-C', cwd, ...args], own)).stdout;
    }
    const { stdout } = await execFileAsync('git', [...GC.args(cred), '-C', cwd, ...args], { ...own, env: { ...GIT_ENV, ...GC.env(cred), ...(own.env || {}) }, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  }
  return await remoteCompose.runGitOnRemote(server, keyId, cwd, args, onData, cred);
}

// Persist SSH deploy key config into a repo's .git/config (core.sshCommand) so that
// `git pull` works BOTH from DockGate and from a manual terminal session on the server.
// Safe to call multiple times - idempotent.
async function persistSshConfigForRepo(server, repoRoot, keyId) {
  if (!keyId) return;
  try {
    if (server) {
      await remoteCompose.persistGitSshConfig(server, repoRoot, keyId);
    } else {
      const keyPath = sshKeys.persistDeployKey(keyId).replace(/\\/g, '/');
      const sshCmd = `ssh -i "${keyPath}" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`;
      await gitInDir(null, repoRoot, ['config', 'core.sshCommand', sshCmd]); // as the checkout's owner
    }
  } catch (e) {
    console.warn('[git] Failed to persist SSH config for repo:', e.message);
  }
}

/**
 * A clone made with `--depth 1` follows one branch only (remote.origin.fetch names just that one): `git fetch` by hand
 * brought no other branch and `git checkout develop` answered "pathspec did not match". The clone stays shallow, but
 * knows every branch. DockGate's own fetches name their branch and do not depend on it.
 */
async function knowAllBranches(server, dir) {
  try { await gitInDir(server, dir, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']); }
  catch (e) { console.warn('[git]', `${dir}: the clone still follows one branch only (${e.message})`); }
}

// Strip embedded credentials from a remote URL before display (https://user:tok@host -> //***@host).
/**
 * The project's Git context, with the access DockGate keeps for it (Git > Access...) when it has none of its own.
 * ctx.accessProject: whose git-access row that is - a stack of a plan shares the plan project's checkout, and its
 * access (Phase 4 review I4). ctx.legacyToken: a token still in an older record (until migrated).
 */
async function resolveProjectGitContext(project) {
  const ctx = await resolveProjectGitContextRaw(project);
  if (!ctx || !ctx.isGit) return ctx;
  ctx.accessProject = project;
  if (ctx.token) { ctx.legacyToken = ctx.token; return ctx; }
  if (ctx.keyId) return ctx;
  const GA = require('../git-access'), sid = ctx.serverId || 'local';
  let a = GA.get(sid, project);
  if (!a.keyId && !a.token) {
    for (const owner of accessOwners(sid, [ctx.repoRoot, ctx.workingDir], project)) {
      const gm = readGitMeta(owner);
      if (gm && gm.keyId) { Object.assign(ctx, { keyId: gm.keyId, accessFrom: owner }); return ctx; }
      const b = GA.get(sid, owner);
      if (b.keyId || b.token) { a = b; ctx.accessProject = owner; break; }
    }
  }
  if (!a.keyId && !a.token && ctx.repoRoot) {
    // a folder connected to Git from Tasks keeps its token under the folder (Git > Access of the stack shows and changes it)
    const d = `dir:${String(ctx.repoRoot).replace(/\/+$/, '')}`, b = GA.get(sid, d);
    if (b.token) { a = b; ctx.accessProject = d; }
  }
  if (a.keyId || a.token) Object.assign(ctx, { keyId: a.keyId, token: a.token, accessFrom: 'dockgate' });
  return ctx;
}

/**
 * Other projects of a server whose checkout or folder is one of `dirs` (a stack of a plan shares the plan project's
 * checkout; a recipe runs in a stack's folder): the projects with a Git record first. except: left out.
 */
function accessOwners(serverId, dirs, except = null) {
  const want = new Set((dirs || []).filter(Boolean).map(d => String(d).replace(/\/+$/, '')));
  if (!want.size) return [];
  const withGit = [], others = [];
  let names = [];
  try { names = fs.readdirSync(COMPOSE_DIR); } catch (e) { return []; } // no projects yet
  for (const name of names) {
    if (name === except || !validateProjectName(name)) continue;
    const gm = readGitMeta(name), dm = readDeployMeta(name);
    const sid = (gm && gm.serverId) || (dm && dm.serverId) || 'local';
    if (sid !== serverId) continue;
    const places = [gm && gm.localDir, gm && gm.remotePath, dm && dm.workingDir, dm && dm.remotePath, dm && dm.localDir];
    if (gm && sid === 'local' && !gm.localDir && !(dm && dm.workingDir)) places.push(managedDir(name));
    if (!places.filter(Boolean).some(p => want.has(String(p).replace(/\/+$/, '')))) continue;
    (gm ? withGit : others).push(name);
  }
  return [...withGit, ...others];
}

/**
 * The credentials DockGate keeps for the checkout in `dir` of a server, for fetching `url` (a recipe's git pull, Pull
 * at a path): a folder connected to Git from Tasks ("dir:<folder>"), else a project whose checkout / folder it is.
 * null when there are none for that URL's host.
 */
function credForDir(serverId, dir, url) {
  const GA = require('../git-access'), sid = serverId || 'local';
  const d = String(dir || '').replace(/\/+$/, '');
  const own = GA.credFor(sid, `dir:${d}`, url);
  if (own) return own;
  for (const name of accessOwners(sid, [d])) {
    const gm = readGitMeta(name);
    const c = gm && gm.token ? legacyCred(gm.token, gm.repoUrl, url) : GA.credFor(sid, name, url, { bind: true });
    if (c) return c;
  }
  return null;
}
router._credForDir = credForDir;
/**
 * The hold of the stack whose folder `dir` is (Go back / Undo put it back by hand): { project, message }, or null. A
 * recipe run by its webhook, CI or a schedule leaves a held stack where it is, like the stack's own webhook does.
 */
router._holdForDir = (serverId, dir) => {
  for (const name of accessOwners(serverId || 'local', [String(dir || '').replace(/\/+$/, '')])) {
    const h = gitHoldOf(serverId || 'local', name);
    if (h) return { project: name, message: heldMessage(h) };
  }
  return null;
};
/** The credentials of a project context for fetching `url` (see resolveProjectGitContext); null with a key. */
function ctxCred(ctx, url) {
  if (!ctx || ctx.keyId || !ctx.token) return null;
  if (ctx.legacyToken) return legacyCred(ctx.legacyToken, ctx.repoUrl, url);
  const who = ctx.accessProject || ctx.project;
  return require('../git-access').credFor(ctx.serverId || 'local', who, url, { bind: String(who).startsWith('dir:') || hasRecord(who) });
}

function redactRemoteUrl(u) { return String(u || '').replace(/\/\/[^@/]+@/, '//***@'); }

/** The user DockGate runs git as: here (its container, usually root), or the SSH user of a server. */
function gitUser(server) {
  if (server) return server.username || 'the SSH user';
  if (typeof process.getuid === 'function' && process.getuid() === 0) return 'root';
  try { return require('os').userInfo().username; } catch (e) { return `uid ${process.getuid ? process.getuid() : '?'}`; } // no passwd entry
}
/**
 * Why git can not be used in `dir`, as a sentence that says what to do - or null when the folder simply is not a Git
 * checkout. hasGitDir: the folder has a .git, so git failing there is a problem too. Before, every failure read
 * "Not a Git-managed or Git-connected project", while the list showed the stack as Git (it only looks for .git).
 */
/** A project's folder that is gone (deleted or moved outside DockGate), said the same way everywhere. */
const folderGoneMessage = (dir) => `The folder of this project, ${dir}, is not there any more - it was deleted or moved outside DockGate. DockGate does not clone it again on its own: deploy it again from Git, or remove the old record (Projects > Git > Check for old records...)`;
const isFolderGone = (e) => /No such file or directory|cannot change to|can't cd to/i.test(String((e && (e.stderr || e.message)) || e || ''));
/** GE.assertRoot, with a folder that is gone said as such (404, folderGone) - not "not a Git checkout". */
async function assertRootFor(ctx, git) {
  const gone = () => Object.assign(httpErr(404, folderGoneMessage(ctx.repoRoot)), { folderGone: true });
  if (!ctx.server && ctx.repoRoot && !fs.existsSync(ctx.repoRoot)) throw gone();
  try { await GE.assertRoot(git); } catch (e) { if (isFolderGone(e)) throw gone(); throw e; }
}

function gitProblem(e, dir, { hasGitDir = false, server = null } = {}) {
  const msg = require('../git-access').hideUrlAuth(String((e && (e.stderr || e.message)) || e || '')).trim();
  const who = gitUser(server);
  if (isFolderGone(msg)) return folderGoneMessage(dir);
  if (/dubious ownership/i.test(msg)) {
    // DockGate runs git as the owner by itself where it can (here as root; over SSH with passwordless sudo): this is left
    return server
      ? `Git refuses the folder ${dir}: it belongs to another user than ${who}, the SSH user DockGate connects as. Give ${who} passwordless sudo (DockGate then runs git as the folder's owner), or make ${who} its owner (chown -R ${who} ${dir}). DockGate does not turn this check of git off: a repository of another user could then run commands as ${who}.`
      : `Git refuses the folder ${dir}: it belongs to another user than ${who}, the user DockGate runs git as. Make ${who} its owner (chown -R ${who} ${dir}) or run DockGate as root (it then runs git as the folder's owner). DockGate does not turn this check of git off: a repository of another user could then run commands as ${who}.`;
  }
  if (!hasGitDir && /not a git repository/i.test(msg)) return null;
  const first = msg.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 3).join(' ');
  return `Git can not read the checkout in ${dir}: ${first || 'git failed'}`;
}
router._gitProblem = gitProblem;
const notGitMessage = (ctx) => (ctx && ctx.gitError) || 'Not a Git-managed or Git-connected project';

// Resolve complete Git context for ANY project (DockGate-managed, adopted from server, or external container).
// { isGit: false, gitError } when git can not read a folder that should be a checkout (gitProblem).
async function resolveProjectGitContextRaw(project) {
  if (!validateProjectName(project)) return { isGit: false, project };
  let gitError = null;

  const activeServer = remoteCompose.getActiveRemoteServer();
  const activeId = dockerService.getActiveServerId();

  // 1) DockGate-managed Git metadata (.dockgate-git.json)
  const gm = readGitMeta(project);
  const dm = readDeployMeta(project);

  if (gm) {
    // Kept in DockGate for an SSH server (Phase 2b): Git runs on DockGate's checkout (server: null), the history, holds
    // and locks belong to the SSH server, and `mirror` says where Compose runs after a copy.
    const mo = mirrorOf(project);
    if (mo) {
      const relSub = safeRelPath(gm.subdir);
      return {
        isGit: true, type: 'managed', managed: true, project,
        repoRoot: mo.localDir, workingDir: relSub ? path.join(mo.localDir, relSub) : mo.localDir, subdir: relSub,
        composeFile: gm.composeFile || 'docker-compose.yml', branch: gm.branch || '', keyId: gm.keyId || '', token: gm.token || '',
        repoUrl: gm.repoUrl || '', secret: gm.secret || '', deployedCommit: (gm.deployedCommit || '').trim(),
        serverId: mo.serverId, server: null, isRemote: false,
        mirror: { server: require('../db').stmts.getServer.get(mo.serverId) || null, localDir: mo.localDir, mirrorRoot: mo.mirrorRoot },
      };
    }
    const targetServerId = gm.serverId || (dm && dm.serverId) || 'local';
    const wantRemote = (targetServerId && targetServerId !== 'local') || gm.deployMode === 'remote' || (dm && dm.mode === 'remote');
    let server = null;
    if (wantRemote) {
      if (targetServerId && targetServerId !== 'local') {
        const { stmts } = require('../db');
        server = stmts.getServer.get(targetServerId);
      }
      if (!server) server = activeServer;
    }
    const relSub = safeRelPath(gm.subdir);
    let repoRoot = '';
    if (wantRemote && server) {
      repoRoot = await remoteCompose.resolveRemotePath(server, gm.remotePath || (dm && dm.remotePath) || `~/.dockgate/projects/${project}`);
    } else {
      repoRoot = gm.localDir || (dm && dm.workingDir) || managedDir(project); // the clone root (STACKS_DIR) first
    }
    const workingDir = relSub ? (wantRemote ? path.posix.join(repoRoot, relSub) : path.join(repoRoot, relSub)) : repoRoot;
    const composeFile = gm.composeFile || 'docker-compose.yml';
    return {
      isGit: true,
      type: 'managed',
      managed: true,
      project,
      repoRoot,
      workingDir,
      subdir: relSub,
      composeFile,
      branch: gm.branch || '', // empty = the repository's default branch (the deploy form's field is optional)
      keyId: gm.keyId || '',
      token: gm.token || '',
      repoUrl: gm.repoUrl || '',
      secret: gm.secret || '',
      deployedCommit: (gm.deployedCommit || '').trim(),
      serverId: wantRemote && server ? server.id : 'local',
      server: wantRemote ? server : null,
      isRemote: wantRemote && !!server,
    };
  }

  // Kept in DockGate without a Git record: a .git on the server copy is not this project's Git (it would be pulled and
  // started there, past DockGate's copy) - no Git until the project's files move to the server
  if (mirrorOf(project)) return { isGit: false, project };

  // 2) Deploy metadata (.dockgate-deploy.json) - e.g. Adopted from server or Folder deploy
  if (dm) {
    const isRemote = dm.mode === 'remote';
    let server = null;
    if (isRemote) {
      if (dm.serverId && dm.serverId !== 'local') {
        const { stmts } = require('../db');
        server = stmts.getServer.get(dm.serverId);
      }
      if (!server) server = activeServer;
    }
    const candidatePath = isRemote ? dm.remotePath : (dm.workingDir || managedDir(project));
    if (candidatePath && !isRemote && !fs.existsSync(candidatePath) && dm.source === 'git') gitError = `The folder of this project, ${candidatePath}, is not there any more`;
    if (candidatePath && isRemote && !isSafeHostPath(candidatePath)) gitError = `The folder of this project, ${candidatePath}, has characters in its path DockGate does not accept`;
    if (candidatePath && (isRemote ? isSafeHostPath(candidatePath) : fs.existsSync(candidatePath))) {
      try {
        const root = (await gitInDir(server, candidatePath, ['rev-parse', '--show-toplevel'])).trim();
        if (root && !isSafeHostPath(root)) gitError = `The checkout ${root} has characters in its path DockGate does not accept`;
        if (root && isSafeHostPath(root)) {
          let branch = '';
          try { branch = (await gitInDir(server, root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch (e) { }
          let repoUrl = '';
          try { repoUrl = redactRemoteUrl((await gitInDir(server, root, ['remote', 'get-url', 'origin'])).trim()); } catch (e) { }
          let deployedCommit = '';
          try { deployedCommit = (await gitInDir(server, root, ['rev-parse', 'HEAD'])).trim(); } catch (e) { }
          return {
            isGit: true,
            type: dm.source || 'adopt',
            managed: false,
            project,
            repoRoot: root,
            workingDir: candidatePath,
            subdir: root === candidatePath ? '' : (isRemote ? path.posix.relative(root, candidatePath) : path.relative(root, candidatePath)),
            composeFile: dm.composeFile || 'docker-compose.yml',
            branch: (!branch || branch === 'HEAD') ? 'HEAD' : branch,
            keyId: '',
            token: '',
            repoUrl,
            secret: '',
            deployedCommit,
            serverId: isRemote && server ? server.id : 'local',
            server: isRemote ? server : null,
            isRemote: isRemote && !!server,
          };
        }
      } catch (e) { gitError = gitProblem(e, candidatePath, { hasGitDir: !isRemote && fs.existsSync(path.join(candidatePath, '.git')), server: isRemote ? server : null }); }
    }
  }

  // 3) Running Docker project container labels
  try {
    const proj = (await dockerService.listComposeProjects()).find(p => p.name === project);
    const wd = proj && proj.workingDir;
    if (wd && isSafeHostPath(wd)) {
      const server = activeServer;
      try {
        const root = (await gitInDir(server, wd, ['rev-parse', '--show-toplevel'])).trim();
        if (root && isSafeHostPath(root)) {
          let branch = '';
          try { branch = (await gitInDir(server, root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch (e) { }
          let repoUrl = '';
          try { repoUrl = redactRemoteUrl((await gitInDir(server, root, ['remote', 'get-url', 'origin'])).trim()); } catch (e) { }
          let deployedCommit = '';
          try { deployedCommit = (await gitInDir(server, root, ['rev-parse', 'HEAD'])).trim(); } catch (e) { }
          const cfgFiles = String(proj.configFiles || '').split(',').map(s => s.trim()).filter(Boolean);
          const composeFile = cfgFiles.length ? path.posix.basename(cfgFiles[0]) : 'docker-compose.yml';
          return {
            isGit: true,
            type: 'external',
            managed: false,
            project,
            repoRoot: root,
            workingDir: wd,
            subdir: root === wd ? '' : (server ? path.posix.relative(root, wd) : path.relative(root, wd)),
            composeFile,
            branch: (!branch || branch === 'HEAD') ? 'HEAD' : branch,
            keyId: '',
            token: '',
            repoUrl,
            secret: '',
            deployedCommit,
            serverId: server ? server.id : 'local',
            server,
            isRemote: !!server,
          };
        }
      } catch (e) { gitError = gitError || gitProblem(e, wd, { hasGitDir: !server && fs.existsSync(path.join(wd, '.git')), server }); }
    }
  } catch (e) { console.warn('[git]', `${project}: the containers' folder was not read (${e.message})`); }

  return { isGit: false, project, ...(gitError ? { gitError } : {}) };
}


// 90s cache keyed by active server + project
const externalGitCache = new Map();
function invalidateExternalGit(project) { externalGitCache.delete(dockerService.getActiveServerId() + ':' + project); }
router._invalidateGit = (project) => { for (const k of externalGitCache.keys()) if (k.endsWith(':' + project)) externalGitCache.delete(k); }; // Connect to Git (routes/git-connect.js)

// Unified Git Pull (files-only - does NOT restart or redeploy containers)
router.post('/:project/git-pull', async (req, res) => {
  const project = req.params.project;
  try {
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const ctx = await resolveProjectGitContext(project);
    if (!ctx || !ctx.isGit) return res.status(400).json({ error: notGitMessage(ctx) });

    const server = ctx.server;
    const root = ctx.repoRoot;
    const branch = ctx.branch || 'main';
    const keyId = ctx.keyId || null;
    const force = req.body && (req.body.force === true || req.body.force === '1');
    // files only: the engine records checkoutCommit and the history row; deployedCommit stays for a real deploy
    const { before, after } = await engineUpdate(project, ctx, { force, source: 'button', ip: req.ip, user: req.userId });
    invalidateExternalGit(project);

    let changed = [], commits = [];
    if (before !== after) {
      try {
        const diffOut = (await gitInDir(server, root, ['diff', '--name-status', before + '..' + after], null, keyId)).trim();
        changed = diffOut ? diffOut.split('\n').filter(Boolean).slice(0, 200) : [];
      } catch (e) { }
      try {
        const logOut = (await gitInDir(server, root, ['log', '--pretty=%h%x09%ad%x09%s', '--date=short', before + '..' + after], null, keyId)).trim();
        commits = logOut ? logOut.split('\n').filter(Boolean).slice(0, 100).map(l => {
          const parts = l.split('\t');
          return { hash: parts[0], date: parts[1], subject: parts.slice(2).join('\t') };
        }) : [];
      } catch (e) { }
    }

    logAction({
      req,
      server: server ? dockerService.getActiveServerId() : 'local',
      resourceId: project,
      resourceType: 'compose',
      resourceName: project,
      action: 'git-pull',
      details: { fromSHA: before, toSHA: after, files: changed.length, repoRoot: root }
    });

    res.json({
      success: true,
      repoRoot: root,
      fromSHA: before,
      toSHA: after,
      upToDate: before === after,
      changedFiles: changed,
      commits
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: (err.message || 'Git pull failed').toString() });
  }
});

// Git > Access...: how DockGate reaches the repository of a stack it did not clone (adopted / found by its containers).
router.get('/:project/git-access', async (req, res) => {
  try {
    const project = req.params.project; if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const ctx = await resolveProjectGitContextRaw(project); if (!ctx || !ctx.isGit) return res.status(400).json({ error: 'Not a Git checkout' });
    const GA = require('../git-access');
    res.json({ ...GA.describe(ctx.serverId || 'local', project), managed: ctx.type === 'managed', ownKey: !!ctx.keyId, ownToken: !!ctx.token, repoUrl: redactRemoteUrl(ctx.repoUrl || ''), branch: ctx.branch || '' });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
// body { method: server | token | key, token, keyId }
router.put('/:project/git-access', async (req, res) => {
  try {
    const project = req.params.project; if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const ctx = await resolveProjectGitContextRaw(project); if (!ctx || !ctx.isGit) return res.status(400).json({ error: 'Not a Git checkout' });
    const b = req.body || {};
    let origin = ''; try { origin = (await gitInDir(ctx.server, ctx.repoRoot, ['config', '--get', 'remote.origin.url'])).trim(); } catch (e) { origin = ctx.repoUrl || ''; } // no origin: the record's URL
    const GA = require('../git-access');
    const r = GA.set(ctx.serverId || 'local', project, { method: b.method, keyId: b.keyId, token: b.token, host: GC.hostOf(GA.toHttps(origin)) });
    // the stack's own access now: a token Connect to Git (Tasks) kept for its folder goes
    if (ctx.repoRoot) GA.remove(ctx.serverId || 'local', `dir:${String(ctx.repoRoot).replace(/\/+$/, '')}`);
    // the clone is told which key to use, so git typed by hand in it works too (it was set only by a webhook,
    // a schedule or a sync - never here, nor by the Update window). Not for a stack DockGate cloned with a key or
    // token of its own: that one stays what it fetches with, and the clone must not be pointed at another key.
    if (r.method === 'key' && r.keyId && ctx.repoRoot && !ctx.keyId && !ctx.token) await persistSshConfigForRepo(ctx.server, ctx.repoRoot, r.keyId);
    invalidateExternalGit(project);
    logAction({ req, server: ctx.serverId || 'local', resourceId: project, resourceType: 'compose', resourceName: project, action: 'git-access', details: { method: r.method, keyId: r.keyId } });
    res.json(r);
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
// body { method, token, keyId } - the access to try (empty: what is saved); asks the repository for its branches
router.post('/:project/git-access/test', async (req, res) => {
  try {
    const project = req.params.project; if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const GA = require('../git-access');
    const ctx = await resolveProjectGitContext(project); if (!ctx || !ctx.isGit) return res.status(400).json({ error: 'Not a Git checkout' });
    const b = req.body || {};
    const saved = GA.get(ctx.serverId || 'local', project);
    const method = b.method || (ctx.keyId ? 'key' : ctx.token ? 'token' : 'server');
    const keyId = method === 'key' ? (b.keyId || ctx.keyId || saved.keyId) : null;
    const token = method === 'token' ? (b.token || ctx.token || saved.token) : '';
    let origin = ''; try { origin = (await gitInDir(ctx.server, ctx.repoRoot, ['config', '--get', 'remote.origin.url'])).trim(); } catch (e) { /* none */ }
    if (!origin) return res.status(400).json({ error: 'The checkout has no origin remote' });
    const originHasAuth = !b.method && /^https:\/\/[^/@]+:[^/@]*@/i.test(origin); // testing what is saved: an origin with its own credentials is used as it is
    const https = GA.toHttps(origin);
    const src = originHasAuth ? 'origin' : token ? https : keyId && /^https:\/\//i.test(origin) ? GA.toSsh(origin) : 'origin';
    // a token typed here is tried for this repository's host; the saved one only for the host it belongs to
    const cred = originHasAuth || !token ? null : b.token ? credOfToken(token, https) : ctxCred({ ...ctx, keyId: '', token }, https);
    try {
      const out = String(await gitInDir(ctx.server, ctx.repoRoot, ['ls-remote', '--heads', src], null, keyId || null, cred));
      res.json({ ok: true, via: method, branches: out.split('\n').filter(Boolean).length, url: redactRemoteUrl(token ? GA.toHttps(origin) : src === 'origin' ? origin : src) });
    } catch (e) {
      let error = GA.explain(redactToken(String(e.stderr || e.message || e), token));
      if (keyId && /publickey/i.test(error)) { const u = keyUsedElsewhere(keyId, origin, { except: project }); if (u.message) error += `\n > ${u.message}`; }
      res.json({ ok: false, via: method, error });
    }
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

// Unified Git Sync (Pull latest + docker compose up -d --build --force-recreate)
// ---------------------------------------------------------------- Update from Git (Deploy Phase 1)
// One window for every Git update: preview -> Pull (fast-forward) / Force pull (backup + Undo) / branch / go back,
// optional redeploy, and a history row per update (git_updates). The Git work is server/git-engine.js.
const GE = require('../git-engine');
const gitPreviews = new Map(); // previewId -> what the user saw: { project, serverId, head, fetched, branch, switching, target, files, at }
const GIT_PREVIEW_TTL_MS = 10 * 60 * 1000;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

/**
 * git(args) bound to the project's checkout, on its own server, with the key DockGate keeps for it - or the token,
 * through the credential helper, once gitSourceFor has set ctx.cred (read at each call).
 */
function engineGitFor(ctx) { return (args) => gitInDir(ctx.server, ctx.repoRoot, args, null, ctx.keyId || null, ctx.cred || null).then(String); }
/**
 * A shell script in the checkout's top folder (the engine's set-aside of files in the way): over the kept SSH
 * connection on a server, as the checkout's owner here. Resolves { code, stdout, stderr }.
 */
function checkoutShell(ctx) {
  return (script) => {
    const cdThere = `cd ${remoteCompose.shq(ctx.repoRoot)} || exit 2\n${script}`;
    if (ctx.server) return remoteCompose.execRemote(ctx.server, cdThere);
    return new Promise((resolve) => execFile('sh', ['-c', cdThere], { ...asOwner(ctx.repoRoot), env: { ...process.env, ...(asOwner(ctx.repoRoot).env || {}) }, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })));
  };
}

/**
 * Where to fetch from: origin - or its https form with a token, its SSH form with a key (Git > Access). Sets ctx.cred:
 * the credentials DockGate's helper gives git for origin's host (none for another host). Credentials found inside
 * origin (an older clone, a URL set by hand) - Phase 4 review I1:
 *  - only user:password counts (a token under the user name a host uses for tokens included); a user name alone, or
 *    an http:// origin (DockGate never sends a token over plain http), stays as it is and is used as it is;
 *  - the saved token, or none saved: it goes to git-access and origin gets the plain URL - not in a preview
 *    (readOnly), which changes nothing;
 *  - credentials that differ from the saved token are never thrown away: origin is used as it is, with them.
 * When moving them fails, origin is left as it was and used as it is.
 */
async function gitSourceFor(ctx, git, { readOnly = false } = {}) {
  const GA = require('../git-access');
  ctx.cred = null;
  const persist = () => (readOnly ? null : persistSshConfigForRepo(ctx.server, ctx.repoRoot, ctx.keyId || null)); // a check writes nothing
  let origin = ''; try { origin = (await git(['config', '--get', 'remote.origin.url'])).trim(); } catch (e) { /* no origin: fetch fails with its own message */ }
  const m = /^https:\/\/([^/@]+)@/i.exec(origin);
  if (m) {
    let cred = '';
    try { cred = decodeURIComponent(m[1]); } catch (e) { cred = ''; } // a raw % : not ours to read
    const withPassword = cred.includes(':');
    const token = withPassword ? cred.replace(/^(oauth2|x-access-token|x-token-auth):/i, '') : cred;
    const saved = ctx.keyId ? null : (ctx.token || '');
    // ours: user:password (or none saved yet), or the token as the user name - how DockGate wrote origin up to
    // 2.93.116 (second review C-1); a user name that is not the saved token is the user's
    const ours = !!token && saved !== null && (withPassword ? (!saved || saved === token) : saved === token);
    if (!ours) {
      // a user name alone (Bitbucket / GitLab clone URLs): origin stays, the saved token goes with that user (I-a)
      if (!withPassword && cred && !ctx.keyId && ctx.token) ctx.cred = ctxCred(ctx, origin);
      await persist(); return 'origin';
    }
    if (readOnly) {
      if (withPassword) return 'origin'; // its own credentials work as they are
      ctx.cred = ctxCred(ctx, plainUrl(origin)); return plainUrl(origin); // the token, from the helper; origin is not touched
    }
    try {
      if (!saved) {
        GA.set(ctx.serverId || 'local', ctx.accessProject || ctx.project, { method: 'token', token, host: GC.hostOf(origin) });
        ctx.token = token; ctx.accessFrom = 'dockgate'; delete ctx.legacyToken;
      }
      await git(['remote', 'set-url', 'origin', plainUrl(origin)]);
      origin = plainUrl(origin);
    } catch (e) {
      console.warn('[git-tokens]', `${ctx.project}: the credentials in origin were left there (${GA.hideUrlAuth(e.message)})`);
      return 'origin';
    }
  }
  let src = 'origin';
  if (!ctx.keyId && ctx.token && origin) {
    const https = GA.toHttps(origin); // an SSH origin is fetched over https with the token
    ctx.cred = ctxCred(ctx, https);
    if (ctx.cred && https !== origin) src = https;
  } else if (ctx.keyId && /^https:\/\//i.test(origin)) src = GA.toSsh(origin);
  await persist();
  return src;
}

/**
 * A change made outside DockGate (a `git pull` or commit by hand over SSH): the checkout's commit is not the one
 * DockGate last left there (its record, else the newest update in the history) -> one history row "changed outside
 * DockGate", and the record follows. Best-effort: a checkout that can not be read is left for the update to report.
 */
async function noteOutsideChange(project, ctx, git, { locked = false } = {}) {
  // an update / undo / move of this project is running: HEAD moves before its record does - not an outside change
  if (!locked && gitLocks.has(`${ctx.serverId || 'local'}\n${project}`)) return;
  let head = '';
  try { head = (await git(['rev-parse', 'HEAD'])).trim(); } catch (e) { return; } // the update / preview reports it
  if (!head) return;
  const { stmts } = require('../db');
  const gm = ctx.type === 'managed' ? readGitMeta(project) : null;
  let known = '';
  if (gm) {
    // DockGate's own moves write one of these: an update (checkoutCommit), a deploy, recipe or path pull (deployedCommit)
    const mine = [gm.checkoutCommit, gm.deployedCommit].map(c => String(c || '').trim()).filter(Boolean);
    if (mine.includes(head)) { if (String(gm.checkoutCommit || '') !== head) writeManagedGitMeta(project, { checkoutCommit: head }); return; }
    known = mine[0] || '';
  } else {
    const lastDeploy = stmts.getComposeDeploys.all(project, ctx.serverId || 'local', 1)[0];
    if (lastDeploy && lastDeploy.git_commit === head) return; // a recipe of this folder deployed it
    const last = stmts.getGitUpdates.all(ctx.serverId || 'local', project, 1)[0];
    known = last && last.result === 'done' ? String(last.to_commit || '') : '';
  }
  if (!known || known === head) return;
  // a commit this checkout does not have: a deleted project of the same name (another repository) - nothing to compare
  try { await git(['cat-file', '-e', `${known}^{commit}`]); } catch (e) { return; }
  gitHistoryAdd(ctx, project, { mode: 'outside', source: 'outside', from: known, to: head, result: 'done', message: 'changed outside DockGate' });
  if (gm) writeManagedGitMeta(project, { checkoutCommit: head });
}

function gitHistoryAdd(ctx, project, row) {
  gitStatusCache.delete(project); // every update / refusal: the list's Git badge is asked again
  const { stmts } = require('../db');
  const r = stmts.insertGitUpdate.run({ project, server_id: ctx.serverId || 'local', mode: row.mode, source: row.source || 'button', branch: row.branch || null,
    from_commit: row.from || null, to_commit: row.to || null, files: row.files ? JSON.stringify(row.files.slice(0, 500)) : null, result: row.result,
    message: row.message ? String(row.message).slice(0, 1000) : null, backup_branch: (row.backup && row.backup.branch) || null, backup_patch: (row.backup && row.backup.patch) || null,
    deploy: row.deploy || null, source_ip: row.ip || null, created_at: Date.now() });
  if (row.user) stmts.setGitUpdateUser.run(String(row.user).slice(0, 100), r.lastInsertRowid); // who ran it (a button; not a webhook / schedule)
  return r.lastInsertRowid;
}

/** Start the project again after its files changed: its stored plan / compose file (managed), else its compose files. */
async function redeployAfterGitUpdate(project, ctx, onData, log, opts = {}) {
  if (ctx.type === 'managed') return upAfterGitUpdate(project, ctx, readGitMeta(project), onData, log, opts);
  const r = await resolveComposeFiles(project);
  const fileArgs = r.files && r.files.length ? r.files.flatMap(f => ['-f', f]) : ['-f', ctx.server ? path.posix.basename(ctx.composeFile || 'docker-compose.yml') : (ctx.composeFile || 'docker-compose.yml')];
  const cwd = r.cwd || ctx.workingDir;
  const args = [...fileArgs, 'up', '-d', '--build', '--force-recreate'];
  log(`\n$ docker compose ${args.join(' ')} (in ${cwd})\n`);
  if (ctx.server) return remoteCompose.runComposeInRemoteDir(ctx.server, cwd, project, args, onData);
  return dockerService.withServer('local', () => runCompose(project, args, cwd, onData));
}

function writeManagedGitMeta(project, patch) {
  const meta = readGitMeta(project);
  if (meta) fs.writeFileSync(gitMetaPath(project), JSON.stringify({ ...meta, ...patch }, null, 2), { mode: 0o600 });
}
const projectBusy = (project) => [...deployJobs.values()].some(j => j.project === project && j.status === 'running');
// One Git update at a time per stack: taken synchronously (before any await), so two requests that arrive together,
// or a webhook / schedule during an update, can not both run git on one checkout (index.lock, two backups).
const gitLocks = new Set();
function takeGitLock(serverId, project) {
  const key = `${serverId || 'local'}\n${project}`;
  if (gitLocks.has(key)) throw Object.assign(new Error(`A Git update of ${project} is running - wait for it to finish`), { statusCode: 409, busy: true });
  gitLocks.add(key);
  let released = false;
  return () => { if (!released) { released = true; gitLocks.delete(key); } };
}
async function gitWindowContext(req) {
  const project = req.params.project;
  if (!validateProjectName(project)) throw Object.assign(new Error('Invalid project name'), { statusCode: 400 });
  const ctx = await resolveProjectGitContext(project);
  if (!ctx || !ctx.isGit) throw Object.assign(new Error(notGitMessage(ctx)), { statusCode: 400 });
  const git = engineGitFor(ctx);
  await assertRootFor(ctx, git);
  return { project, ctx, git };
}
const gitRouteError = (res, err, ctx) => res.status(err.statusCode || 500).json({ error: redactToken(String(err.message || err), ctx && ctx.token) });

/**
 * The update every Pull / Sync / Sync all / Pull all / webhook / schedule does, through the engine: fetch the
 * project's branch, preview, then fast-forward - or, only with force, Force pull with a backup. One history row per
 * real change or refusal (an update with nothing new writes none). A refusal throws 409 with { skipped: true }.
 * Returns { before, after, changed, backup, historyId }.
 */
async function engineUpdate(project, ctx, { force = false, source = 'button', ip = null, user = null, log = () => {}, haveLock = false } = {}) {
  const release = haveLock ? () => {} : takeGitLock(ctx.serverId, project);
  try { return await engineUpdateLocked(project, ctx, { force, source, ip, user, log }); } finally { release(); }
}
async function engineUpdateLocked(project, ctx, { force, source, ip, user, log }) {
  if (source !== 'button') {
    const h = gitHoldOf(ctx.serverId, project);
    if (h) throw Object.assign(new Error(heldMessage(h)), { statusCode: 409, skipped: true, held: true }); // no history row: it would repeat every run
  }
  const git = engineGitFor(ctx);
  await assertRootFor(ctx, git);
  await noteOutsideChange(project, ctx, git, { locked: true }); // a change by hand comes before this update in the history
  const { fetched, branch } = await engineFetch(ctx, git, ctx.branch && ctx.branch !== 'HEAD' ? ctx.branch : '');
  const p = await GE.preview(git, { fetched });
  if (p.upToDate) { log(`✓ Already at the newest commit ${p.head.slice(0, 7)} of ${branch}\n`); return { before: p.head, after: p.head, changed: false, backup: null, historyId: null }; }
  if (!force && !p.canPull) {
    const message = `${p.reason}. Use Force pull to replace this copy with the repository's (a backup is kept).`;
    // the same refusal again (same commits, same reason - a schedule every hour) is not a new row: older rows with
    // their Undo stay in reach of the Git tab
    const last = require('../db').stmts.getGitUpdates.get(ctx.serverId || 'local', project, 1);
    const same = last && last.result === 'skipped' && last.from_commit === p.head && last.to_commit === fetched && last.message === p.reason;
    const historyId = same ? last.id : gitHistoryAdd(ctx, project, { mode: 'pull', source, branch, from: p.head, to: fetched, files: p.files, result: 'skipped', message: p.reason, ip, user });
    throw Object.assign(new Error(message), { statusCode: 409, skipped: true, diverged: true, historyId });
  }
  log(force ? `$ force pull ${branch} -> ${fetched.slice(0, 7)} (backup first)\n` : `$ pull ${branch} -> ${fetched.slice(0, 7)} (fast-forward)\n`);
  const r = force ? await GE.forcePull(git, { target: fetched }) : await GE.pull(git, { fetched });
  if (r.backup) log(`Backup: branch ${r.backup.branch}${r.backup.patch ? `, uncommitted changes in ${r.backup.patch}` : ''}\n`);
  const historyId = gitHistoryAdd(ctx, project, { mode: force ? 'force' : 'pull', source, branch, from: r.before, to: r.after, files: p.files, result: 'done', backup: r.backup, ip, user });
  if (ctx.type === 'managed') writeManagedGitMeta(project, { checkoutCommit: r.after });
  if (source === 'button') clearGitHold(ctx, project); // updated by hand: no longer held
  return { before: r.before, after: r.after, changed: r.before !== r.after, backup: r.backup || null, historyId };
}
/** The hold of a project put back by hand (Go back / Undo), or null. Automatic updates leave a held project. */
function gitHoldOf(serverId, project) { return require('../db').stmts.getGitHold.get(serverId || 'local', project) || null; }
const setGitHold = (ctx, project, commit, reason) => require('../db').stmts.setGitHold.run(ctx.serverId || 'local', project, commit, reason, Date.now());
const clearGitHold = (ctx, project) => require('../db').stmts.clearGitHold.run(ctx.serverId || 'local', project);
const heldMessage = (h) => `Held at ${String(h.commit_sha).slice(0, 7)} after ${h.reason} - automatic updates wait until someone updates it in Update from Git`;
/** GE.fetch with git-access's "what to do" added to access errors (a token refused, no key ...). */
async function engineFetch(ctx, git, branch, { readOnly = false } = {}) {
  try { return await GE.fetch(git, { src: await gitSourceFor(ctx, git, { readOnly }), branch }); }
  catch (e) {
    e.message = require('../git-access').explain(redactToken(String(e.message || e), ctx.token));
    // refused with a key that is on another GitHub repository: say where (one deploy key = one repository)
    if (ctx.keyId && /publickey/i.test(e.message)) { const u = keyUsedElsewhere(ctx.keyId, ctx.repoUrl, { except: ctx.project }); if (u.message) e.message += `\n > ${u.message}`; }
    throw e;
  }
}
const setHistoryDeploy = (historyId, state) => { if (historyId) require('../db').stmts.setGitUpdateDeploy.run(state, historyId); };

// body { branch? (change to it), target? (a commit to go back to) } -> what the update would do, and a previewId
router.post('/:project/git/preview', async (req, res) => {
  let ctx;
  try {
    const w = await gitWindowContext(req); ctx = w.ctx;
    const { git, project } = w;
    await noteOutsideChange(project, ctx, git);
    const b = req.body || {};
    let currentBranch = '';
    try { currentBranch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch (e) { /* detached */ }
    let fetched, branch, target = false;
    if (b.target) {
      if (!COMMIT_RE.test(String(b.target))) throw Object.assign(new Error('Not a commit hash'), { statusCode: 400 });
      try { await git(['cat-file', '-e', `${b.target}^{commit}`]); }
      catch (e) {
        try { await git(['fetch', '--quiet', await gitSourceFor(ctx, git, { readOnly: true }), String(b.target)]); }
        catch (e2) { throw Object.assign(new Error(`Commit ${String(b.target).slice(0, 7)} is not in this checkout and the repository did not give it`), { statusCode: 404 }); }
      }
      fetched = (await git(['rev-parse', `${b.target}^{commit}`])).trim(); branch = currentBranch; target = true;
    } else {
      ({ fetched, branch } = await engineFetch(ctx, git, b.branch ? String(b.branch) : '', { readOnly: true })); // a preview changes nothing
    }
    const p = await GE.preview(git, { fetched });
    const switching = !target && !!b.branch && branch !== currentBranch;
    if (switching) {
      // a branch change does not need a fast-forward - only that nothing changed here is overwritten
      const touched = new Set(p.files.map(f => f.path));
      const conflict = p.changedHere.filter(x => touched.has(x));
      p.reason = conflict.length ? `Changed here and on ${branch}: ${conflict.slice(0, 10).join(', ')}` : (p.untrackedInTheWay.length ? `${branch} has files that exist here outside Git: ${p.untrackedInTheWay.slice(0, 10).join(', ')}` : '');
      p.canPull = !p.reason; p.upToDate = false;
    }
    // Update all (bulk): a stack put back by hand (Go back / Undo) is held - it waits for Update from Git of its own
    const bulk = !!b.bulk;
    if (bulk && !p.upToDate) { const h = gitHoldOf(ctx.serverId, project); if (h) Object.assign(p, { canPull: false, held: true, reason: heldMessage(h) }); }
    const previewId = crypto.randomBytes(12).toString('hex');
    for (const [id, v] of gitPreviews) if (Date.now() - v.at > GIT_PREVIEW_TTL_MS) gitPreviews.delete(id);
    gitPreviews.set(previewId, { project, serverId: ctx.serverId, head: p.head, fetched, branch, switching, target, files: p.files, inTheWay: p.untrackedInTheWay || [], bulk, at: Date.now() });
    // files the user kept from the server when the folder was connected (Connect to Git) - still changed here on purpose
    const keptFromServer = require('../git-connect').keptFiles(ctx.serverId || 'local', [ctx.repoRoot, ctx.workingDir]).filter(f => (p.changedHere || []).includes(f));
    res.json({ filesInDockGate: !!ctx.mirror, previewId, branch, currentBranch, switching, target, repoUrl: redactRemoteUrl(ctx.repoUrl || ''), managed: ctx.type === 'managed', ...p, keptFromServer });
  } catch (err) { gitRouteError(res, err, ctx); }
});

// body { previewId, mode: 'pull' | 'force', redeploy } -> a job; the update is the one the preview showed
router.post('/:project/git/update', async (req, res) => {
  let ctx, release = () => {}, started = false;
  try {
    const b = req.body || {};
    const pv = gitPreviews.get(String(b.previewId || ''));
    if (!pv || Date.now() - pv.at > GIT_PREVIEW_TTL_MS) return res.status(410).json({ error: 'The preview is too old - preview again' });
    if (pv.project !== req.params.project) return res.status(400).json({ error: 'That preview is for another project' });
    // kept in DockGate, with a redeploy: a change made by hand on the server is answered now - the preview stays usable
    if (b.redeploy) { try { await mirrorPrecheck(pv.project, b.mirror); } catch (err) { return res.status(err.statusCode || 500).json(errorBody(err)); } }
    try { release = takeGitLock(pv.serverId, pv.project); } catch (e) { return res.status(409).json({ error: e.message }); }
    gitPreviews.delete(String(b.previewId)); // one update per preview
    const w = await gitWindowContext(req); ctx = w.ctx;
    const { git, project } = w;
    if (pv.serverId !== ctx.serverId) { release(); return res.status(400).json({ error: 'That preview is for another project' }); }
    if (pv.bulk) { const h = gitHoldOf(ctx.serverId, project); if (h) { release(); return res.status(409).json({ error: heldMessage(h), held: true }); } }
    const mode = b.mode === 'force' ? 'force' : 'pull';
    if (projectBusy(project)) { release(); return res.status(409).json({ error: `A job for ${project} is running - wait for it to finish` }); }
    if ((await git(['rev-parse', 'HEAD'])).trim() !== pv.head) { release(); return res.status(409).json({ error: 'The checkout changed since the preview - preview again' }); }
    const redeploy = !!b.redeploy;
    // "Move them to a backup and continue": the files in the way that the person saw and confirmed - the same number,
    // or the checkout changed since and it is previewed again. Only for Pull / Force pull of the branch it is on.
    const moveAside = !!b.moveAside && (pv.inTheWay || []).length > 0;
    if (moveAside && (pv.switching || pv.target)) { release(); return res.status(400).json({ error: 'Files in the way can be set aside for Pull and Force pull only' }); }
    if (moveAside && Number(b.moveCount) !== pv.inTheWay.length) { release(); return res.status(409).json({ error: 'The files in the way changed since the preview - preview again' }); }
    // the preview fetched read-only and wrote nothing; an update may: the clone learns its key (git by hand works)
    if (ctx.keyId) await persistSshConfigForRepo(ctx.server, ctx.repoRoot, ctx.keyId);
    gcDeployJobs();
    const job = { id: crypto.randomBytes(8).toString('hex'), project, status: 'running', phase: 'update', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null, ...(redeploy ? wholeDetails(project, req) : {}),
      steps: [{ id: 'update', label: pv.switching ? `Change to ${pv.branch}` : (mode === 'force' ? 'Force pull (backup first)' : 'Pull (fast-forward)'), status: 'running' }, ...(redeploy ? [{ id: 'up', label: 'docker compose up -d --build', status: 'pending' }] : [])] };
    deployJobs.set(job.id, job);
    res.json({ jobId: job.id });
    started = true;
    (async () => {
      const kind = pv.switching ? 'branch' : (pv.target ? 'back' : mode);
      let hid = null, r = null, aside = null;
      const io = { git, sh: checkoutShell(ctx) };
      try {
        if (moveAside) {
          // a backup branch first (Undo needs it, also after a Pull), then the files under its name in .git
          const bk = await GE.backup(git);
          aside = bk;
          const n = await GE.setAside(io, pv.inTheWay, bk.branch);
          jobLog(job, `Set aside ${n} file${n === 1 ? '' : 's'} that were in the way: .git/dockgate-aside/${bk.branch} (Undo puts them back)\n`);
        }
        if (pv.switching) r = await GE.switchBranch(git, { branch: pv.branch, fetched: pv.fetched, force: mode === 'force' });
        else if (mode === 'force') r = await GE.forcePull(git, { target: pv.fetched, backup: aside });
        else r = await GE.pull(git, { fetched: pv.fetched });
        if (aside && !r.backup) r.backup = aside; // a Pull that set files aside can be undone too
        if (r.backup) jobLog(job, `Backup: branch ${r.backup.branch}${r.backup.patch ? `, uncommitted changes in ${r.backup.patch}` : ''}\n`);
        await logGitChanges(job, ctx.server, ctx.repoRoot, r.before, r.after, ctx.keyId);
        if (ctx.type === 'managed') writeManagedGitMeta(project, { checkoutCommit: r.after, ...(pv.switching ? { branch: pv.branch } : {}) });
        if (kind === 'back') setGitHold(ctx, project, r.after, 'Go back'); else clearGitHold(ctx, project);
        setStep(job, 'update', 'done');
        hid = gitHistoryAdd(ctx, project, { mode: kind, source: pv.bulk ? 'update-all' : 'button', branch: pv.branch, from: r.before, to: r.after, files: pv.files, result: 'done', backup: r.backup, deploy: redeploy ? 'running' : null, ip: req.ip, user: req.userId });
        logAction({ req, resourceId: project, resourceType: 'compose', resourceName: project, action: `git-${kind}`, details: { from: r.before, to: r.after, backup: r.backup ? r.backup.branch : undefined } });
        if (redeploy) {
          setStep(job, 'up', 'running'); job.phase = 'up';
          try { await redeployAfterGitUpdate(project, ctx, (c) => jobStream(job, c), (m) => jobLog(job, m), { mirror: (req.body || {}).mirror }); }
          catch (e) { require('../db').stmts.setGitUpdateDeploy.run('failed', hid); throw e; }
          require('../db').stmts.setGitUpdateDeploy.run('done', hid);
          if (ctx.type === 'managed') writeManagedGitMeta(project, { deployedCommit: r.after });
          setStep(job, 'up', 'done');
        }
        job.status = 'done'; job.phase = 'done'; job.result = { before: r.before, after: r.after, historyId: hid }; jobLog(job, '\n✓ Done'); job.finishedAt = Date.now();
      } catch (err) {
        const msg = redactToken(String(err.message || err), ctx.token);
        // the update did not happen: the files set aside go back where they were
        if (aside && !r) {
          try { if (await GE.restoreAside(io, aside.branch)) jobLog(job, 'The files that were set aside are back where they were.\n'); }
          catch (e) { jobLog(job, `${e.message}\n`); }
        }
        if (!hid) gitHistoryAdd(ctx, project, { mode: kind, branch: pv.branch, from: pv.head, to: pv.fetched, files: pv.files, result: 'error', message: msg, ip: req.ip, user: req.userId });
        const cur = (job.steps || []).find(st => st.status === 'running'); if (cur) cur.status = 'failed';
        job.status = 'error'; job.phase = 'error'; job.error = msg; jobLog(job, '\n✗ ' + msg); job.finishedAt = Date.now();
      } finally { release(); }
    })();
  } catch (err) { if (!started) release(); gitRouteError(res, err, ctx); }
});

// body { historyId, redeploy } -> a job: back to the backup that Force pull / a forced branch change kept
router.post('/:project/git/undo', async (req, res) => {
  let ctx, release = () => {}, started = false;
  try {
    const row = require('../db').stmts.getGitUpdate.get(Number((req.body || {}).historyId));
    if (!row || row.project !== req.params.project) return res.status(404).json({ error: 'That update is not in this project\'s history' });
    try { release = takeGitLock(row.server_id, row.project); } catch (e) { return res.status(409).json({ error: e.message }); }
    const w = await gitWindowContext(req); ctx = w.ctx;
    const { git, project } = w;
    if (row.server_id !== (ctx.serverId || 'local')) { release(); return res.status(404).json({ error: 'That update is not in this project\'s history' }); }
    if (!row.backup_branch) { release(); return res.status(400).json({ error: 'That update kept no backup - only a Force pull or a forced branch change can be undone' }); }
    if (projectBusy(project)) { release(); return res.status(409).json({ error: `A job for ${project} is running - wait for it to finish` }); }
    const redeploy = !!(req.body || {}).redeploy;
    if (redeploy) { try { await mirrorPrecheck(project, (req.body || {}).mirror); } catch (err) { release(); return res.status(err.statusCode || 500).json(errorBody(err)); } }
    gcDeployJobs();
    const job = { id: crypto.randomBytes(8).toString('hex'), project, status: 'running', phase: 'undo', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null, ...(redeploy ? wholeDetails(project, req) : {}),
      steps: [{ id: 'update', label: `Undo: back to ${row.backup_branch}`, status: 'running' }, ...(redeploy ? [{ id: 'up', label: 'docker compose up -d --build', status: 'pending' }] : [])] };
    deployJobs.set(job.id, job);
    res.json({ jobId: job.id });
    started = true;
    (async () => {
      let hid = null;
      try {
        const r = await GE.undo(git, { backup: { branch: row.backup_branch, patch: row.backup_patch } });
        // files that were in the way of that update and set aside under its backup's name: back where they were
        if (await GE.restoreAside({ git, sh: checkoutShell(ctx) }, row.backup_branch)) jobLog(job, 'The files that were set aside by that update are back where they were.\n');
        await logGitChanges(job, ctx.server, ctx.repoRoot, r.before, r.after, ctx.keyId);
        if (ctx.type === 'managed') writeManagedGitMeta(project, { checkoutCommit: r.after });
        setGitHold(ctx, project, r.after, `Undo of update #${row.id}`);
        setStep(job, 'update', 'done');
        if (r.backup) jobLog(job, `What the copy had before the undo: branch ${r.backup.branch}${r.backup.patch ? `, uncommitted changes in ${r.backup.patch}` : ''}\n`);
        hid = gitHistoryAdd(ctx, project, { mode: 'undo', branch: row.branch, from: r.before, to: r.after, result: 'done', message: `undo of update #${row.id}`, backup: r.backup, deploy: redeploy ? 'running' : null, ip: req.ip, user: req.userId });
        logAction({ req, resourceId: project, resourceType: 'compose', resourceName: project, action: 'git-undo', details: { of: row.id, to: r.after } });
        if (redeploy) {
          setStep(job, 'up', 'running'); job.phase = 'up';
          try { await redeployAfterGitUpdate(project, ctx, (c) => jobStream(job, c), (m) => jobLog(job, m), { mirror: (req.body || {}).mirror }); }
          catch (e) { require('../db').stmts.setGitUpdateDeploy.run('failed', hid); throw e; }
          require('../db').stmts.setGitUpdateDeploy.run('done', hid);
          if (ctx.type === 'managed') writeManagedGitMeta(project, { deployedCommit: r.after });
          setStep(job, 'up', 'done');
        }
        job.status = 'done'; job.phase = 'done'; job.result = { after: r.after, historyId: hid }; jobLog(job, '\n✓ Done'); job.finishedAt = Date.now();
      } catch (err) {
        const msg = redactToken(String(err.message || err), ctx.token);
        if (!hid) gitHistoryAdd(ctx, project, { mode: 'undo', branch: row.branch, result: 'error', message: msg, ip: req.ip, user: req.userId });
        const cur = (job.steps || []).find(st => st.status === 'running'); if (cur) cur.status = 'failed';
        job.status = 'error'; job.phase = 'error'; job.error = msg; jobLog(job, '\n✗ ' + msg); job.finishedAt = Date.now();
      } finally { release(); }
    })();
  } catch (err) { if (!started) release(); gitRouteError(res, err, ctx); }
});

router.get('/:project/git/history', async (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const ctx = await resolveProjectGitContext(project);
    const serverId = (ctx && ctx.serverId) || 'local';
    if (ctx && ctx.isGit) await noteOutsideChange(project, ctx, engineGitFor(ctx));
    const rows = require('../db').stmts.getGitUpdates.all(serverId, project, Math.min(parseInt(req.query.limit, 10) || 50, 200));
    const h = gitHoldOf(serverId, project);
    res.json({ updates: rows.map(r => ({ ...r, files: r.files ? JSON.parse(r.files) : [] })), hold: h ? { commit: h.commit_sha, reason: h.reason, at: h.created_at } : null });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/:project/git-sync', async (req, res) => {
  const project = req.params.project;
  try {
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const force = !!(req.body && (req.body.force === true || req.body.force === '1'));
    const ctx = await resolveProjectGitContext(project);
    if (!ctx || !ctx.isGit) return res.status(400).json({ error: notGitMessage(ctx) });

    if (ctx.type === 'managed') {
      const choice = (req.body || {}).mirror;
      if (ctx.mirror) { try { await mirrorPrecheck(project, choice); } catch (err) { return res.status(err.statusCode || 500).json(errorBody(err)); } }
      const job = gitRedeployJob(project, req.ip, { force, source: 'button', mirror: choice, user: req.userId });
      logAction({ req, resourceId: project, resourceType: 'compose', resourceName: project, action: force ? 'force-git-sync' : 'git-sync' });
      return res.json({ jobId: job.id, project });
    }

    // Adopted / external git project
    const r = await resolveComposeFiles(project);
    const server = ctx.server;
    const fileArgs = (r.files && r.files.length) ? r.files.flatMap(f => ['-f', f]) : ['-f', ctx.composeFile || 'docker-compose.yml'];
    const job = {
      id: crypto.randomBytes(8).toString('hex'),
      project,
      status: 'running',
      phase: 'pull',
      log: '',
      error: null,
      result: null,
      startedAt: Date.now(),
      finishedAt: null,
      steps: [
        { id: 'pull', label: force ? 'git reset --hard' : 'git pull', status: 'pending' },
        { id: 'up', label: 'docker compose up -d --build --force-recreate', status: 'pending' }
      ],
    };
    deployJobs.set(job.id, job);

    (async () => {
      const stream = (c) => jobStream(job, c);
      try {
        setStep(job, 'pull', 'running');
        job.phase = 'pull';
        // force only when the user asked for it - a checkout with its own changes stops here (Deploy Phase 0)
        const upd = await engineUpdate(project, ctx, { force, source: 'button', ip: req.ip, user: req.userId, log: (m) => jobLog(job, m) });
        job.gitHistoryId = upd.historyId;
        setStep(job, 'pull', 'done');

        setStep(job, 'up', 'running');
        job.phase = 'up';
        const upArgs = [...fileArgs, 'up', '-d', '--build', '--force-recreate'];
        const workingDir = r.cwd || ctx.workingDir;
        jobLog(job, `\n$ docker compose -p ${project} ${upArgs.join(' ')} (in ${workingDir})\n`);
        try {
          if (server) {
            await remoteCompose.runComposeInRemoteDir(server, workingDir, project, upArgs, stream);
          } else {
            // a local project runs on the local daemon even when the header shows (or switches to) another server
            await dockerService.withServer('local', () => runCompose(project, upArgs, workingDir, stream));
          }
        } catch (e) { setHistoryDeploy(job.gitHistoryId, 'failed'); throw e; }
        setHistoryDeploy(job.gitHistoryId, 'done');
        setStep(job, 'up', 'done');

        invalidateExternalGit(project);
        job.phase = 'done';
        job.status = 'done';
        jobLog(job, '\n✓ Done');
        job.finishedAt = Date.now();
        logAction({ sourceIp: req.ip, server: server ? dockerService.getActiveServerId() : 'local', resourceId: project, resourceType: 'compose', resourceName: project, action: 'git-sync', details: { force } });
      } catch (err) {
        job.status = 'error';
        job.phase = 'error';
        job.error = (err.message || 'sync failed').toString();
        const cur = (job.steps || []).find(s => s.status === 'running');
        if (cur) cur.status = 'failed';
        jobLog(job, '\n✗ ' + job.error);
        job.finishedAt = Date.now();
      }
    })();

    res.json({ jobId: job.id, project });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: (err.stderr || err.message || '').toString() });
  }
});

// Pull & deploy any custom directory path on server where a git repo is located
router.post('/git-pull-path', async (req, res) => {
  try {
    let { targetPath, branch = '', force = false, up = true } = req.body || {};
    if (!targetPath) return res.status(400).json({ error: 'targetPath is required' });
    const server = remoteCompose.getActiveRemoteServer();
    if (server) targetPath = await remoteCompose.resolveRemotePath(server, targetPath);
    else targetPath = path.resolve(targetPath);

    let root = '';
    try { root = (await gitInDir(server, targetPath, ['rev-parse', '--show-toplevel'])).trim(); }
    catch (e) { return res.status(400).json({ error: `Not a git repository at path: ${targetPath}` }); }
    // the token DockGate keeps for this checkout (its project, or the folder connected from Tasks) - Phase 4 review I4
    let cred = null;
    try { const o = (await gitInDir(server, root, ['config', '--get', 'remote.origin.url'])).trim(); cred = credForDir(server ? server.id : 'local', root, o) || credForDir(server ? server.id : 'local', targetPath, o); } catch (e) { /* no origin: git says so below */ }

    const job = {
      id: crypto.randomBytes(8).toString('hex'),
      project: path.posix.basename(root) || 'custom-git-pull',
      status: 'running',
      phase: 'pull',
      log: '',
      error: null,
      result: null,
      startedAt: Date.now(),
      finishedAt: null,
      steps: [{ id: 'pull', label: force ? 'git reset --hard' : 'git pull', status: 'pending' }]
    };
    if (up) job.steps.push({ id: 'up', label: 'docker compose up -d --build', status: 'pending' });
    deployJobs.set(job.id, job);

    (async () => {
      const stream = (c) => jobStream(job, c);
      try {
        setStep(job, 'pull', 'running');
        jobLog(job, `Pulling git repository at ${root}...\n`);
        if (force) {
          const targetRef = branch ? `origin/${branch}` : '@{u}';
          // with DockGate's token only origin is fetched: the helper replaces the server's own for that git run (minor 7)
          await gitInDir(server, root, cred ? ['fetch', '--quiet', 'origin'] : ['fetch', '--all', '--quiet'], stream, null, cred);
          // like Force pull in Update from Git: a backup branch and the uncommitted changes first, then the reset; a file
          // outside Git the reset would write over stops it (Deploy Phase 5)
          const git = (args) => gitInDir(server, root, args, null, null, cred).then(String);
          const targetSha = (await git(['rev-parse', `${targetRef}^{commit}`])).trim();
          jobLog(job, `$ force reset ${root} to ${targetRef} (${targetSha.slice(0, 7)}) - backup first\n`);
          const r = await GE.forcePull(git, { target: targetSha });
          if (r.backup) jobLog(job, `Backup: branch ${r.backup.branch}${r.backup.patch ? `, uncommitted changes in ${r.backup.patch}` : ''}\n`);
        } else {
          jobLog(job, `$ git -C ${root} pull\n`);
          await gitInDir(server, root, ['pull'], stream, null, cred);
        }
        setStep(job, 'pull', 'done');

        if (up) {
          setStep(job, 'up', 'running'); job.phase = 'up';
          jobLog(job, `Scanning compose files under ${targetPath}...\n`);
          const composeFiles = server
            ? (await remoteScanComposeFiles(server, targetPath, { maxdepth: 4 })).files
            : findComposeFiles(targetPath);
          const found = composeFiles[0];
          const fileRel = found ? (found.path || found) : 'docker-compose.yml';
          const composeDir = found && found.dir ? (server ? path.posix.join(targetPath, found.dir) : path.join(targetPath, found.dir)) : targetPath;
          const composeFileBase = path.posix.basename(fileRel);
          jobLog(job, `Running docker compose -f ${composeFileBase} up -d --build in ${composeDir}...\n`);
          if (server) {
            await remoteCompose.runComposeInRemoteDir(server, composeDir, path.posix.basename(root), ['-f', composeFileBase, 'up', '-d', '--build', '--force-recreate'], stream);
          } else {
            await dockerService.withServer('local', () => runCompose(path.basename(root), ['-f', composeFileBase, 'up', '-d', '--build', '--force-recreate'], composeDir, stream));
          }
          setStep(job, 'up', 'done');
        }
        job.phase = 'done'; job.status = 'done'; jobLog(job, '\n✓ Done'); job.finishedAt = Date.now();
      } catch (err) {
        job.status = 'error'; job.phase = 'error'; job.error = err.message;
        const r = (job.steps || []).find(s => s.status === 'running'); if (r) r.status = 'failed';
        jobLog(job, '\n✗ ' + err.message); job.finishedAt = Date.now();
      }
    })();

    res.json({ jobId: job.id, root });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Scheduled Git sync (Tools > Schedules): for each DockGate-managed Git stack of one server, ask the remote
// for the branch head (git ls-remote, with the stack's stored token or key) and redeploy only when it moved
// past the deployed commit. Runs the same redeploy job as the Sync button and waits for it.
async function scheduledGitSync(serverId, projects = []) {
  const out = [];
  if (!fs.existsSync(COMPOSE_DIR)) return out;
  for (const project of fs.readdirSync(COMPOSE_DIR)) {
    if (!validateProjectName(project) || (projects.length && !projects.includes(project))) continue;
    const meta = readGitMeta(project);
    if (!meta || !meta.repoUrl || (meta.serverId || 'local') !== serverId) continue;
    const hold = gitHoldOf(serverId, project);
    if (hold) { out.push({ project, status: 'held', message: heldMessage(hold) }); continue; }
    try {
      const ref = meta.branch ? `refs/heads/${meta.branch}` : 'HEAD';
      const { stdout } = await gitCred(meta.keyId || null, meta.keyId ? null : projectCred(meta.serverId, project, meta.repoUrl, meta), ['ls-remote', meta.repoUrl, ref]);
      const head = String(stdout || '').trim().split(/\s+/)[0] || '';
      if (!head) { out.push({ project, status: 'error', message: `branch ${meta.branch || 'HEAD'} not found` }); continue; }
      if (meta.deployedCommit && meta.deployedCommit.length >= 7 && head.startsWith(meta.deployedCommit)) { out.push({ project, status: 'unchanged', commit: head.slice(0, 7) }); continue; }
      const rec = folderRecipe(project);
      if (rec) { // the folder's recipe deploys (checks, recovery) and records the commit
        const R = require('../task-recipes'), TK = require('../tasks');
        if (require('../auto-deploy').isWhole(rec)) {
          const ctx = await resolveProjectGitContext(project), tried = ctx && ctx.isGit ? await triedBefore(ctx, project, head) : null;
          if (tried) { out.push({ project, status: tried.state === 'refused' ? 'skipped' : 'waiting', commit: head.slice(0, 7), message: tried.message }); continue; }
        }
        const r = await R.run(rec.id, { trigger: 'schedule:git-sync', mode: 'queue', git: { sha: head, branch: meta.branch || null } });
        if (r.held || r.same) { out.push({ project, status: r.held ? 'held' : 'unchanged', commit: head.slice(0, 7), message: r.message }); continue; }
        let st = 'running';
        for (let i = 0; i < 1800 && r.id && st === 'running'; i++) { await new Promise(x => setTimeout(x, 1000)); try { st = TK.runLog(r.id).status; } catch (e) { st = 'failed'; } }
        out.push({ project, status: st === 'ok' ? 'deployed' : 'error', commit: head.slice(0, 7), message: st === 'ok' ? `recipe ${rec.name}` : `recipe ${rec.name}: ${st}` });
        if (st === 'ok') { const gm = readGitMeta(project); if (gm) fs.writeFileSync(gitMetaPath(project), JSON.stringify({ ...gm, deployedCommit: head }, null, 2), { mode: 0o600 }); }
        continue;
      }
      const job = gitRedeployJob(project, null, { source: 'schedule' }); // never forces: a diverged checkout is skipped
      job.kind = 'scheduled sync';
      for (let i = 0; i < 1800 && !job.finishedAt; i++) await new Promise(r => setTimeout(r, 1000)); // up to 30 min
      out.push({ project, status: job.status === 'done' ? 'deployed' : (job.skipped ? 'skipped' : 'error'), commit: head.slice(0, 7), message: job.error ? String(job.error).slice(0, 200) : undefined });
    } catch (e) { out.push({ project, status: 'error', message: redactToken(String(e.stderr || e.message || e), tokenOf(meta.serverId, project, meta)).slice(0, 200) }); }
  }
  return out;
}
// ---- Move files (Deploy Phase 2b): between DockGate's folder and the place the project runs ----
const PM = require('../project-move');
/** Runs the docker CLI on this host for a move (the host-data copy container) - replaced in tests. */
router.moveDockerRun = (args) => execFileAsync('docker', args, { env: buildCliEnv('local', 'compose').env, maxBuffer: 4 * 1024 * 1024 });

// body { to: 'server' | 'dockgate', mirror? } -> { jobId }. This host: a project kept in DockGate's folder moves to
// STACKS_DIR/<name> (its bind mounts become real host folders). An SSH server: see Task 7 below.
router.post('/:project/move', async (req, res) => {
  try {
    const project = req.params.project;
    if (!validateProjectName(project)) return res.status(400).json({ error: 'Invalid project name' });
    const to = (req.body || {}).to;
    if (to !== 'server' && to !== 'dockgate') return res.status(400).json({ error: 'to must be "server" or "dockgate"' });
    if (projectBusy(project)) return res.status(409).json({ error: `A job for ${project} is running - wait for it to finish` });
    const dm = readDeployMeta(project), gm = readGitMeta(project);
    if (dm && dm.mode === 'remote') return startRemoteMove(req, res, { project, to, dm, gm });
    if (to !== 'server') return res.status(400).json({ error: `A project on this host moves to ${STACKS_DIR}; its files are not moved back into DockGate's folder (relative bind mounts would point at a folder the host does not see)` });
    const oldDir = managedDir(project);
    if (dm && dm.workingDir && path.resolve(dm.workingDir).startsWith(STACKS_DIR + path.sep)) return res.status(400).json({ error: `${project} is already in ${dm.workingDir}` });
    // the stack may run from a subfolder of DockGate's folder (a compose file in deploy/): the whole folder moves
    const wd = dm && dm.workingDir ? path.resolve(dm.workingDir) : oldDir;
    if (wd !== oldDir && !wd.startsWith(oldDir + path.sep)) return res.status(400).json({ error: `Only a project whose files are in DockGate's folder moves (this one runs from ${dm.workingDir})` });
    const sub = path.relative(oldDir, wd);
    if (gm && gm.plan && Array.isArray(gm.plan.stacks) && gm.plan.stacks.length > 1) return res.status(400).json({ error: 'A project deployed as several stacks does not move as a whole yet - deploy it again "On the server"' });
    const composeFile = (dm && dm.composeFile) || findComposeFile(wd);
    if (!composeFile || !fs.existsSync(path.join(wd, composeFile))) return res.status(400).json({ error: `No compose file in ${wd}` });
    const pl = await placeFor({ place: 'server' }, null, project); // STACKS_DIR mounted, folder free, not inside another project
    // a Git update (Sync, webhook, schedule) waits while the files move - it would write the old folder back
    const release = takeGitLock('local', project);
    gcDeployJobs();
    const job = { id: crypto.randomBytes(8).toString('hex'), project, kind: 'move files', status: 'running', phase: 'starting', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null,
      steps: ['stop', 'copy', 'data', 'down', 'records', 'up'].map(id => ({ id, label: { stop: 'Stop the project', copy: `Copy the files to ${pl.folder}`, data: 'Copy the data of its bind mounts on the host', down: 'Remove the old containers', records: 'Point DockGate at the new folder', up: 'Start it in the new folder' }[id], status: 'pending' })) };
    deployJobs.set(job.id, job);
    let running;
    try { running = Promise.resolve(dockerService.withServer('local', () => runLocalMove(job, { project, dm, gm, oldDir, newDir: pl.folder, sub, composeFile, reqIp: req.ip }))); }
    catch (e) { // the job could not even start (no Docker client): its lock and its "running" state go back
      release(); job.status = 'error'; job.phase = 'error'; job.error = e.message; job.finishedAt = Date.now(); throw e;
    }
    running.finally(release);
    res.json({ jobId: job.id, project, folder: pl.folder });
  } catch (err) { res.status(err.statusCode || 500).json(errorBody(err)); }
});

/**
 * The local move: stop -> copy the files -> copy the host data of its bind mounts -> down -> records -> up in the new
 * folder -> old files set aside. A failure before the records change removes the new folder and starts the old
 * project again; after it, the project already runs from the new folder's records and the old files stay in place.
 */
async function runLocalMove(job, { project, dm, gm, oldDir, newDir, sub = '', composeFile, reqIp }) {
  const stream = (c) => jobStream(job, c);
  // was: it was running (stopped, started again after); hasContainers: old containers to remove (running or stopped)
  let current = null, madeHere = false, recordsMoved = false, was = false, hasContainers = false;
  const step = (id) => { if (current) setStep(job, current, 'done'); current = id; setStep(job, id, 'running'); job.phase = id; };
  try {
    const state = await dockerService.getComposeProject(project).catch(() => ({}));
    was = (state.running || 0) > 0; hasContainers = (state.total || 0) > 0;
    step('stop');
    if (was) await execComposeAction(project, ['stop'], stream); else jobLog(job, 'Not running.');
    step('copy');
    fs.mkdirSync(path.dirname(newDir), { recursive: true });
    try { fs.mkdirSync(newDir); madeHere = true; } catch (e) { if (e.code !== 'EEXIST') throw e; assertLocalFolderFree(newDir); }
    PM.copyEntries(oldDir, newDir);
    jobLog(job, `Copied ${PM.movableEntries(oldDir).length} entr(ies) to ${newDir}`);
    step('data');
    try { await router.moveDockerRun(PM.hostDataCopyArgs(oldDir, newDir)); jobLog(job, 'Host data copied (existing files kept).'); }
    catch (e) {
      const msg = String(e.stderr || e.message || e);
      if (!/bind source path does not exist|no such file or directory/i.test(msg)) throw Object.assign(new Error(`Copying the host data failed: ${msg.trim()}`), { cause: e });
      jobLog(job, 'No host data for its bind mounts (the folder is not on the host).');
    }
    step('down');
    if (hasContainers) await execComposeAction(project, ['down'], stream);
    step('records');
    // createdFolder (Delete with files removes it) only when the stack runs from the folder itself - for a subfolder,
    // like a Phase 2a Git clone with its compose file in deploy/, the folder is kept on Delete
    const { createdFolder: _c, ...dmRest } = dm || {}; // eslint-disable-line no-unused-vars
    writeDeployMeta(project, { ...dmRest, mode: 'local', serverId: 'local', workingDir: sub ? path.join(newDir, sub) : newDir, composeFile, source: (dm && dm.source) || 'folder', ...(sub ? {} : { createdFolder: true }) });
    if (gm) writeManagedGitMeta(project, { localDir: newDir });
    recordsMoved = true;
    step('up');
    if (was) await execComposeAction(project, ['up', '-d'], stream); else jobLog(job, 'Was not running - start it with Up.');
    setStep(job, 'up', 'done'); current = null;
    const aside = PM.setAside(oldDir);
    jobLog(job, `\nThe old copy is kept in ${aside} until the project is deleted.\n✓ Done`);
    job.status = 'done'; job.phase = 'done'; job.result = { folder: newDir }; job.finishedAt = Date.now();
    logAction({ sourceIp: reqIp, resourceId: project, resourceType: 'compose', resourceName: project, action: 'move-files', details: { from: oldDir, to: newDir } });
  } catch (err) {
    if (current) setStep(job, current, 'failed');
    job.error = (err.stderr || err.message || 'move failed').toString(); jobLog(job, '✗ ' + job.error);
    if (!recordsMoved) {
      if (madeHere) { try { fs.rmSync(newDir, { recursive: true, force: true }); jobLog(job, `Removed ${newDir} again.`); } catch (e) { jobLog(job, `Could not remove ${newDir}: ${e.message}`); } }
      if (was) { try { await execComposeAction(project, ['up', '-d'], stream); jobLog(job, 'Started again from the old folder.'); } catch (e) { jobLog(job, `Could not start it again: ${e.message}`); } }
    } else jobLog(job, `DockGate now uses ${newDir}; the old files are still in ${oldDir}.`);
    job.status = 'error'; job.phase = 'error'; job.finishedAt = Date.now();
  }
}

// An SSH server project moving to DockGate brings at most this much (its data stays on the server anyway).
const MOVE_MAX_FILES = 5000, MOVE_MAX_BYTES = 200 * 1024 * 1024;
/** The files of a server folder: [{ rel, size, mode }] (find + stat over SSH) - replaced in tests. */
router.moveRemoteList = async (server, root) => {
  const r = await remoteCompose.execRemote(server, `cd ${remoteCompose.shq(root)} && find . -type f -exec stat -c '%s|%a|%n' {} +`);
  if (r.code !== 0) throw Object.assign(new Error(`Listing ${root} on the server failed: ${String(r.stderr || r.stdout).trim()}`), { statusCode: 502 });
  return String(r.stdout || '').split('\n').filter(Boolean).map(line => {
    const [size, mode, ...name] = line.split('|');
    return { rel: name.join('|').replace(/^\.\//, ''), size: Number(size) || 0, mode: parseInt(mode, 8) || 0o644 };
  });
};
/** Regular files under dir as [{ rel, abs, mode }] (symlinks left out), rel prefixed with `prefix`. */
function filesUnder(dir, prefix) {
  const out = [];
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, ent.name), r = `${rel}/${ent.name}`;
      if (ent.isDirectory()) walk(abs, r); else if (ent.isFile()) out.push({ rel: r, abs, mode: fs.statSync(abs).mode & 0o777 });
    }
  };
  walk(dir, prefix);
  return out;
}

/** Move files of a project on an SSH server: On the server -> In DockGate, or back. Answers { jobId } or an error. */
async function startRemoteMove(req, res, { project, to, dm, gm }) {
  const server = require('../db').stmts.getServer.get(dm.serverId);
  if (!server) return res.status(400).json({ error: `The server of ${project} ("${dm.serverId}") is not in DockGate any more` });
  if (gm && gm.plan && Array.isArray(gm.plan.stacks) && gm.plan.stacks.length > 1) return res.status(400).json({ error: 'A project deployed as several stacks does not move as a whole yet' });
  const mo = mirrorOf(project), choice = (req.body || {}).mirror;
  if (to === 'dockgate') {
    if (mo) return res.status(400).json({ error: `${project} is kept in DockGate already` });
    if (dm.source === 'adopt') return res.status(400).json({ error: 'An adopted project is the server\'s own folder - it stays there' });
    if (PM.movableEntries(managedDir(project)).length) return res.status(409).json({ error: `DockGate's folder of ${project} holds files already (${managedDir(project)})` });
  } else {
    if (!mo) return res.status(400).json({ error: `The files of ${project} are on the server already` });
    try { await mirrorPrecheck(project, choice); } catch (err) { return res.status(err.statusCode || 500).json(errorBody(err)); }
  }
  let release;
  try { release = takeGitLock(dm.serverId, project); } catch (err) { return res.status(err.statusCode || 409).json({ error: err.message }); } // no Git update while the files move
  gcDeployJobs();
  const labels = to === 'dockgate'
    ? { list: 'List the server folder', config: 'Find the data folders of its bind mounts', download: 'Copy the files into DockGate', records: 'Keep it in DockGate' }
    : { copy: 'Copy DockGate\'s files to the server', git: 'Copy .git to the server', records: 'Keep it on the server', aside: 'Set DockGate\'s copy aside' };
  const job = { id: crypto.randomBytes(8).toString('hex'), project, kind: 'move files', status: 'running', phase: 'starting', log: '', error: null, result: null, startedAt: Date.now(), finishedAt: null,
    steps: Object.entries(labels).map(([id, label]) => ({ id, label, status: 'pending' })) };
  deployJobs.set(job.id, job);
  (to === 'dockgate' ? runServerToDockGate : runDockGateToServer)(job, { project, server, dm, gm, mo, choice, reqIp: req.ip }).finally(release);
  res.json({ jobId: job.id, project });
}

/** Job steps of a move: one running at a time, the failed one marked. */
function moveSteps(job) {
  let current = null;
  return {
    step(id) { if (current) setStep(job, current, 'done'); current = id; setStep(job, id, 'running'); job.phase = id; },
    done() { if (current) setStep(job, current, 'done'); current = null; job.status = 'done'; job.phase = 'done'; job.finishedAt = Date.now(); jobLog(job, '✓ Done'); },
    fail(err) { if (current) setStep(job, current, 'failed'); job.error = (err.stderr || err.message || 'move failed').toString(); jobLog(job, '✗ ' + job.error); job.status = 'error'; job.phase = 'error'; job.finishedAt = Date.now(); },
  };
}

/**
 * On the server -> In DockGate: the server folder's files come into DockGate's folder (.git included), except the
 * folders its bind mounts use (data stays on the server, never in the manifest). Nothing restarts: the server copy is
 * the same. A failure before the records change removes what came down.
 */
async function runServerToDockGate(job, { project, server, dm, gm, reqIp }) {
  // the folder that moves: the repository root of a Git deploy (its stack may run in a subfolder - dm.remotePath
  // stays that stack's folder), else the stack's folder
  const cwd = String(dm.remotePath).replace(/\/+$/, '');
  const gitRoot = gm && gm.remotePath ? String(gm.remotePath).replace(/\/+$/, '') : '';
  const root = gitRoot && (cwd === gitRoot || cwd.startsWith(gitRoot + '/')) ? gitRoot : cwd;
  const s = moveSteps(job), dir = managedDir(project);
  let recorded = false;
  try {
    s.step('list');
    const files = await router.moveRemoteList(server, root);
    // a checkout DockGate keeps no Git record of (Connect to Git) is used by Git on the server - it stays there
    if (!gm && files.some(f => f.rel.startsWith('.git/'))) throw Object.assign(new Error('The server folder is a Git checkout DockGate does not keep in its records (connected with Connect to Git) - its Git runs on the server, so the files stay there'), { statusCode: 400 });
    s.step('config');
    const out = await remoteCompose.runComposeInRemoteDir(server, cwd, project, ['-f', dm.composeFile || 'docker-compose.yml', 'config', '--format', 'json']);
    const live = PM.bindSourcesUnder(out, root);
    if (live.rootMounted) throw Object.assign(new Error('Its whole folder is mounted writable into a container - its files are live data there, so they stay on the server'), { statusCode: 400 });
    // writable bind mounts (folders and single files) hold what the containers write: never copied, never in the manifest
    const isData = (rel) => live.data.some(d => rel === d || rel.startsWith(d + '/'));
    if (live.data.length) jobLog(job, `Stays on the server (written by its containers): ${live.data.join(', ')}`);
    const take = files.filter(f => !isData(f.rel) && !/^\.dockgate-/.test(f.rel));
    const bytes = take.reduce((n, f) => n + f.size, 0);
    if (take.length > MOVE_MAX_FILES || bytes > MOVE_MAX_BYTES) {
      const byTop = {};
      for (const f of take) { const t = f.rel.split('/')[0]; byTop[t] = (byTop[t] || 0) + f.size; }
      const big = Object.entries(byTop).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, b]) => `${n} (${Math.round(b / 1048576)} MB)`).join(', ');
      throw Object.assign(new Error(`Too much to keep in DockGate: ${take.length} files, ${Math.round(bytes / 1048576)} MB (at most ${MOVE_MAX_FILES} files / ${MOVE_MAX_BYTES / 1048576} MB). Biggest: ${big}. Data belongs in a bind-mount folder or a volume.`), { statusCode: 400 });
    }
    take.forEach(f => Mirror.assertSafeRel(f.rel));
    s.step('download');
    const items = take.map(f => ({ rel: f.rel, abs: path.join(dir, f.rel), mode: f.mode }));
    const adapter = router.mirrorAdapterFor(server, root);
    if (adapter.getAll) await adapter.getAll(items); else for (const i of items) await adapter.get(i.rel, i.abs);
    for (const i of items) fs.chmodSync(i.abs, i.mode || 0o644);
    jobLog(job, `${items.length} file(s), ${Math.round(bytes / 1024)} KB copied into ${dir}`);
    s.step('records');
    Mirror.writeManifest(dir, Object.fromEntries([...Mirror.localFiles(dir)].map(([rel, f]) => [rel, f.sha]))); // the same as the server's: no drift
    writeDeployMeta(project, { ...dm, primary: 'dockgate', localDir: dir, mirrorRoot: root });
    if (gm) writeManagedGitMeta(project, { primary: 'dockgate', localDir: dir });
    recorded = true;
    s.done();
    logAction({ sourceIp: reqIp, server: server.id, resourceId: project, resourceType: 'compose', resourceName: project, action: 'move-files', details: { to: 'dockgate', files: items.length } });
  } catch (err) {
    s.fail(err);
    if (!recorded) { for (const n of PM.movableEntries(dir)) { try { fs.rmSync(path.join(dir, n), { recursive: true, force: true }); } catch (e) { jobLog(job, `Could not remove ${n}: ${e.message}`); } } }
  }
}

/**
 * In DockGate -> On the server: DockGate's files are copied (the request's drift choice), then .git, the records point
 * at the server folder (Git runs there from now on) and DockGate's copy is set aside. Nothing restarts.
 */
async function runDockGateToServer(job, { project, server, dm, gm, mo, choice, reqIp }) {
  const s = moveSteps(job), dir = mo.localDir, root = mo.mirrorRoot;
  try {
    s.step('copy');
    await pushMirror({ server, localDir: dir, mirrorRoot: root }, { choice, onData: (c) => jobStream(job, c) });
    s.step('git');
    if (fs.existsSync(path.join(dir, '.git'))) {
      const rm = await remoteCompose.execRemote(server, `rm -rf ${remoteCompose.shq(root + '/.git')}`);
      if (rm.code !== 0) throw new Error(`Removing an old ${root}/.git failed: ${String(rm.stderr || rm.stdout).trim()}`);
      const items = filesUnder(path.join(dir, '.git'), '.git');
      const adapter = router.mirrorAdapterFor(server, root);
      if (adapter.putAll) await adapter.putAll(items); else for (const i of items) await adapter.put(i.rel, i.abs, i.mode);
      jobLog(job, `.git copied (${items.length} files)`);
      // the checkout on the server is the project's own folder: no access token in its .git/config, the key for pulls
      if (gm && gm.token && gm.repoUrl) await remoteCompose.runGitOnRemote(server, null, root, ['remote', 'set-url', 'origin', gm.repoUrl]);
      if (gm && gm.keyId) await persistSshConfigForRepo(server, root, gm.keyId);
    } else jobLog(job, 'Not a Git checkout.');
    s.step('records');
    const { primary, localDir, mirrorRoot, ...rest } = dm; // eslint-disable-line no-unused-vars
    // remotePath stays the stack's folder (a subfolder of the repository for a compose file in deploy/); Git's record has the root
    writeDeployMeta(project, { ...rest, mode: 'remote', serverId: server.id, remotePath: rest.remotePath || root });
    if (gm) { const { primary: p2, localDir: l2, ...g } = gm; fs.writeFileSync(gitMetaPath(project), JSON.stringify({ ...g, deployMode: 'remote', remotePath: root, serverId: server.id }, null, 2), { mode: 0o600 }); } // eslint-disable-line no-unused-vars
    fs.rmSync(path.join(dir, Mirror.MANIFEST), { force: true });
    s.step('aside');
    const aside = PM.setAside(dir);
    jobLog(job, `DockGate's copy is kept in ${aside} until the project is deleted.`);
    s.done();
    logAction({ sourceIp: reqIp, server: server.id, resourceId: project, resourceType: 'compose', resourceName: project, action: 'move-files', details: { to: 'server' } });
  } catch (err) { s.fail(err); }
}

router.scheduledGitSync = scheduledGitSync;
router.migrateGitTokens = migrateGitTokens;

/**
 * The saved files of a deploy: encrypted since Phase 4 (an older plain row is read as it is - decrypt passes it).
 * Files saved under another master key can not be read: 409 that says so.
 */
function historyFiles(value) {
  let text;
  try { text = require('../auth/secrets').decrypt(value, { strict: true }); }
  catch (e) { throw httpErr(409, 'The saved files of this deploy can not be read - they were encrypted with another master key (data/.master.key or DG_MASTER_KEY changed)'); }
  return JSON.parse(text);
}

/**
 * At start: deploy history rows saved before Phase 4 hold their files (.env included) in plain text - encrypted in
 * place, once, after a copy of the database (no copy -> nothing is changed). Returns how many rows were encrypted.
 */
function encryptDeployHistory() {
  const { db, backupDatabase } = require('../db');
  const { encrypt, isEncrypted } = require('../auth/secrets');
  const rows = db.prepare("SELECT id, files FROM compose_deploys WHERE files IS NOT NULL AND files NOT LIKE 'enc:v1:%'").all().filter(r => !isEncrypted(r.files));
  if (!rows.length) return 0;
  if (!backupDatabase('docker-panel-before-history-encryption.db', 'before the deploy history is encrypted')) return 0; // nothing changed without a copy
  const put = db.prepare('UPDATE compose_deploys SET files = ? WHERE id = ?');
  db.transaction(() => { for (const r of rows) put.run(encrypt(r.files), r.id); })();
  // the plain text must not stay in free pages or the WAL (Phase 4 review I6): the database is written anew, once
  try { db.exec('VACUUM'); db.pragma('wal_checkpoint(TRUNCATE)'); }
  catch (e) { console.warn('[deploy-history]', `the database was not compacted - older plain text may stay in its free pages until it is: ${e.message}`); }
  console.log('[deploy-history]', `${rows.length} saved deploy(s) encrypted. The copy made before, data/backups/docker-panel-before-history-encryption.db, still holds them in plain text - delete it once this version runs well`);
  return rows.length;
}
router.encryptDeployHistory = encryptDeployHistory;

/**
 * Once per database (second review I-d, minor 13): a database whose history was encrypted by 2.93.118 / 119 (no
 * compaction then) is compacted, so the older plain text leaves its free pages and the WAL; older rows get the keyed
 * files hash. Remembered in settings. Returns true when it ran.
 */
function historyCleanupOnce() {
  const { db, stmts } = require('../db');
  const KEY = 'deploy_history_cleanup_v1';
  if (stmts.getSetting.get(KEY)) return false;
  const S = require('../auth/secrets');
  const put = db.prepare('UPDATE compose_deploys SET files_hash = ? WHERE id = ?');
  db.transaction(() => {
    for (const r of db.prepare('SELECT id, files FROM compose_deploys WHERE files IS NOT NULL').all()) {
      let text = null; try { text = S.decrypt(r.files, { strict: true }); } catch (e) { continue; } // another master key: left as it is
      put.run(S.fingerprint(text).slice(0, 16), r.id);
    }
  })();
  try { db.exec('VACUUM'); db.pragma('wal_checkpoint(TRUNCATE)'); }
  catch (e) { console.warn('[deploy-history]', `the database was not compacted (${e.message}) - tried again at the next start`); return false; }
  stmts.setSetting.run(KEY, String(Date.now()));
  const old = path.join(path.dirname(COMPOSE_DIR), 'backups', 'docker-panel-before-history-encryption.db');
  if (fs.existsSync(old)) console.log('[deploy-history]', `${old} still holds the deploy history from before it was encrypted, in plain text - delete it once this version runs well`);
  return true;
}
router.historyCleanupOnce = historyCleanupOnce;
try { encryptDeployHistory(); } catch (e) { console.warn('[deploy-history]', e.message); }
try { historyCleanupOnce(); } catch (e) { console.warn('[deploy-history]', e.message); }
// at start: folders recorded doubled by versions before 2.93.64 (remote stacks of a plan) are repaired, a copy first
try { require('./compose-shared').repairDoubledRecordPaths(); } catch (e) { console.warn('[records]', e.message); }
// at start: tokens still in older records move to git-access (Phase 4); a failure is logged, the app goes on
try { migrateGitTokens(); } catch (e) { console.warn('[git-tokens]', e.message); }
router.placeFor = placeFor;

// Image updates of compose services run compose through the same file resolution.
require('../image-update-runner').setComposeExec(execComposeAction, recordDeploy);
module.exports = router;
module.exports.composeHelpers = { resolveComposeFiles: (p) => resolveComposeFiles(p), runResolved: (...a) => runResolved(...a), validateProjectName: (p) => validateProjectName(p), recordDeploy: (o) => recordDeploy(o), busy: (p) => [...deployJobs.values()].some(j => j.project === p && j.status === 'running') };
