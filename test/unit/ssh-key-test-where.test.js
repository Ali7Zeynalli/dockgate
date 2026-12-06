'use strict';
// Deploy from Git > "Test key <-> repo": tested where the clone will run - on the SSH server for a project whose files
// live on it, in DockGate for one kept in DockGate (it said "works" from DockGate while the server could not reach GitHub).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const RC = require('../../server/remote-compose');
const sshKeys = require('../../server/ssh-keys');

const app = express(); app.use(express.json());
app.use('/api/ssh-keys', require('../../server/routes/ssh-keys'));

test('Test key: "server" asks the repository from the active SSH server, with the key', async () => {
  const k = await sshKeys.generate({ name: 'where-test' });
  const calls = [];
  const o = { a: RC.getActiveRemoteServer, b: RC.runGitOnRemote };
  RC.getActiveRemoteServer = () => ({ id: 'srvw', name: 'web-1', host: '10.0.0.5', username: 'deploy' });
  RC.runGitOnRemote = async (server, keyId, cwd, args) => { calls.push({ server: server.id, keyId, args }); return 'abc\tHEAD\n'; };
  try {
    const r = await request(app).post(`/api/ssh-keys/${k.id}/test`).send({ repoUrl: 'git@github.com:acme/shop.git', where: 'server' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(calls, [{ server: 'srvw', keyId: String(k.id), args: ['ls-remote', 'git@github.com:acme/shop.git', 'HEAD'] }]);
    assert.match(r.body.where, /web-1/);
    RC.runGitOnRemote = async () => { throw Object.assign(new Error('git failed: git@github.com: Permission denied (publickey).'), { statusCode: 400 }); };
    const bad = await request(app).post(`/api/ssh-keys/${k.id}/test`).send({ repoUrl: 'git@github.com:acme/shop.git', where: 'server' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /web-1/);
    assert.match(bad.body.error, /Deploy keys/, 'says what to do');
  } finally { RC.getActiveRemoteServer = o.a; RC.runGitOnRemote = o.b; }
});

test('Test key: "server" without an SSH server in use is refused with the reason', async () => {
  const k = await sshKeys.generate({ name: 'where-test-2' });
  const o = RC.getActiveRemoteServer; RC.getActiveRemoteServer = () => null;
  try {
    const r = await request(app).post(`/api/ssh-keys/${k.id}/test`).send({ repoUrl: 'git@github.com:acme/shop.git', where: 'server' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /SSH server/);
  } finally { RC.getActiveRemoteServer = o; }
});
