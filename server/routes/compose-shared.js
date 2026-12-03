// Shared helpers for the compose routes (compose.js, compose-files.js): where DockGate keeps managed
// projects, safe path handling, and the pointer file of a project deployed to a remote server.
const fs = require('fs');
const path = require('path');
const dockerService = require('../docker');
const remoteCompose = require('../remote-compose');

// Respects DATA_DIR (same as db.js) so tests/custom deploys use an isolated location.
const COMPOSE_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'compose');

// Validate compose project name - only safe characters (also prevents path traversal in COMPOSE_DIR)
function validateProjectName(name) {
  return /^[a-zA-Z0-9_-]+$/.test(name);
}

// Absolute path to a managed project's directory (project name already validated by caller)
function managedDir(project) {
  return path.join(COMPOSE_DIR, project);
}

// "On the server" for DockGate's own host: a host folder mounted into DockGate's container AT THE SAME PATH
// (docker-compose.yml: /opt/stacks:/opt/stacks). Compose resolves ./data with DockGate's path and the host daemon
// mounts that path on the host, so it has to be the same folder on both sides (Deploy Phase 2a).
const STACKS_DIR = path.resolve(process.env.STACKS_DIR || '/opt/stacks');
/** Is the stacks folder there and writable inside DockGate's container? */
function stacksAvailable() {
  try { if (!fs.statSync(STACKS_DIR).isDirectory()) return false; fs.accessSync(STACKS_DIR, fs.constants.W_OK); return true; }
  catch (e) { return false; }
}
const localStacksFolder = (project) => path.join(STACKS_DIR, project);

// Sanitize an uploaded relative file path: drop leading slashes and any "../" so it can't escape the dir.
function safeRelPath(p) {
  const norm = path.normalize(String(p || '')).replace(/^([/\\]|\.\.([/\\]|$))+/, '');
  if (norm === '.' || norm.includes('..')) return '';
  return norm;
}

// Standard compose filenames docker compose auto-detects.
const COMPOSE_FILENAMES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];

// The managed project's compose file - ANY of the standard names (.yml AND .yaml). A folder/git deploy
// may bring docker-compose.yaml, so nothing may hardcode docker-compose.yml.
function findComposeFile(dir) {
  return COMPOSE_FILENAMES.find(n => fs.existsSync(path.join(dir, n))) || null;
}

// Find ALL compose files in a staged tree (recursive, NAME-AGNOSTIC): any *.yml/*.yaml whose top level
// declares `services:`. Catches docker-compose.app.yml, stack.yml, infra/*.yml, etc. - not just the 4
// standard names. Returns POSIX-relative paths, shallowest first. Skips obvious junk dirs.
function findComposeFiles(dir) {
  const out = [];
  const SKIP = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.dockgate']);
  const walk = (cur, rel) => {
    let entries; try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(path.join(cur, e.name), r); continue; }
      if (!/\.ya?ml$/i.test(e.name)) continue;
      try { if (/^services:/m.test(fs.readFileSync(path.join(cur, e.name), 'utf8').slice(0, 65536))) out.push(r); } catch (e2) { }
      if (out.length >= 50) return; // sanity cap
    }
  };
  walk(dir, '');
  out.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  return out;
}

// Local pointer for a REMOTE-deployed project: the files live on the remote, but DockGate remembers
// which server + folder so it can drive up/down/rebuild even when the project is fully down (no labels).
function deployMetaPath(project) { return path.join(managedDir(project), '.dockgate-deploy.json'); }
function readDeployMeta(project) {
  let m;
  try { m = JSON.parse(fs.readFileSync(deployMetaPath(project), 'utf8')); } catch (e) { return null; }
  // a folder recorded doubled by versions before 2.93.64 is used repaired (repairDoubledRecordPaths fixes the file)
  if (m && m.remotePath) m.remotePath = undoubledPath(m.remotePath);
  if (m && m.workingDir) m.workingDir = undoubledPath(m.workingDir);
  return m;
}

