// Fast SFTP streams. ssh2's createWriteStream / createReadStream keep ONE request on the wire: each piece waits for
// the server's answer before the next is sent, so the speed is (piece size / round trip). That was 2 MB/s on the
// same machine and far less over the internet, and a large upload ran into the 5-minute limit of an HTTP request.
// These keep many requests in flight at known offsets (what OpenSSH's sftp and ssh2's fastPut do), in order on disk
// and in order to the reader: 300 MB took 1.1 s instead of 148 s on the same machine.
const { Writable, Readable } = require('stream');

const WRITE_IN_FLIGHT = 64;
const READ_IN_FLIGHT = 32;
const EOF = 1; // SFTP status SSH_FX_EOF

const pieceOf = (sftp, key, dflt) => (Number(sftp[key]) > 0 ? Number(sftp[key]) : dflt);

/**
 * A Writable that writes into `file` on the server, up to `inFlight` pieces at once. opts.mode: the new file's mode.
 * opts.flags: 'w' (default) or 'wx' (fail when the file exists). 'close' comes after the server closed the file.
 */
function writeStream(sftp, file, opts = {}) {
  const max = opts.inFlight || WRITE_IN_FLIGHT;
  const piece = pieceOf(sftp, '_maxWriteLen', 32768);
  let handle = null, pos = 0, inFlight = 0, failed = null, waiting = null, drained = null;
  const opened = new Promise((resolve, reject) => {
    sftp.open(file, opts.flags || 'w', opts.mode ? { mode: opts.mode } : {}, (e, h) => (e ? reject(e) : resolve(handle = h)));
  });
  opened.catch(() => {}); // seen by write/final; a stream that never writes still reports it in final
  const settle = () => {
    if (waiting && (failed || inFlight < max)) { const cb = waiting; waiting = null; cb(failed); }
    if (drained && inFlight === 0) { const cb = drained; drained = null; cb(); }
  };
  const closeHandle = (cb) => { if (!handle) return cb(); const h = handle; handle = null; sftp.close(h, () => cb()); };
  return new Writable({
    highWaterMark: 1 << 20,
    write(chunk, _enc, cb) {
      opened.then(() => {
        if (failed) return cb(failed);
        for (let off = 0; off < chunk.length; off += piece) {
          const len = Math.min(piece, chunk.length - off);
          inFlight++;
          sftp.write(handle, chunk, off, len, pos, (e) => { inFlight--; if (e && !failed) failed = e; settle(); });
          pos += len;
        }
        if (inFlight < max) cb(); else waiting = cb;
      }, cb);
    },
    final(cb) {
      opened.then(() => {
        const finish = () => {
          if (failed) return closeHandle(() => cb(failed));
          const h = handle; handle = null;
          sftp.close(h, (e) => cb(e || null));
        };
        if (inFlight === 0) finish(); else drained = finish;
      }, cb);
    },
    destroy(err, cb) {
      const done = () => closeHandle(() => cb(err));
      opened.then(() => { if (inFlight === 0) done(); else drained = done; }, () => cb(err));
    },
  });
}

/** A Readable of `file` on the server, up to `inFlight` pieces requested at once, given out in order. */
function readStream(sftp, file, opts = {}) {
  const max = opts.inFlight || READ_IN_FLIGHT;
  const piece = pieceOf(sftp, '_maxReadLen', 32768);
  let handle = null, size = 0, nextAsk = 0, nextGive = 0, inFlight = 0, finished = false, closing = false;
  const ready = new Map(); // offset -> Buffer, read but not given out yet
  const retry = [];        // [offset, length] left over by a short read
  let rs;
  const closeHandle = (cb) => { if (!handle || closing) return cb(); closing = true; const h = handle; handle = null; sftp.close(h, () => cb()); };
  const fail = (e) => { if (!finished) { finished = true; closeHandle(() => rs.destroy(e)); } };
  const give = () => {
    let more = true;
    while (more && ready.has(nextGive)) {
      const b = ready.get(nextGive); ready.delete(nextGive); nextGive += b.length;
      more = rs.push(b);
    }
    if (nextGive >= size && !finished) { finished = true; closeHandle(() => rs.push(null)); return; }
    if (more) ask();
  };
  const ask = () => {
    while (!finished && inFlight < max && ready.size < max * 2 && (retry.length || nextAsk < size)) {
      let off, len;
      if (retry.length) [off, len] = retry.shift();
      else { off = nextAsk; len = Math.min(piece, size - off); nextAsk += len; }
      const buf = Buffer.allocUnsafe(len);
      inFlight++;
      sftp.read(handle, buf, 0, len, off, (e, n) => {
        inFlight--;
        if (finished) return;
        if (e && e.code !== EOF) return fail(e);
        n = e ? 0 : n;
        // the file got shorter while it was read: give what there is and stop there
        if (n === 0) { size = Math.min(size, off); nextAsk = Math.min(nextAsk, size); return give(); }
        ready.set(off, n === len ? buf : buf.subarray(0, n));
        if (n < len) retry.push([off + n, len - n]);
        give();
      });
    }
  };
  const start = new Promise((resolve, reject) => {
    sftp.open(file, 'r', (e, h) => {
      if (e) return reject(e);
      handle = h;
      sftp.fstat(h, (e2, st) => {
        if (e2) return reject(e2);
        size = Number(st && st.size) || 0;
        resolve();
      });
    });
  });
  let started = false;
  rs = new Readable({
    highWaterMark: 1 << 20,
    read() {
      if (!started) { started = true; start.then(() => give(), (e) => fail(e)); return; }
      if (handle || nextGive < size) give();
    },
    destroy(err, cb) { finished = true; closeHandle(() => cb(err)); },
  });
  return rs;
}

module.exports = { writeStream, readStream, WRITE_IN_FLIGHT, READ_IN_FLIGHT };
