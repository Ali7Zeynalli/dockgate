// Pure helpers for the server-security features (Access & SSH, Users, Firewall): input validation,
// parsing of the raw command output the security worker returns, and the derived state the UI shows.
// No I/O here - everything is unit-tested in test/unit/security.test.js.
const crypto = require('crypto');
const { isIpOrCidr } = require('../provision/catalog');
const net = require('net');

// ---------------------------------------------------------------- validation
const USERNAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
const RESERVED_USERS = new Set(['root', 'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'mail', 'news', 'uucp', 'proxy', 'www-data', 'backup', 'list', 'irc', 'nobody', 'systemd-network', 'systemd-resolve', 'messagebus', 'sshd', 'docker', 'sudo', 'wheel', 'admin', 'adm', 'syslog', 'polkitd']);

function httpError(status, message, extra) { return Object.assign(new Error(message), { statusCode: status }, extra || {}); }

/** A Linux username that is safe to put in a shell command unquoted. */
function validUsername(name) { return typeof name === 'string' && USERNAME_RE.test(name); }

// Existing accounts come from the system, which allows more than DockGate's rule for new names ("Ali",
// "ali.zeynalli", "1user"). Still shell-safe unquoted: no leading "-" (option) or "." , no "/", spaces or
// shell characters. Routes also require the name to be in the server's user list.
const EXISTING_USERNAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$/;
/** A name of an account that already exists, safe to put in a shell command unquoted. */
function validExistingUsername(name) { return typeof name === 'string' && EXISTING_USERNAME_RE.test(name); }

/** A password to set: 8-256 characters, no newline or NUL (chpasswd reads one "user:password" line). Throws 400 - never echoes it. */
function assertPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 256 || /[\n\r\0]/.test(pw)) throw httpError(400, 'Password: 8-256 characters, on one line');
  return pw;
}

/**
 * "Access until" date: YYYY-MM-DD, a real date after today (UTC) and not after 2100-01-01. Throws 400.
 * today: injectable for tests.
 */
function assertExpiryDate(s, today = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  const d = m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (!d || d.toISOString().slice(0, 10) !== s) throw httpError(400, 'Access until: a date as YYYY-MM-DD');
  if (s <= today.toISOString().slice(0, 10) || s > '2100-01-01') throw httpError(400, 'Access until: a date after today (and before 2100)');
  return s;
}

/** DockGate's sudoers.d file name for a user. sudo skips names with a "." there, so dots become "_". */
function dockgateSudoersName(name) { return `90-dockgate-${String(name).replace(/\./g, '_')}`; }

/** Validate a NEW username (not root / system / group names). Throws 400. */
function assertNewUsername(name) {
  if (!validUsername(name)) throw httpError(400, 'Username: lowercase letters, digits, _ and - (max 32), starting with a letter or _');
  if (RESERVED_USERS.has(name)) throw httpError(400, `"${name}" is a reserved system name - pick another`);
}

const KEY_TYPES = new Set(['ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com']);

/** SHA256 fingerprint of a base64 key blob, in OpenSSH form. */
function keyFingerprint(b64) {
  return 'SHA256:' + crypto.createHash('sha256').update(Buffer.from(b64, 'base64')).digest('base64').replace(/=+$/, '');
}

/**
 * Parse ONE OpenSSH public key line ("type base64 [comment]", optionally preceded by options).
 * Returns { type, b64, comment, fingerprint, line } with a normalised, shell-safe line, or null.
 * The blob must decode and start with its own type string - garbage and injection attempts are rejected.
 */
function parsePublicKey(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.includes('\n') || raw.includes('\r')) return null;
  const parts = raw.split(/\s+/);
  const i = parts.findIndex(p => KEY_TYPES.has(p));
  if (i < 0 || !parts[i + 1]) return null;
  const type = parts[i], b64 = parts[i + 1];
  if (!/^[A-Za-z0-9+/]+={0,3}$/.test(b64) || b64.length < 60) return null;
  const blob = Buffer.from(b64, 'base64');
  try {
    const len = blob.readUInt32BE(0);
    if (blob.slice(4, 4 + len).toString('ascii') !== type) return null;
    // ed25519: the key itself must be exactly 32 bytes (a truncated key can never log in)
    if (type === 'ssh-ed25519' && (blob.readUInt32BE(4 + len) !== 32 || blob.length !== 4 + len + 4 + 32)) return null;
  } catch (e) { return null; }
  // Comments are informational - keep a safe subset so the stored line can never break out.
  const comment = parts.slice(i + 2).join(' ').replace(/[^A-Za-z0-9 @._+:-]/g, '').slice(0, 80);
  return { type, b64, comment, fingerprint: keyFingerprint(b64), line: `${type} ${b64}${comment ? ' ' + comment : ''}`, options: i > 0 };
}

/** Throws 400 unless the text is a valid public key. */
function assertPublicKey(text) {
  const k = parsePublicKey(text);
  if (!k) throw httpError(400, 'Paste a valid OpenSSH public key (ssh-ed25519 AAAA... / ssh-rsa AAAA...), one line');
  return k;
}

function validPort(p) { const n = Number(p); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null; }
function assertPort(p) { const n = validPort(p); if (!n) throw httpError(400, 'Port must be a whole number 1-65535'); return n; }
function assertProto(p) { if (p !== 'tcp' && p !== 'udp') throw httpError(400, 'Protocol must be tcp or udp'); return p; }
/** "any" or an IPv4/IPv6 address / CIDR. Returns the normalised value. */
function assertSource(src) {
  const s = String(src == null ? 'any' : src).trim();
  if (!s || s.toLowerCase() === 'any' || s === 'Anywhere') return 'any';
  if (!isIpOrCidr(s)) throw httpError(400, 'Source must be "any" or an IP address / CIDR, e.g. 198.51.100.24 or 10.0.0.0/24');
  return s;
}

// ---------------------------------------------------------------- sectioned script output
/** Split "@@name\n...lines" output into { name: text }. Section names may carry an argument ("@@keys alice"). */
function sections(out) {
  const res = {};
  let cur = null, buf = [];
  for (const line of String(out || '').split('\n')) {
    const m = /^@@(\S+(?: \S+)?)\s*$/.exec(line);
    if (m) { if (cur) res[cur] = buf.join('\n').trim(); cur = m[1]; buf = []; }
    else if (cur) buf.push(line);
  }
  if (cur) res[cur] = buf.join('\n').trim();
  return res;
}

