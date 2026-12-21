// Installing updates on a server: the shell scripts and the parsers of their answers. Pure - server/os-update-run.js runs them.
//
// The package manager must not hang on DockGate's SSH connection: an apt that is cut in the middle leaves packages half
// configured. So a run is a script in a folder of its own on the server (/var/lib/dockgate/updates/<id>), started as a
// systemd unit (or detached, where there is no systemd), and DockGate only reads what it leaves there:
//   log, step (what it does now), why (what went wrong), pid, code (the last thing written), before / after (installed versions)
// A lost connection, a restart of Docker or of DockGate itself then changes nothing: the next look reads the result.
const { DOCKER_NAMES } = require('./os-scan');
const P = require('./security/parse');

const BASE = '/var/lib/dockgate/updates';
const MODES = ['security', 'all'];
const MIN_FREE_MB = 300, MIN_BOOT_MB = 100;
const LOG_CHUNK = 60000; // bytes of log per look

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const b64 = (s) => Buffer.from(s).toString('base64');
/** A root script as one command for a login shell of any kind; what sudo says comes back on stdout. */
const asRoot = (script) => `sh -c ${shq(`S=; [ "$(id -u)" = 0 ] || S="sudo -n"; echo ${b64(script)} | base64 -d | $S sh 2>&1`)}`;
function dirOf(id, base) { if (!/^[a-zA-Z0-9-]{1,60}$/.test(String(id))) throw new Error('Invalid run id'); return `${base}/${id}`; }

const INSTALLED = `installed() {
  if command -v dpkg-query >/dev/null 2>&1; then dpkg-query -W -f '\${db:Status-Abbrev}|\${Package}|\${Version}\\n' | sed -n 's/^ii *|//p' | tr '|' ' '
  elif command -v rpm >/dev/null 2>&1; then rpm -qa --qf '%{NAME}.%{ARCH} %{VERSION}-%{RELEASE}\\n'
  else apk info -v 2>/dev/null | sed 's/-\\([0-9][^-]*-r[0-9]*\\)$/ \\1/'; fi | sort -u
}`;

/** What runs on the server, as root. Installs nothing before its checks passed. */
function runScript(dir, { mode, docker }) {
  if (!MODES.includes(mode)) throw new Error('mode must be security or all');
  const security = mode === 'security', noDocker = docker ? 'cat' : `grep -vE '${DOCKER_NAMES}'`;
  const rpmArgs = `${security ? ' --security' : ''}${docker ? '' : " '--exclude=docker*,containerd*,moby-*,runc'"}`;
  return `export LC_ALL=C DEBIAN_FRONTEND=noninteractive HOME=/root
d=${dir}; cd /
exec >>"$d/log" 2>&1 </dev/null
echo $$ > "$d/pid"
step() { echo "$1" > "$d/step"; echo "== $1"; }
${INSTALLED}
finish() {
  if [ "$1" != 0 ] && [ ! -s "$d/why" ]; then grep -E "^(E:|Error|ERROR|dpkg: error)" "$d/log" | tail -2 > "$d/why"; fi
  installed > "$d/after"; echo "$1" > "$d/code.tmp"; mv "$d/code.tmp" "$d/code"; exit 0
}
stop() { echo "$1" > "$d/why"; echo "$1"; finish 3; }
free() { df -Pk "$1" 2>/dev/null | awk 'NR==2 { print int($4 / 1024) }'; }
installed > "$d/before"

step "Checking the server"
for x in / /var; do m=$(free $x); if [ -n "$m" ] && [ "$m" -lt ${MIN_FREE_MB} ]; then stop "Only $m MB free on $x - at least ${MIN_FREE_MB} MB are needed. Nothing was changed."; fi; done
if command -v apt-get >/dev/null 2>&1; then
  if [ -n "$(dpkg --audit 2>/dev/null)" ]; then stop "An earlier installation did not finish. Run: dpkg --configure -a - then try again. Nothing was changed."; fi
  step "Refreshing the package lists"
  apt-get -q -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 update
  sim=$(apt-get -s dist-upgrade 2>&1) || stop "$(printf "%s\\n" "$sim" | grep "^E:" | head -2 | tr "\\n" " ")Nothing was changed."
  if printf "%s\\n" "$sim" | grep -q "^Inst linux-image" && [ -d /boot ]; then m=$(free /boot); if [ -n "$m" ] && [ "$m" -lt ${MIN_BOOT_MB} ]; then stop "Only $m MB free on /boot - a new kernel does not fit. Remove old kernels first: apt-get autoremove. Nothing was changed."; fi; fi
  list=$(printf "%s\\n" "$sim" | awk '/^Inst [^ ]+ \\[/${security ? ' && /[Ss]ecurity|UbuntuESM/' : ''} { print $2 }' | ${noDocker} | tr "\\n" " " | sed 's/ *$//')
  if [ -z "$list" ]; then echo "Nothing to update"; finish 0; fi
  step "Installing the updates"
  auto=$(apt-mark showauto $list)
  apt-get -y -q --no-remove -o DPkg::Lock::Timeout=300 -o Dpkg::Use-Pty=0 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold install --only-upgrade $list; c=$?
  [ -z "$auto" ] || apt-mark auto $auto >/dev/null
  finish $c
elif command -v dnf >/dev/null 2>&1; then
  step "Installing the updates"; dnf -y upgrade --refresh${rpmArgs}; finish $?
elif command -v yum >/dev/null 2>&1; then
  step "Installing the updates"; yum -y update${rpmArgs}; finish $?
elif command -v apk >/dev/null 2>&1; then
  step "Refreshing the package lists"; apk update
  list=$(apk list -u 2>/dev/null | sed -n 's/.*\\[upgradable from: \\(.*\\)-[0-9][^-]*-r[0-9]*\\]$/\\1/p' | ${noDocker} | tr "\\n" " " | sed 's/ *$//')
  if [ -z "$list" ]; then echo "Nothing to update"; finish 0; fi
  step "Installing the updates"; apk upgrade $list; finish $?
else stop "No apt, dnf, yum or apk on this system"; fi
`;
}

