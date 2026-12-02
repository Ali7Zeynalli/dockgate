'use strict';
// Users & keys activity: sshd login events, sudo commands and open SSH sessions, parsed from what the server prints.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../../server/security/activity');

const NOW = new Date('2026-12-02T12:00:00Z');

test('activity: sshd lines in journald ISO, rsyslog ISO and classic syslog form', () => {
  const text = [
    '2026-12-02T10:11:12+0000 h sshd[123]: Accepted publickey for bob from 203.0.113.5 port 5555 ssh2: ED25519 SHA256:abcDEF123',
    '2026-12-02T10:12:00.123456+00:00 h sshd[124]: Failed password for bob from 198.51.100.7 port 40000 ssh2',
    'Dec  2 09:00:01 h sshd[125]: Failed password for invalid user admin from 198.51.100.8 port 40001 ssh2',
    'Dec  1 08:00:00 h sshd[126]: Invalid user oracle from 198.51.100.9 port 40002',
    'Dec  1 07:00:00 h sshd[127]: Accepted keyboard-interactive/pam for bobby from 203.0.113.6 port 1 ssh2',
    'Dec  1 06:00:00 h sshd[128]: Connection closed by 1.2.3.4 port 22',
  ].join('\n');
  const ev = A.parseAuthEvents(text, NOW);
  assert.equal(ev.length, 5);
  assert.deepEqual(ev[0], { time: Date.parse('2026-12-02T10:11:12Z'), kind: 'accepted', method: 'publickey', user: 'bob', ip: '203.0.113.5', fingerprint: 'SHA256:abcDEF123' });
  assert.deepEqual([ev[1].kind, ev[1].method, ev[1].user, ev[1].time], ['failed', 'password', 'bob', Date.parse('2026-12-02T10:12:00.123Z')]);
  assert.deepEqual([ev[2].kind, ev[2].user, ev[2].ip], ['invalid', 'admin', '198.51.100.8'], 'failed for an invalid user is "invalid", user admin');
  assert.deepEqual([ev[3].kind, ev[3].user, ev[3].method], ['invalid', 'oracle', null]);
  assert.deepEqual([ev[4].kind, ev[4].method, ev[4].user], ['accepted', 'keyboard-interactive', 'bobby']);
});

test('activity: a syslog date without a year is never in the future', () => {
  const jan = new Date('2027-01-02T00:00:00Z');
  const [e] = A.parseAuthEvents('Dec 31 23:00:00 h sshd[1]: Accepted password for bob from 192.0.2.1 port 2 ssh2', jan);
  assert.equal(new Date(e.time).getUTCFullYear(), 2026);
});

test('activity: sudo lines - command, run as, failed attempts', () => {
  const text = [
    'Dec  2 10:00:00 h sudo:      bob : TTY=pts/0 ; PWD=/home/bob ; USER=root ; COMMAND=/usr/bin/apt update',
    '2026-12-02T10:05:00+0000 h sudo[9]:      bob : 3 incorrect password attempts ; TTY=pts/0 ; PWD=/home/bob ; USER=root ; COMMAND=/bin/ls /root',
    'Dec  2 10:06:00 h sudo:    eve : user NOT in sudoers ; TTY=pts/1 ; PWD=/ ; USER=root ; COMMAND=/bin/sh',
    'Dec  2 10:07:00 h sudo: pam_unix(sudo:session): session opened for user root',
  ].join('\n');
  const s = A.parseSudoEvents(text, NOW);
  assert.equal(s.length, 3);
  assert.deepEqual(s[0], { time: Date.parse('2026-12-02T10:00:00Z'), user: 'bob', runAs: 'root', command: '/usr/bin/apt update', pwd: '/home/bob', failed: false });
  assert.deepEqual([s[1].failed, s[1].command], [true, '/bin/ls /root']);
  assert.deepEqual([s[2].user, s[2].failed], ['eve', true]);
});

test('activity: sessions from ps (sshd and sshd-session titles) with the address from who', () => {
  const ps = ['  1234 bob        345 sshd: bob@pts/0', '  1235 root        10 sshd: bob [priv]', '  1300 deploy      12 sshd: deploy@notty',
    '  1400 bobby       50 sshd-session: bobby@pts/1', '  1500 bob        99 -bash'].join('\n');
  const who = ['bob      pts/0        2026-12-02 10:11 (203.0.113.5)', 'bobby    pts/1        2026-12-02 11:00 (2001:db8::1)'].join('\n');
  assert.deepEqual(A.parseSessions(ps, who), [
    { pid: 1234, user: 'bob', tty: 'pts/0', seconds: 345, ip: '203.0.113.5' },
    { pid: 1300, user: 'deploy', tty: 'notty', seconds: 12, ip: null },
    { pid: 1400, user: 'bobby', tty: 'pts/1', seconds: 50, ip: '2001:db8::1' },
  ]);
});

test('activity: a sudo line without TTY (sudo over ssh with no terminal) is read too', () => {
  const [s] = A.parseSudoEvents('2026-12-02T00:51:42.865166+00:00 h sudo:      bob : PWD=/home/bob ; USER=root ; COMMAND=/usr/bin/id -u', NOW);
  assert.deepEqual(s, { time: Date.parse('2026-12-02T00:51:42.865Z'), user: 'bob', runAs: 'root', command: '/usr/bin/id -u', pwd: '/home/bob', failed: false });
});

// ---------------------------------------------------------------- phase 5a final review fixes
test('review5: a crafted user name cannot forge an Accepted / Failed event (real sshd 10.3 lines)', () => {
  const crafted = [
    'Dec  2 10:00:00 h sshd[9]: Invalid user Accepted password for bob from 6.6.6.6 port 1 from 127.0.0.1 port 45934',
    'Dec  2 10:00:01 h sshd[9]: Failed password for invalid user Accepted password for bob from 6.6.6.6 port 1 from 127.0.0.1 port 45934 ssh2',
    'Dec  2 10:00:02 h logger: Accepted publickey for root from 1.2.3.4 port 1 ssh2: ED25519 SHA256:abc',
  ].join('\n');
  assert.deepEqual(A.parseAuthEvents(crafted, NOW), [], 'names with spaces and non-sshd lines are dropped');
});

test('review5: one refused attempt is one event (Invalid user + Failed ... invalid user of the same sshd pid)', () => {
  const ev = A.parseAuthEvents(['Dec  2 10:00:00 h sshd[9]: Invalid user x from 1.2.3.4 port 5', 'Dec  2 10:00:01 h sshd[9]: Failed password for invalid user x from 1.2.3.4 port 5 ssh2'].join('\n'), NOW);
  assert.deepEqual(ev.map(e => [e.kind, e.user, e.method]), [['invalid', 'x', 'password']]);
});

test('review5: classic syslog time uses the server\'s UTC offset', () => {
  const [e] = A.parseAuthEvents('Dec  2 10:00:00 h sshd[1]: Accepted password for bob from 192.0.2.1 port 2 ssh2', NOW, '+0400');
  assert.equal(new Date(e.time).toISOString(), '2026-12-02T06:00:00.000Z');
});

test('review5: a multiplexed session title (bob@pts/0,pts/1) is one session on its first terminal', () => {
  assert.deepEqual(A.parseSessions('  77 bob 5 sshd: bob@pts/0,pts/1', 'bob      pts/0        2026-12-02 10:11 (203.0.113.5)'), [{ pid: 77, user: 'bob', tty: 'pts/0', seconds: 5, ip: '203.0.113.5' }]);
});
