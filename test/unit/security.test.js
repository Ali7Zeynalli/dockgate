// Unit tests for the server-security features (Access & SSH, Users, Firewall, host key pinning).
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = process.env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-sec-test-'));

const { test } = require('node:test');
const assert = require('node:assert');
const P = require('../../server/security/parse');
const plans = require('../../server/security/plans');
const hostkey = require('../../server/ssh-hostkey');
const { utils } = require('ssh2');

// ssh2's ed25519 generator occasionally emits a truncated public key (~1/200) - tests use valid ones only.
function validPair(comment) {
  for (;;) { const k = utils.generateKeyPairSync('ed25519', comment ? { comment } : undefined); if (!(utils.parseKey(k.public) instanceof Error)) return k; }
}
const pub = validPair('me@laptop').public;
const blobOf = () => utils.parseKey(validPair().public).getPublicSSH();

// ---------------------------------------------------------------- validation
test('security: existing user names may have uppercase, dots and a leading digit', () => {
  for (const ok of ['Ali', 'ali.zeynalli', '1user', 'deploy', 'John_Doe-2']) assert.ok(P.validExistingUsername(ok), ok);
  for (const bad of ['', '-rf', '.hidden', 'a b', 'a;rm', '$(id)', '../etc', 'a/b', 'x'.repeat(33)]) assert.ok(!P.validExistingUsername(bad), bad);
  assert.ok(!P.validUsername('Ali'), 'new names stay lowercase-only');
});

test('security: usernames - only safe Linux names, system names reserved', () => {
  for (const ok of ['deploy', 'alice', '_svc', 'a-b_c1']) assert.ok(P.validUsername(ok), ok);
  for (const bad of ['', 'Root', '1abc', 'a b', 'a;rm', '$(id)', 'x'.repeat(33), '../etc']) assert.ok(!P.validUsername(bad), bad);
  assert.throws(() => P.assertNewUsername('root'), e => e.statusCode === 400);
  assert.throws(() => P.assertNewUsername('docker'), e => e.statusCode === 400);
  assert.doesNotThrow(() => P.assertNewUsername('deploy'));
});

