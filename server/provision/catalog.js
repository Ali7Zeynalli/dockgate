// Provisioning check-matrix - the SINGLE source of truth for both the runner and the read-only
// "how it works" explainer. Each item declares, per distro family, a detect / install / verify shell
// command. Commands run over SSH as the connecting user; privileged steps use `sudo` (the runner gates
// on sudo/root capability). detect exit 0 => already present => install is skipped (idempotent).
//
// SAFETY: commands here are the ONLY thing the runner may execute - the UI can never inject free shell
// (it only toggles item ids). Lockout-risky items (firewall, ssh-hardening) carry risk:'high' and are
// guarded by the runner (key-present check, SSH-allow bundle, explicit confirm).

// apt waits up to 5 min for the dpkg lock instead of failing - on a fresh cloud VPS, cloud-init and
// unattended-upgrades hold it for the first minutes. DEBIAN_FRONTEND keeps every install non-interactive.
const APT = 'sudo DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300';
// Keep locally modified config files on upgrade instead of stopping at dpkg's "keep or replace?" prompt.
const APT_KEEP_CONF = '-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold';
// RHEL: EPEL via the epel-release package (Rocky/Alma/CentOS), or the upstream RPM on real RHEL.
const EPEL = 'sudo dnf -y install epel-release || sudo dnf -y install "https://dl.fedoraproject.org/pub/epel/epel-release-latest-$(rpm -E %rhel).noarch.rpm"';
// Amazon Linux shares the rhel family but has no EPEL / get.docker.com support - steps branch on this.
const IS_AMZN = '[ "$(. /etc/os-release; echo $ID)" = amzn ]';


// Swap: a 4 GB /swapfile + swappiness 10 in DockGate's sysctl file (server/swap.js - the same scripts as System > Disks).
const SWAP = require('../swap');

// Docker daemon.json: log rotation + live-restore. Fresh file -> written; existing file -> merged with
// python3 (a backup is kept); no python3 -> refuse rather than clobber the admin's config. live-restore is
// incompatible with swarm mode, so it is left out there. With no running containers dockerd restarts;
// otherwise it reloads (the new defaults apply to containers created afterwards either way).
const DOCKER_CFG_DETECT = 'sudo grep -q \'"max-size"\' /etc/docker/daemon.json 2>/dev/null';
const DOCKER_CFG_INSTALL = 'LR=true; [ "$(sudo docker info --format \'{{.Swarm.LocalNodeState}}\' 2>/dev/null)" = active ] && LR=false; sudo mkdir -p /etc/docker && ' +
  'if [ ! -s /etc/docker/daemon.json ]; then printf \'{\\n  "log-driver": "json-file",\\n  "log-opts": { "max-size": "10m", "max-file": "3" },\\n  "live-restore": %s\\n}\\n\' "$LR" | sudo tee /etc/docker/daemon.json >/dev/null; ' +
  'elif command -v python3 >/dev/null; then sudo cp -p /etc/docker/daemon.json /etc/docker/daemon.json.dockgate.bak && sudo python3 -c "import json,sys;p=\'/etc/docker/daemon.json\';d=json.load(open(p));d.setdefault(\'log-driver\',\'json-file\');o=d.setdefault(\'log-opts\',{});o.setdefault(\'max-size\',\'10m\');o.setdefault(\'max-file\',\'3\');d.setdefault(\'live-restore\',sys.argv[1]==\'true\');json.dump(d,open(p,\'w\'),indent=2)" "$LR"; ' +
  'else echo "/etc/docker/daemon.json already exists and python3 is missing - add log-opts by hand"; false; fi && ' +
  'if [ -z "$(sudo docker ps -q 2>/dev/null)" ]; then sudo systemctl restart docker; else sudo systemctl reload docker; fi';


// SSH hardening into DockGate's single managed sshd drop-in (see ssh-hardening below).
const SSH_DROPIN = '/etc/ssh/sshd_config.d/10-dockgate-access.conf';
const SSH_LEGACY = '/etc/ssh/sshd_config.d/99-dockgate.conf';
const SSH_HARDEN_DETECT = `sudo grep -qsi '^MaxAuthTries' ${SSH_DROPIN} ${SSH_LEGACY}`;
const SSH_HARDEN_INSTALL = `F=${SSH_DROPIN}; L=${SSH_LEGACY}; sudo mkdir -p /etc/ssh/sshd_config.d && ` +
  `{ sudo test -s $F || echo "# Managed by DockGate (Server Console > Access & SSH). Edit there, not by hand." | sudo tee $F >/dev/null; } && ` +
  `sudo cp -p $F $F.dockgate-prev && { sudo test -f $L && sudo cp -p $L $L.dockgate-prev; true; } && ` +
  'for kv in "MaxAuthTries 3" "LoginGraceTime 30" "PermitEmptyPasswords no" "X11Forwarding no" "ClientAliveInterval 300" "ClientAliveCountMax 2"; do ' +
  // Global settings go before the first "Match" line: one appended after a Match User block would apply to
  // that user only (or make sshd -t fail) - the per-user rules sit at the end of this file.
  'k=$(echo "$kv" | cut -d" " -f1); sudo grep -qi "^$k " $F || { sudo awk -v kv="$kv" \'!d && /^Match /{print kv; d=1} {print} END{if (!d) print kv}\' $F | sudo tee $F.dockgate-new >/dev/null && sudo mv -f $F.dockgate-new $F; } || exit 1; done && sudo rm -f $L && ' +
  `{ sudo sshd -t || { sudo mv -f $F.dockgate-prev $F; sudo test -f $L.dockgate-prev && sudo mv -f $L.dockgate-prev $L; echo "sshd rejected the config - restored"; false; }; } && ` +
  'sudo rm -f $F.dockgate-prev $L.dockgate-prev && (sudo systemctl reload ssh 2>/dev/null || sudo systemctl reload sshd 2>/dev/null || true)';

