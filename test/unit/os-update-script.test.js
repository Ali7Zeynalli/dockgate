'use strict';
// Servers > Updates > Update: the script that installs updates on a server (server/os-update-script.js), run for real through
// sh as DockGate starts it - detached, polled for its log - with stand-ins for the package managers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const U = require('../../server/os-update-script');

const TOOLS = ['sh', 'sed', 'grep', 'sort', 'awk', 'head', 'tail', 'cat', 'tr', 'mkdir', 'mv', 'rm', 'chmod', 'tee', 'base64', 'setsid', 'nohup', 'sleep', 'cut', 'df', 'id', 'date', 'dirname'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function box(cmds) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-osupd-')), bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  for (const t of TOOLS) fs.symlinkSync(execFileSync('sh', ['-c', `command -v ${t}`]).toString().trim(), path.join(bin, t));
  const put = (n, b) => { const f = path.join(bin, n); fs.rmSync(f, { force: true }); fs.writeFileSync(f, `#!/bin/sh\necho "${n} $*" >> "${dir}/calls"\n${b}\n`, { mode: 0o755 }); };
  put('id', 'echo 0'); put('df', 'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; echo "/dev/sda1 10000000 1 9000000 1% /"');
  for (const [n, b] of Object.entries(cmds)) put(n, b.split('@DIR@').join(dir));
  const sh = (cmd) => spawnSync('/bin/sh', ['-c', cmd], { env: { PATH: bin }, encoding: 'utf8', timeout: 15000 });
  return { dir, sh, base: path.join(dir, 'updates'), calls: () => (fs.existsSync(`${dir}/calls`) ? fs.readFileSync(`${dir}/calls`, 'utf8').trim().split('\n') : []), end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
/** Start a run in a box and poll it to its end. */
async function go(cmds, opts) {
  const b = box(cmds);
  try {
    const st = b.sh(U.startCommand('r1', opts, { base: b.base })); const started = U.parseStart(st.stdout);
    let log = '', at = 0, p;
    for (let i = 0; i < 100; i++) { p = U.parsePoll(b.sh(U.pollCommand('r1', at, { base: b.base })).stdout); log += p.log.toString(); at += p.log.length; if (p.state === 'ended' && !p.more) break; await sleep(50); }
    return { started, ...p, log, calls: b.calls() };
  } finally { b.end(); }
}
// dpkg-query answers from a file that "apt-get install" changes
const APT = (inst, install = 'printf "ii |dpkg|2\\nii |tzdata|1\\nii |docker-ce|1\\nii |linux-image-2|2\\n" > @DIR@/state') => ({
  'apt-get': `case "$*" in *update*) echo "Hit:1 jammy";; *-s*) cat <<'E'\n${inst}\nE\n;; *install*) ${install};; esac`,
  'apt-mark': 'case "$1" in showauto) echo dpkg;; esac', dpkg: ':',
  'dpkg-query': '[ -f @DIR@/state ] && cat @DIR@/state || printf "ii |dpkg|1\\nii |tzdata|1\\nii |docker-ce|1\\n"',
});
const INST = 'Inst dpkg [1] (2 Ubuntu:22.04/jammy-security [amd64])\nInst tzdata [1] (2 Ubuntu:22.04/jammy-updates [all])\nInst docker-ce [1] (2 Docker CE:jammy [amd64])\nInst linux-image-2 (2 Ubuntu:22.04/jammy-security [amd64])';
const installs = (r) => r.calls.filter(c => /^apt-get/.test(c) && / install /.test(c) && !/ -s /.test(c));

test('apt, security only: only packages with a security update; what really changed is reported', async () => {
  const r = await go(APT(INST), { mode: 'security', docker: false });
  assert.equal(r.started, true); assert.equal(r.code, 0, r.log);
  assert.equal(installs(r).length, 1); assert.match(installs(r)[0], /--no-remove .*install --only-upgrade dpkg$/);
  assert.ok(r.calls.includes('apt-mark auto dpkg'), 'automatic packages stay marked so');
  assert.deepEqual(r.changes, [{ name: 'dpkg', from: '1', to: '2' }, { name: 'linux-image-2', from: null, to: '2' }]);
  assert.match(r.log, /Installing/);
});

test('apt, everything: Docker\'s own packages only when asked for', async () => {
  const no = await go(APT(INST), { mode: 'all', docker: false }); assert.match(installs(no)[0], /--only-upgrade dpkg tzdata$/);
  const yes = await go(APT(INST), { mode: 'all', docker: true }); assert.match(installs(yes)[0], /--only-upgrade dpkg tzdata docker-ce$/);
});

test('nothing to update ends well and installs nothing', async () => {
  const r = await go(APT('Inst tzdata [1] (2 Ubuntu:22.04/jammy-updates [all])'), { mode: 'security', docker: false });
  assert.equal(r.code, 0); assert.deepEqual(installs(r), []); assert.deepEqual(r.changes, []); assert.match(r.log, /Nothing to update/);
});

test('a failed installation keeps its exit code, its reason and what was changed before it failed', async () => {
  const r = await go(APT(INST, 'printf "ii |dpkg|2\\nii |tzdata|1\\n" > @DIR@/state; echo "dpkg: error processing package tzdata (--configure):"; echo "E: Sub-process /usr/bin/dpkg returned an error code (1)"; exit 100'), { mode: 'all', docker: false });
  assert.equal(r.code, 100); assert.match(r.why, /Sub-process \/usr\/bin\/dpkg returned an error code/);
  assert.deepEqual(r.changes.find(c => c.name === 'dpkg'), { name: 'dpkg', from: '1', to: '2' });
});

test('it stops before touching anything: no space left, an earlier installation that did not finish, unmet dependencies', async () => {
  const full = await go({ ...APT(INST), df: 'echo h; echo "/dev/sda1 100 1 90000 99% /"' }, { mode: 'all', docker: false });
  assert.notEqual(full.code, 0); assert.match(full.why, /87 MB free on \//); assert.deepEqual(installs(full), []);
  const half = await go({ ...APT(INST), dpkg: 'case "$*" in *--audit*) echo "The following packages are only half configured";; esac' }, { mode: 'all', docker: false });
  assert.match(half.why, /dpkg --configure -a/); assert.deepEqual(installs(half), []);
  const broken = await go({ ...APT(INST), 'apt-get': 'case "$*" in *-s*) echo "E: Unmet dependencies."; exit 100;; esac' }, { mode: 'all', docker: false });
  assert.match(broken.why, /Unmet dependencies/); assert.deepEqual(installs(broken), []);
});

test('dnf and yum: security and Docker are chosen by their own options', async () => {
  const rpm = 'if [ -f @DIR@/up ]; then echo "bash.x86_64 5.1-9"; else echo "bash.x86_64 5.1-8"; fi';
  const r = await go({ dnf: 'case "$*" in *upgrade*) echo x > @DIR@/up;; esac', rpm }, { mode: 'security', docker: false });
  assert.equal(r.code, 0, r.log); const c = r.calls.find(x => /^dnf .*upgrade/.test(x));
  assert.match(c, /^dnf -y upgrade --refresh --security --exclude=docker\*,containerd\*,moby-\*,runc$/); assert.deepEqual(r.changes, [{ name: 'bash', from: '5.1-8', to: '5.1-9' }]);
  const y = await go({ yum: ':', rpm }, { mode: 'all', docker: true }); assert.ok(y.calls.includes('yum -y update'), y.calls.join('\n'));
  const bad = await go({ dnf: 'echo "Error: GPG check FAILED"; exit 1', rpm }, { mode: 'all', docker: true }); assert.equal(bad.code, 1); assert.match(bad.why, /GPG check FAILED/);
});

test('apk: the packages by name, so that Docker can stay out', async () => {
  const apk = 'case "$1" in list) echo "busybox-1.36.1-r21 x86_64 {busybox} (GPL) [upgradable from: busybox-1.36.1-r20]"; echo "docker-cli-25.0.3-r2 x86_64 {docker} (A) [upgradable from: docker-cli-25.0.3-r1]";; info) echo "busybox-1.36.1-r20";; esac';
  const r = await go({ apk }, { mode: 'all', docker: false });
  assert.equal(r.code, 0, r.log); assert.ok(r.calls.includes('apk upgrade busybox'), r.calls.join('\n'));
});

test('start: twice is one run; no sudo is said; the values that reach the script are checked', async () => {
  const b = box({ ...APT(INST), sudo: 'echo "sudo: a password is required" >&2; exit 1' });
  try {
    b.sh(U.startCommand('r2', { mode: 'all', docker: false }, { base: b.base })); assert.equal(U.parseStart(b.sh(U.startCommand('r2', { mode: 'all', docker: false }, { base: b.base })).stdout), true);
    await sleep(600); assert.equal(b.calls().filter(c => / install /.test(c)).length, 1);
    fs.writeFileSync(path.join(b.dir, 'bin', 'id'), '#!/bin/sh\necho 1000\n');
    assert.throws(() => U.parseStart(b.sh(U.startCommand('r3', { mode: 'all', docker: false }, { base: b.base })).stdout), /password is required/);
  } finally { b.end(); }
  assert.throws(() => U.startCommand('x; rm -rf /', { mode: 'all' })); assert.throws(() => U.startCommand('ok', { mode: 'evil' }));
});

test('poll: a run that is gone, one that died without a result, and a cut answer are told apart', () => {
  assert.equal(U.parsePoll('@@missing\n@@end\n').state, 'missing');
  assert.equal(U.parsePoll('@@step\nInstalling\n@@code\n@@why\n@@log\n\n@@end\n').state, 'silent');
  assert.equal(U.parsePoll('@@alive\n@@step\nInstalling\n@@code\n@@why\n@@log\n\n@@end\n').state, 'running');
  assert.throws(() => U.parsePoll('@@step\nInst'), /cut off/); assert.throws(() => U.parsePoll('sudo: a password is required'), /password is required/);
});

test('facts: the boot, the server\'s clock, the running containers with their restart policy (Swarm tasks by service)', () => {
  const f = U.parseFacts('@@boot\nabc 7\n@@clock\n1766300000 23 50 10\n@@containers\nweb|always\nold-job|no|\nlaughing_buck|no|host-command\nshop_api.2.abcdefghijklmnopqrstuvwxy|no\n@@end\n');
  assert.equal(f.boot, 'abc 7'); assert.deepEqual(f.clock, { epoch: 1766300000, h: 23, m: 50, s: 10 });
  assert.deepEqual(f.containers, [{ name: 'web', restarts: true }, { name: 'old-job', restarts: false }, { name: 'shop_api.2', restarts: true }]);
  assert.equal(U.parseFacts('@@boot\nabc 7\n@@clock\n1766300000 23 50 10\n@@nodocker\n@@end\n').containers, null);
  assert.equal(U.nextAt({ epoch: 1000000, h: 23, m: 50, s: 10 }, '04:00'), (1000000 + 4 * 3600 + 10 * 60 - 10) * 1000);
  assert.equal(U.nextAt({ epoch: 1000000, h: 3, m: 0, s: 0 }, '04:00'), (1000000 + 3600) * 1000);
  assert.throws(() => U.nextAt({ epoch: 1, h: 1, m: 1, s: 1 }, '25:00'));
});

test('reboot: a timer of systemd, which outlives the helper container of DockGate\'s own machine; without systemd only where the process survives', async () => {
  const go = async (cmds, needUnit) => { const b = box(cmds); try { const out = b.sh(U.rebootCommand({ needUnit })).stdout; await sleep(2300); return { out, calls: b.calls().filter(c => !/^id/.test(c)) }; } finally { b.end(); } };
  const [unit, plain, own] = await Promise.all([go({ 'systemd-run': ':', systemctl: ':' }, true), go({ 'systemd-run': 'exit 1', systemctl: 'exit 1', reboot: ':' }, false), go({ 'systemd-run': 'exit 1', systemctl: ':', reboot: ':' }, true)]);
  assert.equal(U.parseStart(unit.out), true); assert.deepEqual(unit.calls, ['systemd-run --on-active=2 systemctl reboot']);
  assert.equal(U.parseStart(plain.out), true); assert.equal(plain.calls.at(-1), 'reboot');
  assert.throws(() => U.parseStart(own.out), /by hand/); assert.ok(!own.calls.some(c => /^(systemctl|reboot)/.test(c)));
});

test('facts ask Docker for the label of DockGate\'s own helper containers, which are not the user\'s', () => {
  const b = box({ docker: `case "$*" in *inspect*dockgate.helper*) echo "/web|always|"; echo "/laughing_buck|no|host-command";; ps*) echo 1;; esac` });
  try { assert.deepEqual(U.parseFacts(b.sh(U.FACTS).stdout).containers, [{ name: 'web', restarts: true }]); } finally { b.end(); }
});
