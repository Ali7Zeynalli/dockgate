'use strict';
// SSH key options (from=, expiry-time=, forwarding) and weak keys in authorized_keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { utils } = require('ssh2');
const P = require('../../server/security/parse');

const valid = (type, opts) => { for (;;) { const k = utils.generateKeyPairSync(type, opts).public; if (P.parsePublicKey(k)) return k; } };
const ED = valid('ed25519', { comment: 'me' });
const mpint = (buf) => { const b = buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf; const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
const str = (s) => { const b = Buffer.from(s); const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
const DSA = `ssh-dss ${Buffer.concat([str('ssh-dss'), mpint(crypto.randomBytes(128)), mpint(crypto.randomBytes(20)), mpint(crypto.randomBytes(128)), mpint(crypto.randomBytes(128))]).toString('base64')} old key`;

test('key options: quoted values keep their commas', () => {
  const t = P.splitKeyOptions('command="echo a,b",no-pty,from="1.2.3.4,10.0.0.0/8",expiry-time="20270101"');
  assert.deepEqual(t, ['command="echo a,b"', 'no-pty', 'from="1.2.3.4,10.0.0.0/8"', 'expiry-time="20270101"']);
  assert.deepEqual(P.keyOptionsOf(t), { from: ['1.2.3.4', '10.0.0.0/8'], expiryTime: '20270101', noForwarding: false, command: 'echo a,b' });
  assert.equal(P.keyOptionsOf(P.splitKeyOptions('no-port-forwarding,no-agent-forwarding,no-X11-forwarding')).noForwarding, true);
  assert.equal(P.keyOptionsOf(P.splitKeyOptions('restrict')).noForwarding, true);
});

test('key options: parsed per key, comment with spaces kept', () => {
  const [k] = P.parseAuthorizedKeys(`from="203.0.113.0/24",no-port-forwarding ${ED.split(' ').slice(0, 2).join(' ')} my laptop 2026`);
  assert.deepEqual(k.opts.from, ['203.0.113.0/24']);
  assert.equal(k.comment, 'my laptop 2026');
  assert.equal(k.weak, null);
});

test('weak keys: RSA under 2048 bits and any DSA; DSA is listed but never accepted as new', () => {
  const rsa1024 = valid('rsa', { bits: 1024 }), rsa2048 = valid('rsa', { bits: 2048 });
  const [a, b, d] = P.parseAuthorizedKeys([rsa1024, rsa2048, DSA].join('\n'));
  assert.deepEqual([a.bits, a.weak], [1024, 'RSA 1024 bits']);
  assert.deepEqual([b.bits, b.weak], [2048, null]);
  assert.deepEqual([d.type, d.weak, d.comment], ['ssh-dss', 'DSA', 'old key']);
  assert.match(d.fingerprint, /^SHA256:/);
  assert.throws(() => P.assertPublicKey(DSA), e => e.statusCode === 400);
});

test('weak keys: a DSA key can be removed by its fingerprint', () => {
  const [d] = P.parseAuthorizedKeys(DSA);
  const { content, removed } = P.removeAuthorizedKey(`${ED}\n${DSA}\n`, d.fingerprint);
  assert.equal(removed, 1);
  assert.ok(content.includes(ED) && !content.includes('ssh-dss'));
});

test('setKeyOptions: only that key\'s options change; command, no-pty and the comment stay', () => {
  const body = ED.split(' ').slice(0, 2).join(' ');
  const fp = P.parsePublicKey(ED).fingerprint;
  const other = valid('ed25519', { comment: 'other' });
  const file = `command="echo a,b",no-pty ${body} my laptop\n${other}\n`;
  let r = P.setKeyOptions(file, fp, { from: ['203.0.113.5', '10.0.0.0/8'] });
  assert.equal(r.changed, 1);
  assert.equal(r.content.split('\n')[0], `command="echo a,b",no-pty,from="203.0.113.5,10.0.0.0/8" ${body} my laptop`);
  assert.equal(r.content.split('\n')[1], other, 'the other key is untouched');
  r = P.setKeyOptions(r.content, fp, { expiresDay: '20270201', noForwarding: true });
  assert.match(r.content.split('\n')[0], /^command="echo a,b",no-pty,from="203\.0\.113\.5,10\.0\.0\.0\/8",expiry-time="20270201",no-port-forwarding,no-agent-forwarding,no-X11-forwarding /);
  r = P.setKeyOptions(r.content, fp, { from: null, noForwarding: false });
  assert.equal(r.content.split('\n')[0], `command="echo a,b",no-pty,expiry-time="20270201" ${body} my laptop`);
  r = P.setKeyOptions(r.content, fp, { expiresDay: null });
  assert.equal(r.content.split('\n')[0], `command="echo a,b",no-pty ${body} my laptop`);
  assert.equal(P.setKeyOptions(`${body}\n${body} copy\n`, fp, { noForwarding: true }).changed, 2, 'the same key twice: both');
  assert.equal(P.setKeyOptions(file, 'SHA256:none', { noForwarding: true }).changed, 0);
  assert.throws(() => P.setKeyOptions(file, fp, { from: ['1.2.3.4"; rm'] }), e => e.statusCode === 400);
  assert.throws(() => P.setKeyOptions(file, fp, { expiresDay: '2027-02-01' }), e => e.statusCode === 400);
});

// ---------------------------------------------------------------- phase 6 final review fixes
test('review7: a CIDR with host bits (it makes sshd refuse the key everywhere) and junk IPv6 are refused', () => {
  const body = ED.split(' ').slice(0, 2).join(' '), fp = P.parsePublicKey(ED).fingerprint;
  for (const bad of ['192.168.1.10/24', '127.0.0.1/8', '2001:db8::1/64', ':::::']) assert.throws(() => P.setKeyOptions(body, fp, { from: [bad] }), e => e.statusCode === 400, bad);
  for (const ok of ['192.168.1.0/24', '10.0.0.0/8', '203.0.113.5', '2001:db8::/32', '2001:db8::1']) assert.equal(P.setKeyOptions(body, fp, { from: [ok] }).changed, 1, ok);
});

test('review7: restrict means no forwarding only without a re-enabling option; turning it off on restrict is refused', () => {
  assert.equal(P.keyOptionsOf(P.splitKeyOptions('restrict,port-forwarding')).noForwarding, false);
  assert.equal(P.keyOptionsOf(P.splitKeyOptions('restrict')).noForwarding, true);
  const body = ED.split(' ').slice(0, 2).join(' '), fp = P.parsePublicKey(ED).fingerprint;
  assert.throws(() => P.setKeyOptions(`restrict ${body}`, fp, { noForwarding: false }), e => e.statusCode === 400);
});

test('review7: the key is found by position, not by the first copy of its base64 in the options', () => {
  const [type, b64] = ED.split(' ');
  const line = `command="echo ${b64}",no-pty ${type} ${b64} c`;
  const r = P.setKeyOptions(line, P.parsePublicKey(ED).fingerprint, { noForwarding: true });
  assert.equal(r.content, `command="echo ${b64}",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ${type} ${b64} c`);
});

test('review7: only \\" is an escape inside quotes (as in OpenSSH)', () => {
  assert.deepEqual(P.splitKeyOptions('command="a\\\\",from="1.2.3.4"'), ['command="a\\\\",from="1.2.3.4"'], 'a\\\\" ends nothing: the quote stays open like sshd sees it');
  assert.deepEqual(P.splitKeyOptions('command="say \\"hi, you\\"",no-pty'), ['command="say \\"hi, you\\""', 'no-pty']);
});

test('review7: which keys can log in - not DSA, not RSA under 1024, not expired, not forced', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  const can = (k) => P.keyCanLogIn({ forced: false, weak: null, type: 'ssh-ed25519', bits: null, opts: { expiryTime: null }, ...k }, now);
  assert.equal(can({}), true);
  assert.equal(can({ type: 'ssh-dss', weak: 'DSA' }), false);
  assert.equal(can({ type: 'ssh-rsa', bits: 768, weak: 'RSA 768 bits' }), false);
  assert.equal(can({ type: 'ssh-rsa', bits: 1024, weak: 'RSA 1024 bits' }), true, 'weak but still accepted by sshd');
  assert.equal(can({ opts: { expiryTime: '20200101' } }), false);
  assert.equal(can({ forced: true }), false);
});