// Fail2ban: DockGate's managed jail + daemon files (same builder as Server Console > Fail2ban), with the
// jail on the port sshd really uses, the log file recidive reads, then a clean (re)start.
const F2B_WRITE = (() => {
  const F2B = require('../security/fail2ban');
  const s = F2B.normalizeSettings(F2B.DEFAULTS);
  const b = (t) => Buffer.from(t, 'utf8').toString('base64');
  return `sudo mkdir -p /etc/fail2ban/jail.d /etc/fail2ban/fail2ban.d && echo ${b(F2B.buildJailConf(s, 22))} | base64 -d | sudo tee ${F2B.JAIL_FILE} >/dev/null && ` +
    `P=$(echo "$SSH_CONNECTION" | awk "{print \\$4}") && sudo sed -i "s/^port = .*/port = \${P:-22}/" ${F2B.JAIL_FILE} && ` +
    // DockGate's own address goes into the allowlist, so fail2ban never bans the connection that manages it.
    `IP=$(echo "$SSH_CONNECTION" | awk "{print \\$1}") && case "$IP" in ""|*[!0-9a-fA-F:.]*) ;; *) sudo sed -i "s|^ignoreip = \\(.*\\)$|ignoreip = \\1 $IP|" ${F2B.JAIL_FILE} ;; esac && ` +
    `echo ${b(F2B.buildDaemonConf(s))} | base64 -d | sudo tee ${F2B.DAEMON_FILE} >/dev/null && sudo touch ${F2B.LOG_FILE} && ` +
    'sudo fail2ban-client -t >/dev/null && sudo systemctl enable fail2ban && sudo systemctl restart fail2ban';
})();

// What each component does to the server, for the Setup table's expandable rows: a one-line summary
// (`short`), what it installs, writes and sets, and where it is changed later. Kept next to ITEMS so the
// text follows the commands above; per-distro differences are spelled out (Debian/Ubuntu, RHEL family).
const CHANGES = {
  update: { short: 'Package index + available upgrades', installs: ['Available package upgrades (apt upgrade, dnf upgrade, apk upgrade)'], writes: [], sets: [], editIn: 'Runs every time; nothing to change later.' },
  'base-utils': { short: 'curl, ca-certificates, gnupg, git', installs: ['curl', 'ca-certificates', 'gnupg (gnupg2 on RHEL)', 'git', 'sudo (RHEL)'], writes: [], sets: [], editIn: '' },
  timesync: { short: 'Accurate clock (chrony)', installs: ['chrony'], writes: [], sets: ['chrony service enabled and started, with the distro\'s default time sources'], editIn: 'Server Console > Services > Time sync' },
  firewall: { short: 'Deny incoming; allow SSH, 80, 443', installs: ['ufw (Debian/Ubuntu), firewalld (RHEL)'], writes: ['Firewall rules'], sets: ['allow the SSH port DockGate is connected on (before enabling)', 'allow 80/tcp and 443/tcp', 'firewall enabled - everything else incoming is denied'], editIn: 'Server Console > Firewall' },
  'ssh-hardening': { short: '3 auth tries, 30 s grace, idle drop ~10 min', installs: [], writes: ['/etc/ssh/sshd_config.d/10-dockgate-access.conf'], sets: ['MaxAuthTries 3', 'LoginGraceTime 30', 'PermitEmptyPasswords no', 'X11Forwarding no', 'ClientAliveInterval 300', 'ClientAliveCountMax 2', 'a value already set in the file is kept; checked with sshd -t, restored if rejected'], editIn: 'Server Console > Access & SSH' },
  fail2ban: { short: 'Bans IPs after failed SSH logins', installs: ['fail2ban', 'python3-systemd (RHEL, from EPEL)'], writes: ['/etc/fail2ban/jail.d/dockgate.conf', '/etc/fail2ban/fail2ban.d/dockgate.conf'], sets: ['sshd: 3 failures within 1d -> 24h ban, then 4d, 8d ... up to 30d', 'recidive: 3 bans within 30d -> 1w on every port', 'ban history kept 30d', "DockGate's own address in the allowlist"], editIn: 'Server Console > Fail2ban' },
  'unattended-upgrades': { short: 'Security patches applied automatically', installs: ['unattended-upgrades (Debian/Ubuntu), dnf-automatic (RHEL)'], writes: ['/etc/apt/apt.conf.d/20auto-upgrades (Debian/Ubuntu)', '/etc/dnf/automatic.conf (RHEL)'], sets: ['daily package list update and unattended upgrade (Debian/Ubuntu)', 'apply_updates = yes and the dnf-automatic timer on (RHEL)'], editIn: 'Server Console > Services > Auto updates' },
  swap: { short: '4 GB swap file, swappiness 10', installs: [], writes: ['/swapfile', '/etc/fstab (one line)', '/etc/sysctl.d/99-dockgate.conf (one line)'], sets: ['4 GB, needs 5 GB free on the disk', 'vm.swappiness=10 (a value already set in Kernel is kept)', 'a server that already has swap is left as it is'], editIn: 'Server Console > System > Disks > Swap' },
  docker: { short: 'Engine, CLI, containerd, buildx, compose v2', installs: ['Docker Engine, CLI, containerd, buildx, compose v2 plugin', 'from Docker\'s official repository (Amazon Linux: distro package + compose plugin)'], writes: ["Docker's package repository and signing key"], sets: ['docker service enabled and started'], editIn: 'Server Console > Services > Docker' },
  'docker-config': { short: 'Logs 10 MB × 3 per container, live-restore', installs: [], writes: ['/etc/docker/daemon.json (merged into an existing file, a copy kept as daemon.json.dockgate.bak)'], sets: ['log-driver json-file', 'max-size 10m, max-file 3', 'live-restore true (false in swarm mode)', 'only containers created afterwards get the limits'], editIn: 'Server Console > Services > Docker' },
  'deploy-user': { short: 'Non-root user with sudo, Docker and its own SSH key', installs: [], writes: ['/etc/sudoers.d/90-dockgate-<user>', '~<user>/.ssh/authorized_keys'], sets: ['user name asked when you run it (default "deploy")', 'passwordless sudo and the docker group', 'DockGate switches to this user after the key login is proven', 'password login stays on (turned off separately in Access & SSH)'], editIn: 'Server Console > Users & keys' },
  'docker-group': { short: 'docker without sudo for the SSH user', installs: [], writes: [], sets: ['the SSH user is added to the docker group (root-equivalent)'], editIn: 'Server Console > Users & keys' },
};

