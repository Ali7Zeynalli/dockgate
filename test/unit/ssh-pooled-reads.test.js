// The live monitor (every 5 s while a page shows it, and once a minute for every server in the background), host
// logs and the service list read a server over SSH. Each read spawned a worker process that logged in on its own;
// reads now run on the server's kept SSH connections (remote-compose.execRemote). What CHANGES a service - start /
// stop, a config write, a ufw or fail2ban rule - stays in its own process and connection: it can cut SSH or the
// firewall, and the other work on a shared connection must not go down with it.
const { test } = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');

// the server rows (their secrets are encrypted in the database; the pool decrypts them itself)
const ROWS = { srv1: { id: 'srv1', host: '203.0.113.7', port: 22, username: 'deploy', key_path: 'srv1.pem', password: 'ENCRYPTED' } };
require.cache[require.resolve('../../server/db')] = { id: 'db', filename: 'db', loaded: true, exports: { stmts: { getServer: { get: (id) => ROWS[id] || null } } } };

// no worker may be spawned for a read
const spawned = [];
cp.execFile = (file, args) => { spawned.push(String((args || [])[0] || '')); throw new Error('a worker was spawned'); };

const remoteCompose = require('../../server/remote-compose');
const runs = [];
let answer = () => ({ code: 0, stdout: '', stderr: '' });
remoteCompose.execRemote = async (server, cmd) => { runs.push({ server, cmd }); return answer(cmd); };

const hostStats = require('../../server/host-stats');
const hostLogs = require('../../server/host-logs');
const serviceCtl = require('../../server/service-ctl');
// what the routes pass: the row with its secrets decrypted and the key path resolved
const cfgOf = (id) => ({ ...ROWS[id], keyPath: '/data/ssh-keys/srv1.pem', password: 'plain-secret', passphrase: null });

test('the live monitor reads the server on its kept connection, with the stored row - no worker, no login of its own', async () => {
  runs.length = 0; spawned.length = 0;
  answer = (cmd) => ({ code: 0, stdout: cmd.includes('@@S1@@') ? '@@S1@@\ncpu  10 0 10 80 0 0 0 0\n@@S2@@\ncpu  20 0 20 160 0 0 0 0\n@@MEM@@\nMemTotal: 1000 kB\nMemAvailable: 500 kB\n' : '', stderr: '' });
  const s = await hostStats.collectHostStats(cfgOf('srv1'));
  assert.strictEqual(spawned.length, 0);
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].server, ROWS.srv1, 'the stored row (the pool decrypts it), not the decrypted copy');
  assert.strictEqual(runs[0].cmd, hostStats.STATS_CMD);
  assert.strictEqual(s.cpu, 20);
});

test('a monitor read that never answers fails after the time limit, instead of hanging the page', async () => {
  const before = hostStats.limits.TIMEOUT_MS;
  hostStats.limits.TIMEOUT_MS = 50;
  const was = remoteCompose.execRemote;
  remoteCompose.execRemote = () => new Promise(() => {});
  try { await assert.rejects(hostStats.collectHostStats(cfgOf('srv1')), /timed out/); }
  finally { remoteCompose.execRemote = was; hostStats.limits.TIMEOUT_MS = before; }
});

test('a server that answers with an error is an error, not an empty snapshot', async () => {
  answer = () => ({ code: 255, stdout: '', stderr: 'bash: /proc/stat: Permission denied' });
  await assert.rejects(hostStats.collectHostStats(cfgOf('srv1')), /Permission denied/);
  answer = () => ({ code: 0, stdout: '', stderr: '' });
});

test('host logs and the log sources are read on the kept connection', async () => {
  runs.length = 0; spawned.length = 0;
  answer = (cmd) => ({ code: 0, stdout: cmd.includes('@@U@@') ? '@@U@@\nnginx.service\n@@F@@\n/var/log/syslog\n' : 'line 1\nline 2\n', stderr: '' });
  const src = await hostLogs.discoverLogSources(cfgOf('srv1'));
  assert.deepStrictEqual(src, { units: ['nginx.service'], files: ['/var/log/syslog'] });
  const r = await hostLogs.collectHostLogs({ id: 'srv1', host: 'srv1' }, { unit: 'nginx.service' }, 50); // what the Monitoring page passes
  assert.strictEqual(r.text, 'line 1\nline 2');
  assert.strictEqual(spawned.length, 0);
  assert.ok(runs.every(r2 => r2.server === ROWS.srv1));
});

