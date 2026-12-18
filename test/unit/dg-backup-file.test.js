// The DockGate backup file: encrypted with a password, checked before anything is written, unpacked safely.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const tarStream = require('tar-stream');
const F = require('../../server/dg-backup-file');

const PW = 'correct horse battery';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dgfile-'));

async function packed(entries, password = PW) {
  const d = tmp(), out = path.join(d, 'b.dgbackup');
  const r = await F.pack({ out, password, entries });
  return { d, out, r };
}

test('a file comes back as it was: text, a large file, the mode, a folder, a link', async () => {
  const src = tmp();
  const big = Buffer.alloc(3 * 1024 * 1024, 7); big[123456] = 1;
  fs.writeFileSync(path.join(src, 'big'), big);
  fs.writeFileSync(path.join(src, 'run.sh'), '#!/bin/sh\n'); fs.chmodSync(path.join(src, 'run.sh'), 0o755);
  const { out, d } = await packed([
    { name: 'manifest.json', data: '{"format":1}' },
    { name: 'compose/shop', dir: true, mode: 0o755 },
    { name: 'compose/shop/big', file: path.join(src, 'big') },
    { name: 'compose/shop/run.sh', file: path.join(src, 'run.sh') },
    { name: 'compose/shop/current', link: 'run.sh' },
  ]);
  const to = path.join(d, 'open');
  await F.unpack({ file: out, password: PW, dir: to });
  assert.equal(fs.readFileSync(path.join(to, 'manifest.json'), 'utf8'), '{"format":1}');
  assert.ok(fs.readFileSync(path.join(to, 'compose/shop/big')).equals(big));
  assert.equal(fs.statSync(path.join(to, 'compose/shop/run.sh')).mode & 0o777, 0o755);
  assert.equal(fs.readlinkSync(path.join(to, 'compose/shop/current')), 'run.sh');
  assert.deepEqual(fs.readdirSync(d).sort(), ['b.dgbackup', 'open'], 'no decrypted copy is left behind');
});

test('the file is private and nothing in it is readable without the password', async () => {
  const { out } = await packed([{ name: 'manifest.json', data: 'SECRET-MARKER '.repeat(50) }]);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(out).includes('SECRET-MARKER'));
  assert.ok(!fs.readFileSync(out).includes('manifest'));
});

test('a wrong password, a damaged file, a cut file and another file are told apart; nothing is written', async () => {
  const { out, d } = await packed([{ name: 'manifest.json', data: 'x'.repeat(5000) }]);
  const to = path.join(d, 'open');
  const code = async (file, password) => { try { await F.unpack({ file, password, dir: to }); return 'opened'; } catch (e) { return e.code; } };
  assert.equal(await code(out, 'wrong password!'), 'WRONG_PASSWORD');
  const raw = fs.readFileSync(out);
  const bad = Buffer.from(raw); bad[raw.length - 40] ^= 1; fs.writeFileSync(path.join(d, 'bad'), bad);
  assert.equal(await code(path.join(d, 'bad'), PW), 'DAMAGED');
  fs.writeFileSync(path.join(d, 'cut'), raw.subarray(0, raw.length - 100));
  assert.equal(await code(path.join(d, 'cut'), PW), 'DAMAGED');
  fs.writeFileSync(path.join(d, 'other'), 'hello'); assert.equal(await code(path.join(d, 'other'), PW), 'NOT_A_BACKUP');
  const newer = Buffer.from(raw); newer[16] = 9; fs.writeFileSync(path.join(d, 'newer'), newer);
  assert.equal(await code(path.join(d, 'newer'), PW), 'NEWER_FORMAT');
  assert.equal(fs.existsSync(to), false);
});

test('a short password is refused', async () => {
  await assert.rejects(packed([{ name: 'manifest.json', data: '1' }], 'short'), /at least 10/);
});

// a backup made by hand: what a hostile file could carry
async function craft(headers) {
  const d = tmp(), tar = path.join(d, 't.tgz'), out = path.join(d, 'b');
  const p = tarStream.pack(); const gz = zlib.createGzip(); const w = fs.createWriteStream(tar);
  const done = new Promise((res, rej) => { w.on('finish', res); w.on('error', rej); });
  p.pipe(gz).pipe(w);
  for (const [h, body] of headers) p.entry(h, body || '');
  p.finalize(); await done;
  await F.encryptFile({ src: tar, out, password: PW });
  return { d, out };
}
test('entries outside the backup folders are refused: .., absolute paths, unknown names, devices, writing through a link', async () => {
  for (const headers of [
    [[{ name: '../evil' }, 'x']],
    [[{ name: 'compose/../../evil' }, 'x']],
    [[{ name: '/etc/cron.d/evil' }, 'x']],
    [[{ name: 'docker-panel.db' }, 'x']],
    [[{ name: 'compose/dev', type: 'character-device' }]],
    [[{ name: 'compose/hard', type: 'link', linkname: '/etc/passwd' }]],
    [[{ name: 'compose/l', type: 'symlink', linkname: '/tmp' }], [{ name: 'compose/l/evil' }, 'x']],
  ]) {
    const { d, out } = await craft(headers);
    await assert.rejects(F.unpack({ file: out, password: PW, dir: path.join(d, 'open') }), (e) => e.code === 'DAMAGED', JSON.stringify(headers[0][0]));
    assert.equal(fs.existsSync(path.join(d, 'evil')), false);
    assert.equal(fs.existsSync('/tmp/evil'), false);
    assert.equal(fs.existsSync(path.join(d, 'open')), false, 'a refused backup leaves no files');
  }
});

test('a file that shrinks while it is copied does not break the backup: it is named', async () => {
  const src = tmp(); const f = path.join(src, 'log'); fs.writeFileSync(f, 'abc');
  const { r } = await packed([{ name: 'compose/shop/log', file: f, size: 10 }, { name: 'manifest.json', data: '1' }]);
  assert.deepEqual(r.warnings, ['compose/shop/log changed while it was copied']);
});

test('a file that can not be read is left out and named, not silently', async () => {
  const { r, out, d } = await packed([{ name: 'compose/shop/gone', file: '/nonexistent/x' }, { name: 'manifest.json', data: '1' }]);
  assert.match(r.warnings[0], /compose\/shop\/gone could not be read/);
  await F.unpack({ file: out, password: PW, dir: path.join(d, 'open') });
  assert.equal(fs.existsSync(path.join(d, 'open/compose/shop/gone')), false);
});

test('a failure while writing (a full disk) ends with that error and leaves no file', async () => {
  const d = tmp(), src = path.join(d, 'big'); fs.writeFileSync(src, require('crypto').randomBytes(4 * 1024 * 1024));
  const out = path.join(d, 'nofolder', 'b');
  await assert.rejects(F.pack({ out, password: PW, entries: [{ name: 'compose/shop/big', file: src }, { name: 'compose/shop/big2', file: src }] }), /ENOENT/);
  assert.equal(fs.existsSync(out), false);
});