// ---------------------------------------------------------------- sshd
/** Parse `sshd -T` output into a map (lower-case keys; `port` is a list). */
function parseSshdT(out) {
  const r = { port: [] };
  for (const line of String(out || '').split('\n')) {
    const m = /^(\S+)\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'port') r.port.push(Number(v));
    else if (!(k in r)) r[k] = v;
  }
  return r;
}

const ACCESS_KEYS = { PermitRootLogin: 'rootLogin', PasswordAuthentication: 'passwordAuth', KbdInteractiveAuthentication: 'kbdInteractive', Port: 'port', MaxAuthTries: 'maxAuthTries', ClientAliveInterval: 'clientAliveInterval', ClientAliveCountMax: 'clientAliveCountMax', X11Forwarding: 'x11', LoginGraceTime: 'loginGraceTime', PermitEmptyPasswords: 'permitEmptyPasswords', ChannelTimeout: 'channelTimeout', UnusedConnectionTimeout: 'unusedConnectionTimeout' };

/** Parse DockGate's own sshd drop-in into settings ({} when absent). */
// Directives of a Match User block DockGate writes; a block with anything else is kept as written.
const MANAGED_MATCH_KEYS = new Set(['PasswordAuthentication', 'KbdInteractiveAuthentication']);
function parseAccessConf(text) {
  // keptDeny / keptBlocks: DenyUsers patterns and Match blocks DockGate did not write (raw editor) - kept
  // as they are on every rewrite, never read as rules or global settings.
  const s = { userRules: {}, keptDeny: [], keptBlocks: [] };
  let block = null; // current Match block: { head, lines: [[key, value, raw]] }
  const endBlock = () => {
    if (!block) return;
    const mu = /^Match\s+User\s+(\S+)$/.exec(block.head);
    const pw = block.lines.find(([k]) => k === 'PasswordAuthentication');
    // whole lines (spacing normalised), not key + first word: "ForceCommand internal-sftp -d /srv" is someone else's
    const asText = block.lines.map(([, , raw]) => raw.replace(/\s+/g, ' ')).join('\n');
    if (mu && validExistingUsername(mu[1]) && pw && block.lines.every(([k]) => MANAGED_MATCH_KEYS.has(k))) s.userRules[mu[1]] = pw[1] === 'yes' ? 'password' : 'keys';
    else if (mu && validExistingUsername(mu[1]) && asText === SFTP_BLOCK.join('\n')) s.userRules[mu[1]] = 'sftp'; // exactly DockGate's block
    else s.keptBlocks.push([block.head, ...block.lines.map(([, , raw]) => `    ${raw}`)].join('\n'));
    block = null;
  };
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(\w+)\s+(\S+)/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    if (m[1] === 'Match') { endBlock(); block = { head: line.trim().replace(/\s+/g, ' '), lines: [] }; continue; }
    if (block) { block.lines.push([m[1], m[2], line.trim()]); continue; }
    if (m[1] === 'DenyUsers') {
      for (const u of line.trim().split(/\s+/).slice(1)) { if (validExistingUsername(u)) s.userRules[u] = 'blocked'; else s.keptDeny.push(u); }
      continue;
    }
    const key = ACCESS_KEYS[m[1]];
    if (!key) continue;
    const v = m[2];
    if (key === 'port') (s.ports = s.ports || []).push(Number(v));
    else if (key === 'passwordAuth' || key === 'kbdInteractive' || key === 'x11' || key === 'permitEmptyPasswords') s[key] = v === 'yes';
    else if (key === 'channelTimeout') { const m = /session=(\d+)m/.exec(line); s.idleTimeoutMin = m ? Number(m[1]) : null; }
    else if (key === 'unusedConnectionTimeout') continue;
    else if (key === 'rootLogin') s.rootLogin = v;
    else s[key] = Number(v);
  }
  endBlock();
  return s;
}

const ROOT_LOGIN_VALUES = ['yes', 'prohibit-password', 'no'];

/** Build DockGate's sshd drop-in from settings. Only keys present are written (the rest keep sshd defaults). */
function buildAccessConf(s) {
  const lines = ['# Managed by DockGate (Server Console > Access & SSH). Edit there, not by hand.',
    '# Loaded before the distro/cloud drop-ins, so these values win (sshd uses the first value it reads).'];
  if (s.ports && s.ports.length) for (const p of s.ports) lines.push(`Port ${assertPort(p)}`);
  if (s.rootLogin) { if (!ROOT_LOGIN_VALUES.includes(s.rootLogin)) throw httpError(400, 'Invalid root login value'); lines.push(`PermitRootLogin ${s.rootLogin}`); }
  if (typeof s.passwordAuth === 'boolean') {
    lines.push(`PasswordAuthentication ${s.passwordAuth ? 'yes' : 'no'}`);
    lines.push(`KbdInteractiveAuthentication ${s.passwordAuth ? 'yes' : 'no'}`);
  }
  if (s.maxAuthTries != null) { const n = Number(s.maxAuthTries); if (!Number.isInteger(n) || n < 1 || n > 10) throw httpError(400, 'Max auth tries must be 1-10'); lines.push(`MaxAuthTries ${n}`); }
  if (s.clientAliveInterval != null) { const n = Number(s.clientAliveInterval); if (!Number.isInteger(n) || n < 0 || n > 7200) throw httpError(400, 'Idle timeout out of range'); lines.push(`ClientAliveInterval ${n}`); lines.push(`ClientAliveCountMax ${Number.isInteger(Number(s.clientAliveCountMax)) ? Number(s.clientAliveCountMax) : 2}`); }
  if (typeof s.x11 === 'boolean') lines.push(`X11Forwarding ${s.x11 ? 'yes' : 'no'}`);
  if (s.loginGraceTime != null) { const n = Number(s.loginGraceTime); if (!Number.isInteger(n) || n < 10 || n > 600) throw httpError(400, 'Login grace time must be 10-600 seconds'); lines.push(`LoginGraceTime ${n}`); }
  if (typeof s.permitEmptyPasswords === 'boolean') lines.push(`PermitEmptyPasswords ${s.permitEmptyPasswords ? 'yes' : 'no'}`);
  // Real idle limit (OpenSSH 9.2+): close a session with no traffic in either direction, then the
  // connection once it has no channels left. 0/null = off.
  if (s.idleTimeoutMin) { const n = Number(s.idleTimeoutMin); if (!Number.isInteger(n) || n < 1 || n > 1440) throw httpError(400, 'Idle session timeout must be 1-1440 minutes'); lines.push(`ChannelTimeout session=${n}m`); lines.push(`UnusedConnectionTimeout ${n}m`); }
  lines.push(...userRuleLines(s.userRules, s.keptDeny, s.keptBlocks));
  return lines.join('\n') + '\n';
}

