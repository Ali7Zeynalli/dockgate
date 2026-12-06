const { test } = require('node:test');
const assert = require('node:assert');

// Mock db.js to avoid native sqlite addon on local dev host without headers
require.cache[require.resolve('../../server/db')] = {
  id: require.resolve('../../server/db'),
  filename: require.resolve('../../server/db'),
  loaded: true,
  exports: {
    stmts: {
      getServers: { all: () => [] },
      getServer: { get: () => null },
      getSSHKey: { get: () => null },
    }
  }
};

const { EventEmitter } = require('events');

let lastExecutedCmd = null;
let lastStdin = null;
const sftpWrites = [], sftpChmods = [];
let sftpEnds = 0;
let dubious = false; // the next git command (not as the owner) fails with git's ownership check
const execs = [];

// Mock ssh2 Client
let connects = 0;
class MockClient extends EventEmitter {
  sftp(cb) {
    const sftp = new EventEmitter();
    sftp.realpath = (p, done) => done(null, '/home/deploy');
    sftp.writeFile = (p, data, opts, done) => { sftpWrites.push({ path: p, data: String(data), mode: opts && opts.mode }); done(null); };
    sftp.chmod = (p, mode, done) => { sftpChmods.push({ path: p, mode }); done(null); };
    sftp.createWriteStream = (p) => {
      const ws = new (require('stream').Writable)({ write(c, e, cb) { cb(); } });
      ws.on('finish', () => { sftpWrites.push({ path: p, data: '', mode: undefined }); process.nextTick(() => ws.emit('close')); });
      return ws;
    };
    sftp.end = () => { sftpEnds++; };
    process.nextTick(() => cb(null, sftp));
  }
  connect(opts) {
    connects++;
    process.nextTick(() => this.emit('ready'));
    return this;
  }
  exec(cmd, cb) {
    lastExecutedCmd = cmd; lastStdin = null; execs.push(cmd);
    const stream = new EventEmitter();
    stream.stderr = new EventEmitter();
    stream.end = (d) => { if (d != null) lastStdin = (lastStdin || '') + d; };
    process.nextTick(() => {
      if (dubious && / git /.test(cmd) && !cmd.includes('command -v git') && !cmd.includes('sudo -n -H -u')) {
        stream.stderr.emit('data', "fatal: detected dubious ownership in repository at '/srv/app'\n");
        stream.emit('close', 128); return;
      }
      if (cmd.includes('mktemp -d')) {
        stream.emit('data', '/tmp/dockgate.abc123\n');
      } else if (cmd.includes('command -v git')) {
        stream.emit('data', '/usr/bin/git\n');
      } else if (cmd.includes('rev-parse HEAD')) {
        stream.emit('data', 'abc1234\n');
      }
      stream.emit('close', 0);
    });
    cb(null, stream);
  }
  end() {}
}

const Module = require('module');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function(request, parent, isMain, options) {
  if (request === 'ssh2' || request === 'dockerode') return request;
  return origResolve.call(this, request, parent, isMain, options);
};
require.cache['ssh2'] = {
  id: 'ssh2',
  filename: 'ssh2',
  loaded: true,
  exports: { Client: MockClient }
};
require.cache['dockerode'] = {
  id: 'dockerode',
  filename: 'dockerode',
  loaded: true,
  exports: class MockDocker {}
};