// Canonical order (lower seq runs first): base -> identity -> perimeter -> service.
const ITEMS = [
  {
    id: 'update', seq: 10, label: 'System update', group: 'base', risk: 'low', needsSudo: true,
    // An ACTION, not a detectable component: you can't idempotently "detect" a fully-upgraded system,
    // so detect is `false` (always runs). The UI shows it as "runs every time", not "missing".
    alwaysRun: true,
    description: 'Refresh the package index and apply available upgrades - closes known CVEs before anything else is installed.',
    distro: {
      debian: { detect: 'false', install: `${APT} update && ${APT} -y ${APT_KEEP_CONF} upgrade`, verify: 'true' },
      rhel:   { detect: 'false', install: 'sudo dnf -y upgrade --refresh', verify: 'true' },
      alpine: { detect: 'false', install: 'sudo apk update && sudo apk upgrade --available', verify: 'true' },
    },
  },
  {
    id: 'base-utils', seq: 20, label: 'Base utilities', group: 'base', risk: 'low', needsSudo: true,
    description: 'curl, ca-certificates, gnupg, git - prerequisites for the Docker repo and most setup steps.',
    distro: {
      debian: { detect: 'command -v curl && command -v git && command -v gpg && command -v sudo', install: `${APT} update && ${APT} install -y curl ca-certificates gnupg git sudo`, verify: 'command -v curl && command -v git && command -v sudo' },
      rhel:   { detect: 'command -v curl && command -v git && command -v sudo', install: 'sudo dnf -y install curl ca-certificates gnupg2 git sudo', verify: 'command -v curl && command -v git' },
      alpine: { detect: 'command -v curl && command -v git', install: 'sudo apk add curl ca-certificates gnupg git', verify: 'command -v curl && command -v git' },
    },
  },
  {
    id: 'timesync', seq: 30, label: 'Time sync (chrony)', group: 'system', risk: 'low', needsSudo: true,
    description: 'Accurate clock - TLS, logs and 2FA all depend on it.',
    distro: {
      debian: { detect: 'command -v chronyd || timedatectl show -p NTPSynchronized --value 2>/dev/null | grep -qx yes', install: `${APT} install -y chrony && (sudo systemctl enable --now chrony 2>/dev/null || sudo systemctl enable --now chronyd)`, verify: 'timedatectl show -p NTPSynchronized --value 2>/dev/null | grep -qx yes || systemctl is-active chronyd' },
      rhel:   { detect: 'command -v chronyd', install: 'sudo dnf -y install chrony && sudo systemctl enable --now chronyd', verify: 'systemctl is-active chronyd' },
      alpine: { detect: 'command -v chronyd', install: 'sudo apk add chrony && sudo rc-update add chronyd default && sudo rc-service chronyd start', verify: 'rc-service chronyd status' },
    },
  },
  {
    id: 'firewall', seq: 40, label: 'Firewall (UFW)', group: 'security', risk: 'high', needsSudo: true,
    description: 'Default-deny incoming, allow only SSH + 80/443. The CURRENT SSH port is allowed BEFORE enabling, so you are not locked out.',
    distro: {
      // Allow the port we're actually connected on (SSH_CONNECTION server port) before enabling - lockout guard.
      debian: {
        detect: 'sudo ufw status 2>/dev/null | grep -qi "Status: active"',
        install: `${APT} install -y ufw && P=$(echo "$SSH_CONNECTION" | awk "{print \\$4}") && sudo ufw allow "\${P:-22}"/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw --force enable`,
        verify: 'sudo ufw status | grep -qi "Status: active"',
      },
      rhel: {
        detect: 'sudo firewall-cmd --state 2>/dev/null | grep -qx running',
        // The port we're connected on is opened too (sshd may not be on 22) - otherwise enabling locks you out.
        install: 'sudo dnf -y install firewalld && sudo systemctl enable --now firewalld && P=$(echo "$SSH_CONNECTION" | awk "{print \\$4}") && sudo firewall-cmd --permanent --add-port="${P:-22}"/tcp && sudo firewall-cmd --permanent --add-service=ssh && sudo firewall-cmd --permanent --add-service=http && sudo firewall-cmd --permanent --add-service=https && sudo firewall-cmd --reload',
        verify: 'sudo firewall-cmd --state | grep -qx running',
      },
    },
  },
  {
    id: 'ssh-hardening', seq: 50, label: 'SSH hardening', group: 'security', risk: 'low', needsSudo: true,
    // SAFE hardening only - never disables password auth or root login (that is Access & SSH's job, with
    // its lockout guards). Values go into DockGate's ONE managed sshd file (10-dockgate-access.conf, also
    // edited by Access & SSH); a key the admin already set there is kept. The old 99-dockgate.conf is
    // folded in and removed. `sshd -t` failure restores the previous files.
    description: 'Safe SSH hardening - limit auth attempts (3), 30 s login grace time, no empty passwords, no X11 forwarding, drop dead connections after ~10 min. Does NOT disable password or root login, so it cannot lock you out. Written to the same file Access & SSH manages; values you already set there are kept.',
    distro: {
      debian: { detect: SSH_HARDEN_DETECT, install: SSH_HARDEN_INSTALL, verify: SSH_HARDEN_DETECT },
      rhel:   { detect: SSH_HARDEN_DETECT, install: SSH_HARDEN_INSTALL, verify: SSH_HARDEN_DETECT },
    },
  },
  {
    id: 'fail2ban', seq: 60, label: 'Fail2ban', group: 'security', risk: 'low', needsSudo: true,
    description: 'Bans IPs after repeated failed SSH logins - reduces brute-force noise. Writes its own /etc/fail2ban/jail.d/dockgate.conf; an existing jail.local is left untouched.',
    distro: {
      debian: { detect: 'systemctl is-active --quiet fail2ban', install: `${APT} install -y fail2ban python3-systemd && ${F2B_WRITE}`, verify: 'systemctl is-active --quiet fail2ban' },
      rhel:   { detect: 'systemctl is-active --quiet fail2ban', install: `if ${IS_AMZN}; then echo "fail2ban is not packaged for Amazon Linux"; false; fi && (${EPEL}) && sudo dnf -y install fail2ban python3-systemd && ${F2B_WRITE}`, verify: 'systemctl is-active --quiet fail2ban' },
    },
  },
  {
    id: 'unattended-upgrades', seq: 70, label: 'Automatic security updates', group: 'security', risk: 'low', needsSudo: true,
    description: 'Applies security patches automatically going forward.',
    distro: {
      debian: { detect: 'dpkg -l unattended-upgrades 2>/dev/null | grep -q "^ii"', install: `${APT} install -y unattended-upgrades` + ' && printf "APT::Periodic::Update-Package-Lists \\"1\\";\\nAPT::Periodic::Unattended-Upgrade \\"1\\";\\n" | sudo tee /etc/apt/apt.conf.d/20auto-upgrades >/dev/null', verify: 'dpkg -l unattended-upgrades | grep -q "^ii"' },
      rhel:   { detect: 'rpm -q dnf-automatic', install: 'sudo dnf -y install dnf-automatic && sudo sed -i "s/^apply_updates =.*/apply_updates = yes/" /etc/dnf/automatic.conf && sudo systemctl enable --now dnf-automatic.timer', verify: 'systemctl is-enabled dnf-automatic.timer' },
    },
  },
  {
    id: 'swap', seq: 80, label: 'Swap file', group: 'system', risk: 'low', needsSudo: true, optional: true,
    description: 'A 4 GB swap file + low swappiness - an OOM safety net for Docker builds and memory spikes. Refused (with the reason) when the disk lacks room or the server is a container VPS; a file the kernel does not take is removed again.',
    distro: {
      debian: { detect: 'swapon --show | grep -q .', install: SWAP.setupInstall('sudo '), verify: 'swapon --show | grep -q .' },
      rhel:   { detect: 'swapon --show | grep -q .', install: SWAP.setupInstall('sudo '), verify: 'swapon --show | grep -q .' },
    },
  },
  {
    id: 'docker', seq: 90, label: 'Docker Engine + Compose', group: 'base', risk: 'medium', needsSudo: true,
    description: 'Docker Engine, CLI, containerd, buildx and the compose v2 plugin from Docker\'s official repository (Amazon Linux: the distro package + the compose plugin).',
    distro: {
      // get.docker.com is fine for first install when detect-gated (we never re-run it); compose plugin comes with it.
      debian: { detect: 'command -v docker && docker compose version', install: 'curl -fsSL https://get.docker.com | sudo sh && sudo systemctl enable --now docker', verify: 'sudo docker info >/dev/null 2>&1 && docker compose version' },
      rhel:   { detect: 'command -v docker && docker compose version', install: `if ${IS_AMZN}; then sudo dnf -y install docker && sudo mkdir -p /usr/local/lib/docker/cli-plugins && sudo curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-$(uname -m)" -o /usr/local/lib/docker/cli-plugins/docker-compose && sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose; else curl -fsSL https://get.docker.com | sudo sh; fi && sudo systemctl enable --now docker`, verify: 'sudo docker info >/dev/null 2>&1 && docker compose version' },
      alpine: { detect: 'command -v docker && docker compose version', install: 'sudo apk add docker docker-cli-compose && sudo rc-update add docker default && sudo rc-service docker start', verify: 'sudo docker info >/dev/null 2>&1' },
    },
  },
  {
    id: 'docker-config', seq: 92, label: 'Docker log limits', group: 'base', risk: 'low', needsSudo: true,
    description: 'Caps container logs (json-file, 10 MB × 3 per container) so they cannot fill the disk, and turns on live-restore (containers keep running while dockerd restarts; skipped in swarm mode). Merges into an existing /etc/docker/daemon.json. Applies to containers created afterwards.',
    dependsOn: ['docker'],
    distro: {
      debian: { detect: DOCKER_CFG_DETECT, install: DOCKER_CFG_INSTALL, verify: DOCKER_CFG_DETECT },
      rhel:   { detect: DOCKER_CFG_DETECT, install: DOCKER_CFG_INSTALL, verify: DOCKER_CFG_DETECT },
      alpine: { detect: DOCKER_CFG_DETECT, install: DOCKER_CFG_INSTALL.replace('sudo systemctl restart docker', 'sudo rc-service docker restart').replace('sudo systemctl reload docker', 'sudo rc-service docker reload'), verify: DOCKER_CFG_DETECT },
    },
  },
  {
    id: 'deploy-user', seq: 95, label: 'Deploy user (non-root + SSH key)', group: 'security', risk: 'medium', needsSudo: true,
    // Not a shell step: the provisioning runner hands it to the guarded deploy-user job (server/security),
    // which creates "deploy", tests a NEW key login and only then switches DockGate's connection.
    special: 'deploy-user',
    description: 'Creates a non-root user (the name you type when you run it, default "deploy") with passwordless sudo and Docker access, generates an SSH key for it, proves the key login works, then switches DockGate to that user - also when DockGate now connects as another user such as "ubuntu". Password login is NOT turned off here - that is a separate, confirmed step in Access & SSH. (Use Overview > Create deploy user to add your own public key too.)',
    dependsOn: ['base-utils'],
    distro: {
      debian: { detect: "sudo sh -c 'ls /etc/sudoers.d/90-dockgate-*' >/dev/null 2>&1", install: 'true', verify: 'true' },
      rhel:   { detect: "sudo sh -c 'ls /etc/sudoers.d/90-dockgate-*' >/dev/null 2>&1", install: 'true', verify: 'true' },
      alpine: { detect: "sudo sh -c 'ls /etc/sudoers.d/90-dockgate-*' >/dev/null 2>&1", install: 'true', verify: 'true' },
    },
  },
  {
    id: 'docker-group', seq: 100, label: 'Docker group (rootless CLI)', group: 'base', risk: 'medium', needsSudo: true, optional: true,
    description: 'Add the SSH user to the docker group so `docker` runs without sudo. NOTE: docker-group membership is root-equivalent.',
    dependsOn: ['docker'],
    distro: {
      debian: { detect: 'id -nG | grep -qw docker', install: 'sudo usermod -aG docker "$(id -un)"', verify: 'getent group docker | grep -qw "$(id -un)"' },
      rhel:   { detect: 'id -nG | grep -qw docker', install: 'sudo usermod -aG docker "$(id -un)"', verify: 'getent group docker | grep -qw "$(id -un)"' },
      alpine: { detect: 'id -nG | grep -qw docker', install: 'sudo addgroup "$(id -un)" docker', verify: 'getent group docker | grep -qw "$(id -un)"' },
    },
  },
];