const USER_RULE_MODES = ['keys', 'password', 'blocked', 'sftp'];
// "SFTP only": files over SFTP, no shell, no tunnels, no terminal (checked on a real Debian 12 sshd).
const SFTP_BLOCK = ['ForceCommand internal-sftp', 'AllowTcpForwarding no', 'X11Forwarding no', 'PermitTTY no'];
/**
 * Per-user SSH rules, always last in the file: one global DenyUsers line (Blocked), then a Match User block
 * per Keys only / Keys and password user. A Match block ends with the file (checked on OpenSSH 8.2 and 9.2),
 * so nothing global may follow it here. keptDeny / keptBlocks (from parseAccessConf: patterns and Match
 * blocks written by hand) go on the same DenyUsers line and after DockGate's blocks, unchanged.
 */
function userRuleLines(rules, keptDeny = [], keptBlocks = []) {
  const entries = Object.entries(rules || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [name, mode] of entries) {
    if (!validExistingUsername(name)) throw httpError(400, 'Invalid username in SSH rules');
    if (!USER_RULE_MODES.includes(mode)) throw httpError(400, 'SSH login must be keys, password, blocked or sftp');
  }
  const out = [];
  const denied = [...entries.filter(([, m]) => m === 'blocked').map(([n]) => n), ...(keptDeny || [])];
  if (denied.length) out.push(`DenyUsers ${denied.join(' ')}`);
  for (const [name, mode] of entries) {
    if (mode === 'blocked') continue;
    if (mode === 'sftp') { out.push(`Match User ${name}`, ...SFTP_BLOCK.map(l => `    ${l}`)); continue; }
    const v = mode === 'password' ? 'yes' : 'no';
    out.push(`Match User ${name}`, `    PasswordAuthentication ${v}`, `    KbdInteractiveAuthentication ${v}`);
  }
  out.push(...(keptBlocks || []));
  return out;
}

/** The Access & SSH view from the read script sections. */
function accessState(sec) {
  const t = parseSshdT(sec.sshdT);
  // Settings from DockGate's old hardening file (99-dockgate.conf) are carried into the managed file.
  const dropin = { ...parseAccessConf(sec.legacy), ...parseAccessConf(sec.dropin) };
  const interval = Number(t.clientaliveinterval || 0), count = Number(t.clientalivecountmax || 3);
  const ver = /OpenSSH_(\d+)\.(\d+)/.exec(sec.sshver || '');
  const supportsIdle = !!ver && (Number(ver[1]) > 9 || (Number(ver[1]) === 9 && Number(ver[2]) >= 2));
  const ct = /session=(\d+)([smhd]?)/.exec(t.channeltimeout || '');
  const idleMin = ct ? Math.round(Number(ct[1]) * ({ s: 1 / 60, m: 1, h: 60, d: 1440 }[ct[2] || 's'] || 1 / 60)) : 0;
  return {
    sshPort: t.port[0] || 22,
    ports: t.port.length ? t.port : [22],
    rootLogin: t.permitrootlogin === 'without-password' ? 'prohibit-password' : (t.permitrootlogin || 'prohibit-password'),
    passwordAuth: (t.passwordauthentication || 'yes') === 'yes',
    maxAuthTries: Number(t.maxauthtries || 6),
    deadTimeoutMin: interval > 0 ? Math.round((interval * count) / 60) : 0,
    idleTimeoutMin: idleMin,
    supportsIdleTimeout: supportsIdle,
    sshVersion: ver ? `${ver[1]}.${ver[2]}` : null,
    loginGraceTime: Number(t.logingracetime || 120),
    x11: (t.x11forwarding || 'no') === 'yes',
    legacyFile: !!(sec.legacy && sec.legacy.trim()),
    dropin,
    includesDropins: /sshd_config\.d/i.test(sec.include || ''),
    readable: !!(sec.sshdT && t.port.length),
    rebootRequired: /^yes$/m.test(sec.reboot || ''),
    isRoot: String(sec.uid || '').trim() === '0',
  };
}

// ---------------------------------------------------------------- users
/** Split an authorized_keys options field on the commas outside double quotes (command="a,b" stays whole). */
function splitKeyOptions(text) {
  const out = [];
  let cur = '', quoted = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && quoted && s[i + 1] === '"') { cur += c + s[++i]; continue; } // only \" is an escape, as in OpenSSH
    if (c === '"') quoted = !quoted;
    if (c === ',' && !quoted) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const optName = (tok) => tok.split('=')[0].trim().toLowerCase();
const optValue = (tok) => { const m = /^[A-Za-z0-9-]+\s*=\s*"((?:[^"\\]|\\.)*)"$/.exec(tok.trim()); return m ? m[1] : null; };
const NO_FORWARDING = ['no-port-forwarding', 'no-agent-forwarding', 'no-x11-forwarding'];
/** What the options of one key say: { from: [pattern]|null, expiryTime: 'YYYYMMDD...'|null, noForwarding, command }. */
function keyOptionsOf(tokens) {
  const get = (n) => { const t = tokens.find(x => optName(x) === n); return t ? optValue(t) : null; };
  const has = (n) => tokens.some(x => optName(x) === n);
  const from = get('from');
  return {
    from: from ? from.split(',').map(x => x.trim()).filter(Boolean) : null,
    expiryTime: get('expiry-time'),
    // restrict turns forwarding off unless an option after it turns some back on (restrict,port-forwarding)
    noForwarding: (has('restrict') && !['port-forwarding', 'agent-forwarding', 'x11-forwarding'].some(has)) || NO_FORWARDING.every(has),
    command: get('command'),
  };
}

/** RSA modulus size in bits from a key blob (string type, mpint e, mpint n); null when it cannot be read. */
function rsaBits(b64) {
  try {
    const blob = Buffer.from(b64, 'base64');
    let off = 0;
    const next = () => { const len = blob.readUInt32BE(off); const v = blob.slice(off + 4, off + 4 + len); off += 4 + len; return v; };
    next(); next(); // type, e
    const n = next();
    return n.length ? BigInt(`0x${n.toString('hex')}`).toString(2).length : null;
  } catch (e) { return null; } // best-effort: a malformed blob has no size
}

