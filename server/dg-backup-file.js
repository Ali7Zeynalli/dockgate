'use strict';
/**
 * The DockGate backup file (Settings > Backup): a gzip tar, encrypted as one stream with a password.
 *
 *   "DOCKGATE-BACKUP\n" (16) | format (1) | scrypt salt (16) | iv (12) | password check (16) | AES-256-GCM data | tag (16)
 *
 * The scrypt cost belongs to the format number, never to the file (a file could otherwise ask for any amount of
 * memory). The password check tells a wrong password from a damaged file. Everything is streamed: DockGate's container
 * has 256 MB of memory. Nothing is unpacked before the tag of the whole file was checked.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const MAGIC = Buffer.from('DOCKGATE-BACKUP\n', 'latin1');
const FORMAT = 2; // 2 (2.93.166): the old copies (backups/) and every other file of the data folder (other/) are in it too; 1 is still read
const SCRYPT = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }; // 32 MB, the cost OWASP lists for scrypt
const HEAD_LEN = 16 + 1 + 16 + 12 + 16, TAG_LEN = 16;
const MIN_PASSWORD = 10;
const CHUNK = 1024 * 1024;
// the only names a backup holds at its top
const FILES = new Set(['manifest.json', 'db.sqlite', 'git-connect.json']);
const FOLDERS = new Set(['ssh-keys', 'compose', 'compose-overrides', 'swarm-backups', 'git-connect-backups', 'git-deploy-keys', 'backups', 'other']);

const fail = (code, message) => Object.assign(new Error(message), { code, statusCode: 400 });
const damaged = (why) => fail('DAMAGED', `The backup file is damaged${why ? ` (${why})` : ''}. Nothing was changed.`);

function checkPassword(password) {
  if (String(password || '').length < MIN_PASSWORD) throw fail('PASSWORD', `The backup password needs at least ${MIN_PASSWORD} characters`);
}
/** { key, check } from the password: the encryption key, and what tells a wrong password. */
async function derive(password, salt) {
  const k = await new Promise((res, rej) => crypto.scrypt(String(password), salt, 64, SCRYPT, (e, out) => (e ? rej(e) : res(out))));
  return { key: k.subarray(0, 32), check: crypto.createHash('sha256').update(k.subarray(32)).digest().subarray(0, 16) };
}

/** Encrypt the file src (a gzip tar) into out. */
async function encryptStream(input, out, password) {
  checkPassword(password);
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const { key, check } = await derive(password, salt);
  const head = Buffer.concat([MAGIC, Buffer.from([FORMAT]), salt, iv, check]);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(head);
  let first = true;
  const frame = new Transform({
    transform(chunk, _enc, cb) { if (first) { first = false; this.push(head); } cb(null, chunk); },
    flush(cb) { if (first) this.push(head); this.push(cipher.getAuthTag()); cb(); },
  });
  try { await pipeline(input, cipher, frame, fs.createWriteStream(out, { mode: 0o600, flags: 'wx' })); }
  catch (e) { fs.rmSync(out, { force: true }); throw e; }
}
const encryptFile = ({ src, out, password }) => encryptStream(fs.createReadStream(src), out, password);