// Preset -> ordered item ids. 'custom' is supplied by the UI via the `only` list.
const PRESETS = {
  'just-docker': ['update', 'docker', 'docker-config', 'docker-group'],
  'secure-baseline': ['update', 'base-utils', 'firewall', 'ssh-hardening', 'fail2ban', 'docker', 'docker-config', 'deploy-user', 'docker-group'],
  'full': ITEMS.map(i => i.id),
};

const byId = Object.fromEntries(ITEMS.map(i => [i.id, i]));

// Map an /etc/os-release ID (or ID_LIKE) to a distro family key used in item.distro.
function distroFamily(osId) {
  const id = String(osId || '').toLowerCase();
  if (/(debian|ubuntu|mint|pop|raspbian|kali)/.test(id)) return 'debian';
  if (/(rhel|centos|fedora|rocky|almalinux|alma|amzn|ol)/.test(id)) return 'rhel';
  if (/alpine/.test(id)) return 'alpine';
  return null;
}

// Resolve a preset (or custom `only` list) to an ordered, dependency-closed list of item ids.
function resolveItems(preset, only) {
  let ids;
  if (preset === 'custom') ids = Array.isArray(only) ? only.filter(id => byId[id]) : [];
  else ids = (PRESETS[preset] || []).slice();
  // pull in dependsOn
  const set = new Set(ids);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...set]) {
      for (const dep of (byId[id].dependsOn || [])) {
        if (!set.has(dep)) { set.add(dep); changed = true; }
      }
    }
  }
  return [...set].sort((a, b) => byId[a].seq - byId[b].seq);
}