/** A DSA line (never accepted as a new key, but listed so it can be seen and removed). */
function parseDssLine(t) {
  const parts = t.split(/\s+/);
  const i = parts.indexOf('ssh-dss');
  if (i < 0 || !/^[A-Za-z0-9+/]+={0,3}$/.test(parts[i + 1] || '')) return null;
  const blob = Buffer.from(parts[i + 1], 'base64');
  try { if (blob.slice(4, 4 + blob.readUInt32BE(0)).toString('ascii') !== 'ssh-dss') return null; } catch (e) { return null; }
  return { type: 'ssh-dss', b64: parts[i + 1], comment: parts.slice(i + 2).join(' ').replace(/[^A-Za-z0-9 @._+:-]/g, '').slice(0, 80), fingerprint: keyFingerprint(parts[i + 1]), options: i > 0 };
}

/**
 * Where the key itself (type and base64) starts in a line: the LAST "type base64" pair, so a copy of the base64
 * inside an option (command="echo AAAA...") is not taken for it.
 */
function keyStart(t, k) {
  const re = new RegExp(`(^|\\s)${k.type.replace(/[.+]/g, '\\$&')}\\s+${k.b64.replace(/[+/=]/g, '\\$&')}(?=\\s|$)`, 'g');
  let at = -1, m;
  while ((m = re.exec(t))) at = m.index + m[1].length;
  return at;
}

/** Can this key log in? Not DSA (OpenSSH >= 7.0 refuses it), not RSA under 1024 bits (refused since 9.1), not
 * past its expiry-time, not a forced-command key. now: ms. */
function keyCanLogIn(k, now = Date.now()) {
  if (k.forced || k.type === 'ssh-dss' || (k.type === 'ssh-rsa' && k.bits && k.bits < 1024)) return false;
  const t = /^(\d{4})(\d{2})(\d{2})/.exec((k.opts && k.opts.expiryTime) || '');
  return !(t && Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3])) <= now);
}

/**
 * An allowed-from entry DockGate writes: an IP address, or a CIDR range whose host bits are zero - sshd refuses
 * the whole key (from every address) when one entry is like 192.168.1.10/24.
 */
function validFromEntry(s) {
  const m = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(String(s || '').trim());
  if (!m) return false;
  const v = net.isIP(m[1]);
  if (!v) return false;
  if (m[2] === undefined) return true;
  const bits = Number(m[2]), size = v === 4 ? 32 : 128;
  if (bits > size) return false;
  let n;
  if (v === 4) n = m[1].split('.').reduce((a, x) => (a << 8n) + BigInt(Number(x)), 0n);
  else {
    const [head, tail = ''] = m[1].includes('::') ? m[1].split('::') : [m[1], null];
    const hp = head ? head.split(':') : [], tp = tail === null ? [] : (tail ? tail.split(':') : []);
    const groups = tail === null ? hp : [...hp, ...Array(8 - hp.length - tp.length).fill('0'), ...tp];
    if (groups.length !== 8 || groups.some(g => g.includes('.'))) return false; // IPv4-mapped forms: not offered
    n = groups.reduce((a, g) => (a << 16n) + BigInt(parseInt(g || '0', 16)), 0n);
  }
  const hostBits = BigInt(size - bits);
  return (n & ((1n << hostBits) - 1n)) === 0n;
}

/** Parse authorized_keys content into keys (index = position among KEY lines, used for deletion). */
function parseAuthorizedKeys(text) {
  const keys = [];
  for (const line of String(text || '').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const k = parsePublicKey(t) || parseDssLine(t);
    if (!k) continue;
    // the options field: everything before the key type
    const optText = k.options ? t.slice(0, Math.max(0, keyStart(t, k))).trim() : '';
    const tokens = splitKeyOptions(optText);
    const opts = keyOptionsOf(tokens);
    // forced: a command="..." option - the key runs that program (git hosting, backups ... or a shell). Its
    // command is kept so callers can tell a git-hosting key from command="/bin/bash".
    const forced = tokens.some(x => optName(x) === 'command');
    const bits = k.type === 'ssh-rsa' ? rsaBits(k.b64) : null;
    const weak = k.type === 'ssh-dss' ? 'DSA' : k.type === 'ssh-rsa' && bits && bits < 2048 ? `RSA ${bits} bits` : null;
    keys.push({ type: k.type, fingerprint: k.fingerprint, comment: k.comment, options: k.options, forced, forcedCommand: opts.command, opts, bits, weak, raw: t });
  }
  return keys;
}

/** Remove the key with this fingerprint from authorized_keys content (comments/other lines kept). */
function removeAuthorizedKey(text, fingerprint) {
  let removed = 0;
  const kept = String(text || '').split('\n').filter((line) => {
    const k = parsePublicKey(line.trim()) || parseDssLine(line.trim()); // a listed DSA key can be removed too
    if (k && k.fingerprint === fingerprint) { removed++; return false; }
    return true;
  });
  return { content: kept.join('\n').replace(/\n*$/, '\n'), removed };
}

const FORWARDING_OPTS = ['no-port-forwarding', 'no-agent-forwarding', 'no-X11-forwarding'];
/**
 * Change the options of every line holding the key with this fingerprint; other options (command=, no-pty ...),
 * the comment and every other line stay as they are. change: { from: [ip|cidr]|null, expiresDay: 'YYYYMMDD'|null,
 * noForwarding: bool } - a missing field is left alone, null removes it. Throws 400 on a bad value.
 * Returns { content, changed } (lines changed).
 */
