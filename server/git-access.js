// How DockGate reaches the Git repository of a stack it did not clone itself (adopted from the server, or found by
// its containers): an access token (HTTPS) or an SSH key from Servers > SSH keys, per server and project. Without
// one, git uses whatever the server's own user has set up (its SSH key, a credential helper). Tokens are stored
// encrypted, never shown again, never written into the repository's .git/config.
const { db, backupDatabase } = require('./db');
const { encrypt, decrypt } = require('./auth/secrets');
const GC = require('./git-cred');

db.exec('CREATE TABLE IF NOT EXISTS git_access (server_id TEXT NOT NULL, project TEXT NOT NULL, key_id TEXT, token TEXT, updated_at INTEGER, PRIMARY KEY (server_id, project))');
// Phase 4 review (I2): a token belongs to the host of its repository (github.com, git.example.com:8443) and is given
// to that host only - a stack deleted and deployed again under its name from another host never sends it there.
// Additive (a nullable column), after a copy of the database; without the copy the column is not added and tokens
// are not bound (the error is logged).
const hasHost = () => db.prepare('PRAGMA table_info(git_access)').all().some(c => c.name === 'host');
if (!hasHost() && backupDatabase('docker-panel-before-git-access-host.db', 'before git_access gets the host of each token - the change only adds a column')) {
  try { db.exec('ALTER TABLE git_access ADD COLUMN host TEXT'); } catch (e) { if (!/duplicate column/i.test(e.message)) console.error('[git-access]', `the host column was not added: ${e.message}`); }
}
const HOSTS = hasHost();
const q = {
  get: db.prepare('SELECT * FROM git_access WHERE server_id = ? AND project = ?'),
  put: HOSTS
    ? db.prepare('INSERT INTO git_access (server_id, project, key_id, token, updated_at, host) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(server_id, project) DO UPDATE SET key_id = excluded.key_id, token = excluded.token, updated_at = excluded.updated_at, host = excluded.host')
    : db.prepare('INSERT INTO git_access (server_id, project, key_id, token, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(server_id, project) DO UPDATE SET key_id = excluded.key_id, token = excluded.token, updated_at = excluded.updated_at'),
  bind: HOSTS ? db.prepare('UPDATE git_access SET host = ? WHERE server_id = ? AND project = ? AND (host IS NULL OR host = \'\')') : null,
  del: db.prepare('DELETE FROM git_access WHERE server_id = ? AND project = ?'),
};
const put = (sid, project, keyId, token, host) => (HOSTS ? q.put.run(sid, project, keyId, token, Date.now(), host || null) : q.put.run(sid, project, keyId, token, Date.now()));
const normHost = (h) => String(h || '').trim().toLowerCase();

const unreadable = new Set(); // projects whose token could not be decrypted - said once per start, not on every badge poll
/** { keyId, token, host } stored for a project ('' when none). A token that can not be decrypted is no token. */
function get(serverId, project) {
  const r = q.get.get(serverId || 'local', project);
  if (!r) return { keyId: '', token: '', host: '' };
  let token = '';
  // strict: after a master key change the plain decrypt would hand back the ciphertext, sent as the credential
  try { token = r.token ? decrypt(r.token, { strict: true }) : ''; }
  catch (e) {
    const k = `${serverId || 'local'}\n${project}`;
    if (!unreadable.has(k)) { unreadable.add(k); console.warn('[git-access]', `the token of ${project} can not be read (the master key changed?) - save it again in Git > Access`); }
  }
  return { keyId: r.key_id || '', token, host: token ? normHost(r.host) : '' };
}
/** What the page may know: the method and the token's host, never the token. */
function describe(serverId, project) {
  const a = get(serverId, project);
  return { method: a.keyId ? 'key' : a.token ? 'token' : 'server', keyId: a.keyId || null, hasToken: !!a.token, host: a.host || null };
}
/**
 * Save how DockGate reaches the repository. method 'token': token '' keeps the saved one (and its host); host is
 * the repository's host (GC.hostOf of its URL) - without one the token is bound to the first host it is used for.
 */
function set(serverId, project, { method, keyId, token, host }) {
  if (method === 'server') { q.del.run(serverId || 'local', project); return describe(serverId, project); }
  if (method === 'key') {
    if (!keyId || !/^[\w.-]{1,128}$/.test(String(keyId))) throw Object.assign(new Error('Choose an SSH key'), { statusCode: 400 });
    put(serverId || 'local', project, String(keyId), null, null);
  } else if (method === 'token') {
    const cur = get(serverId, project);
    const t = token == null || token === '' ? cur.token : String(token).trim();
    if (!t) throw Object.assign(new Error('Paste the access token'), { statusCode: 400 });
    if (/\s/.test(t) || t.length > 500) throw Object.assign(new Error('That does not look like an access token'), { statusCode: 400 });
    // the token already kept keeps its host - an origin changed meanwhile never moves it elsewhere; a new token takes
    // the host given with it (second review)
    put(serverId || 'local', project, null, encrypt(t), t === cur.token && cur.host ? cur.host : normHost(host));
  } else throw Object.assign(new Error('Choose how DockGate reaches the repository'), { statusCode: 400 });
  return describe(serverId, project);
}
/** A token saved before hosts were kept gets the host of its project's repository URL (once, at start). */
function bindHost(serverId, project, url) {
  const a = get(serverId, project), h = GC.hostOf(toHttps(url));
  if (q.bind && a.token && !a.host && h) q.bind.run(h, serverId || 'local', project);
}
/**
 * The credentials (git-cred) to fetch `url` with: the saved token, only for its own host and only over https (an SSH
 * URL counts as its https form - a token is used over https). null when there is none or the host differs.
 * A token saved before hosts were kept is bound to the first host it is used for, when bind (its project has a record).
 */