// Build a concrete execution plan for a distro. Throws (no fabricated commands) on an unknown/unsupported distro.
function buildPlanForDistro(itemIds, osId) {
  const family = distroFamily(osId);
  if (!family) { const e = new Error(`Unsupported distro: ${osId || '(unknown)'}`); e.statusCode = 400; throw e; }
  const plan = [];
  for (const id of itemIds) {
    const item = byId[id];
    if (!item) continue;
    const cmds = item.distro[family];
    if (!cmds) { plan.push({ id, seq: item.seq, label: item.label, risk: item.risk, requiresKey: !!item.requiresKey, na: true, reason: `not available on ${family}` }); continue; }
    plan.push({ id, seq: item.seq, label: item.label, risk: item.risk, requiresKey: !!item.requiresKey, special: item.special || null, detect: cmds.detect, install: cmds.install, verify: cmds.verify });
  }
  return plan;
}

// Apply the lockout/risk guards on top of resolveItems. `hasKey` = the server uses key-based SSH.
// Returns { itemIds, skipped }. Throws an error with statusCode 409 + .risks when high-risk items
// (firewall, ssh-hardening) are requested without explicit confirmation. Pure - no DB/SSH.
function guardedResolve({ hasKey, preset, only, confirm }) {
  let ids = resolveItems(preset, only);
  const skipped = [];
  ids = ids.filter(id => {
    if (byId[id].requiresKey && !hasKey) {
      skipped.push({ id, label: byId[id].label, reason: 'requires key-based SSH (would lock out a password login)' });
      return false;
    }
    return true;
  });
  const risks = ids.filter(id => byId[id].risk === 'high').map(id => ({ id, label: byId[id].label }));
  if (risks.length && !confirm) {
    const e = new Error('Confirmation required for risky steps');
    e.statusCode = 409;
    e.risks = risks;
    throw e;
  }
  return { itemIds: ids, skipped };
}

const DEFAULT_DEPLOY_USER = 'deploy';

/**
 * Whether the Setup "Deploy user" item must create a user. Pure - no DB/SSH.
 * connectionUser/hasKey: how DockGate connects now. requested: the name typed in the Run dialog, or
 * null when none was asked (a preset re-run). A typed name is created unless DockGate already connects
 * as exactly that user with a key - so a cloud server reached as "ubuntu" still gets its own deploy user.
 * Without a typed name a non-root key login is kept, so a re-run never adds an admin nobody asked for.
 * Returns { run: true, username } or { run: false, reason }.
 */
function deployUserAction({ connectionUser, hasKey, requested }) {
  const username = requested || DEFAULT_DEPLOY_USER;
  if (hasKey && connectionUser === username) return { run: false, reason: `DockGate already connects as ${username} with a key` };
  if (!requested && hasKey && connectionUser !== 'root') return { run: false, reason: `DockGate already connects as ${connectionUser} with a key` };
  return { run: true, username };
}

