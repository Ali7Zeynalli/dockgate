'use strict';
/**
 * Deploy Phase 2c-1: the `projects` table follows DockGate's JSON records (COMPOSE_DIR/<name>/.dockgate-deploy.json and
 * .dockgate-git.json - still the source of truth): one row per project and server, so the projects list can show every
 * server's projects. refresh() upserts a row per record and drops the rows of projects whose records are gone.
 */
const fs = require('fs');
const path = require('path');
const { stmts } = require('./db');
const { COMPOSE_DIR, STACKS_DIR, validateProjectName, managedDir, readDeployMeta, mirrorOf } = require('./routes/compose-shared');

const noCredentials = (url) => String(url || '').replace(/\/\/[^@/]+@/, '//');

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
  const inStacks = !remote && path.resolve(folder).startsWith(STACKS_DIR + path.sep);
  return {
    server_id: serverId, name, mode: remote ? 'remote' : 'local', folder,
    place: mo ? 'dockgate' : (remote || inStacks ? 'server' : 'dockgate'),
    local_dir: mo ? mo.localDir : null, mirror_root: mo ? mo.mirrorRoot : null,
    compose_file: (dm && dm.composeFile) || (gm && gm.composeFile) || null,
    source: (dm && dm.source) || (gm ? 'git' : null),
    repo_url: gm && gm.repoUrl ? noCredentials(gm.repoUrl) : null,
    branch: (gm && gm.branch) || null,
    deployed_commit: (gm && gm.deployedCommit) || null,
    updated_at: Date.now(),
  };
}

/** Bring the table in line with the records on disk. Returns the rows. */
function refresh() {
  const seen = new Set();
  let names = [];
  try { names = fs.readdirSync(COMPOSE_DIR); } catch (e) { names = []; } // no compose folder yet: no projects
  for (const name of names) {
    if (!validateProjectName(name)) continue;
    const row = rowFor(name);
    if (!row) continue;
    stmts.upsertProject.run(row);
    seen.add(`${row.server_id}\n${name}`);
  }
  for (const r of stmts.listProjects.all()) if (!seen.has(`${r.server_id}\n${r.name}`)) stmts.deleteProjectRow.run(r.server_id, r.name);
  return stmts.listProjects.all();
}

module.exports = { refresh, rowFor };
