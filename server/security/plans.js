// Command builders for the server-security features. Every command the security worker runs is built
// HERE from validated values only (usernames match USERNAME_RE, ports are integers, keys / file contents
// travel base64-encoded) - the UI never sends shell.
//
// `{{S}}` is the privilege prefix: the worker replaces it with "" when logged in as root and with
// "sudo -n " otherwise. Rollback scripts run as root (systemd-run / nohup under sudo), so they never
// contain {{S}}.
//
// A "plan" is { steps: [ { label, cmd } | { label, test: {...} } ], rollback? } - see worker.js.
const P = require('./parse');

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const writeFile = (path, content, mode) =>
  `echo ${b64(content)} | base64 -d | {{S}}tee ${path} >/dev/null && {{S}}chmod ${mode} ${path}`;

const DROPIN = '/etc/ssh/sshd_config.d/10-dockgate-access.conf';
const STATE_DIR = '/var/lib/dockgate';
// sudo skips sudoers.d files whose name has a "." (and ones ending in "~"), so "ali.zeynalli" gets
// 90-dockgate-ali_zeynalli. Must match parse.dockgateSudoersName.
const sudoersFile = (u) => `/etc/sudoers.d/${P.dockgateSudoersName(u)}`;
// sudo's own messages, untranslated ("is not allowed", "may run") - checks and the parser match them.
const SUDO_LIST = (u) => `{{S}}env LC_ALL=C sudo -l -U ${u}`;

// ---------------------------------------------------------------- read scripts (one round trip each)
const SSHD_T = "{{S}}sshd -T 2>/dev/null | grep -iE '^(port|permitrootlogin|passwordauthentication|kbdinteractiveauthentication|maxauthtries|clientaliveinterval|clientalivecountmax|x11forwarding|logingracetime|channeltimeout) '";
const LEGACY = '/etc/ssh/sshd_config.d/99-dockgate.conf'; // pre-2.6 hardening file, merged into DROPIN

const READ_ACCESS = [
  'echo @@uid; id -u',
  `echo @@sshdT; ${SSHD_T}`,
  `echo @@dropin; {{S}}cat ${DROPIN} 2>/dev/null`,
  `echo @@legacy; {{S}}cat ${LEGACY} 2>/dev/null`,
  'echo @@sshver; ssh -V 2>&1 | head -1',
  "echo @@include; grep -iE '^[[:space:]]*Include[[:space:]]' /etc/ssh/sshd_config 2>/dev/null",
  'echo @@reboot; { [ -f /var/run/reboot-required ] && echo yes; command -v needs-restarting >/dev/null 2>&1 && { {{S}}needs-restarting -r >/dev/null 2>&1 || echo yes; }; } ; true',
].join('; ');

const READ_FIREWALL = [
  'echo @@ufwbin; command -v ufw',
  'echo @@ufw; {{S}}ufw status numbered 2>/dev/null',
  'echo @@firewalld; {{S}}firewall-cmd --state 2>/dev/null',
  // the address DockGate connects from, as this server sees it (for the "DockGate's IP" source and the SSH guard)
  'echo @@me; echo "$SSH_CONNECTION" | cut -d" " -f1',
  "echo @@ufw6; grep -E '^IPV6=' /etc/default/ufw 2>/dev/null",
  "echo @@ufwv; {{S}}ufw status verbose 2>/dev/null | grep -i '^Default:'",
  // firewalld: default zone rules + the ports behind each enabled service (rich rules reference services too)
  'echo @@fwd; {{S}}firewall-cmd --list-all 2>/dev/null',
  "echo @@fwdsvc; if {{S}}firewall-cmd --state >/dev/null 2>&1; then for s in $({{S}}firewall-cmd --list-services 2>/dev/null) $({{S}}firewall-cmd --list-rich-rules 2>/dev/null | sed -n 's/.*service name=\"\\([^\"]*\\)\".*/\\1/p'); do echo \"$s $({{S}}firewall-cmd --permanent --service=\"$s\" --get-ports 2>/dev/null)\"; done; fi",
  "echo @@iso; {{S}}grep -c 'BEGIN DOCKGATE-DOCKER' /etc/ufw/after.rules 2>/dev/null",
  'echo @@ss; if command -v ss >/dev/null 2>&1; then {{S}}ss -H -tulpn 2>/dev/null; else {{S}}netstat -tulpn 2>/dev/null | tail -n +3; fi',
  "echo @@docker; {{S}}docker ps --format '{{.Names}}|{{.Ports}}' 2>/dev/null",
  `echo @@sshdT; ${SSHD_T}`,
].join('; ');

// root, regular accounts (1000-59999) and older/hand-made accounts below 1000 that have a login shell -
// parse.usersState keeps the latter only with a password or a key (or above UID_MIN).
const HUMAN_USERS = "getent passwd | awk -F: '$3==0 || ($3>=1000 && $3<60000) || ($3>0 && $3<60000 && $7 !~ /(nologin|false|sync|shutdown|halt)$/)'";
const READ_USERS = [
  `echo @@passwd; ${HUMAN_USERS}`,
  "echo @@logindefs; grep -E '^UID_MIN' /etc/login.defs 2>/dev/null",
  // per-user SSH rules live in DockGate's drop-in; they need OpenSSH 8.2+
  `echo @@dropin; {{S}}cat ${DROPIN} 2>/dev/null`,
  'echo @@sshver; ssh -V 2>&1 | head -1',
  // login shells a user may get (Users > Account > Shell)
  // nologin by path: a non-root PATH lacks /usr/sbin, and Debian's /etc/shells does not list it
  'echo @@shells; cat /etc/shells 2>/dev/null; for p in /usr/sbin/nologin /sbin/nologin; do [ -x "$p" ] && { echo "$p"; break; }; done',
  // Every group: a "%devops ALL=..." sudoers line grants sudo to devops' members.
  'echo @@groups; getent group',
  "echo @@sudoersd; {{S}}ls /etc/sudoers.d/ 2>/dev/null",
  // What sudo itself grants each user (covers cloud-init's file, /etc/sudoers lines, aliases), and the
  // non-comment sudoers lines so the table can say where it comes from. Empty when sudo is not installed.
  `echo @@sudol; ${HUMAN_USERS} | cut -d: -f1 | while read -r u; do echo "## $u"; ${SUDO_LIST('"$u"')} 2>/dev/null; done`,
  "echo @@sudosrc; {{S}}grep -HnE '^[[:space:]]*[^#[:space:]]' /etc/sudoers /etc/sudoers.d/* 2>/dev/null",
  // name : first char of the hash (never the hash) : account expiry : last password change : max days
  "echo @@shadow; {{S}}getent shadow | awk -F: '{print $1\":\"substr($2,1,1)\":\"$8\":\"$3\":\"$5}'",
  'echo @@lastlog; lastlog 2>/dev/null | tail -n +2',
  `echo @@sshd; ${SSHD_T}`,
  `${HUMAN_USERS} | awk -F: '{print $1":"$6}' | while IFS=: read -r u h; do echo "@@keys $u"; {{S}}cat "$h/.ssh/authorized_keys" 2>/dev/null; done`,
].join('; ');

/**
 * Open SSH sessions (security/activity parseSessions). user:32 - ps cuts user names to 8 characters otherwise;
 * {{S}} - with /proc mounted hidepid a non-root user sees only its own processes.
 */
const READ_SESSIONS = 'echo @@ps; {{S}}ps -eo pid=,user:32=,etimes=,args= 2>/dev/null; echo @@who; who 2>/dev/null';

/**
 * Account alerts (security/users-watch): the users, their authorized_keys and root's SSH logins since sinceSec
 * (epoch seconds). Everything privileged runs in ONE {{S}}sh -c (one sudo log line per look, not one per file).
 * @@keyerr <user>: the key file exists but could not be read (keep the last known keys). @@end: the read
 * finished - without it (timeout, sudo refused, cut off) the look is not trusted.
 * Root logins: journald when it answers (root-run sshd only, _UID=0 - a local user cannot pose as sshd there;
 * precise times), else the rsyslog files.
 */
function readWatchScript(sinceSec) {
  if (!Number.isInteger(sinceSec) || sinceSec < 0) throw P.httpError(400, 'Invalid time');
  const root = "grep -E 'sshd(-session)?\\[[0-9]+\\]: Accepted [^ ]+ for root from '";
  const inner = [
    `echo @@passwd; ${HUMAN_USERS};`,
    "echo @@logindefs; grep -E '^UID_MIN' /etc/login.defs 2>/dev/null;",
    `${HUMAN_USERS} | awk -F: '{print $1":"$6}' | while IFS=: read -r u h; do echo "@@keys $u"; f="$h/.ssh/authorized_keys"; if [ -e "$f" ]; then cat "$f" 2>/dev/null || echo "@@keyerr $u"; fi; done;`,
    'echo @@tz; date +%z; echo @@root;',
    'if command -v journalctl >/dev/null 2>&1 && [ -n "$(journalctl -q -n 1 --no-pager 2>/dev/null)" ];',
    `then journalctl -q _COMM=sshd _COMM=sshd-session _UID=0 --since @${sinceSec} -o short-iso-precise --no-pager 2>/dev/null | ${root} | tail -n 200;`,
    `else cat /var/log/auth.log /var/log/secure 2>/dev/null | ${root} | tail -n 200; fi;`,
    'echo @@end',
  ].join(' ');
  return `{{S}}sh -c ${shq(inner)}`;
}

const ACTIVITY_LINES = 2000;
/**
 * One user's SSH login and sudo lines of the last 30 days (security/activity parsers), filtered to that user
 * on the server BEFORE the cap (DockGate's own logins and brute force would fill it otherwise).
 * Files when rsyslog writes them (rotated and .gz ones too, oldest first - journald may keep only this boot,
 * e.g. RHEL), else journald: root-run sshd only (_UID=0, so a renamed program cannot pose as sshd), newest
 * first, stopping at the cap. @@src = file | journal | none; @@tz = the server's UTC offset for syslog times.
 */
function readActivityScript(name) {
  if (!P.validExistingUsername(name)) throw P.httpError(400, 'Invalid username');
  const u = name.replace(/\./g, '\\.');
  const login = `grep -E 'sshd(-session)?\\[[0-9]+\\]: (Accepted [^ ]+ for |Failed [^ ]+ for (invalid user )?|Invalid user )${u} from '`;
  const sudo = `grep -E 'sudo(\\[[0-9]+\\])?: +${u} : '`;
  const files = `{{S}}sh -c 'for f in $(ls -1tr /var/log/auth.log* /var/log/secure* 2>/dev/null); do case "$f" in *.gz) zcat "$f";; *) cat "$f";; esac; done' 2>/dev/null`;
  return [
    'echo @@tz; date +%z;',
    'if {{S}}test -e /var/log/auth.log || {{S}}test -e /var/log/secure; then', // Debian has no secure, RHEL no auth.log
    `echo @@src; echo file; echo @@auth; ${files} | ${login} | tail -n ${ACTIVITY_LINES}; echo @@sudo; ${files} | ${sudo} | tail -n ${ACTIVITY_LINES};`,
    'elif command -v journalctl >/dev/null 2>&1 && [ -n "$({{S}}journalctl -q -n 1 --no-pager 2>/dev/null)" ]; then',
    `echo @@src; echo journal; echo @@auth; {{S}}journalctl -q -r _COMM=sshd _COMM=sshd-session _UID=0 --since '30 days ago' -o short-iso --no-pager 2>/dev/null | ${login} | head -n ${ACTIVITY_LINES};`,
    `echo @@sudo; {{S}}journalctl -q -r _COMM=sudo --since '30 days ago' -o short-iso --no-pager 2>/dev/null | ${sudo} | head -n ${ACTIVITY_LINES};`,
    'else echo @@src; echo none; fi',
  ].join(' ');
}

/**
 * End one SSH session: on the server, the pid must still be <user>'s sshd session process on that terminal (it
 * could have ended and the number been reused) - then SIGHUP closes the connection. Throws 400 on bad input.
 */
