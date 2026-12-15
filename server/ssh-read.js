// Reads of an SSH server (the live monitor, host logs, the service list) on its kept SSH connections.
//
// Each read used to spawn a worker process that logged in on its own: the monitor polls every 5 s while a page shows
// it and the health monitor samples every server once a minute, so a server saw a login every few seconds. The
// workers existed so their connection "never contends with the EventMonitor's" - the pool (ssh-pool.js) lends every
// job a channel of its own, so nothing contends any more. What CHANGES a server (a service action, a config write, a
// firewall rule) keeps its own process and connection: it can cut SSH, and the shared connection must not go with it.

/**
 * The stored server row for what a route passes (the row with its secrets decrypted): the pool decrypts the row
 * itself. null for "local", or a server that is not in DockGate - the caller then reads it the old way.
 */
function storedRowOf(cfg) {
  if (!cfg || !cfg.id || cfg.id === 'local') return null;
  try { return require('./db').stmts.getServer.get(cfg.id) || null; }
  catch (e) { console.warn('[ssh-read]', `the server ${cfg.id} was not looked up (${e.message}) - read with a login of its own`); return null; }
}

/**
 * Run `cmd` on the server's kept connection; { code, stdout, stderr, out } - out: stdout and stderr merged in the
 * order they came, as the workers returned them (a section parser must see a line where it was printed). Fails after
 * `ms` (what: for the message) - a server that stops answering must not hang the page that asked.
 */
async function readOnServer(row, cmd, ms, what) {
  let timer, merged = '';
  const limit = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms); });
  try {
    const r = await Promise.race([require('./remote-compose').execRemote(row, cmd, (chunk) => { merged += chunk; }), limit]);
    return { ...r, out: merged || `${r.stdout || ''}${r.stderr || ''}` };
  } finally { clearTimeout(timer); }
}

const rootSeen = new Map(); // pool key of the server -> { root, at }
const ROOT_SEEN_MS = 10 * 60 * 1000;
/** Whether the SSH user is root (sudo is then left out), asked once per server for a while. */
async function isRootOn(row, ms) {
  const key = require('./ssh-pool').keyOf(row), seen = rootSeen.get(key);
  if (seen && Date.now() - seen.at < ROOT_SEEN_MS) return seen.root;
  const r = await readOnServer(row, 'id -u', ms, 'id -u');
  const root = String(r.stdout || '').trim().split('\n').pop().trim() === '0';
  rootSeen.set(key, { root, at: Date.now() });
  return root;
}

module.exports = { storedRowOf, readOnServer, isRootOn };