// ============================================================================
// PHASE 5 - Service control (post-setup management). ADDITIVE: this does not touch
// the ITEMS/PRESETS provisioning matrix above. Each manageable item declares, per distro
// family, the systemd/openrc unit + an ALLOWLIST of editable config paths. The UI passes
// only an itemId + an action id (and, for a write, a content blob) - NEVER free shell and
// NEVER a path. The concrete command is resolved HERE from catalog constants.
// ============================================================================
const SERVICE = {
  timesync: {
    risk: 'low',
    family: {
      debian: { manager: 'systemd', unit: 'chrony',   probe: 'pgrep -x chronyd', configPaths: ['/etc/chrony/chrony.conf'] },
      rhel:   { manager: 'systemd', unit: 'chronyd',  probe: 'pgrep -x chronyd', configPaths: ['/etc/chrony.conf'] },
      alpine: { manager: 'openrc',  unit: 'chronyd',  configPaths: ['/etc/chrony/chrony.conf'] },
    },
  },
  firewall: {
    risk: 'high',
    family: {
      debian: { manager: 'systemd', unit: 'ufw',       probe: "sudo ufw status | grep -q 'Status: active'", configPaths: ['/etc/default/ufw'] },
      rhel:   { manager: 'systemd', unit: 'firewalld', probe: 'sudo firewall-cmd --state', configPaths: ['/etc/firewalld/firewalld.conf'], validate: 'sudo firewall-cmd --check-config' },
    },
  },
  'ssh-hardening': {
    risk: 'high', requiresKeyForConfig: true,
    family: {
      debian: { manager: 'systemd', unit: 'ssh',  reload: true, probe: 'pgrep -x sshd', configPaths: ['/etc/ssh/sshd_config.d/10-dockgate-access.conf'], validate: 'sudo sshd -t' },
      rhel:   { manager: 'systemd', unit: 'sshd', reload: true, probe: 'pgrep -x sshd', configPaths: ['/etc/ssh/sshd_config.d/10-dockgate-access.conf'], validate: 'sudo sshd -t' },
    },
  },
  fail2ban: {
    risk: 'low',
    family: {
      debian: { manager: 'systemd', unit: 'fail2ban', reload: true, probe: 'pgrep -f fail2ban-server', configPaths: ['/etc/fail2ban/jail.d/dockgate.conf', '/etc/fail2ban/jail.local'], validate: 'sudo fail2ban-client -t' },
      rhel:   { manager: 'systemd', unit: 'fail2ban', reload: true, probe: 'pgrep -f fail2ban-server', configPaths: ['/etc/fail2ban/jail.d/dockgate.conf', '/etc/fail2ban/jail.local'], validate: 'sudo fail2ban-client -t' },
    },
  },
  'unattended-upgrades': {
    risk: 'low',
    family: {
      debian: { manager: 'systemd', unit: 'apt-daily-upgrade.timer', timer: true, configPaths: ['/etc/apt/apt.conf.d/20auto-upgrades'], validate: 'apt-config dump >/dev/null 2>&1' },
      rhel:   { manager: 'systemd', unit: 'dnf-automatic.timer',     timer: true, configPaths: ['/etc/dnf/automatic.conf'] },
    },
  },
  docker: {
    risk: 'medium',
    family: {
      debian: { manager: 'systemd', unit: 'docker', probe: 'pgrep -x dockerd', configPaths: ['/etc/docker/daemon.json'] },
      rhel:   { manager: 'systemd', unit: 'docker', probe: 'pgrep -x dockerd', configPaths: ['/etc/docker/daemon.json'] },
      alpine: { manager: 'openrc',  unit: 'docker', configPaths: ['/etc/docker/daemon.json'] },
    },
  },
};

const SERVICE_ACTIONS = ['start', 'stop', 'restart', 'enable', 'disable'];
// Destructive actions that, on a high-risk service (firewall/ssh) or on docker, require confirm.
const DESTRUCTIVE = ['stop', 'restart', 'disable'];

// Concrete action/status commands for a unit, per init system. unit comes from SERVICE (a catalog
// constant), never from the request - so interpolation here cannot be an injection vector.
// Without systemd as PID 1 (some containers / WSL / sysvinit hosts) systemctl cannot answer, so the
// state comes from `probe` (a process / tool check, catalog constant) - "unknown" when there is none -
// and start/stop/restart go through `service`. Boot enable/disable needs systemd.
const HAS_SYSTEMD = '[ -d /run/systemd/system ]';
function serviceVerbs(manager, unit, reload, probe) {
  if (manager === 'openrc') {
    return {
      start:   `sudo rc-service ${unit} start`,
      stop:    `sudo rc-service ${unit} stop`,
      restart: `sudo rc-service ${unit} restart`,
      enable:  `sudo rc-update add ${unit} default && sudo rc-service ${unit} start`,
      disable: `sudo rc-update del ${unit} default && sudo rc-service ${unit} stop`,
      apply:   `sudo rc-service ${unit} restart`,
      status:  `rc-service ${unit} status >/dev/null 2>&1 && echo active || echo inactive`,
      enabled: `rc-update show default 2>/dev/null | grep -qw ${unit} && echo enabled || echo disabled`,
    };
  }
  const svc = unit.replace(/\.timer$/, '');
  const either = (sd, other) => `if ${HAS_SYSTEMD}; then ${sd}; else ${other}; fi`;
  const viaService = (verb) => `command -v service >/dev/null 2>&1 && sudo service ${svc} ${verb} || { echo "This server does not run systemd and has no 'service' command"; exit 1; }`;
  const noBoot = `{ echo "This server does not run systemd - starting at boot cannot be changed here"; exit 1; }`;
  const restart = reload ? 'reload' : 'restart';
  return {
    start:   either(`sudo systemctl start ${unit}`, viaService('start')),
    stop:    either(`sudo systemctl stop ${unit}`, viaService('stop')),
    restart: either(`sudo systemctl ${restart} ${unit}`, viaService(restart)),
    enable:  either(`sudo systemctl enable --now ${unit}`, noBoot),
    disable: either(`sudo systemctl disable --now ${unit}`, noBoot),
    apply:   either(`sudo systemctl ${restart} ${unit}`, viaService(restart)),
    status:  either(`systemctl is-active ${unit} 2>/dev/null || echo inactive`, probe ? `{ ${probe}; } >/dev/null 2>&1 && echo active || echo inactive` : 'echo unknown'),
    enabled: either(`systemctl is-enabled ${unit} 2>/dev/null || echo disabled`, 'echo unknown'),
  };
}

// Ids that have a service block (manageable post-setup). Order = catalog seq.
function manageableItems() {
  return ITEMS.filter(i => SERVICE[i.id]).map(i => i.id);
}

