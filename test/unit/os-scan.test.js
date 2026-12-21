'use strict';
// Servers > Updates: the script that asks a server what it can update (server/os-scan.js), run for real through sh with
// stand-ins for the package managers. Their output is copied from Ubuntu 22.04, Debian 12, Rocky 9, Fedora 41 and Alpine 3.19.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const OS = require('../../server/os-scan');

const TOOLS = ['sh', 'sed', 'grep', 'sort', 'awk', 'head', 'tail', 'id', 'ls', 'cat', 'uname', 'tr'];
/** Run the scan with only `cmds` ({ name: shell body }) as package tools; files: { '/etc/os-release': text } under a root of its own. */
function scan(cmds, { files = {}, refresh = true, kernel = '5.15.0-92-generic', uid = '0' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-osscan-')), bin = path.join(dir, 'bin'), root = path.join(dir, 'root');
  fs.mkdirSync(bin); fs.mkdirSync(root);
  for (const t of TOOLS) { const at = execFileSync('sh', ['-c', `command -v ${t}`]).toString().trim(); if (at.startsWith('/')) fs.symlinkSync(at, path.join(bin, t)); }
  const put = (name, body) => { const f = path.join(bin, name); fs.rmSync(f, { force: true }); fs.writeFileSync(f, `#!/bin/sh\necho "${name} $*" >> "${dir}/calls"\n${body}\n`, { mode: 0o755 }); };
  put('uname', `echo ${kernel}`); put('id', `echo ${uid}`);
  for (const [n, b] of Object.entries(cmds)) put(n, b);
  for (const [f, t] of Object.entries(files)) { const p = path.join(root, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); }
  const r = spawnSync('/bin/sh', ['-c', OS.scanScript({ refresh, root })], { env: { PATH: bin, HOME: dir }, encoding: 'utf8', timeout: 20000 });
  const calls = fs.existsSync(`${dir}/calls`) ? fs.readFileSync(`${dir}/calls`, 'utf8').trim().split('\n') : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...OS.parseScan(r.stdout), calls, raw: r.stdout };
}
const UBUNTU = 'PRETTY_NAME="Ubuntu 22.04.4 LTS"\nID=ubuntu\n';
const INST = `Inst dpkg [1.21.1ubuntu2.6] (1.21.1ubuntu2.7 Ubuntu:22.04/jammy-updates, Ubuntu:22.04/jammy-security [amd64])
Inst tzdata [2024a-0] (2024b-0 Ubuntu:22.04/jammy-updates [all])
Inst linux-image-5.15.0-100-generic (5.15.0-100.110 Ubuntu:22.04/jammy-updates, Ubuntu:22.04/jammy-security [amd64])
Inst docker-ce [5:24.0.1-1] (5:27.0.1-1 Docker CE:jammy [amd64])
Conf dpkg (1.21.1ubuntu2.7 Ubuntu:22.04/jammy-updates [amd64])`;
const apt = ({ update = 'echo "Hit:1 http://archive.ubuntu.com jammy InRelease"', list = INST, code = 0 } = {}) => ({
  'apt-get': `case "$*" in *update*) ${update};; *-s*) cat <<'E'\nReading package lists...\n${list}\nE\nexit ${code};; esac`,
  'apt-mark': 'echo nginx',
});

test('apt: every package with its versions, which are security, Docker\'s own marked, held ones named', () => {
  const r = scan(apt(), { files: { '/etc/os-release': UBUNTU } });
  assert.equal(r.status, 'ok', r.raw); assert.equal(r.manager, 'apt'); assert.equal(r.os, 'Ubuntu 22.04.4 LTS');
  assert.equal(r.pending, 4); assert.equal(r.security, 2);
  assert.deepEqual(r.packages[0], { name: 'dpkg', from: '1.21.1ubuntu2.6', to: '1.21.1ubuntu2.7', security: true, docker: false });
  assert.deepEqual(r.packages.find(p => p.name === 'linux-image-5.15.0-100-generic').from, null, 'a new package has no old version');
  assert.equal(r.packages.find(p => p.name === 'docker-ce').docker, true);
  assert.deepEqual(r.held, ['nginx']); assert.equal(r.refreshError, null); assert.equal(r.reboot, false);
  assert.ok(!r.calls.some(c => /apt-get/.test(c) && !/update/.test(c) && !/ -s |^apt-get -s/.test(c)), `nothing is installed: ${r.calls.join(' | ')}`);
});

