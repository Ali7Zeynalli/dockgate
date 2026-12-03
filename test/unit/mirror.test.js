'use strict';
// Deploy Phase 2b: the mirror engine (server/mirror.js) - DockGate's copy of a project pushed to a server folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../../server/mirror');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (root, rel, text, mode) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); if (mode) fs.chmodSync(f, mode); };
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const has = (root, rel) => fs.existsSync(path.join(root, rel));

test('planMirror: new files go up, the same file stays, a server file never pushed is a drift', () => {
  const p = M.planMirror({ local: { a: '1', b: '2', c: '3' }, pushed: {}, server: { b: '2', c: '9' } });
  assert.deepEqual(p.upload, ['a']);
  assert.deepEqual(p.remove, []);
  assert.deepEqual(p.drift, [{ path: 'c', kind: 'server-only' }]);
});

test('planMirror: a pushed file - changed here goes up; missing on the server goes up again (nothing lost); changed there is a drift', () => {
  const p = M.planMirror({ local: { a: '2', b: '1', c: '1' }, pushed: { a: '1', b: '1', c: '1' }, server: { a: '1', c: '7' } });
  assert.deepEqual(p.upload, ['a', 'b']);
  assert.deepEqual(p.drift, [{ path: 'c', kind: 'changed' }]);
});

test('planMirror: a file deleted here is removed only when the server has the pushed version', () => {
  const p = M.planMirror({ local: {}, pushed: { a: '1', b: '1', c: '1' }, server: { a: '1', c: '5' } });
  assert.deepEqual(p.remove, ['a']);
  assert.deepEqual(p.drift, [{ path: 'c', kind: 'changed' }]);
  assert.deepEqual(p.upload, []);
});

test('localFiles: skips .git anywhere, top-level .dockgate-* records and symlinks; a name with a newline is refused', () => {
  const d = tmp('mirror-lf-');
  write(d, 'docker-compose.yml', 'x'); write(d, '.git/config', 'x'); write(d, 'sub/.git/HEAD', 'x');
  write(d, '.dockgate-git.json', '{}'); write(d, 'sub/.dockgate-note', 'kept: not top-level');
  fs.symlinkSync('/etc/passwd', path.join(d, 'link'));
  const names = [...M.localFiles(d).keys()].sort();
  assert.deepEqual(names, ['docker-compose.yml', 'sub/.dockgate-note']);
  write(d, 'bad\nname', 'x');
  assert.throws(() => M.localFiles(d), e => e.statusCode === 400);
});

test('applyMirror: the first push copies the files, not .git or the records, and writes .dockgate-commit', async () => {
  const here = tmp('mirror-here-'), there = tmp('mirror-there-');
  write(here, 'docker-compose.yml', 'services: {}'); write(here, 'app/run.sh', '#!/bin/sh', 0o755);
  write(here, '.git/HEAD', 'ref'); write(here, '.dockgate-deploy.json', '{}');
  const r = await M.applyMirror(M.fsAdapter(there), here, { commit: 'abc123' });
  assert.equal(r.uploaded, 2);
  assert.equal(read(there, 'docker-compose.yml'), 'services: {}');
  assert.equal(fs.statSync(path.join(there, 'app/run.sh')).mode & 0o777, 0o755);
  assert.equal(has(there, '.git'), false); assert.equal(has(there, '.dockgate-deploy.json'), false);
  assert.equal(read(there, '.dockgate-commit').trim(), 'abc123');
  assert.ok(has(here, M.MANIFEST));
});

test('applyMirror: only changed files go up; files the server made (data) are never touched', async () => {
  const here = tmp('mirror-here-'), there = tmp('mirror-there-');
  write(here, 'a.txt', '1'); write(here, 'b.txt', '1');
  await M.applyMirror(M.fsAdapter(there), here, {});
  write(there, 'data/db.sqlite', 'server data');
  write(here, 'a.txt', '2');
  const r = await M.applyMirror(M.fsAdapter(there), here, {});
  assert.equal(r.uploaded, 1); assert.equal(read(there, 'a.txt'), '2');
  assert.equal(read(there, 'data/db.sqlite'), 'server data');
  fs.rmSync(path.join(here, 'b.txt'));
  const r2 = await M.applyMirror(M.fsAdapter(there), here, {});
  assert.equal(r2.removed, 1); assert.equal(has(there, 'b.txt'), false);
  assert.equal(read(there, 'data/db.sqlite'), 'server data');
});

test('applyMirror: a server edit is a drift (409) - overwrite sends DockGate\'s version, keep takes the server\'s', async () => {
  const here = tmp('mirror-here-'), there = tmp('mirror-there-');
  write(here, 'conf.ini', 'dockgate');
  await M.applyMirror(M.fsAdapter(there), here, {});
  write(there, 'conf.ini', 'by hand');
  await assert.rejects(M.applyMirror(M.fsAdapter(there), here, {}), e => e.statusCode === 409 && e.mirrorDrift.length === 1 && e.mirrorDrift[0].path === 'conf.ini' && e.mirrorDrift[0].kind === 'changed');
  assert.equal(read(there, 'conf.ini'), 'by hand'); // nothing changed by a refusal
  const k = await M.applyMirror(M.fsAdapter(there), here, { choice: 'keep' });
  assert.equal(k.kept, 1); assert.equal(read(here, 'conf.ini'), 'by hand');
  write(there, 'conf.ini', 'by hand again');
  await M.applyMirror(M.fsAdapter(there), here, { choice: 'overwrite' });
  assert.equal(read(there, 'conf.ini'), 'by hand');
  // in step again: no drift, nothing to do
  const c = await M.checkMirror(M.fsAdapter(there), here);
  assert.deepEqual([c.upload.length, c.remove.length, c.drift.length], [0, 0, 0]);
});

