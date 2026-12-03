'use strict';
/**
 * Deploy Phase 2c-1: the `projects` table follows DockGate's JSON records (COMPOSE_DIR/<name>/.dockgate-deploy.json and
 * .dockgate-git.json - still the source of truth): one row per project and server, so the projects list can show every
 * server's projects. refresh() upserts a row per record and drops the rows of projects whose records are gone.
 */
const fs = require('fs');
const path = require('path');
const { db, stmts } = require('./db');
const { COMPOSE_DIR, validateProjectName, managedDir, readDeployMeta, mirrorOf, filesLiveOf } = require('./routes/compose-shared');

// no user:password@ and no query (?private_token=...) - a repository URL needs neither
const noCredentials = (url) => String(url || '').replace(/\/\/[^@/]+@/, '//').replace(/[?#].*$/, '');

function readGitRecord(name) {
  try { return JSON.parse(fs.readFileSync(path.join(managedDir(name), '.dockgate-git.json'), 'utf8')); }
  catch (e) { return null; } // no Git record: a project without Git
}

/** The row of a project from its records, or null (no record, or an old remote record that does not name its server). */
function rowFor(name) {
  const dm = readDeployMeta(name), gm = readGitRecord(name);
  if (!dm && !gm) return null;
  const remote = (dm && dm.mode === 'remote') || (gm && gm.deployMode === 'remote');
  const serverId = (dm && dm.serverId) || (gm && gm.serverId) || (remote ? '' : 'local');
  if (!serverId) return null;
  const mo = mirrorOf(name);
  const folder = remote
    ? String((dm && dm.remotePath) || (gm && gm.remotePath) || '')
    : String((dm && dm.workingDir) || (gm && gm.localDir) || managedDir(name));
  const fl = filesLiveOf(name); // the same words as the project's own server shows (server / dockgate / other)
  return {
    server_id: serverId, name, mode: remote ? 'remote' : 'local', folder,
    place: (fl && fl.place) || (remote ? 'server' : 'dockgate'),
    local_dir: mo ? mo.localDir : null, mirror_root: mo ? mo.mirrorRoot : null,
    compose_file: (dm && dm.composeFile) || (gm && gm.composeFile) || null,
    source: (dm && dm.source) || (gm ? 'git' : null),
    repo_url: gm && gm.repoUrl ? noCredentials(gm.repoUrl) : null,
    branch: (gm && gm.branch) || null,
    deployed_commit: (gm && gm.deployedCommit) || null,
    updated_at: Date.now(),
  };
}

const FIELDS = ['mode', 'folder', 'place', 'local_dir', 'mirror_root', 'compose_file', 'source', 'repo_url', 'branch', 'deployed_commit'];

/**
 * Bring the table in line with the records on disk, in one transaction; a row whose record did not change is not
 * written (the list asks every 15 s). Returns the rows.
 */
function refresh() {
  let names = [];
  try { names = fs.readdirSync(COMPOSE_DIR); } catch (e) { names = []; } // no compose folder yet: no projects
  const have = new Map(stmts.listProjects.all().map(r => [`${r.server_id}\n${r.name}`, r]));
  db.transaction(() => {
    const seen = new Set();
    for (const name of names) {
      if (!validateProjectName(name)) continue;
      const row = rowFor(name);
      if (!row) continue;
      const key = `${row.server_id}\n${name}`;
      seen.add(key);
      const old = have.get(key);
      if (!old || FIELDS.some(f => (old[f] == null ? null : old[f]) !== (row[f] == null ? null : row[f]))) stmts.upsertProject.run(row);
    }
    for (const [key, r] of have) if (!seen.has(key)) stmts.deleteProjectRow.run(r.server_id, r.name);
  })();
  return stmts.listProjects.all();
}

module.exports = { refresh, rowFor };
