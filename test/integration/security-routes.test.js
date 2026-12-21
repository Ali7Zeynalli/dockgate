// Integration tests for the server security + firewall routes (/api/servers/:id/...). The SSH runner is
// replaced by a fake server: reads answer from a fixture, plans are recorded instead of executed. That
// checks the safety rules that live in the routes (SSH stays reachable, confirm gates, UFW vs firewalld).
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-secroutes-test-'));

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');

const runner = require('../../server/security/runner');
const { stmts } = require('../../server/db');
const IPL = require('../../server/security/iplists');
const P = require('../../server/security/parse');

// ---- fake server
let fixture = {};
const ran = [];     // plans passed to runAndWait (immediate ops)
const started = []; // plans passed to startPlan (lifeline jobs)
runner.read = async (cfg, script) => {
  const out = [];
  for (const m of script.matchAll(/echo "?@@([A-Za-z0-9]+)/g)) out.push('@@' + m[1], fixture[m[1]] || '');
  return out.join('\n');
};
runner.runAndWait = async (cfg, plan) => { ran.push(plan); return { status: 'done' }; };
runner.startPlan = (cfg, plan) => { started.push(plan); return 'job-' + started.length; };
const cmds = (plan) => plan.steps.map(s => s.cmd || '').join('\n');

const app = express();
app.use(express.json());
app.use('/api/servers', require('../../server/routes/firewall'));
app.use('/api/servers', require('../../server/routes/security'));
stmts.insertServer.run('srv', 'ssh', '203.0.113.10', 22, 'deploy', null, null, null, '', 'test', 0);

const CF = IPL.get('cloudflare').items;
const ufwStatus = (lines) => 'Status: active\n\n     To                         Action      From\n     --                         ------      ----\n' + lines.map((l, i) => `[${String(i + 1).padStart(2)}] ${l}`).join('\n') + '\n';
const SS = [
  'tcp   LISTEN 0 4096 0.0.0.0:22   0.0.0.0:* users:(("sshd",pid=1,fd=3))',
  'tcp   LISTEN 0 4096 0.0.0.0:5432 0.0.0.0:* users:(("postgres",pid=2,fd=3))',
  'tcp   LISTEN 0 4096 0.0.0.0:443  0.0.0.0:* users:(("nginx",pid=5,fd=3))',
  'tcp   LISTEN 0 4096 0.0.0.0:8081 0.0.0.0:* users:(("docker-proxy",pid=3,fd=3))',
].join('\n');
const UFW_FIXTURE = () => ({
  ufwbin: '/usr/sbin/ufw', firewalld: '', iso: '0', ss: SS, docker: 'web|0.0.0.0:8081->80/tcp', sshdT: 'port 22',
  me: '192.0.2.44', ufw6: 'IPV6=yes', ufwv: 'Default: deny (incoming), allow (outgoing), deny (routed)',
  ufw: ufwStatus([
    '22/tcp                     ALLOW IN    Anywhere',
    ...CF.filter(x => !x.includes(':')).map(x => `443/tcp                    ALLOW IN    ${x.padEnd(26)} # dockgate:cloudflare`),
    '25/tcp                     DENY OUT    Anywhere                   (out) # dockgate:out:any',
    '22/tcp (v6)                ALLOW IN    Anywhere (v6)',
    ...CF.filter(x => x.includes(':')).map(x => `443/tcp (v6)               ALLOW IN    ${x.padEnd(26)} # dockgate:cloudflare`),
    '25/tcp (v6)                DENY OUT    Anywhere (v6)              (out) # dockgate:out:any',
  ]),
});
const FWD_FIXTURE = () => ({
  ufwbin: '', ufw: '', firewalld: 'running', iso: '', ss: SS, docker: 'web|0.0.0.0:8081->80/tcp', sshdT: 'port 22', me: '192.0.2.44',
  fwd: 'public (active)\n  target: default\n  services: http ssh\n  ports: 8443/tcp\n  rich rules: \n\trule family="ipv4" source address="10.0.0.0/8" port port="5432" protocol="tcp" accept\n',
  fwdsvc: 'http 80/tcp\nssh 22/tcp',
});
beforeEach(() => { ran.length = 0; started.length = 0; fixture = UFW_FIXTURE(); });
const saveRule = (body) => request(app).post('/api/servers/srv/firewall/rule').send(body);

test('unknown server -> 404; the local server is refused', async () => {
  assert.strictEqual((await request(app).get('/api/servers/nope/firewall')).status, 404);
  stmts.insertServer.run('loc', 'local', 'localhost', 22, 'root', null, null, null, '', 'local', 0);
  assert.strictEqual((await request(app).get('/api/servers/loc/firewall')).status, 400);
});

test('firewall state: inbound and outbound rules, Any IPv4/IPv6, lists, defaults, idle and bypassing ports', async () => {
  const r = await request(app).get('/api/servers/srv/firewall');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const fw = r.body;
  assert.deepStrictEqual(fw.defaults, { incoming: 'deny', outgoing: 'allow', routed: 'deny' });
  const ssh = fw.inbound.find(g => g.port === '22');
  assert.deepStrictEqual(ssh.sources, ['any4', 'any6']);
  assert.strictEqual(ssh.isSsh, true);
  assert.strictEqual(ssh.usedBy, 'sshd');
  const web = fw.inbound.find(g => g.port === '443');
  assert.deepStrictEqual(web.sources, ['@cloudflare']);
  assert.strictEqual(web.family, 'IPv4 + IPv6');
  assert.strictEqual(web.addressCount, 22);
  const mail = fw.outbound[0];
  assert.deepStrictEqual([mail.dir, mail.action, mail.port, mail.proto], ['out', 'deny', '25', 'tcp']);
  assert.deepStrictEqual(mail.sources, ['any4', 'any6']);
  assert.ok(fw.idle.some(p => p.port === 5432), 'postgres listens with no rule');
  assert.ok(fw.bypass.some(p => p.port === 8081), 'container port bypasses UFW without isolation');
  assert.ok(!('entries' in web), 'raw entries are not sent');
});

test('add inbound rule: pasted addresses normalised, comment written, dry run touches nothing', async () => {
  const body = { rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '5432', description: 'Postgres for the office' }, sources: ['10.1.2.3/24', '2001:DB8::1'] };
  const dry = await saveRule({ ...body, dryRun: true });
  assert.strictEqual(dry.status, 200, JSON.stringify(dry.body));
  assert.deepStrictEqual(dry.body.add, ['10.1.2.0/24', '2001:db8::1']);
  assert.strictEqual(ran.length, 0);
  const ok = await saveRule(body);
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  const c = cmds(ran[0]);
  assert.match(c, /ufw allow proto tcp from 10\.1\.2\.0\/24 to any port 5432 comment 'dockgate:manual'/);
  assert.match(c, /ufw allow proto tcp from 2001:db8::1 to any port 5432/);
});

test('edit: only the difference runs (adds first, deletes by spec); Any IPv4 + IPv6 merge into "any"', async () => {
  const r = await saveRule({ original: 'in|allow|tcp|443|h', rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '443' }, sources: ['any4', 'any6'] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const c = cmds(ran[0]).split(' && ');
  assert.match(c[0], /ufw allow proto tcp from any to any port 443 comment 'dockgate:any'/);
  assert.strictEqual(c.filter(x => /ufw delete allow proto tcp from .* to any port 443/.test(x)).length, 22);
});

test('outbound rule: ufw out + route for containers, range needs a protocol, containers need isolation', async () => {
  fixture.iso = '1';
  const r = await saveRule({ rule: { dir: 'out', action: 'deny', proto: 'tcp', port: '6660-6669', containers: true, description: 'No IRC' }, sources: ['any4', 'any6'] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const c = cmds(ran[0]);
  assert.match(c, /ufw deny out proto tcp to any port 6660:6669 comment 'dockgate:out:any'/);
  assert.match(c, /ufw route deny proto tcp from any to any port 6660:6669 comment 'dockgate:out:any'/);
  assert.strictEqual((await saveRule({ rule: { dir: 'out', action: 'deny', port: '7000-7010' }, sources: ['any4'] })).status, 400, 'range without protocol');
  fixture.iso = '0';
  assert.match((await saveRule({ rule: { dir: 'out', action: 'deny', proto: 'tcp', port: '25', containers: true }, sources: ['1.2.3.4'] })).body.error, /isolation/);
});

test('delete an outbound rule removes both families; a clash with an existing rule is refused', async () => {
  const r = await saveRule({ original: 'out|deny|tcp|25|h', sources: [] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(cmds(ran[0]), /ufw delete deny out proto tcp to any port 25/);
  const clash = await saveRule({ rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '443' }, sources: ['1.2.3.4'] });
  assert.strictEqual(clash.status, 400);
  assert.match(clash.body.error, /already exists/);
});

test('SSH: DockGate must stay reachable; changing the SSH rule runs as a lifeline job', async () => {
  const lock = await saveRule({ original: 'in|allow|tcp|22|h', rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '22' }, sources: ['203.0.113.5'] });
  assert.strictEqual(lock.status, 400);
  assert.match(lock.body.error, /192\.0\.2\.44/);
  assert.strictEqual((await saveRule({ original: 'in|allow|tcp|22|h', sources: [] })).status, 400, 'deleting the only SSH rule');
  const ok = await saveRule({ original: 'in|allow|tcp|22|h', rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '22', description: 'SSH' }, sources: ['@dockgate', '198.51.100.0/24'] });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.jobId);
  assert.match(cmds(started[0]), /cp -p \/etc\/ufw\/user\.rules/);
  assert.match(cmds(started[0]), /from 192\.0\.2\.44 to any port 22 comment 'dockgate:dockgate'/);
  assert.ok(started[0].steps.some(s => s.test && s.rollbackOnFail));
  assert.strictEqual((await saveRule({ original: 'in|allow|tcp|22|h', rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '22' }, sources: ['192.0.2.0/24'], dryRun: true })).status, 200, 'a range containing DockGate is enough');
});

test('IPv6 refused when UFW has IPv6 off; bad addresses and unknown lists refused', async () => {
  fixture.ufw6 = 'IPV6=no';
  assert.match((await saveRule({ rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '5432' }, sources: ['@cloudflare'], dryRun: true })).body.error, /IPV6=no/);
  fixture.ufw6 = 'IPV6=yes';
  assert.strictEqual((await saveRule({ rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '5432' }, sources: ['1.2.3.4; reboot'] })).status, 400);
  assert.strictEqual((await saveRule({ rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '5432' }, sources: ['@nope'] })).status, 400);
  assert.strictEqual((await saveRule({ rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '70000' }, sources: ['1.2.3.4'] })).status, 400);
});