test('security: public keys - valid keys parse with an OpenSSH fingerprint; garbage and injection are rejected', () => {
  const k = P.parsePublicKey(pub);
  assert.equal(k.type, 'ssh-ed25519');
  assert.match(k.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  assert.equal(k.comment, 'me@laptop');
  const parsed = utils.parseKey(pub);
  assert.equal(k.fingerprint, hostkey.fingerprint(parsed.getPublicSSH()), 'same fingerprint as the host-key helper');
  assert.equal(P.parsePublicKey('ssh-ed25519 AAAA$(id) x'), null);
  assert.equal(P.parsePublicKey(pub + '\nssh-ed25519 AAAA'), null, 'one line only');
  assert.equal(P.parsePublicKey('ssh-rsa ' + Buffer.from('not a key at all, just text padding padding padding').toString('base64')), null, 'blob must start with its own type');
  const evil = P.parsePublicKey(pub.replace('me@laptop', 'x"; rm -rf / #'));
  assert.ok(evil && !/[";#/]/.test(evil.comment), 'comment is reduced to a safe charset');
  assert.ok(P.parsePublicKey('command="/bin/true" ' + pub).options, 'options-prefixed lines still parse');
});

test('security: ports, protocols and sources are validated', () => {
  assert.equal(P.assertPort('2222'), 2222);
  for (const bad of [0, 65536, '22;id', 'abc', 1.5]) assert.throws(() => P.assertPort(bad), e => e.statusCode === 400);
  assert.throws(() => P.assertProto('icmp'));
  assert.equal(P.assertSource('any'), 'any');
  assert.equal(P.assertSource('10.0.0.0/24'), '10.0.0.0/24');
  assert.throws(() => P.assertSource('1.2.3.4;id'), e => e.statusCode === 400);
});

// ---------------------------------------------------------------- sshd
test('security: sshd -T parsing and the access view', () => {
  const sec = P.sections('@@uid\n0\n@@sshdT\nport 22\nport 2222\npermitrootlogin without-password\npasswordauthentication yes\nmaxauthtries 3\nclientaliveinterval 300\nclientalivecountmax 2\nx11forwarding no\n@@dropin\n@@include\nInclude /etc/ssh/sshd_config.d/*.conf\n@@reboot\nyes\n');
  const a = P.accessState(sec);
  assert.deepEqual(a.ports, [22, 2222]);
  assert.equal(a.rootLogin, 'prohibit-password', 'without-password is normalised');
  assert.equal(a.passwordAuth, true);
  assert.equal(a.deadTimeoutMin, 10, 'ClientAlive = dead-connection detection, not an idle limit');
  assert.equal(a.idleTimeoutMin, 0, 'no ChannelTimeout -> no idle limit');
  assert.equal(a.includesDropins, true);
  assert.equal(a.rebootRequired, true);
  assert.equal(a.isRoot, true);
});

test('security: the sshd drop-in round-trips and rejects bad values', () => {
  const conf = P.buildAccessConf({ rootLogin: 'no', passwordAuth: false, ports: [2222], maxAuthTries: 3, clientAliveInterval: 300, x11: false });
  assert.match(conf, /^PermitRootLogin no$/m);
  assert.match(conf, /^PasswordAuthentication no$/m);
  assert.match(conf, /^KbdInteractiveAuthentication no$/m, 'keyboard-interactive is turned off together with passwords');
  assert.match(conf, /^Port 2222$/m);
  const back = P.parseAccessConf(conf);
  assert.equal(back.rootLogin, 'no');
  assert.equal(back.passwordAuth, false);
  assert.deepEqual(back.ports, [2222]);
  assert.throws(() => P.buildAccessConf({ rootLogin: 'maybe' }), e => e.statusCode === 400);
  assert.throws(() => P.buildAccessConf({ maxAuthTries: 99 }), e => e.statusCode === 400);
});

// ---------------------------------------------------------------- users
test('security: users view - human accounts, sudo/docker/locked, keys; service accounts hidden', () => {
  const today = 20000;
  const out = [
    '@@passwd', 'root:x:0:0:root:/root:/bin/bash', 'ubuntu:x:1000:1000::/home/ubuntu:/bin/bash', 'deploy:x:1001:1001::/home/deploy:/bin/bash', 'old:x:1002:1002::/home/old:/bin/bash', 'nixbld1:x:30001:30000::/var/empty:/sbin/nologin', 'www-data:x:33:33::/var/www:/usr/sbin/nologin',
    '@@groups', 'sudo:x:27:ubuntu', 'docker:x:996:deploy',
    '@@sudoersd', '90-dockgate-deploy', 'README',
    '@@shadow', 'root:$:', 'ubuntu:!:', 'deploy:!:', 'old:$:1',
    '@@lastlog', 'deploy          pts/0    1.2.3.4          Fri Nov  7 01:00:00 +0000 2026', 'ubuntu                                     **Never logged in**',
    '@@sshd', 'passwordauthentication yes', 'permitrootlogin yes',
    '@@keys deploy', pub,
  ].join('\n');
  const st = P.usersState(P.sections(out), today);
  const names = st.users.map(u => u.name);
  assert.deepEqual(names, ['root', 'ubuntu', 'deploy', 'old'], 'uid 0 and 1000-59999 only; nologin service accounts hidden');
  const by = Object.fromEntries(st.users.map(u => [u.name, u]));
  assert.equal(by.ubuntu.sudo, true, 'sudo group');
  assert.equal(by.deploy.sudo, true, 'DockGate sudoers file');
  assert.equal(by.deploy.docker, true);
  assert.equal(by.deploy.keys.length, 1);
  assert.equal(by.old.locked, true, 'expired account = locked');
  assert.equal(by.root.passwordLogin, true, 'root has a password and PermitRootLogin yes');
  assert.equal(by.ubuntu.passwordLogin, false, 'no usable password hash');
  assert.match(by.deploy.lastLogin, /Nov/);
  assert.equal(by.ubuntu.lastLogin, null);
  // No `sudo -l` output (sudo missing or unreadable): the group / DockGate-file rule, no mode.
  assert.equal(by.ubuntu.sudoMode, null);
  assert.deepEqual(by.ubuntu.sudoSources, [{ kind: 'group', group: 'sudo' }]);
  assert.deepEqual(by.deploy.sudoSources, [{ kind: 'dockgate' }]);
});

test('security: sudo comes from sudo -l, cloud-init and %group lines count', () => {
  const out = [
    '@@passwd', 'root:x:0:0:root:/root:/bin/bash', 'ubuntu:x:1000:1000::/home/ubuntu:/bin/bash', 'dev:x:1001:1001::/home/dev:/bin/bash',
    'alice:x:1002:1002::/home/alice:/bin/bash', 'deploy:x:1003:1003::/home/deploy:/bin/bash', 'lim:x:1004:1004::/home/lim:/bin/bash',
    '@@groups', 'sudo:x:27:', 'devops:x:1500:dev', 'docker:x:996:deploy',
    '@@sudoersd', '90-cloud-init-users', '90-dockgate-deploy', '50-lim',
    '@@sudol',
    '## root', 'User root may run the following commands on h:', '    (ALL : ALL) ALL',
    '## ubuntu', 'Matching Defaults entries for ubuntu on h:', '    env_reset, mail_badpass', '', 'User ubuntu may run the following commands on h:', '    (ALL) NOPASSWD: ALL',
    '## dev', 'User dev may run the following commands on h:', '    (ALL : ALL) ALL',
    '## alice', 'User alice is not allowed to run sudo on h.',
    '## deploy', 'User deploy may run the following commands on h:', '    (ALL) NOPASSWD: ALL',
    '## lim', 'User lim may run the following commands on h:', '    (root) NOPASSWD: /usr/bin/docker, /usr/bin/systemctl restart *',
    '@@sudosrc',
    '/etc/sudoers:9:Defaults\tenv_reset', '/etc/sudoers:20:root\tALL=(ALL:ALL) ALL', '/etc/sudoers:30:%devops ALL=(ALL) ALL',
    '/etc/sudoers:31:%sudo\tALL=(ALL:ALL) ALL', '/etc/sudoers:40:@includedir /etc/sudoers.d',
    '/etc/sudoers.d/90-cloud-init-users:2:ubuntu ALL=(ALL) NOPASSWD:ALL', '/etc/sudoers.d/90-dockgate-deploy:2:deploy ALL=(ALL) NOPASSWD:ALL',
    '/etc/sudoers.d/50-lim:1:lim ALL=(root) NOPASSWD: /usr/bin/docker',
    '@@sshd', 'passwordauthentication no',
  ].join('\n');
  const by = Object.fromEntries(P.usersState(P.sections(out), 20000).users.map(u => [u.name, u]));
  assert.equal(by.ubuntu.sudo, true, 'not in a sudo group, but sudo -l allows it');
  assert.equal(by.ubuntu.sudoMode, 'nopasswd');
  assert.deepEqual(by.ubuntu.sudoSources, [{ kind: 'file', path: '/etc/sudoers.d/90-cloud-init-users' }]);
  assert.equal(by.dev.sudo, true);
  assert.equal(by.dev.sudoMode, 'password');
  assert.deepEqual(by.dev.sudoSources, [{ kind: 'group', group: 'devops' }]);
  assert.equal(by.alice.sudo, false);
  assert.equal(by.alice.sudoMode, null);
  assert.deepEqual(by.alice.sudoSources, []);
  assert.equal(by.deploy.sudoMode, 'nopasswd');
  assert.deepEqual(by.deploy.sudoSources, [{ kind: 'dockgate' }]);
  assert.equal(by.lim.sudo, true);
  assert.equal(by.lim.sudoMode, 'limited');
  assert.deepEqual(by.lim.sudoSources, [{ kind: 'file', path: '/etc/sudoers.d/50-lim' }]);
  assert.deepEqual(by.root.sudoSources, [{ kind: 'sudoers', path: '/etc/sudoers' }]);
});

test('security: the read script asks sudo -l per user and lists sudoers lines', () => {
  assert.match(plans.READ_USERS, /echo @@sudol;.*sudo -l -U "\$u"/);
  assert.match(plans.READ_USERS, /echo @@sudosrc;.*grep -HnE .* \/etc\/sudoers \/etc\/sudoers\.d\/\*/);
  assert.match(plans.READ_USERS, /echo @@groups; getent group(;|$)/, 'every group, so %group lines can be matched');
});

test('security: removing a key keeps every other line', () => {
  const other = validPair('other').public;
  const fp = P.parsePublicKey(pub).fingerprint;
  const { content, removed } = P.removeAuthorizedKey(`# my keys\n${pub}\n${other}\n`, fp);
  assert.equal(removed, 1);
  assert.match(content, /# my keys/);
  assert.ok(content.includes(other));
  assert.ok(!content.includes(pub));
});

// ---------------------------------------------------------------- firewall
const UFW = `Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere
[ 2] 80/tcp                     ALLOW IN    Anywhere
[ 3] 80/tcp                     ALLOW FWD   Anywhere
[ 4] 8080/tcp                   ALLOW IN    198.51.100.24
[ 5] 22/tcp (v6)                ALLOW IN    Anywhere (v6)
`;

test('security: ufw status numbered parsing (IN / FWD / v6 / restricted source)', () => {
  const u = P.parseUfwNumbered(UFW);
  assert.equal(u.active, true);
  assert.equal(u.rules.length, 5);
  assert.deepEqual(u.rules[2], { n: 3, to: '80/tcp', action: 'ALLOW', dir: 'FWD', from: 'Anywhere', v6: false, note: '', attrs: '' });
  assert.equal(u.rules[4].v6, true);
  assert.equal(u.rules[3].from, '198.51.100.24');
  assert.equal(P.parseUfwNumbered('Status: inactive').active, false);
});

test('security: listening ports - docker bypass vs isolation, loopback, restricted, ssh', () => {
  const listeners = P.parseSs([
    'tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))',
    'tcp LISTEN 0 4096 0.0.0.0:5432 0.0.0.0:* users:(("docker-proxy",pid=2,fd=4))',
    'tcp LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("node",pid=3,fd=5))',
    'tcp LISTEN 0 4096 127.0.0.1:9100 0.0.0.0:* users:(("node_exporter",pid=4,fd=6))',
  ].join('\n'));
  const dockerPorts = P.parseDockerPorts('db|0.0.0.0:5432->5432/tcp, :::5432->5432/tcp\nweb|0.0.0.0:8081->80/tcp\nlocal|127.0.0.1:6379->6379/tcp');
  assert.deepEqual(dockerPorts.find(d => d.container === 'web'), { container: 'web', hostIp: '0.0.0.0', hostPort: 8081, containerPort: 80, proto: 'tcp' });
  const ufw = P.parseUfwNumbered(UFW);
  const off = P.computePorts({ listeners, dockerPorts, ufw, isolation: false, sshPort: 22 });
  const row = (rows, port) => rows.find(r => r.port === port);
  assert.equal(row(off, 5432).exposure, 'bypass', 'without isolation a container port skips UFW');
  assert.equal(row(off, 6379).exposure, 'local');
  assert.equal(row(off, 9100).exposure, 'local');
  assert.equal(row(off, 22).isSsh, true);
  assert.equal(row(off, 8080).exposure, 'restricted');
  assert.equal(row(off, 8080).restrictedTo, '198.51.100.24');
  const on = P.computePorts({ listeners, dockerPorts, ufw, isolation: true, sshPort: 22 });
  assert.equal(row(on, 5432).exposure, 'internal', 'isolated container port without a route rule');
  assert.equal(row(on, 8081).exposure, 'public', 'route allow on the CONTAINER port (80) opens host port 8081');
  const inactive = P.computePorts({ listeners, dockerPorts, ufw: { active: false, rules: [] }, isolation: false, sshPort: 22 });
  assert.equal(row(inactive, 8080).exposure, 'public');
});

test('security: rule numbers to delete are matched and returned highest first', () => {
  const ufw = P.parseUfwNumbered(UFW);
  assert.deepEqual(P.ruleNumbersFor(ufw.rules, { port: 22, proto: 'tcp', dir: 'IN' }), [5, 1]);
  assert.deepEqual(P.ruleNumbersFor(ufw.rules, { port: 80, proto: 'tcp', dir: 'FWD' }), [3]);
});

// ---------------------------------------------------------------- plans
test('plans: user content travels base64-encoded, never as raw text in the command', () => {
  const k = P.parsePublicKey(pub);
  const plan = plans.deployUserPlan({ username: 'deploy', keys: [k], test: { username: 'deploy', keyPath: '/x' } });
  const all = plan.steps.filter(s => s.cmd).map(s => s.cmd).join('\n');
  assert.ok(!all.includes('me@laptop'), 'the key line is base64-encoded');
  assert.ok(all.includes('visudo -cf /etc/sudoers.d/90-dockgate-deploy'), 'sudoers validated');
  assert.ok(plan.steps[plan.steps.length - 1].test, 'last step proves a NEW login');
});

test('plans: access change = validate -> arm rollback -> apply -> test new login -> commit', () => {
  const plan = plans.accessPlan({ id: 'abc', content: 'PasswordAuthentication no\n', test: { username: 'deploy' } });
  const labels = plan.steps.map(s => s.label);
  assert.match(labels[0], /validate/i);
  assert.match(labels[1], /rollback/i);
  assert.match(labels[2], /reload/i);
  assert.ok(plan.steps[3].test && plan.steps[3].rollbackOnFail);
  assert.match(labels[4], /Keep/);
  assert.match(plan.steps[0].cmd, /sshd -t/);
  assert.match(plan.rollback, /rollback-abc\.sh/);
});

test('plans: port change opens the new port first and closes the old one only after the test', () => {
  const plan = plans.accessPlan({ id: 'p1', content: 'Port 2222\n', test: { username: 'deploy', port: 2222 }, portChange: { from: 22, to: 2222 } });
  const i = (re) => plan.steps.findIndex(s => re.test(s.label));
  assert.ok(i(/^Open 2222/) < i(/NEW SSH/));
  assert.ok(i(/NEW SSH/) < i(/Close the old port 22/));
  assert.match(plan.steps[0].cmd, /semanage port/, 'SELinux handled');
});

test('plans: Docker isolation block = DOCKER-USER rules + ufw-user-forward; keep-public uses route allow', () => {
  const plan = plans.isolationPlan({ id: 'i1', enable: true, keepPublic: [{ port: 80, proto: 'tcp' }], test: { username: 'deploy' } });
  assert.match(plans.DOCKER_BLOCK, /-A DOCKER-USER -j ufw-user-forward/);
  assert.match(plans.DOCKER_BLOCK, /BEGIN DOCKGATE-DOCKER[\s\S]*COMMIT[\s\S]*END DOCKGATE-DOCKER/);
  assert.ok(plan.steps.some(s => /ufw route allow proto tcp from any to any port 80/.test(s.cmd || '')));
  assert.ok(plan.steps.some(s => s.test && s.rollbackOnFail));
});

test('plans: Docker isolation covers IPv6 (after6.rules) when UFW manages it, and rollback restores both files', () => {
  assert.match(plans.DOCKER_BLOCK6, /-A DOCKER-USER -j ufw6-user-forward/);
  assert.match(plans.DOCKER_BLOCK6, /fc00::\/7/);
  assert.doesNotMatch(plans.DOCKER_BLOCK6, /\b10\.0\.0\.0|192\.168/, 'no IPv4 ranges in the v6 table');
  const on = plans.isolationPlan({ id: 'i6', enable: true, keepPublic: [], test: { username: 'deploy' } });
  const all = on.steps.map(s => s.cmd || '').join('\n');
  assert.match(all, /if \{\{S\}\}test -f \/etc\/ufw\/after6\.rules; then/, 'v6 step is guarded by file existence');
  assert.match(all, /tee -a \/etc\/ufw\/after6\.rules/);
  assert.match(all, /cp -p \/etc\/ufw\/after6\.rules \/etc\/ufw\/after6\.rules\.dockgate-prev/);
  const decoded = all.match(/echo ([A-Za-z0-9+/=]{20,}) \| base64 -d/g).map(m => Buffer.from(m.split(' ')[1], 'base64').toString()).join('\n');
  assert.match(decoded, /mv -f \/etc\/ufw\/after6\.rules\.dockgate-prev \/etc\/ufw\/after6\.rules/, 'rollback restores after6.rules');
  assert.match(decoded, /mv -f \/etc\/ufw\/after\.rules\.dockgate-prev \/etc\/ufw\/after\.rules/, 'rollback restores after.rules');
  const off = plans.isolationPlan({ id: 'i7', enable: false, keepPublic: [], test: { username: 'deploy' } });
  assert.ok(off.steps.some(s => /after6\.rules/.test(s.cmd || '') && /sed -i/.test(s.cmd)), 'turning off strips the v6 block too');
});

// ---------------------------------------------------------------- host keys
test('ssh-hostkey: fingerprints, strict verifier and known_hosts line', () => {
  const blob = blobOf();
  const fp = hostkey.fingerprint(blob);
  assert.match(fp, /^SHA256:/);
  assert.equal(hostkey.keyType(blob), 'ssh-ed25519');
  assert.equal(hostkey.keyTypeLabel('ssh-ed25519'), 'ED25519');
  assert.equal(hostkey.strictVerifier(fp)(blob), true);
  assert.equal(hostkey.strictVerifier('SHA256:other')(blob), false);
  assert.equal(hostkey.strictVerifier(null)(blob), true, 'nothing pinned yet -> accept');
  assert.equal(hostkey.knownHostsLine({ host: 'h', port: 22, host_key_blob: blob.toString('base64') }), `h ssh-ed25519 ${blob.toString('base64')}`);
  assert.match(hostkey.knownHostsLine({ host: 'h', port: 2222, host_key_blob: blob.toString('base64') }), /^\[h\]:2222 /);
  assert.ok(hostkey.isHostKeyError(new Error('Host denied (verification failed)')));
  assert.ok(!hostkey.isHostKeyError(new Error('Handshake failed: signature verification failed')));
});

test('ssh-hostkey: main-process verifier pins on first use, then refuses a different key', () => {
  const { stmts } = require('../../server/db');
  stmts.insertServer.run('pin-test', 'ssh', 'h', 22, 'u', null, null, null, '', null, 1);
  const a = blobOf();
  const b = blobOf();
  const verify = hostkey.verifierFor({ id: 'pin-test' });
  assert.equal(verify(a), true, 'first key is pinned');
  assert.equal(stmts.getServer.get('pin-test').host_key, hostkey.fingerprint(a));
  assert.equal(verify(a), true, 'same key again');
  assert.equal(verify(b), false, 'different key refused');
  stmts.clearServerHostKey.run('pin-test');
  assert.equal(verify(b), true, 're-trust -> the new key is pinned');
});

test('security: a truncated ed25519 public key (ssh2 generator bug) is rejected', () => {
  const good = P.parsePublicKey(pub);
  const blob = Buffer.from(good.b64, 'base64');
  const truncated = Buffer.concat([blob.slice(0, 15), Buffer.from([0, 0, 0, 31]), blob.slice(20, 51)]);
  assert.equal(P.parsePublicKey('ssh-ed25519 ' + truncated.toString('base64')), null);
});

test('security: generateKey only returns pairs whose public key really matches the private key', () => {
  const svc = require('../../server/security/service');
  for (let i = 0; i < 50; i++) {
    const g = svc.generateKey('unit', 'u');
    const priv = utils.parseKey(require('node:fs').readFileSync(g.abs, 'utf8'));
    assert.equal(priv.getPublicSSH().toString('base64'), g.pub.b64);
    svc.removeKeyFile(g.privatePath);
  }
});

test('security: hardening drop-in - grace time, empty passwords, real idle limit (ChannelTimeout)', () => {
  const conf = P.buildAccessConf({ maxAuthTries: 3, loginGraceTime: 30, permitEmptyPasswords: false, clientAliveInterval: 300, clientAliveCountMax: 2, idleTimeoutMin: 15, x11: false });
  assert.match(conf, /^LoginGraceTime 30$/m);
  assert.match(conf, /^PermitEmptyPasswords no$/m);
  assert.match(conf, /^ChannelTimeout session=15m$/m);
  assert.match(conf, /^UnusedConnectionTimeout 15m$/m);
  assert.equal(P.parseAccessConf(conf).idleTimeoutMin, 15);
  const st = P.accessState(P.sections('@@sshdT\nport 22\nchanneltimeout session=15m\n@@sshver\nOpenSSH_9.6p1 Ubuntu\n@@legacy\nMaxAuthTries 4\n@@dropin\nX11Forwarding no\n'));
  assert.equal(st.idleTimeoutMin, 15);
  assert.equal(st.supportsIdleTimeout, true);
  assert.equal(st.dropin.maxAuthTries, 4, 'values from the old 99-dockgate.conf are carried over');
  assert.equal(st.legacyFile, true);
  assert.equal(P.accessState(P.sections('@@sshver\nOpenSSH_8.9p1\n')).supportsIdleTimeout, false);
});

test('time sync: host validation and chrony.conf parsing', () => {
  for (const ok of ['pool.ntp.org', 'time.cloudflare.com', '192.0.2.1', 'ntp1']) assert.ok(P.validHost(ok), ok);
  for (const bad of ['', 'a b', 'x;rm', 'bad..host', '-x.org', '10.0.0.0/8', 'a'.repeat(254)]) assert.ok(!P.validHost(bad), bad);
  const c = P.parseChronyConf('#dockgate# pool ntp.ubuntu.com iburst\n# BEGIN DOCKGATE-NTP\npool pool.ntp.org iburst\nserver 192.0.2.1 iburst\n# END DOCKGATE-NTP\n');
  assert.deepEqual(c.servers, [{ type: 'pool', host: 'pool.ntp.org' }, { type: 'server', host: '192.0.2.1' }]);
  assert.equal(c.managed, true);
  assert.equal(P.parseChronyConf('pool ntp.ubuntu.com iburst').managed, false);
});

test('plans: NTP change = backup -> write -> validate (chronyd -p) -> restart, restore on failure', () => {
  const plan = plans.ntpPlan({ servers: [{ type: 'pool', host: 'pool.ntp.org' }] });
  const labels = plan.steps.map(s => s.label);
  assert.match(labels[0], /Back up/);
  assert.match(plan.steps[2].cmd, /chronyd -p -f \$C/);
  assert.match(plan.steps[2].cmd, /dockgate-prev/, 'restores the backup when chrony rejects the file');
  assert.ok(!plan.steps[1].cmd.includes('pool.ntp.org'), 'the new lines travel base64-encoded');
  assert.match(plans.ntpPlan({ servers: [] }).steps[1].cmd, /s\/\^#dockgate# \/\//, 'defaults: the distro lines are uncommented');
});

test('plans: switching UFW on allows SSH first, tests a new login, rolls back with ufw disable', () => {
  const plan = plans.ufwEnablePlan({ id: 'u1', sshPorts: [2222, 22], webPorts: [80, 443], test: { username: 'deploy' } });
  const i = (re) => plan.steps.findIndex(s => re.test(s.label));
  assert.ok(i(/^Allow 2222\/tcp, 22\/tcp, 80\/tcp, 443\/tcp/) >= 0);
  assert.ok(i(/^Allow/) < i(/Switch the firewall on/));
  assert.ok(i(/Switch the firewall on/) < i(/NEW SSH/));
  assert.ok(plan.steps[i(/NEW SSH/)].rollbackOnFail);
  const armed = Buffer.from(/echo (\S+) \| base64 -d/.exec(plan.steps[i(/^Arm/)].cmd)[1], 'base64').toString();
  assert.match(armed, /ufw --force disable/, 'the server-side rollback script switches UFW off');
  assert.throws(() => plans.ufwEnablePlan({ id: 'u2', sshPorts: ['22;id'], webPorts: [], test: {} }), e => e.statusCode === 400);
});

// ---------------------------------------------------------------- firewalld
const FWD_LIST = `public (active)
  target: default
  interfaces: eth0
  sources: 
  services: dhcpv6-client ssh
  ports: 8080/tcp 9000-9010/udp
  forward-ports: 
  rich rules: 
\trule family="ipv4" source address="203.0.113.5" port port="5432" protocol="tcp" accept
\trule port port="3306" protocol="tcp" reject`;
const FWD_SVC = 'dhcpv6-client 546/udp\nssh 22/tcp';

test('firewalld: --list-all -> zone + UFW-shaped rules (deny first, services resolved to ports)', () => {
  const f = P.parseFirewalld(FWD_LIST, FWD_SVC);
  assert.equal(f.zone, 'public');
  assert.equal(f.active, true);
  assert.deepEqual(f.rules.map(r => `${r.n} ${r.to} ${r.action} ${r.from} ${r.kind}`), [
    '1 3306/tcp DENY Anywhere rich',
    '2 546/udp ALLOW Anywhere service',
    '3 22/tcp ALLOW Anywhere service',
    '4 8080/tcp ALLOW Anywhere port',
    '5 9000-9010/udp ALLOW Anywhere port',
    '6 5432/tcp ALLOW 203.0.113.5 rich',
  ]);
  assert.equal(f.rules[2].key, 'ssh');
  assert.match(f.rules[5].key, /^rule family="ipv4" source address="203\.0\.113\.5"/);
  assert.equal(P.parseFirewalld('', '').active, false);
});

test('firewall: port ranges count as open, but only single-port rules are deleted by "Close"', () => {
  assert.deepEqual(P.ruleTarget('9000:9010/tcp'), { port: 9000, portEnd: 9010, proto: 'tcp' });
  assert.deepEqual(P.ruleTarget('9000-9010/udp'), { port: 9000, portEnd: 9010, proto: 'udp' });
  assert.ok(P.targetCovers(P.ruleTarget('9000-9010/udp'), 9005, 'udp', false));
  assert.ok(!P.targetCovers(P.ruleTarget('9000-9010/udp'), 9005, 'udp', true));
  assert.ok(!P.targetCovers(P.ruleTarget('9000-9010/udp'), 9005, 'tcp', false));
  const ufw = P.parseUfwNumbered('Status: active\n[ 1] 9000:9010/tcp              ALLOW IN    Anywhere\n');
  assert.deepEqual(P.ruleNumbersFor(ufw.rules, { port: 9005, proto: 'tcp', dir: 'IN' }), []);
});

test('firewalld: exposure - services/ports/rich rules, container ports always bypass', () => {
  const f = P.parseFirewalld(FWD_LIST, FWD_SVC);
  const listeners = [
    { port: 22, proto: 'tcp', bind: '0.0.0.0', process: 'sshd' },
    { port: 5432, proto: 'tcp', bind: '0.0.0.0', process: 'postgres' },
    { port: 9005, proto: 'udp', bind: '0.0.0.0', process: 'app' },
    { port: 6379, proto: 'tcp', bind: '0.0.0.0', process: 'redis' },
  ];
  const dockerPorts = [{ hostIp: '0.0.0.0', hostPort: 8081, containerPort: 80, proto: 'tcp', container: 'web' }];
  const rows = P.computePorts({ listeners, dockerPorts, ufw: f, isolation: false, sshPort: 22 });
  const by = (p) => rows.find(r => r.port === p);
  assert.equal(by(22).exposure, 'public');
  assert.equal(by(5432).exposure, 'restricted');
  assert.equal(by(5432).restrictedTo, '203.0.113.5');
  assert.equal(by(9005).exposure, 'public', 'inside a range');
  assert.equal(by(6379).exposure, 'internal');
  assert.equal(by(8081).exposure, 'bypass');
});

test('firewalld: commands - permanent + reload, rich rules for sources/deny, quoted removal', () => {
  assert.equal(plans.fwdAddCmd({ zone: 'public', port: 8443, proto: 'tcp', from: 'any', action: 'allow' }),
    '{{S}}firewall-cmd --permanent --zone=public --add-port=8443/tcp >/dev/null && {{S}}firewall-cmd --reload >/dev/null');
  assert.match(plans.fwdAddCmd({ zone: 'public', port: 5432, proto: 'tcp', from: '10.0.0.0/24', action: 'allow' }),
    /--add-rich-rule='rule family="ipv4" source address="10\.0\.0\.0\/24" port port="5432" protocol="tcp" accept'/);
  assert.match(plans.fwdAddCmd({ zone: 'public', port: 25, proto: 'tcp', from: 'any', action: 'deny' }),
    /--add-rich-rule='rule port port="25" protocol="tcp" reject'/);
  assert.match(plans.fwdRichRule({ port: 80, proto: 'tcp', from: '2001:db8::/32', action: 'allow' }), /family="ipv6"/);
  assert.throws(() => plans.fwdAddCmd({ zone: 'pub;rm', port: 80, proto: 'tcp', from: 'any', action: 'allow' }), /zone/);
  assert.throws(() => plans.fwdAddCmd({ zone: 'public', port: 80, proto: 'tcp', from: '1.2.3.4;id', action: 'allow' }));
  const f = P.parseFirewalld(FWD_LIST, FWD_SVC);
  const rm = plans.fwdRemoveCmd('public', [f.rules[5], f.rules[2], f.rules[2]]);
  assert.match(rm, /--remove-rich-rule='rule family="ipv4" source address="203\.0\.113\.5" port port="5432" protocol="tcp" accept'/);
  assert.equal((rm.match(/--remove-service=ssh/g) || []).length, 1, 'one removal per service');
  assert.match(rm, /firewall-cmd --reload/);
  assert.throws(() => plans.fwdRemoveCmd('public', [{ kind: 'rich', key: "rule accept'\n; id" }]), /rich rule/);
  assert.equal(plans.fwdRemoveCmd('public', []), 'true');
});

// ---------------------------------------------------------------- services without systemd
test('services: without systemd, state comes from a probe (or "unknown") and actions use `service`', () => {
  const catalog = require('../../server/provision/catalog');
  const ssh = catalog.serviceFor('ssh-hardening', 'ubuntu');
  assert.match(ssh.verbs.status, /^if \[ -d \/run\/systemd\/system \]; then systemctl is-active ssh .*else \{ pgrep -x sshd; \}/);
  assert.match(ssh.verbs.restart, /else command -v service .*sudo service ssh reload/);
  assert.match(ssh.verbs.enable, /else \{ echo "This server does not run systemd/);
  assert.match(ssh.verbs.enabled, /else echo unknown; fi$/);
  const au = catalog.serviceFor('unattended-upgrades', 'ubuntu');
  assert.match(au.verbs.status, /else echo unknown; fi$/, 'no probe -> unknown, not "inactive"');
  assert.match(au.verbs.start, /sudo service apt-daily-upgrade start/, '.timer suffix dropped for `service`');
  const alpine = catalog.serviceFor('docker', 'alpine');
  assert.equal(alpine.verbs.status, 'rc-service docker status >/dev/null 2>&1 && echo active || echo inactive', 'openrc unchanged');
});

test('plans: dnf-automatic - validated choices, backup + restore, timer follows the switch', () => {
  const on = plans.dnfAutomaticPlan({ enabled: true, upgradeType: 'security', reboot: 'when-needed' });
  const all = on.steps.map(s => s.cmd).join('\n');
  assert.match(all, /cp -p \/etc\/dnf\/automatic\.conf \/etc\/dnf\/automatic\.conf\.dockgate-prev/);
  assert.match(all, /apply_updates = yes/);
  assert.match(all, /upgrade_type = security/);
  assert.match(all, /reboot = when-needed/);
  assert.match(all, /systemctl enable --now dnf-automatic\.timer/);
  const off = plans.dnfAutomaticPlan({ enabled: false, upgradeType: 'default', reboot: 'never' });
  assert.match(off.steps.map(s => s.cmd).join('\n'), /apply_updates = no[\s\S]*systemctl disable --now dnf-automatic\.timer/);
  assert.throws(() => plans.dnfAutomaticPlan({ enabled: true, upgradeType: 'all; rm', reboot: 'never' }), /upgradeType/);
  assert.throws(() => plans.dnfAutomaticPlan({ enabled: true, upgradeType: 'default', reboot: 'always' }), /reboot/);
});

test('isolation: kept ports live in the block itself; off and rollback take DockGate\'s live rules out; a probe guards the sites', () => {
  const keep = [{ port: 443, proto: 'tcp' }, { port: 443, proto: 'udp' }];
  const block = plans.dockerBlock(keep);
  assert.match(block, /-A DOCKER-USER -j ufw-user-forward\n-A DOCKER-USER -p tcp -m tcp --dport 443 -m comment --comment dockgate-keep -j RETURN\n-A DOCKER-USER -p udp -m udp --dport 443 -m comment --comment dockgate-keep -j RETURN\n/);
  assert.match(plans.dockerBlock6(keep), /ufw6-user-forward\n-A DOCKER-USER -p tcp -m tcp --dport 443/);
  assert.equal(plans.DOCKER_BLOCK, plans.dockerBlock([]));
  const on = plans.isolationPlan({ id: 'k1', enable: true, keepPublic: keep, test: { username: 'deploy' }, probe: { host: '203.0.113.5', ports: [443] } });
  const added = on.steps.find(s => /Add the DOCKER-USER rules/.test(s.label)).cmd;
  const written = [...added.matchAll(/echo ([A-Za-z0-9+/=]{40,}) \| base64 -d/g)].map(m => Buffer.from(m[1], 'base64').toString());
  assert.ok(written.some(w => /--dport 443 -m comment --comment dockgate-keep -j RETURN/.test(w)));
  const check = on.steps.find(s => /open in the live firewall/.test(s.label));
  assert.ok(check.rollbackOnFail); assert.match(check.cmd, /--dport 443 \.\*dockgate-keep/);
  const probe = on.steps.find(s => s.probe);
  assert.ok(probe.rollbackOnFail); assert.deepEqual(probe.probe, { host: '203.0.113.5', ports: [443] });
  assert.ok(on.steps.indexOf(probe) < on.steps.findIndex(s => s.test), 'the sites are checked before the change is kept');
  const off = plans.isolationPlan({ id: 'k2', enable: false, keepPublic: [], test: { username: 'deploy' } });
  assert.match(off.steps.find(s => /Reload UFW/.test(s.label)).cmd, /-S DOCKER-USER \| grep -E .*sed 's\/\^-A \/-D \/'/);
  const armed = on.steps.find(s => /rollback/.test(s.label)).cmd;
  const script = [...armed.matchAll(/echo ([A-Za-z0-9+/=]{40,}) \| base64 -d/g)].map(m => Buffer.from(m[1], 'base64').toString()).join('\n');
  assert.match(script, /iptables -S DOCKER-USER \| grep -E/, 'the automatic rollback takes the live rules out too');
  assert.match(plans.ourLiveRules(''), /dockgate-keep/);
  assert.doesNotMatch(plans.ourLiveRules(''), /f2b/, 'fail2ban rules stay');
});

test('security: revoking sudo comments out only this user\'s line in a sudoers.d file', () => {
  const plan = plans.setPermsPlan({ username: 'ubuntu', sudo: false, sources: [{ kind: 'file', path: '/etc/sudoers.d/90-cloud-init-users' }] });
  const cmd = plan.steps.map(s => s.cmd).join('\n');
  assert.match(cmd, /cp -p \/etc\/sudoers\.d\/90-cloud-init-users \/etc\/sudoers\.d\/90-cloud-init-users\.dockgate-bak/, 'backup first');
  assert.match(cmd, /sed -i -E 's\/\^\(\[\[:space:\]\]\*ubuntu\[\[:space:\]\]\)\/# disabled by DockGate: \\1\/' \/etc\/sudoers\.d\/90-cloud-init-users/, 'only lines that start with the user');
  assert.match(cmd, /visudo -c/);
  assert.match(cmd, /mv \/etc\/sudoers\.d\/90-cloud-init-users\.dockgate-bak \/etc\/sudoers\.d\/90-cloud-init-users/, 'restored when visudo fails');
  assert.match(cmd, /sudo -l -U ubuntu/, 'checked afterwards');
  const dotted = plans.setPermsPlan({ username: 'ali.z', sudo: false, sources: [{ kind: 'file', path: '/etc/sudoers.d/50-ali' }] }).steps.map(s => s.cmd).join('\n');
  assert.match(dotted, /ali\\\.z\[\[:space:\]\]/, 'a dot in the name is matched literally');
  // A group source removes the user from that group (any group, not only sudo/wheel/admin).
  const grp = plans.setPermsPlan({ username: 'dev', sudo: false, sources: [{ kind: 'group', group: 'devops' }] }).steps.map(s => s.cmd).join('\n');
  assert.match(grp, /gpasswd -d dev devops/);
  // A path read from the server goes into a shell command only when it is a plain sudoers.d file name.
  assert.throws(() => plans.setPermsPlan({ username: 'u', sudo: false, sources: [{ kind: 'file', path: '/etc/sudoers.d/x;rm -rf /' }] }), e => e.statusCode === 400);
  assert.throws(() => plans.setPermsPlan({ username: 'u', sudo: false, sources: [{ kind: 'group', group: 'a b' }] }), e => e.statusCode === 400);
});

test('security: a UID 500 login account with a key is a user, a UID 998 service account is not', () => {
  const out = [
    '@@passwd', 'root:x:0:0:root:/root:/bin/bash', 'olduser:x:500:500::/home/olduser:/bin/bash', 'pwonly:x:501:501::/home/pwonly:/bin/sh',
    'nokey:x:502:502::/home/nokey:/bin/bash', 'systemd-coredump:x:998:998::/:/usr/sbin/nologin', 'ubuntu:x:1000:1000::/home/ubuntu:/bin/bash',
    '@@logindefs', 'UID_MIN\t\t\t 1000',
    '@@shadow', 'root:$:', 'olduser:!:', 'pwonly:$:', 'nokey:!:', 'systemd-coredump:!:', 'ubuntu:!:',
    '@@keys olduser', pub,
  ].join('\n');
  const names = P.usersState(P.sections(out), 20000).users.map(u => u.name);
  assert.deepEqual(names, ['root', 'olduser', 'pwonly', 'ubuntu'], 'below UID_MIN only with a login shell and a password or a key');
  // UID_MIN lower than 1000 (older systems): a 500 account without key or password counts as a user too.
  const low = out.replace('UID_MIN\t\t\t 1000', 'UID_MIN 500');
  assert.deepEqual(P.usersState(P.sections(low), 20000).users.map(u => u.name), ['root', 'olduser', 'pwonly', 'nokey', 'ubuntu']);
});

test('security: the read script lists login-shell accounts below 1000 and reads UID_MIN', () => {
  assert.match(plans.READ_USERS, /echo @@logindefs; grep -E '\^UID_MIN' \/etc\/login\.defs/);
  assert.match(plans.READ_USERS, /\$3>0 && \$3<60000 && \$7 !~ \/\(nologin\|false\|sync\|shutdown\|halt\)\$\//);
});

// ---------------------------------------------------------------- final review fixes
test('review: granting sudo to a dotted name writes a file sudo reads, and checks it took effect', () => {
  const cmd = plans.setPermsPlan({ username: 'ali.z', sudo: true }).steps.map(s => s.cmd).join('\n');
  assert.match(cmd, /\/etc\/sudoers\.d\/90-dockgate-ali_z /, 'sudo skips sudoers.d names with a dot');
  assert.doesNotMatch(cmd, /90-dockgate-ali\.z/);
  assert.match(cmd, /env LC_ALL=C sudo -l -U ali\.z .*grep -q 'may run'/, 'granted for real');
  // and the read side recognises that file as DockGate's
  const out = ['@@passwd', 'ali.z:x:1000:1000::/home/ali.z:/bin/bash', '@@groups', '', '@@sudosrc', '/etc/sudoers.d/90-dockgate-ali_z:2:ali.z ALL=(ALL) NOPASSWD:ALL'].join('\n');
  assert.deepEqual(P.usersState(P.sections(out), 20000).users[0].sudoSources, [{ kind: 'dockgate' }]);
});

test('review: sudo output is read in the C locale (a translated "not allowed" would break the checks)', () => {
  assert.match(plans.READ_USERS, /\{\{S\}\}env LC_ALL=C sudo -l -U "\$u"/);
  const cmd = plans.setPermsPlan({ username: 'u1', sudo: false, sources: [] }).steps[0].cmd;
  assert.match(cmd, /\{\{S\}\}env LC_ALL=C sudo -l -U u1 2>\/dev\/null \| grep -q 'is not allowed'/);
});

test('review: sudoers.d files sudo ignores (with a dot or ending in ~) are not sources', () => {
  const out = ['@@passwd', 'ubuntu:x:1000:1000::/home/ubuntu:/bin/bash', '@@groups', '', '@@sudosrc',
    '/etc/sudoers.d/90-cloud-init-users:2:ubuntu ALL=(ALL) NOPASSWD:ALL', '/etc/sudoers.d/90-cloud-init-users~:2:ubuntu ALL=(ALL) NOPASSWD:ALL',
    '/etc/sudoers.d/90-x.dpkg-old:1:ubuntu ALL=(ALL) ALL', '/etc/sudoers.d/90-cloud-init-users.dockgate-bak:2:ubuntu ALL=(ALL) NOPASSWD:ALL'].join('\n');
  assert.deepEqual(P.usersState(P.sections(out), 20000).users[0].sudoSources, [{ kind: 'file', path: '/etc/sudoers.d/90-cloud-init-users' }]);
});

test('review: a key with a forced command is marked, and does not make a system account a person', () => {
  const forced = `command="gitlab-shell key-1",no-port-forwarding ${pub}`;
  const out = ['@@passwd', 'git:x:998:998::/var/opt/gitlab:/bin/sh', '@@groups', '', '@@shadow', 'git:!:', '@@keys git', forced].join('\n');
  assert.deepEqual(P.usersState(P.sections(out), 20000).users.map(u => u.name), [], 'below UID_MIN only with a key a person logs in with');
  assert.equal(P.parseAuthorizedKeys(forced)[0].forced, true);
  assert.equal(P.parseAuthorizedKeys(pub)[0].forced, false);
});

// ---------------------------------------------------------------- phase 2: SSH login per user
test('security: drop-in per-user rules - DenyUsers then Match blocks, round trip', () => {
  const conf = P.buildAccessConf({ passwordAuth: false, rootLogin: 'no', userRules: { dave: 'password', carol: 'blocked', bob: 'keys' } });
  const tail = conf.slice(conf.indexOf('DenyUsers'));
  assert.equal(tail, [
    'DenyUsers carol',
    'Match User bob', '    PasswordAuthentication no', '    KbdInteractiveAuthentication no',
    'Match User dave', '    PasswordAuthentication yes', '    KbdInteractiveAuthentication yes', '',
  ].join('\n'));
  const head = conf.slice(0, conf.indexOf('Match User'));
  assert.match(head, /^PasswordAuthentication no$/m);
  assert.doesNotMatch(conf.slice(conf.indexOf('Match User')), /^\S(?!atch User)/m, 'nothing global after the first Match');
  const back = P.parseAccessConf(conf);
  assert.deepEqual(back.userRules, { bob: 'keys', carol: 'blocked', dave: 'password' });
  assert.equal(back.passwordAuth, false, "dave's Match block is not read as the global setting");
  assert.equal(back.rootLogin, 'no');
  assert.deepEqual(P.parseAccessConf('PasswordAuthentication no\n').userRules, {}, 'a file from before per-user rules');
  assert.throws(() => P.buildAccessConf({ userRules: { bob: 'maybe' } }), e => e.statusCode === 400);
  assert.throws(() => P.buildAccessConf({ userRules: { 'a b': 'keys' } }), e => e.statusCode === 400);
  assert.equal(P.buildAccessConf({ passwordAuth: true }).includes('Match'), false, 'no rules, no Match');
});

test('security: access plan verifies each user\'s effective sshd settings before applying', () => {
  const plan = plans.accessPlan({ id: 'x1', content: 'PasswordAuthentication no\n', test: { username: 'deploy' },
    verify: [{ user: 'bob', password: false, denied: false }, { user: 'carol', password: null, denied: true }] });
  const labels = plan.steps.map(s => s.label);
  const i = labels.findIndex(l => /Check the effective SSH rules/.test(l));
  assert.ok(i > labels.findIndex(l => /sshd -t/.test(l)) && i < labels.findIndex(l => /Arm automatic rollback/.test(l)), 'after sshd -t, before the rollback is armed');
  const cmd = plan.steps[i].cmd;
  assert.match(cmd, /sshd -T -C user=bob,host=dockgate,addr=127\.0\.0\.1/);
  assert.match(cmd, /grep -qx 'passwordauthentication no'/);
  assert.match(cmd, /sshd -T -C user=carol,host=dockgate,addr=127\.0\.0\.1/);
  assert.match(cmd, /denyusers.*carol/);
  assert.match(cmd, /SSH rule check failed for/);
  assert.match(cmd, /10-dockgate-access\.conf\.dockgate-prev/, 'restores the previous file on a mismatch');
  assert.throws(() => plans.accessPlan({ id: 'x2', content: '', test: { username: 'd' }, verify: [{ user: 'a b', password: true, denied: false }] }), e => e.statusCode === 400);
  assert.equal(plans.accessPlan({ id: 'x3', content: '', test: { username: 'd' } }).steps.some(s => /effective SSH rules/.test(s.label)), false, 'no verify, no step');
});

test('security: users carry their SSH login from the DockGate rules and the server default', () => {
  const sec = (extra) => P.sections([
    '@@passwd', 'root:x:0:0:root:/root:/bin/bash', 'bob:x:1000:1000::/home/bob:/bin/bash', 'carol:x:1001:1001::/home/carol:/bin/bash',
    'dave:x:1002:1002::/home/dave:/bin/bash', 'erin:x:1003:1003::/home/erin:/bin/bash',
    '@@groups', '', '@@shadow', 'root:$:', ...extra].join('\n'));
  const rules = ['@@dropin', 'PasswordAuthentication no', 'DenyUsers carol', 'Match User bob', '    PasswordAuthentication no', 'Match User dave', '    PasswordAuthentication yes'];
  const st = P.usersState(sec([...rules, '@@sshver', 'OpenSSH_9.2p1 Debian', '@@sshd', 'passwordauthentication no', 'permitrootlogin prohibit-password']), 20000);
  const by = Object.fromEntries(st.users.map(u => [u.name, u]));
  assert.equal(st.perUserSsh, true);
  assert.deepEqual([by.bob.sshRule, by.bob.sshLogin], ['keys', 'keys']);
  assert.deepEqual([by.carol.sshRule, by.carol.sshLogin], ['blocked', 'blocked']);
  assert.deepEqual([by.dave.sshRule, by.dave.sshLogin], ['password', 'password']);
  assert.deepEqual([by.erin.sshRule, by.erin.sshLogin], [null, 'keys'], 'server default: password login off');
  assert.deepEqual([by.root.sshRule, by.root.sshLogin], [null, 'keys'], 'root follows PermitRootLogin prohibit-password');
  const old = P.usersState(sec(['@@sshver', 'OpenSSH_8.1p1', '@@sshd', 'passwordauthentication yes', 'permitrootlogin no']), 20000);
  assert.equal(old.perUserSsh, false);
  const ob = Object.fromEntries(old.users.map(u => [u.name, u]));
  assert.equal(ob.erin.sshLogin, 'password');
  assert.equal(ob.root.sshLogin, 'blocked');
});

test('security: the users read script reads DockGate\'s sshd file and the OpenSSH version', () => {
  assert.match(plans.READ_USERS, /echo @@dropin; \{\{S\}\}cat \/etc\/ssh\/sshd_config\.d\/10-dockgate-access\.conf/);
  assert.match(plans.READ_USERS, /echo @@sshver; ssh -V 2>&1 \| head -1/);
});

// ---------------------------------------------------------------- phase 2 final review fixes
test('review2: hand-written deny patterns and other Match blocks are kept, never thrown on', () => {
  const hand = ['PasswordAuthentication no', 'DenyUsers carol *@203.0.113.0/24', 'Match User bob', '    PasswordAuthentication no',
    'Match Group admins', '    X11Forwarding no', 'Match User a,b', '    PasswordAuthentication yes'].join('\n') + '\n';
  const s = P.parseAccessConf(hand);
  assert.deepEqual(s.userRules, { carol: 'blocked', bob: 'keys' }, 'only single valid user names are DockGate rules');
  const out = P.buildAccessConf(s);
  assert.match(out, /^DenyUsers carol \*@203\.0\.113\.0\/24$/m, 'the pattern stays on the one DenyUsers line');
  assert.match(out, /^Match Group admins\n {4}X11Forwarding no$/m);
  assert.match(out, /^Match User a,b\n {4}PasswordAuthentication yes$/m);
  assert.ok(out.indexOf('Match User bob') < out.indexOf('Match Group admins'), 'DockGate blocks first, kept blocks after');
  const out2 = P.buildAccessConf({ ...s, userRules: {} });
  assert.doesNotMatch(out2, /Match User bob|carol/);
  assert.match(out2, /^DenyUsers \*@203\.0\.113\.0\/24$/m, 'a kept pattern survives without DockGate rules');
  assert.match(out2, /^Match Group admins$/m);
});

// ---------------------------------------------------------------- phase 3: account and password
test('password: the set plan feeds user:password to chpasswd on stdin, never in a command or label', () => {
  const pw = `pa:ss w'rd"$\\x`;
  const plan = plans.setPasswordPlan('bob', pw, { mustChange: true });
  const set = plan.steps.find(s => s.stdin);
  assert.equal(set.cmd, '{{S}}chpasswd');
  assert.equal(set.stdin, `bob:${pw}\n`);
  for (const s of plan.steps) { assert.ok(!String(s.cmd).includes(pw)); assert.ok(!s.label.includes(pw)); }
  assert.match(plan.steps.at(-1).cmd, /chage -d 0 bob/);
  assert.equal(plans.setPasswordPlan('bob', pw, {}).steps.length, 1);
});

test('password: only 8-256 characters without a newline or NUL', () => {
  P.assertPassword('longenough');
  for (const bad of ['short', 'abcd\nefgh', 'abcd\0efgh', 'x'.repeat(257), 12345678, undefined]) assert.throws(() => P.assertPassword(bad), e => e.statusCode === 400, String(bad));
});

test('account: shadow gives password age and a temporary expiry; the Lock value 1 is not a date', () => {
  const out = ['@@passwd', 'bob:x:1000:1000::/home/bob:/bin/bash', 'old:x:1001:1001::/home/old:/bin/bash', 'eve:x:1002:1002::/home/eve:/bin/bash',
    '@@shadow', 'bob:$:20100:20000:90', 'old:$:1', 'eve:$::20000:99999'].join('\n');
  const by = Object.fromEntries(P.usersState(P.sections(out), 20050).users.map(u => [u.name, u]));
  assert.deepEqual([by.bob.passwordMaxDays, by.bob.passwordChangedDay, by.bob.expiresDay, by.bob.locked], [90, 20000, 20100, false]);
  assert.deepEqual([by.old.expiresDay, by.old.locked], [null, true]);
  assert.deepEqual([by.eve.passwordMaxDays, by.eve.expiresDay], [null, null], '99999 = no limit');
  assert.match(plans.READ_USERS, /print \$1":"substr\(\$2,1,1\)":"\$8":"\$3":"\$5/);
});

test('account: plan for password age and access until a date', () => {
  const c = (o) => plans.accountPlan('bob', o).steps.map(s => s.cmd).join('\n');
  assert.match(c({ maxDays: 90 }), /chage -M 90 bob/);
  assert.match(c({ maxDays: null }), /chage -M -1 bob/);
  assert.match(c({ maxDays: 90 }), /\{\{S\}\}sh -c 'command -v chage' >\/dev\/null 2>&1 \|\| \{ echo "chage is not installed"; exit 1; \}/);
  assert.match(c({ expires: '2027-01-31' }), /usermod -e 2027-01-31 bob/);
  assert.match(c({ expires: null }), /usermod -e '' bob/);
  assert.equal(plans.accountPlan('bob', {}).steps.length, 0);
  const today = new Date('2026-12-01T12:00:00Z');
  assert.equal(P.assertExpiryDate('2026-12-02', today), '2026-12-02');
  for (const bad of ['2026-12-01', '2026-11-30', '2100-01-02', '31.12.2026', '2026-13-01', '2026-02-30']) assert.throws(() => P.assertExpiryDate(bad, today), e => e.statusCode === 400, bad);
});

test('shell: the choices come from /etc/shells plus nologin; the plan sets one', () => {
  const out = ['@@passwd', 'bob:x:1000:1000::/home/bob:/bin/bash', '@@shells', '# /etc/shells: valid login shells', '/bin/sh', '/bin/bash', '/usr/bin/bash', '/bin/sh', 'bad shell', '/usr/sbin/nologin'].join('\n');
  assert.deepEqual(P.usersState(P.sections(out), 20000).shells, ['/bin/sh', '/bin/bash', '/usr/bin/bash', '/usr/sbin/nologin']);
  assert.match(plans.READ_USERS, /echo @@shells; cat \/etc\/shells 2>\/dev\/null; for p in \/usr\/sbin\/nologin/);
  assert.match(plans.shellPlan('bob', '/usr/sbin/nologin').steps[0].cmd, /usermod -s \/usr\/sbin\/nologin bob 2>\/dev\/null \|\| \{\{S\}\}chsh -s \/usr\/sbin\/nologin bob/);
});

test('rename: plan checks the user is not logged in, renames, moves a /home home, renames the own group, moves DockGate sudo', () => {
  const c = (o) => plans.renamePlan('bob', 'bobby', o).steps.map(s => s.cmd).join('\n');
  const all = c({ moveHome: true, dockgateSudoers: true });
  assert.match(all, /pgrep -u bob >\/dev\/null 2>&1 \|\| ps -eo user= 2>\/dev\/null \| grep -Fqx bob/);
  assert.match(all, /usermod -l bobby bob/);
  assert.match(all, /usermod -d \/home\/bobby -m bobby/);
  assert.match(all, /if getent group bob >\/dev\/null 2>&1 && \[ "\$\(id -gn bobby\)" = bob \]; then \{\{S\}\}groupmod -n bobby bob; fi/);
  assert.match(all, /90-dockgate-bobby[\s\S]*rm -f \/etc\/sudoers\.d\/90-dockgate-bob$/m, 'new sudo file first, old one removed last');
  const plain = c({ moveHome: false, dockgateSudoers: false });
  assert.doesNotMatch(plain, /usermod -d|rm -f \/etc\/sudoers/, 'no home move, no sudo move (the up-front check still looks for a leftover 90-dockgate-bobby)');
});

// ---------------------------------------------------------------- phase 3 final review fixes
test('review3: rename refuses up front when the new name, home, group or sudo file exists; sudo moves new-first', () => {
  const cmd = plans.renamePlan('bob', 'bobby', { moveHome: true, dockgateSudoers: true }).steps.map(s => s.cmd).join('\n');
  const first = plans.renamePlan('bob', 'bobby', { moveHome: true }).steps[0].cmd;
  assert.match(first, /id -u bobby >\/dev\/null 2>&1 && \{ echo "a user bobby already exists"; exit 1; \}/);
  assert.match(first, /\{\{S\}\}test -e \/home\/bobby && \{ echo "\/home\/bobby already exists"; exit 1; \}/);
  assert.match(first, /getent group bobby >\/dev\/null 2>&1 && \{ echo "a group bobby already exists"; exit 1; \}/);
  assert.match(first, /\{\{S\}\}test -e \/etc\/sudoers\.d\/90-dockgate-bobby && \{ echo "\/etc\/sudoers\.d\/90-dockgate-bobby already exists"; exit 1; \}/);
  assert.ok(cmd.indexOf('90-dockgate-bobby') < cmd.lastIndexOf('rm -f /etc/sudoers.d/90-dockgate-bob'), 'the new sudo file is written and checked before the old one goes');
});

test('review3: tools are found through sudo (non-root PATH lacks /usr/sbin) and nologin by path', () => {
  assert.match(plans.accountPlan('bob', { expires: '2099-01-01' }).steps[0].cmd, /\{\{S\}\}sh -c 'command -v usermod' >\/dev\/null 2>&1 \|\| \{ echo "usermod is not installed"; exit 1; \}/);
  assert.match(plans.renamePlan('bob', 'bobby').steps[0].cmd, /\{\{S\}\}sh -c 'command -v usermod'/);
  assert.match(plans.READ_USERS, /echo @@shells; cat \/etc\/shells 2>\/dev\/null; for p in \/usr\/sbin\/nologin \/sbin\/nologin; do \[ -x "\$p" \] && \{ echo "\$p"; break; \}; done/);
});

test('review3: busybox-safe password plans - chage checked before anything, removal writes "*" via chpasswd -e', () => {
  const must = plans.setPasswordPlan('bob', 'Long-enough-1', { mustChange: true }).steps;
  assert.match(must[0].cmd, /\{\{S\}\}sh -c 'command -v chage' >\/dev\/null 2>&1 \|\| \{ echo "chage is not installed/);
  assert.equal(must[1].cmd, '{{S}}chpasswd');
  assert.doesNotMatch(must.map(s => s.cmd).join('\n'), /passwd -e/);
  const rm = plans.removePasswordPlan('bob').steps[0];
  assert.equal(rm.cmd, '{{S}}chpasswd -e');
  assert.equal(rm.stdin, 'bob:*\n');
});

// ---------------------------------------------------------------- phase 4: sudo levels
test('sudo level: the rule DockGate writes for each level, checked with sudo -l', () => {
  const steps = (lvl, src = []) => plans.sudoLevelPlan('bob', lvl, src).steps;
  const content = (lvl) => Buffer.from(/echo (\S+) \| base64 -d/.exec(steps(lvl).at(-1).cmd)[1], 'base64').toString();
  assert.match(content('nopasswd'), /^bob ALL=\(ALL\) NOPASSWD:ALL$/m);
  assert.match(content('password'), /^bob ALL=\(ALL\) ALL$/m);
  assert.match(steps('nopasswd').at(-1).cmd, /visudo -cf \/etc\/sudoers\.d\/90-dockgate-bob/);
  assert.match(steps('nopasswd').at(-1).cmd, /sudo -l -U bob 2>\/dev\/null \| grep -q 'NOPASSWD: ALL'/);
  assert.match(steps('password').at(-1).cmd, /grep -q '\(ALL\) ALL'/);
  assert.match(steps('password').at(-1).cmd, /grep -q NOPASSWD && \{ echo/, 'no NOPASSWD may remain');
  assert.equal(steps('password').length, 1, 'no other sources, nothing to remove');
  const two = steps('password', [{ kind: 'group', group: 'sudo' }, { kind: 'file', path: '/etc/sudoers.d/90-cloud-init-users' }, { kind: 'dockgate' }]);
  assert.equal(two.length, 2);
  assert.match(two[0].cmd, /gpasswd -d bob sudo/);
  assert.match(two[0].cmd, /90-cloud-init-users\.dockgate-bak/);
  assert.doesNotMatch(two[0].cmd, /rm -f \/etc\/sudoers\.d\/90-dockgate-bob|is not allowed/, 'keeps DockGate\'s file, no not-allowed check');
  assert.throws(() => plans.sudoLevelPlan('bob', 'services', [{ kind: 'sudoers', path: '/etc/sudoers' }], { units: ['nginx'] }), e => e.statusCode === 400);
  assert.match(steps('none', [{ kind: 'group', group: 'sudo' }])[0].cmd, /is not allowed/, 'none = revoke');
  assert.throws(() => steps('everything'), e => e.statusCode === 400);
});

test('logs access: adm and systemd-journal, only the groups that exist', () => {
  const on = plans.logsAccessPlan('bob', true).steps[0].cmd, off = plans.logsAccessPlan('bob', false).steps[0].cmd;
  assert.match(on, /for g in adm systemd-journal; do if getent group "\$g" >\/dev\/null 2>&1; then \{\{S\}\}usermod -aG "\$g" bob 2>\/dev\/null \|\| \{\{S\}\}addgroup bob "\$g"; fi; done/);
  assert.match(off, /gpasswd -d bob "\$g"/);
});

test('sudo level: read from sudo -l - nopasswd, password, services, other, none; logs from groups', () => {
  const svc = '    (root) NOPASSWD: /usr/bin/systemctl start nginx.service, /usr/bin/systemctl stop nginx.service, /usr/bin/systemctl restart nginx.service, /bin/systemctl start nginx.service, /bin/systemctl stop nginx.service, /bin/systemctl restart nginx.service';
  const out = ['@@passwd', ...['a', 'b', 'c', 'd', 'e'].map((n, i) => `${n}:x:${1000 + i}:${1000 + i}::/home/${n}:/bin/bash`),
    '@@groups', 'adm:x:4:a', 'systemd-journal:x:101:c', '@@sudol',
    '## a', 'User a may run the following commands on h:', '    (ALL) NOPASSWD: ALL',
    '## b', 'User b may run the following commands on h:', '    (ALL) ALL',
    '## c', 'User c may run the following commands on h:', svc,
    '## d', 'User d may run the following commands on h:', '    (root) NOPASSWD: /usr/bin/docker',
    '## e', 'User e is not allowed to run sudo on h.'].join('\n');
  const by = Object.fromEntries(P.usersState(P.sections(out), 20000).users.map(u => [u.name, u]));
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(n => by[n].sudoLevel), ['nopasswd', 'password', 'services', 'other', 'none']);
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(n => by[n].logs), [true, false, true, false, false]);
});

// ---------------------------------------------------------------- phase 4 final review fixes
test('review4: services = named units only - exact commands, no wildcard, templates, targets or critical units', () => {
  const plan = plans.sudoLevelPlan('bob', 'services', [], { units: ['nginx', 'php8.2-fpm.service'] });
  const write = plan.steps.at(-1).cmd;
  const content = Buffer.from(/echo (\S+) \| base64 -d/.exec(write)[1], 'base64').toString();
  for (const c of ['/usr/bin/systemctl restart nginx.service', '/bin/systemctl stop php8.2-fpm.service', '/usr/bin/systemctl start php8.2-fpm.service']) assert.ok(content.includes(c), c);
  assert.ok(!content.includes('*'), 'no wildcard');
  assert.match(plan.steps[0].cmd, /command -v systemctl >\/dev\/null 2>&1 \|\| \{ echo "this server has no systemd/, 'checked before any source is removed');
  for (const bad of [[], ['a@b'], ['rescue.target'], ['ssh'], ['sshd.service'], ['debug-shell'], ['fail2ban'], ['ufw'], ['nft ables'], ['-H']]) {
    assert.throws(() => plans.sudoLevelPlan('bob', 'services', [], { units: bad }), e => e.statusCode === 400, JSON.stringify(bad));
  }
});

test('review4: the check after writing fails when sudo still allows more than the level', () => {
  const svc = plans.sudoLevelPlan('bob', 'services', [], { units: ['nginx'] }).steps.at(-1).cmd;
  assert.match(svc, /sed -n '\/may run the following\/,\$p' \| grep -E '\^\[\[:space:\]\]\+\\\(' \| grep -vq 'NOPASSWD: \/usr\/bin\/systemctl' && \{ echo "sudo for bob still allows more than these services/);
  assert.match(svc, /other sudo sources were already removed/, 'the error says what already happened');
});

test('review4: services level and units are read back; a wildcard rule is other', () => {
  const head = ['@@passwd', 'a:x:1000:1000::/home/a:/bin/bash', 'b:x:1001:1001::/home/b:/bin/bash', '@@groups', '', '@@sudol'];
  const st = P.usersState(P.sections([...head,
    '## a', 'User a may run the following commands on h:', '    (root) NOPASSWD: /usr/bin/systemctl start nginx.service, /usr/bin/systemctl stop nginx.service, /usr/bin/systemctl restart nginx.service, /bin/systemctl start nginx.service, /bin/systemctl stop nginx.service, /bin/systemctl restart nginx.service',
    '## b', 'User b may run the following commands on h:', '    (root) NOPASSWD: /usr/bin/systemctl start *, /usr/bin/systemctl restart *'].join('\n')), 20000);
  const by = Object.fromEntries(st.users.map(u => [u.name, u]));
  assert.deepEqual([by.a.sudoLevel, [...by.a.sudoUnits]], ['services', ['nginx.service']]);
  assert.equal(by.b.sudoLevel, 'other', 'the old wildcard rule is not DockGate\'s services level');
});

test('review4: logs access fails clearly when the user did not get / lose the groups', () => {
  assert.match(plans.logsAccessPlan('bob', true).steps[0].cmd, /id -nG bob \| grep -qwE 'adm\|systemd-journal' \|\| \{ echo "bob is not in adm or systemd-journal/);
  assert.match(plans.logsAccessPlan('bob', false).steps[0].cmd, /id -nG bob \| grep -qwE 'adm\|systemd-journal' && \{ echo "bob is still in/);
});

// ---------------------------------------------------------------- phase 5a: activity
test('activity: read scripts - per-user filter before the cap, rotated files first, journal newest-first, server time zone', () => {
  assert.match(plans.READ_SESSIONS, /echo @@ps; \{\{S\}\}ps -eo pid=,user:32=,etimes=,args= 2>\/dev\/null; echo @@who; who 2>\/dev\/null/);
  const a = plans.readActivityScript('ali.z');
  assert.match(a, /echo @@tz; date \+%z/);
  assert.match(a, /ls -1tr \/var\/log\/auth\.log\* \/var\/log\/secure\*/, 'rotated files too, oldest first');
  assert.match(a, /\*\.gz\) zcat/);
  assert.match(a, /if \{\{S\}\}test -e \/var\/log\/auth\.log \|\| \{\{S\}\}test -e \/var\/log\/secure; then/, 'either file is enough (Debian has no secure, RHEL no auth.log)');
  assert.match(a, /grep -E 'sshd\(-session\)\?\\\[\[0-9\]\+\\\]: \(Accepted \[\^ \]\+ for \|Failed \[\^ \]\+ for \(invalid user \)\?\|Invalid user \)ali\\\.z from '/, 'only this user, before the cap');
  assert.match(a, /grep -E 'sudo\(\\\[\[0-9\]\+\\\]\)\?: \+ali\\\.z : '/);
  assert.match(a, /journalctl -q -r _COMM=sshd _COMM=sshd-session _UID=0 --since '30 days ago' -o short-iso --no-pager/, 'root-run sshd only, newest first');
  assert.match(a, /\| head -n 2000/);
  assert.throws(() => plans.readActivityScript('a b'), e => e.statusCode === 400);
});

test('review5: ending sessions - tty re-checked; end-all closes sessions (logind / sshd), not every process of the uid', () => {
  assert.match(plans.endSessionPlan(1234, 'bob', 'pts/0').steps[0].cmd, /sshd\(-session\)\?: bob@pts\/0\(,\|\$\)/);
  const all = plans.endAllSessionsPlan('bob').steps[0].cmd;
  assert.doesNotMatch(all, /pkill -KILL -u/);
  assert.match(all, /loginctl terminate-user bob/);
  assert.match(all, /kill -HUP/);
  assert.match(all, /a session of bob is still open/);
  assert.throws(() => plans.endAllSessionsPlan('a b'), e => e.statusCode === 400);
});

test('sessions: ending one re-checks on the server that the pid is still that user\'s session', () => {
  const c = plans.endSessionPlan(1234, 'ali.z', 'pts/0').steps[0].cmd;
  assert.match(c, /T=\$\(\{\{S\}\}ps -o user:32=,args= -p 1234 2>\/dev\/null\); echo "\$T" \| grep -Eq '\^\[\[:space:\]\]\*ali\\\.z\[\[:space:\]\]\+sshd\(-session\)\?: ali\\\.z@pts\/0\(,\|\$\)' \|\| \{ echo "the session is gone or changed"; exit 1; \}; \{\{S\}\}kill -HUP 1234/);
  for (const bad of [0, 1, -5, 1.5, '12;rm', 'abc']) assert.throws(() => plans.endSessionPlan(bad, 'bob', 'pts/0'), e => e.statusCode === 400, String(bad));
  assert.throws(() => plans.endSessionPlan(1234, 'bob', 'pts/0;id'), e => e.statusCode === 400);
});

// ---------------------------------------------------------------- phase 7: sftp-only rule
test('sftp rule: the Match block DockGate writes, read back; a hand-written ForceCommand block is kept', () => {
  const conf = P.buildAccessConf({ userRules: { sam: 'sftp' } });
  assert.equal(conf.slice(conf.indexOf('Match User sam')), ['Match User sam', '    ForceCommand internal-sftp', '    AllowTcpForwarding no', '    X11Forwarding no', '    PermitTTY no', ''].join('\n'));
  assert.deepEqual(P.parseAccessConf(conf).userRules, { sam: 'sftp' });
  const hand = P.parseAccessConf('Match User bob\n    ForceCommand /usr/local/bin/backup\n');
  assert.deepEqual(hand.userRules, {});
  assert.match(P.buildAccessConf(hand), /^Match User bob\n {4}ForceCommand \/usr\/local\/bin\/backup$/m, 'kept as written');
  const plan = plans.accessPlan({ id: 'x9', content: conf, test: { username: 'deploy' }, verify: [{ user: 'sam', password: null, denied: false, sftp: true }] });
  assert.match(plan.steps.find(s => /effective SSH rules/.test(s.label)).cmd, /grep -qx 'forcecommand internal-sftp'/);
});

test('sftp rule: a hand-written block that only starts like DockGate\'s (internal-sftp with arguments) is kept, not rewritten', () => {
  const text = ['Match User bob', '    ForceCommand internal-sftp -d /srv/up -u 0027', '    AllowTcpForwarding no', '    X11Forwarding no', '    PermitTTY no', ''].join('\n');
  const parsed = P.parseAccessConf(text);
  assert.deepEqual(parsed.userRules, {}, 'not read as DockGate\'s sftp rule');
  assert.match(P.buildAccessConf(parsed), /^ {4}ForceCommand internal-sftp -d \/srv\/up -u 0027$/m, 'arguments survive the next write');
  // DockGate's own block with other spacing is still DockGate's
  assert.deepEqual(P.parseAccessConf('Match User sam\n\tForceCommand   internal-sftp\n  AllowTcpForwarding no\n  X11Forwarding no\n  PermitTTY no\n').userRules, { sam: 'sftp' });
});

// ---------------------------------------------------------------- phase 7: offboard
test('offboard plan: lock, end sessions, remove keys (comments kept, backup), revoke sudo, docker, logs - in that order', () => {
  const plan = plans.offboardPlan('bob', { sources: [{ kind: 'group', group: 'sudo' }], docker: true, logs: true });
  assert.deepEqual(plan.steps.map(s => s.label), ['Lock bob', 'End every session of bob', 'Remove the SSH keys of bob', 'Revoke sudo', 'Leave the docker group', 'Stop bob reading logs']);
  const keys = plan.steps[2].cmd;
  assert.match(keys, /cat old > "\/var\/lib\/dockgate\/offboard\/bob\.authorized_keys\./, 'backup outside the home, from the checked copy');
  assert.match(keys, /grep -E '\\''\^\[\[:space:\]\]\*\(#\|\$\)'\\'' old > new/, 'comment lines kept');
  assert.match(keys, /\[ "\$had" = 1 \] \|\| exit 0/, 'no keys file: nothing to do');
  assert.deepEqual(plans.offboardPlan('eve', { sources: [], docker: false, logs: false }).steps.map(s => s.label), ['Lock eve', 'End every session of eve', 'Remove the SSH keys of eve', 'Revoke sudo']);
  assert.throws(() => plans.offboardPlan('a b', {}), e => e.statusCode === 400);
});

test('security: authorized_keys is written race-safe as root (no write through links, hard links or a swapped .ssh)', () => {
  const cmds = {
    write: plans.writeKeysPlan('bob', 'x').steps[0].cmd,
    add: plans.addKeysPlan('bob', [{ b64: 'AAAA', line: 'ssh-ed25519 AAAA' }]).steps[0].cmd,
    offboard: plans.offboardPlan('bob', {}).steps[2].cmd,
  };
  for (const [name, cmd] of Object.entries(cmds)) {
    assert.match(cmd, /^\{\{S\}\}sh -c '/, `${name}: one root shell`);
    assert.doesNotMatch(cmd, /\btee\b|\{\{S\}\}[^s]/, `${name}: no per-command sudo, no tee through a path`);
    assert.match(cmd, /if \[ -L "\$H\/\.ssh" \] \|\| \[ -L "\$H\/\.ssh\/authorized_keys" \]; then echo "refusing: \$H\/\.ssh or its authorized_keys is a symbolic link"; exit 1; fi/, `${name}: plain symlinks refused`);
    assert.match(cmd, /cd -P "\$H\/\.ssh" && \[ "\$\(pwd -P\)" = "\$\(cd "\$H" && pwd -P\)\/\.ssh" \]/, `${name}: .ssh pinned as the working directory`);
    assert.match(cmd, /\[ -f \/proc\/\$\$\/fd\/3 \] && \[ "\$\(stat -L -c '\\''%u %h'\\'' \/proc\/\$\$\/fd\/3\)" = "\$I 1" \]/, `${name}: the opened file is the user's own, with one link`);
    assert.match(cmd, /w=\$\(mktemp -d \.\/\.dockgate\.XXXXXX\)/, `${name}: root-only work directory inside .ssh`);
    assert.match(cmd, /cd -P "\.\/\$w" && \[ "\$\(pwd -P\)" = "\$P\/\$w" \] && \[ "\$\(stat -c %u \.\)" = 0 \]/, `${name}: the work directory is root's`);
    assert.match(cmd, /chown -h bob:"\$G" new && mv -fT new \.\.\/authorized_keys/, `${name}: replaced by rename, never written through; -T: a name swapped to a directory (or a link to one) is not moved into`);
  }
  assert.match(cmds.add, /grep -qF AAAA old \|\|/, 'add: a key already there is not added twice');
});
