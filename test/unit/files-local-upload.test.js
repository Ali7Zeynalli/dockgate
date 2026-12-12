'use strict';
// Files on the local machine (file-manager-local.js): an upload takes the real name only when all of it arrived.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-files-'));
fs.mkdirSync(path.join(ROOT, 'srv'));
process.env.FILES_ROOT = ROOT;
process.env.UPLOAD_IDLE_MS = '200';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('stream');
const fm = require('../../server/file-manager-local');

const dir = path.join(ROOT, 'srv');
const left = () => fs.readdirSync(dir).filter(n => n.includes('.dg-upload-'));

test('a whole upload replaces the file and keeps its mode', async () => {
  fs.writeFileSync(path.join(dir, 'a.conf'), 'old'); fs.chmodSync(path.join(dir, 'a.conf'), 0o750);
  const req = new PassThrough(); setImmediate(() => { req.write('new '); req.end('content'); });
  await fm.uploadFrom(null, dir, 'a.conf', req);
  assert.equal(fs.readFileSync(path.join(dir, 'a.conf'), 'utf8'), 'new content');
  assert.equal(fs.statSync(path.join(dir, 'a.conf')).mode & 0o777, 0o750);
  assert.deepEqual(left(), []);
});

test('a cut upload leaves the old file and nothing else', async () => {
  fs.writeFileSync(path.join(dir, 'b.bin'), 'old');
  const req = new PassThrough(); setImmediate(() => { req.write('half of it'); req.emit('aborted'); });
  await assert.rejects(fm.uploadFrom(null, dir, 'b.bin', req), /aborted/);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(fs.readFileSync(path.join(dir, 'b.bin'), 'utf8'), 'old');
  assert.deepEqual(left(), []);
});

test('no data for a while stops the upload; a folder is not overwritten', async () => {
  const req = new PassThrough(); req.destroy = () => {}; setImmediate(() => req.write('some'));
  await assert.rejects(fm.uploadFrom(null, dir, 'c.bin', req), (e) => e.statusCode === 408 && /No data arrived/.test(e.message));
  await new Promise(r => setTimeout(r, 50));
  assert.equal(fs.existsSync(path.join(dir, 'c.bin')), false);
  assert.deepEqual(left(), []);
  fs.mkdirSync(path.join(dir, 'd'));
  await assert.rejects(fm.uploadFrom(null, dir, 'd', new PassThrough()), (e) => e.statusCode === 409);
});