test('apt: "update" ends with 0 when no repository answered - the count is shown as old, with the reason', () => {
  const r = scan(apt({ update: `echo "W: Failed to fetch http://deb.debian.org/debian/dists/bookworm/InRelease  Temporary failure resolving 'deb.debian.org'"; echo "W: Some index files failed to download. They have been ignored, or old ones used instead."; exit 0`, list: '' }));
  assert.equal(r.status, 'ok'); assert.equal(r.pending, 0);
  assert.match(r.refreshError, /Temporary failure resolving 'deb\.debian\.org'/);
});

test('apt: no right to refresh the lists, and a broken package state - said, never "0 updates"', () => {
  const noSudo = scan({ ...apt(), sudo: 'echo "sudo: a password is required" >&2; exit 1' }, { uid: '1000' });
  assert.equal(noSudo.status, 'ok'); assert.equal(noSudo.pending, 4); assert.match(noSudo.refreshError, /password is required/);
  const broken = scan(apt({ list: 'E: Unmet dependencies. Try \'apt --fix-broken install\' with no packages (or specify a solution).', code: 100 }));
  assert.equal(broken.status, 'error'); assert.equal(broken.pending, null); assert.match(broken.error, /Unmet dependencies/);
});

test('dnf: exit 100 means updates, the installed version is read from rpm, "Obsoleting" is not a package', () => {
  const list = '\nalternatives.x86_64                    1.24-2.el9                         baseos\nopenssl-libs.x86_64     1:3.0.7-25.el9     baseos\nObsoleting Packages\nold-tool.x86_64  2.0-1  baseos\n    old-thing.x86_64  1.0-1  @System';
  const dnf = `case "$*" in *--security*) echo; echo "openssl-libs.x86_64     1:3.0.7-25.el9     baseos"; exit 100;; *check-update*) cat <<'E'\n${list}\nE\nexit 100;; *updateinfo*) echo "i RLBA-2022:4101 bugfix alternatives-1.20-2.el9.x86_64";; esac`;
  const rpm = 'case "$*" in *-qa*) echo "alternatives.x86_64 1.20-2.el9"; echo "openssl-libs.x86_64 3.0.7-24.el9";; *) exit 1;; esac';
  const r = scan({ dnf, rpm });
  assert.equal(r.status, 'ok', r.raw); assert.equal(r.manager, 'dnf');
  assert.deepEqual(r.packages, [
    { name: 'alternatives', from: '1.20-2.el9', to: '1.24-2.el9', security: false, docker: false },
    { name: 'openssl-libs', from: '3.0.7-24.el9', to: '1:3.0.7-25.el9', security: true, docker: false }]);
  assert.equal(r.security, 1);
});

test('dnf: a failed check is an error, not zero; without security data the number is unknown', () => {
  const bad = scan({ dnf: 'echo "Error: Failed to download metadata for repo \'baseos\': Cannot prepare internal mirrorlist"; exit 1', rpm: 'exit 1' });
  assert.equal(bad.status, 'error'); assert.equal(bad.pending, null); assert.match(bad.error, /Failed to download metadata/);
  const stream = scan({ dnf: 'case "$*" in *--security*) exit 0;; *check-update*) echo "bash.x86_64 5.1-9 baseos"; exit 100;; esac', rpm: 'exit 1' });
  assert.equal(stream.pending, 1); assert.equal(stream.security, null, 'CentOS Stream publishes no security data');
});

test('apk: names keep their dashes; security is not published by Alpine', () => {
  const r = scan({ apk: 'case "$*" in *update*) echo "OK: 23041 distinct packages available";; *) echo "busybox-binsh-1.36.1-r21 x86_64 {busybox} (GPL-2.0-only) [upgradable from: busybox-binsh-1.36.1-r20]";; esac' });
  assert.equal(r.manager, 'apk'); assert.equal(r.security, null);
  assert.deepEqual(r.packages, [{ name: 'busybox-binsh', from: '1.36.1-r20', to: '1.36.1-r21', security: false, docker: false }]);
  assert.match(scan({ apk: 'case "$*" in *update*) echo "ERROR: unable to select packages"; exit 1;; esac' }).refreshError, /unable to select/);
});