function endSessionPlan(pid, user, tty) {
  if (!Number.isInteger(pid) || pid <= 1) throw P.httpError(400, 'Invalid session');
  if (!P.validExistingUsername(user)) throw P.httpError(400, 'Invalid username');
  if (!/^[A-Za-z0-9/]{1,32}$/.test(String(tty))) throw P.httpError(400, 'Invalid terminal');
  const u = user.replace(/\./g, '\\.');
  return { steps: [{ label: `End ${user}'s session on ${tty}`, cmd: `T=$({{S}}ps -o user:32=,args= -p ${pid} 2>/dev/null); echo "$T" | grep -Eq '^[[:space:]]*${u}[[:space:]]+sshd(-session)?: ${u}@${tty}(,|$)' || { echo "the session is gone or changed"; exit 1; }; {{S}}kill -HUP ${pid}` }] };
}

/**
 * End every login session of a user: logind's (shells, tmux started in them) and each sshd session. Services
 * and containers that run as the same uid are left alone (pkill -u would kill them). Checked after.
 */
function endAllSessionsPlan(user) {
  if (!P.validExistingUsername(user)) throw P.httpError(400, 'Invalid username');
  const sessions = `{{S}}ps -eo pid=,user:32=,args= 2>/dev/null | awk -v u=${user} '$2==u && $3 ~ /^sshd(-session)?:$/ {print $1}'`;
  return {
    steps: [{
      label: `End every session of ${user}`,
      cmd: `if command -v loginctl >/dev/null 2>&1 && loginctl show-user ${user} >/dev/null 2>&1; then {{S}}loginctl terminate-user ${user}; fi; ` +
        `for p in $(${sessions}); do {{S}}kill -HUP "$p"; done; sleep 1; ` +
        `[ -n "$(${sessions})" ] && { echo "a session of ${user} is still open"; exit 1; }; true`,
    }],
  };
}

/**
 * Offboard a user in one go, in this order: lock (no new logins), end its sessions, remove its SSH keys (comment
 * lines kept; the old file is copied to /var/lib/dockgate/offboard/<user>.authorized_keys.<time> for an undo),
 * revoke sudo from every changeable source, leave the docker group, stop reading logs. The account and its home
 * are kept.
 * sources: parse.usersState sudoSources (/etc/sudoers throws 400); docker / logs: whether to revoke those.
 */
function offboardPlan(u, { sources = [], docker = false, logs = false } = {}) {
  if (!P.validExistingUsername(u)) throw P.httpError(400, 'Invalid username');
  // keysFileCmd does the root-safe rewrite; the backup is the checked copy (`old`), kept in a root-only
  // directory outside the home.
  const keys = keysFileCmd(u,
    `install -d -m 700 /var/lib/dockgate/offboard && cat old > "/var/lib/dockgate/offboard/${u}.authorized_keys.$(date +%Y%m%d%H%M%S)" || exit 1; ` +
    `grep -E '^[[:space:]]*(#|$)' old > new; [ $? -le 1 ] || exit 1;`, { skipIfMissing: true });
  const steps = [
    lockPlan(u, true).steps[0],
    endAllSessionsPlan(u).steps[0],
    { label: `Remove the SSH keys of ${u}`, cmd: keys },
    sudoLevelPlan(u, 'none', sources).steps[0],
  ];
  if (docker) steps.push({ label: 'Leave the docker group', cmd: revokeDockerCmd(u) });
  if (logs) steps.push(logsAccessPlan(u, false).steps[0]);
  return { steps };
}

/** Only DockGate's sshd drop-in (per-user SSH rules) - e.g. before creating a user. */
const READ_DROPIN = `echo @@dropin; {{S}}cat ${DROPIN} 2>/dev/null`;

const READ_POSTURE = `${READ_ACCESS}; ${READ_FIREWALL.replace('echo @@sshdT; ' + SSHD_T, 'true')}; echo @@sudoersd; {{S}}ls /etc/sudoers.d/ 2>/dev/null`;

/** Read one user's authorized_keys (for key removal). */
const readKeysScript = (u) => `H=$(getent passwd ${u} | cut -d: -f6); {{S}}cat "$H/.ssh/authorized_keys" 2>/dev/null; true`;

// ---------------------------------------------------------------- building blocks
const SSHD_RELOAD_ROOT = [
  'R=0',
  'if systemctl is-active --quiet ssh.socket 2>/dev/null; then systemctl daemon-reload && systemctl restart ssh.socket || R=1; fi',
  'if systemctl is-active --quiet ssh 2>/dev/null; then systemctl reload ssh || R=1',
  'elif systemctl is-active --quiet sshd 2>/dev/null; then systemctl reload sshd || R=1',
  'elif command -v rc-service >/dev/null 2>&1 && rc-service sshd status >/dev/null 2>&1; then rc-service sshd reload || R=1',
  'elif [ -f /run/sshd.pid ]; then kill -HUP "$(cat /run/sshd.pid)" || R=1',
  'elif [ -f /var/run/sshd.pid ]; then kill -HUP "$(cat /var/run/sshd.pid)" || R=1; fi',
  '[ "$R" = 0 ]',
].join('; ');
/** Reload sshd (root-native text) wrapped for the connection user. */
const sshdReload = () => `{{S}}sh -c ${shq(SSHD_RELOAD_ROOT)}`;

function shq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

const ENSURE_SUDO = 'command -v sudo >/dev/null 2>&1 || { if command -v apt-get >/dev/null 2>&1; then {{S}}env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y sudo; elif command -v dnf >/dev/null 2>&1; then {{S}}dnf -y install sudo; elif command -v yum >/dev/null 2>&1; then {{S}}yum -y install sudo; elif command -v apk >/dev/null 2>&1; then {{S}}apk add sudo; else echo "sudo is not installed and no package manager was found"; exit 1; fi; }';

const createUserCmd = (u) => [
  `if id -u ${u} >/dev/null 2>&1; then echo "user ${u} exists"; `,
  `elif command -v useradd >/dev/null 2>&1; then {{S}}useradd -m -s /bin/bash ${u}; `,
  `else {{S}}adduser -D -s /bin/sh ${u} && echo "${u}:*" | {{S}}chpasswd -e; fi`,
].join('');

const sudoersCmd = (u) =>
  `${ENSURE_SUDO} && ${writeFile(sudoersFile(u), `# Managed by DockGate\n${u} ALL=(ALL) NOPASSWD:ALL\n`, '0440')} && { {{S}}visudo -cf ${sudoersFile(u)} >/dev/null || { {{S}}rm -f ${sudoersFile(u)}; echo "sudoers validation failed"; exit 1; }; }` +
  ` && { ${SUDO_LIST(u)} 2>/dev/null | grep -q 'may run' || { echo "sudo did not take effect for ${u}"; exit 1; }; }`;

// Sudoers paths and group names come from the server (parse.usersState sudoSources) - they reach a shell
// command only when they are plain names.
const SUDOERS_D_FILE_RE = /^\/etc\/sudoers\.d\/[A-Za-z0-9_-]{1,128}$/; // the names sudo reads
const GROUP_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$/;
const leaveGroupCmd = (u, g) =>
  `if id -nG ${u} | grep -qw ${g}; then {{S}}gpasswd -d ${u} ${g} >/dev/null 2>&1 || {{S}}delgroup ${u} ${g} >/dev/null 2>&1; fi`;
// Comment out only the lines that grant to this user, keep a backup, and put it back if visudo rejects the result.
const disableSudoersLinesCmd = (u, f) => {
  const userRe = u.replace(/\./g, '\\.');
  return `{{S}}cp -p ${f} ${f}.dockgate-bak && {{S}}sed -i -E 's/^([[:space:]]*${userRe}[[:space:]])/# disabled by DockGate: \\1/' ${f} && {{S}}chmod 0440 ${f} && ` +
    `{ {{S}}visudo -c >/dev/null 2>&1 && {{S}}rm -f ${f}.dockgate-bak || { {{S}}mv ${f}.dockgate-bak ${f}; echo "sudoers check failed - ${f} restored"; exit 1; }; }`;
};

/**
 * Revoke sudo from every source DockGate may change: its own file, the sudo/wheel/admin groups, any group
 * from a %group line, and this user's lines in other sudoers.d files (cloud-init's). /etc/sudoers itself is
 * refused (400). Afterwards sudo must say the user is not allowed (when sudo is installed).
 * sources: parse.usersState sudoSources.
 */
function revokeSudoCmd(u, sources = [], { keepDockgate = false, check = true } = {}) {
  // keepDockgate/check: used by sudoLevelPlan, which removes the OTHER sources and then writes DockGate's file.
  const parts = [`${keepDockgate ? '' : `{{S}}rm -f ${sudoersFile(u)}; `}for g in sudo wheel admin; do ${leaveGroupCmd(u, '"$g"')}; done; true`];
  for (const s of sources) {
    if (s.kind === 'sudoers') throw P.httpError(400, `Sudo for ${u} comes from /etc/sudoers - remove it there with visudo.`);
    if (s.kind === 'group') {
      if (!GROUP_RE.test(String(s.group))) throw P.httpError(400, 'Invalid group name in the sudoers configuration');
      parts.push(`${leaveGroupCmd(u, s.group)}; true`);
    }
    if (s.kind === 'file') {
      if (!SUDOERS_D_FILE_RE.test(String(s.path))) throw P.httpError(400, 'Unexpected sudoers file name - change it by hand with visudo');
      if (s.path !== sudoersFile(u)) parts.push(disableSudoersLinesCmd(u, s.path));
    }
  }
  if (check) parts.push(`if command -v sudo >/dev/null 2>&1; then ${SUDO_LIST(u)} 2>/dev/null | grep -q 'is not allowed' || { echo "sudo is still granted to ${u}"; exit 1; }; fi`);
  return parts.join('; ');
}

// Sudo levels written to DockGate's file. "services": start / stop / restart of NAMED services only - exact
// arguments, no wildcard (a "*" also matches options, targets like reboot/rescue, templates like modprobe@ and
// debug-shell.service). systemctl status / edit are never offered (pager / editor give a root shell).
const SYSTEMCTL_PATHS = ['/usr/bin/systemctl', '/bin/systemctl'];
const UNIT_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,100}$/;
// Stopping these cuts access or protection, or they open a shell - never in "services only".
const CRITICAL_UNITS = new Set(['ssh', 'sshd', 'debug-shell', 'fail2ban', 'ufw', 'firewalld', 'nftables', 'iptables', 'ip6tables', 'netfilter-persistent', 'sudo', 'dbus', 'getty', 'serial-getty', 'cron', 'crond']);
/** Validate service names for the "services" level -> sorted unique "<name>.service". Throws 400. */
function serviceUnits(units) {
  if (!Array.isArray(units) || !units.length) throw P.httpError(400, 'Services only: pick at least one service');
  return [...new Set(units.map((x) => {
    const s = String(x || '').trim();
    const name = s.endsWith('.service') ? s.slice(0, -'.service'.length) : s;
    if (!UNIT_RE.test(name) || name.includes('@') || /\.(target|socket|timer|mount|path|slice|scope|device|swap|automount)$/.test(name)) throw P.httpError(400, `${s || 'That'} is not a plain service name`);
    if (CRITICAL_UNITS.has(name) || name.startsWith('systemd-')) throw P.httpError(400, `${name} cannot be in "services only" - stopping it would cut access or protection`);
    return `${name}.service`;
  }))].sort();
}
const servicesCmds = (units) => SYSTEMCTL_PATHS.flatMap(p => units.flatMap(unit => ['start', 'stop', 'restart'].map(v => `${p} ${v} ${unit}`))).join(', ');
const SUDO_LEVELS = {
  nopasswd: { label: 'full sudo without a password', line: (u) => `${u} ALL=(ALL) NOPASSWD:ALL` },
  password: { label: 'full sudo that asks for the password', line: (u) => `${u} ALL=(ALL) ALL` },
  services: { label: 'start, stop and restart of chosen services only', line: (u, units) => `${u} ALL=(root) NOPASSWD: ${servicesCmds(units)}` },
};
// After writing: sudo -l must show exactly the level - a rule DockGate cannot see (User_Alias, LDAP, a line in
// /etc/sudoers) that still grants more makes the step fail.
function levelCheckCmd(u, level) {
  const cannotSee = 'a rule DockGate cannot see (User_Alias, LDAP, /etc/sudoers) grants it; any other sudo sources were already removed';
  const L = `L=$(${SUDO_LIST(u)} 2>/dev/null)`;
  if (level === 'nopasswd') return `${SUDO_LIST(u)} 2>/dev/null | grep -q 'NOPASSWD: ALL' || { echo "sudo for ${u} is not what was asked"; exit 1; }`;
  if (level === 'password') return `${L}; echo "$L" | grep -q '(ALL) ALL' || { echo "sudo for ${u} is not what was asked"; exit 1; }; echo "$L" | grep -q NOPASSWD && { echo "sudo for ${u} still allows sudo without a password - ${cannotSee}"; exit 1; }; true`;
  return `${L}; echo "$L" | grep -q 'systemctl restart' || { echo "sudo for ${u} is not what was asked"; exit 1; }; ` +
    `echo "$L" | sed -n '/may run the following/,$p' | grep -E '^[[:space:]]+\\(' | grep -vq 'NOPASSWD: /usr/bin/systemctl' && { echo "sudo for ${u} still allows more than these services - ${cannotSee}"; exit 1; }; true`;
}