test('an outdated list is recognised and saving applies the new version', async () => {
  const before = IPL.get('cloudflare').items;
  IPL.saveOfficial('cloudflare', [...before, '104.30.0.0/19']);
  try {
    const r = await request(app).get('/api/servers/srv/firewall');
    const web = r.body.inbound.find(g => g.port === '443');
    assert.deepStrictEqual(web.outdated, ['cloudflare']);
    const dry = await saveRule({ original: web.key, rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '443' }, sources: ['@cloudflare'], dryRun: true });
    assert.deepStrictEqual(dry.body.add, ['104.30.0.0/19']);
    assert.deepStrictEqual(dry.body.remove, []);
  } finally { IPL.saveOfficial('cloudflare', before); }
});

test('default policy: confirm needed, incoming deny needs an SSH rule, outgoing change runs ufw default', async () => {
  assert.strictEqual((await request(app).post('/api/servers/srv/firewall/default').send({ direction: 'outgoing', policy: 'deny' })).status, 409);
  const ok = await request(app).post('/api/servers/srv/firewall/default').send({ direction: 'outgoing', policy: 'deny', confirm: true });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.match(cmds(ran[0]), /ufw default deny outgoing/);
  fixture.ufw = ufwStatus(['443/tcp                    ALLOW IN    Anywhere']);
  fixture.ufwv = 'Default: allow (incoming), allow (outgoing), deny (routed)';
  const r = await request(app).post('/api/servers/srv/firewall/default').send({ direction: 'incoming', policy: 'deny', confirm: true });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /SSH/);
});

test('risky jobs need confirm: Docker isolation, firewall on/off, reboot', async () => {
  assert.strictEqual((await request(app).post('/api/servers/srv/firewall/docker-isolation').send({ enable: true })).status, 409);
  assert.strictEqual((await request(app).post('/api/servers/srv/firewall/ufw').send({ enable: false })).status, 409);
  assert.strictEqual((await request(app).post('/api/servers/srv/reboot').send({})).status, 409);
});

test('firewalld: inbound rules from ports, services (read-only) and rich rules; outbound refused', async () => {
  fixture = FWD_FIXTURE();
  const r = await request(app).get('/api/servers/srv/firewall');
  assert.strictEqual(r.body.backend, 'firewalld');
  assert.deepStrictEqual(r.body.outbound, []);
  assert.deepStrictEqual(r.body.inbound.find(g => g.port === '8443').sources, ['any4', 'any6']);
  assert.deepStrictEqual(r.body.inbound.find(g => g.port === '5432').sources, ['10.0.0.0/8']);
  assert.ok(r.body.locked.some(l => /service "ssh"/.test(l.reason)), 'services are listed as read-only entries');
  const add = await saveRule({ rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '9000' }, sources: ['2606:4700::/32'] });
  assert.strictEqual(add.status, 200, JSON.stringify(add.body));
  assert.match(cmds(ran[0]), /--add-rich-rule='rule family="ipv6" source address="2606:4700::\/32" port port="9000" protocol="tcp" accept'/);
  assert.match(cmds(ran[0]), /firewall-cmd --reload/);
  ran.length = 0;
  const any = await saveRule({ original: 'in|allow|tcp|8443|h', rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '8443' }, sources: ['10.0.0.0/8'] });
  assert.strictEqual(any.status, 200, JSON.stringify(any.body));
  assert.match(cmds(ran[0]), /--remove-port=8443\/tcp/);
  assert.strictEqual((await saveRule({ original: 'in|allow|tcp|8443|h', rule: { dir: 'in', action: 'allow', proto: 'tcp', port: '8443' }, sources: ['any4'] })).status, 400, 'half of a plain port');
  assert.match((await saveRule({ rule: { dir: 'out', action: 'deny', proto: 'tcp', port: '25' }, sources: ['any4'] })).body.error, /need UFW/);
});

test('auto updates: RHEL family goes to dnf-automatic, choices validated', async () => {
  const ok = await request(app).post('/api/servers/srv/services/unattended-upgrades/settings').send({ family: 'rhel', enabled: true, upgradeType: 'security', reboot: 'never' });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.match(cmds(ran[0]), /upgrade_type = security/);
  assert.strictEqual((await request(app).post('/api/servers/srv/services/unattended-upgrades/settings').send({ family: 'rhel', enabled: true, upgradeType: 'x', reboot: 'never' })).status, 400);
  assert.strictEqual((await request(app).post('/api/servers/srv/services/unattended-upgrades/settings').send({ enabled: true, autoReboot: true, rebootTime: '25:00' })).status, 400);
});

test('auto updates: a check that failed is "unknown" with its reason, never 0; RHEL says when a reboot is needed', async () => {
  const get = () => request(app).get('/api/servers/srv/services/unattended-upgrades/info');
  fixture = { family: 'rhel', mgr: 'dnf', list: "Error: Failed to download metadata for repo 'baseos'", listcode: '1', reboot: '', end: '' };
  let r = await get();
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.pending, null); assert.match(r.body.pendingError, /Failed to download metadata/); assert.strictEqual(r.body.rebootRequired, false);
  fixture = { family: 'rhel', mgr: 'dnf', list: 'bash.x86_64 5.1-9 baseos', listcode: '100', reboot: 'yes\npkg glibc', end: '' };
  r = await get();
  assert.strictEqual(r.body.pending, 1); assert.strictEqual(r.body.rebootRequired, true); assert.deepStrictEqual(r.body.rebootWhy, ['glibc']);
});

