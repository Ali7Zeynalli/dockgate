'use strict';
// Deploy Phase 2b: the SSH side of the mirror (server/mirror-ssh.js) - hashes over one exec, files over one SFTP session.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Writable } = require('stream');
const { sshAdapter, parseSums } = require('../../server/mirror-ssh');

const SHA = 'a'.repeat(64), SHB = 'b'.repeat(64);

function fakes(stdoutFor = () => '') {
  const cmds = [], writes = [], chmods = [];
  const exec = async (server, cmd) => { cmds.push(cmd); return { code: 0, stdout: stdoutFor(cmd), stderr: '' }; };
  let sessions = 0;
  const sftp = async (server, fn) => {
    sessions++;
    return fn({
      createWriteStream(p, opts) { const chunks = []; const w = new Writable({ write(c, e, cb) { chunks.push(c); cb(); } }); w.on('finish', () => { writes.push({ path: p, mode: opts && opts.mode, text: Buffer.concat(chunks).toString() }); w.emit('close'); }); return w; },
      chmod(p, mode, cb) { chmods.push({ path: p, mode }); cb(); },
    });
  };
  return { exec, sftp, cmds, writes, chmods, sessions: () => sessions };
}

test('parseSums: "<sha>  ./x" and "<sha> *y" give x and y; error lines are ignored', () => {
  assert.deepEqual(parseSums(`${SHA}  ./x\n${SHB} *y\nsha256sum: z: No such file or directory\n`), { x: SHA, y: SHB });
});

test('hashes: one exec in the server folder, every name quoted for the shell', async () => {
  const f = fakes(() => `${SHA}  a b.txt\n${SHB}  it's.yml\nEND\n`);
  const a = sshAdapter({ id: 's' }, '/srv/app', { exec: f.exec, sftp: f.sftp });
  const h = await a.hashes(['a b.txt', "it's.yml"]);
  assert.deepEqual(h, { 'a b.txt': SHA, "it's.yml": SHB });
  assert.equal(f.cmds.length, 1);
  assert.match(f.cmds[0], /^cd '\/srv\/app' 2>\/dev\/null \|\|/);
  assert.match(f.cmds[0], /for f in 'a b\.txt' 'it'\\''s\.yml'; do/);
});

test('hashes: a link on the server (or a file behind one) is refused - DockGate never writes or reads through it', async () => {
  const f = fakes(() => `${SHA}  a\nL config/app.yml\nEND\n`);
  await assert.rejects(sshAdapter({ id: 's' }, '/srv/app', { exec: f.exec, sftp: f.sftp }).hashes(['a', 'config/app.yml']), e => e.statusCode === 400 && /config\/app\.yml/.test(e.message) && /link/.test(e.message));
});

test('hashes: a file DockGate can not read is an error, not "no file" (which would be copied over or lost)', async () => {
  const f = fakes(() => `U secret.conf\nEND\n`);
  await assert.rejects(sshAdapter({ id: 's' }, '/srv/app', { exec: f.exec, sftp: f.sftp }).hashes(['secret.conf']), e => e.statusCode === 502 && /secret\.conf/.test(e.message));
});

test('hashes: an answer cut short (no END line) is an error', async () => {
  const f = fakes(() => `${SHA}  a\n`);
  await assert.rejects(sshAdapter({ id: 's' }, '/srv/app', { exec: f.exec, sftp: f.sftp }).hashes(['a']), e => e.statusCode === 502);
});

test('hashes: many files go in batches of 200', async () => {
  const f = fakes(() => 'END\n');
  const a = sshAdapter({ id: 's' }, '/srv/app', { exec: f.exec, sftp: f.sftp });
  await a.hashes(Array.from({ length: 450 }, (_, i) => `f${i}`));
  assert.equal(f.cmds.length, 3);
});

test('putAll: the parent folders made by one mkdir, the files written in one SFTP session with their mode', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mssh-'));
  fs.writeFileSync(path.join(d, 'a'), 'A'); fs.writeFileSync(path.join(d, 'b'), 'B');
  const f = fakes();
  const a = sshAdapter({ id: 's' }, '/srv/app', { exec: f.exec, sftp: f.sftp });
  await a.putAll([{ rel: 'conf/a', abs: path.join(d, 'a'), mode: 0o644 }, { rel: 'conf/b', abs: path.join(d, 'b'), mode: 0o755 }]);
  assert.equal(f.cmds.length, 1);
  assert.equal(f.cmds[0], "mkdir -p '/srv/app' '/srv/app/conf'");
  assert.equal(f.sessions(), 1);
  assert.deepEqual(f.writes.map(w => [w.path, w.text]), [['/srv/app/conf/a', 'A'], ['/srv/app/conf/b', 'B']]);
  assert.deepEqual(f.chmods, [{ path: '/srv/app/conf/a', mode: 0o644 }, { path: '/srv/app/conf/b', mode: 0o755 }]);
});

test('getAll: many files come down in one SFTP session, into their folders', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mssh-get-'));
  let sessions = 0;
  const sftp = async (server, fn) => { sessions++; return fn({ createReadStream: (p) => require('stream').Readable.from([`content of ${p}`]), stat: (p, cb) => cb(null, { mode: p.endsWith('/b') ? 0o100755 : 0o100644 }) }); };
  await sshAdapter({ id: 's' }, '/srv/app', { exec: async () => ({ code: 0 }), sftp }).getAll([{ rel: 'a.yml', abs: path.join(d, 'a.yml') }, { rel: 'x/b', abs: path.join(d, 'x', 'b') }]);
  assert.equal(sessions, 1);
  assert.equal(fs.readFileSync(path.join(d, 'x', 'b'), 'utf8'), 'content of /srv/app/x/b');
  assert.equal(fs.statSync(path.join(d, 'x', 'b')).mode & 0o777, 0o755, 'the server file\'s mode came along');
});

test('remove: rm -f in the server folder with quoted names', async () => {
  const f = fakes();
  await sshAdapter({ id: 's' }, '/srv/app', { exec: f.exec, sftp: f.sftp }).remove(['old file.txt']);
  assert.equal(f.cmds[0], "cd '/srv/app' && rm -f -- 'old file.txt'");
});

test('parseSums: "X " marks a file the server can execute - its hash carries :x', () => {
  assert.deepEqual(parseSums(`X ${SHA}  run.sh\n${SHB}  a\nEND\n`), { 'run.sh': `${SHA}:x`, a: SHB });
});

test('review: the server side marks executables by the mode bits (stat), not by the SSH user\'s access ([ -x ]), and never glues "X " to another line', async () => {
  const f = fakes(() => 'END\n');
  await sshAdapter({ id: 's' }, '/srv/app', { exec: f.exec, sftp: f.sftp }).hashes(['run.sh']);
  assert.match(f.cmds[0], /stat -c %f/);
  assert.doesNotMatch(f.cmds[0], /\[ -x /);
  assert.doesNotMatch(f.cmds[0], /printf 'X '/);
});