/**
 * Set a user's sudo level. 'none' = revoke from every changeable source. Otherwise the user's other sources
 * (groups, other sudoers.d files) are removed first so DockGate's file is the one rule, then that file is
 * written, checked with visudo and with sudo -l (exactly that level). /etc/sudoers as a source is refused (400).
 * units: for 'services', the service names (serviceUnits).
 */
function sudoLevelPlan(u, level, sources = [], { units } = {}) {
  if (level === 'none') return { steps: [{ label: 'Revoke sudo', cmd: revokeSudoCmd(u, sources) }] };
  const Lv = SUDO_LEVELS[level];
  if (!Lv) throw P.httpError(400, 'Sudo level must be none, nopasswd, password or services');
  const svc = level === 'services' ? serviceUnits(units) : null;
  const steps = [];
  if (svc) steps.push({ label: 'Check that this server runs systemd', cmd: 'command -v systemctl >/dev/null 2>&1 || { echo "this server has no systemd - the services level does not apply"; exit 1; }' });
  if (sources.some(s => s.kind !== 'dockgate')) steps.push({ label: 'Remove the other sudo sources', cmd: revokeSudoCmd(u, sources, { keepDockgate: true, check: false }) });
  const f = sudoersFile(u);
  steps.push({
    label: `Write the rule: ${Lv.label}`,
    cmd: `${ENSURE_SUDO} && ${writeFile(f, `# Managed by DockGate\n${Lv.line(u, svc)}\n`, '0440')} && { {{S}}visudo -cf ${f} >/dev/null || { {{S}}rm -f ${f}; echo "sudoers validation failed - any other sudo sources were already removed"; exit 1; }; }` +
      ` && { ${levelCheckCmd(u, level)}; }`,
  });
  return { steps };
}

/** Read logs without sudo: the adm (/var/log) and systemd-journal groups, each only where it exists; checked after. */
function logsAccessPlan(u, on) {
  const inGroups = `id -nG ${u} | grep -qwE 'adm|systemd-journal'`;
  const cmd = on
    ? `for g in adm systemd-journal; do if getent group "$g" >/dev/null 2>&1; then {{S}}usermod -aG "$g" ${u} 2>/dev/null || {{S}}addgroup ${u} "$g"; fi; done; ${inGroups} || { echo "${u} is not in adm or systemd-journal after the change (does the server have these groups?)"; exit 1; }`
    : `for g in adm systemd-journal; do if id -nG ${u} | grep -qw "$g"; then {{S}}gpasswd -d ${u} "$g" >/dev/null 2>&1 || {{S}}delgroup ${u} "$g"; fi; done; ${inGroups} && { echo "${u} is still in adm or systemd-journal"; exit 1; }; true`;
  return { steps: [{ label: on ? `Let ${u} read logs (adm, systemd-journal)` : `Stop ${u} reading logs`, cmd }] };
}

const dockerGroupCmd = (u) =>
  `{ getent group docker >/dev/null 2>&1 || {{S}}groupadd docker 2>/dev/null || {{S}}addgroup docker; } && { {{S}}usermod -aG docker ${u} 2>/dev/null || {{S}}addgroup ${u} docker; }`;

const revokeDockerCmd = (u) =>
  `if id -nG ${u} | grep -qw docker; then {{S}}gpasswd -d ${u} docker >/dev/null 2>&1 || {{S}}delgroup ${u} docker; fi; true`;

/**
 * Rewrite a user's ~/.ssh/authorized_keys as root without ever acting through something the user controls.
 * The user owns ~ and ~/.ssh, so any path below them can be swapped (symlink, hard link, FIFO, another
 * directory) between a check and a write; every step therefore works on pinned objects, not on paths:
 * - .ssh: plain symlinks are refused, then it becomes the working directory and `pwd -P` must still be ~/.ssh;
 * - the old file is opened once (fd 3) and the opened file itself must be a regular file owned by the user with
 *   one link, so a swap to /etc/shadow or a hard link to a root file is refused and never read;
 * - the new file is built in a root-only directory made by mktemp -d inside .ssh (checked by path and owner
 *   after cd), then renamed over authorized_keys - rename replaces the name and never writes through it; -T keeps
 *   a name swapped to a directory (or a link to one) from being treated as "move into that directory".
 * `body` runs inside the work directory: it reads `old` (the current file, empty when there was none) and
 * writes `new`; `skipIfMissing` ends quietly when there is no authorized_keys.
 */
function keysFileCmd(u, body, { skipIfMissing = false } = {}) {
  return `{{S}}sh -c ${shq(
    `H=$(getent passwd ${u} | cut -d: -f6); G=$(id -gn ${u}); I=$(id -u ${u}); [ -n "$H" ] && [ -n "$I" ] || { echo "user ${u} not found"; exit 1; }; ` +
    `if [ -L "$H/.ssh" ] || [ -L "$H/.ssh/authorized_keys" ]; then echo "refusing: $H/.ssh or its authorized_keys is a symbolic link"; exit 1; fi; ` +
    `[ -e "$H/.ssh" ] || { mkdir -m 700 "$H/.ssh" && chown -h ${u}:"$G" "$H/.ssh"; } || exit 1; ` +
    `cd -P "$H/.ssh" && [ "$(pwd -P)" = "$(cd "$H" && pwd -P)/.ssh" ] || { echo "refusing: $H/.ssh changed while it was checked"; exit 1; }; ` +
    `P=$(pwd -P); chown -h ${u}:"$G" . && chmod 700 . || exit 1; ` +
    `had=0; if [ -e authorized_keys ] || [ -L authorized_keys ]; then ` +
    `{ [ -f authorized_keys ] && exec 3< authorized_keys && [ -f /proc/$$/fd/3 ] && [ "$(stat -L -c '%u %h' /proc/$$/fd/3)" = "$I 1" ]; } || ` +
    `{ echo "refusing: $H/.ssh/authorized_keys must be a plain file of ${u} with one name (no link)"; exit 1; }; had=1; fi; ` +
    (skipIfMissing ? '[ "$had" = 1 ] || exit 0; ' : '') +
    `w=$(mktemp -d ./.dockgate.XXXXXX) && w=\${w##*/} || exit 1; ` +
    `trap 'cd -P "$P" 2>/dev/null && [ "$(pwd -P)" = "$P" ] && rm -rf "./$w"' EXIT; ` +
    `cd -P "./$w" && [ "$(pwd -P)" = "$P/$w" ] && [ "$(stat -c %u .)" = 0 ] || { echo "refusing: the work directory changed"; exit 1; }; ` +
    `if [ "$had" = 1 ]; then cat <&3 > old; else : > old; fi || exit 1; ` +
    `${body} ` +
    `chmod 600 new && chown -h ${u}:"$G" new && mv -fT new ../authorized_keys`)}`;
}

/** Append public key lines (skipping ones already present). Each key: { b64, line }. */
function addKeysCmd(u, keys) {
  // Leading newline: an existing file may lack a trailing newline. Empty lines are harmless.
  const adds = keys.map(k => `{ grep -qF ${k.b64} old || echo ${b64('\n' + k.line + '\n')} | base64 -d >> new; } || exit 1; `).join('');
  return keysFileCmd(u, `cp old new || exit 1; ${adds}`);
}

/** Replace authorized_keys with `content` (used for removal). */
const writeKeysCmd = (u, content) => keysFileCmd(u, `echo ${b64(content)} | base64 -d > new || exit 1;`);

// ---------------------------------------------------------------- lifeline (rollback timer)
/**
 * Arm a root-run rollback after 120 s: systemd-run when systemd is PID 1, otherwise a detached sleep.
 * `restoreRoot` is root-native shell (no {{S}}).
 */
function armRollback(id, restoreRoot) {
  const script = `${STATE_DIR}/rollback-${id}.sh`;
  const body = `#!/bin/sh\n# DockGate automatic rollback ${id}\n${restoreRoot}\nrm -f ${script}\n`;
  return [
    `{{S}}mkdir -p ${STATE_DIR}`,
    writeFile(script, body, '0700'),
    `if [ -d /run/systemd/system ] && command -v systemd-run >/dev/null 2>&1; then {{S}}systemd-run --quiet --unit=dockgate-rollback-${id} --on-active=120 /bin/sh ${script}; ` +
    // No systemd: a detached loop that exits on its own as soon as the script is removed (commit), so
    // nothing has to be killed and no stray sleep is left behind.
    `else {{S}}sh -c ${shq(`nohup sh -c 'i=0; while [ $i -lt 120 ] && [ -f ${script} ]; do sleep 1; i=$((i+1)); done; [ -f ${script} ] && sh ${script}' >/dev/null 2>&1 &`)}; fi`,
  ].join(' && ');
}
const rollbackNow = (id) => `{{S}}systemctl stop dockgate-rollback-${id}.timer 2>/dev/null; {{S}}sh ${STATE_DIR}/rollback-${id}.sh`;
const commitRollback = (id) => `{{S}}systemctl stop dockgate-rollback-${id}.timer 2>/dev/null; {{S}}rm -f ${STATE_DIR}/rollback-${id}.sh; true`;

// ---------------------------------------------------------------- plans
/**
 * Change sshd settings (root login / password login / port / hardening) with the full lifeline.
 * opts: { id, content, test, portChange?: { from, to }, verify?: [{ user, password: bool|null, denied: bool }] }
 * verify: before anything is applied, sshd -T -C must show each user's expected password setting
 * (when boolean) and DenyUsers membership; a mismatch puts the previous file back.
 */
