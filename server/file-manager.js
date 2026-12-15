// Remote file manager (Phase 2) - browse/upload/download/mkdir/rename/delete on a remote SSH host via SFTP.
// Connections are POOLED per server (ssh-pool.js): DockGate connects once and reuses the session for many
// operations - the FileZilla model - instead of a fresh SSH handshake per op. Local host is not handled here
// (Phase 3, deferred) - the route returns a "switch to a remote server" message for local.
const fs = require('fs');
const path = require('path');
const remoteExec = require('./remote-compose');  // execRemote + shq - reused so SSH-exec/quoting isn't duplicated
const pool = require('./ssh-pool');
const fast = require('./sftp-stream');           // many SFTP requests in flight: uploads/downloads at line speed
const { withSftp } = pool;                       // metadata ops go through the pooled connection
const crypto = require('crypto');

// SFTP status 3 = PERMISSION_DENIED. The UI then offers to do the same with sudo.
const isDenied = (e) => !!e && (e.code === 3 || /permission denied/i.test(String(e.message || '')));
const accessErr = (file) => Object.assign(new Error(`Permission denied: ${file} belongs to another user - open it with sudo`), { statusCode: 403, code: 'EACCES' });
const sudoErr = (out) => (/password is required|no tty present|askpass|a terminal is required/i.test(out)
  ? Object.assign(new Error('sudo asks this user for a password - DockGate needs passwordless sudo (the deploy user from Server Console > Setup has it)'), { statusCode: 403, code: 'SUDO' })
  : null);
const rand = () => crypto.randomBytes(5).toString('hex');

// Normalize a remote absolute path, resolving '.'/'..' segments (can't escape '/').
function normRemote(p) {
  const raw = ('/' + String(p == null ? '/' : p)).replace(/\\/g, '/');
  const parts = [];
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}
function joinRemote(dir, name) {
  // name is a single segment - strip any slashes to keep it inside dir
  const clean = String(name || '').replace(/[/\\]/g, '').trim();
  if (!clean || clean === '.' || clean === '..') throw Object.assign(new Error('Invalid name'), { statusCode: 400 });
  return normRemote(dir + '/' + clean);
}

// The remote user's home directory (absolute) - used as a friendly starting point for the folder picker.
function homeDir(server) {
  return withSftp(server, sftp => new Promise((resolve) => sftp.realpath('.', (e, abs) => resolve(e ? '/' : abs))));
}

async function listDir(server, p) {
  const dir = normRemote(p);
  const list = await withSftp(server, sftp => new Promise((resolve, reject) => sftp.readdir(dir, (e, l) => e ? reject(e) : resolve(l))));
  const entries = list.map(e => {
    const a = e.attrs;
    const type = a.isDirectory() ? 'dir' : (typeof a.isSymbolicLink === 'function' && a.isSymbolicLink() ? 'link' : 'file');
    // owner and group by name, from the ls-style long name the server sends with each entry
    const lp = String(e.longname || '').split(/\s+/);
    return { name: e.filename, type, size: a.size, mtime: a.mtime, mode: a.mode, uid: a.uid, gid: a.gid, owner: lp[2] || String(a.uid ?? ''), group: lp[3] || String(a.gid ?? '') };
  }).sort((x, y) => x.type === y.type ? x.name.localeCompare(y.name) : (x.type === 'dir' ? -1 : 1));
  return { path: dir, entries };
}

