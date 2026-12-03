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

/**
 * docker CLI arguments that merge the host's data of the old folder into the new one: files the new folder has already
 * (DockGate's copy) are excluded from the tar, folders are merged with their owner and mode (a postgres data folder
 * stays the postgres user's), DockGate's records are removed. Not `cp -a -n`: busybox skips a whole folder that exists
 * in the target, so data/ with a .gitkeep from the repository would have been left behind.
 */
function hostDataCopyArgs(oldDir, newDir) {
  return ['run', '--rm', '--mount', `type=bind,source=${oldDir},target=/from,readonly`,
    '--mount', `type=bind,source=${newDir},target=/to`, 'alpine', 'sh', '-c',
    'cd /to && find . ! -type d > /tmp/skip && tar -C /from -X /tmp/skip -cf - . | tar -C /to -xpf - && rm -rf /to/.dockgate-*'];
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

/**
 * The live data of a project folder by its compose config (`compose config --format json`, warnings before the JSON
 * allowed): { data, rootMounted }. data = the writable bind-mount sources inside `root`, relative to it, sorted -
 * folders and single files alike (an acme.json or app.db a container writes); a read-only mount is config and not
 * listed. rootMounted = the whole folder is mounted writable (its files are what a container writes).
 * Throws 400 when the config can not be read (a move must not guess which files hold data).
 */
function bindSourcesUnder(configJson, root) {
  let cfg = configJson;
  if (typeof cfg === 'string') {
    const s = cfg.indexOf('{'), e = cfg.lastIndexOf('}');
    try { cfg = JSON.parse(cfg.slice(s, e + 1)); } catch (err) { throw Object.assign(new Error('The compose config of the project could not be read - fix the compose file first'), { statusCode: 400, cause: err }); }
  }
  const base = String(root).replace(/\/+$/, '');
  const out = new Set();
  let rootMounted = false;
  for (const svc of Object.values((cfg && cfg.services) || {})) {
    for (const v of (svc && svc.volumes) || []) {
      if (!v || v.type !== 'bind' || typeof v.source !== 'string' || v.read_only) continue;
      const src = v.source.replace(/\/+$/, '');
      if (src === base) rootMounted = true;
      else if (src.startsWith(base + '/')) out.add(src.slice(base.length + 1));
    }
  }
  return { data: [...out].sort(), rootMounted };
}

module.exports = { hostDataCopyArgs, movableEntries, copyEntries, setAside, bindSourcesUnder };
