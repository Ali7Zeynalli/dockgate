// The Docker API of an SSH server over ONE kept SSH connection (server/ssh-docker-agent.js). docker-modem's own
// "ssh" transport logs in again for every request - a dashboard refresh was 18 logins. ssh2 is replaced by a stand-in
// whose channels lead to a real HTTP server on a unix socket (the "Docker daemon"), so Node's http client and
// dockerode run for real against the agent.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Duplex } = require('node:stream');

// ---- the "Docker daemon"
const SOCK = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dg-dockd-')), 'docker.sock');
const daemon = http.createServer((req, res) => {
  if (req.url === '/_ping') return res.end('OK');
  if (req.url === '/slow') return setTimeout(() => res.end('slow'), 120);
  res.statusCode = 404; res.end('no');
});
const ready = new Promise(r => daemon.listen(SOCK, r));
after(() => { daemon.close(); });

/** What an ssh2 channel is to its user: a Duplex with none of a socket's own methods (setKeepAlive, setTimeout ...). */
function channelToDaemon() {
  const sock = net.connect(SOCK);
  const d = new Duplex({
    read() {},
    write(chunk, enc, cb) { sock.write(chunk, enc, cb); },
    final(cb) { sock.end(); cb(); },
    destroy(err, cb) { sock.destroy(); cb(err); },
  });
  sock.on('data', c => d.push(c)); sock.on('end', () => d.push(null)); sock.on('close', () => d.destroy()); sock.on('error', e => d.destroy(e));
  d.stderr = new EventEmitter();
  return d;
}

// ---- the stand-in for ssh2
const S = { clients: [], connects: [], forwards: [], execs: [], ctx: 'unix:///var/run/docker.sock', forbidForward: false, failConnect: false };
class MockClient extends EventEmitter {
  connect(opts) {
    this.host = opts.host; S.connects.push(opts.host); S.clients.push(this);
    process.nextTick(() => (S.failConnect ? this.emit('error', new Error('connect ECONNREFUSED')) : this.emit('ready')));
    return this;
  }
  exec(cmd, cb) {
    S.execs.push({ host: this.host, cmd });
    if (cmd.includes('dial-stdio')) return cb(null, channelToDaemon());
    const st = new EventEmitter(); st.stderr = new EventEmitter(); st.resume = () => st;
    process.nextTick(() => { st.emit('data', `${S.ctx}\n`); st.emit('close', 0); });
    cb(null, st);
  }
  openssh_forwardOutStreamLocal(p, cb) {
    S.forwards.push({ host: this.host, path: p });
    if (S.forbidForward) return process.nextTick(() => cb(new Error('(SSH) Channel open failure: open failed')));
    process.nextTick(() => cb(null, channelToDaemon()));
  }
  end() { if (!this.ended) { this.ended = true; process.nextTick(() => this.emit('close')); } }
  destroy() { this.end(); }
}
const Module = require('node:module');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) { return request === 'ssh2' ? 'ssh2' : origResolve.call(this, request, ...rest); };
require.cache.ssh2 = { id: 'ssh2', filename: 'ssh2', loaded: true, exports: { Client: MockClient } };

const DA = require('../../server/ssh-docker-agent');
const srv = (id) => ({ id, host: `${id}.example`, port: 22, username: 'deploy', password: 'pw' });
const of = (id, list) => list.filter(x => (x.host || x) === `${id}.example`);
function get(server, p = '/_ping') {
  return new Promise((resolve, reject) => {
    const req = http.request({ agent: DA.agentFor(server), host: server.host, port: 22, path: p, method: 'GET' }, (res) => {
      let b = ''; res.on('data', c => { b += c; }); res.on('end', () => resolve(b));
    });
    req.on('error', reject); req.end();
  });
}

test('many Docker requests to one server share one SSH login; each is a channel to the server\'s Docker socket', async () => {
  await ready;
  const s = srv('one');
  for (let i = 0; i < 6; i++) assert.strictEqual(await get(s), 'OK');
  assert.deepStrictEqual(await Promise.all(Array.from({ length: 6 }, () => get(s))), Array(6).fill('OK'));
  assert.strictEqual(of('one', S.connects).length, 1, 'twelve requests, one login');
  assert.strictEqual(of('one', S.forwards).length, 12);
  assert.ok(of('one', S.forwards).every(f => f.path === '/var/run/docker.sock'));
  assert.strictEqual(of('one', S.execs).filter(e => e.cmd.includes('dial-stdio')).length, 0, 'no docker process is started on the server per request');
  assert.strictEqual(of('one', S.execs).length, 1, 'the socket was asked for once');
});