// Resolve a manageable service for a distro. null = not a manageable item; {na:true} = no variant on
// this distro family; throws 400 on an unknown distro (no fabricated commands).
function serviceFor(itemId, osId) {
  const item = byId[itemId];
  const def = SERVICE[itemId];
  if (!item || !def) return null;
  const family = distroFamily(osId);
  if (!family) { const e = new Error(`Unsupported distro: ${osId || '(unknown)'}`); e.statusCode = 400; throw e; }
  const f = def.family[family];
  if (!f) return { itemId, label: item.label, na: true, reason: `not manageable on ${family}`, risk: def.risk || item.risk };
  return {
    itemId, label: item.label, family, manager: f.manager, unit: f.unit,
    timer: !!f.timer, reload: !!f.reload, risk: def.risk || item.risk,
    requiresKeyForConfig: !!def.requiresKeyForConfig,
    configPaths: (f.configPaths || []).slice(),
    validate: f.validate || null,
    verbs: serviceVerbs(f.manager, f.unit, f.reload, f.probe),
  };
}

// The fixed shell command for a lifecycle action. Throws 400 on unknown action/item/na.
function serviceAction(itemId, osId, action) {
  if (!SERVICE_ACTIONS.includes(action)) { const e = new Error(`Unknown action: ${action}`); e.statusCode = 400; throw e; }
  const svc = serviceFor(itemId, osId);
  if (!svc) { const e = new Error(`Not a manageable service: ${itemId}`); e.statusCode = 400; throw e; }
  if (svc.na) { const e = new Error(svc.reason); e.statusCode = 400; throw e; }
  return svc.verbs[action];
}

// Exact-match allowlist check for a config path. Rejects non-absolute, traversal, NUL, and any path
// not declared in the item's configPaths for this distro.
function isConfigPathAllowed(itemId, osId, path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('..') || path.includes('\0')) return false;
  let svc;
  try { svc = serviceFor(itemId, osId); } catch { return false; }
  if (!svc || svc.na) return false;
  return svc.configPaths.includes(path);
}

// Guard for any server-mutating service operation. Throws 409 (+.risks) when confirmation is required
// but not given, or 400 for an SSH-config write over a password login (lockout). Pure - no DB/SSH.
function guardedServiceAction({ hasKey, itemId, osId, action, isConfigWrite, confirm }) {
  const item = byId[itemId];
  const def = SERVICE[itemId];
  if (!item || !def) { const e = new Error(`Not a manageable service: ${itemId}`); e.statusCode = 400; throw e; }
  // Distro-specific na check only when osId is known. The action endpoint resolves distro inside the
  // worker (it cannot know it without an SSH probe), so na is enforced there.
  if (osId) { const svc = serviceFor(itemId, osId); if (svc.na) { const e = new Error(svc.reason); e.statusCode = 400; throw e; } }
  if (!isConfigWrite && !SERVICE_ACTIONS.includes(action)) { const e = new Error(`Unknown action: ${action}`); e.statusCode = 400; throw e; }
  const highRisk = (def.risk || item.risk) === 'high';
  // SSH config edit over a password login would lock you out - refuse.
  if (isConfigWrite && def.requiresKeyForConfig && !hasKey) {
    const e = new Error('Editing SSH config over a password login could lock you out - connect with an SSH key first');
    e.statusCode = 400; throw e;
  }
  // Stopping or disabling the SSH daemon over a password login would lock you out (reload/restart keeps
  // the live connection, but stop/disable kills it). requiresKeyForConfig marks ssh-hardening as that lifeline.
  if (def.requiresKeyForConfig && !hasKey && (action === 'stop' || action === 'disable')) {
    const e = new Error('Stopping or disabling SSH over a password login would lock you out - connect with an SSH key first');
    e.statusCode = 400; throw e;
  }
  // Confirm gate: every config write, plus destructive actions on a high-risk service or on docker.
  const destructive = DESTRUCTIVE.includes(action) && (highRisk || itemId === 'docker');
  const needsConfirm = isConfigWrite || destructive;
  if (needsConfirm && !confirm) {
    const e = new Error('Confirmation required for this action');
    e.statusCode = 409;
    e.risks = [{ id: itemId, label: item.label, reason: isConfigWrite ? 'edits a config file on the server' : 'restart/stop disrupts the service' }];
    throw e;
  }
  return { ok: true, highRisk, destructive };
}

// ============================================================================
// PHASE 5b - service-specific RICH operations (parameterised): fail2ban ban/unban,
// ufw/firewalld add/remove port. The UI passes an opId + named params; the params are
// strictly validated to a charset that CANNOT contain shell metacharacters before being
// interpolated into the catalog command. The command itself is a catalog constant.
// ============================================================================

// Validate a single param. Returns the safe string, or null if invalid. The accepted charset for every
// type excludes shell metacharacters, so a validated value is injection-safe to interpolate.
function isIpOrCidr(s) {
  const m4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(s);
  if (m4) {
    if ([m4[1], m4[2], m4[3], m4[4]].some(o => Number(o) > 255)) return false;
    if (m4[5] !== undefined && Number(m4[5]) > 32) return false;
    return true;
  }
  // IPv6 [/CIDR] - hex + colon only (no shell metachars possible); CIDR ≤128. Light semantic check.
  const m6 = /^([0-9a-fA-F:]{2,45})(?:\/(\d{1,3}))?$/.exec(s);
  if (m6 && s.includes(':')) {
    if (m6[2] !== undefined && Number(m6[2]) > 128) return false;
    return true;
  }
  return false;
}
function validateParam(type, val) {
  const s = String(val == null ? '' : val).trim();
  if (!s) return null;
  switch (type) {
    case 'ip': return isIpOrCidr(s) ? s : null;
    case 'jail': return /^[a-zA-Z0-9_.-]{1,64}$/.test(s) ? s : null;
    case 'port': { const n = Number(s); return (Number.isInteger(n) && n >= 1 && n <= 65535) ? String(n) : null; }
    case 'proto': return (s === 'tcp' || s === 'udp') ? s : null;
    case 'rulenum': { const n = Number(s); return (Number.isInteger(n) && n >= 1 && n <= 9999) ? String(n) : null; }
    default: return null;
  }
}