test('a system without a known package manager, and an answer that was cut off, are named', () => {
  const r = scan({ zypper: '' }, { files: { '/etc/os-release': 'PRETTY_NAME="openSUSE Leap 16.0"\n' } });
  assert.equal(r.status, 'unsupported'); assert.equal(r.os, 'openSUSE Leap 16.0'); assert.equal(r.pending, null);
  const cut = OS.parseScan('@@os\nUbuntu\n@@mgr\napt\n@@list\n');
  assert.equal(cut.status, 'error'); assert.equal(cut.pending, null); assert.match(cut.error, /cut off|did not finish/);
  assert.equal(OS.parseScan('').status, 'error');
});

test('reboot: what the system asks for, with the packages; a newer kernel of the same kind that is not running yet', () => {
  const asked = scan(apt(), { files: { '/var/run/reboot-required': '*** System restart required ***', '/var/run/reboot-required.pkgs': 'libc6\nlinux-base\nlibc6\n' } });
  assert.equal(asked.reboot, true); assert.deepEqual(asked.rebootWhy, ['libc6', 'linux-base']);
  const boot = (...v) => Object.fromEntries(v.map(x => [`/boot/vmlinuz-${x}`, '']));
  const k = scan(apt(), { files: boot('5.15.0-92-generic', '5.15.0-100-generic', '6.8.0-1-aws') });
  assert.equal(k.reboot, true); assert.deepEqual(k.rebootWhy, ['new kernel 5.15.0-100-generic (running 5.15.0-92-generic)']);
  assert.equal(scan(apt(), { files: boot('5.15.0-92-generic', '6.8.0-1-aws') }).reboot, false, 'another kind of kernel is not the next one');
  const d13 = scan(apt(), { kernel: '6.12.9+deb13-amd64', files: boot('6.12.9+deb13-amd64', '6.12.41+deb13-amd64', '6.12.41+deb13-cloud-amd64') });
  assert.deepEqual(d13.rebootWhy, ['new kernel 6.12.41+deb13-amd64 (running 6.12.9+deb13-amd64)']);
  assert.equal(scan(apt()).reboot, false, 'a container has no kernel of its own');
});

test('reboot on the RHEL family: needs-restarting and rpm\'s newest kernel; a tool that fails is not a "yes"', () => {
  const dnf = 'exit 0';
  const nr = scan({ dnf, rpm: 'exit 1', 'needs-restarting': 'echo "Core libraries or services have been updated since boot-up:"; echo "  * glibc"; echo; echo "Reboot is required to fully utilize these updates."; exit 1' });
  assert.equal(nr.reboot, true); assert.deepEqual(nr.rebootWhy, ['glibc']);
  assert.equal(scan({ dnf, rpm: 'exit 1', 'needs-restarting': 'echo "Error: could not open the rpm database"; exit 1' }).reboot, false);
  const rpm = 'case "$*" in "-q kernel-core-5.14.0-362.el9.x86_64") echo ok;; *--last*) echo "kernel-core-5.14.0-427.el9.x86_64   Mon 01 Dec 2026"; echo "kernel-core-5.14.0-362.el9.x86_64  Mon 01 Jan 2026";; *) exit 1;; esac';
  assert.deepEqual(scan({ dnf, rpm }, { kernel: '5.14.0-362.el9.x86_64' }).rebootWhy, ['new kernel 5.14.0-427.el9.x86_64 (running 5.14.0-362.el9.x86_64)']);
});

test('a newer Ubuntu release is only named; without refresh nothing is asked from the repositories', () => {
  const rel = "\n*** New release '24.04.1 LTS' available.\nRun 'do-release-upgrade' to upgrade to it.\n";
  const r = scan(apt(), { refresh: false, files: { '/var/lib/ubuntu-release-upgrader/release-upgrade-available': rel } });
  assert.equal(r.release, '24.04.1 LTS');
  assert.ok(!r.calls.some(c => /update/.test(c)), r.calls.join(' | '));
});
