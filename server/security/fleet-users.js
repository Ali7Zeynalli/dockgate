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

const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;

/** A "SHA256:..." fingerprint, or the fingerprint of a pasted public key line; 400 otherwise. */
function fingerprintOf(key) {
  const text = String(key || '').trim();
  if (FINGERPRINT_RE.test(text)) return text;
  if (text.startsWith('SHA256:')) throw P.httpError(400, 'A fingerprint looks like SHA256: followed by 43 characters');
  return P.assertPublicKey(text).fingerprint;
}

/** Ids -> rows, keeping the caller's order; an unknown or local id is a 400 (the UI only offers listed servers). */
function rowsFor(ids) {
  if (!Array.isArray(ids) || !ids.length || !ids.every(x => typeof x === 'string')) throw P.httpError(400, 'Choose at least one server');
  const all = new Map(remoteServers().map(r => [r.id, r]));
  return [...new Set(ids)].map(id => { const r = all.get(id); if (!r) throw P.httpError(400, `Unknown server: ${id}`); return r; });
}

/** Why DockGate will not touch a user with this name (it would go into shell commands), or null. */
const nameRefusal = (name) => (P.validExistingUsername(name) ? null : `DockGate cannot change a user named ${name} (not a plain user name)`);

const short = (e) => String((e && e.message) || e).trim().split('\n').slice(-2).join(' ');

/**
 * Add the public key `key` (parsed) to `user` on each of `rows` - or, with user null, to the user DockGate connects
 * as on each server. Never creates a user. audit(row, details) is called once per server written to.
 */
function addKey(rows, { key, user, isUnlocked, audit }) {
  return mapLimit(rows, FLEET_CONCURRENCY, async (row) => {
    const name = user || row.username;
    const r = { serverId: row.id, serverName: row.name || row.id, user: name };
    if (!isUnlocked(row.id)) return { ...r, status: 'locked' };
    const badName = nameRefusal(name); // the connection user comes from DockGate's own record, not the request
    if (badName) return { ...r, status: 'refused', message: badName };
    const srv = await readOne(row);
    if (srv.status !== 'ok') return { ...r, status: 'error', message: srv.error };
    const u = srv.users.find(x => x.name === name);
    if (!u) return { ...r, status: 'skipped', message: `no user ${name} on this server` };
    if (u.keys.some(k => k.fingerprint === key.fingerprint)) return { ...r, status: 'already' };
    try { await svc.runOrThrow(row, plans.addKeysPlan(name, [key]), `Add key for ${name}`); }
    catch (e) { return { ...r, status: 'error', message: short(e) }; }
    audit(row, { name, fingerprint: key.fingerprint, generated: false, fleet: true });
    return { ...r, status: 'added' };
  });
}

/** Where key `fingerprint` is on every readable server: one entry per server and user, with its refusal text. */
async function findKey(rows, { fingerprint, isUnlocked }) {
  const servers = await readAll(rows, { isUnlocked });
  const found = [];
  for (const srv of servers.filter(s => s.status === 'ok')) {
    for (const u of srv.users) {
      const k = u.keys.find(x => x.fingerprint === fingerprint);
      if (k) found.push({ serverId: srv.id, serverName: srv.name, user: u.name, comment: k.comment || '', refused: nameRefusal(u.name) || svc.keyRemovalRefusal(srv, k) });
    }
  }
  return { fingerprint, found, servers: servers.map(s => ({ id: s.id, name: s.name, status: s.status, ...(s.error ? { error: s.error } : {}) })) };
}

/**
 * Remove key `fingerprint` from each target { serverId, user }. Targets on one server run one after another, each
 * on a fresh read (the last-key guard must see the previous removal); servers run in parallel (FLEET_CONCURRENCY).
 * audit(row, details) is called once per removal.
 */
async function removeKey(targets, { fingerprint, isUnlocked, audit }) {
  // one place once: a repeated { serverId, user } would only fail with "Key not found" after the first removal
  const seen = new Set();
  targets = targets.filter(t => { const k = `${t.serverId}\n${t.user}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const rows = rowsFor(targets.map(t => t.serverId));
  const perServer = await mapLimit(rows, FLEET_CONCURRENCY, async (row) => {
    const out = [];
    for (const t of targets.filter(x => x.serverId === row.id)) {
      const r = { serverId: row.id, serverName: row.name || row.id, user: t.user };
      if (!isUnlocked(row.id)) { out.push({ ...r, status: 'locked' }); continue; }
      const badName = nameRefusal(t.user);
      if (badName) { out.push({ ...r, status: 'refused', message: badName }); continue; } // never reaches a shell command
      try {
        const st = svc.usersFromSections(row, P.sections(await runner.read(svc.cfgOf(row), plans.READ_USERS)));
        const u = st.users.find(x => x.name === t.user);
        const k = u && u.keys.find(x => x.fingerprint === fingerprint);
        const refusal = k && svc.keyRemovalRefusal(st, k);
        if (refusal) { out.push({ ...r, status: 'refused', message: refusal }); continue; }
        await svc.removeUserKey(row, st, t.user, fingerprint); // 404 when the user or key is gone, 409 when the file changed
        audit(row, { name: t.user, fingerprint, fleet: true });
        out.push({ ...r, status: 'removed' });
      } catch (e) {
        out.push({ ...r, status: 'error', message: short(e) });
      }
    }
    return out;
  });
  return perServer.flat();
}

module.exports = { FLEET_CONCURRENCY, remoteServers, mapLimit, readAll, readOne, fingerprintOf, rowsFor, addKey, findKey, removeKey };