// Stream a remote file to an HTTP response. Connection stays open until the stream ends.
async function downloadTo(server, p, res) {
  const file = normRemote(p);
  const lease = await pool.acquire(server);
  return await new Promise((resolve, reject) => {
    let settled = false;
    // transport=true -> the connection is suspect (stream broke / client aborted) -> destroy the lease;
    // an app error (stat ENOENT) leaves the connection healthy -> just release it.
    const done = (err, transport) => {
      if (settled) return; settled = true;
      if (err) { transport ? pool.destroyLease(lease) : pool.release(lease); reject(err); }
      else { pool.release(lease); resolve(); }
    };
    lease.sftp.stat(file, (e2, st) => {
      if (e2) return done(e2, false);
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file).replace(/"/g, '')}"`);
      res.setHeader('Content-Type', 'application/octet-stream');
      if (st && st.size) res.setHeader('Content-Length', st.size);
      const rs = fast.readStream(lease.sftp, file);
      rs.on('error', (e) => done(e, true));
      rs.on('end', () => done());
      res.on('close', () => { if (!settled) done(new Error('client closed the connection'), true); }); // aborted mid-stream
      rs.pipe(res);
    });
  });
}

// Stream an incoming request body INTO a remote file (dir + filename).
// The body goes into a hidden file next to it (.<name>.dg-upload-<id>) and takes the real name only when all of it
// arrived: a cut upload never leaves a half file under the real name, and a file that is replaced stays as it was
// until then (its mode and owner are kept). When the folder is not writable but the file is, it is written in place.
// No data for UPLOAD_IDLE_MS stops the upload; a slow one that keeps sending runs as long as it takes.
const UPLOAD_IDLE_MS = Number(process.env.UPLOAD_IDLE_MS) || 2 * 60 * 1000;
const sftpCall = (sftp, fn, ...args) => new Promise((resolve, reject) => sftp[fn](...args, (e, v) => (e ? reject(e) : resolve(v))));
async function uploadFrom(server, dir, name, req) {
  const dest = joinRemote(dir, name);
  const folder = dest.replace(/\/[^/]*$/, '') || '/';
  const tmp = `${folder === '/' ? '' : folder}/.${path.basename(dest)}.dg-upload-${rand()}`;
  const lease = await pool.acquire(server);
  const sftp = lease.sftp;
  let target = tmp;
  let st = null;
  try {
    st = await sftpCall(sftp, 'stat', dest).catch((e) => { if (e.code === 2) return null; throw e; }); // 2 = no such file
    if (st && st.isDirectory()) throw Object.assign(new Error(`${dest} is a folder`), { statusCode: 409 });
    try { await sftpCall(sftp, 'close', await sftpCall(sftp, 'open', tmp, 'wx', st ? { mode: st.mode & 0o7777 } : {})); }
    catch (e) { if (isDenied(e) && st) target = dest; else throw isDenied(e) ? accessErr(dest) : e; }
  } catch (e) { pool.release(lease); throw e; }

  return await new Promise((resolve, reject) => {
    let settled = false, idle = null;
    const stopIdle = () => { if (idle) clearTimeout(idle); idle = null; };
    const fail = (err) => {
      if (settled) return; settled = true; stopIdle();
      // the write stream may still hold the file: the connection does not go back to the pool
      pool.destroyLease(lease);
      if (target === tmp) withSftp(server, s => sftpCall(s, 'unlink', tmp)).catch(() => {});
      reject(isDenied(err) ? accessErr(dest) : err);
    };
    const finish = async () => {
      if (settled) return;
      stopIdle();
      try {
        if (target === tmp) {
          if (st) {
            await sftpCall(sftp, 'chmod', tmp, st.mode & 0o7777).catch(() => {});
            await sftpCall(sftp, 'setstat', tmp, { uid: st.uid, gid: st.gid }).catch(() => {}); // only root may give it away
          }
          if (typeof sftp.ext_openssh_rename === 'function') await sftpCall(sftp, 'ext_openssh_rename', tmp, dest);
          else if (!st) await sftpCall(sftp, 'rename', tmp, dest);
          else {
            const r = await remoteExec.execRemote(server, `mv -f ${remoteExec.shq(tmp)} ${remoteExec.shq(dest)}`);
            if (r.code !== 0) throw new Error(String(r.stderr || r.stdout || 'rename failed').trim());
          }
        }
      } catch (e) { return fail(e); }
      if (settled) return; // failed while the file was being renamed
      settled = true; pool.release(lease); resolve({ path: dest, atomic: target === tmp });
    };
    const kick = () => {
      stopIdle();
      idle = setTimeout(() => {
        fail(Object.assign(new Error(`No data arrived for ${Math.round(UPLOAD_IDLE_MS / 1000)} seconds - the upload was stopped`), { statusCode: 408 }));
        req.destroy();
      }, UPLOAD_IDLE_MS);
    };
    const ws = fast.writeStream(sftp, target);
    ws.on('error', fail);
    ws.on('finish', finish);
    req.on('data', kick);
    req.on('error', fail);
    req.on('aborted', () => fail(new Error('upload aborted')));
    kick();
    req.pipe(ws);
  });
}

async function mkdir(server, dir, name, opts = {}) {
  const target = joinRemote(dir, name);
  // Idempotent when opts.ensure (used by folder upload): treat an already-existing DIRECTORY as success.
  // SFTP v3 (OpenSSH) returns a generic SSH_FX_FAILURE for "already exists" - indistinguishable by code from
  // other errors - so we confirm with stat() (OpenSSH's own try-mkdir-then-stat pattern).
  const existed = await withSftp(server, sftp => new Promise((resolve, reject) => {
    sftp.mkdir(target, (e) => {
      if (!e) return resolve(false);              // freshly created
      if (!opts.ensure) return reject(e);         // strict (manual "+ Folder"): surface the error as before
      sftp.stat(target, (e2, st) => {
        if (!e2 && st.isDirectory()) return resolve(true);   // already a directory -> success
        if (!e2) return reject(Object.assign(new Error('A file with that name already exists'), { statusCode: 409 }));
        reject(e);                                            // truly missing / other -> the original mkdir error
      });
    });
  }));
  return { path: target, existed };
}
async function rename(server, oldPath, newPath) {
  const o = normRemote(oldPath), n = normRemote(newPath);
  await withSftp(server, sftp => new Promise((resolve, reject) => sftp.rename(o, n, (e) => e ? reject(e) : resolve())));
  return { from: o, to: n };
}
async function remove(server, p, isDir) {
  const target = normRemote(p);
  if (target === '/') throw Object.assign(new Error('Refusing to delete /'), { statusCode: 400 });
  await withSftp(server, sftp => new Promise((resolve, reject) => {
    const cb = (e) => e ? reject(e) : resolve();
    if (isDir) sftp.rmdir(target, cb); else sftp.unlink(target, cb);
  }));
  return { path: target };
}

// Recursively list a remote directory (flat, sorted) - for the project Files tree on a remote host.
function listTree(server, baseDir) {
  const base = normRemote(baseDir);
  return withSftp(server, sftp => new Promise((resolve, reject) => {
    const out = [];
    const walk = (dir, rel, cb) => {
      sftp.readdir(dir, (e, list) => {
        if (e) return cb(e);
        let i = 0;
        const next = () => {
          if (i >= list.length) return cb();
          const ent = list[i++];
          const r = rel ? rel + '/' + ent.filename : ent.filename;
          // A subdir we can't read (EACCES - e.g. a root-owned bind-mount dir, or .ssh) must NOT kill the
          // whole listing: list it, but skip its children and continue with the siblings.
          if (ent.attrs.isDirectory()) { out.push({ path: r, type: 'dir', size: 0 }); walk(dir + '/' + ent.filename, r, () => next()); }
          else { out.push({ path: r, type: 'file', size: ent.attrs.size }); next(); }
        };
        next();
      });
    };
    walk(base, '', (e) => e ? reject(e) : resolve(out.sort((a, b) => a.path.localeCompare(b.path))));
  }));
}

// Read a remote file as text (binary/oversized -> metadata only), for the in-project editor.
function readFileText(server, p, { sudo = false } = {}) {
  const file = normRemote(p);
  if (sudo) return readFileSudo(server, file);
  return withSftp(server, sftp => new Promise((resolve, reject) => {
    sftp.stat(file, (e, st) => {
      if (e) return reject(isDenied(e) ? accessErr(file) : e);
      const size = st.size;
      if (size > 2 * 1024 * 1024) return resolve({ isBinary: true, size });
      const chunks = [];
      const rs = sftp.createReadStream(file);
      rs.on('data', d => chunks.push(d));
      rs.on('error', (err) => reject(isDenied(err) ? accessErr(file) : err));
      rs.on('end', () => {
        const buf = Buffer.concat(chunks);
        const isBinary = buf.subarray(0, 8000).includes(0);
        resolve(isBinary ? { isBinary: true, size, mtime: st.mtime } : { isBinary: false, size, mtime: st.mtime, content: buf.toString('utf8') });
      });
    });
  }));
}

// A file read with sudo (root-owned configs): size and time first, then the content as base64.
async function readFileSudo(server, file) {
  const q = remoteExec.shq(file);
  const st = await remoteExec.execRemote(server, `sudo -n stat -c '%s %Y' ${q} 2>&1`);
  const out = String(st.stdout || st.stderr || '');
  if (st.code !== 0) throw sudoErr(out) || Object.assign(new Error(`sudo could not read ${file}: ${out.trim().slice(0, 200)}`), { statusCode: 404 });
  const [size, mtime] = out.trim().split(/\s+/).map(Number);
  if (size > 2 * 1024 * 1024) return { isBinary: true, size, mtime, sudo: true };
  const r = await remoteExec.execRemote(server, `sudo -n base64 -w0 ${q} 2>/dev/null || sudo -n base64 ${q} | tr -d '\\n'`);
  if (r.code !== 0) throw Object.assign(new Error(`sudo could not read ${file}`), { statusCode: 500 });
  const buf = Buffer.from(String(r.stdout || '').trim(), 'base64');
  const isBinary = buf.subarray(0, 8000).includes(0);
  return isBinary ? { isBinary: true, size, mtime, sudo: true } : { isBinary: false, size, mtime, sudo: true, content: buf.toString('utf8') };
}

const changedErr = (file) => Object.assign(new Error(`${file} changed on the server after you opened it - reload it, or save anyway`), { statusCode: 409, code: 'CHANGED' });

/**
 * Write text to a remote file without ever leaving it half written: the content goes to a temporary file next to
 * it, which gets the file's mode (and owner, where the user may set it), then replaces the file in one rename.
 * When the file belongs to someone else and its owner can not be kept, it is written in place instead (its owner
 * and mode stay) - a config owned by www-data must not become the SSH user's.
 * opts: { sudo, baseMtime (mtime when it was opened: a newer one means someone changed it), force }
 */
function writeFileText(server, p, content, opts = {}) {
  const file = normRemote(p);
  if (opts.sudo) return writeFileSudo(server, file, content, opts);
  const data = Buffer.from(String(content), 'utf8');
  const dir = file.replace(/\/[^/]*$/, '') || '/', base = file.split('/').pop();
  const tmp = `${dir === '/' ? '' : dir}/.${base}.dg-${rand()}`;
  return withSftp(server, sftp => new Promise((resolve, reject) => {
    const fail = (e) => reject(isDenied(e) ? accessErr(file) : e);
    const inPlace = () => { const ws = sftp.createWriteStream(file); ws.on('close', () => resolve({ atomic: false })); ws.on('error', fail); ws.end(data); };
    sftp.stat(file, (se, st) => {
      if (se && se.code !== 2) return fail(se); // 2 = no such file: a new file
      if (st && opts.baseMtime && !opts.force && Number(opts.baseMtime) !== st.mtime) return reject(changedErr(file));
      const ws = sftp.createWriteStream(tmp, st ? { mode: st.mode & 0o7777 } : {});
      ws.on('error', (e) => { if (isDenied(e) && st) return inPlace(); fail(e); }); // folder not writable, file is: in place
      ws.on('close', () => {
        const swap = () => {
          const done = (e) => { if (e) { sftp.unlink(tmp, () => {}); return fail(e); } resolve({ atomic: true }); };
          if (typeof sftp.ext_openssh_rename === 'function') sftp.ext_openssh_rename(tmp, file, (e) => { if (!e) return done(); remoteExec.execRemote(server, `mv -f ${remoteExec.shq(tmp)} ${remoteExec.shq(file)}`).then(r => done(r.code === 0 ? null : new Error(r.stdout || 'rename failed'))).catch(done); });
          else remoteExec.execRemote(server, `mv -f ${remoteExec.shq(tmp)} ${remoteExec.shq(file)}`).then(r => done(r.code === 0 ? null : new Error(r.stdout || 'rename failed'))).catch(done);
        };
        if (!st) return swap();
        sftp.chmod(tmp, st.mode & 0o7777, () => {
          sftp.stat(tmp, (te, tst) => {
            if (!te && (tst.uid !== st.uid || tst.gid !== st.gid)) {
              return sftp.setstat(tmp, { uid: st.uid, gid: st.gid }, (ce) => {
                if (!ce) return swap();
                sftp.unlink(tmp, () => inPlace()); // can not keep its owner: write it in place
              });
            }
            swap();
          });
        });
      });
      ws.end(data);
    });
  }));
}

/** The same with sudo: owner and mode of the file are kept, then one rename (mv) puts it in place. */
async function writeFileSudo(server, file, content, opts = {}) {
  const q = remoteExec.shq(file);
  if (opts.baseMtime && !opts.force) {
    const st = await remoteExec.execRemote(server, `sudo -n stat -c '%Y' ${q} 2>/dev/null`);
    if (st.code === 0 && Number(String(st.stdout).trim()) !== Number(opts.baseMtime)) throw changedErr(file);
  }
  const up = `/tmp/.dg-edit-${rand()}`;
  await withSftp(server, sftp => new Promise((resolve, reject) => { const ws = sftp.createWriteStream(up, { mode: 0o600 }); ws.on('close', resolve); ws.on('error', reject); ws.end(Buffer.from(String(content), 'utf8')); }));
  const T = remoteExec.shq(`${file}.dg-${rand()}`), U = remoteExec.shq(up);
  const script = `O=""; M=""; if sudo -n test -e ${q}; then O=$(sudo -n stat -c '%u:%g' ${q}); M=$(sudo -n stat -c '%a' ${q}); fi; `
    + `sudo -n cp ${U} ${T} && { [ -z "$O" ] || { sudo -n chown "$O" ${T} && sudo -n chmod "$M" ${T}; }; } && sudo -n mv -f ${T} ${q}; rc=$?; rm -f ${U}; sudo -n rm -f ${T} 2>/dev/null; exit $rc`;
  const r = await remoteExec.execRemote(server, `${script} 2>&1`);
  if (r.code !== 0) throw sudoErr(String(r.stdout || '')) || Object.assign(new Error(`sudo could not save ${file}: ${String(r.stdout || '').trim().slice(0, 200)}`), { statusCode: 500 });
  return { atomic: true, sudo: true };
}

// ---- permissions ----
const MODE_RE = /^[0-7]{3,4}$/;
const NAME_RE = /^([a-z_][a-z0-9_.-]{0,31}\$?|\d{1,10})$/i;
/** chmod a path (recursive for a folder when asked). Without sudo a denied change says so (403 EACCES). */
async function chmod(server, p, mode, { recursive = false, sudo = false } = {}) {
  const file = normRemote(p);
  if (!MODE_RE.test(String(mode))) throw Object.assign(new Error('Mode: 3 or 4 octal digits, e.g. 644 or 0755'), { statusCode: 400 });
  const r = await remoteExec.execRemote(server, `${sudo ? 'sudo -n ' : ''}chmod ${recursive ? '-R ' : ''}${mode} ${remoteExec.shq(file)} 2>&1`);
  if (r.code !== 0) {
    const out = String(r.stdout || '');
    if (!sudo && /not permitted|permission denied/i.test(out)) throw accessErr(file);
    throw sudoErr(out) || Object.assign(new Error(`chmod failed: ${out.trim().slice(0, 200)}`), { statusCode: 500 });
  }
  return { path: file, mode };
}
/** chown a path to user[:group] - needs root, so it runs with sudo (passwordless). */
async function chown(server, p, owner, group, { recursive = false } = {}) {
  const file = normRemote(p);
  if (!NAME_RE.test(String(owner || '')) || (group && !NAME_RE.test(String(group)))) throw Object.assign(new Error('Owner and group: a user / group name or number'), { statusCode: 400 });
  const r = await remoteExec.execRemote(server, `sudo -n chown ${recursive ? '-R ' : ''}${owner}${group ? `:${group}` : ''} ${remoteExec.shq(file)} 2>&1`);
  if (r.code !== 0) { const out = String(r.stdout || ''); throw sudoErr(out) || Object.assign(new Error(`chown failed: ${out.trim().slice(0, 200)}`), { statusCode: 500 }); }
  return { path: file, owner, group: group || null };
}

// ---- Heavier ops that need a shell (SFTP has no copy / recursive-delete / archive) ----

// Recursively delete a path. Tries the SSH user first; if root-owned leftovers block it (Docker bind-mount
// data dirs created as root), falls back to a throwaway root container - same trick as removeRemoteDir.
async function removeRecursive(server, p) {
  const target = normRemote(p);
  if (target === '/' || target.split('/').filter(Boolean).length < 1) {
    throw Object.assign(new Error('Refusing to delete an unsafe path'), { statusCode: 400 });
  }
  const r = await remoteExec.execRemote(server, `rm -rf ${remoteExec.shq(target)} 2>&1`);
  if (r.code === 0) return { path: target };
  // Root-owned leftovers -> escalate via a root container, but only for a deep path (≥3 segments) so a
  // system/home root can never be mounted-and-wiped.
  if (target.split('/').filter(Boolean).length < 3) {
    throw Object.assign(new Error('Delete failed: ' + (r.stdout || r.stderr || '').trim()), { statusCode: 500 });
  }
  const parent = target.replace(/\/[^/]+$/, '') || '/';
  const base = target.split('/').pop();
  const dr = await remoteExec.execRemote(server, `docker run --rm -v ${remoteExec.shq(parent)}:/t alpine rm -rf ${remoteExec.shq('/t/' + base)} 2>&1`);
  if (dr.code !== 0) throw Object.assign(new Error('Delete failed (SSH user + root container both denied): ' + (dr.stdout || dr.stderr || r.stdout || '').trim()), { statusCode: 500 });
  return { path: target };
}

// Copy a file or directory (cp -a -> recursive + preserves attrs/timestamps). dest is the full target path.
async function copy(server, src, dest) {
  const s = normRemote(src), d = normRemote(dest);
  if (s === d) throw Object.assign(new Error('Source and destination are the same'), { statusCode: 400 });
  const r = await remoteExec.execRemote(server, `cp -a ${remoteExec.shq(s)} ${remoteExec.shq(d)} 2>&1`);
  if (r.code !== 0) throw Object.assign(new Error('Copy failed: ' + (r.stdout || r.stderr || '').trim()), { statusCode: 500 });
  return { from: s, to: d };
}

// Move/rename a file or directory (mv -f -> works across directories where SFTP rename may fail).
async function move(server, src, dest) {
  const s = normRemote(src), d = normRemote(dest);
  if (s === d) throw Object.assign(new Error('Source and destination are the same'), { statusCode: 400 });
  const r = await remoteExec.execRemote(server, `mv -f ${remoteExec.shq(s)} ${remoteExec.shq(d)} 2>&1`);
  if (r.code !== 0) throw Object.assign(new Error('Move failed: ' + (r.stdout || r.stderr || '').trim()), { statusCode: 500 });
  return { from: s, to: d };
}

// Stream a .tar.gz of a remote directory to an HTTP response so whole folders can be downloaded.
async function archiveDirTo(server, dir, res) {
  const target = normRemote(dir);
  const parent = target.replace(/\/[^/]+$/, '') || '/';
  const base = target.split('/').pop() || 'archive';
  // on a connection of the server's pool (it opened one of its own - a login per download). Given back when tar has
  // sent everything; dropped when the download stops halfway, so the next job never gets a connection still busy.
  const lease = await pool.acquire(server);
  return new Promise((resolve, reject) => {
    let settled = false, tar = null;
    const finish = (err, giveBack) => {
      if (settled) return; settled = true;
      if (giveBack && lease.alive) pool.release(lease); else pool.destroyLease(lease);
      err ? reject(err) : resolve();
    };
    res.on('close', () => { if (!settled) { try { tar && tar.destroy(); } catch (e) { /* already closed */ } finish(new Error('the download was stopped'), false); } });
    lease.conn.exec(`tar czf - -C ${remoteExec.shq(parent)} ${remoteExec.shq(base)}`, (err, stream) => {
      if (err) return finish(err, pool.isTransportError(err) ? false : true);
      tar = stream;
      res.setHeader('Content-Disposition', `attachment; filename="${base.replace(/"/g, '')}.tar.gz"`);
      res.setHeader('Content-Type', 'application/gzip');
      stream.on('error', (e) => finish(e, false));
      stream.on('end', () => finish(null, true));
      stream.stderr.on('data', () => {}); // ignore tar's "Removing leading /" notices
      stream.pipe(res);
    });
  });
}

