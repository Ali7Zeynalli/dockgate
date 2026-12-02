'use strict';
/**
 * Deploy Phase 2b: Move files - helpers for moving a project's files between DockGate's folder and the place it runs.
 * A local project kept in DockGate's data folder had its relative bind mounts (./data) resolved by the host's Docker
 * against DockGate's *container* path, so the data of those mounts sits in that same path on the host. Moving the
 * project to STACKS_DIR copies the files from DockGate and that host data with a throwaway container.
 */
const fs = require('fs');
const path = require('path');

const RECORD = /^\.dockgate-/; // DockGate's own records and moved-aside folders stay where they are

/** docker CLI arguments that copy the host's data of the old folder into the new one (never overwriting, records left out). */
function hostDataCopyArgs(oldDir, newDir) {
  return ['run', '--rm', '--mount', `type=bind,source=${oldDir},target=/from,readonly`,
    '--mount', `type=bind,source=${newDir},target=/to`, 'alpine', 'sh', '-c', 'cp -a -n /from/. /to/ && rm -rf /to/.dockgate-*'];
}

/** The entries of a project folder that move: all but DockGate's top-level records and moved-aside folders. */
function movableEntries(dir) {
  return fs.readdirSync(dir).filter(n => !RECORD.test(n));
}

/** Copy the movable entries of fromDir into toDir (.git and modes included, symlinks as they are). */
function copyEntries(fromDir, toDir) {
  for (const name of movableEntries(fromDir)) {
    fs.cpSync(path.join(fromDir, name), path.join(toDir, name), { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
  }
}

/** Move the movable entries of dir into dir/.dockgate-moved-<stamp>/ (kept until the project is deleted). Returns that folder. */
function setAside(dir, stamp = Date.now()) {
  const aside = path.join(dir, `.dockgate-moved-${stamp}`);
  fs.mkdirSync(aside);
  for (const name of movableEntries(dir)) fs.renameSync(path.join(dir, name), path.join(aside, name));
  return aside;
}

module.exports = { hostDataCopyArgs, movableEntries, copyEntries, setAside };
