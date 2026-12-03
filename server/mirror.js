'use strict';
/**
 * Deploy Phase 2b: a project kept "In DockGate" for an SSH server. DockGate's folder is the primary copy; before
 * every deploy its files are pushed to the server folder. Three hash sets decide what happens to each file:
 * DockGate's files now, the files DockGate pushed last time (the manifest), and the server's files now.
 * A file the server changed by hand since the last push is a drift - never overwritten without a choice; files the
 * server made itself (data, a .env created there) are never in the manifest and never touched.
 * The server side goes through an adapter: { hashes(rels), put(rel, abs, mode), get(rel, abs), remove(rels), writeText(rel, text) }.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MANIFEST = '.dockgate-mirror.json';
const COMMIT_FILE = '.dockgate-commit';
const RECORD = /^\.dockgate-/; // DockGate's own top-level records (deploy / git / mirror records, moved-aside folders)

const httpError = (message, statusCode, extra = {}) => Object.assign(new Error(message), { statusCode }, extra);
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/**
 * What the mirror compares for a file: its content hash, plus ":x" when it is executable - a `chmod +x` alone is a
 * change to copy (an entrypoint.sh without it fails with "permission denied"). The SSH side answers the same form.
 */
const fileKey = (file) => sha256(file) + ((fs.statSync(file).mode & 0o111) ? ':x' : '');

/** A relative path the mirror may write: no absolute path, no "..", no newline / backslash (the SSH listing can not carry them). */
function assertSafeRel(rel) {
  const s = String(rel);
  if (!s || s.startsWith('/') || s.split('/').some(p => p === '..' || p === '') || /[\n\r\\]/.test(s)) {
    throw httpError(`The file name "${s.replace(/[\n\r]/g, '\\n')}" can not be copied to the server (a newline, a backslash or "..")`, 400);
  }
  return s;
}

/**
 * The files of DockGate's copy: rel -> { sha, abs, mode }. Skips every .git folder, the top-level .dockgate-*
 * records and symlinks (a link could point anywhere on DockGate's disk). A missing folder has no files.
 */
function localFiles(dir) {
  const out = new Map();
  out.links = []; // symbolic links left out, for the log
  const walk = (cur, rel) => {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    for (const ent of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.name === '.git') continue;
      if (!rel && RECORD.test(ent.name)) continue;
      if (ent.isSymbolicLink()) { out.links.push(r); continue; }
      const abs = path.join(cur, ent.name);
      if (ent.isDirectory()) { walk(abs, r); continue; }
      if (!ent.isFile()) continue;
      assertSafeRel(r);
      out.set(r, { sha: fileKey(abs), abs, mode: fs.statSync(abs).mode & 0o777 });
    }
  };
  walk(dir, '');
  return out;
}

/**
 * What a push does, from three objects rel -> sha (a missing key = no such file):
 * local (DockGate now), pushed (the last push), server (the server now). Returns { upload, remove, drift }.
 */
function planMirror({ local, pushed, server }) {
  const upload = [], remove = [], drift = [];
  for (const rel of Object.keys(local).sort()) {
    const l = local[rel], p = pushed[rel], s = server[rel];
    if (s === l) continue; // already there
    if (p === undefined) { if (s === undefined) upload.push(rel); else drift.push({ path: rel, kind: 'server-only' }); continue; }
    // gone from the server (deleted by hand, or the whole folder): copied again - restoring loses nothing on either
    // side, while a "keep the server's version" for it would delete DockGate's primary copy
    if (s === undefined || s === p) upload.push(rel);
    else drift.push({ path: rel, kind: 'changed' });
  }
  for (const rel of Object.keys(pushed).sort()) {
    if (rel in local) continue;
    const s = server[rel];
    if (s === undefined) continue; // gone on both sides
    if (s === pushed[rel]) remove.push(rel); else drift.push({ path: rel, kind: 'changed' });
  }
  return { upload, remove, drift };
}

function readManifest(localDir) {
  try { const m = JSON.parse(fs.readFileSync(path.join(localDir, MANIFEST), 'utf8')); return m && typeof m.files === 'object' && m.files ? m : { files: {} }; }
  catch (e) { return { files: {} }; } // no push yet (or a damaged record): every server file counts as the server's own
}
function writeManifest(localDir, files) {
  fs.writeFileSync(path.join(localDir, MANIFEST), JSON.stringify({ v: 2, files, at: Date.now() }, null, 2));
}

const shas = (map) => Object.fromEntries([...map].map(([rel, f]) => [rel, f.sha]));

