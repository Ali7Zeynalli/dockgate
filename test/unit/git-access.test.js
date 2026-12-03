'use strict';
// Git > Access... (server/git-access.js): the access DockGate keeps for a stack it did not clone, the URL forms a
// token or a key need, and git's auth errors turned into what to do.
const test = require('node:test');
const assert = require('node:assert/strict');
const GA = require('../../server/git-access');

test('URL forms: a token needs HTTPS, a key needs SSH', () => {
  assert.equal(GA.toHttps('git@github.com:me/app.git'), 'https://github.com/me/app.git');
  assert.equal(GA.toHttps('ssh://git@gitlab.example.com:2222/team/app.git'), 'https://gitlab.example.com/team/app.git');
  assert.equal(GA.toHttps('https://old-token@github.com/me/app.git'), 'https://github.com/me/app.git', 'an old token in the URL is dropped');
  assert.equal(GA.toSsh('https://github.com/me/app.git'), 'git@github.com:me/app.git');
  assert.equal(GA.withToken('git@github.com:me/app.git', 'ghp_X'), 'https://x-access-token:ghp_X@github.com/me/app.git');
  assert.equal(GA.withToken('https://gitlab.com/me/app.git', 'glpat-Y'), 'https://oauth2:glpat-Y@gitlab.com/me/app.git');
  assert.equal(GA.withToken('https://bitbucket.org/me/app.git', 'Z'), 'https://x-token-auth:Z@bitbucket.org/me/app.git');
  assert.equal(GA.withToken('https://git.example.com/me/app.git', 'user:pass word'), 'https://user:pass%20word@git.example.com/me/app.git', 'user:password is kept as given');
});

test('access is stored per server and project; the token is never described back', () => {
  assert.deepEqual(GA.describe('srv-a', 'shop'), { method: 'server', keyId: null, hasToken: false, host: null });
  GA.set('srv-a', 'shop', { method: 'token', token: 'ghp_secret123' });
  assert.deepEqual(GA.describe('srv-a', 'shop'), { method: 'token', keyId: null, hasToken: true, host: null });
  assert.equal(GA.get('srv-a', 'shop').token, 'ghp_secret123');
  assert.equal(GA.get('srv-b', 'shop').token, '', 'another server has its own');
  GA.set('srv-a', 'shop', { method: 'token', token: '' }); // empty keeps the saved one
  assert.equal(GA.get('srv-a', 'shop').token, 'ghp_secret123');
  GA.set('srv-a', 'shop', { method: 'key', keyId: '3' });
  assert.deepEqual(GA.get('srv-a', 'shop'), { keyId: '3', token: '', host: '' });
  GA.set('srv-a', 'shop', { method: 'server' });
  assert.deepEqual(GA.describe('srv-a', 'shop').method, 'server');
  assert.throws(() => GA.set('srv-a', 'x', { method: 'token', token: 'has space' }), /access token/);
  assert.throws(() => GA.set('srv-a', 'x', { method: 'key' }), /SSH key/);
  assert.throws(() => GA.set('srv-a', 'x', { method: 'nope' }), /Choose how/);
});