/** Check the password and the whole file; writes the gzip tar to out. Throws NOT_A_BACKUP / NEWER_FORMAT / WRONG_PASSWORD / DAMAGED. */
async function decryptFile({ file, out, password }) {
  const size = fs.statSync(file).size;
  const head = Buffer.alloc(HEAD_LEN), tag = Buffer.alloc(TAG_LEN);
  const fd = fs.openSync(file, 'r');
  try {
    const n = fs.readSync(fd, head, 0, HEAD_LEN, 0);
    if (n < MAGIC.length || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw fail('NOT_A_BACKUP', 'This is not a DockGate backup file');
    if (head[16] < 1) throw damaged('an unknown format');
    if (head[16] > FORMAT) throw fail('NEWER_FORMAT', 'This backup was made by a newer DockGate. Update this DockGate first.');
    if (size < HEAD_LEN + TAG_LEN) throw damaged('it is cut');
    fs.readSync(fd, tag, 0, TAG_LEN, size - TAG_LEN);
  } finally { fs.closeSync(fd); }
  const { key, check } = await derive(password, head.subarray(17, 33));
  if (!crypto.timingSafeEqual(check, head.subarray(45, 61))) throw fail('WRONG_PASSWORD', 'Wrong backup password');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(33, 45));
  decipher.setAAD(head); decipher.setAuthTag(tag);
  try {
    await pipeline(fs.createReadStream(file, { start: HEAD_LEN, end: Math.max(HEAD_LEN, size - TAG_LEN - 1) }), decipher, fs.createWriteStream(out, { mode: 0o600, flags: 'wx' }));
  } catch (e) {
    fs.rmSync(out, { force: true });
    if (e.code === 'ENOSPC') throw e;
    throw damaged('its content does not match its checksum');
  }
}

/** Write one file into the tar with exactly `size` bytes (a live log may shrink or grow meanwhile). Returns size, null when it could not be read. */
async function addFile(pack, wait, e, warnings) {
  let fd, st;
  try { fd = fs.openSync(e.file, 'r'); st = fs.fstatSync(fd); }
  catch (x) { warnings.push(`${e.name} could not be read (${x.code || x.message})`); return null; }
  const size = e.size === undefined ? st.size : e.size;
  try {
    let ended = null, onEnd = null;
    const entry = pack.entry({ name: e.name, size, mode: st.mode & 0o7777, uid: st.uid, gid: st.gid, mtime: st.mtime }, (x) => { ended = { x }; if (onEnd) onEnd(); });
    const buf = Buffer.alloc(Math.min(CHUNK, Math.max(size, 1)));
    let left = size, short = false;
    while (left > 0) {
      const want = Math.min(left, buf.length);
      let n = 0;
      if (!short) { n = await new Promise((res, rej) => fs.read(fd, buf, 0, want, null, (x, got) => (x ? rej(x) : res(got)))); if (!n) short = true; }
      const part = short ? Buffer.alloc(want) : Buffer.from(buf.subarray(0, n));
      left -= part.length;
      if (!entry.write(part)) await wait((res) => entry.once('drain', res));
    }
    if (short) warnings.push(`${e.name} changed while it was copied`);
    entry.end();
    if (!ended) await wait((res) => { onEnd = res; }); // the next entry may only start after this one
    if (ended.x) throw ended.x;
    return size;
  } finally { fs.closeSync(fd); }
}

/**
 * Make a backup file. entries: an (async) iterable of { name, file | data | link | dir, mode? }.
 * Returns { size, warnings, contents } - warnings name what could not be copied; contents: the files and bytes of each
 * name at the top (before they are compressed).
 */
async function pack({ out, password, entries }) {
  checkPassword(password);
  const warnings = [], contents = new Map();
  const tar = require('tar-stream').pack();
  // one error listener for all files: what waits now fails when the archive does (a full disk)
  let broken = null, waiting = null;
  tar.on('error', (e) => { broken = e; if (waiting) waiting(e); });
  const wait = (start) => new Promise((res, rej) => {
    if (broken) return rej(broken);
    waiting = rej; start(() => { waiting = null; res(); });
  });
  const gz = zlib.createGzip();
  const writing = encryptStream(tar.pipe(gz), out, password);
  const filling = (async () => {
    for await (const e of entries) {
      if (e.link !== undefined) tar.entry({ name: e.name, type: 'symlink', linkname: e.link });
      else if (e.dir) tar.entry({ name: e.name, type: 'directory', mode: e.mode, uid: e.uid, gid: e.gid });
      else if (e.data !== undefined) tar.entry({ name: e.name, mode: 0o600 }, Buffer.from(e.data));
      else {
        const bytes = await addFile(tar, wait, e, warnings);
        if (bytes === null) continue;
        const top = e.name.split('/')[0], c = contents.get(top) || { name: top, files: 0, bytes: 0 };
        c.files++; c.bytes += bytes; contents.set(top, c);
      }
    }
    tar.finalize();
  })();
  // a failure on either side ends the other (a full disk must not leave the filler waiting)
  filling.catch((e) => gz.destroy(e));
  writing.catch((e) => tar.destroy(e));
  const [w, f] = await Promise.allSettled([writing, filling]);
  if (f.status === 'rejected') { fs.rmSync(out, { force: true }); throw f.reason; }
  if (w.status === 'rejected') throw w.reason;
  return { size: fs.statSync(out).size, warnings, contents: [...contents.values()] };
}