/**
 * Start the run on the server; a second start of the same id leaves the first one alone. needUnit: only as a systemd
 * unit (DockGate's own machine: a process started from the helper container would end with it).
 */
function startCommand(id, opts, { base = BASE, needUnit = false } = {}) {
  const dir = dirOf(id, base), script = runScript(dir, opts);
  return asRoot(`mkdir -p ${base} && chmod 700 ${base} || exit 1
if ! mkdir ${dir} 2>/dev/null; then echo @@started; exit 0; fi
echo ${b64(script)} | base64 -d > ${dir}/run.sh
how=
if [ -d /run/systemd/system ] && command -v systemd-run >/dev/null 2>&1; then systemd-run --unit=dockgate-update-${id} sh ${dir}/run.sh </dev/null >/dev/null 2>&1 && how=unit; fi
if [ -z "$how" ]; then
  ${needUnit ? `rm -rf ${dir}; echo "systemd could not start the update on this machine - run it by hand"; exit 1` : `setsid nohup sh ${dir}/run.sh </dev/null >/dev/null 2>&1 &`}
fi
echo @@started`);
}
/** true, or throws what the server said. */
function parseStart(out) {
  if (/^@@started$/m.test(String(out))) return true;
  throw new Error(said(out) || 'The update could not be started');
}
const said = (out) => String(out || '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('@@')).slice(-2).join(' ').slice(0, 300);

/** One look at a run: is it alive, what does it do, the log from byte \`offset\` on, and at its end what changed. */
function pollCommand(id, offset, { base = BASE } = {}) {
  const dir = dirOf(id, base), from = Math.max(0, Math.floor(Number(offset) || 0));
  // "alive" is asked before "code": a run that ends in between has a code then, and is not taken for a dead one
  return asRoot(`d=${dir}
if [ ! -d $d ]; then echo @@missing; echo @@end; exit 0; fi
p=$(cat $d/pid 2>/dev/null); if [ -n "$p" ] && [ -d /proc/$p ]; then echo @@alive; fi
echo @@step; cat $d/step 2>/dev/null; echo @@code; cat $d/code 2>/dev/null; echo @@why; cat $d/why 2>/dev/null
if [ -s $d/code ]; then
  echo @@gone; awk 'NR == FNR { a[$0]; next } !($0 in a)' $d/after $d/before
  echo @@came; awk 'NR == FNR { a[$0]; next } !($0 in a)' $d/before $d/after
fi
echo @@log; tail -c +${from + 1} $d/log 2>/dev/null | head -c ${LOG_CHUNK} | base64 | tr -d '\\n'; echo
echo @@end`);
}
const pairs = (t) => String(t || '').split('\n').map(l => l.trim().split(' ')).filter(x => x.length === 2);
const bare = (n) => n.replace(/\.(x86_64|aarch64|noarch|i[3-6]86|armv7hl|ppc64le|s390x|riscv64)$/, '');

/**
 * -> { state: 'missing' | 'running' | 'silent' (no process and no result) | 'ended', code, step, why, log: Buffer, more,
 * changes: [{ name, from, to }] }. Throws what the server said when it is no answer of ours.
 */
function parsePoll(out) {
  const sec = P.sections(out);
  if (!('end' in sec)) throw new Error(('step' in sec || 'log' in sec || 'alive' in sec) ? 'The answer of the server was cut off' : said(out) || 'The server gave no answer');
  if ('missing' in sec) return { state: 'missing', code: null, step: '', why: '', log: Buffer.alloc(0), more: false, changes: [] };
  const code = /^\d+$/.test(sec.code || '') ? Number(sec.code) : null, log = Buffer.from((sec.log || '').trim(), 'base64');
  const gone = new Map(); for (const [n, v] of pairs(sec.gone)) gone.set(n, [...(gone.get(n) || []), v]);
  const changes = pairs(sec.came).map(([n, v]) => ({ name: bare(n), from: (gone.get(n) || []).shift() || null, to: v }));
  return { state: code !== null ? 'ended' : 'alive' in sec ? 'running' : 'silent', code, step: sec.step || '', why: (sec.why || '').replace(/\s*\n\s*/g, ' ').slice(0, 500), log, more: log.length >= LOG_CHUNK, changes };
}
const cleanCommand = (id, { base = BASE } = {}) => asRoot(`rm -rf ${dirOf(id, base)}`);

/** Which boot this is, the server's clock, and the containers that run with their restart policy. */
const FACTS = asRoot(`echo @@boot; echo "$(cat /proc/sys/kernel/random/boot_id) $(sed 's/.*) //' /proc/1/stat | cut -d' ' -f20)"
echo @@clock; date '+%s %H %M %S'
if command -v docker >/dev/null 2>&1 && ids=$(docker ps -q 2>/dev/null </dev/null); then
  echo @@containers; [ -z "$ids" ] || docker inspect -f '{{.Name}}|{{.HostConfig.RestartPolicy.Name}}|{{index .Config.Labels "dockgate.helper"}}' $ids 2>/dev/null </dev/null | sed 's#^/##'
else echo @@nodocker; fi
echo @@end`);
/** -> { boot, clock: { epoch, h, m, s }, containers: [{ name, restarts }] | null (Docker does not answer or is not there) } */
function parseFacts(out) {
  const sec = P.sections(out);
  if (!('end' in sec) || !sec.boot) throw new Error(said(out) || 'The server gave no answer');
  const [epoch, h, m, s] = (sec.clock || '').split(' ').map(Number);
  const containers = 'nodocker' in sec ? null : String(sec.containers || '').split('\n').map(l => l.trim().split('|')).filter(l => l[0] && !l[2]).map(([name, policy]) => { // [2]: DockGate's own helper containers
    const task = /^(.+\.\d+)\.[a-z0-9]{25}$/.exec(name); // Swarm starts a new task in its place, under a new name
    return task ? { name: task[1], restarts: true } : { name, restarts: !!policy && policy !== 'no' };
  });
  return { boot: sec.boot, clock: { epoch, h, m, s }, containers };
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** The next time the server's clock shows HH:MM, in ms. */
function nextAt(clock, time) {
  const t = TIME_RE.exec(String(time || '')); if (!t) throw P.httpError(400, 'Reboot time must be HH:MM (24-hour), e.g. 04:00');
  let sec = (Number(t[1]) * 60 + Number(t[2])) * 60 - ((clock.h * 60 + clock.m) * 60 + clock.s);
  if (sec <= 0) sec += 86400;
  return (clock.epoch + sec) * 1000;
}
/** Restart the machine in 2 seconds, so that this command can still answer. needUnit: as in startCommand. */
const rebootCommand = ({ needUnit = false } = {}) => asRoot(`if command -v systemd-run >/dev/null 2>&1 && systemd-run --on-active=2 systemctl reboot </dev/null >/dev/null 2>&1; then echo @@started; exit 0; fi
${needUnit ? 'echo "systemd could not restart this machine - restart it by hand"; exit 1' : `setsid nohup sh -c 'sleep 2; systemctl reboot 2>/dev/null || reboot || shutdown -r now' </dev/null >/dev/null 2>&1 &
echo @@started`}`);

module.exports = { MODES, TIME_RE, FACTS, rebootCommand, startCommand, parseStart, pollCommand, parsePoll, cleanCommand, parseFacts, nextAt };
