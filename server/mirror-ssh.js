'use strict';
/**
 * Deploy Phase 2b: the server side of the mirror (server/mirror.js) over SSH. Hashes come from one `sha256sum` exec
 * per batch of names (only the names DockGate knows - a data folder of gigabytes is never read), files go over one
 * SFTP session with their mode bits (an entrypoint.sh stays executable).
 */
const fs = require('fs');
const path = require('path');
const remoteCompose = require('./remote-compose');
const fast = require('./sftp-stream');

const BATCH = 200;
const shq = (s) => remoteCompose.shq(s);

/**
 * `sha256sum` output -> { rel: sha }; "./x" and "*x" (binary mode) both mean x; a line marked "X " is a file the
 * server can execute (its value gets ":x", like the engine's fileKey); other lines are ignored.
 */
function parseSums(stdout) {
  const out = {};
  for (const line of String(stdout || '').split('\n')) {
    const m = /^(X )?([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (m) out[m[3].replace(/^\.\//, '')] = m[2] + (m[1] ? ':x' : '');
  }
  return out;
}

/**
 * The shell that checks `rels` in `base`: a missing folder answers nothing (every file goes up again); per name
 * "L <rel>" when it is a link or its nearest existing parent leads outside the folder (a container can swap a file for
 * a link to /etc/passwd - DockGate must not write or read through it), "U <rel>" when it is not readable, else the
 * sha256sum line; "END" last, so an answer cut short is never read as "these files are gone".
 */
function hashScript(base, rels) {
  return `cd ${shq(base)} 2>/dev/null || { echo END; exit 0; }; B=$(pwd -P); for f in ${rels.map(shq).join(' ')}; do `
    + `p=$f; while [ ! -e "$p" ] && [ ! -L "$p" ] && [ "$p" != . ] && [ "$p" != / ]; do p=$(dirname -- "$p"); done; `
    + `r=$(readlink -f -- "$p" 2>/dev/null); case "$r" in "$B"|"$B"/*) ;; *) echo "L $f"; continue;; esac; `
    // executable = any x bit of the mode (stat %f, hex), like DockGate's own side - not `[ -x ]`, which asks whether
    // the SSH user may run it (a noexec mount, another owner); the hash is taken first, so "X " never stands alone
    + `if [ -L "$f" ]; then echo "L $f"; elif [ -f "$f" ]; then if [ -r "$f" ]; then `
    + `s=$(sha256sum -- "$f") || { echo "U $f"; continue; }; `
    + `if [ $(( 0x$(stat -c %f -- "$f") & 73 )) -ne 0 ]; then echo "X $s"; else echo "$s"; fi; `
    + `else echo "U $f"; fi; fi; `
    + `done; echo END`;
}

const chunks = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };

/**
 * The mirror adapter for `root` on `server`. deps: { exec(server, cmd) -> { code, stdout, stderr },
 * sftp(server, fn(sftp)) -> fn's result over one connection } - remote-compose's by default.
 */
function sshAdapter(server, root, deps = {}) {
  const exec = deps.exec || remoteCompose.execRemote;
  const sftpSession = deps.sftp || remoteCompose.withSftp;
  const base = String(root).replace(/\/+$/, '');
  const at = (rel) => `${base}/${rel}`;
  const writeOne = (sftp, remote, abs, mode) => new Promise((resolve, reject) => {
    const ws = fast.writeStream(sftp, remote, mode ? { mode } : {});
    ws.on('close', resolve); ws.on('error', reject);
    fs.createReadStream(abs).on('error', reject).pipe(ws);
  });
  const chmod = (sftp, remote, mode) => new Promise((resolve, reject) => sftp.chmod(remote, mode, (e) => (e ? reject(e) : resolve())));
  const run = async (cmd) => {
    const r = await exec(server, cmd);
    if (r.code !== 0) throw Object.assign(new Error(`On the server: ${String(r.stderr || r.stdout || '').trim() || `exit ${r.code}`}`), { statusCode: 502 });
    return r;
  };

  return {
    async hashes(rels) {
      const out = {};
      for (const part of chunks(rels, BATCH)) {
        const r = await exec(server, hashScript(base, part));
        const text = String(r.stdout || '');
        if (r.code !== 0 || !/(^|\n)END\n?$/.test(text)) throw Object.assign(new Error(`The server did not answer the file check completely${r.stderr ? `: ${String(r.stderr).trim()}` : ''}`), { statusCode: 502 });
        for (const line of text.split('\n')) {
          if (line.startsWith('L ')) throw Object.assign(new Error(`"${line.slice(2)}" on the server is a symbolic link or lies behind one - DockGate does not copy through links. Replace it with a regular file or folder on the server.`), { statusCode: 400 });
          if (line.startsWith('U ')) throw Object.assign(new Error(`DockGate can not read "${line.slice(2)}" on the server (its owner or mode) - fix its permissions on the server, then try again.`), { statusCode: 502 });
        }
        Object.assign(out, parseSums(text));
      }
      return out;
    },
    async putAll(items) {
      if (!items.length) return;
      const dirs = [...new Set(items.map(i => path.posix.dirname(i.rel)).filter(d => d !== '.'))].sort();
      await run(`mkdir -p ${[base, ...dirs.map(at)].map(shq).join(' ')}`);
      await sftpSession(server, async (sftp) => {
        for (const i of items) {
          await writeOne(sftp, at(i.rel), i.abs, i.mode);
          if (i.mode) await chmod(sftp, at(i.rel), i.mode); // an existing file keeps its old mode on a write
        }
      });
    },
    async put(rel, abs, mode) { return this.putAll([{ rel, abs, mode }]); },
    async get(rel, abs) { return this.getAll([{ rel, abs }]); },
    /** Download [{ rel, abs }] over one SFTP session (a Move files of thousands of files is one handshake). */
    async getAll(items) {
      if (!items.length) return;
      await sftpSession(server, async (sftp) => {
        for (const i of items) {
          fs.mkdirSync(path.dirname(i.abs), { recursive: true });
          await new Promise((resolve, reject) => {
            const ws = fs.createWriteStream(i.abs);
            ws.on('close', resolve); ws.on('error', reject);
            fast.readStream(sftp, at(i.rel)).on('error', reject).pipe(ws);
          });
          // the server file's mode comes along: a kept script stays executable on the next copy back
          const st = await new Promise((resolve, reject) => sftp.stat(at(i.rel), (e, s) => (e ? reject(e) : resolve(s))));
          fs.chmodSync(i.abs, st.mode & 0o777);
        }
      });
    },
    async remove(rels) {
      for (const part of chunks(rels, BATCH)) await run(`cd ${shq(base)} && rm -f -- ${part.map(shq).join(' ')}`);
    },
    async writeText(rel, text) {
      await run(`mkdir -p ${shq(base)}`);
      await sftpSession(server, (sftp) => new Promise((resolve, reject) => {
        const ws = fast.writeStream(sftp, at(rel));
        ws.on('close', resolve); ws.on('error', reject);
        ws.end(text);
      }));
    },
  };
}

module.exports = { sshAdapter, parseSums };