test('fail2ban: the files on the server are returned; preview builds what Save would write, bad values refused', async () => {
  const F2B = require('../../server/security/fail2ban');
  const s = F2B.normalizeSettings(F2B.DEFAULTS);
  fixture = { installed: 'yes', active: 'active', status: 'Jail list:\tsshd', sshport: '2222', dockgate: F2B.buildJailConf(s, 2222), daemon: F2B.buildDaemonConf(s) };
  const r = await request(app).get('/api/servers/srv/fail2ban');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.files.map(x => x.path), [F2B.JAIL_FILE, F2B.DAEMON_FILE]);
  assert.match(r.body.files[0].text, /\[sshd\][\s\S]*port = 2222/);
  const before = started.length + ran.length;
  const p = await request(app).post('/api/servers/srv/fail2ban/preview').send({ settings: { ...s, sshd: { ...s.sshd, maxretry: 5 } }, sshPort: 2222 });
  assert.strictEqual(p.status, 200);
  assert.match(p.body.files[0].text, /maxretry = 5/);
  assert.strictEqual(p.body.files[0].text, F2B.buildJailConf({ ...s, sshd: { ...s.sshd, maxretry: 5 } }, 2222));
  assert.strictEqual(started.length + ran.length, before); // preview runs nothing on the server
  const bad = await request(app).post('/api/servers/srv/fail2ban/preview').send({ settings: { ...s, sshd: { ...s.sshd, maxretry: 0 } } });
  assert.strictEqual(bad.status, 400);
});

// ---- users
const USERS_FIXTURE = () => ({
  passwd: ['root:x:0:0:root:/root:/bin/bash', 'deploy:x:1000:1000::/home/deploy:/bin/bash', 'Ali:x:1001:1001::/home/Ali:/bin/bash'].join('\n'),
  groups: 'sudo:x:27:deploy\ndocker:x:998:deploy',
  shadow: 'root:$:\ndeploy:!:\nAli:$:',
  sshd: 'passwordauthentication yes\npermitrootlogin prohibit-password',
});

test('users: an existing user with an uppercase name can be locked', async () => {
  fixture = USERS_FIXTURE();
  const r = await request(app).put('/api/servers/srv/users/Ali').send({ locked: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(cmds(ran.at(-1)), /usermod -L Ali/);
});

const SUDO_FIXTURE = (extraUser, srcLine) => ({
  passwd: ['root:x:0:0:root:/root:/bin/bash', 'deploy:x:1000:1000::/home/deploy:/bin/bash', `${extraUser}:x:1001:1001::/home/${extraUser}:/bin/bash`].join('\n'),
  groups: 'sudo:x:27:deploy',
  shadow: `root:$:\ndeploy:!:\n${extraUser}:!:`,
  sudol: ['## deploy', 'User deploy may run the following commands on h:', '    (ALL) NOPASSWD: ALL',
    `## ${extraUser}`, `User ${extraUser} may run the following commands on h:`, '    (ALL) NOPASSWD: ALL'].join('\n'),
  sudosrc: ['/etc/sudoers:31:%sudo\tALL=(ALL:ALL) ALL', srcLine].join('\n'),
  sshd: 'passwordauthentication no',
});

test('users: sudo given by cloud-init can be revoked', async () => {
  fixture = SUDO_FIXTURE('ubuntu', '/etc/sudoers.d/90-cloud-init-users:2:ubuntu ALL=(ALL) NOPASSWD:ALL');
  const r = await request(app).put('/api/servers/srv/users/ubuntu').send({ sudo: false });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const cmd = cmds(ran.at(-1));
  assert.match(cmd, /90-cloud-init-users\.dockgate-bak/);
  assert.match(cmd, /sudo -l -U ubuntu/);
});

test('users: sudo from /etc/sudoers itself is refused with a clear message', async () => {
  fixture = SUDO_FIXTURE('ops', '/etc/sudoers:25:ops ALL=(ALL) ALL');
  const before = ran.length;
  const r = await request(app).put('/api/servers/srv/users/ops').send({ sudo: false });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /Sudo for ops comes from \/etc\/sudoers - remove it there with visudo\./);
  assert.strictEqual(ran.length, before, 'nothing runs on the server');
});

test('users: limited sudo does not count as an admin for the last-sudo-user guard', async () => {
  fixture = {
    passwd: ['root:x:0:0:root:/root:/bin/bash', 'deploy:x:1000:1000::/home/deploy:/bin/bash', 'admin:x:1001:1001::/home/admin:/bin/bash', 'ci:x:1002:1002::/home/ci:/bin/bash'].join('\n'),
    groups: '', shadow: 'root:$:\ndeploy:!:\nadmin:!:\nci:!:', sshd: 'passwordauthentication no',
    sudol: ['## deploy', 'User deploy is not allowed to run sudo on h.', '## admin', 'User admin may run the following commands on h:', '    (ALL) NOPASSWD: ALL',
      '## ci', 'User ci may run the following commands on h:', '    (root) NOPASSWD: /usr/bin/docker'].join('\n'),
    sudosrc: '/etc/sudoers.d/50-admin:1:admin ALL=(ALL) NOPASSWD:ALL\n/etc/sudoers.d/60-ci:1:ci ALL=(root) NOPASSWD: /usr/bin/docker',
  };
  const r = await request(app).put('/api/servers/srv/users/admin').send({ locked: true });
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /last active sudo user/);
});

test('users: keys with a forced command (git hosting) do not count as a way in for the last-key guard', async () => {
  const mine = validPublicKey('me');
  const gitKey = 'command="gitlab-shell key-1",no-port-forwarding ' + validPublicKey('git');
  fixture = {
    passwd: ['root:x:0:0:root:/root:/bin/bash', 'deploy:x:1000:1000::/home/deploy:/bin/bash', 'git:x:1001:1001::/var/opt/gitlab:/bin/sh'].join('\n'),
    groups: 'sudo:x:27:deploy', shadow: 'root:!:\ndeploy:!:\ngit:!:', sshd: 'passwordauthentication no',
    keys: ['', '@@keys deploy', mine, '@@keys git', gitKey].join('\n'),
  };
  const fp = P.parsePublicKey(mine).fingerprint;
  const r = await request(app).delete(`/api/servers/srv/users/deploy/keys?fingerprint=${encodeURIComponent(fp)}`);
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /last key/);
});

