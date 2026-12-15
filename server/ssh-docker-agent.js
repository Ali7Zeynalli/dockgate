// The Docker API of an SSH server over a KEPT SSH connection.
//
// docker-modem's own "ssh" transport opens a new SSH connection for every single API request (connect, run
// `docker system dial-stdio`, answer, close): a dashboard refresh was 18 logins and 4.5 s on a server 40 ms away, an
// open Containers page about 30 logins a minute, and every login is a line in the server's auth log.
//
// Here each server has an http.Agent whose "sockets" are channels of a connection that stays open:
//   - a channel straight to the server's Docker socket (OpenSSH direct-streamlocal - no process on the server), or
//   - `docker system dial-stdio` on that same connection, when the socket is not a unix socket or the server refuses
//     the forward (AllowStreamLocalForwarding no). That is what docker-modem ran - without the login in front of it.
// The socket is the one the server's own docker CLI uses (its context or DOCKER_HOST: rootless Docker has another
// path), asked once per server.
//
// One connection carries PER_CONN channels (sshd's MaxSessions is 10 by default and counts the dial-stdio fallback);
// more at once open another connection, up to MAX_CONNS, and beyond that a request waits for a free channel.
// Streams that stay open (events, logs that follow, an exec) hold a channel each. A connection nobody uses is closed
// after IDLE_MS; a server that was edited or removed is cut off at once (invalidate) - a session opened with an old
// key must not go on working.
const http = require('http');
const { Client } = require('ssh2');
const pool = require('./ssh-pool');

const limits = {
  PER_CONN: 8,                 // channels on one connection
  MAX_CONNS: 4,                // connections to one server (32 channels in all)
  IDLE_MS: 10 * 60 * 1000,     // close what nobody used for this long
  WAIT_MS: 25000,              // a request waits this long for a free channel, then fails (never hangs)
};
const ASK_SOCKET = 'echo "${DOCKER_HOST:-$(docker context inspect --format \'{{.Endpoints.docker.Host}}\' 2>/dev/null)}"';
const DEFAULT_SOCKET = '/var/run/docker.sock';

const entries = new Map(); // pool key of the server -> entry

function entryOf(server) {
  const key = pool.keyOf(server);
  let e = entries.get(key);
  if (!e) { e = { key, serverId: String(server.id), server, conns: [], waiters: [], mode: null, modeAsked: null, idleTimer: null }; entries.set(key, e); }
  else e.server = server;
  return e;
}

/** One SSH connection of a server: { conn, alive, open (channels held or reserved), ready }. */
function connect(e) {
  const c = { conn: new Client(), alive: false, open: 0, ready: null };
  c.ready = new Promise((resolve, reject) => {
    let settled = false;
    const gone = () => { c.alive = false; const i = e.conns.indexOf(c); if (i >= 0) e.conns.splice(i, 1); serveWaiters(e); };
    c.conn.on('ready', () => { c.alive = true; settled = true; resolve(c); });
    // an ssh2 Client without an 'error' listener takes the process down on any drop
    c.conn.on('error', (err) => { gone(); if (!settled) { settled = true; reject(err); } });
    c.conn.on('close', gone);
    try { c.conn.connect(pool.authFor(e.server)); } catch (err) { gone(); settled = true; reject(err); } // a missing key file ...
  });
  c.ready.catch(() => { /* every waiter gets it from its own await */ });
  e.conns.push(c);
  return c;
}

/** A connection with a free channel (reserved for the caller): the least busy one, a new one, or a wait. */
function reserve(e) {
  let best = null;
  for (const c of e.conns) if (c.open < limits.PER_CONN && (!best || c.open < best.open)) best = c;
  if (!best && e.conns.length < limits.MAX_CONNS) best = connect(e);
  if (best) { best.open++; return best.ready; }
  return new Promise((resolve, reject) => {
    const w = { resolve, reject, timer: null };
    w.timer = setTimeout(() => { const i = e.waiters.indexOf(w); if (i >= 0) e.waiters.splice(i, 1); reject(new Error('Timed out waiting for a free connection to the server\'s Docker')); }, limits.WAIT_MS);
    if (w.timer.unref) w.timer.unref();
    e.waiters.push(w);
  });
}
function serveWaiters(e) {
  while (e.waiters.length) {
    let best = null;
    for (const c of e.conns) if (c.open < limits.PER_CONN && (!best || c.open < best.open)) best = c;
    if (!best && e.conns.length < limits.MAX_CONNS) best = connect(e);
    if (!best) return;
    const w = e.waiters.shift(); clearTimeout(w.timer);
    best.open++;
    best.ready.then(w.resolve, w.reject);
  }
}
function release(e, c) {
  if (c.open > 0) c.open--;
  serveWaiters(e);
  if (e.idleTimer) { clearTimeout(e.idleTimer); e.idleTimer = null; }
  if (e.conns.every(x => x.open === 0) && !e.waiters.length) {
    // closed for idleness, the next use asks again where Docker is: a refused forward (Docker was restarting) is not for ever
    e.idleTimer = setTimeout(() => { e.idleTimer = null; if (e.conns.every(x => x.open === 0)) { closeAll(e); e.mode = null; } }, limits.IDLE_MS);
    if (e.idleTimer.unref) e.idleTimer.unref();
  }
}
function closeAll(e) {
  for (const c of [...e.conns]) { c.alive = false; try { c.conn.end(); } catch (err) { /* already closed */ } }
  e.conns.length = 0;
}