function setKeyOptions(content, fingerprint, change = {}) {
  const { from, expiresDay, noForwarding } = change;
  if (from !== undefined && from !== null) {
    if (!Array.isArray(from) || !from.length || from.length > 20 || !from.every(validFromEntry)) throw httpError(400, 'Allowed from: 1-20 IP addresses or CIDR ranges with a zero host part (192.168.1.0/24, not 192.168.1.10/24)');
  }
  if (expiresDay !== undefined && expiresDay !== null && !/^\d{8}$/.test(String(expiresDay))) throw httpError(400, 'Key end date: YYYYMMDD');
  let changed = 0;
  const lines = String(content || '').split('\n').map((line) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return line;
    const k = parsePublicKey(t) || parseDssLine(t);
    if (!k || k.fingerprint !== fingerprint) return line;
    const typeAt = keyStart(t, k);
    if (typeAt < 0) return line;
    let tokens = splitKeyOptions(k.options ? t.slice(0, typeAt).trim() : '');
    if (noForwarding === false && tokens.some(x => optName(x) === 'restrict')) throw httpError(400, 'This key uses "restrict" - turn forwarding on for it by hand');
    const drop = (names) => { tokens = tokens.filter(x => !names.includes(optName(x))); };
    if (from !== undefined) { drop(['from']); if (from) tokens.push(`from="${from.join(',')}"`); }
    if (expiresDay !== undefined) { drop(['expiry-time']); if (expiresDay) tokens.push(`expiry-time="${expiresDay}"`); }
    if (noForwarding !== undefined) { drop(NO_FORWARDING); if (noForwarding) tokens.push(...FORWARDING_OPTS); }
    changed++;
    return `${tokens.length ? `${tokens.join(',')} ` : ''}${t.slice(typeAt)}`;
  });
  return { content: lines.join('\n'), changed };
}

/**
 * `sudo -l -U <user>` output per user, each block headed "## <user>" (READ_USERS @@sudol).
 * Returns Map name -> { allowed, mode }: mode 'nopasswd' (all commands, no password), 'password' (all
 * commands, password asked) or 'limited' (only some commands); null when not allowed. Empty Map when
 * sudo printed nothing (not installed / not readable) - callers then fall back to the group rule.
 */
function parseSudoList(text) {
  const res = new Map();
  let name = null, rules = null, sawVerdict = false;
  const finish = () => {
    if (!name || !sawVerdict) return;
    if (!rules || !rules.length) { res.set(name, { allowed: false, mode: null, commands: [] }); return; }
    const full = rules.filter(r => r.commands.includes('ALL'));
    const mode = full.length ? (full.some(r => r.nopasswd) ? 'nopasswd' : 'password') : 'limited';
    res.set(name, { allowed: true, mode, commands: rules.flatMap(r => r.commands) });
  };
  for (const line of String(text || '').split('\n')) {
    const head = /^## (\S+)\s*$/.exec(line);
    if (head) { finish(); name = head[1]; rules = null; sawVerdict = false; continue; }
    if (/is not allowed to run sudo/.test(line)) { sawVerdict = true; rules = []; continue; }
    if (/may run the following commands/.test(line)) { sawVerdict = true; rules = []; continue; }
    // "    (ALL : ALL) ALL", "    (ALL) NOPASSWD: ALL", "    (root) NOPASSWD: /usr/bin/docker, /bin/ls"
    const m = rules && /^\s+\(([^)]*)\)\s*(.*)$/.exec(line);
    if (!m) continue;
    const tags = /^((?:[A-Z_]+:\s*)*)(.*)$/.exec(m[2]);
    rules.push({ nopasswd: /\bNOPASSWD:/.test(tags[1]), commands: tags[2].split(',').map(s => s.trim()) });
  }
  finish();
  return res;
}

/**
 * Non-comment sudoers lines "path:lineNo:content" (READ_USERS @@sudosrc) -> the user / %group each line
 * grants to. Defaults, @include / #include and alias definitions are skipped.
 */
