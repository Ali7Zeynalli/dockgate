// Host log viewer - reads the last N lines of a log over SSH via an isolated worker (one-shot, like
// host-stats). Three ways to pick a log, all built into SAFE server-side commands (never free shell):
//   • source: a curated quick-pick (journald / auth / syslog / kernel / boot)
//   • unit:   a systemd unit  -> journalctl -u <unit>   (unit validated to a no-metachar charset)
//   • file:   a path under /var/log -> tail <file>      (path validated: /var/log prefix, no traversal)
// discoverLogSources() lists the units + /var/log files that actually exist, so the UI can offer them all.
const { execFile } = require('child_process');
const path = require('path');

// %N is replaced with a clamped integer. Each tries non-sudo, then sudo -n, then a fallback; never hangs.
const SOURCES = {
  journald: 'journalctl -n %N --no-pager -o short-iso 2>/dev/null || sudo -n journalctl -n %N --no-pager -o short-iso 2>&1 || echo "(journald unavailable)"',
  auth:     'sudo -n tail -n %N /var/log/auth.log 2>/dev/null || sudo -n tail -n %N /var/log/secure 2>/dev/null || echo "(auth log unavailable - needs passwordless sudo)"',
  syslog:   'sudo -n tail -n %N /var/log/syslog 2>/dev/null || sudo -n tail -n %N /var/log/messages 2>/dev/null || echo "(syslog unavailable - needs passwordless sudo)"',
  kernel:   'dmesg --color=never 2>/dev/null | tail -n %N || sudo -n dmesg --color=never 2>/dev/null | tail -n %N || echo "(dmesg unavailable - needs passwordless sudo)"',
  boot:     'journalctl -b -n %N --no-pager -o short-iso 2>/dev/null || sudo -n journalctl -b -n %N --no-pager -o short-iso 2>&1 || echo "(boot log unavailable)"',
};

const VALID_UNIT = /^[A-Za-z0-9@:._-]+$/;                         // systemd unit - no shell metacharacters
const isValidUnit = (u) => typeof u === 'string' && VALID_UNIT.test(u);
const isLogFile = (p) => typeof p === 'string' && /^\/var\/log\/[A-Za-z0-9._/-]+$/.test(p) && !p.includes('..');

const READ_TIMEOUT_MS = 25000; // as the worker's own limit

// Run a SERVER-BUILT command and resolve its output: on DockGate's own machine directly, on a server DockGate keeps
// over its kept SSH connection (ssh-read.js), otherwise through the isolated worker (a login of its own).
async function runWorkerCmd(server, cmd) {
  const SR = require('./ssh-read');
  const row = server && server.id !== 'local' && server.host !== 'local' ? SR.storedRowOf(server) : null;
  if (row) {
    return (await SR.readOnServer(row, cmd, READ_TIMEOUT_MS, 'host logs')).out; // both streams, as the worker gave them
  }
  return runOutsidePool(server, cmd);
}

function runOutsidePool(server, cmd) {
  if (server && (server.id === 'local' || server.host === 'local')) {
    const { exec } = require('child_process');
    return new Promise((resolve, reject) => {
      exec(cmd, { timeout: 15000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err && !stdout) return reject(new Error((stderr || err.message || 'local log read failed').toString().trim()));
        resolve(stdout || stderr || '');
      });
    });
  }

  return new Promise((resolve, reject) => {
    const cfg = { host: server.host, port: server.port, username: server.username, keyPath: server.keyPath || null, password: server.password || null, passphrase: server.passphrase || null, hostKey: server.host_key || null, cmd };
    const child = execFile(process.execPath, [path.join(__dirname, 'host-logs-worker.js'), JSON.stringify(cfg)], { maxBuffer: 32 * 1024 * 1024 });
    const to = setTimeout(() => { try { child.kill(); } catch (e) {} reject(new Error('host logs timed out')); }, 25000);
    let buf = '', err = '';
    child.stdout.on('data', d => { buf += d.toString(); });
    child.stderr.on('data', d => { err += d.toString(); });
    child.on('close', (code) => { clearTimeout(to); if (code !== 0) return reject(new Error(err.trim() || 'host logs failed')); resolve(buf); });
    child.on('error', (e) => { clearTimeout(to); reject(e); });
  });
}

// Discover the log sources that exist on the host: systemd service units + files under /var/log.
// The command is a server-side constant; results are re-validated before being returned.
async function discoverLogSources(server) {
  const cmd = "echo '@@U@@'; systemctl list-units --type=service --all --plain --no-legend 2>/dev/null | awk '{print $1}' | grep '\\.service$' | sort -u | head -200; "
            + "echo '@@F@@'; find /var/log -maxdepth 2 -type f 2>/dev/null | grep -iE '(\\.log|/syslog|/messages|/auth\\.log|/secure|/kern\\.log)$' | sort -u | head -200";
  const out = await runWorkerCmd(server, cmd);
  const u = out.indexOf('@@U@@'), f = out.indexOf('@@F@@');
  const unitsRaw = (u >= 0 && f > u) ? out.slice(u + 5, f) : '';
  const filesRaw = (f >= 0) ? out.slice(f + 5) : '';
  const units = unitsRaw.split('\n').map(s => s.trim()).filter(s => /^[A-Za-z0-9@:._-]+\.service$/.test(s));
  const files = filesRaw.split('\n').map(s => s.trim()).filter(isLogFile);
  return { units, files };
}

// The log viewer loads up to 10,000 of the newest lines. Text is cut by lines (not characters), so a
// long line never pushes the newest lines out.
const MAX_LINES = 10000;
const lastLines = (text, n) => { const a = String(text || '').split('\n'); if (a.length && a[a.length - 1] === '') a.pop(); return a.slice(-n).join('\n'); };

// opts: { source } | { unit } | { file }. Builds the validated read command.
function collectHostLogs(server, opts, lines) {
  return new Promise((resolve, reject) => {
    const n = Math.min(MAX_LINES, Math.max(10, parseInt(lines, 10) || 200));
    let cmd, label;
    if (opts && opts.unit) {
      if (!VALID_UNIT.test(opts.unit)) return reject(new Error('invalid unit name'));
      label = opts.unit;
      cmd = `journalctl -u '${opts.unit}' -n ${n} --no-pager -o short-iso 2>/dev/null || sudo -n journalctl -u '${opts.unit}' -n ${n} --no-pager -o short-iso 2>&1 || echo "(no journal for ${opts.unit})"`;
    } else if (opts && opts.file) {
      if (!isLogFile(opts.file)) return reject(new Error('log file must be under /var/log'));
      label = opts.file;
      cmd = `sudo -n tail -n ${n} '${opts.file}' 2>/dev/null || tail -n ${n} '${opts.file}' 2>/dev/null || echo "(cannot read ${opts.file} - needs passwordless sudo)"`;
    } else {
      const tpl = SOURCES[opts && opts.source];
      if (!tpl) return reject(new Error('unknown log source'));
      label = opts.source;
      cmd = tpl.replace(/%N/g, String(n));
    }
    runWorkerCmd(server, cmd).then(text => resolve({ label, lines: n, text: lastLines(text, n) })).catch(reject);
  });
}

module.exports = { SOURCES, discoverLogSources, collectHostLogs, isValidUnit, isLogFile, lastLines, MAX_LINES };
