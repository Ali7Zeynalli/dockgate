'use strict';
// An in-memory SFTP session with the calls server/sftp-stream.js uses (open, write, read, fstat, close). Answers come
// back after a random short delay, so requests that are in flight together finish out of order, as on a real link.
// Small piece sizes make a few bytes take many requests.
function fakeSftp({ files = new Map(), onClose = null, piece = 5, jitter = 3 } = {}) {
  const handles = new Map();
  let n = 0;
  const later = (fn, ...args) => setTimeout(fn, Math.floor(Math.random() * (jitter + 1)), ...args);
  const fileOf = (h) => files.get(handles.get(String(h)));
  return {
    files,
    _maxWriteLen: piece,
    _maxReadLen: piece,
    open(p, flags, attrs, cb) {
      if (typeof attrs === 'function') { cb = attrs; attrs = {}; }
      const exists = files.has(p);
      if (flags === 'wx' && exists) return later(cb, Object.assign(new Error('Failure'), { code: 4 }));
      if (flags === 'r' && !exists) return later(cb, Object.assign(new Error('No such file'), { code: 2 }));
      if (flags !== 'r') files.set(p, { data: Buffer.alloc(0), mode: attrs && attrs.mode });
      const h = Buffer.from(String(++n));
      handles.set(String(h), p);
      later(cb, null, h);
    },
    write(h, buf, off, len, pos, cb) {
      const f = fileOf(h);
      if (f.data.length < pos + len) { const b = Buffer.alloc(pos + len); f.data.copy(b); f.data = b; }
      buf.copy(f.data, pos, off, off + len);
      later(cb, null);
    },
    read(h, buf, off, len, pos, cb) {
      const f = fileOf(h);
      if (pos >= f.data.length) return later(cb, Object.assign(new Error('EOF'), { code: 1 }));
      const got = f.data.copy(buf, off, pos, Math.min(pos + len, f.data.length));
      later(cb, null, got, buf, pos);
    },
    fstat(h, cb) { later(cb, null, { size: fileOf(h).data.length }); },
    close(h, cb) {
      const p = handles.get(String(h)); handles.delete(String(h));
      if (onClose) onClose(p, files.get(p));
      later(cb, null);
    },
    openHandles: () => handles.size,
  };
}

module.exports = { fakeSftp };