function parseSudoSources(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^([^:]+):(\d+):\s*(\S+)/.exec(line);
    if (!m) continue;
    // sudo's #includedir skips sudoers.d files with a "." in the name or ending in "~" (editor and package
    // backups, DockGate's own .dockgate-bak) - they grant nothing.
    if (m[1].startsWith('/etc/sudoers.d/') && /[.]|~$/.test(m[1].slice('/etc/sudoers.d/'.length))) continue;
    const who = m[3];
    if (/^(Defaults|@include|#include|User_Alias|Runas_Alias|Host_Alias|Cmnd_Alias)/.test(who)) continue;
    out.push({ path: m[1], line: Number(m[2]), who: who.replace(/^%/, ''), isGroup: who.startsWith('%') });
  }
  return out;
}

// DockGate's "services" level (plans SUDO_LEVELS): systemctl start / stop / restart of named .service units.
const SERVICES_CMD_RE = /^\/(usr\/)?bin\/systemctl (start|stop|restart) ([A-Za-z0-9_][A-Za-z0-9_.-]*\.service)$/;
/** The named units of a "services" rule, or null when the rule is anything else (wildcards, missing verbs). */
function serviceUnitsOf(commands) {
  if (!commands || !commands.length) return null;
  const verbs = new Map();
  for (const c of commands) {
    const m = SERVICES_CMD_RE.exec(c);
    if (!m) return null;
    if (!verbs.has(m[3])) verbs.set(m[3], new Set());
    verbs.get(m[3]).add(m[2]);
  }
  return [...verbs.values()].every(v => v.size === 3) ? [...verbs.keys()].sort() : null;
}
/**
 * The sudo level as Users & keys offers it: none | nopasswd | password | services | other (limited in another
 * way, or unknown because sudo -l gave nothing). listed: parseSudoList entry.
 */
function sudoLevelOf(uid, listed, sources) {
  if (uid === 0) return 'nopasswd';
  if (!listed) return sources.length ? 'other' : 'none';
  if (!listed.allowed) return 'none';
  if (listed.mode !== 'limited') return listed.mode;
  return serviceUnitsOf(listed.commands) ? 'services' : 'other';
}

/**
 * Users view from the read script sections. `today` = days since epoch (for account expiry).
 * Human accounts only: uid 0, UID_MIN (login.defs, default 1000) - 59999, and below UID_MIN an account
 * with a login shell and a password or a key.
 */
function usersState(sec, today = Math.floor(Date.now() / 86400000)) {
  const groups = {};
  for (const line of String(sec.groups || '').split('\n')) {
    const p = line.split(':');
    if (p.length >= 4) groups[p[0]] = new Set(p[3].split(',').filter(Boolean));
  }
  const shadow = {};
  for (const line of String(sec.shadow || '').split('\n')) {
    const p = line.split(':');
    if (p.length >= 3) shadow[p[0]] = { first: p[1], expire: p[2], lastchg: p[3], max: p[4] };
  }
  const dayNum = (v) => (/^\d+$/.test(String(v || '')) ? Number(v) : null);
  const sudoersFiles = new Set(String(sec.sudoersd || '').split('\n').map(s => s.trim()).filter(Boolean));
  const t = parseSshdT(sec.sshd);
  const passwordAuth = (t.passwordauthentication || 'yes') === 'yes';
  const rootLogin = t.permitrootlogin === 'without-password' ? 'prohibit-password' : (t.permitrootlogin || 'prohibit-password');
  const lastlog = {};
  for (const line of String(sec.lastlog || '').split('\n')) {
    const m = /^(\S+)\s+(.*)$/.exec(line.trim());
    if (m && !/Never logged in/i.test(m[2])) lastlog[m[1]] = m[2].replace(/\s+/g, ' ').trim();
  }
  const inGroup = (g, u) => !!(groups[g] && groups[g].has(u));
  const uidMinM = /^UID_MIN\s+(\d+)/m.exec(String(sec.logindefs || ''));
  const uidMin = uidMinM ? Number(uidMinM[1]) : 1000;
  const LOGIN_SHELL = (sh) => !!sh && !/(nologin|false|sync|shutdown|halt)$/.test(sh);
  const sudoList = parseSudoList(sec.sudol);
  const sudoLines = parseSudoSources(sec.sudosrc);
  const dockgateFile = (n) => `/etc/sudoers.d/${dockgateSudoersName(n)}`;
  // Where a user's sudo comes from, in sudoers order, one entry per group / file.
  const sourcesOf = (name) => {
    const res = [], seen = new Set();
    const add = (key, src) => { if (!seen.has(key)) { seen.add(key); res.push(src); } };
    for (const l of sudoLines) {
      if (l.isGroup) { if (inGroup(l.who, name)) add('g:' + l.who, { kind: 'group', group: l.who }); continue; }
      if (l.who !== name) continue;
      if (l.path === dockgateFile(name)) add('dockgate', { kind: 'dockgate' });
      else if (l.path === '/etc/sudoers') add('sudoers', { kind: 'sudoers', path: '/etc/sudoers' });
      else add('f:' + l.path, { kind: 'file', path: l.path });
    }
    return res;
  };
  // Without sudo -l / sudoers lines: the admin groups and DockGate's own file, as before.
  const fallbackSources = (name) => [
    ...['sudo', 'wheel', 'admin'].filter(g => inGroup(g, name)).map(g => ({ kind: 'group', group: g })),
    ...(sudoersFiles.has(dockgateSudoersName(name)) ? [{ kind: 'dockgate' }] : []),
  ];
  // SSH login per user: DockGate's rules (drop-in), else the server default; root follows PermitRootLogin.
  const sshRules = parseAccessConf(sec.dropin).userRules;
  const sshVer = /OpenSSH_(\d+)\.(\d+)/.exec(String(sec.sshver || ''));
  const perUserSsh = !!sshVer && (Number(sshVer[1]) > 8 || (Number(sshVer[1]) === 8 && Number(sshVer[2]) >= 2));
  const ROOT_SSH = { no: 'blocked', 'prohibit-password': 'keys', 'forced-commands-only': 'keys', yes: 'password' };
  const users = [];
  for (const line of String(sec.passwd || '').split('\n')) {
    const p = line.split(':');
    if (p.length < 7) continue;
    const [name, , uidS, , , home, shell] = p;
    const uid = Number(uidS);
    if (!(uid >= 0 && uid < 60000)) continue;
    const sh = shadow[name] || {};
    const expired = sh.expire && /^\d+$/.test(sh.expire) && Number(sh.expire) <= today;
    const hasPassword = sh.first === '$';
    const locked = !!expired;
    const keys = parseAuthorizedKeys(sec['keys ' + name]).map(({ raw, ...k }) => k);
    // Below UID_MIN (system range): a person only when the account can log in - a login shell and a
    // password or a key (accounts made by hand or on older systems, e.g. uid 500).
    if (uid !== 0 && uid < uidMin && (!LOGIN_SHELL(shell) || !(hasPassword || keys.some(k => !k.forced)))) continue;
    // Service accounts (nologin/false shell, no keys) are not people - keep them out of the list.
    if (uid !== 0 && /(nologin|\/false)$/.test(shell || '') && !keys.length) continue;
    const listed = sudoList.get(name);
    const sudoSources = sudoLines.length ? sourcesOf(name) : fallbackSources(name);
    users.push({
      name, uid, home, shell,
      sudo: uid === 0 || (listed ? listed.allowed : sudoSources.length > 0),
      sudoMode: listed ? listed.mode : null,
      sudoLevel: sudoLevelOf(uid, listed, sudoSources),
      sudoUnits: (listed && listed.mode === 'limited' && serviceUnitsOf(listed.commands)) || [],
      sudoSources,
      docker: uid === 0 || inGroup('docker', name),
      logs: inGroup('adm', name) || inGroup('systemd-journal', name), // read logs without sudo
      keys, hasPassword, locked,
      passwordLogin: hasPassword && !locked && passwordAuth && (uid !== 0 || rootLogin === 'yes'),
      lastLogin: lastlog[name] || null,
      dockgateSudoers: sudoersFiles.has(dockgateSudoersName(name)),
      // days since epoch; max 99999 = no limit; expire 1 = DockGate's Lock, not an "access until" date
      passwordMaxDays: dayNum(sh.max) !== null && dayNum(sh.max) < 99999 ? dayNum(sh.max) : null,
      passwordChangedDay: dayNum(sh.lastchg),
      expiresDay: dayNum(sh.expire) !== null && dayNum(sh.expire) > 1 ? dayNum(sh.expire) : null,
      sshRule: uid === 0 ? null : (sshRules[name] || null),
      sshLogin: uid === 0 ? (ROOT_SSH[rootLogin] || 'keys') : (sshRules[name] || (passwordAuth ? 'password' : 'keys')),
    });
  }
  // Rules whose account is gone: a new account with that name would inherit them - listed so they can be cleared.
  const orphanSshRules = Object.keys(sshRules).filter(n => !users.some(u => u.name === n)).sort();
  // Login shells offered: /etc/shells (absolute, plain paths) and nologin, each once, in file order.
  const shells = [...new Set(String(sec.shells || '').split('\n').map(s => s.trim()).filter(s => /^\/[A-Za-z0-9/._-]+$/.test(s)))];
  return { users, passwordAuth, rootLogin, perUserSsh, orphanSshRules, shells };
}

// ---------------------------------------------------------------- firewall
/** Parse `ufw status numbered`. Rules carry n, to, action (ALLOW/DENY/REJECT/LIMIT), dir (IN/OUT/FWD), from, v6. */
function parseUfwNumbered(out) {
  const text = String(out || '');
  const active = /Status:\s*active/i.test(text);
  const rules = [];
  for (const line of text.split('\n')) {
    const m = /^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+?)\s*(?:#\s*(.*))?$/.exec(line.trim());
    if (!m) continue;
    const to = m[2].trim();
    // trailing attributes ufw prints after the source: "(out)", "(log)", "(log-all, out)"
    const attrs = (/\s+\(((?:out|log|log-all)(?:,\s*(?:out|log|log-all))*)\)\s*$/.exec(m[5]) || [])[1] || '';
    const from = m[5].replace(/\s+\((?:out|log|log-all)(?:,\s*(?:out|log|log-all))*\)\s*$/, '').trim();
    rules.push({ n: Number(m[1]), to: to.replace(/\s*\(v6\)$/, ''), action: m[3], dir: m[4] || 'IN', from: from.replace(/\s*\(v6\)$/, ''), v6: /\(v6\)/.test(to) || /\(v6\)/.test(from), note: (m[6] || '').trim(), attrs });
  }
  return { active, rules };
}

/**
 * "8080" / "8080/tcp" / "9000:9010/udp" (UFW) / "9000-9010/udp" (firewalld) -> { port, portEnd, proto }
 * (proto null = both). Non-port targets ("Anywhere", "OpenSSH") -> null.
 */
function ruleTarget(to) {
  const m = /^(\d+)(?:[:-](\d+))?(?:\/(tcp|udp))?$/.exec(String(to).trim());
  return m ? { port: Number(m[1]), portEnd: Number(m[2] || m[1]), proto: m[3] || null } : null;
}
/** Does a rule target cover this port/proto? exact: only a single-port target counts (for deleting). */
function targetCovers(t, port, proto, exact) {
  if (!t || (t.proto && t.proto !== proto)) return false;
  return exact ? (t.port === port && t.portEnd === port) : (port >= t.port && port <= t.portEnd);
}

// ---------------------------------------------------------------- firewalld
const FWD_ZONE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const FWD_SERVICE_RE = /^[A-Za-z0-9_.+-]{1,64}$/;

/**
 * `firewall-cmd --list-all` (one zone) + service -> ports lines ("ssh 22/tcp") > UFW-shaped rules, so the
 * port table, the open/close actions and the rule list work the same way for both firewalls.
 * Each rule: { n, to, action, dir:'IN', from, v6:false, note, kind:'service'|'port'|'rich', key }.
 * Deny rich rules come first - firewalld checks its deny rules before any allow.
 */
function parseFirewalld(listAll, svcPorts) {
  const text = String(listAll || '');
  const head = /^(\S+)(?:\s+\(([^)]*)\))?\s*$/m.exec(text.split('\n').find(l => l.trim()) || '');
  const zone = head && FWD_ZONE_RE.test(head[1]) ? head[1] : null;
  const field = (name) => { const m = new RegExp('^\\s*' + name + ':[ \\t]*(.*)$', 'm').exec(text); return m ? m[1].trim().split(/\s+/).filter(Boolean) : []; };
  const svcMap = {};
  for (const line of String(svcPorts || '').split('\n')) {
    const [name, ...ports] = line.trim().split(/\s+/);
    if (name && FWD_SERVICE_RE.test(name)) svcMap[name] = ports.filter(x => /^\d+(-\d+)?\/(tcp|udp|sctp|dccp)$/.test(x));
  }
  const allow = [], deny = [];
  for (const svc of field('services')) {
    const ports = svcMap[svc] || [];
    if (!ports.length) allow.push({ to: svc, action: 'ALLOW', from: 'Anywhere', kind: 'service', key: svc, note: 'service' });
    for (const p of ports) allow.push({ to: p, action: 'ALLOW', from: 'Anywhere', kind: 'service', key: svc, note: `service ${svc}` });
  }
  for (const p of field('ports')) if (/^\d+(-\d+)?\/(tcp|udp)$/.test(p)) allow.push({ to: p, action: 'ALLOW', from: 'Anywhere', kind: 'port', key: p, note: '' });
  // rich rules: one per line, indented under "rich rules:"
  const ri = text.split('\n').findIndex(l => /^\s*rich rules:/.test(l));
  if (ri >= 0) {
    for (const raw of text.split('\n').slice(ri + 1)) {
      const line = raw.trim();
      if (!/^rule\b/.test(line)) { if (line && !/^rule/.test(line) && /^\S+:/.test(line)) break; continue; }
      const src = (/source address="([^"]+)"/.exec(line) || [])[1];
      const port = (/port port="(\d+(?:-\d+)?)" protocol="(tcp|udp)"/.exec(line) || []);
      const svc = (/service name="([^"]+)"/.exec(line) || [])[1];
      const act = /\s(reject|drop)\b/.test(line) ? 'DENY' : (/\saccept\b/.test(line) ? 'ALLOW' : 'OTHER');
      const tos = port[1] ? [`${port[1]}/${port[2]}`] : (svc ? (svcMap[svc] || [svc]) : ['Anywhere']);
      const not = /source NOT address/.test(line);
      for (const to of tos) {
        const r = { to, action: act, from: src ? (not ? `not ${src}` : src) : 'Anywhere', kind: 'rich', key: line, note: 'rich rule', v6: /family="ipv6"/.test(line) };
        (act === 'DENY' ? deny : allow).push(r);
      }
    }
  }
  const rules = [...deny, ...allow].map((r, i) => ({ n: i + 1, dir: 'IN', v6: false, ...r }));
  return { zone, active: !!zone, rules };
}

