'use strict';
// The security worker's command runner: a plan step may feed stdin (passwords go to chpasswd that way).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { run } = require('../../server/security/ssh-exec');

function fakeConn({ code = 0, out = '', err = '' } = {}) {
  const calls = { written: null, ended: false, cmd: null };
  const conn = {
    exec(cmd, cb) {
      calls.cmd = cmd;
      const stream = new EventEmitter();
      stream.stderr = new EventEmitter();
      stream.end = (data) => { calls.ended = true; if (data != null) calls.written = String(data); };
      cb(null, stream);
      setImmediate(() => { if (out) stream.emit('data', Buffer.from(out)); if (err) stream.stderr.emit('data', Buffer.from(err)); stream.emit('close', code); });
    },
  };
  return { conn, calls };
}

test('ssh-exec: input is written to stdin and stdin is ended', async () => {
  const { conn, calls } = fakeConn();
  await run(conn, 'chpasswd', 5000, "bob:pa:ss w'rd\n");
  assert.equal(calls.cmd, 'chpasswd');
  assert.equal(calls.written, "bob:pa:ss w'rd\n");
  assert.equal(calls.ended, true);
});

test('ssh-exec: no input leaves stdin alone', async () => {
  const { conn, calls } = fakeConn();
  await run(conn, 'true', 5000);
  assert.equal(calls.ended, false);
  assert.equal(calls.written, null);
});

test('ssh-exec: exit code and stdout+stderr are returned', async () => {
  const { conn } = fakeConn({ code: 3, out: 'a', err: 'b' });
  assert.deepEqual(await run(conn, 'x', 5000), { code: 3, out: 'ab' });
});
