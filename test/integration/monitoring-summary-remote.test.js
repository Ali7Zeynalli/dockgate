// Monitoring > the server picked in the header, without the Edge agent: the live host numbers are read over SSH.
// The route took resolveKeyPath from ssh-keys.js, which has none - every request for an SSH server answered 500
// ("resolveKeyPath is not a function") and the page showed 0 % every 5 seconds.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-monsum-test-'));

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { stmts } = require('../../server/db');
const hostStats = require('../../server/host-stats');
const deployer = require('../../server/agent/deployer');
const remoteCompose = require('../../server/remote-compose');
const dockerService = require('../../server/docker');

stmts.insertServer.run('mon1', 'ssh', '203.0.113.50', 22, 'deploy', 'mon1.pem', null, null, '', 'Mon 1', 0);
const seen = [];
hostStats.collectHostStats = async (cfg) => { seen.push(cfg); return { cpu: 37.5, mem: { total: 100, used: 40 }, disks: [{ usePct: 61 }], net: { rxBytesSec: 10, txBytesSec: 20 }, load: { load1: 0.7 } }; };
remoteCompose.execRemote = async () => ({ code: 1, stdout: '', stderr: 'no agent' }); // no Edge agent on it
for (const k of Object.keys(deployer)) if (typeof deployer[k] === 'function' && /status|agent/i.test(k)) deployer[k] = async () => { throw new Error('no agent'); };
dockerService.withServer = async (id, fn) => fn();

const app = express();
app.use(express.json());
app.use('/api/monitoring', require('../../server/routes/monitoring'));

test('the live host numbers of an SSH server without the Edge agent come back (they answered 500)', async () => {
  const r = await request(app).get('/api/monitoring/mon1/summary');
  assert.notStrictEqual(r.status, 500, JSON.stringify(r.body));
  assert.strictEqual(seen.length, 1, 'the host was read');
  assert.strictEqual(seen[0].id, 'mon1');
  assert.match(String(seen[0].keyPath), /mon1\.pem$/);
  assert.strictEqual(JSON.stringify(r.body).includes('37.5'), true, JSON.stringify(r.body).slice(0, 300));
});