const SERVICE_OPS = {
  fail2ban: {
    distroAgnostic: true,
    listLabel: 'Jails & banned IPs',
    ops: [
      { id: 'ban',   label: 'Ban IP',   risk: 'medium', confirm: true,  params: [{ name: 'jail', type: 'jail', placeholder: 'sshd' }, { name: 'ip', type: 'ip', placeholder: '203.0.113.4' }], cmd: (p) => `sudo fail2ban-client set ${p.jail} banip ${p.ip}` },
      { id: 'unban', label: 'Unban IP', risk: 'low',    confirm: false, params: [{ name: 'jail', type: 'jail', placeholder: 'sshd' }, { name: 'ip', type: 'ip', placeholder: '203.0.113.4' }], cmd: (p) => `sudo fail2ban-client set ${p.jail} unbanip ${p.ip}` },
    ],
  },
  firewall: {
    family: {
      debian: {
        listLabel: 'UFW rules',
        ops: [
          { id: 'allow',  label: 'Allow port',   risk: 'low',  confirm: false, params: [{ name: 'port', type: 'port', placeholder: '8080' }, { name: 'proto', type: 'proto', placeholder: 'tcp' }], cmd: (p) => `sudo ufw allow ${p.port}/${p.proto}` },
          { id: 'deny',   label: 'Deny port',    risk: 'high', confirm: true,  params: [{ name: 'port', type: 'port', placeholder: '8080' }, { name: 'proto', type: 'proto', placeholder: 'tcp' }], cmd: (p) => `sudo ufw deny ${p.port}/${p.proto}` },
          { id: 'delete', label: 'Delete rule #', risk: 'high', confirm: true, params: [{ name: 'num', type: 'rulenum', placeholder: '2' }], cmd: (p) => `sudo ufw --force delete ${p.num}` },
        ],
      },
      rhel: {
        listLabel: 'firewalld ports',
        ops: [
          { id: 'allow', label: 'Add port',    risk: 'low',  confirm: false, params: [{ name: 'port', type: 'port', placeholder: '8080' }, { name: 'proto', type: 'proto', placeholder: 'tcp' }], cmd: (p) => `sudo firewall-cmd --permanent --add-port=${p.port}/${p.proto} && sudo firewall-cmd --reload` },
          { id: 'deny',  label: 'Remove port', risk: 'high', confirm: true,  params: [{ name: 'port', type: 'port', placeholder: '8080' }, { name: 'proto', type: 'proto', placeholder: 'tcp' }], cmd: (p) => `sudo firewall-cmd --permanent --remove-port=${p.port}/${p.proto} && sudo firewall-cmd --reload` },
        ],
      },
    },
  },
};

// Resolve the ops definition for an item on a distro. null = no rich ops; throws 400 on unknown distro.
function opsDefFor(itemId, osId) {
  const def = SERVICE_OPS[itemId];
  if (!def) return null;
  if (def.distroAgnostic) return def;
  const family = distroFamily(osId);
  if (!family) { const e = new Error(`Unsupported distro: ${osId || '(unknown)'}`); e.statusCode = 400; throw e; }
  return def.family[family] || null;
}

// All ops for an item across families (distro-agnostic lookups for the route gate).
function allOpsFor(itemId) {
  const def = SERVICE_OPS[itemId];
  if (!def) return [];
  return def.distroAgnostic ? def.ops : Object.values(def.family || {}).flatMap(f => f.ops || []);
}
function opParamSchema(itemId, opId) { const o = allOpsFor(itemId).find(o => o.id === opId); return o ? o.params : null; }
function opRequiresConfirm(itemId, opId) { return allOpsFor(itemId).some(o => o.id === opId && o.confirm); }

// UI metadata for an item's rich ops (no command functions exposed).
function serviceOpsMeta(itemId, osId) {
  const def = opsDefFor(itemId, osId);
  if (!def) return null;
  return {
    itemId, listLabel: def.listLabel || null,
    ops: (def.ops || []).map(o => ({ id: o.id, label: o.label, risk: o.risk, confirm: !!o.confirm, params: o.params.map(p => ({ name: p.name, type: p.type, placeholder: p.placeholder || '' })) })),
  };
}

// Build the concrete command for a rich op, validating every param. Throws 400 (bad param / unknown op)
// or 409 (confirm required). Pure.
function buildServiceOp(itemId, osId, opId, rawParams, { confirm } = {}) {
  const def = opsDefFor(itemId, osId);
  if (!def) { const e = new Error('This service has no operations on this distro'); e.statusCode = 400; throw e; }
  const op = (def.ops || []).find(o => o.id === opId);
  if (!op) { const e = new Error(`Unknown operation: ${opId}`); e.statusCode = 400; throw e; }
  const params = {};
  for (const p of op.params) {
    const v = validateParam(p.type, (rawParams || {})[p.name]);
    if (v == null) { const e = new Error(`Invalid ${p.name} (expected ${p.type})`); e.statusCode = 400; throw e; }
    params[p.name] = v;
  }
  if (op.confirm && !confirm) { const e = new Error('Confirmation required for this operation'); e.statusCode = 409; e.risks = [{ id: itemId, label: op.label, reason: 'changes firewall/ban state' }]; throw e; }
  return { cmd: op.cmd(params), op };
}

// What to run to LIST current state for an item's ops (the worker interprets `kind`).
function serviceOpListPlan(itemId, osId) {
  if (itemId === 'fail2ban') return { kind: 'fail2ban' };
  if (itemId === 'firewall') {
    const family = distroFamily(osId);
    if (family === 'debian') return { kind: 'text', cmd: 'sudo ufw status numbered' };
    if (family === 'rhel') return { kind: 'text', cmd: 'sudo firewall-cmd --list-all' };
  }
  return null;
}

module.exports = {
  CHANGES,
  ITEMS, PRESETS, byId, distroFamily, resolveItems, buildPlanForDistro, guardedResolve, deployUserAction,
  // PHASE 5 service control
  SERVICE, SERVICE_ACTIONS, serviceVerbs, manageableItems, serviceFor, serviceAction, isConfigPathAllowed, guardedServiceAction,
  // PHASE 5b rich ops
  SERVICE_OPS, isIpOrCidr, validateParam, opsDefFor, allOpsFor, opParamSchema, opRequiresConfirm, serviceOpsMeta, buildServiceOp, serviceOpListPlan,
};