test('applyMirror: a server folder deleted by hand - no question, everything goes up again; Keep never deletes DockGate\'s files', async () => {
  const here = tmp('mirror-here-'), there = tmp('mirror-there-');
  write(here, 'a', '1'); write(here, 'b', '2');
  await M.applyMirror(M.fsAdapter(there), here, {});
  fs.rmSync(there, { recursive: true, force: true });
  const c = await M.checkMirror(M.fsAdapter(there), here);
  assert.deepEqual([c.drift.length, c.upload.length], [0, 2]);
  const r = await M.applyMirror(M.fsAdapter(there), here, { choice: 'keep' });
  assert.equal(r.uploaded, 2); assert.equal(read(there, 'b'), '2');
  assert.equal(read(here, 'a'), '1'); assert.equal(read(here, 'b'), '2');
});

test('applyMirror: a file changed in DockGate while it is being copied - the manifest keeps what went up, so the next push sends the change (no false drift)', async () => {
  const here = tmp('mirror-here-'), there = tmp('mirror-there-');
  write(here, 'a', 'v1');
  const fsa = M.fsAdapter(there);
  const racing = { ...fsa, async put(rel, abs, mode) { await fsa.put(rel, abs, mode); write(here, 'a', 'v2'); } };
  await M.applyMirror(racing, here, {});
  assert.equal(read(there, 'a'), 'v1');
  const c = await M.checkMirror(fsa, here);
  assert.deepEqual([c.upload, c.drift.length], [['a'], 0]);
});

test('lockMirror: one push per folder at a time', () => {
  const release = M.lockMirror('srv:/x');
  assert.throws(() => M.lockMirror('srv:/x'), e => e.statusCode === 409);
  release();
  M.lockMirror('srv:/x')();
});

test('applyMirror: a chmod +x alone (same content) reaches the server; an old manifest without modes is not a drift', async () => {
  const here = tmp('mirror-here-'), there = tmp('mirror-there-');
  write(here, 'run.sh', '#!/bin/sh\n', 0o644);
  await M.applyMirror(M.fsAdapter(there), here, {});
  fs.chmodSync(path.join(here, 'run.sh'), 0o755);
  const r = await M.applyMirror(M.fsAdapter(there), here, {});
  assert.equal(r.uploaded, 1);
  assert.equal(fs.statSync(path.join(there, 'run.sh')).mode & 0o777, 0o755);
  // a manifest written before modes were recorded (content hashes only)
  const sha = require('crypto').createHash('sha256').update('#!/bin/sh\n').digest('hex');
  fs.writeFileSync(path.join(here, M.MANIFEST), JSON.stringify({ files: { 'run.sh': sha } }));
  const c = await M.checkMirror(M.fsAdapter(there), here);
  assert.deepEqual([c.upload.length, c.drift.length], [0, 0]);
});

test('applyMirror: symbolic links in DockGate\'s copy are not copied - and the log says which', async () => {
  const here = tmp('mirror-here-'), there = tmp('mirror-there-');
  write(here, 'compose/prod.yml', 'services: {}\n');
  fs.symlinkSync('compose/prod.yml', path.join(here, 'docker-compose.yml'));
  const lines = [];
  await M.applyMirror(M.fsAdapter(there), here, { log: (m) => lines.push(m) });
  assert.ok(lines.some(l => /not copied.*symbolic link.*docker-compose\.yml/i.test(l)), lines.join(''));
});

test('review: an old manifest and a chmod +x made by hand on the server - a drift to decide, not a silent chmod 644', async () => {
  const here = tmp('mirror-here-'), there = tmp('mirror-there-');
  write(here, 'entrypoint.sh', '#!/bin/sh\n', 0o644);
  await M.applyMirror(M.fsAdapter(there), here, {});
  fs.chmodSync(path.join(there, 'entrypoint.sh'), 0o755); // by hand on the server
  const sha = require('crypto').createHash('sha256').update('#!/bin/sh\n').digest('hex');
  fs.writeFileSync(path.join(here, M.MANIFEST), JSON.stringify({ files: { 'entrypoint.sh': sha } })); // written by v2.93.93-104
  const c = await M.checkMirror(M.fsAdapter(there), here);
  assert.deepEqual([c.upload.length, c.drift.map(d => d.path)], [0, ['entrypoint.sh']]);
  await assert.rejects(M.applyMirror(M.fsAdapter(there), here, {}), e => e.statusCode === 409);
  assert.equal(fs.statSync(path.join(there, 'entrypoint.sh')).mode & 0o777, 0o755, 'nothing changed by itself');
});
