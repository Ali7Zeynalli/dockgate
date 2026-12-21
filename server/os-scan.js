// What a server can update: one shell script that asks it (apt, dnf, yum or apk) and the parser of its answer.
// Pure - no SSH and no database; server/os-updates.js runs it on every server, Software > Auto updates on one.
//
// The script installs nothing. With refresh it brings the package lists up to date (apt-get update and the like),
// which needs root or sudo without a password; without that right the lists the server has are read, and that is said.
// A failure is always an answer of its own: a server that could not be asked must not read as "0 updates".
const P = require('./security/parse');

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Does the server want a restart? Prints @@reboot, "yes", and why: "pkg <name>" or "kernel <running> <installed>".
 * Not every system leaves /var/run/reboot-required (Debian without unattended-upgrades does not), so the newest
 * installed kernel is compared with the running one - of the same kind only (generic, aws, cloud-amd64), as another
 * kind installed next to it is not what the server starts next.
 * deep: also ask dnf's own plugin where the needs-restarting command is not installed (about a second).
 */
const rebootPart = ({ root = '', deep = false } = {}) => `echo @@reboot
r=$(uname -r)
if [ -f ${root}/var/run/reboot-required ]; then echo yes; sort -u ${root}/var/run/reboot-required.pkgs 2>/dev/null | head -20 | sed "s/^/pkg /"; fi
o=
if command -v needs-restarting >/dev/null 2>&1; then o=$(needs-restarting -r 2>&1 </dev/null)
${deep ? 'elif command -v dnf >/dev/null 2>&1; then o=$(dnf -q -C needs-restarting -r 2>&1 </dev/null)\n' : ''}fi
if printf "%s\\n" "$o" | grep -qi "reboot is required"; then echo yes; printf "%s\\n" "$o" | sed -n "s/^ *\\* */pkg /p" | head -20; fi
kind() { printf "%s\\n" "$1" | sed -E "s/^[^-]*(-[0-9][^-]*)?-//"; }
n=
if command -v rpm >/dev/null 2>&1; then
  for k in kernel-core kernel; do
    if [ -z "$n" ] && rpm -q "$k-$r" >/dev/null 2>&1; then n=$(rpm -q --last "$k" 2>/dev/null | head -1 | awk "{print \\$1}" | sed "s/^$k-//"); fi
  done
elif [ -e "${root}/boot/vmlinuz-$r" ]; then
  f=$(kind "$r")
  n=$(ls ${root}/boot | sed -n "s/^vmlinuz-//p" | while read -r v; do [ "$(kind "$v")" = "$f" ] && echo "$v"; done | sort -V | tail -1)
fi
if [ -n "$n" ] && [ "$n" != "$r" ]; then echo yes; echo "kernel $r $n"; fi`;

/** The script, for sh. refresh: bring the package lists up to date first. root: a folder to read /etc, /var, /boot from (tests). */
const scanScript = ({ refresh = true, root = '' } = {}) => `export LC_ALL=C
S=; [ "$(id -u)" = 0 ] || S="sudo -n"
echo @@os; sed -n "s/^PRETTY_NAME=//p" ${root}/etc/os-release 2>/dev/null | tr -d "\\"" | head -1
m=; for x in apt-get dnf yum apk; do if command -v $x >/dev/null 2>&1; then m=$x; break; fi; done
echo @@mgr; echo "\${m%-get}"
refreshed() { echo @@refresh; printf "%s\\n" "$o" | grep -E "^(E:|W: Failed|W: GPG|ERROR|Error|sudo:)|not found|not allowed" | head -10; [ $c = 0 ] || echo "code $c"; }
case "$m" in
apt-get)
  ${refresh ? 'o=$($S apt-get -q -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 update 2>&1 </dev/null); c=$?; refreshed' : ':'}
  o=$(apt-get -s dist-upgrade 2>&1 </dev/null); c=$?
  echo @@list; printf "%s\\n" "$o" | grep -E "^(Inst |E:)"; echo @@listcode; echo $c
  echo @@held; apt-mark showhold 2>/dev/null;;
dnf|yum)
  f=; ${refresh ? '[ "$m" = dnf ] && f=--refresh; ' : ''}T=$S
  o=$($T $m -q $f check-update 2>&1 </dev/null); c=$?
  if [ -n "$S" ] && [ $c != 0 ] && [ $c != 100 ]; then T=; o=$($m -q $f check-update 2>&1 </dev/null); c=$?; fi
  echo @@list; printf "%s\\n" "$o"; echo @@listcode; echo $c
  o=$($T $m -q --security check-update 2>&1 </dev/null); c=$?
  echo @@sec; printf "%s\\n" "$o"; echo @@seccode; echo $c
  echo @@advisories; if [ "$m" = dnf ]; then $T dnf -q updateinfo list --all 2>/dev/null </dev/null; else $T yum -q updateinfo list all 2>/dev/null </dev/null; fi | head -3
  echo @@installed; rpm -qa --qf "%{NAME}.%{ARCH} %{VERSION}-%{RELEASE}\\n" 2>/dev/null;;
apk)
  ${refresh ? 'o=$($S apk update 2>&1 </dev/null); c=$?; refreshed' : ':'}
  o=$(apk list -u 2>&1 </dev/null); c=$?
  echo @@list; printf "%s\\n" "$o"; echo @@listcode; echo $c;;
esac
echo @@release; sed -n "s/.*New release .\\([0-9][^ ]*\\( LTS\\)\\{0,1\\}\\). available.*/\\1/p" ${root}/var/lib/ubuntu-release-upgrader/release-upgrade-available 2>/dev/null | head -1
${rebootPart({ root, deep: true })}
echo @@end`;