function accessPlan({ id, content, test, portChange, verify }) {
  const prev = `${DROPIN}.dockgate-prev`, lprev = `${LEGACY}.dockgate-prev`;
  const restoreRoot = `if [ -f ${prev} ]; then mv -f ${prev} ${DROPIN}; else rm -f ${DROPIN}; fi\n[ -f ${lprev} ] && mv -f ${lprev} ${LEGACY}\n${SSHD_RELOAD_ROOT}`;
  const steps = [];
  if (portChange) {
    const to = P.assertPort(portChange.to);
    steps.push({
      label: `Open ${to}/tcp in the firewall (port ${portChange.from} stays open)`,
      cmd: [
        `if command -v ufw >/dev/null 2>&1 && {{S}}ufw status | grep -q 'Status: active'; then {{S}}ufw allow ${to}/tcp >/dev/null || exit 1; fi`,
        `if {{S}}firewall-cmd --state >/dev/null 2>&1; then {{S}}firewall-cmd --permanent --add-port=${to}/tcp >/dev/null && {{S}}firewall-cmd --reload >/dev/null || exit 1; fi`,
        `if command -v getenforce >/dev/null 2>&1 && [ "$(getenforce)" = Enforcing ]; then {{S}}semanage port -a -t ssh_port_t -p tcp ${to} 2>/dev/null || {{S}}semanage port -m -t ssh_port_t -p tcp ${to} || { echo "SELinux is enforcing and semanage could not allow port ${to}"; exit 1; }; fi`,
        'true',
      ].join('; '),
    });
  }
  steps.push({
    label: 'Write and validate the new sshd config (sshd -t)',
    cmd: [
      `grep -qiE '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\\.d/' /etc/ssh/sshd_config || { echo "/etc/ssh/sshd_config does not include sshd_config.d/*.conf - add 'Include /etc/ssh/sshd_config.d/*.conf' at the top first"; exit 1; }`,
      `{{S}}mkdir -p /etc/ssh/sshd_config.d`,
      `if {{S}}test -f ${DROPIN}; then {{S}}cp -p ${DROPIN} ${prev}; else {{S}}rm -f ${prev}; fi`,
      // the old hardening file's values are already merged into `content` - move it aside (one file)
      `if {{S}}test -f ${LEGACY}; then {{S}}mv -f ${LEGACY} ${lprev}; else {{S}}rm -f ${lprev}; fi`,
      writeFile(DROPIN, content, '0644'),
      `{{S}}sshd -t || { if {{S}}test -f ${prev}; then {{S}}mv -f ${prev} ${DROPIN}; else {{S}}rm -f ${DROPIN}; fi; [ -f ${lprev} ] && {{S}}mv -f ${lprev} ${LEGACY}; echo "sshd rejected the config - nothing was applied"; exit 1; }`,
    ].join(' && '),
  });
  if (verify && verify.length) {
    const putBack = `if {{S}}test -f ${prev}; then {{S}}mv -f ${prev} ${DROPIN}; else {{S}}rm -f ${DROPIN}; fi; [ -f ${lprev} ] && {{S}}mv -f ${lprev} ${LEGACY}`;
    const checks = verify.map(({ user, password, denied, sftp }) => {
      if (!P.validExistingUsername(user)) throw P.httpError(400, 'Invalid username in SSH rules');
      const conds = [];
      if (typeof password === 'boolean') conds.push(`echo "$T" | grep -qx 'passwordauthentication ${password ? 'yes' : 'no'}'`);
      if (sftp) conds.push(`echo "$T" | grep -qx 'forcecommand internal-sftp'`);
      const inDeny = `echo "$T" | grep -i '^denyusers ' | tr ' ' '\\n' | grep -qx ${user}`;
      conds.push(denied ? inDeny : `! { ${inDeny}; }`);
      return `T=$({{S}}sshd -T -C user=${user},host=dockgate,addr=127.0.0.1 2>/dev/null); { ${conds.join(' && ')}; } || { ${putBack}; echo "SSH rule check failed for ${user} - nothing was applied"; exit 1; }`;
    });
    steps.push({ label: 'Check the effective SSH rules (sshd -T)', cmd: checks.join('; ') });
  }
  steps.push({ label: 'Arm automatic rollback (120 s)', cmd: armRollback(id, restoreRoot) });
  steps.push({ label: 'Apply (reload sshd)', cmd: sshdReload(), rollbackOnFail: true });
  steps.push({ label: `Open a NEW SSH connection as ${test.username}${test.port ? ' on port ' + test.port : ''} to test`, test, rollbackOnFail: true });
  if (portChange) {
    const from = P.assertPort(portChange.from);
    steps.push({
      label: `Close the old port ${from}/tcp`,
      cmd: [
        `if command -v ufw >/dev/null 2>&1 && {{S}}ufw status | grep -q 'Status: active'; then {{S}}ufw delete allow ${from}/tcp >/dev/null 2>&1; ${from === 22 ? '{{S}}ufw delete allow OpenSSH >/dev/null 2>&1; ' : ''}fi`,
        `if {{S}}firewall-cmd --state >/dev/null 2>&1; then {{S}}firewall-cmd --permanent --remove-port=${from}/tcp >/dev/null 2>&1; ${from === 22 ? '{{S}}firewall-cmd --permanent --remove-service=ssh >/dev/null 2>&1; ' : ''}{{S}}firewall-cmd --reload >/dev/null; fi`,
        'true',
      ].join('; '),
    });
  }
  steps.push({ label: 'Keep the change and cancel the rollback', cmd: `${commitRollback(id)}; {{S}}rm -f ${prev} ${lprev}; true` });
  // After the change is kept: fail2ban must ban the NEW port, or banned IPs could still reach SSH.
  if (portChange) steps.push({ label: `Point fail2ban at port ${P.assertPort(portChange.to)}`, cmd: module.exports.f2bPortSyncCmd(portChange.to) });
  return { steps, rollback: rollbackNow(id) };
}

/** Deploy user: create, sudo, docker, keys, then prove it works with a NEW login using the new key. */
function deployUserPlan({ username, keys, test }) {
  const u = username;
  return {
    steps: [
      { label: 'Pre-flight: privileges, OpenSSH, cloud-init', cmd: `if [ "$(id -u)" != 0 ] && ! sudo -n true 2>/dev/null; then echo "Needs root or passwordless sudo"; exit 1; fi; { command -v sshd >/dev/null 2>&1 || [ -x /usr/sbin/sshd ]; } || { echo "OpenSSH server (sshd) not found"; exit 1; }; if command -v cloud-init >/dev/null 2>&1; then timeout 300 cloud-init status --wait >/dev/null 2>&1; fi; true` },
      { label: `Create user "${u}"`, cmd: createUserCmd(u) },
      { label: `Grant passwordless sudo (${sudoersFile(u)}, checked with visudo)`, cmd: sudoersCmd(u) },
      { label: `Add "${u}" to the docker group`, cmd: dockerGroupCmd(u) },
      { label: keys.length > 1 ? 'Install DockGate\'s key and your public key' : 'Install DockGate\'s public key', cmd: addKeysCmd(u, keys) },
      { label: `Test: NEW SSH login as ${u} with the key -> sudo -n true, docker group`, test },
    ],
  };
}

function createUserPlan({ username, sudo, docker, keys }) {
  const u = username;
  const steps = [{ label: `Create user "${u}"`, cmd: `if id -u ${u} >/dev/null 2>&1; then echo "User ${u} already exists"; exit 1; fi; ${createUserCmd(u)}` }];
  if (sudo) steps.push({ label: 'Grant passwordless sudo', cmd: sudoersCmd(u) });
  if (docker) steps.push({ label: 'Add to the docker group', cmd: dockerGroupCmd(u) });
  if (keys.length) steps.push({ label: 'Install SSH key', cmd: addKeysCmd(u, keys) });
  return { steps };
}

function setPermsPlan({ username, sudo, docker, sources = [] }) {
  const steps = [];
  if (sudo === true) steps.push({ label: 'Grant passwordless sudo', cmd: sudoersCmd(username) });
  if (sudo === false) steps.push({ label: 'Revoke sudo', cmd: revokeSudoCmd(username, sources) });
  if (docker === true) steps.push({ label: 'Add to the docker group', cmd: dockerGroupCmd(username) });
  if (docker === false) steps.push({ label: 'Remove from the docker group', cmd: revokeDockerCmd(username) });
  return { steps };
}

// Lock = expire the account (blocks password AND key logins via PAM/sshd account checks) + lock the password.
const lockPlan = (u, lock) => ({
  steps: [lock
    ? { label: `Lock ${u}`, cmd: `{{S}}usermod -L ${u} 2>/dev/null; {{S}}usermod -e 1 ${u} 2>/dev/null || {{S}}passwd -l ${u}` }
    : { label: `Unlock ${u}`, cmd: `{{S}}usermod -e '' ${u} 2>/dev/null; {{S}}usermod -U ${u} 2>/dev/null; command -v usermod >/dev/null 2>&1 || {{S}}passwd -u ${u}; true` }],
});

const deleteUserPlan = (u, removeHome) => ({
  steps: [{ label: `Delete ${u}${removeHome ? ' and its home directory' : ''}`, cmd: `{ {{S}}userdel ${removeHome ? '-r ' : ''}${u} 2>&1 || {{S}}deluser ${removeHome ? '--remove-home ' : ''}${u}; } && {{S}}rm -f ${sudoersFile(u)}` }],
});

const addKeysPlan = (u, keys) => ({ steps: [{ label: `Install key for ${u}`, cmd: addKeysCmd(u, keys) }] });
const writeKeysPlan = (u, content) => ({ steps: [{ label: `Update ${u}'s authorized_keys`, cmd: writeKeysCmd(u, content) }] });

// A tool check through the privilege prefix: a non-root user's PATH often lacks /usr/sbin (usermod, chage),
// sudo's secure_path has it.
const need = (tool) => `{{S}}sh -c 'command -v ${tool}' >/dev/null 2>&1 || { echo "${tool} is not installed"; exit 1; }`;

/**
 * Set a password: "user:password" goes to chpasswd on stdin (see ssh-exec run), never into a command or a
 * label. mustChange: the user picks a new one at the next login (chage -d 0) - chage is checked BEFORE the
 * password changes, so a server without it (busybox) is not left half-done.
 * The account's expiry (Lock on shadow-utils) is untouched; on busybox Lock is a password lock, which a new
 * password replaces.
 */
function setPasswordPlan(u, password, { mustChange = false } = {}) {
  const steps = [];
  if (mustChange) steps.push({ label: 'Check that chage is installed', cmd: `{{S}}sh -c 'command -v chage' >/dev/null 2>&1 || { echo "chage is not installed - set the password without asking for a new one"; exit 1; }` });
  steps.push({ label: `Set the password of ${u}`, cmd: '{{S}}chpasswd', stdin: `${u}:${P.assertPassword(password)}\n` });
  if (mustChange) steps.push({ label: 'Ask for a new password at the next login', cmd: `{{S}}chage -d 0 ${u}` });
  return { steps };
}

/**
 * Password age and access until a date. maxDays: 1-3650, null = no limit, undefined = unchanged.
 * expires: YYYY-MM-DD, the first day WITHOUT access (shadow's meaning; the route adds the day), null = none,
 * undefined = unchanged. A missing tool fails clearly.
 */
function accountPlan(u, { maxDays, expires } = {}) {
  const steps = [];
  if (maxDays !== undefined) {
    if (maxDays !== null && !(Number.isInteger(maxDays) && maxDays >= 1 && maxDays <= 3650)) throw P.httpError(400, 'Password max age: 1-3650 days, or none');
    steps.push({ label: maxDays === null ? `No password max age for ${u}` : `Password of ${u} expires every ${maxDays} days`, cmd: `${need('chage')}; {{S}}chage -M ${maxDays === null ? -1 : maxDays} ${u}` });
  }
  if (expires !== undefined) {
    if (expires !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(expires))) throw P.httpError(400, 'Access until: a date as YYYY-MM-DD');
    steps.push({ label: expires === null ? `${u} has access with no end date` : `${u} has no access from ${expires}`, cmd: `${need('usermod')}; {{S}}usermod -e ${expires === null ? "''" : expires} ${u}` });
  }
  return { steps };
}

/**
 * Rename a user (names checked by the route). Refused on the server while the user is logged in or runs
 * processes. moveHome: the home is /home/<old> -> /home/<new>. The own primary group follows when it has the
 * old name. dockgateSudoers: DockGate's sudoers file moves to the new name (checked with visudo and sudo -l).
 */
function renamePlan(old, neu, { moveHome = false, dockgateSudoers = false } = {}) {
  // Everything that would make a later step fail is checked first, before anything changes.
  const exists = (test, what) => `${test} && { echo "${what} already exists"; exit 1; }`;
  const checks = [
    `if {{S}}pgrep -u ${old} >/dev/null 2>&1 || ps -eo user= 2>/dev/null | grep -Fqx ${old}; then echo "${old} is logged in or runs processes - log it out first"; exit 1; fi`,
    need('usermod'),
    exists(`id -u ${neu} >/dev/null 2>&1`, `a user ${neu}`),
    ...(moveHome ? [exists(`{{S}}test -e /home/${neu}`, `/home/${neu}`)] : []),
    exists(`getent group ${neu} >/dev/null 2>&1`, `a group ${neu}`),
    exists(`{{S}}test -e ${sudoersFile(neu)}`, sudoersFile(neu)),
    'true',
  ];
  const steps = [
    { label: `Check that ${old} can be renamed`, cmd: checks.join('; ') },
    { label: `Rename ${old} to ${neu}`, cmd: `{{S}}usermod -l ${neu} ${old}` },
  ];
  if (moveHome) steps.push({ label: `Move the home to /home/${neu}`, cmd: `{{S}}usermod -d /home/${neu} -m ${neu}` });
  steps.push({ label: 'Rename the own group', cmd: `if getent group ${old} >/dev/null 2>&1 && [ "$(id -gn ${neu})" = ${old} ]; then {{S}}groupmod -n ${neu} ${old}; fi` });
  // new file written and checked (visudo, sudo -l) before the old one goes - a failure keeps the old grant
  if (dockgateSudoers) steps.push({ label: 'Move DockGate\'s sudo rule to the new name', cmd: `${sudoersCmd(neu)} && {{S}}rm -f ${sudoersFile(old)}` });
  return { steps };
}