/** The safe relative path of an entry, or a DAMAGED error. */
function entryPath(name) {
  const s = String(name).replace(/\/+$/, '');
  const parts = s.split('/');
  if (!s || s.startsWith('/') || s.includes('\0') || parts.some(p => p === '' || p === '.' || p === '..')) throw damaged('an unsafe file name');
  if (parts.length === 1 ? !(FILES.has(s) || FOLDERS.has(s)) : !FOLDERS.has(parts[0])) throw damaged('a file that does not belong in it');
  return parts;
}

/**
 * Open a backup into the new folder dir. The password and the checksum of the whole file are checked first; a refused
 * file leaves nothing behind. Links are made last, so no file can be written through one.
 */
async function unpack({ file, password, dir }) {
  const plain = `${dir}.tgz`;
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  try {
    await decryptFile({ file, out: plain, password });
    fs.mkdirSync(dir, { mode: 0o700 });
    const root = typeof process.getuid === 'function' && process.getuid() === 0;
    const links = [], modes = [];
    const made = new Set();
    const folder = (parts) => { const p = parts.join('/'); if (parts.length && !made.has(p)) { fs.mkdirSync(path.join(dir, p), { recursive: true, mode: 0o700 }); made.add(p); } };
    const ex = require('tar-stream').extract();
    ex.on('entry', (h, stream, next) => {
      (async () => {
        const parts = entryPath(h.name), abs = path.join(dir, ...parts);
        const owner = (p) => { if (root && Number.isInteger(h.uid) && Number.isInteger(h.gid)) fs.lchownSync(p, h.uid, h.gid); };
        if (h.type === 'directory') { folder(parts); owner(abs); modes.push([abs, h.mode]); stream.resume(); return; }
        if (parts.length === 1 && !FILES.has(parts[0])) throw damaged('a file that does not belong in it');
        folder(parts.slice(0, -1));
        if (h.type === 'symlink') { links.push([abs, String(h.linkname)]); stream.resume(); return; }
        if (h.type !== 'file') throw damaged(`an entry of the type ${h.type}`);
        if (links.some(([l]) => abs === l || abs.startsWith(l + path.sep))) throw damaged('a file written through a link');
        await pipeline(stream, fs.createWriteStream(abs, { flags: 'wx', mode: 0o600 }));
        owner(abs); fs.chmodSync(abs, (h.mode || 0o600) & 0o7777);
      })().then(() => next(), (e) => next(e));
    });
    await pipeline(fs.createReadStream(plain), zlib.createGunzip(), ex);
    for (const [abs, to] of links) fs.symlinkSync(to, abs);
    for (const [abs, mode] of modes.reverse()) if (mode) fs.chmodSync(abs, mode & 0o7777);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    if (e.code === 'EEXIST' || /^Z_|Invalid tar|Unexpected end/.test(`${e.code} ${e.message}`)) throw damaged('its archive can not be read');
    throw e;
  } finally { fs.rmSync(plain, { force: true }); }
}

module.exports = { pack, unpack, encryptFile, checkPassword, MIN_PASSWORD, FORMAT, FOLDERS, FILES };
