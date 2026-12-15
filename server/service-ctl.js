// Service control of a server. Reads run on the server's kept SSH connection (runRead); what changes a service runs in
// the isolated service-ctl worker with a connection of its own (runWorker). cfg: the server row, secrets decrypted.
const { execFile } = require('child_process');
const path = require('path');

function runWorker(cfg, op, extra = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      host: cfg.host, port: cfg.port, username: cfg.username,
      keyPath: cfg.keyPath || null, password: cfg.password || null, passphrase: cfg.passphrase || null, hostKey: cfg.host_key || cfg.hostKey || null,
      op, ...extra,
    });
    const child = execFile(process.execPath, [path.join(__dirname, 'service-ctl-worker.js'), payload], { maxBuffer: 4 * 1024 * 1024 });
    const to = setTimeout(() => { try { child.kill(); } catch (e) {} reject(new Error('service-ctl timed out')); }, 28000);
    let buf = '', err = '';
    child.stdout.on('data', d => { buf += d.toString(); });
    child.stderr.on('data', d => { err += d.toString(); });
    child.on('close', (code) => {
      clearTimeout(to);
      if (code !== 0) return reject(new Error(err.trim() || 'service-ctl failed'));
      try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('bad service-ctl output')); }
    });
    child.on('error', (e) => { clearTimeout(to); reject(e); });
  });
}

const READ_TIMEOUT_MS = 28000; // as the worker's limit

/**
 * A READ (status, readconfig, oplist) of a server DockGate keeps: the worker's own code (perform), in this process,
 * on the server's kept SSH connection. A server DockGate does not keep goes through the worker, as before.
 */
async function runRead(cfg, op, extra = {}) {
  const SR = require('./ssh-read');
  const row = SR.storedRowOf(cfg);
  if (!row) return runWorker(cfg, op, extra);
  // { code, out } with both streams merged as they came - what the worker's own exec gives perform()
  const exec = (cmd) => SR.readOnServer(row, cmd, READ_TIMEOUT_MS, 'service-ctl')
    .then((r) => ({ code: r.code || 0, out: r.out }), (e) => ({ code: 1, out: String(e.message || e) }));
  return require('./service-ctl-worker').perform({ ...extra, op }, exec);
}

const collectServiceStatus = (cfg) => runRead(cfg, 'status');
const readServiceConfig = (cfg, itemId, configPath) => runRead(cfg, 'readconfig', { itemId, configPath });
const performServiceAction = (cfg, itemId, action) => runWorker(cfg, 'action', { itemId, action });
const writeServiceConfig = (cfg, itemId, configPath, contentB64) => runWorker(cfg, 'writeconfig', { itemId, configPath, contentB64 });
const listServiceOps = (cfg, itemId) => runRead(cfg, 'oplist', { itemId });
// what changes a service keeps its own process and connection (see service-ctl-worker.js)
const runServiceOp = (cfg, itemId, opId, params) => runWorker(cfg, 'op', { itemId, opId, params });

module.exports = { runWorker, collectServiceStatus, readServiceConfig, performServiceAction, writeServiceConfig, listServiceOps, runServiceOp };