/** Login shell (one of parse.usersState shells - checked by the route). chsh where usermod is missing. */
const shellPlan = (u, shell) => ({ steps: [{ label: `Shell of ${u}: ${shell}`, cmd: `{{S}}usermod -s ${shell} ${u} 2>/dev/null || {{S}}chsh -s ${shell} ${u}` }] });

/**
 * Remove only the password: the hash becomes "*" (no password can match, and unlike passwd -l, Unlock cannot
 * bring the old one back). chpasswd -e works on shadow-utils and busybox. SSH keys keep working.
 */
const removePasswordPlan = (u) => ({ steps: [{ label: `Remove the password of ${u}`, cmd: '{{S}}chpasswd -e', stdin: `${u}:*\n` }] });

// ---------------------------------------------------------------- firewall
// The DOCKER-USER rule set (the well-known ufw-docker approach): traffic between private networks
// (container ↔ container, host ↔ container) passes; NEW connections from outside to a published
// container port are dropped unless a `ufw route allow` rule (ufw-user-forward) lets them through.
const DOCKER_BLOCK_TPL = `# BEGIN DOCKGATE-DOCKER
# Managed by DockGate - keeps published Docker ports behind UFW. Open a port with: ufw route allow proto tcp from any to any port <container-port>
*filter
:ufw-user-forward - [0:0]
:ufw-docker-logging-deny - [0:0]
:DOCKER-USER - [0:0]
-A DOCKER-USER -j ufw-user-forward
-A DOCKER-USER -j RETURN -s 10.0.0.0/8
-A DOCKER-USER -j RETURN -s 172.16.0.0/12
-A DOCKER-USER -j RETURN -s 192.168.0.0/16
-A DOCKER-USER -p udp -m udp --sport 53 --dport 1024:65535 -j RETURN
-A DOCKER-USER -j ufw-docker-logging-deny -p tcp -m tcp --tcp-flags FIN,SYN,RST,ACK SYN -d 192.168.0.0/16
-A DOCKER-USER -j ufw-docker-logging-deny -p tcp -m tcp --tcp-flags FIN,SYN,RST,ACK SYN -d 10.0.0.0/8
-A DOCKER-USER -j ufw-docker-logging-deny -p tcp -m tcp --tcp-flags FIN,SYN,RST,ACK SYN -d 172.16.0.0/12
-A DOCKER-USER -j ufw-docker-logging-deny -p udp -m udp --dport 0:32767 -d 192.168.0.0/16
-A DOCKER-USER -j ufw-docker-logging-deny -p udp -m udp --dport 0:32767 -d 10.0.0.0/8
-A DOCKER-USER -j ufw-docker-logging-deny -p udp -m udp --dport 0:32767 -d 172.16.0.0/12
-A DOCKER-USER -j RETURN
-A ufw-docker-logging-deny -m limit --limit 3/min --limit-burst 10 -j LOG --log-prefix "[UFW DOCKER BLOCK] "
-A ufw-docker-logging-deny -j DROP
COMMIT
# END DOCKGATE-DOCKER
`;

// IPv6: Docker with ip6tables (default on IPv6 networks since Docker 27) NATs published ports through the
// ip6tables FORWARD chain too, so the same idea goes into after6.rules. Container networks there are ULA
// (fc00::/7) or link-local; traffic between them passes, new outside -> container connections are dropped.
const DOCKER_BLOCK6_TPL = `# BEGIN DOCKGATE-DOCKER
# Managed by DockGate - IPv6 twin of the after.rules block. Open a port with: ufw route allow proto tcp from any to any port <container-port>
*filter
:ufw6-user-forward - [0:0]
:ufw6-docker-logging-deny - [0:0]
:DOCKER-USER - [0:0]
-A DOCKER-USER -j ufw6-user-forward
-A DOCKER-USER -j RETURN -s fc00::/7
-A DOCKER-USER -j RETURN -s fe80::/10
-A DOCKER-USER -p udp -m udp --sport 53 --dport 1024:65535 -j RETURN
-A DOCKER-USER -j ufw6-docker-logging-deny -p tcp -m tcp --tcp-flags FIN,SYN,RST,ACK SYN -d fc00::/7
-A DOCKER-USER -j ufw6-docker-logging-deny -p udp -m udp --dport 0:32767 -d fc00::/7
-A DOCKER-USER -j RETURN
-A ufw6-docker-logging-deny -m limit --limit 3/min --limit-burst 10 -j LOG --log-prefix "[UFW DOCKER BLOCK] "
-A ufw6-docker-logging-deny -j DROP
COMMIT
# END DOCKGATE-DOCKER
`;

// The ports kept public are written into the block itself, right after the ufw-user-forward jump: they do not depend
// on `ufw route` rules being in the live ufw-user-forward chain when the block is applied.
const keepLines = (keep, chain = 'DOCKER-USER') => (keep || []).map(k => `-A ${chain} -p ${P.assertProto(k.proto)} -m ${k.proto} --dport ${P.assertPort(k.port)} -m comment --comment dockgate-keep -j RETURN`).join('\n');
const withKeep = (tpl, fwd, keep) => keep && keep.length ? tpl.replace(`-A DOCKER-USER -j ${fwd}\n`, `-A DOCKER-USER -j ${fwd}\n${keepLines(keep)}\n`) : tpl;
const dockerBlock = (keep) => withKeep(DOCKER_BLOCK_TPL, 'ufw-user-forward', keep);
const dockerBlock6 = (keep) => withKeep(DOCKER_BLOCK6_TPL, 'ufw6-user-forward', keep);
const DOCKER_BLOCK = dockerBlock([]), DOCKER_BLOCK6 = dockerBlock6([]);
// Taking the block out of after.rules and reloading UFW does not take its rules out of the live DOCKER-USER chain
// (UFW does not own that chain). This removes them there: only DockGate's rules, the fail2ban ones and anything you
// added yourself stay. `sudo` is '{{S}}' in a step, '' in the root rollback script.
const ourLiveRules = (sudo) => ['iptables:ufw', 'ip6tables:ufw6'].map(x => { const [bin, u] = x.split(':');
  return `if command -v ${bin} >/dev/null 2>&1 && ${sudo}${bin} -n -L DOCKER-USER >/dev/null 2>&1; then ${sudo}${bin} -S DOCKER-USER | grep -E -- '-j ${u}-user-forward|-j ${u}-docker-logging-deny|dockgate-keep|^-A DOCKER-USER -s (10\\.0\\.0\\.0/8|172\\.16\\.0\\.0/12|192\\.168\\.0\\.0/16|fc00::/7|fe80::/10) -j RETURN$|--sport 53 --dport 1024:65535 -j RETURN$|^-A DOCKER-USER -j RETURN$' | sed 's/^-A /-D /' | while read -r r; do ${sudo}${bin} $r 2>/dev/null; done; fi`; }).join('; ') + '; true';
const AFTER = '/etc/ufw/after.rules';
const AFTER6 = '/etc/ufw/after6.rules';
const stripBlock = (f) => `{{S}}sed -i '/# BEGIN DOCKGATE-DOCKER/,/# END DOCKGATE-DOCKER/d' ${f}`;
const STRIP_BLOCK = stripBlock(AFTER);

// `ufw reload` / `ufw enable` re-apply after.rules, which redeclares (and so empties) the DOCKER-USER chain: fail2ban's
// rule for the honeypot's bans on Docker ports is gone until its jail restarts. Restarting the jail puts it back, bans included.
const HONEYPOT_REARM = ["dockgate-honeypot", "dockgate-fleet"].map(j => `if {{S}}fail2ban-client status ${j} >/dev/null 2>&1; then {{S}}fail2ban-client reload --restart ${j} >/dev/null 2>&1; fi`).join("; ") + "; true"; // the honeypot jail and the bans shared from other servers
/**
 * Turn Docker port isolation on (keepPublic: [{ port: containerPort, proto }]) or off - IPv4 and IPv6.
 * probe: { host, ports: [host port] } - ports that answered from DockGate before; after the change they must still
 * answer, or everything is put back (a site behind the isolation must never go dark quietly).
 */
function isolationPlan({ id, enable, keepPublic, test, probe }) {
  const prev = `${AFTER}.dockgate-prev`, prev6 = `${AFTER6}.dockgate-prev`;
  const rearmRoot = HONEYPOT_REARM.split('{{S}}').join('');
  // restore the files, take DockGate's live rules out (UFW does not), reload (puts back what the restored files hold)
  const restoreRoot = `[ -f ${prev} ] && mv -f ${prev} ${AFTER}\n[ -f ${prev6} ] && mv -f ${prev6} ${AFTER6}\n${ourLiveRules('')}\nufw reload >/dev/null 2>&1\n${rearmRoot}`;
  // after6.rules only exists (and only matters) when UFW manages IPv6 (IPV6=yes in /etc/default/ufw)
  const v6 = (cmd) => `if {{S}}test -f ${AFTER6}; then ${cmd}; fi`;
  const keep = enable ? keepPublic : [];
  const steps = [
    { label: `Back up ${AFTER} and ${AFTER6}`, cmd: `command -v ufw >/dev/null 2>&1 && {{S}}ufw status | grep -q 'Status: active' || { echo "UFW is not active - turn the firewall on first"; exit 1; }; {{S}}cp -p ${AFTER} ${prev} && ${v6(`{{S}}cp -p ${AFTER6} ${prev6}`)}` },
    enable
      ? { label: `Add the DOCKER-USER rules, IPv4 + IPv6 (drop new outside -> container connections${keep.length ? `; keep public: ${keep.map(k => `${k.port}/${k.proto}`).join(', ')}` : ''})`, cmd: `${STRIP_BLOCK} && echo ${b64('\n' + dockerBlock(keep))} | base64 -d | {{S}}tee -a ${AFTER} >/dev/null && ${v6(`${stripBlock(AFTER6)} && echo ${b64('\n' + dockerBlock6(keep))} | base64 -d | {{S}}tee -a ${AFTER6} >/dev/null`)}` }
      : { label: 'Remove the DOCKER-USER rules (IPv4 + IPv6)', cmd: `${STRIP_BLOCK} && ${v6(stripBlock(AFTER6))}` },
    { label: 'Arm automatic rollback (120 s)', cmd: armRollback(id, restoreRoot) },
  ];
  if (enable && keep.length) {
    // also as `ufw route allow` rules, so the Firewall tab shows them as open container ports
    steps.push({ label: `Show them in the Firewall tab (ufw route allow ${keep.map(k => `${k.port}/${k.proto}`).join(', ')})`, cmd: keep.map(k => `{{S}}ufw route allow proto ${P.assertProto(k.proto)} from any to any port ${P.assertPort(k.port)} >/dev/null`).join('; ') + '; true' });
  }
  steps.push({ label: enable ? 'Reload UFW' : 'Reload UFW and take the DOCKER-USER rules out of the live firewall', cmd: `${enable ? '' : `${ourLiveRules('{{S}}')}; `}{{S}}ufw reload >/dev/null && { ${HONEYPOT_REARM}; }`, rollbackOnFail: true });
  if (enable) {
    const checks = keep.map(k => `{{S}}iptables -S DOCKER-USER | grep -q -- '-p ${k.proto} -m ${k.proto} --dport ${k.port} .*dockgate-keep' || { echo "${k.port}/${k.proto} is not open in the live firewall"; exit 1; }`);
    steps.push({ label: 'Check: the ports kept public are open in the live firewall', cmd: [...checks, '{{S}}iptables -S DOCKER-USER | grep -q -- "-j ufw-user-forward" || { echo "the DOCKER-USER rules are not live"; exit 1; }', 'echo ok'].join('; '), rollbackOnFail: true });
    if (probe && probe.ports && probe.ports.length) steps.push({ label: `Check from DockGate: ${probe.ports.map(p => `${p}/tcp`).join(', ')} still answer from outside`, probe, rollbackOnFail: true });
  }
  steps.push({ label: 'Open a NEW SSH connection to test', test, rollbackOnFail: true });
  steps.push({ label: 'Keep the change and cancel the rollback', cmd: `${commitRollback(id)}; {{S}}rm -f ${prev} ${prev6}; true` });
  return { steps, rollback: rollbackNow(id) };
}

