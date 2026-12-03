'use strict';
// server/git-cred.js: how DockGate gives a Git access token to git - through a credential helper that reads it from
// the git process's environment (over SSH: from the command's stdin), only for the host the token was saved for.
// The token is never in argv, a URL, .git/config or a file. Tested with the real `git credential fill`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const GC = require('../../server/git-cred');

const fill = (cred, input, extraEnv = {}) => execFileSync('git', [...GC.args(cred), 'credential', 'fill'], {
  input, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', HOME: '/nonexistent', ...GC.env(cred), ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'],
}).toString();

test('hostOf: the host (and port) of an https URL, lower case; nothing for other URLs', () => {
  assert.equal(GC.hostOf('https://GitHub.com/me/app.git'), 'github.com');
  assert.equal(GC.hostOf('https://user:tok@git.example.com:8443/a/b.git'), 'git.example.com:8443');
  assert.equal(GC.hostOf('http://git.example.com/a.git'), '', 'never over plain http');
  assert.equal(GC.hostOf('git@github.com:me/app.git'), '');
  assert.equal(GC.hostOf(''), '');
});

test('the user name git expects with a token, per host; user:password is kept as given', () => {
  assert.deepEqual(GC.credFor('ghp_X', 'github.com'), { host: 'github.com', user: 'x-access-token', token: 'ghp_X' });
  assert.deepEqual(GC.credFor('Z', 'bitbucket.org'), { host: 'bitbucket.org', user: 'x-token-auth', token: 'Z' });
  assert.deepEqual(GC.credFor('glpat-Y', 'gitlab.example.com'), { host: 'gitlab.example.com', user: 'oauth2', token: 'glpat-Y' });
  assert.deepEqual(GC.credFor('bob:pa:ss', 'git.example.com'), { host: 'git.example.com', user: 'bob', token: 'pa:ss' });
  assert.equal(GC.credFor('', 'github.com'), null, 'no token: no credentials');
  assert.equal(GC.credFor('ghp_X', ''), null, 'no host: no credentials');
});

test('git gets the token for the saved host only, and only over https', () => {
  const cred = GC.credFor('ghp_SECRET', 'github.com');
  const out = fill(cred, 'protocol=https\nhost=github.com\npath=me/app.git\n\n');
  assert.match(out, /username=x-access-token/);
  assert.match(out, /password=ghp_SECRET/);
  assert.match(fill(cred, 'protocol=https\nhost=GITHUB.COM\n\n'), /password=ghp_SECRET/, 'host case does not matter');
  assert.throws(() => fill(cred, 'protocol=https\nhost=evil.example.com\n\n'), 'another host gets nothing (git then has no user name)');
  assert.throws(() => fill(cred, 'protocol=http\nhost=github.com\n\n'), 'plain http gets nothing');
});

test("the server's own credential helpers are not asked before DockGate's", () => {
  const cred = GC.credFor('ghp_MINE', 'github.com');
  const out = fill(cred, 'protocol=https\nhost=github.com\n\n', { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '!f() { echo username=other; echo password=STALE; }; f' });
  assert.match(out, /password=ghp_MINE/);
  assert.doesNotMatch(out, /STALE/);
});

test('the token is in no argument: args() and the remote command line never carry it', () => {
  const cred = GC.credFor('ghp_ARGV_SECRET', 'github.com');
  assert.ok(!GC.args(cred).join(' ').includes('ghp_ARGV_SECRET'));
  assert.deepEqual(GC.args(null), [], 'no credentials: plain git');
  const r = GC.remote('git fetch origin', cred);
  assert.ok(!r.cmd.includes('ghp_ARGV_SECRET'), 'not in the command line');
  assert.ok(r.stdin.includes('ghp_ARGV_SECRET'), 'it comes on stdin');
  assert.deepEqual(GC.remote('git fetch origin', null), { cmd: 'git fetch origin', stdin: null });
});

test('over SSH: the line reads the token from stdin first, then every git in it uses the helper', () => {
  const cred = GC.credFor('ghp_STDIN', 'gitlab.example.com');
  const r = GC.remote("printf 'protocol=https\\nhost=gitlab.example.com\\n\\n' | git credential fill", cred);
  const out = execFileSync('sh', ['-c', r.cmd], { input: r.stdin, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', HOME: '/nonexistent' } }).toString();
  assert.match(out, /username=oauth2/);
  assert.match(out, /password=ghp_STDIN/);
});

test('a local shell line (Tasks, Connect to Git): shell() prefixes a git function, env() carries the values', () => {
  const cred = GC.credFor('ghp_SHELL', 'github.com');
  const line = GC.shell("printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill", cred);
  assert.ok(!line.includes('ghp_SHELL'));
  const out = execFileSync('sh', ['-c', line], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', HOME: '/nonexistent', ...GC.env(cred) } }).toString();
  assert.match(out, /password=ghp_SHELL/);
  assert.equal(GC.shell('git pull', null), 'git pull');
  assert.deepEqual(GC.vars(cred).map(v => [v.key, v.secret]), [['DG_GIT_HOST', false], ['DG_GIT_USER', false], ['DG_GIT_TOKEN', true]], 'as task env values: the token is masked in the log');
});

test('credForUrl keeps a user name from the URL (Bitbucket app passwords), unless the token has its own', () => {
  assert.deepEqual(GC.credForUrl('APP_PW', 'https://bob@bitbucket.org/team/r.git'), { host: 'bitbucket.org', user: 'bob', token: 'APP_PW' });
  assert.deepEqual(GC.credForUrl('ann:pw', 'https://bob@git.example.com/r.git'), { host: 'git.example.com', user: 'ann', token: 'pw' });
  assert.deepEqual(GC.credForUrl('ghp_X', 'https://github.com/me/r.git'), { host: 'github.com', user: 'x-access-token', token: 'ghp_X' });
});

test('a whole run: GIT_CONFIG_PARAMETERS points every git at a 0600 file - the token is not in the environment', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gc-')), 'run.git');
  const cred = GC.credFor('ghp_FILE_7', 'github.com');
  fs.writeFileSync(file, GC.fileText(cred), { mode: 0o600 });
  const params = GC.configParams(file);
  assert.ok(!params.includes('ghp_FILE_7'));
  const out = execFileSync('sh', ['-c', "printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill"], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', HOME: '/nonexistent', GIT_CONFIG_PARAMETERS: params } }).toString();
  assert.match(out, /password=ghp_FILE_7/);
  assert.throws(() => execFileSync('sh', ['-c', "printf 'protocol=https\\nhost=evil.example.com\\n\\n' | git credential fill"], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', HOME: '/nonexistent', GIT_CONFIG_PARAMETERS: params }, stdio: 'pipe' }));
  assert.throws(() => GC.fileHelper('/tmp/x;rm -rf /'), /bad credential file/);
});
