// Servers > Users: the users and SSH keys of every remote server, read and changed from one place.
// Each server is read with the same READ_USERS script and marked the same way as its own Users & keys tab
// (service.usersFromSections). A server that fails, or that has an access password this session has not
// typed, never fails the whole request - it gets its own status.
const { stmts } = require('../db');
const P = require('./parse');
const plans = require('./plans');
const runner = require('./runner');
const svc = require('./service');

/** At most this many servers are read or changed at once (each read is its own worker process). */
const FLEET_CONCURRENCY = 4;

/** Every server DockGate reaches over SSH (the same set the users watcher checks). */
function remoteServers() {
  return stmts.getServers.all().filter(row => row.id !== 'local' && row.type !== 'local');
}

/**
 * Run fn over items with at most `limit` calls in flight; results keep the order of items.
 * fn must not throw for an expected failure - callers turn failures into result objects.
 */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const base = (row) => ({ id: row.id, name: row.name || row.id, host: row.host, connectionUser: row.username });

/** Read one server's users; never throws (an error becomes status 'error'). */
async function readOne(row) {
  try {
    const st = svc.usersFromSections(row, P.sections(await runner.read(svc.cfgOf(row), plans.READ_USERS)));
    return { ...base(row), status: 'ok', passwordAuth: st.passwordAuth, perUserSsh: st.perUserSsh, users: st.users };
  } catch (e) {
    return { ...base(row), status: 'error', error: String(e.message || e).trim().split('\n').slice(-2).join(' ') };
  }
}

/**
 * Read the users of `rows`. isUnlocked(id) says whether this session may use a server (its access password);
 * a server it may not use is not read at all and comes back with status 'locked'.
 */
function readAll(rows, { isUnlocked }) {
  return mapLimit(rows, FLEET_CONCURRENCY, (row) => (isUnlocked(row.id) ? readOne(row) : Promise.resolve({ ...base(row), status: 'locked' })));
}

module.exports = { FLEET_CONCURRENCY, remoteServers, mapLimit, readAll, readOne };