/** Where the server's Docker is: { socket: '/path' } or { cli: true } (docker system dial-stdio). Asked once. */
function modeOf(e, c) {
  if (e.mode) return Promise.resolve(e.mode);
  if (!e.modeAsked) {
    e.modeAsked = new Promise((resolve) => {
      c.conn.exec(ASK_SOCKET, (err, stream) => {
        if (err) return resolve({ socket: DEFAULT_SOCKET }); // the forward is tried, the CLI is the fallback
        let out = '';
        stream.on('data', (d) => { out += d; });
        if (stream.stderr) stream.stderr.on('data', () => { /* no docker CLI: the default socket is tried */ });
        stream.on('close', () => {
          const host = out.trim().split('\n').pop().trim();
          const m = /^unix:\/\/(\/.+)$/.exec(host);
          resolve(m ? { socket: m[1] } : host ? { cli: true } : { socket: DEFAULT_SOCKET });
        });
      });
    }).then((mode) => { e.mode = mode; e.modeAsked = null; return mode; });
  }
  return e.modeAsked;
}

const forward = (conn, socketPath) => new Promise((resolve, reject) => conn.openssh_forwardOutStreamLocal(socketPath, (err, s) => (err ? reject(err) : resolve(s))));
const dialStdio = (conn) => new Promise((resolve, reject) => conn.exec('docker system dial-stdio', (err, s) => {
  if (err) return reject(err);
  if (s.stderr) s.stderr.on('data', () => { /* the HTTP answer (or its absence) is the error the caller sees */ });
  resolve(s);
}));

/** Node's http client calls these on its socket; an SSH channel is a plain Duplex. */
function asSocket(stream) {
  for (const m of ['setKeepAlive', 'setNoDelay', 'ref', 'unref']) if (typeof stream[m] !== 'function') stream[m] = () => stream;
  if (typeof stream.setTimeout !== 'function') stream.setTimeout = (ms, cb) => { if (cb) stream.once('timeout', cb); return stream; };
  return stream;
}

/** A channel to the server's Docker API, on a kept connection. */
async function openChannel(e) {
  const c = await reserve(e);
  let stream;
  try {
    const mode = await modeOf(e, c);
    if (mode.socket) {
      try { stream = await forward(c.conn, mode.socket); }
      catch (err) {
        // refused (forwarding is off, or the SSH user may not open the socket): the docker CLI is the pipe from now on
        console.warn('[docker-ssh]', `${e.server.name || e.server.host}: no channel to ${mode.socket} (${err.message}) - using "docker system dial-stdio"`);
        e.mode = { cli: true };
      }
    }
    if (!stream) stream = await dialStdio(c.conn);
  } catch (err) { release(e, c); throw err; }
  let released = false;
  const done = () => { if (!released) { released = true; release(e, c); } };
  stream.once('close', done);
  stream.once('error', done);
  return asSocket(stream);
}

/** The current row of the server (an edit changes host, user or key under the same id); the given one when there is none. */
function currentRow(server) {
  try { const row = require('./db').stmts.getServer.get(server.id); if (row) return row; } catch (e) { /* no database (a test, a row not saved yet) */ }
  return server;
}

const agents = new Map(); // server id -> http.Agent
/**
 * The http.Agent for a server's Docker API. One per server id: every Docker client of that server - the top bar's,
 * a scheduled task's, the event monitor's - shares its kept connections.
 */
function agentFor(server) {
  const id = String(server.id || `${server.host}:${server.port || 22}:${server.username}`);
  let agent = agents.get(id);
  if (agent) { agent.dgServer = server; return agent; }
  agent = new http.Agent({ keepAlive: false });
  agent.dgServer = server;
  agent.createConnection = (options, cb) => {
    let e;
    try { e = entryOf(currentRow(agent.dgServer)); } catch (err) { return cb(err); }
    openChannel(e).then((s) => cb(null, s), (err) => cb(err));
  };
  agents.set(id, agent);
  return agent;
}

/** Cut a server off (it was edited or removed): its connections end now, waiting requests fail. */
function invalidate(serverId) {
  for (const [key, e] of [...entries]) {
    if (e.serverId !== String(serverId)) continue;
    if (e.idleTimer) clearTimeout(e.idleTimer);
    for (const w of e.waiters.splice(0)) { clearTimeout(w.timer); w.reject(new Error('Server connection was invalidated')); }
    closeAll(e);
    entries.delete(key);
  }
}

/** Close everything (shutdown). */
function drainAll() {
  for (const e of entries.values()) {
    if (e.idleTimer) clearTimeout(e.idleTimer);
    for (const w of e.waiters.splice(0)) { clearTimeout(w.timer); w.reject(new Error('shutting down')); }
    closeAll(e);
  }
  entries.clear();
}

/** For the Status page / diagnostics: open connections and channels per server id. */
function stats() {
  const out = {};
  for (const e of entries.values()) out[e.serverId] = { connections: e.conns.length, channels: e.conns.reduce((a, c) => a + c.open, 0), waiting: e.waiters.length, via: e.mode ? (e.mode.socket ? `socket ${e.mode.socket}` : 'docker CLI') : null };
  return out;
}

module.exports = { agentFor, invalidate, drainAll, stats, limits };