// ---------------------------------------------------------------- firewalld
// Every change is written to the permanent config and then applied with --reload, so it survives a reboot.
const fwdZone = (z) => { if (!P.FWD_ZONE_RE.test(String(z || ''))) throw P.httpError(400, 'Invalid firewalld zone'); return z; };
const FWD_RELOAD = '{{S}}firewall-cmd --reload >/dev/null';
const fwd = (zone, args) => `{{S}}firewall-cmd --permanent --zone=${fwdZone(zone)} ${args} >/dev/null`;
/** A rich rule for one port: from a source (family follows the address) or from anywhere (both families). */
function fwdRichRule({ port, proto, from, action }) {
  P.assertPort(port); P.assertProto(proto);
  const src = from && from !== 'any' ? P.assertSource(from) : null;
  const family = src ? ` family="${src.includes(':') ? 'ipv6' : 'ipv4'}" source address="${src}"` : '';
  return `rule${family} port port="${port}" protocol="${proto}" ${action === 'deny' ? 'reject' : 'accept'}`;
}
/** Allow (or deny) a port. Allow from anywhere = a plain port entry; everything else is a rich rule. */
function fwdAddCmd({ zone, port, proto, from, action }) {
  const any = !from || from === 'any';
  const add = any && action !== 'deny'
    ? fwd(zone, `--add-port=${P.assertPort(port)}/${P.assertProto(proto)}`)
    : fwd(zone, `--add-rich-rule=${shq(fwdRichRule({ port, proto, from, action }))}`);
  return `${add} && ${FWD_RELOAD}`;
}
/** Remove parsed firewalld rules (see parse.parseFirewalld) - one entry each, then reload. */
function fwdRemoveCmd(zone, rules) {
  const seen = new Set(), cmds = [];
  for (const r of rules) {
    const id = r.kind + '|' + r.key;
    if (seen.has(id)) continue;
    seen.add(id);
    if (r.kind === 'service') { if (!P.FWD_SERVICE_RE.test(r.key)) throw P.httpError(400, 'Invalid service name'); cmds.push(fwd(zone, `--remove-service=${r.key}`)); }
    else if (r.kind === 'port') { if (!/^\d+(-\d+)?\/(tcp|udp)$/.test(r.key)) throw P.httpError(400, 'Invalid port'); cmds.push(fwd(zone, `--remove-port=${r.key}`)); }
    else if (r.kind === 'rich') { if (/[\n\r]/.test(r.key) || !/^rule\b/.test(r.key)) throw P.httpError(400, 'Invalid rich rule'); cmds.push(fwd(zone, `--remove-rich-rule=${shq(r.key)}`)); }
  }
  return cmds.length ? `${cmds.join(' && ')} && ${FWD_RELOAD}` : 'true';
}

/** ufw allow/route-allow for one port. kind 'container' uses the CONTAINER port (post-DNAT). */
function exposeCmd({ kind, port, proto, from }) {
  const src = from && from !== 'any' ? from : 'any';
  return kind === 'container'
    ? `{{S}}ufw route allow proto ${proto} from ${src} to any port ${port}`
    : `{{S}}ufw allow proto ${proto} from ${src} to any port ${port}`;
}
const deleteRulesCmd = (numbers) => numbers.map(n => `{{S}}ufw --force delete ${Number(n)} >/dev/null`).join(' && ') || 'true';

function addRuleCmd({ port, proto, from, action }) {
  const src = from && from !== 'any' ? from : 'any';
  return `{{S}}ufw ${action === 'deny' ? 'deny' : 'allow'} proto ${proto} from ${src} to any port ${port}`;
}

const REBOOT = `{{S}}sh -c ${shq('nohup sh -c "sleep 2; systemctl reboot 2>/dev/null || reboot" >/dev/null 2>&1 &')}`;

module.exports = {
  readFilesScript, fail2banWritePlan,
  DROPIN, DOCKER_BLOCK, DOCKER_BLOCK6, dockerBlock, dockerBlock6, ourLiveRules, READ_ACCESS, READ_FIREWALL, READ_USERS, READ_DROPIN, READ_SESSIONS, readActivityScript, readWatchScript, READ_POSTURE, readKeysScript, SSHD_RELOAD_ROOT,
  accessPlan, deployUserPlan, createUserPlan, setPermsPlan, lockPlan, deleteUserPlan, addKeysPlan, writeKeysPlan, setPasswordPlan, removePasswordPlan, accountPlan, shellPlan, renamePlan, sudoLevelPlan, logsAccessPlan, serviceUnits, SUDO_LEVELS, endSessionPlan, endAllSessionsPlan, offboardPlan,
  isolationPlan, exposeCmd, deleteRulesCmd, addRuleCmd, REBOOT, b64, shq,
};

// ---------------------------------------------------------------- fail2ban
const F2B = require('./fail2ban');
// One read for the Fail2ban tab: service state, jails + counters + bans (with times), effective
// per-jail options, daemon options, DockGate's own files, jail.local presence, recent history, and the
// IP DockGate connects from (as the server sees it).
const READ_FAIL2BAN = [
  'echo @@installed; command -v fail2ban-client >/dev/null 2>&1 && echo yes',
  'echo @@active; systemctl is-active fail2ban 2>/dev/null || ({{S}}fail2ban-client ping >/dev/null 2>&1 && echo active)',
  'echo @@version; fail2ban-client --version 2>/dev/null | head -1',
  'echo @@status; {{S}}fail2ban-client status 2>/dev/null',
  `for j in $({{S}}fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr ',' ' '); do ` +
    'echo "@@jail $j"; {{S}}fail2ban-client status "$j" 2>/dev/null; ' +
    'echo "@@bans $j"; {{S}}fail2ban-client get "$j" banip --with-time 2>/dev/null; ' +
    'echo "@@opts $j"; for k in maxretry findtime bantime bantime.increment bantime.factor bantime.maxtime; do printf "%s=" $k; {{S}}fail2ban-client get "$j" $k 2>/dev/null | tail -1; done; ' +
    'printf "logpath="; {{S}}fail2ban-client get "$j" logpath 2>/dev/null | tr "\\n" " "; echo; ' +
    'printf "ignoreip="; {{S}}fail2ban-client get "$j" ignoreip 2>/dev/null | tr "\\n" " "; echo; ' +
    `printf "port="; {{S}}fail2ban-client -d 2>/dev/null | grep "'$j', 'action'" | grep -o "\\['port', '[^']*'\\]" | head -1; echo; ` +
  'done',
  "echo @@dbpurgeage; {{S}}fail2ban-client get dbpurgeage 2>/dev/null | grep -o '[0-9]*' | head -1",
  `echo @@dockgate; {{S}}cat ${F2B.JAIL_FILE} 2>/dev/null`,
  `echo @@daemon; {{S}}cat ${F2B.DAEMON_FILE} 2>/dev/null`,
  "echo @@jaillocal; {{S}}grep -lE '^\\[(sshd|recidive)\\]' /etc/fail2ban/jail.local /etc/fail2ban/jail.d/*.local 2>/dev/null",
  // Every option a jail file sets under [sshd] / [recidive], as "file|jail|line", in fail2ban's read order -
  // tells WHICH file wins when the running value is not the one in DockGate's file.
  `echo @@f2bsrc; for f in /etc/fail2ban/jail.d/*.conf /etc/fail2ban/jail.local /etc/fail2ban/jail.d/*.local; do [ -f "$f" ] || continue; ` +
    `{{S}}awk -v F="$f" '/^[ \\t]*\\[/{s=$0; gsub(/[][ \\t]/,"",s)} (s=="sshd"||s=="recidive"||s=="DEFAULT") && /^[ \\t]*[A-Za-z][A-Za-z.]*[ \\t]*=/{print F"|"s"|"$0}' "$f" 2>/dev/null; done; ` +
    // fail2ban.local / fail2ban.d/*.local can replace DockGate's dbpurgeage and logtarget.
    `for f in /etc/fail2ban/fail2ban.d/*.conf /etc/fail2ban/fail2ban.local /etc/fail2ban/fail2ban.d/*.local; do [ -f "$f" ] || continue; ` +
    `{{S}}awk -v F="$f" '/^[ \\t]*\\[/{s=$0; gsub(/[][ \\t]/,"",s)} s=="Definition" && /^[ \\t]*(dbpurgeage|logtarget)[ \\t]*=/{print F"|"s"|"$0}' "$f" 2>/dev/null; done`,
  `echo @@history; {{S}}grep -hE '\\] (Ban|Unban|Increase Ban|Restore Ban) ' ${F2B.LOG_FILE} 2>/dev/null | tail -n 150`,
  "echo @@myip; echo \"$SSH_CONNECTION\" | awk '{print $1}'",
  "echo @@sshport; {{S}}sshd -T 2>/dev/null | awk '$1==\"port\"{print $2; exit}'",
].join('; ');

/** Write DockGate's fail2ban files, test the whole config, reload (bans are kept). Restore on failure. */
// Write fail2ban files in one job: back up every file, write them, test the whole configuration, reload (bans
// are kept), and put every file back if the test or the reload fails. `files`: [{ path, text, mode? }].
// Files other than DockGate's keep a copy as <file>.dockgate-backup (fail2ban only reads *.conf / *.local).
const F2B_PATH = /^\/etc\/fail2ban\/(jail\.d\/|fail2ban\.d\/)?[\w.-]+\.(conf|local)$/;
function fail2banWritePlan(files, { label } = {}) {
  for (const o of files) if (!F2B_PATH.test(o.path) || o.path.includes('..')) throw new Error(`Refusing to write ${o.path}`);
  const own = new Set([F2B.JAIL_FILE, F2B.DAEMON_FILE]);
  const paths = files.map(o => o.path).join(' ');
  const restore = `for f in ${paths}; do if {{S}}test -f "$f.dockgate-prev"; then {{S}}mv -f "$f.dockgate-prev" "$f"; else {{S}}rm -f "$f"; fi; done`;
  const others = files.filter(o => !own.has(o.path));
  return {
    steps: [
      { label: 'Back up the fail2ban files that change', cmd: `command -v fail2ban-client >/dev/null 2>&1 || { echo "fail2ban is not installed - install it in Setup first"; exit 1; }; {{S}}mkdir -p /etc/fail2ban/jail.d /etc/fail2ban/fail2ban.d && for f in ${paths}; do if {{S}}test -f "$f"; then {{S}}cp -p "$f" "$f.dockgate-prev"; else {{S}}rm -f "$f.dockgate-prev"; fi; done` },
      // tee into an existing file keeps its owner and mode; DockGate's own files are 0644.
      ...files.map(o => ({ label: label && files.length === 1 ? label : `Write ${o.path}`, cmd: own.has(o.path) ? writeFile(o.path, o.text, '0644') : `echo ${b64(o.text)} | base64 -d | {{S}}tee ${o.path} >/dev/null` })),
      // recidive needs its log file to exist, or fail2ban refuses to start at all.
      { label: 'Test the whole configuration (fail2ban-client -t)', cmd: `{{S}}touch ${F2B.LOG_FILE}; {{S}}fail2ban-client -t >/dev/null 2>&1 || { out=$({{S}}fail2ban-client -t 2>&1 | tail -5); ${restore}; echo "fail2ban rejected the configuration - nothing was applied:"; echo "$out"; exit 1; }` },
      { label: 'Reload fail2ban (current bans are kept)', cmd: `if {{S}}fail2ban-client ping >/dev/null 2>&1; then {{S}}fail2ban-client reload >/dev/null; else {{S}}systemctl enable --now fail2ban; fi || { ${restore}; {{S}}fail2ban-client reload >/dev/null 2>&1; echo "reload failed - previous files restored"; exit 1; }` },
      { label: others.length ? 'Clean up (a copy of each other file is kept as *.dockgate-backup)' : 'Clean up', cmd: `${others.map(o => `{ {{S}}test -f ${o.path}.dockgate-prev && {{S}}cp -p ${o.path}.dockgate-prev ${o.path}.dockgate-backup; true; } && `).join('')}for f in ${paths}; do {{S}}rm -f "$f.dockgate-prev"; done; true` },
    ],
  };
}
// DockGate's two files from settings, plus `others` ([{ path, text }]) rewritten in the same job (taking settings
// over from jail.local and friends).
function fail2banSettingsPlan(settings, sshPort, others = []) {
  return fail2banWritePlan([{ path: F2B.JAIL_FILE, text: F2B.buildJailConf(settings, sshPort) }, { path: F2B.DAEMON_FILE, text: F2B.buildDaemonConf(settings) }, ...others]);
}
/** Every fail2ban config file DockGate shows in Configuration > Files (sections "file <path>"). */
const READ_F2B_FILES = 'for f in /etc/fail2ban/jail.d/* /etc/fail2ban/jail.local /etc/fail2ban/fail2ban.d/* /etc/fail2ban/fail2ban.local; do ' +
  '[ -f "$f" ] || continue; case "$f" in *" "*) continue;; *.conf|*.local) echo "@@file $f"; {{S}}cat "$f" 2>/dev/null;; esac; done';