async function current(adapter, localDir) {
  const local = localFiles(localDir);
  const manifest = readManifest(localDir);
  const pushed = { ...manifest.files };
  const rels = [...new Set([...local.keys(), ...Object.keys(pushed)])];
  rels.forEach(assertSafeRel);
  const server = rels.length ? await adapter.hashes(rels) : {};
  // a manifest from before modes were recorded holds content hashes only. What DockGate sent was its own file: where
  // DockGate's copy still has that content, its form (with or without ":x") is what was pushed - so a chmod made by
  // hand on the server is a drift to decide, never undone silently; else the server's form (an unchanged server file)
  if (!manifest.v) {
    const mine = shas(local);
    for (const rel of Object.keys(pushed)) {
      const l = mine[rel], s = server[rel];
      if (l && l.split(':')[0] === pushed[rel]) pushed[rel] = l;
      else if (s && s.split(':')[0] === pushed[rel]) pushed[rel] = s;
    }
  }
  return { local, pushed, server, plan: planMirror({ local: shas(local), pushed, server }) };
}

/** The push plan without changing anything: { upload, remove, drift }. */
async function checkMirror(adapter, localDir) { return (await current(adapter, localDir)).plan; }

function driftMessage(drift) {
  const list = drift.slice(0, 10).map(d => `${d.path} (${d.kind})`).join(', ') + (drift.length > 10 ? ` and ${drift.length - 10} more` : '');
  return `The server copy was changed by hand since DockGate last copied it: ${list}. Choose: overwrite it with DockGate's version, or keep the server's version.`;
}

/**
 * Push DockGate's copy (localDir) to the server through `adapter`. choice: undefined (a drift refuses with 409
 * { mirrorDrift }), 'overwrite' (DockGate's version wins) or 'keep' (the server's version comes into DockGate).
 * commit: written to the server's .dockgate-commit. Returns { uploaded, removed, kept, drift }.
 */
async function applyMirror(adapter, localDir, { choice, log = () => {}, commit = '' } = {}) {
  if (choice !== undefined && choice !== null && choice !== 'overwrite' && choice !== 'keep') throw httpError('mirror must be "overwrite" or "keep"', 400);
  const { local, plan } = await current(adapter, localDir);
  if (plan.drift.length && !choice) throw httpError(driftMessage(plan.drift), 409, { mirrorDrift: plan.drift });
  if (local.links.length) log(`Not copied (symbolic links - DockGate copies files only): ${local.links.slice(0, 10).join(', ')}${local.links.length > 10 ? ` and ${local.links.length - 10} more` : ''}\n`);
  const upload = [...plan.upload], remove = [...plan.remove];
  // The manifest is what the server has after this push: the snapshot that went up (not DockGate's folder hashed again
  // afterwards - a file saved during the upload would look like a change made by hand on the server next time).
  const pushed = shas(local);
  let kept = 0;
  for (const d of plan.drift) {
    if (choice === 'overwrite') { if (local.has(d.path)) upload.push(d.path); else { remove.push(d.path); delete pushed[d.path]; } continue; }
    const abs = path.join(localDir, d.path);
    await adapter.get(d.path, abs); // keep: the server's version comes into DockGate (a drift is never a deletion)
    pushed[d.path] = fileKey(abs);
    kept++;
  }
  const items = upload.map(rel => ({ rel, abs: local.get(rel).abs, mode: local.get(rel).mode }));
  if (adapter.putAll) await adapter.putAll(items); // the SSH adapter: one session for all files
  else for (const i of items) await adapter.put(i.rel, i.abs, i.mode);
  if (remove.length) await adapter.remove(remove);
  await adapter.writeText(COMMIT_FILE, commit ? `${commit}\n` : '');
  for (const rel of plan.remove) delete pushed[rel];
  writeManifest(localDir, pushed);
  if (upload.length || remove.length || kept) log(`Copied to the server: ${upload.length} file(s) up, ${remove.length} removed${kept ? `, ${kept} taken from the server` : ''}\n`);
  return { uploaded: upload.length, removed: remove.length, kept, drift: plan.drift };
}

/** The adapter over a local folder (tests; the same contract the SSH adapter keeps). */
function fsAdapter(root) {
  const at = (rel) => path.join(root, assertSafeRel(rel));
  return {
    async hashes(rels) {
      const out = {};
      for (const rel of rels) { try { if (fs.lstatSync(at(rel)).isFile()) out[rel] = fileKey(at(rel)); } catch (e) { /* no such file on this side */ } }
      return out;
    },
    async put(rel, abs, mode) { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.copyFileSync(abs, at(rel)); if (mode) fs.chmodSync(at(rel), mode); },
    async get(rel, abs) { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.copyFileSync(at(rel), abs); fs.chmodSync(abs, fs.statSync(at(rel)).mode & 0o777); },
    async remove(rels) { for (const rel of rels) fs.rmSync(at(rel), { force: true }); },
    async writeText(rel, text) { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(at(rel), text); },
  };
}

const locks = new Set();
/** One push per server folder at a time (two would interleave uploads and both write the manifest). */
function lockMirror(key) {
  if (locks.has(key)) throw httpError('DockGate is copying this project to the server already - wait for it to finish', 409, { busy: true });
  locks.add(key);
  let released = false;
  return () => { if (!released) { released = true; locks.delete(key); } };
}

module.exports = { MANIFEST, COMMIT_FILE, localFiles, planMirror, checkMirror, applyMirror, fsAdapter, lockMirror, assertSafeRel, readManifest, writeManifest };