test('the service list, a config read and a ban list are read on the kept connection', async () => {
  runs.length = 0; spawned.length = 0;
  answer = (cmd) => {
    if (cmd === 'id -u') return { code: 0, stdout: '1000\n', stderr: '' };
    if (cmd.includes('os-release')) return { code: 0, stdout: 'ubuntu\n', stderr: '' };
    if (cmd.includes('DG_YES')) return { code: 0, stdout: 'DG_YES\n', stderr: '' };
    if (cmd.includes('cat --')) return { code: 0, stdout: 'Port 22\n', stderr: '' };
    return { code: 0, stdout: 'active\n', stderr: '' };
  };
  const st = await serviceCtl.collectServiceStatus(cfgOf('srv1'));
  assert.strictEqual(st.distro, 'ubuntu');
  assert.ok(st.services.length > 0);
  const c = await serviceCtl.readServiceConfig(cfgOf('srv1'), 'ssh-hardening', '/etc/ssh/sshd_config.d/10-dockgate-access.conf');
  assert.deepStrictEqual(c, { path: '/etc/ssh/sshd_config.d/10-dockgate-access.conf', exists: true, content: 'Port 22\n' });
  assert.ok(runs.some(r => r.cmd.startsWith('sudo -n cat')), 'sudo is made non-interactive for a non-root user, as in the worker');
  await serviceCtl.listServiceOps(cfgOf('srv1'), 'firewall');
  assert.strictEqual(spawned.length, 0);
  // a refused path is refused here too (the catalog allowlist, defence in depth)
  await assert.rejects(serviceCtl.readServiceConfig(cfgOf('srv1'), 'ssh-hardening', '/etc/shadow'), /not allowed/);
});

test('changing a service stays in its own process and connection', async () => {
  spawned.length = 0;
  await assert.rejects(serviceCtl.performServiceAction(cfgOf('srv1'), 'ssh-hardening', 'restart'), /worker was spawned/);
  await assert.rejects(serviceCtl.writeServiceConfig(cfgOf('srv1'), 'ssh-hardening', '/etc/ssh/sshd_config.d/10-dockgate-access.conf', 'UG9ydCAyMgo='), /worker was spawned/);
  await assert.rejects(serviceCtl.runServiceOp(cfgOf('srv1'), 'firewall', 'allow', { port: '80' }), /worker was spawned/);
  assert.deepStrictEqual(spawned.map(s => s.split('/').pop()), ['service-ctl-worker.js', 'service-ctl-worker.js', 'service-ctl-worker.js']);
});

test('a server that is not in DockGate (no stored row) is still read the old way', async () => {
  spawned.length = 0;
  await assert.rejects(hostStats.collectHostStats({ host: '198.51.100.9', port: 22, username: 'x', password: 'p' }), /worker was spawned/);
  assert.deepStrictEqual(spawned.map(s => s.split('/').pop()), ['host-stats-worker.js']);
});

test('a Security read (Access, firewall, users, the 5-minute monitors) runs on the kept connection, with sudo -n unless root', async () => {
  const runner = require('../../server/security/runner');
  runs.length = 0; spawned.length = 0;
  answer = (cmd) => (cmd === 'id -u' ? { code: 0, stdout: '1000\n', stderr: '' } : { code: 0, stdout: '@@A@@\nyes\n', stderr: '' });
  const out = await runner.read(cfgOf('srv1'), 'echo @@A@@; {{S}}cat /etc/ssh/sshd_config');
  assert.strictEqual(out, '@@A@@\nyes\n');
  assert.strictEqual(spawned.length, 0);
  assert.ok(runs.some(r => r.cmd === 'echo @@A@@; sudo -n cat /etc/ssh/sshd_config'), JSON.stringify(runs.map(r => r.cmd)));
  assert.ok(runs.every(r => r.server === ROWS.srv1));
  // root: no sudo - and asked once, not before every read
  ROWS.root1 = { ...ROWS.srv1, id: 'root1', username: 'root' };
  runs.length = 0;
  answer = (cmd) => (cmd === 'id -u' ? { code: 0, stdout: '0\n', stderr: '' } : { code: 0, stdout: 'ok\n', stderr: '' });
  await runner.read({ ...ROWS.root1, password: 'x' }, '{{S}}iptables-save');
  await runner.read({ ...ROWS.root1, password: 'x' }, '{{S}}ufw status');
  assert.deepStrictEqual(runs.map(r => r.cmd), ['id -u', 'iptables-save', 'ufw status']);
});

test('a Security CHANGE (a plan: sshd, firewall, users) keeps its own worker and connection', async () => {
  const runner = require('../../server/security/runner');
  assert.strictEqual(typeof runner.startPlan, 'function');
  const src = require('node:fs').readFileSync(require.resolve('../../server/security/runner.js'), 'utf8');
  const plan = src.slice(src.indexOf('function startPlan'));
  assert.ok(/execFile\(process\.execPath, \[WORKER\]/.test(plan), 'startPlan still forks the worker');
});