function credFor(serverId, project, url, { bind = false } = {}) {
  const a = get(serverId, project);
  const https = toHttpsKeepUser(url);
  const want = GC.hostOf(https);
  if (!a.token || !want) return null;
  if (!a.host) {
    // bound on first use only for a project DockGate has a record of: a row left by a project deleted earlier must
    // not go to whatever host a new project of that name uses (second review)
    if (!bind || !q.bind) return null;
    q.bind.run(want, serverId || 'local', project);
  } else if (a.host !== want) return null;
  return GC.credForUrl(a.token, https);
}
/** toHttps, keeping a user name without a password (https://bob@host/...: the user for the token). */
function toHttpsKeepUser(url) {
  const s = String(url || '').trim();
  return /^https:\/\/[^@/:]+@/i.test(s) ? s : toHttps(s);
}
function remove(serverId, project) { q.del.run(serverId || 'local', project); }
/** The projects git-access gives an SSH key of the store: [{ serverId, project }]. */
function projectsWithKey(keyId) {
  return db.prepare('SELECT server_id, project FROM git_access WHERE key_id = ?').all(String(keyId)).map(r => ({ serverId: r.server_id, project: r.project }));
}

// git@host:owner/repo(.git) ⇄ https://host/owner/repo(.git) - a token needs HTTPS, a key needs SSH
function toHttps(url) {
  const s = String(url || '').trim();
  let m = s.match(/^git@([^:]+):(.+)$/); if (m) return `https://${m[1]}/${m[2]}`;
  m = s.match(/^ssh:\/\/git@([^/:]+)(?::\d+)?\/(.+)$/); if (m) return `https://${m[1]}/${m[2]}`;
  return s.replace(/^(https:\/\/)[^@/]+@/i, '$1'); // no user / token of its own
}
function toSsh(url) {
  const s = String(url || '').trim();
  const m = s.replace(/^(https:\/\/)[^@/]+@/i, '$1').match(/^https:\/\/([^/]+)\/(.+)$/i);
  return m ? `git@${m[1]}:${m[2]}` : s;
}

/** https://host/... with the token as git expects it there (a user name and the token as its password). */
function withToken(url, token) {
  const u = toHttps(url); if (!token || !/^https:\/\//i.test(u)) return u;
  const host = (u.match(/^https:\/\/([^/]+)/i) || [])[1] || '';
  const user = token.includes(':') ? '' : /github/i.test(host) ? 'x-access-token:' : /bitbucket/i.test(host) ? 'x-token-auth:' : 'oauth2:';
  const cred = token.includes(':') ? token.split(':').map(encodeURIComponent).join(':') : user + encodeURIComponent(token);
  return u.replace(/^https:\/\//i, `https://${cred}@`);
}

/** Turns git's own auth failures into what to do. */
/** Credentials inside any URL of a message (https://user:token@host) -> https://***@host. */
const hideUrlAuth = (msg) => String(msg || '').replace(/(https?:\/\/)[^@\s/'"]+@/gi, '$1***@');
function explain(msg) {
  const s = hideUrlAuth(msg);
  if (/Invalid username or token|could not read Password|HTTP Basic: Access denied|Invalid credentials/i.test(s) || (/Authentication failed for/i.test(s) && /\*\*\*|x-access-token|oauth2|x-token-auth/.test(s))) {
    return `${s.trim()}\n > The repository refused the access token: it is wrong, expired, or has no read access to this repository. Paste a new one: the stack's page > Git > Access...`;
  }
  if (/could not read Username|Authentication failed|terminal prompts disabled|Invalid username or password|403/i.test(s)) {
    return `${s.trim()}\n > The repository is private and git has no access to it. Give DockGate an access token or an SSH key: the stack's page > Git > Access...`;
  }
  if (/Permission denied \(publickey\)|Host key verification failed|Could not read from remote repository/i.test(s)) {
    return `${s.trim()}\n > The server's SSH key is not accepted for this repository. Choose an SSH key for it (the stack's page > Git > Access...) and add its public key to the repository's Deploy keys - or use an access token.`;
  }
  return s;
}

module.exports = { get, set, describe, credFor, bindHost, remove, projectsWithKey, toHttps, toSsh, withToken, explain, hideUrlAuth };
