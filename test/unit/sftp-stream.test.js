'use strict';
// server/sftp-stream.js: many SFTP requests in flight, answers out of order, the file still byte for byte the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { writeStream, readStream } = require('../../server/sftp-stream');
const { fakeSftp } = require('../helpers/fake-sftp');

const collect = async (rs) => { const out = []; for await (const c of rs) out.push(c); return Buffer.concat(out); };
const chunksOf = (buf, size) => Readable.from((function* () { for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size); })());

test('write: pieces in flight together, answered out of order, land at their offsets', async () => {
  const data = crypto.randomBytes(200000);
  let most = 0;
  const sftp = fakeSftp({ piece: 1000 });
  const write = sftp.write;
  let now = 0;
  sftp.write = (...a) => { now++; most = Math.max(most, now); const cb = a[5]; a[5] = (e) => { now--; cb(e); }; write(...a); };
  await pipeline(chunksOf(data, 7777), writeStream(sftp, '/srv/big.bin', { mode: 0o640 }));
  assert.ok(sftp.files.get('/srv/big.bin').data.equals(data));
  assert.equal(sftp.files.get('/srv/big.bin').mode, 0o640);
  assert.ok(most > 8, `many writes were in flight at once (${most})`);
  assert.ok(most <= 64 + 8, 'but not without a limit');
  assert.equal(sftp.openHandles(), 0, 'the file was closed');
});

test('write: a failed write fails the stream and the file is closed', async () => {
  const sftp = fakeSftp({ piece: 100 });
  const write = sftp.write;
  let calls = 0;
  sftp.write = (...a) => { if (++calls === 30) return setImmediate(a[5], new Error('No space left on device')); write(...a); };
  await assert.rejects(pipeline(chunksOf(crypto.randomBytes(20000), 1000), writeStream(sftp, '/srv/x')), /No space left/);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(sftp.openHandles(), 0);
});

test('write: a file that can not be opened fails the stream; an empty body makes an empty file', async () => {
  const sftp = fakeSftp();
  sftp.files.set('/srv/there', { data: Buffer.from('old') });
  await assert.rejects(pipeline(Readable.from([Buffer.from('new')]), writeStream(sftp, '/srv/there', { flags: 'wx' })), /Failure/);
  assert.equal(sftp.files.get('/srv/there').data.toString(), 'old');
  await pipeline(Readable.from([]), writeStream(sftp, '/srv/empty'));
  assert.equal(sftp.files.get('/srv/empty').data.length, 0);
});

test('read: in order, with short reads and an empty file', async () => {
  const data = crypto.randomBytes(150001);
  const sftp = fakeSftp({ piece: 997 });
  sftp.files.set('/srv/a', { data });
  sftp.files.set('/srv/empty', { data: Buffer.alloc(0) });
  const read = sftp.read;
  let k = 0;
  // every 5th answer brings fewer bytes than asked (a server may do that): the rest is asked for again
  sftp.read = (h, buf, off, len, pos, cb) => (++k % 5 === 0 && len > 3 ? read(h, buf, off, len - 3, pos, cb) : read(h, buf, off, len, pos, cb));
  assert.ok((await collect(readStream(sftp, '/srv/a'))).equals(data));
  assert.equal((await collect(readStream(sftp, '/srv/empty'))).length, 0);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(sftp.openHandles(), 0);
});

test('read: a missing file and a failed read are errors', async () => {
  const sftp = fakeSftp({ piece: 50 });
  await assert.rejects(collect(readStream(sftp, '/srv/none')), /No such file/);
  sftp.files.set('/srv/b', { data: crypto.randomBytes(5000) });
  const read = sftp.read;
  let k = 0;
  sftp.read = (...a) => (++k === 20 ? setImmediate(a[5], new Error('connection lost')) : read(...a));
  await assert.rejects(collect(readStream(sftp, '/srv/b')), /connection lost/);
});
