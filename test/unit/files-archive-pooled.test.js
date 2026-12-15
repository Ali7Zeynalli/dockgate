// Files > Download a folder (tar.gz) ran tar on a connection of its own - one more SSH login for every download.
// It now runs on a connection of the server's pool, given back when the stream ends - and dropped (not given back)
// when the browser goes away halfway, so a half-read tar never leaves the next job a busy connection.
const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');

const pool = require('../../server/ssh-pool');
const fm = require('../../server/file-manager');
const calls = { acquired: 0, released: 0, destroyed: 0, execs: [] };
let tarOut = null;
pool.acquire = async () => {
  calls.acquired++;
  return {
    alive: true,
    conn: {
      exec(cmd, cb) {
        calls.execs.push(cmd);
        tarOut = new PassThrough(); tarOut.stderr = new EventEmitter();
        process.nextTick(() => cb(null, tarOut));
      },
    },
  };
};
pool.release = () => { calls.released++; };
pool.destroyLease = () => { calls.destroyed++; };
const server = { id: 's1', host: '203.0.113.9' };
function sink() {
  const chunks = []; const headers = {};
  const res = new Writable({ write(c, e, cb) { chunks.push(c); cb(); } });
  res.setHeader = (k, v) => { headers[k] = v; };
  return { res, chunks, headers };
}

test('a folder download runs tar on a pooled connection and gives it back at the end', async () => {
  const { res, chunks, headers } = sink();
  const p = fm.archiveDirTo(server, '/srv/app/data', res);
  await new Promise(r => setImmediate(r));
  tarOut.end(Buffer.from('TARGZ'));
  await p;
  assert.strictEqual(calls.acquired, 1);
  assert.strictEqual(calls.released, 1);
  assert.strictEqual(Buffer.concat(chunks).toString(), 'TARGZ');
  assert.match(calls.execs[0], /^tar czf - -C '\/srv\/app' 'data'$/);
  assert.strictEqual(headers['Content-Disposition'], 'attachment; filename="data.tar.gz"');
});

test('the browser going away halfway stops tar and drops that connection instead of giving it back busy', async () => {
  calls.released = 0; calls.destroyed = 0;
  const { res } = sink();
  const p = fm.archiveDirTo(server, '/srv/app/big', res);
  await new Promise(r => setImmediate(r));
  tarOut.write(Buffer.from('part'));
  res.destroy(); // the download was cancelled
  await p.catch(() => {});
  assert.strictEqual(calls.released, 0);
  assert.strictEqual(calls.destroyed, 1);
  assert.ok(tarOut.destroyed, 'the remote tar stream is closed');
});