/**
 * A path that holds its own beginning (2 folders or more) twice in a row is the inner one:
 * /home/deploy/app/home/deploy/app/infra -> /home/deploy/app/infra. Versions before 2.93.64 recorded the folder of a
 * remote plan stack like that (the clone folder + the absolute path of its compose folder). Other paths are returned
 * as they are - one folder repeated (/opt/opt) is a real name.
 */
function undoubledPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) return p;
  const parts = p.split('/').filter(Boolean);
  for (let k = 2; k * 2 <= parts.length; k++) {
    if (parts.slice(0, k).join('/') === parts.slice(k, 2 * k).join('/')) return '/' + parts.slice(k).join('/');
  }
  return p;
}

/**
 * Once at start: records whose folder was written doubled are written again with the repaired one; the old record is
 * copied first to data/backups/records-before-path-repair-<time>/<project>.json. Returns how many were repaired.
 */
function repairDoubledRecordPaths() {
  let names = [], n = 0, copies = null;
  try { names = fs.readdirSync(COMPOSE_DIR); } catch (e) { return 0; } // no projects yet
  for (const name of names) {
    if (!validateProjectName(name)) continue;
    let raw;
    try { raw = JSON.parse(fs.readFileSync(deployMetaPath(name), 'utf8')); } catch (e) { continue; } // no record
    const fixed = { ...raw };
    if (raw.remotePath) fixed.remotePath = undoubledPath(raw.remotePath);
    if (raw.workingDir) fixed.workingDir = undoubledPath(raw.workingDir);
    if (fixed.remotePath === raw.remotePath && fixed.workingDir === raw.workingDir) continue;
    try {
      if (!copies) { copies = path.join(path.dirname(COMPOSE_DIR), 'backups', `records-before-path-repair-${Date.now()}`); fs.mkdirSync(copies, { recursive: true, mode: 0o700 }); }
      fs.writeFileSync(path.join(copies, `${name}.json`), JSON.stringify(raw, null, 2), { mode: 0o600 });
      writeDeployMeta(name, fixed);
      n++;
      console.log('[records]', `${name}: folder ${raw.remotePath || raw.workingDir} -> ${fixed.remotePath || fixed.workingDir} (the old record is in ${copies})`);
    } catch (e) { console.warn('[records]', `${name}: the doubled folder was not repaired (${e.message})`); }
  }
  return n;
}

// If the project lives on the active remote host (folder-deployed), return its SFTP context; else null.
// Used to make the Files browser read/write the REMOTE folder instead of DockGate's local pointer dir.
function remoteProjectCtx(project) {
  const meta = readDeployMeta(project);
  if (!meta || meta.mode !== 'remote' || meta.serverId !== dockerService.getActiveServerId()) return null;
  if (mirrorOf(project)) return null; // kept in DockGate: its files are edited there (projectFilesDir), the server has a copy
  const server = remoteCompose.getActiveRemoteServer();
  if (!server) return null;
  return { server, remotePath: meta.remotePath, composeFile: meta.composeFile };
}
// Build a safe absolute remote path under the project's remote folder (traversal guard).
function safeRemoteProjectPath(remotePath, relPath) {
  const rel = safeRelPath(relPath);
  if (!rel || isProtectedProjectFile(rel)) return null;
  return remotePath.replace(/\/$/, '') + '/' + rel;
}
/**
 * A project on an SSH server whose primary copy is kept in DockGate and copied to the server before each deploy
 * (Deploy Phase 2b): { serverId, localDir, mirrorRoot }, or null. localDir must be inside DockGate's compose folder.
 */
function mirrorOf(project) {
  const m = readDeployMeta(project);
  if (!m || m.mode !== 'remote' || m.primary !== 'dockgate' || !m.localDir || !m.mirrorRoot) return null;
  const localDir = path.resolve(m.localDir);
  if (!localDir.startsWith(COMPOSE_DIR + path.sep)) return null;
  return { serverId: m.serverId, localDir, mirrorRoot: String(m.mirrorRoot) };
}