test('the socket is the one the server\'s docker CLI uses; anything that is not a unix socket goes through the docker CLI', async () => {
  S.ctx = 'unix:///run/user/1000/docker.sock';
  await get(srv('rootless'));
  assert.deepStrictEqual(of('rootless', S.forwards).map(f => f.path), ['/run/user/1000/docker.sock']);
  S.ctx = 'tcp://127.0.0.1:2375';
  assert.strictEqual(await get(srv('tcpd')), 'OK');
  assert.strictEqual(of('tcpd', S.forwards).length, 0);
  assert.strictEqual(of('tcpd', S.execs).filter(e => e.cmd.includes('docker system dial-stdio')).length, 1);
  assert.strictEqual(of('tcpd', S.connects).length, 1, 'still on the kept connection');
  S.ctx = 'unix:///var/run/docker.sock';
});

test('a server that refuses the forward is served through the docker CLI from then on - asked once, not per request', async () => {
  S.forbidForward = true;
  const s = srv('nofwd');
  assert.strictEqual(await get(s), 'OK');
  assert.strictEqual(await get(s), 'OK');
  S.forbidForward = false;
  assert.strictEqual(await get(s), 'OK');
  assert.strictEqual(of('nofwd', S.forwards).length, 1, 'the refusal is remembered');
  assert.strictEqual(of('nofwd', S.execs).filter(e => e.cmd.includes('dial-stdio')).length, 3);
  assert.strictEqual(of('nofwd', S.connects).length, 1);
});

test('a connection that drops is replaced by the next request', async () => {
  const s = srv('drop');
  await get(s);
  S.clients.filter(c => c.host === 'drop.example').forEach(c => c.emit('close'));
  assert.strictEqual(await get(s), 'OK');
  assert.strictEqual(of('drop', S.connects).length, 2);
});

test('a login that fails is an error of the request, and the next one tries again', async () => {
  const s = srv('down');
  S.failConnect = true;
  await assert.rejects(get(s), /ECONNREFUSED/);
  S.failConnect = false;
  assert.strictEqual(await get(s), 'OK');
});

test('more channels than one connection takes open a second one; never more than the cap, the rest wait', async () => {
  const s = srv('many');
  const { PER_CONN, MAX_CONNS } = DA.limits;
  const n = PER_CONN * 2 + 2; // needs three connections
  assert.deepStrictEqual(await Promise.all(Array.from({ length: n }, () => get(s, '/slow'))), Array(n).fill('slow'));
  assert.strictEqual(of('many', S.connects).length, 3);
  const t = srv('flood');
  const m = PER_CONN * MAX_CONNS + 9;
  assert.deepStrictEqual(await Promise.all(Array.from({ length: m }, () => get(t, '/slow'))), Array(m).fill('slow'));
  assert.strictEqual(of('flood', S.connects).length, MAX_CONNS, 'the rest waited for a free channel');
});

test('invalidate(server id) ends its connections: an edited or removed server is not talked to over the old login', async () => {
  const s = srv('edit');
  await get(s);
  const mine = S.clients.filter(c => c.host === 'edit.example');
  DA.invalidate('edit');
  await new Promise(r => setTimeout(r, 10));
  assert.ok(mine.every(c => c.ended));
  assert.strictEqual(await get(s), 'OK');
  assert.strictEqual(of('edit', S.connects).length, 2);
});

test('a connection nobody uses is closed after the idle time', async () => {
  const s = srv('idle');
  const before = DA.limits.IDLE_MS;
  DA.limits.IDLE_MS = 40;
  try {
    await get(s);
    await new Promise(r => setTimeout(r, 160));
    assert.ok(S.clients.filter(c => c.host === 'idle.example').every(c => c.ended), 'closed');
    assert.strictEqual(await get(s), 'OK');
    assert.strictEqual(of('idle', S.connects).length, 2);
  } finally { DA.limits.IDLE_MS = before; }
});

test('dockerode works over the agent, and docker.js builds its SSH clients with it', async () => {
  const Docker = require('dockerode');
  const s = srv('dkr');
  const d = new Docker({ protocol: 'http', host: s.host, port: 22, agent: DA.agentFor(s) });
  assert.strictEqual(String(await d.ping()), 'OK');
  const c = require('../../server/docker').createSshClient(srv('viadocker'));
  assert.ok(c.modem.agent, 'an agent is given');
  assert.notStrictEqual(c.modem.protocol, 'ssh', 'not docker-modem\'s own ssh transport (a login per request)');
  assert.strictEqual(String(await c.ping()), 'OK');
  assert.strictEqual(of('viadocker', S.connects).length, 1);
  DA.drainAll();
});