/** Read several fail2ban files at once (sections "file0", "file1", ...). */
function readFilesScript(paths) {
  for (const p of paths) if (!/^\/etc\/fail2ban\/[\w.\/-]+$/.test(p) || p.includes('..')) throw new Error(`Refusing to read ${p}`);
  return paths.map((p, i) => `echo @@file${i}; {{S}}cat ${p} 2>/dev/null`).join('; ');
}

const f2bBanCmd = (jail, ip) => `{{S}}fail2ban-client set ${jail} banip ${ip}`;
const f2bUnbanCmd = (jail, ip) => jail ? `{{S}}fail2ban-client set ${jail} unbanip ${ip}` : `{{S}}fail2ban-client unban ${ip}`;

/** After an SSH port change: point the sshd jail at the new port (never fails the SSH job). */
function f2bPortSyncCmd(port) {
  const p = P.assertPort(port);
  return `if command -v fail2ban-client >/dev/null 2>&1 && {{S}}fail2ban-client ping >/dev/null 2>&1; then ` +
    `{{S}}mkdir -p /etc/fail2ban/jail.d; F=${F2B.JAIL_FILE}; ` +
    `if {{S}}grep -q '^\\[sshd\\]' "$F" 2>/dev/null; then {{S}}sed -i '/^\\[sshd\\]/,/^\\[/{/^port[[:space:]]*=/d}' "$F" && {{S}}sed -i '/^\\[sshd\\]/a port = ${p}' "$F"; ` +
    `else printf '\\n[sshd]\\nport = ${p}\\n' | {{S}}tee -a "$F" >/dev/null; fi; ` +
    `{{S}}fail2ban-client -t >/dev/null 2>&1 && {{S}}fail2ban-client reload >/dev/null 2>&1 && echo "fail2ban now bans port ${p}" || echo "WARNING: could not update fail2ban - set its sshd port to ${p} in the Fail2ban tab"; ` +
    `else echo "fail2ban not running - nothing to update"; fi; true`;
}

module.exports.READ_FAIL2BAN = READ_FAIL2BAN;
module.exports.fail2banSettingsPlan = fail2banSettingsPlan;
module.exports.f2bBanCmd = f2bBanCmd;
module.exports.f2bUnbanCmd = f2bUnbanCmd;
module.exports.f2bPortSyncCmd = f2bPortSyncCmd;

// Health snapshot taken before/after a firewall change: is fail2ban still running with its bans, and are
// the same number of containers running? (A firewall reload must not silently drop either.)
const READ_HEALTH = [
  'echo @@f2b; systemctl is-active fail2ban 2>/dev/null',
  `echo @@f2bbans; for j in $({{S}}fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr ',' ' '); do {{S}}fail2ban-client status "$j" 2>/dev/null | grep -o 'Currently banned:[[:space:]]*[0-9]*' | grep -o '[0-9]*$'; done`,
  'echo @@docker; {{S}}docker ps -q 2>/dev/null | wc -l',
].join('; ');
module.exports.READ_HEALTH = READ_HEALTH;
module.exports.UFW_RELOAD = `{{S}}ufw reload >/dev/null && { ${HONEYPOT_REARM}; }`;
module.exports.HONEYPOT_REARM = HONEYPOT_REARM;
Object.assign(module.exports, { FWD_RELOAD, fwdAddCmd, fwdRemoveCmd, fwdRichRule });

// ---------------------------------------------------------------- Services sub-pages (Docker, Time sync, Auto updates)
const UNITS = { docker: 'docker', timesync: 'chrony chronyd systemd-timesyncd', 'unattended-upgrades': 'unattended-upgrades apt-daily-upgrade dnf-automatic' };
const logsFor = (item) => `echo @@logs; for u in ${UNITS[item]}; do if systemctl list-unit-files "$u.service" >/dev/null 2>&1 && systemctl cat "$u.service" >/dev/null 2>&1; then echo "#unit=$u"; {{S}}journalctl -u "$u" -n 60 --no-pager -o short-iso 2>/dev/null; break; fi; done`;
const SERVICE_INFO = {
  docker: [
    "echo @@info; {{S}}docker info --format '{{json .}}' 2>/dev/null | head -c 60000",
    'echo @@daemon; {{S}}cat /etc/docker/daemon.json 2>/dev/null',
    "echo @@df; {{S}}docker system df 2>/dev/null",
  ],
  timesync: [
    'echo @@tracking; chronyc tracking 2>/dev/null',
    'echo @@sources; chronyc -n sources 2>/dev/null',
    'echo @@timedatectl; timedatectl 2>/dev/null',
    'echo @@conf; cat /etc/chrony/chrony.conf 2>/dev/null || cat /etc/chrony.conf 2>/dev/null',
  ],
  'unattended-upgrades': [
    'echo @@family; command -v apt-get >/dev/null 2>&1 && echo debian || echo rhel',
    'echo @@auto; cat /etc/apt/apt.conf.d/20auto-upgrades 2>/dev/null',
    'echo @@dockgate; cat /etc/apt/apt.conf.d/52dockgate-unattended 2>/dev/null',
    "echo @@timer; systemctl list-timers apt-daily-upgrade.timer dnf-automatic.timer --no-pager 2>/dev/null | sed -n '2,3p'",
    'echo @@last; {{S}}tail -n 40 /var/log/unattended-upgrades/unattended-upgrades.log 2>/dev/null',
    "echo @@pending; if command -v apt >/dev/null 2>&1; then apt list --upgradable 2>/dev/null | tail -n +2 | wc -l; else dnf -q check-update 2>/dev/null | grep -c '^[a-zA-Z0-9]'; fi",
    "echo @@rhel; grep -E '^(apply_updates|upgrade_type|reboot)[[:space:]]*=' /etc/dnf/automatic.conf 2>/dev/null",
    'echo @@rhtimer; systemctl is-enabled dnf-automatic.timer 2>/dev/null',
    "echo @@rhpkg; rpm -q dnf-automatic dnf5-plugin-automatic 2>/dev/null | grep -v 'not installed'",
    'echo @@reboot; [ -f /var/run/reboot-required ] && echo yes; true',
  ],
};
const serviceInfoScript = (item) => [...SERVICE_INFO[item], logsFor(item)].join('; ');

/** Docker daemon.json: log limits + live-restore, merged (backup), validated, applied. */
function dockerSettingsPlan({ maxSize, maxFile, liveRestore }) {
  const F = '/etc/docker/daemon.json';
  const py = `import json,sys,os;p='${F}';d=json.load(open(p)) if os.path.exists(p) and os.path.getsize(p)>0 else {};d['log-driver']=d.get('log-driver','json-file');o=d.setdefault('log-opts',{});o['max-size']=sys.argv[1];o['max-file']=sys.argv[2];d['live-restore']=sys.argv[3]=='true';json.dump(d,open(p,'w'),indent=2)`;
  const restore = `if {{S}}test -f ${F}.dockgate-prev; then {{S}}mv -f ${F}.dockgate-prev ${F}; else {{S}}rm -f ${F}; fi`;
  return {
    steps: [
      { label: 'Check Docker and swarm mode', cmd: `command -v docker >/dev/null 2>&1 || { echo "Docker is not installed"; exit 1; }; ${liveRestore ? `[ "$({{S}}docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null)" = active ] && { echo "live-restore cannot be used in swarm mode - turn it off"; exit 1; }; ` : ''}command -v python3 >/dev/null 2>&1 || { echo "python3 is needed to edit daemon.json safely"; exit 1; }` },
      { label: `Back up and update ${F}`, cmd: `{{S}}mkdir -p /etc/docker && { if {{S}}test -f ${F}; then {{S}}cp -p ${F} ${F}.dockgate-prev; else {{S}}rm -f ${F}.dockgate-prev; fi; } && {{S}}python3 -c ${shq(py)} ${maxSize} ${maxFile} ${liveRestore ? 'true' : 'false'}` },
      { label: 'Validate (dockerd --validate)', cmd: `if {{S}}dockerd --validate --config-file ${F} >/dev/null 2>&1 || ! {{S}}dockerd --help 2>/dev/null | grep -q -- --validate; then true; else out=$({{S}}dockerd --validate --config-file ${F} 2>&1 | tail -3); ${restore}; echo "Docker rejected daemon.json - restored: $out"; exit 1; fi` },
      { label: 'Apply (restart if no containers run, otherwise reload)', cmd: `if [ -z "$({{S}}docker ps -q 2>/dev/null)" ]; then {{S}}systemctl restart docker; else {{S}}systemctl reload docker; fi || { ${restore}; {{S}}systemctl restart docker; echo "Docker failed to apply the change - restored"; exit 1; }` },
      { label: 'Clean up', cmd: `{{S}}rm -f ${F}.dockgate-prev; true` },
    ],
  };
}

/** Debian/Ubuntu unattended-upgrades: on/off + automatic reboot (and when). */
function unattendedSettingsPlan({ enabled, autoReboot, rebootTime }) {
  const auto = `APT::Periodic::Update-Package-Lists "${enabled ? 1 : 0}";\nAPT::Periodic::Unattended-Upgrade "${enabled ? 1 : 0}";\n`;
  const dg = `// Managed by DockGate (Server Console > Services > Auto updates)\nUnattended-Upgrade::Automatic-Reboot "${autoReboot ? 'true' : 'false'}";\nUnattended-Upgrade::Automatic-Reboot-Time "${rebootTime}";\n`;
  const A = '/etc/apt/apt.conf.d/20auto-upgrades', D = '/etc/apt/apt.conf.d/52dockgate-unattended';
  return {
    steps: [
      { label: 'Check unattended-upgrades', cmd: `dpkg -l unattended-upgrades 2>/dev/null | grep -q '^ii' || { echo "unattended-upgrades is not installed - install it in Setup first"; exit 1; }; for f in ${A} ${D}; do if {{S}}test -f $f; then {{S}}cp -p $f $f.dockgate-prev; else {{S}}rm -f $f.dockgate-prev; fi; done` },
      { label: 'Write the settings', cmd: `${writeFile(A, auto, '0644')} && ${writeFile(D, dg, '0644')}` },
      { label: 'Validate (apt-config)', cmd: `apt-config dump >/dev/null 2>&1 || { for f in ${A} ${D}; do if {{S}}test -f $f.dockgate-prev; then {{S}}mv -f $f.dockgate-prev $f; else {{S}}rm -f $f; fi; done; echo "apt rejected the settings - restored"; exit 1; }; {{S}}rm -f ${A}.dockgate-prev ${D}.dockgate-prev` },
    ],
  };
}