// ── Archive extraction (unzip / untar an uploaded archive on the remote host) ─────────────────────────
// Safe by construction: extracts into a NEW subfolder (default) via shell tools over SSH, with a hard
// timeout, tar's built-in '..'-rejection (no -P), and a post-extract symlink-containment scan. Zip uses
// only sanitizing extractors (unzip / python3 -m zipfile / bsdtar) - never an unguarded 7z/jar.
function classifyArchive(name) {
  const n = (name || '').toLowerCase();
  if (/\.(tar\.gz|tgz)$/.test(n)) return 'tgz';
  if (/\.(tar\.bz2|tbz2)$/.test(n)) return 'tbz2';
  if (/\.(tar\.xz|txz)$/.test(n)) return 'txz';
  if (/\.tar$/.test(n)) return 'tar';
  if (/\.zip$/.test(n)) return 'zip';
  if (/\.gz$/.test(n)) return 'gz';
  return null;
}
function mimeToKind(m) {
  if (/application\/zip/.test(m)) return 'zip';
  if (/application\/x-tar/.test(m)) return 'tar';
  if (/application\/(gzip|x-gzip)/.test(m)) return 'tgz';   // assume tar.gz; a bare .gz keeps its 'gz' extension path
  if (/application\/x-bzip2/.test(m)) return 'tbz2';
  if (/application\/x-xz/.test(m)) return 'txz';
  return null;
}
async function pickZipTool(server, run = remoteExec.execRemote) {
  // First available SANITIZING zip extractor (unzip refuses out-of-dir; python zipfile sanitizes; bsdtar rejects '..').
  const r = await run(server, `for t in unzip python3 bsdtar; do command -v "$t" >/dev/null 2>&1 && { echo "$t"; break; }; done`);
  return (r.stdout || '').trim() || null;
}