test('users: a limited-sudo user can be locked while one full admin remains', async () => {
  fixture = {
    passwd: ['root:x:0:0:root:/root:/bin/bash', 'deploy:x:1000:1000::/home/deploy:/bin/bash', 'admin:x:1001:1001::/home/admin:/bin/bash', 'ci:x:1002:1002::/home/ci:/bin/bash'].join('\n'),
    groups: '', shadow: 'root:$:\ndeploy:!:\nadmin:!:\nci:!:', sshd: 'passwordauthentication no',
    sudol: ['## deploy', 'User deploy is not allowed to run sudo on h.', '## admin', 'User admin may run the following commands on h:', '    (ALL) NOPASSWD: ALL',
      '## ci', 'User ci may run the following commands on h:', '    (root) NOPASSWD: /usr/bin/docker'].join('\n'),
    sudosrc: '/etc/sudoers.d/50-admin:1:admin ALL=(ALL) NOPASSWD:ALL\n/etc/sudoers.d/60-ci:1:ci ALL=(root) NOPASSWD: /usr/bin/docker',
  };
  const r = await request(app).put('/api/servers/srv/users/ci').send({ locked: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
});

// ---- phase 2: SSH login per user
const { utils: sshUtils } = require('ssh2');
// ssh2 sometimes generates an ed25519 key that parsePublicKey rightly rejects (~1 in 200, see
// security/service.js generateKey) - keep generating until the key is a valid one, so tests do not flake.
const validPublicKey = (comment) => {
  for (let i = 0; i < 20; i++) { const k = sshUtils.generateKeyPairSync('ed25519', { comment }).public; if (P.parsePublicKey(k)) return k; }
  throw new Error('could not generate a valid test key');
};
const KEY_A = validPublicKey('bob');
const KEY_B = validPublicKey('alice');
const SSH_FIXTURE = ({ dropin = 'PasswordAuthentication yes\n', sshver = 'OpenSSH_9.2p1 Debian-2', admins = 'deploy,alice' } = {}) => ({
  uid: '0', sshdT: 'port 22\npasswordauthentication yes\npermitrootlogin prohibit-password', include: 'Include /etc/ssh/sshd_config.d/*.conf',
  sshver, dropin, legacy: '',
  passwd: ['root:x:0:0:root:/root:/bin/bash', 'deploy:x:1000:1000::/home/deploy:/bin/bash', 'bob:x:1001:1001::/home/bob:/bin/bash',
    'alice:x:1002:1002::/home/alice:/bin/bash', 'git:x:1003:1003::/home/git:/bin/sh'].join('\n'),
  groups: `sudo:x:27:${admins}`, shadow: 'root:!:\ndeploy:!:\nbob:!:\nalice:!:\ngit:!:', sshd: 'passwordauthentication yes',
  keys: ['', '@@keys bob', KEY_A, '@@keys alice', KEY_B, '@@keys git', 'command="gitlab-shell key-1" ' + KEY_B].join('\n'),
});
const dropinOf = (plan) => Buffer.from(/echo (\S+) \| base64 -d \| \{\{S\}\}tee \/etc\/ssh\/sshd_config\.d\/10-dockgate-access\.conf/.exec(cmds(plan))[1], 'base64').toString();
const setSsh = (name, mode, confirm = true) => request(app).post(`/api/servers/srv/users/${name}/ssh`).send({ mode, confirm });

test('ssh rule: keys only for bob writes a Match block and verifies bob and deploy', async () => {
  fixture = SSH_FIXTURE();
  const r = await setSsh('bob', 'keys');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const plan = started.at(-1);
  assert.match(dropinOf(plan), /^Match User bob\n {4}PasswordAuthentication no$/m);
  const verify = plan.steps.find(s => /effective SSH rules/.test(s.label)).cmd;
  assert.match(verify, /user=bob,.*passwordauthentication no/);
  assert.match(verify, /user=deploy,/);
  assert.strictEqual((await setSsh('bob', 'keys', false)).status, 409, 'needs confirmation');
});

test('ssh rule: DockGate\'s own user cannot be blocked', async () => {
  fixture = SSH_FIXTURE();
  const r = await setSsh('deploy', 'blocked');
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /DockGate connects as this user/);
});

test('ssh rule: the last admin who can log in cannot be blocked', async () => {
  fixture = SSH_FIXTURE({ admins: 'alice' });
  const before = started.length;
  const r = await setSsh('alice', 'blocked');
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /last admin who can log in/);
  assert.strictEqual(started.length, before);
});

test('ssh rule: keys only needs a login key', async () => {
  fixture = SSH_FIXTURE();
  const r = await setSsh('git', 'keys');
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /no SSH key to log in with/);
});

test('ssh rule: OpenSSH 8.1 is refused', async () => {
  fixture = SSH_FIXTURE({ sshver: 'OpenSSH_8.1p1, OpenSSL 1.1.1' });
  const r = await setSsh('bob', 'keys');
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /OpenSSH 8\.2 or newer - this server runs 8\.1/);
});

test('ssh rule: rules for users no longer on the server are dropped at the next save', async () => {
  fixture = SSH_FIXTURE({ dropin: 'PasswordAuthentication yes\nDenyUsers gone\nMatch User ghost\n    PasswordAuthentication no\n' });
  const r = await setSsh('bob', 'password');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const conf = dropinOf(started.at(-1));
  assert.doesNotMatch(conf, /gone|ghost/);
  assert.match(conf, /^Match User bob\n {4}PasswordAuthentication yes$/m);
});

test('access: a global change keeps the user rules', async () => {
  fixture = SSH_FIXTURE({ dropin: 'PasswordAuthentication yes\nDenyUsers alice\nMatch User bob\n    PasswordAuthentication no\n' });
  const r = await request(app).post('/api/servers/srv/access').send({ setting: 'rootLogin', value: 'yes', confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const conf = dropinOf(started.at(-1));
  assert.match(conf, /^PermitRootLogin yes$/m);
  assert.match(conf, /^DenyUsers alice$/m);
  assert.match(conf, /^Match User bob$/m);
});

test('users list: says whether per-user SSH rules are possible and each user\'s SSH login', async () => {
  fixture = SSH_FIXTURE({ dropin: 'PasswordAuthentication yes\nMatch User bob\n    PasswordAuthentication no\n' });
  const r = await request(app).get('/api/servers/srv/users');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.perUserSsh, true);
  assert.strictEqual(r.body.users.find(u => u.name === 'bob').sshLogin, 'keys');
});

// ---- phase 2 final review fixes
test('users: a new account cannot inherit an SSH rule left by a deleted one', async () => {
  fixture = SSH_FIXTURE({ dropin: 'PasswordAuthentication yes\nDenyUsers ghost\n' });
  const r = await request(app).post('/api/servers/srv/users').send({ name: 'ghost', keyMode: 'none' });
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /SSH rule for ghost remains from a deleted account/);
  const d = await request(app).post('/api/servers/srv/deploy-user').send({ username: 'ghost' });
  assert.strictEqual(d.status, 400, JSON.stringify(d.body));
  assert.match(d.body.error, /SSH rule for ghost remains/);
});

test('users: SSH rules left by deleted accounts are listed and can be cleared', async () => {
  fixture = SSH_FIXTURE({ dropin: 'PasswordAuthentication yes\nDenyUsers ghost\nMatch User bob\n    PasswordAuthentication no\n' });
  const l = await request(app).get('/api/servers/srv/users');
  assert.deepEqual(l.body.orphanSshRules, ['ghost']);
  const r = await setSsh('ghost', null);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const conf = dropinOf(started.at(-1));
  assert.doesNotMatch(conf, /ghost/);
  assert.match(conf, /^Match User bob$/m, 'other rules stay');
  assert.strictEqual((await setSsh('nobody', 'keys')).status, 404, 'only clearing works for a name not on the server');
});

test('users: an admin blocked from SSH does not count as one who can still administer', async () => {
  fixture = SSH_FIXTURE({ admins: 'alice,bob', dropin: 'PasswordAuthentication yes\nDenyUsers alice\n' });
  const r = await request(app).put('/api/servers/srv/users/bob').send({ locked: true });
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /last active sudo user/);
});

test('ssh rule: keys and password for bob is verified as password yes; server default drops the rule', async () => {
  fixture = SSH_FIXTURE({ dropin: 'PasswordAuthentication no\nMatch User bob\n    PasswordAuthentication no\n' });
  let r = await setSsh('bob', 'password');
  assert.strictEqual(r.status, 200);
  assert.match(started.at(-1).steps.find(s => /effective SSH rules/.test(s.label)).cmd, /user=bob,[^;]*; \{ echo "\$T" \| grep -qx 'passwordauthentication yes'/);
  r = await setSsh('bob', null);
  assert.strictEqual(r.status, 200);
  assert.doesNotMatch(dropinOf(started.at(-1)), /Match User bob/);
});

// ---- phase 3: account and password
test('password: set for bob - 200, and the password is in no command, label or response', async () => {
  fixture = SSH_FIXTURE();
  const pw = 'S3cret pass:1';
  const r = await request(app).put('/api/servers/srv/users/bob/password').send({ password: pw, mustChange: false });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(!JSON.stringify(r.body).includes(pw));
  const plan = ran.at(-1);
  assert.ok(!JSON.stringify(plan.steps.map(s => [s.label, s.cmd])).includes(pw));
  assert.strictEqual(plan.steps[0].stdin, `bob:${pw}\n`);
  assert.strictEqual((await request(app).put('/api/servers/srv/users/root/password').send({ password: pw })).status, 200, 'root may get a password');
  const bad = await request(app).put('/api/servers/srv/users/bob/password').send({ password: 'short' });
  assert.strictEqual(bad.status, 400);
  assert.ok(!JSON.stringify(bad.body).includes('short'), 'the error does not repeat the password');
});

test('password: removing only the password keeps key login; guarded', async () => {
  fixture = SSH_FIXTURE();
  const ok = await request(app).delete('/api/servers/srv/users/bob/password');
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ran.at(-1).steps[0].cmd, ran.at(-1).steps[0].stdin], ['{{S}}chpasswd -e', 'bob:*\n'], 'the hash becomes *');
  const before = ran.length;
  const root = await request(app).delete('/api/servers/srv/users/root/password');
  assert.strictEqual(root.status, 400);
  const nokey = await request(app).delete('/api/servers/srv/users/git/password');
  assert.strictEqual(nokey.status, 400);
  assert.match(nokey.body.error, /git has no SSH key - removing the password leaves no way to log in\. Lock the account instead\./);
  const own = await request(app).delete('/api/servers/srv/users/deploy/password');
  assert.strictEqual(own.status, 400);
  assert.match(own.body.error, /DockGate logs in as this user with a password/);
  assert.strictEqual(ran.length, before, 'refused ones run nothing');
});