/** Listening sockets from `ss -H -tulpn` (or `netstat -tulpn` on hosts without iproute2). */
function parseSs(out) {
  const res = [];
  const seen = new Set();
  for (const line of String(out || '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 5) continue;
    const proto = f[0].startsWith('tcp') ? 'tcp' : (f[0].startsWith('udp') ? 'udp' : null);
    if (!proto) continue;
    const netstat = /^\d+$/.test(f[1]); // netstat: proto recv-q send-q local foreign [state] pid/prog
    if (netstat && proto === 'tcp' && f[5] !== 'LISTEN') continue;
    const local = netstat ? f[3] : f[4];
    const i = local.lastIndexOf(':');
    if (i < 0) continue;
    const port = Number(local.slice(i + 1));
    let bind = local.slice(0, i).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
    if (bind === '*') bind = '0.0.0.0';
    if (!port) continue;
    const proc = netstat ? ((/\d+\/(\S+)/.exec(f[f.length - 1]) || [])[1] || null) : ((/\(\("([^"]+)"/.exec(line) || [])[1] || null);
    const key = `${proto}|${port}|${bind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    res.push({ proto, port, bind, process: proc });
  }
  return res;
}

/** Published ports from `docker ps --format '{{.Names}}|{{.Ports}}'`. */
function parseDockerPorts(out) {
  const res = [];
  for (const line of String(out || '').split('\n')) {
    const [name, ports] = line.split('|');
    if (!name || !ports) continue;
    for (const part of ports.split(',')) {
      const m = /^\s*(?:\[?([0-9a-fA-F:.]*)\]?:)?(\d+)(?:-\d+)?->(\d+)(?:-\d+)?\/(tcp|udp)/.exec(part);
      if (!m) continue;
      res.push({ container: name.trim(), hostIp: m[1] || '0.0.0.0', hostPort: Number(m[2]), containerPort: Number(m[3]), proto: m[4] });
    }
  }
  return res;
}

const isLoopback = (bind) => /^127\./.test(bind) || bind === '::1' || bind === 'localhost';

/** Does a rule set (non-v6 side wins) allow this port/proto? Returns { allowed, from } or null. */
function findAllow(rules, port, proto, dir) {
  for (const r of rules) {
    if (r.action !== 'ALLOW' && r.action !== 'LIMIT') continue;
    if (dir === 'FWD' ? r.dir !== 'FWD' : r.dir === 'FWD') continue;
    if (r.v6 || /^not /.test(r.from)) continue;
    if (!targetCovers(ruleTarget(r.to), port, proto, false)) continue;
    return { from: r.from === 'Anywhere' ? 'any' : r.from };
  }
  return null;
}

/**
 * The "Listening ports" table: every listener with who uses it and where it is reachable from.
 * exposure: local (loopback), bypass (container port while Docker isolation is off), public, restricted, internal
 */
function computePorts({ listeners, dockerPorts, ufw, isolation, sshPort }) {
  const rows = [];
  const byHostPort = new Map(dockerPorts.map(d => [`${d.proto}|${d.hostPort}`, d]));
  const seen = new Set();
  const add = (row) => { const k = `${row.proto}|${row.port}`; if (seen.has(k)) return; seen.add(k); rows.push(row); };
  for (const d of dockerPorts) {
    if (isLoopback(d.hostIp)) { add({ port: d.hostPort, proto: d.proto, bind: d.hostIp, usedBy: d.container, kind: 'container', container: d.container, containerPort: d.containerPort, exposure: 'local' }); continue; }
    let exposure, restrictedTo = null;
    if (!ufw.active) exposure = 'public';
    else if (!isolation) exposure = 'bypass';
    else {
      const a = findAllow(ufw.rules, d.containerPort, d.proto, 'FWD');
      exposure = a ? (a.from === 'any' ? 'public' : 'restricted') : 'internal';
      if (a && a.from !== 'any') restrictedTo = a.from;
    }
    add({ port: d.hostPort, proto: d.proto, bind: d.hostIp, usedBy: d.container, kind: 'container', container: d.container, containerPort: d.containerPort, exposure, restrictedTo });
  }
  for (const l of listeners) {
    if (byHostPort.has(`${l.proto}|${l.port}`)) continue;
    if (l.process === 'docker-proxy') continue; // its container row is already there
    let exposure, restrictedTo = null;
    if (isLoopback(l.bind)) exposure = 'local';
    else if (!ufw.active) exposure = 'public';
    else {
      const a = findAllow(ufw.rules, l.port, l.proto, 'IN');
      exposure = a ? (a.from === 'any' ? 'public' : 'restricted') : 'internal';
      if (a && a.from !== 'any') restrictedTo = a.from;
    }
    add({ port: l.port, proto: l.proto, bind: l.bind, usedBy: l.process || 'unknown', kind: 'host', isSsh: l.port === sshPort && l.proto === 'tcp', exposure, restrictedTo });
  }
  return rows.sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto));
}

/** Rule numbers (descending - numbers shift on delete) that allow port/proto [from src] for dir. */
function ruleNumbersFor(rules, { port, proto, dir, from }) {
  return rules.filter((r) => {
    if (r.action !== 'ALLOW' && r.action !== 'LIMIT') return false;
    if (dir === 'FWD' ? r.dir !== 'FWD' : r.dir === 'FWD') return false;
    if (!targetCovers(ruleTarget(r.to), port, proto, true)) return false;
    if (from && from !== 'any' && r.from !== from) return false;
    return true;
  }).map(r => r.n).sort((a, b) => b - a);
}

/** A DNS name or IP address that is safe to put in a config line. */
function validHost(h) {
  const s = String(h || '').trim();
  if (isIpOrCidr(s) && !s.includes('/')) return true;
  return s.length <= 253 && /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(s);
}

/** chrony.conf -> active NTP sources + whether DockGate manages them. */
function parseChronyConf(text) {
  const servers = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^(pool|server)\s+(\S+)/.exec(line.trim());
    if (m) servers.push({ type: m[1], host: m[2] });
  }
  return { servers, managed: /^# BEGIN DOCKGATE-NTP/m.test(String(text || '')) };
}

module.exports = {
  httpError, validUsername, validExistingUsername, dockgateSudoersName, assertNewUsername, assertPassword, assertExpiryDate, parseSudoList, parseSudoSources, parsePublicKey, assertPublicKey, keyFingerprint,
  validPort, assertPort, assertProto, assertSource,
  sections, parseSshdT, parseAccessConf, buildAccessConf, accessState, ROOT_LOGIN_VALUES,
  parseAuthorizedKeys, splitKeyOptions, keyOptionsOf, keyCanLogIn, validFromEntry, removeAuthorizedKey, setKeyOptions, usersState,
  validHost, parseChronyConf,
  parseUfwNumbered, ruleTarget, targetCovers, parseFirewalld, FWD_ZONE_RE, FWD_SERVICE_RE, parseSs, parseDockerPorts, computePorts, ruleNumbersFor, isLoopback,
};