/**
 * RHEL family dnf-automatic: on/off (timer + apply_updates), all vs security-only updates, reboot policy.
 * Keys are set in place in /etc/dnf/automatic.conf ([commands]); a missing key is added under [commands].
 */
function dnfAutomaticPlan({ enabled, upgradeType, reboot }) {
  if (!['default', 'security'].includes(upgradeType)) throw P.httpError(400, 'upgradeType must be default or security');
  if (!['never', 'when-needed'].includes(reboot)) throw P.httpError(400, 'reboot must be never or when-needed');
  const F = '/etc/dnf/automatic.conf';
  // active key -> replace it; else the first commented-out one -> un-comment it; else add under [commands]
  const set = (k, v) => `if {{S}}grep -qE '^[[:space:]]*${k}[[:space:]]*=' ${F}; then {{S}}sed -i -E 's/^[[:space:]]*${k}[[:space:]]*=.*/${k} = ${v}/' ${F}; ` +
    `elif {{S}}grep -qE '^#[[:space:]]*${k}[[:space:]]*=' ${F}; then {{S}}sed -i -E '0,/^#[[:space:]]*${k}[[:space:]]*=.*/s//${k} = ${v}/' ${F}; ` +
    `else {{S}}sed -i '/^\\[commands\\]/a ${k} = ${v}' ${F}; fi`;
  const restore = `{{S}}mv -f ${F}.dockgate-prev ${F}`;
  return {
    steps: [
      { label: 'Check dnf-automatic', cmd: `{{S}}test -f ${F} || { echo "dnf-automatic is not installed - install it in Setup > Auto updates"; exit 1; }; {{S}}grep -q '^\\[commands\\]' ${F} || { echo "${F} has no [commands] section"; exit 1; }; {{S}}cp -p ${F} ${F}.dockgate-prev` },
      { label: 'Write the settings', cmd: `{ ${set('apply_updates', enabled ? 'yes' : 'no')} && ${set('upgrade_type', upgradeType)} && ${set('reboot', reboot)}; } || { ${restore}; echo "could not write ${F} - restored"; exit 1; }` },
      { label: enabled ? 'Enable the daily timer' : 'Disable the daily timer', cmd: `${enabled ? '{{S}}systemctl enable --now dnf-automatic.timer' : '{{S}}systemctl disable --now dnf-automatic.timer'} >/dev/null 2>&1 || { ${restore}; echo "systemctl could not ${enabled ? 'enable' : 'disable'} dnf-automatic.timer - restored"; exit 1; }` },
      { label: 'Clean up', cmd: `{{S}}rm -f ${F}.dockgate-prev; true` },
    ],
  };
}
module.exports.dnfAutomaticPlan = dnfAutomaticPlan;
module.exports.serviceInfoScript = serviceInfoScript;
module.exports.SERVICE_INFO_ITEMS = Object.keys(SERVICE_INFO);
module.exports.dockerSettingsPlan = dockerSettingsPlan;
module.exports.unattendedSettingsPlan = unattendedSettingsPlan;

// ---------------------------------------------------------------- Time sync (chrony NTP sources)
const CHRONY_CONF = 'C=/etc/chrony/chrony.conf; [ -f $C ] || C=/etc/chrony.conf; [ -f $C ] || { echo "chrony is not installed - install it in Setup > Time sync"; exit 1; }';
const CHRONY_RESTORE = 'if {{S}}test -f $C.dockgate-prev; then {{S}}mv -f $C.dockgate-prev $C; fi';
const CHRONY_RESTART = '{{S}}systemctl restart chrony 2>/dev/null || {{S}}systemctl restart chronyd 2>/dev/null || {{S}}rc-service chronyd restart';

/**
 * Set chrony's NTP sources. servers = [{ host, type: 'pool'|'server' }]; empty = back to the distro's own.
 * The distro's pool/server lines are commented out with a "#dockgate# " marker (and restored when going
 * back to defaults); DockGate's sources live between BEGIN/END markers. Validated with `chronyd -p`.
 */
function ntpPlan({ servers }) {
  const block = '# BEGIN DOCKGATE-NTP - managed by DockGate (Server Console > Services > Time sync)\n' +
    servers.map(x => `${x.type} ${x.host} iburst`).join('\n') + '\n# END DOCKGATE-NTP\n';
  // remove DockGate's block, un-comment the distro's lines, drop trailing blank lines (no build-up)
  const reset = "{{S}}sed -i -e '/^# BEGIN DOCKGATE-NTP/,/^# END DOCKGATE-NTP/d' -e 's/^#dockgate# //' $C && {{S}}sed -i -e :a -e '/^\\n*$/{$d;N;ba' -e '}' $C";
  const apply = servers.length
    ? `${reset} && {{S}}sed -i -E 's/^(pool|server|peer)([[:space:]])/#dockgate# \\1\\2/' $C && echo ${b64('\n' + block)} | base64 -d | {{S}}tee -a $C >/dev/null`
    : reset;
  return {
    steps: [
      { label: 'Back up the chrony configuration', cmd: `${CHRONY_CONF}; {{S}}cp -p $C $C.dockgate-prev` },
      { label: servers.length ? `Use ${servers.map(x => x.host).join(', ')}` : "Go back to the distro's own NTP sources", cmd: `${CHRONY_CONF}; ${apply}` },
      { label: 'Validate (chronyd -p)', cmd: `${CHRONY_CONF}; {{S}}chronyd -p -f $C >/dev/null 2>&1 || { out=$({{S}}chronyd -p -f $C 2>&1 | tail -2); ${CHRONY_RESTORE}; echo "chrony rejected the configuration - restored: $out"; exit 1; }` },
      { label: 'Restart chrony', cmd: `${CHRONY_CONF}; ${CHRONY_RESTART} || { ${CHRONY_RESTORE}; ${CHRONY_RESTART}; echo "chrony failed to start - previous configuration restored"; exit 1; }` },
      { label: 'Clean up', cmd: `${CHRONY_CONF}; {{S}}rm -f $C.dockgate-prev; true` },
    ],
  };
}
module.exports.ntpPlan = ntpPlan;

// ---------------------------------------------------------------- UFW on/off
/**
 * Turn UFW on with a lifeline: the SSH port(s) are allowed BEFORE enabling, a rollback (`ufw disable`)
 * is armed, and a NEW SSH login must succeed or the firewall is switched off again.
 * opts: { id, sshPorts: [n], webPorts: [n], test }
 */
function ufwEnablePlan({ id, sshPorts, webPorts, test }) {
  const allow = [...new Set([...sshPorts, ...webPorts].map(P.assertPort))];
  return {
    steps: [
      { label: 'Make sure UFW is installed', cmd: 'command -v ufw >/dev/null 2>&1 || { if command -v apt-get >/dev/null 2>&1; then {{S}}env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y ufw >/dev/null; else echo "UFW is not available on this distribution - use firewalld (Setup > Firewall)"; exit 1; fi; }' },
      { label: `Allow ${allow.map(p => p + '/tcp').join(', ')} before switching on`, cmd: allow.map(p => `{{S}}ufw allow ${p}/tcp >/dev/null`).join(' && ') },
      { label: 'Arm automatic rollback (120 s)', cmd: armRollback(id, 'ufw --force disable >/dev/null 2>&1') },
      { label: 'Switch the firewall on (deny incoming by default)', cmd: '{{S}}ufw default deny incoming >/dev/null && {{S}}ufw default allow outgoing >/dev/null && {{S}}ufw --force enable >/dev/null && { ' + HONEYPOT_REARM + '; }', rollbackOnFail: true },
      { label: 'Open a NEW SSH connection to test', test, rollbackOnFail: true },
      { label: 'Keep the change and cancel the rollback', cmd: `${commitRollback(id)}; true` },
    ],
    rollback: rollbackNow(id),
  };
}
const UFW_DISABLE = '{{S}}ufw --force disable >/dev/null';
module.exports.ufwEnablePlan = ufwEnablePlan;

// ---------------------------------------------------------------- per-port sources (one rule per source)
const ufwAct = (a) => (a === 'LIMIT' ? 'limit' : 'allow');
/**
 * Commands that turn a port's current sources into the wanted ones. Adds run first, then removes, so a
 * source that stays is never interrupted. UFW rules are deleted by their spec (not by number - numbers
 * shift as rules are added); the spec matches a rule regardless of its comment.
 *   cur:  [{ src, action, proto|null, kind?, key? }]   (from the server)
 *   add:  [{ src, tag }]                                (normalised addresses or 'any')
 */
function sourcesCmds({ backend, zone, port, proto, route, add, remove }) {
  P.assertPort(port); P.assertProto(proto);
  const out = [];
  if (backend === 'firewalld') {
    for (const a of add) out.push(a.src === 'any'
      ? `{{S}}firewall-cmd --permanent --zone=${zone} --add-port=${port}/${proto} >/dev/null`
      : `{{S}}firewall-cmd --permanent --zone=${zone} --add-rich-rule=${shq(fwdRichRule({ port, proto, from: a.src, action: 'allow' }))} >/dev/null`);
    const rm = fwdRemoveCmd(zone, remove.map(r => ({ kind: r.kind, key: r.key })));
    if (rm !== 'true') out.push(rm.replace(/ && \{\{S\}\}firewall-cmd --reload >\/dev\/null$/, ''));
    if (out.length) out.push(FWD_RELOAD);
    return out;
  }
  const verb = route ? 'ufw route' : 'ufw';
  for (const a of add) {
    const src = a.src === 'any' ? 'any' : P.assertSource(a.src);
    out.push(`{{S}}${verb} allow proto ${proto} from ${src} to any port ${port}${a.src === 'any' ? '' : ` comment 'dockgate:${String(a.tag).replace(/[^A-Za-z0-9_-]/g, '')}'`} >/dev/null`);
  }
  for (const r of remove) {
    const src = r.src === 'any' ? 'any' : P.assertSource(r.src);
    out.push(`{{S}}${verb} delete ${ufwAct(r.action)}${r.proto ? ` proto ${r.proto}` : ''} from ${src} to any port ${port} >/dev/null`);
  }
  return out;
}
/** The same change with a lifeline (for the SSH port): backup, rollback armed, apply, new-login test. */
function sourcesLifelinePlan({ id, backend, zone, cmds, test }) {
  const files = backend === 'firewalld' ? [`/etc/firewalld/zones/${fwdZone(zone)}.xml`] : ['/etc/ufw/user.rules', '/etc/ufw/user6.rules'];
  const backup = files.map(f => `if {{S}}test -f ${f}; then {{S}}cp -p ${f} ${f}.dockgate-prev; else {{S}}touch ${f}.dockgate-none; fi`).join('; ');
  const restoreRoot = files.map(f => `if [ -f ${f}.dockgate-prev ]; then mv -f ${f}.dockgate-prev ${f}; elif [ -f ${f}.dockgate-none ]; then rm -f ${f} ${f}.dockgate-none; fi`).join('\n') +
    (backend === 'firewalld' ? '\nfirewall-cmd --reload >/dev/null 2>&1' : '\nufw reload >/dev/null 2>&1');
  const clean = files.map(f => `{{S}}rm -f ${f}.dockgate-prev ${f}.dockgate-none`).join('; ');
  return {
    steps: [
      { label: 'Back up the firewall rules', cmd: backup },
      { label: 'Arm automatic rollback (120 s)', cmd: armRollback(id, restoreRoot) },
      { label: 'Apply the new sources', cmd: cmds.join(' && '), rollbackOnFail: true },
      { label: 'Open a NEW SSH connection to test', test, rollbackOnFail: true },
      { label: 'Keep the change and cancel the rollback', cmd: `${commitRollback(id)}; ${clean}; true` },
    ],
    rollback: rollbackNow(id),
  };
}
Object.assign(module.exports, { sourcesCmds, sourcesLifelinePlan });
module.exports.UFW_DISABLE = UFW_DISABLE;
module.exports.READ_F2B_FILES = READ_F2B_FILES;

// Lifeline helpers for other plan builders (server/sysconf.js: network changes).
Object.assign(module.exports, { _armRollback: armRollback, _commitRollback: commitRollback, _rollbackNow: rollbackNow });