test('account: password age and access-until for bob; guards and validation', async () => {
  fixture = { ...SSH_FIXTURE(), shadow: 'root:!:\ndeploy:!:\nbob:$:\nalice:!:\ngit:!:' }; // bob has a password
  const day = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const next = new Date(Date.parse(day) + 864e5).toISOString().slice(0, 10); // usermod -e = first day without access
  const ok = await request(app).put('/api/servers/srv/users/bob/account').send({ maxDays: 90, expires: day });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.match(cmds(ran.at(-1)), new RegExp(`chage -M 90 bob[\\s\\S]*usermod -e ${next} bob`));
  const clear = await request(app).put('/api/servers/srv/users/bob/account').send({ maxDays: null, expires: null });
  assert.strictEqual(clear.status, 200);
  assert.match(cmds(ran.at(-1)), /chage -M -1 bob[\s\S]*usermod -e '' bob/);
  const before = ran.length;
  for (const [name, body, re] of [
    ['bob', { expires: '2020-01-01' }, /date after today/], ['bob', { maxDays: 0 }, /1-3650 days/], ['root', { maxDays: 90 }, /root/],
    ['deploy', { expires: day }, /DockGate connects as this user/],
  ]) {
    const r = await request(app).put(`/api/servers/srv/users/${name}/account`).send(body);
    assert.strictEqual(r.status, 400, `${name} ${JSON.stringify(body)} -> ${r.status}`);
    assert.match(r.body.error, re);
  }
  assert.strictEqual(ran.length, before);
});

test('shell: set for bob from the server list; unknown shell and nologin for DockGate or the last admin refused', async () => {
  fixture = { ...SSH_FIXTURE({ admins: 'alice' }), shells: '/bin/sh\n/bin/bash\n/usr/sbin/nologin' };
  const ok = await request(app).put('/api/servers/srv/users/bob/shell').send({ shell: '/bin/sh' });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.match(cmds(ran.at(-1)), /usermod -s \/bin\/sh bob/);
  const before = ran.length;
  for (const [name, shell, re] of [['bob', '/bin/zsh', /not a login shell on this server/], ['deploy', '/usr/sbin/nologin', /DockGate connects as this user/],
    ['alice', '/usr/sbin/nologin', /last admin/], ['root', '/bin/sh', /root/]]) {
    const r = await request(app).put(`/api/servers/srv/users/${name}/shell`).send({ shell });
    assert.strictEqual(r.status, 400, `${name} ${shell} -> ${r.status}`);
    assert.match(r.body.error, re);
  }
  assert.strictEqual(ran.length, before);
});

test('users list: carries the login shells the server offers', async () => {
  fixture = { ...SSH_FIXTURE(), shells: '/bin/sh\n/bin/bash\n/usr/sbin/nologin' };
  const r = await request(app).get('/api/servers/srv/users');
  assert.deepEqual(r.body.shells, ['/bin/sh', '/bin/bash', '/usr/sbin/nologin']);
});

test('rename: bob becomes bobby, DockGate keys follow; guards', async () => {
  fixture = SSH_FIXTURE();
  stmts.insertGeneratedKey.run('srv', 'bob', 'SHA256:renametest', 'srv--bob--1.pem');
  const ok = await request(app).post('/api/servers/srv/users/bob/rename').send({ newName: 'bobby' });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.match(cmds(ran.at(-1)), /usermod -l bobby bob[\s\S]*usermod -d \/home\/bobby -m bobby/);
  const keys = stmts.getGeneratedKeys.all('srv').filter(k => k.fingerprint === 'SHA256:renametest');
  assert.deepEqual(keys.map(k => k.username), ['bobby']);
  const before = ran.length;
  const cases = [
    ['root', 'rooty', /root/], ['deploy', 'deployer', /DockGate connects as this user/], ['bob', 'alice', /already exists/],
    ['bob', 'Bad Name', /Username/],
  ];
  for (const [name, newName, re] of cases) {
    const r = await request(app).post(`/api/servers/srv/users/${name}/rename`).send({ newName });
    assert.strictEqual(r.status, 400, `${name}->${newName}: ${r.status}`);
    assert.match(r.body.error, re);
  }
  fixture = SSH_FIXTURE({ dropin: 'PasswordAuthentication yes\nMatch User bob\n    PasswordAuthentication no\n' });
  let r = await request(app).post('/api/servers/srv/users/bob/rename').send({ newName: 'bobby' });
  assert.match(r.body.error, /has an SSH rule/);
  fixture = { ...SSH_FIXTURE(), sudol: '## bob\nUser bob may run the following commands on h:\n    (ALL) NOPASSWD: ALL', sudosrc: '/etc/sudoers.d/90-cloud-init-users:1:bob ALL=(ALL) NOPASSWD:ALL' };
  r = await request(app).post('/api/servers/srv/users/bob/rename').send({ newName: 'bobby' });
  assert.match(r.body.error, /would not follow the new name/);
  assert.strictEqual(ran.length, before);
});

// ---- phase 3 final review fixes
const PW_FIXTURE = (extra = {}) => ({ ...SSH_FIXTURE(), shadow: 'root:$:\ndeploy:$:\nbob:$:\nalice:$:\ngit:!:', shells: '/bin/sh\n/bin/bash\n/bin/rbash\n/usr/sbin/nologin', ...extra });
const status = async (method, path, body) => { const r = await request(app)[method](`/api/servers/srv/users/${path}`).send(body); return r; };

test('review3: DockGate cannot expire or change the password it logs in with', async () => {
  fixture = PW_FIXTURE();
  const before = ran.length;
  let r = await status('put', 'deploy/password', { password: 'Another-pass-1', mustChange: true });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /DockGate logs in as this user with a password/);
  stmts.setServerConnection.run('deploy', 'srv--deploy--test.pem', 'srv'); // now DockGate uses a key
  r = await status('put', 'deploy/password', { password: 'Another-pass-1', mustChange: true });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /DockGate connects as this user - its password cannot be made to expire/);
  r = await status('put', 'deploy/account', { maxDays: 90 });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /its password cannot be made to expire/);
  r = await status('put', 'deploy/password', { password: 'Another-pass-1', mustChange: false });
  assert.strictEqual(r.status, 200, 'a plain password change is fine when DockGate uses a key');
  stmts.setServerConnection.run('deploy', null, 'srv');
  assert.strictEqual(ran.length, before + 1);
});

test('review3: max age needs a password and is refused for the last admin', async () => {
  fixture = PW_FIXTURE({ shadow: 'root:$:\ndeploy:$:\nbob:!:\nalice:$:\ngit:!:', groups: 'sudo:x:27:alice' });
  let r = await status('put', 'bob/account', { maxDays: 90 });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /bob has no password/);
  r = await status('put', 'alice/account', { maxDays: 90 });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /last admin/);
  r = await status('put', 'alice/account', { maxDays: true });
  assert.strictEqual(r.status, 400, 'only a number');
});

