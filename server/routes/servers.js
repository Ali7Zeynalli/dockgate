/**
 * Servers route - SSH multi-host idarəetmə
 * Local + uzaq SSH server-lər arasında Docker daemon-larını idarə edir
 */
const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const dockerService = require('../docker');
const monitorManager = require('../notifications/monitor-manager');
const { stmts } = require('../db');
const { logAction, ipFromReq } = require('../audit');
const { encrypt, decrypt } = require('../auth/secrets');
const { hashPassword, verifyPassword } = require('../auth/password');
const catalog = require('../provision/catalog');

// Per-server access password is stored as "salt:hash". Verify a plaintext attempt (true when no gate is set).
function verifyServerAccessPass(server, plain) {
  if (!server || !server.access_pass) return true; // no gate on this server
  const i = String(server.access_pass).indexOf(':');
  if (i < 0) return false;
  return verifyPassword(plain == null ? '' : plain, server.access_pass.slice(0, i), server.access_pass.slice(i + 1));
}
function makeAccessPass(plain) { const { salt, hash } = hashPassword(plain); return `${salt}:${hash}`; }
const provisionRunner = require('../provision/provision-runner');
const hostStats = require('../host-stats');
const hostLogs = require('../host-logs');
const serviceCtl = require('../service-ctl');

const paths = require('../paths');
const SSH_KEYS_DIR = paths.ensureKeysDir();

// ID validate - yalnız təhlükəsiz simvollar
function validateId(id) {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

/**
 * Stage-2 köməkçisi: serverə SSH ilə girib `sudo -n usermod -aG docker <user>` işlədir -
 * beləcə DockGate user-i docker socket-ə çata bilir. Passwordless sudo tələb olunur.
 * İZOLƏ child-process-də işləyir (grant-docker-worker.js): əsas serverdə eyni host-a açıq olan
 * EventMonitor ssh2 bağlantıları ilə konkurensiyada auth ilişirdi - ayrı proses bunu həll edir.
 * @param {object} server DB-dəki server sətri (host/port/username/key_path/password/passphrase)
 */
function grantDockerAccess(server) {
  const { execFile } = require('child_process');
  const keyPath = server.key_path
    ? paths.keyPath(server.key_path)
    : null;
  const cfg = { host: server.host, port: server.port, username: server.username, keyPath, password: decrypt(server.password), passphrase: decrypt(server.passphrase), hostKey: server.host_key || null };
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(__dirname, '..', 'grant-docker-worker.js'), JSON.stringify(cfg)], { timeout: 30000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message || 'grant failed').toString().trim()));
      resolve({ success: true, already: /DG_ALREADY/.test(stdout || '') });
    });
  });
}

