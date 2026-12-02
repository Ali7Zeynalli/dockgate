// Users & keys activity: SSH login events, sudo commands and open SSH sessions, parsed from the text the
// server prints (journald short-iso, rsyslog ISO or classic syslog; ps and who). Pure - no SSH, no DB.
// Auth lines can hold what a user typed on a command line: they are only returned to the admin, never logged.
'use strict';

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const ISO_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2}:?\d{2}|Z)?\s/;
const SYSLOG_RE = /^([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s/;

/**
 * Time of a log line in ms. ISO lines carry their offset. A classic syslog line has no year and no zone: it is
 * the server's local time (tz = its `date +%z`, e.g. "+0400"; default UTC) in now's year, or the year before
 * when that would be in the future (December lines read in January). null when the line has no time.
 */
function lineTime(line, now, tz = '+0000') {
  const iso = ISO_RE.exec(line);
  if (iso) {
    let zone = iso[2] || 'Z';
    if (/^[+-]\d{4}$/.test(zone)) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
    const t = Date.parse(`${iso[1].replace(/(\.\d{3})\d+/, '$1')}${zone}`);
    return Number.isNaN(t) ? null : t;
  }
  const s = SYSLOG_RE.exec(line);
  if (!s || !(s[1] in MONTHS)) return null;
  const z = /^([+-])(\d{2})(\d{2})$/.exec(String(tz || '').trim());
  const offsetMs = z ? (z[1] === '-' ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3])) * 60000 : 0;
  const at = (year) => Date.UTC(year, MONTHS[s[1]], Number(s[2]), Number(s[3]), Number(s[4]), Number(s[5])) - offsetMs;
  const y = now.getUTCFullYear();
  return at(y) > now.getTime() + 86400000 ? at(y - 1) : at(y);
}

// Only the message of a line logged by sshd itself ("sshd[pid]: ..."), matched whole. A user name is what
// the client sent: it may hold spaces and words like "Accepted ... from" - such names are dropped, so a
// login attempt cannot forge an event. (A local user can still write to a syslog FILE with logger; journald
// is read with _UID=0.)
const BODY_RE = /\bsshd(?:-session)?\[(\d+)\]: (.*)$/;
const ACCEPTED_RE = /^Accepted (\S+) for (\S+) from (\S+) port \d+ ssh2(?:: \S+ (SHA256:[A-Za-z0-9+/=]+))?$/;
const FAILED_RE = /^Failed (\S+) for (invalid user )?(.*) from (\S+) port \d+ ssh2$/;
const INVALID_RE = /^Invalid user (.*) from (\S+) port \d+$/;
const methodOf = (m) => (/^keyboard-interactive/.test(m) ? 'keyboard-interactive' : m);

/**
 * sshd lines -> [{ time, kind: accepted|failed|invalid, method, user, ip, fingerprint }], in input order.
 * One refused attempt logs "Invalid user x" and "Failed ... for invalid user x" with the same sshd pid: kept once.
 */
function parseAuthEvents(text, now = new Date(), tz) {
  const out = [];
  const invalidAt = new Map(); // "pid user" -> index of its "Invalid user" event
  for (const line of String(text || '').split('\n')) {
    const b = BODY_RE.exec(line);
    if (!b) continue;
    const [, pid, msg] = b;
    let e = null;
    const a = ACCEPTED_RE.exec(msg);
    if (a) e = { kind: 'accepted', method: methodOf(a[1]), user: a[2], ip: a[3], fingerprint: a[4] || null };
    const f = !e && FAILED_RE.exec(msg);
    if (f) e = { kind: f[2] ? 'invalid' : 'failed', method: methodOf(f[1]), user: f[3], ip: f[4], fingerprint: null };
    const i = !e && INVALID_RE.exec(msg);
    if (i) e = { kind: 'invalid', method: null, user: i[1], ip: i[2], fingerprint: null };
    if (!e || !e.user || /\s/.test(e.user)) continue;
    const ev = { time: lineTime(line, now, tz), ...e };
    const key = `${pid} ${e.user}`;
    if (e.kind === 'invalid' && invalidAt.has(key)) { out[invalidAt.get(key)].method = out[invalidAt.get(key)].method || e.method; continue; }
    if (e.kind === 'invalid') invalidAt.set(key, out.length);
    out.push(ev);
  }
  return out;
}

const SUDO_RE = /sudo(?:\[\d+\])?:\s+(\S+) : (.*?)\s*;?\s*(?:TTY=[^;]*; )?PWD=([^;]*) ; USER=([^;]*) ; COMMAND=(.*)$/;
/** sudo lines -> [{ time, user, runAs, command, pwd, failed }]; failed = refused (wrong password, not in sudoers). */
function parseSudoEvents(text, now = new Date(), tz) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = SUDO_RE.exec(line);
    if (!m) continue;
    out.push({ time: lineTime(line, now, tz), user: m[1], runAs: m[4].trim(), command: m[5].trim(), pwd: m[3].trim(), failed: m[2].trim() !== '' });
  }
  return out;
}

const SESSION_RE = /^\s*(\d+)\s+(\S+)\s+(\d+)\s+sshd(?:-session)?: ([^@\s]+)@([^,\s]+)(?:,\S+)?\s*$/; // "bob@pts/0,pts/1": first terminal
/**
 * Open SSH sessions: ps -eo pid=,user=,etimes=,args= lines titled "sshd: <u>@<tty>" (OpenSSH >= 9.8:
 * "sshd-session: ..."), with the address of a terminal session from who. -> [{ pid, user, tty, seconds, ip }]
 */
function parseSessions(psText, whoText) {
  const ipByTty = {};
  for (const line of String(whoText || '').split('\n')) {
    const m = /^(\S+)\s+(\S+)\s.*\(([^)]+)\)\s*$/.exec(line);
    if (m) ipByTty[`${m[1]} ${m[2]}`] = m[3];
  }
  const out = [];
  for (const line of String(psText || '').split('\n')) {
    const m = SESSION_RE.exec(line);
    if (!m || m[2] !== m[4]) continue; // the session process runs as its user ("[priv]" ones run as root)
    out.push({ pid: Number(m[1]), user: m[4], tty: m[5], seconds: Number(m[3]), ip: ipByTty[`${m[4]} ${m[5]}`] || null });
  }
  return out;
}

module.exports = { lineTime, parseAuthEvents, parseSudoEvents, parseSessions };