/**
 * Extract an archive on the remote host. opts: { here?, overwrite?, deleteAfter? }.
 * Default destination = a new subfolder named after the archive (safest). Returns { path: destDir }.
 */
async function extract(server, archivePath, opts = {}, run = remoteExec.execRemote) { // run: (server, cmd) -> { code, stdout, stderr }; the local file manager passes its own
  const src = normRemote(archivePath);
  const cwd = src.replace(/\/[^/]+$/, '') || '/';
  const base = src.split('/').pop() || 'archive';
  const shq = remoteExec.shq;
  const A = shq(src);

  // Classify by extension; fall back to magic bytes for unknown names.
  let kind = classifyArchive(base);
  if (!kind) {
    try { const m = await run(server, `file -b --mime-type ${A} 2>/dev/null`); kind = mimeToKind((m.stdout || '').trim()); } catch (e) {}
  }
  if (!kind) throw Object.assign(new Error('Not a recognized archive (.zip, .tar, .tar.gz, .tar.bz2, .tar.xz, .gz)'), { statusCode: 400 });

  // Destination: a fresh subfolder named after the archive (default) or the current folder ("here").
  const stem = base.replace(/\.(tar\.(gz|bz2|xz)|tgz|tbz2|txz|tar|zip|gz)$/i, '') || 'extracted';
  const dest = opts.here ? cwd : joinRemote(cwd, stem);
  if (dest === '/' || dest.split('/').filter(Boolean).length < 1) throw Object.assign(new Error('Refusing to extract to the filesystem root'), { statusCode: 400 });
  const D = shq(dest);

  // Subfolder mode: refuse a non-empty existing target unless overwrite was chosen.
  if (!opts.here && !opts.overwrite) {
    const chk = await run(server, `test -d ${D} && [ -n "$(ls -A ${D} 2>/dev/null)" ] && echo NONEMPTY || true`);
    if ((chk.stdout || '').includes('NONEMPTY')) throw Object.assign(new Error(`"${stem}" already exists and isn't empty - pick "overwrite" or a different archive name`), { statusCode: 409 });
  }

  const T = 600; // hard 10-min timeout (execRemote itself has no per-command timeout)
  let cmd;
  if (kind === 'zip') {
    const tool = await pickZipTool(server, run);
    if (!tool) throw Object.assign(new Error("No safe zip extractor on this server - install 'unzip' or 'python3', or upload a .tar.gz instead"), { statusCode: 422 });
    if (tool === 'unzip') cmd = `mkdir -p ${D} && timeout ${T} unzip ${opts.overwrite ? '-o' : '-n'} ${A} -d ${D} 2>&1`;
    else if (tool === 'python3') cmd = `mkdir -p ${D} && timeout ${T} python3 -m zipfile -e ${A} ${D} 2>&1`;
    else cmd = `mkdir -p ${D} && timeout ${T} bsdtar -x -C ${D} -f ${A} 2>&1`;
  } else if (kind === 'gz') {
    const out = shq(joinRemote(dest, base.replace(/\.gz$/i, '') || 'file'));
    cmd = `mkdir -p ${D} && timeout ${T} sh -c ${shq(`gzip -dc ${A} > ${out}`)} 2>&1`;
  } else {
    // -k = don't overwrite existing files (both GNU & busybox tar). No --no-same-owner (busybox lacks the
    // long option; it's a no-op for non-root anyway). tar rejects '..' members itself; -C confines output.
    const flag = kind === 'tgz' ? 'xzf' : kind === 'tbz2' ? 'xjf' : kind === 'txz' ? 'xJf' : 'xf';
    cmd = `mkdir -p ${D} && timeout ${T} tar ${opts.overwrite ? '' : '-k'} -C ${D} -${flag} ${A} 2>&1`;
  }

  const cleanup = async () => { if (!opts.here) await run(server, `rm -rf ${D} 2>&1`).catch(() => {}); };
  const r = await run(server, cmd);
  if (r.code !== 0) {
    await cleanup();
    throw Object.assign(new Error('Extract failed: ' + ((r.stdout || r.stderr || '').trim() || `exit ${r.code}`)), { statusCode: 500 });
  }

  // Containment scan: reject if the archive left any symlink pointing OUTSIDE the destination (tar/zip
  // block writes through symlinks but can still materialize an attacker-chosen out-of-tree symlink).
  const scan = await run(server, `RD=$(readlink -f ${D}); find ${D} -type l 2>/dev/null | while IFS= read -r l; do t=$(readlink -f "$l" 2>/dev/null); case "$t" in "$RD"|"$RD"/*) ;; *) echo BAD ;; esac; done`);
  if ((scan.stdout || '').includes('BAD')) {
    await cleanup();
    throw Object.assign(new Error('Extract blocked: the archive contains a symlink pointing outside the target folder (possible attack)'), { statusCode: 400 });
  }

  if (opts.deleteAfter) await run(server, `rm -f ${A} 2>&1`).catch(() => {});
  return { path: dest, kind };
}

module.exports = {
  listDir, downloadTo, uploadFrom, mkdir, rename, remove, normRemote, joinRemote, homeDir, listTree,
  readFileText, writeFileText, chmod, chown, removeRecursive, copy, move, archiveDirTo, extract, classifyArchive,
};