/**
 * Where a project's files live, for the project page (Deploy Phase 2b): { place: 'server' | 'dockgate' | 'other',
 * remote, folder, serverFolder?, move } - move: where Move files can take them ('server' / 'dockgate'), or null.
 * null for a project DockGate does not keep (no record, no compose file in its folder).
 */
function filesLiveOf(project) {
  const dm = readDeployMeta(project);
  const mo = mirrorOf(project);
  if (mo) return { place: 'dockgate', remote: true, folder: mo.localDir, serverFolder: mo.mirrorRoot, move: 'server' };
  if (dm && dm.mode === 'remote') return { place: 'server', remote: true, folder: dm.remotePath, move: dm.source === 'adopt' ? null : 'dockgate' };
  const mDir = managedDir(project);
  const wd = dm && dm.workingDir ? path.resolve(dm.workingDir) : '';
  if (wd && wd.startsWith(STACKS_DIR + path.sep)) return { place: 'server', remote: false, folder: wd, move: null };
  if (wd && wd !== mDir && !wd.startsWith(mDir + path.sep)) return { place: 'other', remote: false, folder: wd, move: null };
  if (!findComposeFile(wd || mDir)) return null; // a stack in a subfolder of DockGate's folder moves too
  return { place: 'dockgate', remote: false, folder: mDir, move: 'server' };
}

function writeDeployMeta(project, meta) {
  const d = managedDir(project);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(deployMetaPath(project), JSON.stringify(meta, null, 2), { mode: 0o600 });
}

// Files that must never be read/written/deleted via the file API (token leak / git internals).
function isProtectedProjectFile(rel) {
  return rel === '.dockgate-git.json' || rel === '.dockgate-deploy.json' || rel === '.dockgate-mirror.json' || rel === '.git' || rel.startsWith('.git/');
}

// Resolve a project-relative path to an absolute path INSIDE the managed dir, or null if it escapes
// (traversal or symlink). Used for read/write/delete of individual project files.
/**
 * The folder a local project's files are in: its folder in STACKS_DIR when it lives "On the server" (Deploy Phase 2a),
 * else DockGate's managed folder. Only a recorded workingDir INSIDE STACKS_DIR is used - never an arbitrary path.
 */
function projectFilesDir(project) {
  const mirror = mirrorOf(project);
  if (mirror) return mirror.localDir;
  const meta = readDeployMeta(project);
  if (meta && meta.mode === 'local' && meta.workingDir) {
    const wd = path.resolve(meta.workingDir);
    if (wd.startsWith(STACKS_DIR + path.sep)) return wd;
  }
  return managedDir(project);
}

function safeProjectFile(project, relPath) {
  const dir = projectFilesDir(project);
  const rel = safeRelPath(relPath);
  if (!rel || isProtectedProjectFile(rel)) return null;
  const abs = path.join(dir, rel);
  if (abs !== dir && !abs.startsWith(dir + path.sep)) return null;
  try { // symlink-escape guard (only meaningful for existing paths)
    const realDir = fs.realpathSync(dir);
    const real = fs.realpathSync(abs);
    if (real !== realDir && !real.startsWith(realDir + path.sep)) return null;
  } catch (e) { /* path may not exist yet (new file) - prefix check above already guards */ }
  return abs;
}

// Treat a file as binary (non-editable) if it's large or contains a NUL byte in its head.
function isBinaryFile(abs, size) {
  if (size > 2 * 1024 * 1024) return true;
  try {
    const fd = fs.openSync(abs, 'r');
    const n = Math.min(size, 8000);
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, 0);
    fs.closeSync(fd);
    return buf.includes(0);
  } catch (e) { return false; }
}


module.exports = {
  COMPOSE_DIR, COMPOSE_FILENAMES, validateProjectName, managedDir, safeRelPath, STACKS_DIR, stacksAvailable, localStacksFolder, projectFilesDir, findComposeFile, findComposeFiles,
  deployMetaPath, readDeployMeta, writeDeployMeta, undoubledPath, repairDoubledRecordPaths, remoteProjectCtx, safeRemoteProjectPath, mirrorOf, filesLiveOf,
  isProtectedProjectFile, safeProjectFile, isBinaryFile,
};