test('review3: an access date is refused on a locked account; the date sent is the first day without access', async () => {
  fixture = PW_FIXTURE({ shadow: 'root:$:\ndeploy:$:\nbob:$:1\nalice:$:\ngit:!:' });
  const r = await status('put', 'bob/account', { expires: null });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /locked - Unlock it first/);
  fixture = PW_FIXTURE();
  const ok = await status('put', 'bob/account', { expires: '2099-01-31' });
  assert.strictEqual(ok.status, 200);
  assert.match(cmds(ran.at(-1)), /usermod -e 2099-02-01 bob/);
});

test('review3: removing the password of a user whose sudo asks for it is refused', async () => {
  fixture = PW_FIXTURE({ sudol: '## bob\nUser bob may run the following commands on h:\n    (ALL : ALL) ALL', sudosrc: '/etc/sudoers:31:%sudo ALL=(ALL:ALL) ALL', groups: 'sudo:x:27:deploy,bob' });
  const r = await status('delete', 'bob/password');
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /sudo for bob asks for this password/);
});

test('review3: DockGate\'s own user only gets a plain POSIX shell', async () => {
  fixture = PW_FIXTURE();
  const r = await status('put', 'deploy/shell', { shell: '/bin/rbash' });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /needs a normal shell/);
  assert.strictEqual((await status('put', 'deploy/shell', { shell: '/bin/bash' })).status, 200);
});

test('review3: a string "false" does not ask for a password change', async () => {
  fixture = PW_FIXTURE();
  await status('put', 'bob/password', { password: 'Another-pass-1', mustChange: 'false' });
  assert.strictEqual(ran.at(-1).steps.length, 1);
});

test('review3: a rename that fails after usermod -l still moves DockGate keys and says what happened', async () => {
  fixture = PW_FIXTURE();
  stmts.insertGeneratedKey.run('srv', 'alice', 'SHA256:partial', 'srv--alice--1.pem');
  const orig = runner.runAndWait;
  runner.runAndWait = async (cfg, plan) => { ran.push(plan); return { status: 'error', error: 'usermod: directory /home/alicia exists', steps: plan.steps.map((s, i) => ({ label: s.label, state: i < 2 ? 'done' : i === 2 ? 'failed' : 'pending' })) }; };
  try {
    const r = await status('post', 'alice/rename', { newName: 'alicia' });
    assert.strictEqual(r.status, 400);
    assert.match(r.body.error, /alice was renamed to alicia, but "Move the home to \/home\/alicia" failed: usermod: directory \/home\/alicia exists/);
    assert.deepEqual(stmts.getGeneratedKeys.all('srv').filter(k => k.fingerprint === 'SHA256:partial').map(k => k.username), ['alicia']);
  } finally { runner.runAndWait = orig; }
});