test("git's auth errors say what to do", () => {
  assert.match(GA.explain("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), /private and git has no access/);
  assert.match(GA.explain('git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'), /Deploy keys/);
  assert.match(GA.explain('remote: Invalid username or token. Password authentication is not supported\nfatal: Authentication failed for x'), /refused the access token/);
  assert.equal(GA.explain('fatal: not a git repository'), 'fatal: not a git repository');
  assert.doesNotMatch(GA.explain("fatal: could not read Password for 'https://OLDtok123@github.com': terminal prompts disabled"), /OLDtok123/, 'a token inside a URL is hidden');
  assert.equal(GA.hideUrlAuth('x https://user:pw@gitlab.com/a y'), 'x https://***@gitlab.com/a y');
});

// ---------------------------------------------------------------- Phase 4 review: a token belongs to its host (I2)
test('a token is saved with the host of its repository and given to that host only', () => {
  GA.set('srv-h', 'app', { method: 'token', token: 'ghp_HOST1', host: 'GitHub.com' });
  assert.equal(GA.get('srv-h', 'app').host, 'github.com');
  assert.deepEqual(GA.credFor('srv-h', 'app', 'https://github.com/me/app.git'), { host: 'github.com', user: 'x-access-token', token: 'ghp_HOST1' });
  assert.deepEqual(GA.credFor('srv-h', 'app', 'git@github.com:me/app.git'), { host: 'github.com', user: 'x-access-token', token: 'ghp_HOST1' }, 'an SSH origin is fetched over https with the token');
  assert.equal(GA.credFor('srv-h', 'app', 'https://gitea.example.com/me/app.git'), null, 'another host never gets it');
  assert.equal(GA.credFor('srv-h', 'app', 'http://github.com/me/app.git'), null, 'nor plain http');
  assert.equal(GA.credFor('srv-h', 'none', 'https://github.com/me/app.git'), null, 'no token saved');
  assert.equal(GA.describe('srv-h', 'app').host, 'github.com', 'the page may show the host');
});

test('a token saved before hosts were kept is bound to the first host it is used for', () => {
  GA.set('srv-h', 'old', { method: 'token', token: 'tok_OLDROW' });
  assert.equal(GA.get('srv-h', 'old').host, '');
  assert.ok(GA.credFor('srv-h', 'old', 'https://gitlab.example.com/a.git', { bind: true }));
  assert.equal(GA.get('srv-h', 'old').host, 'gitlab.example.com');
  assert.equal(GA.credFor('srv-h', 'old', 'https://github.com/a.git'), null);
});

test('the same token saved again keeps its host; a new token takes the host given with it', () => {
  GA.set('srv-h', 'keep', { method: 'token', token: 'tok_A', host: 'github.com' });
  GA.set('srv-h', 'keep', { method: 'token', token: '' });
  assert.equal(GA.get('srv-h', 'keep').host, 'github.com');
  GA.set('srv-h', 'keep', { method: 'token', token: 'tok_B', host: 'gitlab.com' });
  assert.deepEqual([GA.get('srv-h', 'keep').token, GA.get('srv-h', 'keep').host], ['tok_B', 'gitlab.com']);
});

test('a token that can not be decrypted (the master key changed) is no token - never the ciphertext', () => {
  const { db } = require('../../server/db');
  db.prepare("INSERT OR REPLACE INTO git_access (server_id, project, key_id, token, updated_at) VALUES ('srv-h', 'badkey', NULL, 'enc:v1:00:00:00', 1)").run();
  assert.equal(GA.get('srv-h', 'badkey').token, '');
  assert.equal(GA.credFor('srv-h', 'badkey', 'https://github.com/a.git'), null);
});

// ---------------------------------------------------------------- second review
test('saving the kept token again never moves it to another host (an origin changed meanwhile)', () => {
  GA.set('srv-r', 'moved', { method: 'token', token: 'tok_KEEP', host: 'github.com' });
  GA.set('srv-r', 'moved', { method: 'token', token: '', host: 'evil.example.com' });
  assert.equal(GA.get('srv-r', 'moved').host, 'github.com');
  GA.set('srv-r', 'moved', { method: 'token', token: 'tok_KEEP', host: 'evil.example.com' });
  assert.equal(GA.get('srv-r', 'moved').host, 'github.com', 'the same token, typed again, keeps its host too');
  GA.set('srv-r', 'moved', { method: 'token', token: 'tok_NEW', host: 'gitlab.com' });
  assert.equal(GA.get('srv-r', 'moved').host, 'gitlab.com', 'a new token takes the new host');
});

test('a token without its host is bound on first use only when the caller allows it (the project has a record)', () => {
  GA.set('srv-r', 'orphan', { method: 'token', token: 'tok_ORPHAN' });
  assert.equal(GA.credFor('srv-r', 'orphan', 'https://gitea.example.com/a.git', { bind: false }), null);
  assert.equal(GA.get('srv-r', 'orphan').host, '', 'not bound');
  assert.ok(GA.credFor('srv-r', 'orphan', 'https://gitea.example.com/a.git', { bind: true }));
  assert.equal(GA.get('srv-r', 'orphan').host, 'gitea.example.com');
});

test('a user name in the URL stays the user; an unreadable token is reported once, not on every call', () => {
  GA.set('srv-r', 'bb', { method: 'token', token: 'APP_PW', host: 'bitbucket.org' });
  assert.equal(GA.credFor('srv-r', 'bb', 'https://bob@bitbucket.org/t/r.git').user, 'bob');
  const { db } = require('../../server/db');
  db.prepare("INSERT OR REPLACE INTO git_access (server_id, project, key_id, token, updated_at) VALUES ('srv-r', 'noisy', NULL, 'enc:v1:00:00:00', 1)").run();
  const warn = console.warn, err = console.error; let n = 0; console.warn = () => { n++; }; console.error = () => {};
  try { for (let i = 0; i < 5; i++) GA.get('srv-r', 'noisy'); } finally { console.warn = warn; console.error = err; }
  assert.equal(n, 1);
});