// Mock ssh-keys module
require.cache[require.resolve('../../server/ssh-keys')] = {
  id: require.resolve('../../server/ssh-keys'),
  filename: require.resolve('../../server/ssh-keys'),
  loaded: true,
  exports: {
    getDecryptedPrivateKey: (id) => ({ id, name: 'deploy-key', privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n-----END OPENSSH PRIVATE KEY-----' })
  }
};

const remoteCompose = require('../../server/remote-compose');

test('remote-compose: shq escaping formats arguments correctly', () => {
  assert.equal(remoteCompose.shq('simple'), "'simple'");
  assert.equal(remoteCompose.shq("has'quote"), "'has'\\''quote'");
  assert.equal(remoteCompose.shq(''), "''");
});

test('remote-compose: checkGitAvailable checks git presence', async () => {
  const mockServer = { host: '1.2.3.4', username: 'root', port: 22, password: 'pw' };
  const hasGit = await remoteCompose.checkGitAvailable(mockServer);
  assert.equal(hasGit, true);
  assert.ok(lastExecutedCmd.includes('command -v git'));
});

test('remote-compose: ensureRemoteKey writes the key over SFTP (0600) - never in a command line', async () => {
  const mockServer = { id: 'keysftp', host: '1.2.3.4', username: 'root', port: 22, password: 'pw' };
  execs.length = 0; sftpWrites.length = 0; sftpChmods.length = 0;
  const remoteKeyPath = await remoteCompose.ensureRemoteKey(mockServer, 'k123');
  assert.equal(remoteKeyPath, '$HOME/.dockgate/keys/dg_key_k123');
  assert.ok(execs.some(c => c.includes('mkdir -p') && c.includes('.dockgate/keys') && c.includes('chmod 700')), execs.join('\n'));
  assert.ok(!execs.some(c => /PRIVATE KEY|base64 -d|LS0tLS1CRUdJTi/.test(c)), 'the key is in no command');
  assert.equal(sftpWrites.length, 1);
  assert.equal(sftpWrites[0].path, '/home/deploy/.dockgate/keys/dg_key_k123');
  assert.match(sftpWrites[0].data, /BEGIN OPENSSH PRIVATE KEY/);
  assert.equal(sftpWrites[0].mode, 0o600);
  assert.deepEqual(sftpChmods.map(c => c.mode), [0o600], 'also an existing file is made 0600');
});

test('remote-compose: runGitOnRemote constructs correct GIT_SSH_COMMAND when keyId is present', async () => {
  const mockServer = { host: '1.2.3.4', username: 'root', port: 22, password: 'pw' };

  // 1. Without keyId
  await remoteCompose.runGitOnRemote(mockServer, null, '/root/app', ['status']);
  assert.ok(lastExecutedCmd.includes("cd '/root/app'"), `Expected cd '/root/app' in: ${lastExecutedCmd}`);
  assert.ok(lastExecutedCmd.includes('GIT_TERMINAL_PROMPT=0'));

  // 2. With keyId (dg_key_k123)
  await remoteCompose.runGitOnRemote(mockServer, 'k123', '/root/app', ['fetch', 'origin']);
  assert.ok(lastExecutedCmd.includes('dg_key_k123'));
  assert.ok(lastExecutedCmd.includes('GIT_SSH_COMMAND='));
  assert.ok(lastExecutedCmd.includes('StrictHostKeyChecking=accept-new'));
  assert.ok(lastExecutedCmd.includes("cd '/root/app'"));
  assert.ok(lastExecutedCmd.includes("git 'fetch' 'origin'"));

  // 3. Clone with null cwd
  await remoteCompose.runGitOnRemote(mockServer, 'k123', null, ['clone', 'git@github.com:foo/bar.git', '/root/app']);
  assert.ok(lastExecutedCmd.includes("git 'clone'"));
  assert.ok(!lastExecutedCmd.includes('cd '));
});

test('remote-compose: removeRemoteKey executes rm -f on remote server', async () => {
  const mockServer = { host: '1.2.3.4', username: 'root', port: 22, password: 'pw' };
  await remoteCompose.removeRemoteKey(mockServer, 'k123');
  assert.ok(lastExecutedCmd.includes('rm -f "$HOME/.dockgate/keys/dg_key_k123"'));
});


test('remote-compose: runGitOnRemote with an access token - it comes on stdin, never in the command line (Phase 4 review I3)', async () => {
  const GC = require('../../server/git-cred');
  const mockServer = { host: '1.2.3.4', username: 'root', port: 22, password: 'pw' };
  await remoteCompose.runGitOnRemote(mockServer, null, '/root/app', ['fetch', 'origin'], null, GC.credFor('ghp_REMOTE_1', 'github.com'));
  assert.ok(!lastExecutedCmd.includes('ghp_REMOTE_1'), lastExecutedCmd);
  assert.ok(lastExecutedCmd.startsWith(GC.READ), 'the line reads the token first');
  assert.ok(lastExecutedCmd.includes('credential.helper'), 'and git asks the helper');
  assert.strictEqual(lastStdin, 'github.com\nx-access-token\nghp_REMOTE_1\n');
  await remoteCompose.runGitOnRemote(mockServer, null, '/root/app', ['status']);
  assert.strictEqual(lastStdin, null, 'nothing on stdin without credentials');
});

test('remote-compose: git refused for a folder of another user is run again as that user (sudo -u), the token from a 0600 file', async () => {
  const GC = require('../../server/git-cred');
  const mockServer = { host: '1.2.3.4', username: 'deploy', port: 22, password: 'pw' };
  dubious = true; execs.length = 0;
  try {
    await remoteCompose.runGitOnRemote(mockServer, null, '/srv/app', ['fetch', 'origin'], null, GC.credFor('ghp_OWNER_1', 'github.com'));
  } finally { dubious = false; }
  const retry = execs.find(c => c.includes('sudo -n -H -u'));
  assert.ok(retry, execs.join('\n'));
  assert.ok(!retry.includes('ghp_OWNER_1'), 'the token is not in the command');
  assert.ok(retry.includes('GIT_CONFIG_PARAMETERS='), 'git asks the file helper');
  assert.match(retry, /chown "\$o"/, 'the file is given to the owner');
  assert.match(retry, /rm -f/, 'and removed after');
  assert.strictEqual(lastStdin, 'github.com\nx-access-token\nghp_OWNER_1\n', 'the token came on stdin');
});

test('remote-compose: commands to one server share one SSH connection (the pool), not one login each', async () => {
  const server = { id: 'pool1', host: '5.6.7.8', username: 'deploy', port: 22, password: 'pw' };
  const before = connects;
  for (let i = 0; i < 5; i++) await remoteCompose.execRemote(server, 'true');
  assert.equal(connects - before, 1, 'five commands, one login');
});

test('remote-compose: whether git is installed is asked once per server, not before every git command', async () => {
  const server = { id: 'pool2', host: '5.6.7.9', username: 'deploy', port: 22, password: 'pw' };
  execs.length = 0;
  for (let i = 0; i < 3; i++) await remoteCompose.runGitOnRemote(server, null, '/srv/app', ['status']);
  assert.equal(execs.filter(c => c.includes('command -v git')).length, 1);
});

test('remote-compose: a deploy key is written to the server once, not before every git command', async () => {
  const server = { id: 'pool3', host: '5.6.7.10', username: 'deploy', port: 22, password: 'pw' };
  execs.length = 0; sftpWrites.length = 0;
  for (let i = 0; i < 3; i++) await remoteCompose.runGitOnRemote(server, 'k9', '/srv/app', ['fetch', 'origin']);
  assert.equal(sftpWrites.filter(w => w.path.endsWith('dg_key_k9')).length, 1);
  assert.equal(execs.filter(c => c.includes("git 'fetch'")).length, 3, 'every fetch still uses the key');
});

test('remote-compose: file transfers and docker runs use the pooled connection too, and leave its SFTP channel open', async () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const server = { id: 'pool4', host: '5.6.7.11', username: 'deploy', port: 22, password: 'pw' };
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-up-'));
  fs.mkdirSync(path.join(local, 'sub')); fs.writeFileSync(path.join(local, 'a.txt'), 'a'); fs.writeFileSync(path.join(local, 'sub', 'b.txt'), 'b');
  try {
    const before = connects, endsBefore = sftpEnds;
    sftpWrites.length = 0;
    await remoteCompose.execRemote(server, 'true');
    assert.equal(await remoteCompose.uploadDirToRemote(server, local, '/srv/app'), 2);
    await remoteCompose.withSftp(server, (sftp) => new Promise((res, rej) => sftp.writeFile('/srv/app/x', 'x', {}, (e) => (e ? rej(e) : res()))));
    const r = await remoteCompose.runDockerRemote(server, ['stack', 'config', '-c', '@stack.yml'], { files: { 'stack.yml': 'services: {}' } });
    assert.equal(r.code, 0);
    assert.equal(connects - before, 1, 'one login for a command, an upload, an SFTP job and a docker run');
    assert.equal(sftpEnds - endsBefore, 0, 'the pooled SFTP channel is not closed by a job');
    assert.ok(sftpWrites.some(w => w.path === '/srv/app/sub/b.txt') && sftpWrites.some(w => w.path === '/tmp/dockgate.abc123/stack.yml'));
  } finally { fs.rmSync(local, { recursive: true, force: true }); }
});
