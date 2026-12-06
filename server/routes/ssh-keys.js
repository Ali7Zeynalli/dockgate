const express = require('express');
const router = express.Router();
const { stmts } = require('../db');
const { logAction } = require('../audit');
const sshKeys = require('../ssh-keys');

// GET / - list keys (private key is NEVER returned, only public + fingerprint)
// Which Git-deployed compose projects use each key (from their .dockgate-git.json) - shown as "Used by".
function keyUsage() {
  const fs = require('fs'), path = require('path');
  const { COMPOSE_DIR } = require('./compose-shared');
  const used = {};
  let dirs = [];
  try { dirs = fs.readdirSync(COMPOSE_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch (e) { return used; }
  for (const project of dirs) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, project, '.dockgate-git.json'), 'utf8'));
      if (meta.keyId) (used[String(meta.keyId)] = used[String(meta.keyId)] || []).push(project);
    } catch (e) { /* not a git project */ }
  }
  return used;
}
router.get('/', (req, res) => {
  try { const used = keyUsage(); res.json(stmts.getSshKeys.all().map(r => ({ ...sshKeys.mask(r), usedBy: used[String(r.id)] || [] }))); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /:id - one key (public only)
router.get('/:id', (req, res) => {
  const row = stmts.getSshKey.get(req.params.id);
  if (!row) return res.status(404).json({ error: 'SSH key not found' });
  res.json(sshKeys.mask(row));
});

// POST / - generate a new keypair.  body: { name, description?, type? (ed25519|rsa) }
router.post('/', async (req, res) => {
  try {
    const { name, description, type } = req.body || {};
    const key = await sshKeys.generate({ name, description, type });
    logAction({ req, server: 'local', resourceType: 'ssh-key', resourceName: name, action: 'generate', details: { type: key.key_type } });
    res.json({ success: true, key });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// POST /import - import an existing private key.  body: { name, description?, privateKey }
router.post('/import', async (req, res) => {
  try {
    const { name, description, privateKey } = req.body || {};
    const key = await sshKeys.importKey({ name, description, privateKey });
    logAction({ req, server: 'local', resourceType: 'ssh-key', resourceName: name, action: 'import', details: { type: key.key_type } });
    res.json({ success: true, key });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// PUT /:id - rename / re-describe (key material is immutable).  body: { name?, description? }
router.put('/:id', (req, res) => {
  try {
    const row = stmts.getSshKey.get(req.params.id);
    if (!row) return res.status(404).json({ error: 'SSH key not found' });
    const name = req.body && req.body.name !== undefined ? req.body.name : row.name;
    const description = req.body && req.body.description !== undefined ? req.body.description : row.description;
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'name is required' });
    stmts.renameSshKey.run(String(name).trim(), (String(description || '').trim()) || null, row.id);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /:id/test - verify the key can authenticate to a repo (git ls-remote).  body: { repoUrl, where }
// where 'server': from the SSH server in use - where a project whose files live on the server is cloned (a test
// from DockGate said "works" while the server itself could not reach the repository). Else from DockGate.
router.post('/:id/test', async (req, res) => {
  try {
    if (!stmts.getSshKey.get(req.params.id)) return res.status(404).json({ error: 'SSH key not found' });
    const { repoUrl, where } = req.body || {};
    if (where === 'server') {
      const RC = require('../remote-compose');
      const server = RC.getActiveRemoteServer();
      if (!server) return res.status(400).json({ error: 'No SSH server is in use - choose the server in the header first' });
      if (!repoUrl || !/^(ssh:\/\/|[\w.-]+@[\w.-]+:)/.test(repoUrl)) return res.status(400).json({ error: 'Use an SSH URL, e.g. git@github.com:owner/repo.git' });
      const name = server.name || server.host;
      try { await RC.runGitOnRemote(server, String(req.params.id), null, ['ls-remote', repoUrl, 'HEAD']); }
      catch (e) { return res.status(400).json({ error: `From ${name}: ${require('../git-access').explain(String(e.message || e))}` }); }
      return res.json({ success: true, where: `the server ${name}` });
    }
    const r = await sshKeys.testAgainstRepo(req.params.id, repoUrl);
    res.json({ success: true, where: 'DockGate', ...r });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message }); }
});

// DELETE /:id
router.delete('/:id', (req, res) => {
  try {
    const row = stmts.getSshKey.get(req.params.id);
    if (!row) return res.status(404).json({ error: 'SSH key not found' });
    stmts.deleteSshKey.run(req.params.id);
    logAction({ req, server: 'local', resourceType: 'ssh-key', resourceName: row.name, action: 'remove' });
    
    // Background cleanup of remote key files on all registered remote servers
    try {
      const remoteCompose = require('../remote-compose');
      const servers = stmts.getServers.all();
      for (const s of servers) {
        remoteCompose.removeRemoteKey(s, req.params.id).catch(() => {});
      }
    } catch (e) {}

    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;