// ---- phase 4: sudo levels
test('sudo level: services for bob; guards; same level is a no-op', async () => {
  fixture = PW_FIXTURE();
  let r = await status('put', 'bob/sudo', { level: 'services', units: ['nginx'] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(Buffer.from(/echo (\S+) \| base64 -d/.exec(cmds(ran.at(-1)))[1], 'base64').toString(), /^bob ALL=\(root\) NOPASSWD: \/usr\/bin\/systemctl start nginx\.service/m);
  const before = ran.length;
  r = await status('put', 'bob/sudo', { level: 'none' });
  assert.deepEqual([r.status, r.body.unchanged], [200, true], 'bob has no sudo already');
  for (const [name, body, re, fx] of [
    ['deploy', { level: 'password' }, /DockGate connects as this user - it needs full sudo without a password/],
    ['bob', { level: 'everything' }, /Sudo level must be/],
    ['root', { level: 'none' }, /root/],
    ['alice', { level: 'services', units: ['nginx'] }, /last admin/, PW_FIXTURE({ groups: 'sudo:x:27:alice' })],
    ['bob', { level: 'services' }, /pick at least one service/],
    ['git', { level: 'password' }, /git has no password/],
    ['bob', { level: 'nopasswd' }, /\/etc\/sudoers/, PW_FIXTURE({ sudol: '## bob\nUser bob may run the following commands on h:\n    (ALL) ALL', sudosrc: '/etc/sudoers:25:bob ALL=(ALL) ALL' })],
  ]) {
    fixture = fx || PW_FIXTURE();
    r = await status('put', `${name}/sudo`, body);
    assert.strictEqual(r.status, 400, `${name} ${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, re);
  }
  assert.strictEqual(ran.length, before);
});

test('logs: let bob read logs, then stop; same state is a no-op', async () => {
  fixture = PW_FIXTURE();
  let r = await status('put', 'bob/logs', { on: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(cmds(ran.at(-1)), /for g in adm systemd-journal/);
  fixture = PW_FIXTURE({ groups: 'sudo:x:27:deploy,alice\nadm:x:4:bob' });
  r = await status('put', 'bob/logs', { on: true });
  assert.strictEqual(r.body.unchanged, true);
  r = await status('put', 'bob/logs', { on: false });
  assert.match(cmds(ran.at(-1)), /gpasswd -d bob "\$g"/);
  assert.strictEqual((await status('put', 'bob/logs', { on: 'yes' })).status, 400);
});

// ---- phase 4 final review fixes
test('review4: a services user is not an admin; narrowing group sudo warns about open sessions', async () => {
  const svcLine = '    (root) NOPASSWD: /usr/bin/systemctl start nginx.service, /usr/bin/systemctl stop nginx.service, /usr/bin/systemctl restart nginx.service';
  fixture = PW_FIXTURE({ groups: 'sudo:x:27:bob', sudol: `## alice\nUser alice may run the following commands on h:\n${svcLine}\n## bob\nUser bob may run the following commands on h:\n    (ALL : ALL) ALL`, sudosrc: '/etc/sudoers.d/90-dockgate-alice:2:alice ALL=(root) NOPASSWD: /usr/bin/systemctl start nginx.service\n/etc/sudoers:31:%sudo ALL=(ALL:ALL) ALL' });
  let r = await status('put', 'bob/sudo', { level: 'none' });
  assert.strictEqual(r.status, 400, 'alice (services only) does not count - bob is the last admin');
  fixture = PW_FIXTURE({ groups: 'sudo:x:27:deploy,bob', sudol: '## bob\nUser bob may run the following commands on h:\n    (ALL : ALL) ALL', sudosrc: '/etc/sudoers:31:%sudo ALL=(ALL:ALL) ALL' });
  r = await status('put', 'bob/sudo', { level: 'services', units: ['nginx'] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.note, /next login - sessions bob already has open keep the old sudo until they end/);
  assert.match(cmds(ran.at(-1)), /gpasswd -d bob sudo/);
  fixture = PW_FIXTURE({ sudol: `## bob\nUser bob may run the following commands on h:\n${svcLine}`, sudosrc: '/etc/sudoers.d/90-dockgate-bob:2:bob ALL=(root) NOPASSWD: /usr/bin/systemctl start nginx.service' });
  r = await status('put', 'bob/sudo', { level: 'services', units: ['nginx'] });
  assert.strictEqual(r.body.unchanged, true, 'same units = no-op');
  r = await status('put', 'bob/sudo', { level: 'services', units: ['nginx', 'redis'] });
  assert.ok(!r.body.unchanged, 'other units = a change');
});

// ---- phase 5a: activity
test('activity: logins and sudo for bob only, newest first, capped; keys last used; source', async () => {
  const fpB = P.parsePublicKey(KEY_A).fingerprint;
  const auth = [
    `${new Date(Date.now() - 2 * 864e5).toISOString().replace(/\.\d+Z$/, '+0000')} h sshd[1]: Accepted publickey for bob from 203.0.113.5 port 1 ssh2: ED25519 ${fpB}`,
    `${new Date(Date.now() - 864e5).toISOString().replace(/\.\d+Z$/, '+0000')} h sshd[2]: Failed password for bob from 198.51.100.7 port 2 ssh2`,
    `${new Date(Date.now() - 864e5).toISOString().replace(/\.\d+Z$/, '+0000')} h sshd[3]: Accepted password for bobby from 203.0.113.6 port 3 ssh2`,
    ...Array.from({ length: 250 }, (_, i) => `${new Date(Date.now() - 5 * 864e5 - i * 1000).toISOString().replace(/\.\d+Z$/, '+0000')} h sshd[9]: Failed password for bob from 192.0.2.1 port 4 ssh2`),
  ].join('\n');
  const recentIso = new Date(Date.now() - 864e5).toISOString().replace(/\.\d+Z$/, '+0000');
  const sudo = [`${recentIso} h sudo[5]:      bob : TTY=pts/0 ; PWD=/home/bob ; USER=root ; COMMAND=/usr/bin/apt update`,
    `${recentIso} h sudo[6]:      bobby : TTY=pts/1 ; PWD=/ ; USER=root ; COMMAND=/bin/ls`].join('\n');
  fixture = { ...PW_FIXTURE(), src: 'journal', auth, sudo };
  const r = await request(app).get('/api/servers/srv/users/bob/activity');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.strictEqual(r.body.source, 'journal');
  assert.strictEqual(r.body.logins.length, 200, 'capped');
  assert.ok(r.body.logins.every(e => e.user === 'bob'), 'bob only, not bobby');
  assert.deepEqual([r.body.logins[0].kind, r.body.logins[1].kind], ['failed', 'accepted'], 'newest first');
  assert.deepEqual(r.body.sudo.map(s => s.command), ['/usr/bin/apt update']);
  assert.deepEqual(r.body.keys.map(k => k.fingerprint), [fpB]);
  fixture = { ...PW_FIXTURE(), src: '', auth: '', sudo: '' };
  const none = await request(app).get('/api/servers/srv/users/bob/activity');
  assert.deepEqual([none.body.source, none.body.logins.length], ['none', 0]);
});

test('sessions: open SSH sessions, DockGate\'s own marked', async () => {
  fixture = { ...PW_FIXTURE(), ps: '  1234 bob        345 sshd: bob@pts/0\n  1300 deploy      12 sshd: deploy@notty', who: 'bob      pts/0        2026-12-02 10:11 (203.0.113.5)' };
  const r = await request(app).get('/api/servers/srv/users/sessions');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.sessions, [
    { pid: 1234, user: 'bob', tty: 'pts/0', seconds: 345, ip: '203.0.113.5', dockgate: false },
    { pid: 1300, user: 'deploy', tty: 'notty', seconds: 12, ip: null, dockgate: true },
  ]);
});

test('sessions: end one (not DockGate\'s), end all of a user (not root or DockGate\'s)', async () => {
  const SES = { ...PW_FIXTURE(), ps: '  1234 bob        345 sshd: bob@pts/0\n  1300 deploy      12 sshd: deploy@notty', who: '' };
  fixture = SES;
  let r = await request(app).post('/api/servers/srv/users/sessions/1234/end').send({ confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(cmds(ran.at(-1)), /kill -HUP 1234/);
  const before = ran.length;
  assert.strictEqual((await request(app).post('/api/servers/srv/users/sessions/1234/end').send({})).status, 409, 'needs confirmation');
  r = await request(app).post('/api/servers/srv/users/sessions/1300/end').send({ confirm: true });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /DockGate's own connection/);
  assert.strictEqual((await request(app).post('/api/servers/srv/users/sessions/999/end').send({ confirm: true })).status, 404);
  assert.strictEqual((await request(app).post('/api/servers/srv/users/sessions/abc/end').send({ confirm: true })).status, 400);
  assert.strictEqual(ran.length, before);
  r = await request(app).post('/api/servers/srv/users/bob/end-sessions').send({ confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(cmds(ran.at(-1)), /loginctl terminate-user bob/);
  for (const n of ['deploy', 'root']) {
    r = await request(app).post(`/api/servers/srv/users/${n}/end-sessions`).send({ confirm: true });
    assert.strictEqual(r.status, 400, n);
  }
});

// ---- phase 5a final review fixes
test('review5: activity drops events older than 30 days; end-all is audited even when it fails', async () => {
  const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString().replace(/\.\d+Z$/, '+0000');
  fixture = { ...PW_FIXTURE(), src: 'file', tz: '+0000',
    auth: [`${iso(40 * 864e5)} h sshd[1]: Accepted password for bob from 192.0.2.1 port 1 ssh2`, `${iso(864e5)} h sshd[2]: Accepted password for bob from 192.0.2.2 port 1 ssh2`].join('\n'), sudo: '' };
  const r = await request(app).get('/api/servers/srv/users/bob/activity');
  assert.deepEqual(r.body.logins.map(e => e.ip), ['192.0.2.2']);
  fixture = PW_FIXTURE();
  const orig = runner.runAndWait;
  runner.runAndWait = async (cfg, plan) => { ran.push(plan); return { status: 'error', error: 'a session of bob is still open' }; };
  try {
    const e = await request(app).post('/api/servers/srv/users/bob/end-sessions').send({ confirm: true });
    assert.strictEqual(e.status, 400);
    assert.ok(stmts.getActivity.all(20).some(a => a.action === 'user-sessions-end-all' && /failed/.test(String(a.details))), 'audited although it failed');
  } finally { runner.runAndWait = orig; }
});

// ---- phase 6: key options
test('key options: from / until / no forwarding on bob\'s key; guards', async () => {
  const fpA = P.parsePublicKey(KEY_A).fingerprint;
  const origRead = runner.read;
  let file = `${KEY_A}\n`;
  runner.read = async (cfg, script) => (script.includes('@@') ? origRead(cfg, script) : file); // readKeysScript has no sections
  const put = (name, body) => request(app).put(`/api/servers/srv/users/${name}/keys/options`).send(body);
  try {
    fixture = SSH_FIXTURE();
    let r = await put('bob', { fingerprint: fpA, from: ['203.0.113.0/24'], expires: '2099-01-31', noForwarding: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const written = Buffer.from(/echo (\S+) \| base64 -d/.exec(cmds(ran.at(-1)))[1], 'base64').toString();
    assert.match(written, /^from="203\.0\.113\.0\/24",expiry-time="20990201",no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 /m);
    const before = ran.length;
    for (const [name, body, code, re, fx] of [
      ['bob', { fingerprint: fpA, from: ['not-an-ip'] }, 400, /address/],
      ['bob', { fingerprint: fpA, expires: '2020-01-01' }, 400, /after today/],
      ['bob', { fingerprint: 'SHA256:nope', noForwarding: true }, 404, /Key not found/],
      ['bob', { fingerprint: fpA, expires: '2099-01-31' }, 400, /OpenSSH 8\.2/, SSH_FIXTURE({ sshver: 'OpenSSH_8.1p1' })],
      ['bob', { fingerprint: fpA, from: ['203.0.113.0/24'] }, 400, /last key/, { ...SSH_FIXTURE(), sshd: 'passwordauthentication no', keys: ['', '@@keys bob', KEY_A].join('\n') }],
    ]) {
      fixture = fx || SSH_FIXTURE();
      r = await put(name, body);
      assert.strictEqual(r.status, code, `${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.body)}`);
      assert.match(r.body.error, re);
    }
    // DockGate's own key: no source or end date (it would lock DockGate out); no forwarding is fine
    const { generateKey } = require('../../server/security/service');
    const gen = generateKey('srv', 'deploy');
    stmts.setServerConnection.run('deploy', gen.privatePath, 'srv');
    fixture = { ...SSH_FIXTURE(), keys: ['', '@@keys deploy', gen.pub.line, '@@keys bob', KEY_A].join('\n') };
    file = `${gen.pub.line}\n`;
    r = await put('deploy', { fingerprint: gen.pub.fingerprint, from: ['203.0.113.0/24'] });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /DockGate logs in with this key/);
    assert.strictEqual(ran.length, before);
    r = await put('deploy', { fingerprint: gen.pub.fingerprint, noForwarding: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    stmts.setServerConnection.run('deploy', null, 'srv');
  } finally { runner.read = origRead; }
});

// ---- phase 6 final review fixes
test('review7: a DSA key does not count as the last login key; 409 when the key is gone', async () => {
  const crypto = require('crypto');
  const mp = (b) => { const x = b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b; const l = Buffer.alloc(4); l.writeUInt32BE(x.length); return Buffer.concat([l, x]); };
  const st = (s) => { const b = Buffer.from(s); const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
  const dsa = `ssh-dss ${Buffer.concat([st('ssh-dss'), mp(crypto.randomBytes(128)), mp(crypto.randomBytes(20)), mp(crypto.randomBytes(128)), mp(crypto.randomBytes(128))]).toString('base64')} old`;
  const fpA = P.parsePublicKey(KEY_A).fingerprint;
  fixture = { ...SSH_FIXTURE(), sshd: 'passwordauthentication no', keys: ['', '@@keys bob', KEY_A, dsa].join('\n') };
  let r = await request(app).delete(`/api/servers/srv/users/bob/keys?fingerprint=${encodeURIComponent(fpA)}`);
  assert.strictEqual(r.status, 400, JSON.stringify(r.body)); assert.match(r.body.error, /last key/);
  r = await request(app).put('/api/servers/srv/users/bob/keys/options').send({ fingerprint: fpA, from: ['203.0.113.0/24'] });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /last key/);
  fixture = SSH_FIXTURE();
  const origRead = runner.read;
  runner.read = async (cfg, script) => (script.includes('@@') ? origRead(cfg, script) : ''); // the file no longer has the key
  try {
    r = await request(app).put('/api/servers/srv/users/bob/keys/options').send({ fingerprint: fpA, noForwarding: true });
    assert.strictEqual(r.status, 409, JSON.stringify(r.body));
  } finally { runner.read = origRead; }
  r = await request(app).put('/api/servers/srv/users/bob/keys/options').send({ fingerprint: fpA, from: ['192.168.1.10/24'] });
  assert.strictEqual(r.status, 400, 'checked before reading the server');
});

// ---- phase 7: sftp-only rule
test('sftp rule: set for bob (verified), refused for DockGate\'s own user, shown in the users list', async () => {
  fixture = SSH_FIXTURE();
  let r = await setSsh('bob', 'sftp');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(dropinOf(started.at(-1)), /^Match User bob\n {4}ForceCommand internal-sftp$/m);
  assert.match(started.at(-1).steps.find(s => /effective SSH rules/.test(s.label)).cmd, /user=bob,[^;]*; \{ echo "\$T" \| grep -qx 'forcecommand internal-sftp'/);
  r = await setSsh('deploy', 'sftp');
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /DockGate connects as this user/);
  fixture = SSH_FIXTURE({ dropin: 'PasswordAuthentication yes\nMatch User bob\n    ForceCommand internal-sftp\n    AllowTcpForwarding no\n    X11Forwarding no\n    PermitTTY no\n' });
  r = await request(app).get('/api/servers/srv/users');
  assert.strictEqual(r.body.users.find(u => u.name === 'bob').sshLogin, 'sftp');
});

test('sftp rule: the last admin cannot be limited to SFTP, and an SFTP-only admin does not count as one', async () => {
  fixture = SSH_FIXTURE({ admins: 'alice' });
  let r = await setSsh('alice', 'sftp');
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /last admin/);
  fixture = SSH_FIXTURE({ admins: 'alice,bob', dropin: 'PasswordAuthentication yes\nMatch User alice\n    ForceCommand internal-sftp\n    AllowTcpForwarding no\n    X11Forwarding no\n    PermitTTY no\n' });
  r = await request(app).put('/api/servers/srv/users/bob').send({ locked: true });
  assert.strictEqual(r.status, 400, 'alice is SFTP only - bob is the last admin'); assert.match(r.body.error, /last active sudo user/);
});

// ---- phase 7: offboard
test('offboard: runs the plan; guards; a partial failure says which steps finished', async () => {
  fixture = { ...SSH_FIXTURE(), groups: 'sudo:x:27:deploy,alice,bob\ndocker:x:998:bob\nadm:x:4:bob' };
  const off = (name, body = { confirm: true }) => request(app).post(`/api/servers/srv/users/${name}/offboard`).send(body);
  let r = await off('bob');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(ran.at(-1).steps.map(s => s.label), ['Lock bob', 'End every session of bob', 'Remove the SSH keys of bob', 'Revoke sudo', 'Leave the docker group', 'Stop bob reading logs']);
  const before = ran.length;
  assert.strictEqual((await off('bob', {})).status, 409, 'needs confirmation');
  for (const [name, re, fx] of [['root', /root/], ['deploy', /DockGate connects as this user/], ['alice', /last admin/, { ...SSH_FIXTURE({ admins: 'alice' }) }],
    ['bob', /\/etc\/sudoers/, { ...SSH_FIXTURE(), sudol: '## bob\nUser bob may run the following commands on h:\n    (ALL) ALL', sudosrc: '/etc/sudoers:25:bob ALL=(ALL) ALL\n/etc/sudoers:31:%sudo ALL=(ALL:ALL) ALL' }]]) {
    fixture = fx || SSH_FIXTURE();
    r = await off(name);
    assert.strictEqual(r.status, 400, `${name}: ${r.status} ${JSON.stringify(r.body)}`); assert.match(r.body.error, re);
  }
  assert.strictEqual(ran.length, before);
  fixture = SSH_FIXTURE();
  const orig = runner.runAndWait;
  runner.runAndWait = async (cfg, plan) => { ran.push(plan); return { status: 'error', error: 'tee: failed', steps: plan.steps.map((s, i) => ({ label: s.label, state: i < 2 ? 'done' : i === 2 ? 'failed' : 'pending' })) }; };
  try {
    r = await off('bob');
    assert.strictEqual(r.status, 400);
    assert.match(r.body.error, /Done: Lock bob, End every session of bob\. Failed: Remove the SSH keys of bob \(tee: failed\)/);
  } finally { runner.runAndWait = orig; }
});

test('honeypot page: it names the address DockGate sees for this browser, to keep it from being banned - only a public one', async () => {
  fixture = { sshdPort: '22', listen22: '', docker: '29.0.1', f2b: 'installed\nactive' };
  let r = await request(app).get('/api/servers/srv/honeypot').set('X-Forwarded-For', '185.12.64.10');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  // the test app does not trust a proxy: the socket's own address (loopback) is what DockGate sees - not suggested
  assert.strictEqual(r.body.yourIp, null);
  const appP = express(); appP.set('trust proxy', true); appP.use(express.json()); appP.use('/api/servers', require('../../server/routes/security'));
  r = await request(appP).get('/api/servers/srv/honeypot').set('X-Forwarded-For', '185.12.64.10');
  assert.strictEqual(r.body.yourIp, '185.12.64.10');
  r = await request(appP).get('/api/servers/srv/honeypot').set('X-Forwarded-For', '192.168.1.9');
  assert.strictEqual(r.body.yourIp, null, 'a private address is never banned anyway');
  r = await request(appP).get('/api/servers/srv/honeypot').set('X-Forwarded-For', '198.51.100.23');
  assert.strictEqual(r.body.yourIp, null, 'nor a documentation / reserved one');
  r = await request(appP).get('/api/servers/srv/honeypot').set('X-Forwarded-For', '::ffff:185.12.64.11');
  assert.strictEqual(r.body.yourIp, '185.12.64.11');
});

test('SSH port: a port another program listens on is refused before anything changes, and says who has it', async () => {
  started.length = 0;
  fixture = { ...SSH_FIXTURE(), portInUse: 'LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("docker-proxy",pid=812,fd=4))' };
  let r = await request(app).post('/api/servers/srv/access').send({ setting: 'sshPort', value: 8080, confirm: true });
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /8080/); assert.match(r.body.error, /docker-proxy/);
  assert.strictEqual(started.length, 0, 'no job started');
  // a free port goes on as before
  fixture = { ...SSH_FIXTURE(), portInUse: '' };
  r = await request(app).post('/api/servers/srv/access').send({ setting: 'sshPort', value: 2299, confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(started.length, 1, 'the change goes on as before');
  // sshd itself on the port (it listens on two) is no reason to refuse
  started.length = 0;
  fixture = { ...SSH_FIXTURE(), portInUse: 'LISTEN 0 128 0.0.0.0:2300 0.0.0.0:* users:(("sshd",pid=9,fd=3))' };
  r = await request(app).post('/api/servers/srv/access').send({ setting: 'sshPort', value: 2300, confirm: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
});