// GET /api/servers - bütün server-lər (local + ssh)
router.get('/', (req, res) => {
  try {
    const sshServers = stmts.getServers.all();
    const activeId = stmts.getSetting.get('active_server')?.value || 'local';

    // Local həmişə vardır
    const list = [
      { id: 'local', type: 'local', description: 'Local Docker socket', isActive: activeId === 'local' },
      ...sshServers.map(s => ({
        id: s.id,
        name: s.name || null,
        hasAccessPassword: !!s.access_pass,
        unlocked: !s.access_pass || require('../auth/server-gate').isUnlocked(require('../auth/server-gate').keyOfReq(req), s.id), // this session typed it
        type: s.type,
        host: s.host,
        port: s.port,
        username: s.username,
        description: s.description,
        hasKey: !!s.key_path,
        hasPassword: !!s.password,
        hasPassphrase: !!s.passphrase,
        authMode: s.key_path ? 'key' : (s.password ? 'password' : 'agent'),
        notifications_enabled: s.notifications_enabled === 0 ? 0 : 1,
        hostKey: s.host_key || null, hostKeyAt: s.host_key_at || null, // public fingerprint, for Settings
        created: s.created_at,
        isActive: activeId === s.id,
      })),
    ];

    res.json({ servers: list, activeId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/servers/overview - batched per-server snapshot for the Servers list (DB-only, no SSH):
// provisioning readiness (latest matrix) + the most recent stored host_metrics sample. Cheap + fast.
// Dashboard -> "Needs attention on all servers": newer images, containers in trouble, failed scheduled work.
router.get('/attention', async (req, res) => {
  try {
    const gate = require('../auth/server-gate'); const key = gate.keyOfReq(req);
    res.json(await require('../fleet-attention').summary((id) => gate.isGated(id) && !gate.isUnlocked(key, id)));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/overview', (req, res) => {
  try {
    const out = {};
    // ?history=N adds the last N samples (oldest first) for the fleet sparklines on Monitoring.
    const hist = Math.min(Math.max(parseInt(req.query.history, 10) || 0, 0), 240);
    const all = stmts.getServers.all();
    if (!all.some(x => x.id === 'local')) all.unshift({ id: 'local' }); // the DockGate machine itself
    for (const srv of all) {
      const items = stmts.getLatestItemsPerServer.all(srv.id);
      const present = items.filter(i => i.state === 'present' || i.state === 'verified').length;
      const dockerRow = items.find(i => i.item_id === 'docker');
      const last = stmts.getHostMetrics.all(srv.id, 1)[0] || null;
      out[srv.id] = {
        readiness: { scanned: items.length > 0, present, total: items.length, dockerReady: !!(dockerRow && (dockerRow.state === 'present' || dockerRow.state === 'verified')) },
        lastStat: last ? { cpu: last.cpu, mem: last.mem_pct, disk: last.disk_pct, ts: last.ts } : null,
      };
      if (hist) out[srv.id].series = stmts.getHostMetrics.all(srv.id, hist).reverse().map(r => ({ ts: r.ts, cpu: r.cpu, mem: r.mem_pct, disk: r.disk_pct }));
    }
    res.json({ servers: out });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/servers - yeni SSH server əlavə et
// body: { id, host, port, username, privateKey?, passphrase?, password?, description? }
// Auth iyerarxiyası: privateKey > password > SSH agent
router.post('/', (req, res) => {
  try {
    const { id, host, port = 22, username, privateKey, passphrase, password, description = '', name = '', accessPassword, notifications_enabled } = req.body || {};

    if (!validateId(id)) return res.status(400).json({ error: 'id: yalnız hərf, rəqəm, _, - (max 64)' });
    if (id === 'local') return res.status(400).json({ error: '"local" rezerv edilmiş id-dir' });
    if (!host) return res.status(400).json({ error: 'host tələb olunur' });
    if (!username) return res.status(400).json({ error: 'username tələb olunur' });

    if (stmts.getServer.get(id)) {
      return res.status(409).json({ error: `A server with the ID "${id}" already exists` });
    }

    let keyPath = null;
    if (privateKey) {
      const keyFile = `${id}.pem`;
      const fullPath = path.join(SSH_KEYS_DIR, keyFile);
      fs.writeFileSync(fullPath, privateKey, { mode: 0o600 });
      keyPath = keyFile;
    }

    // password / passphrase - stored as plain text in the DB (protected by the data/ volume host filesystem)
    // DockGate self-hosted istifadə üçündür - auth UI tərəfində yox
    const pwdToStore = password ? String(password) : null;
    // passphrase only makes sense with key auth (to unlock an encrypted private key)
    const passphraseToStore = (privateKey && passphrase) ? String(passphrase) : null;
    const notifEnabled = (notifications_enabled === 0 || notifications_enabled === false) ? 0 : 1;

    stmts.insertServer.run(id, 'ssh', host, parseInt(port) || 22, username, keyPath, encrypt(pwdToStore), encrypt(passphraseToStore), description, (name && String(name).trim()) || null, notifEnabled);
    if (accessPassword && String(accessPassword).trim()) stmts.setServerAccessPass.run(makeAccessPass(String(accessPassword)), id); // optional 2nd gate
    // The host key the user saw and confirmed in the Add-server wizard is pinned right away (instead of
    // trusting whatever the first later connection presents).
    const { hostKeyBlob } = req.body || {};
    if (hostKeyBlob && /^[A-Za-z0-9+/=]{40,2000}$/.test(String(hostKeyBlob))) {
      const hk = require('../ssh-hostkey');
      try { stmts.setServerHostKey.run(hk.fingerprint(Buffer.from(hostKeyBlob, 'base64')), hostKeyBlob, id); } catch (e) { /* pinned on first connect instead */ }
    }
    logAction({ req, server: 'local', resourceId: id, resourceType: 'server', resourceName: id, action: 'add', details: { host, username, auth: keyPath ? 'key' : (pwdToStore ? 'password' : 'agent'), gated: !!(accessPassword && String(accessPassword).trim()), notifications_enabled: notifEnabled } });

    // Start dedicated monitor so notifications from this host start flowing immediately
    monitorManager.startMonitor(id);

    res.json({
      success: true, id, host, port, username,
      hasKey: !!keyPath,
      hasPassword: !!pwdToStore,
      hasPassphrase: !!passphraseToStore,
      authMode: keyPath ? 'key' : (pwdToStore ? 'password' : 'agent'),
      notifications_enabled: notifEnabled,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/servers/:id/grant-docker - user-i remote-da docker qrupuna əlavə et (sudo usermod).
// Opt-in əməliyyat: SSH login işləməlidir, user-in passwordless sudo-su olmalıdır.
router.post('/:id/grant-docker', async (req, res) => {
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    const r = await grantDockerAccess(server);
    logAction({ req, server: 'local', resourceId: req.params.id, resourceType: 'server', resourceName: req.params.id, action: 'grant-docker', details: { user: server.username, already: !!r.already } });
    res.json({ success: true, already: !!r.already, message: r.already
      ? `"${server.username}" is already in the docker group - nothing to do.`
      : `"${server.username}" added to the docker group - re-test the connection.` });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// PUT /api/servers/:id - edit an existing SSH server
// body: { host?, port?, username?, privateKey?, passphrase?, password?, description?, notifications_enabled? }
// Only the fields sent are changed (undefined = keep). An empty string for password/passphrase clears it.
router.put('/:id', (req, res) => {
  try {
    const { id } = req.params;
    if (id === 'local') return res.status(400).json({ error: 'the local server cannot be edited' });

    const existing = stmts.getServer.get(id);
    if (!existing) return res.status(404).json({ error: 'Server not found' });

    const { host, port, username, privateKey, passphrase, password, description, name, accessPassword, currentAccessPassword, notifications_enabled } = req.body || {};

    // Access password (the 2nd gate) - set / change / remove. Changing or removing an EXISTING one requires
    // the current access password (so nobody can edit the server to strip its gate). Verify BEFORE any write.
    if (accessPassword !== undefined && existing.access_pass && !verifyServerAccessPass(existing, currentAccessPassword)) {
      return res.status(403).json({ error: 'Current access password is incorrect - cannot change or remove this server\'s access password.' });
    }

    const newHost = host !== undefined ? host : existing.host;
    const newPort = port !== undefined ? (parseInt(port) || 22) : existing.port;
    const newUsername = username !== undefined ? username : existing.username;
    const newDescription = description !== undefined ? description : existing.description;
    const newName = name !== undefined ? ((name && String(name).trim()) || null) : existing.name; // editable friendly label
    const newNotificationsEnabled = notifications_enabled !== undefined
      ? ((notifications_enabled === 0 || notifications_enabled === false) ? 0 : 1)
      : (existing.notifications_enabled !== undefined ? existing.notifications_enabled : 1);

    // Key - if a new privateKey is provided, write it to file; otherwise keep the existing one
    let keyPath = existing.key_path;
    if (privateKey) {
      const keyFile = `${id}.pem`;
      fs.writeFileSync(path.join(SSH_KEYS_DIR, keyFile), privateKey, { mode: 0o600 });
      keyPath = keyFile;
    }

    // undefined = leave unchanged, empty string = clear, non-empty = update
    const newPassword = password !== undefined ? (password ? String(password) : null) : existing.password;
    const newPassphrase = passphrase !== undefined ? (passphrase ? String(passphrase) : null) : existing.passphrase;

    stmts.updateServer.run(newHost, newPort, newUsername, keyPath, encrypt(newPassword), encrypt(newPassphrase), newDescription, newName, newNotificationsEnabled, id);
    // A different host is a different machine - its host key must be pinned afresh.
    if (newHost !== existing.host) stmts.clearServerHostKey.run(id);
    require('../ssh-pool').invalidate(id); // drop pooled SSH connections so the new host/credentials take effect
    // Apply the access-password change (verified above): empty string removes the gate, non-empty sets/changes it.
    if (accessPassword !== undefined) {
      const ap = String(accessPassword || '').trim();
      stmts.setServerAccessPass.run(ap ? makeAccessPass(ap) : null, id);
    }
    logAction({ req, server: 'local', resourceId: id, resourceType: 'server', resourceName: id, action: 'edit', details: { host: newHost, username: newUsername } });

    // If this is the active server, rebuild the client (config changed)
    const activeId = stmts.getSetting.get('active_server')?.value;
    if (activeId === id) {
      try { dockerService.setActiveServer(id); } catch(e) { /* connection will be verified later */ }
    }

    // Restart the monitor with the new config (startMonitor calls stopMonitor internally)
    monitorManager.startMonitor(id);

    res.json({
      success: true, id,
      hasKey: !!keyPath,
      hasPassword: !!newPassword,
      hasPassphrase: !!newPassphrase,
      authMode: keyPath ? 'key' : (newPassword ? 'password' : 'agent'),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/servers/test - server-ə qoşulmanı yoxla (qeydiyyatdan əvvəl)
// body: { id?, type?, host?, port?, username?, privateKey?, password?, passphrase? }
router.post('/test', async (req, res) => {
  try {
    const { type = 'ssh', host, port = 22, username, privateKey, password, passphrase, id } = req.body || {};

    let serverConfig;
    if (type === 'local') {
      serverConfig = { type: 'local' };
    } else if (id && !privateKey && !password) {
      const existing = stmts.getServer.get(id);
      if (!existing) return res.status(404).json({ error: 'Server not found' });
      serverConfig = existing;
    } else {
      if (!host || !username) return res.status(400).json({ error: 'host və username tələb olunur' });

      let tempKeyPath = null;
      if (privateKey) {
        tempKeyPath = path.join(SSH_KEYS_DIR, `_test_${Date.now()}.pem`);
        fs.writeFileSync(tempKeyPath, privateKey, { mode: 0o600 });
      }

      try {
        serverConfig = {
          type: 'ssh', host, port: parseInt(port) || 22, username,
          key_path: tempKeyPath, passphrase,
          password: !privateKey && password ? password : undefined,
        };
        const result = await dockerService.testServerConnection(serverConfig);
        return res.json(result);
      } finally {
        if (tempKeyPath && fs.existsSync(tempKeyPath)) fs.unlinkSync(tempKeyPath);
      }
    }

    const result = await dockerService.testServerConnection(serverConfig);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/servers/active - aktiv server dəyiş
// body: { id }
router.post('/active', async (req, res) => {
  try {
    const { id = 'local', accessPassword } = req.body || {};
    // 2nd-factor gate: a server with an access password can't be switched to without it (even when the
    // DockGate session itself is already authenticated). Enforced here so the API itself is gated, not just UI.
    if (id !== 'local') {
      const server = stmts.getServer.get(id);
      const gate = require('../auth/server-gate'); const key = gate.keyOfReq(req);
      if (server && server.access_pass && accessPassword != null && verifyServerAccessPass(server, accessPassword)) gate.unlock(key, id); // unlocked for this session
      if (server && server.access_pass && !gate.isUnlocked(key, id)) {
        // 403 (not 401): the DockGate session is valid - this is a per-server gate, not session expiry.
        // A 401 would trip the client's auth-expired handler and bounce the user to the login screen.
        return res.status(403).json({
          error: accessPassword ? 'Access password is incorrect' : 'This server requires an access password to switch to it',
          needsAccessPassword: true,
        });
      }
    }
    const newId = dockerService.setActiveServer(id);
    logAction({ req, server: 'local', resourceId: id, resourceType: 'server', resourceName: id, action: 'switch' });
    res.json({ success: true, activeId: newId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/servers/:id/unlock - type a server's access password for this session (the server in use does not change)
router.post('/:id/unlock', (req, res) => {
  const server = stmts.getServer.get(req.params.id);
  if (!server) return res.status(404).json({ error: 'Server not found' });
  if (!server.access_pass) return res.json({ success: true, unlocked: true });
  if (!verifyServerAccessPass(server, (req.body || {}).accessPassword)) return res.status(403).json({ error: 'Access password is incorrect', needsAccessPassword: true, serverId: server.id });
  require('../auth/server-gate').unlock(require('../auth/server-gate').keyOfReq(req), server.id);
  logAction({ req, server: 'local', resourceId: server.id, resourceType: 'server', resourceName: server.name || server.id, action: 'unlock' });
  res.json({ success: true, unlocked: true });
});

// DELETE /api/servers/:id
router.delete('/:id', (req, res) => {
  try {
    const { id } = req.params;
    if (id === 'local') return res.status(400).json({ error: 'local server silinə bilməz' });

    const server = stmts.getServer.get(id);
    if (!server) return res.status(404).json({ error: 'Server not found' });

    // Aktiv olan silinirsə - local-a keç
    const activeId = stmts.getSetting.get('active_server')?.value;
    if (activeId === id) {
      dockerService.setActiveServer('local');
    }

    // Key faylını sil
    if (server.key_path) {
      const keyFile = paths.keyPath(server.key_path);
      if (fs.existsSync(keyFile)) {
        try { fs.unlinkSync(keyFile); } catch(e) {}
      }
    }

    // Key pairs DockGate generated for this server's users (deploy user, Users > Add key)
    for (const g of stmts.getGeneratedKeys.all(id)) {
      try { fs.unlinkSync(paths.keyPath(g.key_path)); } catch (e) {}
    }
    stmts.deleteGeneratedKeysForServer.run(id);
    stmts.deleteServer.run(id);
    require('../ssh-pool').invalidate(id); // close any pooled SSH connection to the removed server
    try { stmts.deleteHostMetrics.run(id); } catch (e) { console.warn('[host-metrics] cleanup failed:', e.message); }
    try { stmts.deleteUsersWatch.run(id); } catch (e) { console.warn('[users-watch] cleanup failed:', e.message); } // its account-alert picture
    try { stmts.deleteAlertOverrides.run(id); require('../notifications/health-monitor').forget(id); } catch (e) { /* best effort */ }
    try { require('../schedules').q.delServer.run(id); } catch (e) { /* best effort */ }
    try { require('../os-updates').forget(id); require('../os-update-run').forget(id); } catch (e) { console.warn('[os-updates] cleanup failed:', e.message); }
    try { require('../honeypot-fleet').forget(id); } catch (e) { /* best effort */ }
    logAction({ req, server: 'local', resourceId: id, resourceType: 'server', resourceName: id, action: 'delete' });

    // Stop the dedicated monitor for this server
    monitorManager.stopMonitor(id);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ PROVISIONING ============
function resolveKeyPath(server) {
  if (!server.key_path) return null;
  return paths.keyPath(server.key_path);
}

// GET /api/servers/provision/catalog - read-only reference (explainer + custom checklist).
router.get('/provision/catalog', (req, res) => {
  res.json({
    presets: catalog.PRESETS,
    manageable: catalog.manageableItems(),
    items: catalog.ITEMS.map(i => {
      const svc = catalog.SERVICE[i.id];
      return {
        id: i.id, seq: i.seq, label: i.label, description: i.description, group: i.group, changes: catalog.CHANGES[i.id] || null,
        risk: i.risk, requiresKey: !!i.requiresKey, alwaysRun: !!i.alwaysRun, optional: !!i.optional, dependsOn: i.dependsOn || [],
        distros: Object.keys(i.distro), commands: i.distro.debian || null,
        // PHASE 5: whether this item is a manageable service (the live unit/configPaths come from /services/status).
        service: svc ? { risk: svc.risk, requiresKeyForConfig: !!svc.requiresKeyForConfig, families: Object.keys(svc.family) } : null,
      };
    }),
  });
});

// GET /api/servers/provision/job/:id - live job poll (in-memory; finished jobs fall out after TTL).
router.get('/provision/job/:id', (req, res) => {
  const job = provisionRunner.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found (it may have finished - see run history)' });
  res.json({ id: job.id, serverId: job.serverId, status: job.status, phase: job.phase, distro: job.distro, log: job.log, items: job.items, error: job.error, rebootRequired: !!job.rebootRequired });
});

// POST /api/servers/provision/job/:id/cancel - stop a run before its next item (the current one finishes).
router.post('/provision/job/:id/cancel', (req, res) => {
  try {
    const r = provisionRunner.cancelJob(req.params.id);
    logAction({ req, server: 'local', resourceType: 'server', resourceId: req.params.id, resourceName: req.params.id, action: 'provision-cancel' });
    res.json(r);
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// GET /api/servers/provision/runs/:runId - one run + its items (re-openable after the job is gone).
router.get('/provision/runs/:runId', (req, res) => {
  try {
    const run = stmts.getProvisionRun.get(req.params.runId);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    res.json({ run, items: stmts.getProvisionItems.all(req.params.runId) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/servers/:id/provision/scan - LIVE read-only probe: run each item's detect over SSH and
// report what's already installed (vs the matrix, which is DB history). Used when the Setup UI opens.
router.get('/:id/provision/scan', async (req, res) => {
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.id === 'local' || server.type === 'local') return res.status(400).json({ error: 'Provisioning targets a remote SSH server' });
    const cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    res.json(await provisionRunner.scanServer(cfg));
  } catch (err) { res.status(502).json({ error: err.message }); }
});

// GET /api/servers/:id/provision/matrix - every catalog item -> its latest recorded state for this server.
router.get('/:id/provision/matrix', (req, res) => {
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    const latest = {};
    for (const row of stmts.getLatestItemsPerServer.all(req.params.id)) latest[row.item_id] = row;
    const matrix = catalog.ITEMS.map(i => {
      const r = latest[i.id];
      return {
        id: i.id, label: i.label, seq: i.seq, group: i.group, risk: i.risk,
        state: r ? r.state : 'unknown', lastRunId: r ? r.run_id : null,
        lastAt: r ? r.finished_at : null, error: r ? r.error : null, reason: r ? r.reason : null,
      };
    });
    res.json({ serverId: req.params.id, matrix });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/servers/:id/provision/runs - run history for a server.
router.get('/:id/provision/runs', (req, res) => {
  try {
    if (!stmts.getServer.get(req.params.id)) return res.status(404).json({ error: 'Server not found' });
    res.json({ runs: stmts.getProvisionRuns.all(req.params.id, 50) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/servers/:id/provision - start a run. body: { preset, only?, confirm? }
router.post('/:id/provision', (req, res) => {
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.id === 'local' || server.type === 'local') return res.status(400).json({ error: 'Provisioning targets a remote SSH server' });
    const { preset = 'secure-baseline', only, confirm } = req.body || {};
    // Only a name typed in the Run dialog is sent; none = keep a non-root key login (catalog.deployUserAction).
    const deployUser = req.body && req.body.deployUser ? String(req.body.deployUser).trim() : null;
    if (deployUser) require('../security/parse').assertNewUsername(deployUser);
    const cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    const { jobId, runId } = provisionRunner.startProvision(cfg, { preset, only, confirm, deployUser, sourceIp: ipFromReq(req) });
    res.json({ jobId, runId });
  } catch (err) {
    if (err.statusCode === 409) return res.status(409).json({ error: err.message, risks: err.risks || [], jobId: err.jobId || null });
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// GET /api/servers/:id/alerts - server-health rules as they apply to this server: shared limits, this
// server's own choice (default / custom / off) and what the health monitor saw last.
router.get('/:id/alerts', (req, res) => {
  try {
    const id = req.params.id;
    if (id !== 'local' && !stmts.getServer.get(id)) return res.status(404).json({ error: 'Server not found' });
    const AR = require('../notifications/alert-rules');
    const ov = {}; for (const o of stmts.getAlertOverrides.all(id)) ov[o.event_type] = o;
    const rules = AR.HEALTH_TYPES.map(t => {
      const r = stmts.getRule.get(t); if (!r) return null;
      const o = ov[t];
      return { event_type: t, description: r.description, enabled: !!r.enabled, cooldown_minutes: r.cooldown_minutes, shared: AR.parseJson(r.params), limits: AR.LIMITS[t], mode: o ? o.mode : 'default', own: o ? AR.parseJson(o.params) : null, effective: AR.effective(r, o) };
    }).filter(Boolean);
    res.json({ rules, status: require('../notifications/health-monitor').statusOf(id) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PUT /api/servers/:id/alerts/:type { mode: 'default'|'custom'|'off', params? }
router.put('/:id/alerts/:type', (req, res) => {
  try {
    const { id, type } = req.params;
    const AR = require('../notifications/alert-rules');
    if (id !== 'local' && !stmts.getServer.get(id)) return res.status(404).json({ error: 'Server not found' });
    if (!AR.HEALTH_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown rule' });
    const mode = (req.body || {}).mode;
    if (!AR.MODES.includes(mode)) return res.status(400).json({ error: 'mode must be default, custom or off' });
    let params = null;
    if (mode === 'custom') {
      try { params = JSON.stringify(AR.validateParams(type, (req.body || {}).params)); }
      catch (e) { return res.status(400).json({ error: e.message }); }
    }
    stmts.setAlertOverride.run(id, type, mode, params);
    logAction({ req, server: id, resourceType: 'notification', resourceName: type, action: 'alert_override', details: { mode, params: params ? JSON.parse(params) : null } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/servers/:id/host/stats - one live snapshot: CPU/RAM/swap/disk/net/load/uptime/top procs/open ports.
router.get('/:id/host/stats', async (req, res) => {
  try {
    // The machine DockGate runs on is read directly (Dashboard / Monitoring of "Local").
    if (req.params.id === 'local') return res.json(await hostStats.collectLocalStats());
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.type === 'local') return res.status(400).json({ error: 'Host stats target a remote SSH server' });
    const cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    const s = await hostStats.collectHostStats(cfg);
    // Not stored here: the health monitor stores one sample a minute (Monitoring > Last 48 hours).
    res.json(s);
  } catch (err) { res.status(502).json({ error: err.message }); }
});

// GET /api/servers/:id/docker/summary - Docker resource counts for this server (console Overview).
router.get('/:id/docker/summary', async (req, res) => {
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    res.json(await dockerService.dockerSummaryForServer(server));
  } catch (err) { res.status(502).json({ error: err.message }); }
});

// GET /api/servers/:id/host/metrics?limit= - stored time-series samples (chronological) for trend charts.
router.get('/:id/host/metrics', (req, res) => {
  try {
    if (req.params.id !== 'local' && !stmts.getServer.get(req.params.id)) return res.status(404).json({ error: 'Server not found' });
    const limit = Math.min(2000, Math.max(10, parseInt(req.query.limit, 10) || 240));
    res.json({ serverId: req.params.id, metrics: stmts.getHostMetrics.all(req.params.id, limit).reverse() });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/servers/:id/host/log-sources - discover the units + /var/log files available on the host.
router.get('/:id/host/log-sources', async (req, res) => {
  try {
    let cfg;
    if (req.params.id === 'local') {
      cfg = { id: 'local', host: 'local' };
    } else {
      const server = stmts.getServer.get(req.params.id);
      if (!server) return res.status(404).json({ error: 'Server not found' });
      cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    }
    res.json(await hostLogs.discoverLogSources(cfg));
  } catch (err) { res.status(502).json({ error: err.message }); }
});

// GET /api/servers/:id/host/logs?source=|unit=|file=&lines= - last N lines of a host log.
// source = curated quick-pick, unit = a systemd unit (journalctl -u), file = a path under /var/log.
router.get('/:id/host/logs', async (req, res) => {
  try {
    let cfg;
    if (req.params.id === 'local') {
      cfg = { id: 'local', host: 'local' };
    } else {
      const server = stmts.getServer.get(req.params.id);
      if (!server) return res.status(404).json({ error: 'Server not found' });
      cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    }
    const opts = req.query.unit ? { unit: String(req.query.unit) }
      : req.query.file ? { file: String(req.query.file) }
      : { source: String(req.query.source || 'journald') };
    if (opts.source && !hostLogs.SOURCES[opts.source]) return res.status(400).json({ error: 'Unknown log source' });
    res.json(await hostLogs.collectHostLogs(cfg, opts, req.query.lines));
  } catch (err) { res.status(err.message && /invalid|under \/var\/log/.test(err.message) ? 400 : 502).json({ error: err.message }); }
});

// ============ SERVICE MANAGEMENT (PHASE 5) ============
// GET /api/servers/:id/services/status - live status of the manageable services on this host.
router.get('/:id/services/status', async (req, res) => {
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.id === 'local' || server.type === 'local') return res.status(400).json({ error: 'Service management targets a remote SSH server' });
    const cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    res.json(await serviceCtl.collectServiceStatus(cfg));
  } catch (err) { res.status(502).json({ error: err.message }); }
});

// POST /api/servers/:id/services/:itemId/action - body { action, confirm? }. Lifecycle control:
// start/stop/restart/enable/disable. The concrete command is resolved from the catalog in the worker.
router.post('/:id/services/:itemId/action', async (req, res) => {
  const itemId = req.params.itemId;
  const { action, confirm } = req.body || {};
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.id === 'local' || server.type === 'local') return res.status(400).json({ error: 'Service management targets a remote SSH server' });
    const keyPath = resolveKeyPath(server);
    // Confirm/risk/unknown-action gate (distro na is enforced inside the worker).
    catalog.guardedServiceAction({ hasKey: !!keyPath, itemId, action, confirm });
    const cfg = { ...server, keyPath, password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    const result = await serviceCtl.performServiceAction(cfg, itemId, action);
    logAction({ req, server: 'local', resourceId: req.params.id, resourceType: 'service', resourceName: itemId, action: 'service-' + action, details: { itemId, after: result.after } });
    res.json(result);
  } catch (err) {
    if (err.statusCode === 409) return res.status(409).json({ error: err.message, risks: err.risks || [] });
    if (err.statusCode === 400) return res.status(400).json({ error: err.message });
    // SSH/worker failure - audit the attempt as failed.
    logAction({ req, server: 'local', resourceId: req.params.id, resourceType: 'service', resourceName: itemId, action: 'service-' + (action || '?'), details: { itemId, failed: true, error: String(err.message).slice(0, 200) } });
    res.status(502).json({ error: err.message });
  }
});

// GET /api/servers/:id/services/:itemId/config?path= - read an allowlisted config file (the worker
// re-checks the path against the catalog allowlist for the detected distro).
router.get('/:id/services/:itemId/config', async (req, res) => {
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.id === 'local' || server.type === 'local') return res.status(400).json({ error: 'Service management targets a remote SSH server' });
    const cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    res.json(await serviceCtl.readServiceConfig(cfg, req.params.itemId, req.query.path));
  } catch (err) { res.status(502).json({ error: err.message }); }
});

// POST /api/servers/:id/services/:itemId/config - body { path, content, confirm }. Guarded write:
// allowlist + backup + validate + auto-restore on failure + restart, all inside the worker. confirm
// is mandatory; editing the SSH config over a password login is refused (lockout).
router.post('/:id/services/:itemId/config', async (req, res) => {
  const itemId = req.params.itemId;
  const { path: cfgPath, content, confirm } = req.body || {};
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.id === 'local' || server.type === 'local') return res.status(400).json({ error: 'Service management targets a remote SSH server' });
    const keyPath = resolveKeyPath(server);
    catalog.guardedServiceAction({ hasKey: !!keyPath, itemId, isConfigWrite: true, confirm }); // 409 without confirm, 400 ssh-over-password
    if (typeof content !== 'string') return res.status(400).json({ error: 'content (string) is required' });
    const contentB64 = Buffer.from(content, 'utf8').toString('base64');
    const cfg = { ...server, keyPath, password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    const result = await serviceCtl.writeServiceConfig(cfg, itemId, cfgPath, contentB64);
    logAction({ req, server: 'local', resourceId: req.params.id, resourceType: 'service', resourceName: itemId, action: 'service-config-write', details: { itemId, path: cfgPath, bytes: content.length, backup: result.backup, validated: result.validated } });
    res.json(result);
  } catch (err) {
    if (err.statusCode === 409) return res.status(409).json({ error: err.message, risks: err.risks || [] });
    if (err.statusCode === 400) return res.status(400).json({ error: err.message });
    logAction({ req, server: 'local', resourceId: req.params.id, resourceType: 'service', resourceName: itemId, action: 'service-config-write', details: { itemId, path: cfgPath, failed: true, error: String(err.message).slice(0, 200) } });
    res.status(502).json({ error: err.message });
  }
});

// GET /api/servers/:id/services/:itemId/ops - list current state for a service's rich ops
// (fail2ban jails + banned IPs / ufw rules). Read-only.
router.get('/:id/services/:itemId/ops', async (req, res) => {
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.id === 'local' || server.type === 'local') return res.status(400).json({ error: 'Service management targets a remote SSH server' });
    const cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    res.json(await serviceCtl.listServiceOps(cfg, req.params.itemId));
  } catch (err) { res.status(502).json({ error: err.message }); }
});

// POST /api/servers/:id/services/:itemId/op - body { opId, params, confirm }. Parameterised op
// (fail2ban ban/unban, ufw/firewalld allow/deny/delete). Params are validated here AND in the worker.
router.post('/:id/services/:itemId/op', async (req, res) => {
  const itemId = req.params.itemId;
  const { opId, params, confirm } = req.body || {};
  try {
    const server = stmts.getServer.get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (server.id === 'local' || server.type === 'local') return res.status(400).json({ error: 'Service management targets a remote SSH server' });
    const schema = catalog.opParamSchema(itemId, opId);
    if (!schema) return res.status(400).json({ error: 'Unknown operation' });
    for (const pp of schema) {
      if (catalog.validateParam(pp.type, (params || {})[pp.name]) == null) return res.status(400).json({ error: `Invalid ${pp.name} (expected ${pp.type})` });
    }
    if (catalog.opRequiresConfirm(itemId, opId) && !confirm) {
      return res.status(409).json({ error: 'Confirmation required for this operation', risks: [{ id: itemId, label: opId }] });
    }
    const cfg = { ...server, keyPath: resolveKeyPath(server), password: decrypt(server.password), passphrase: decrypt(server.passphrase) };
    const result = await serviceCtl.runServiceOp(cfg, itemId, opId, params || {});
    logAction({ req, server: 'local', resourceId: req.params.id, resourceType: 'service', resourceName: itemId, action: 'service-op-' + opId, details: { itemId, opId, params } });
    res.json(result);
  } catch (err) {
    logAction({ req, server: 'local', resourceId: req.params.id, resourceType: 'service', resourceName: itemId, action: 'service-op-' + (opId || '?'), details: { itemId, opId, failed: true, error: String(err.message).slice(0, 200) } });
    res.status(502).json({ error: err.message });
  }
});

module.exports = router;