/** The script as one command line for a login shell of any kind. */
const scanCommand = (opts) => `sh -c ${shq(scanScript(opts))}`;
/** Only the restart question (Server > Status > Overview, Access & SSH). */
const rebootCommand = () => `sh -c ${shq(`export LC_ALL=C\n${rebootPart()}`)}`;

const lines = (t) => String(t || '').split('\n').map(l => l.trim()).filter(Boolean);
// Updating these can restart the Docker service, and with it the containers.
const DOCKER_NAMES = '^(docker|docker-(ce|engine|io|cli|compose|buildx).*|docker[.]io|containerd([.]io)?|moby-.*|runc)$'; // also read by grep -E
const DOCKER_PKG = new RegExp(DOCKER_NAMES);
const pkg = (name, from, to, security) => ({ name, from: from || null, to, security: !!security, docker: DOCKER_PKG.test(name) });

function aptList(text) {
  const out = [];
  for (const l of lines(text)) {
    const m = /^Inst (\S+)(?: \[([^\]]*)\])? \((\S+) ?(.*)$/.exec(l);
    if (m) out.push(pkg(m[1], m[2], m[3], /security|UbuntuESM/i.test(m[4])));
  }
  return out;
}
/** name.arch  version  repository - until "Obsoleting Packages"; notes and warnings are not three columns. */
function rpmLines(text) {
  const out = [];
  for (const l of lines(text)) {
    if (/^Obsoleting Packages/i.test(l)) break;
    const m = /^(\S+)\.(x86_64|aarch64|noarch|i[3-6]86|armv7hl|ppc64le|s390x|riscv64)\s+(\S+)\s+(\S+)$/.exec(l);
    if (m) out.push({ key: `${m[1]}.${m[2]}`, name: m[1], to: m[3] });
  }
  return out;
}
function apkList(text) {
  const out = [];
  for (const l of lines(text)) {
    const m = /^(.+)-(\d[^-\s]*-r\d+)\s.*\[upgradable from: (.+)-(\d[^-\s]*-r\d+)\]$/.exec(l);
    if (m) out.push(pkg(m[1], m[4], m[2], false));
  }
  return out;
}

/** The last lines that say what went wrong, short enough for a table. */
function reason(text, fallback) {
  const all = lines(text), bad = all.filter(l => /^(E:|Error|ERROR|sudo:)|not found|not allowed|fail/i.test(l));
  return (bad.length ? bad : all).slice(0, 2).join(' ').slice(0, 300) || fallback;
}

/** @@reboot -> { reboot, rebootWhy: [text] } */
function parseReboot(text) {
  const all = lines(text), why = [];
  for (const l of all) {
    const k = /^kernel (\S+) (\S+)$/.exec(l), p = /^pkg (\S+)/.exec(l);
    if (k) why.push(`new kernel ${k[2]} (running ${k[1]})`); else if (p) why.push(p[1]);
  }
  return { reboot: all.includes('yes'), rebootWhy: [...new Set(why)] };
}

/**
 * The script's answer -> { status: 'ok' | 'error' | 'unsupported', os, manager, packages, pending, security, held,
 * refreshError, error, release, reboot, rebootWhy }. pending is null unless status is ok; security is null where the
 * system publishes no security data (Alpine, CentOS Stream).
 */
function parseScan(stdout) { return fromSections(P.sections(stdout)); }

function fromSections(sec) {
  const manager = (sec.mgr || '').trim();
  const out = { status: 'ok', os: (sec.os || '').trim() || null, manager: manager || null, packages: [], pending: null, security: null, held: lines(sec.held),
    refreshError: null, error: null, release: (sec.release || '').trim() || null, ...parseReboot(sec.reboot) };
  const fail = (error) => ({ ...out, status: 'error', packages: [], error });
  if (!('mgr' in sec) || !('end' in sec)) return fail('The check did not finish: the answer of the server was cut off');
  if (!manager) return { ...out, status: 'unsupported', error: 'No apt, dnf, yum or apk on this system' };
  const refresh = lines(sec.refresh);
  if (refresh.length) out.refreshError = reason(refresh.filter(l => !/^code \d+$/.test(l)).join('\n'), `The package lists could not be refreshed (exit ${refresh.join(' ').replace(/\D/g, '')})`);
  const code = Number((sec.listcode || '').trim() || NaN), rpm = manager === 'dnf' || manager === 'yum';
  if (!(code === 0 || (rpm && code === 100))) return fail(reason(sec.list, `${manager} ended with exit ${sec.listcode || '?'}`));
  if (manager === 'apt') { out.packages = aptList(sec.list); out.security = out.packages.filter(p => p.security).length; }
  else if (rpm) {
    const have = new Map(lines(sec.installed).map(l => l.split(' ')));
    const secCode = Number(sec.seccode), known = (secCode === 0 || secCode === 100) && lines(sec.advisories).length > 0;
    const secure = new Set(known ? rpmLines(sec.sec).map(p => p.key) : []);
    out.packages = rpmLines(sec.list).map(p => pkg(p.name, have.get(p.key), p.to, secure.has(p.key)));
    out.security = known ? out.packages.filter(p => p.security).length : null;
    if (code === 100 && !out.packages.length) return fail(`${manager} reports updates, but its list could not be read`);
  } else out.packages = apkList(sec.list);
  out.pending = out.packages.length;
  return out;
}

module.exports = { DOCKER_NAMES, scanScript, scanCommand, rebootCommand, rebootPart, parseScan, fromSections, parseReboot };
