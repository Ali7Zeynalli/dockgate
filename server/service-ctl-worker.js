// Service control: ONE op on a server (perform(cfg, exec)). Reads (status, readconfig, oplist) run in DockGate's
// process on the server's kept SSH connection (service-ctl.js). Changes (action, writeconfig, op) run here as a
// forked worker with a connection of its own: they can cut SSH or the firewall, and the shared connection must not go
// down with them. As a worker it performs ONE op, writes ONE JSON object to stdout and exits 0 (or writes the error
// to stderr and exits 1).
//
// SECURITY: this worker NEVER receives or runs free shell. Every command is resolved from the catalog
// (catalog.serviceFor / serviceAction / isConfigPathAllowed) keyed by an item id + action - and a config
// path is re-checked against the catalog allowlist HERE too (defence in depth against a route bypass).
//
// Input (argv[2], JSON): { host, port, username, keyPath?, password?, passphrase?, op, itemId?, configPath? }
//   op='status'     -> { distro, services:[{itemId,label,unit,timer,risk,managed,active,enabled,configPaths,na,reason}] }
//   op='readconfig' -> { path, exists, content }
const catalog = require('./provision/catalog');
const { adaptSudo } = require('./provision/provision-worker');

/**
 * Perform cfg.op. exec(cmd) -> Promise<{ code, out }> (stdout and stderr merged; never rejects) runs one command on
 * the server. Resolves the op's result; rejects with the reason (a refused path, no sudo, a failed action ...).
 */
async function perform(cfg, exec) {
  let result = null;
  const fail = (m) => { throw new Error(String(m)); };
  const ok = (obj) => { result = obj; };
  // Catalog commands use `sudo`; as root it is dropped (minimal images may have no sudo binary).
  let isRoot = false;
  const run = (cmd) => exec(adaptSudo(cmd, isRoot));

  const lastLine = (s) => (String(s || '').trim().split('\n').filter(Boolean).pop() || '').trim();

  async function detectDistro() {
    const d = await run('. /etc/os-release 2>/dev/null; echo "${ID:-unknown}"');
    return lastLine(d.out) || 'unknown';
  }

  async function doStatus() {
    const distro = await detectDistro();
    const services = [];
    for (const itemId of catalog.manageableItems()) {
      let svc;
      try { svc = catalog.serviceFor(itemId, distro); }
      catch (e) { services.push({ itemId, na: true, reason: 'unsupported distro' }); continue; }
      if (!svc) continue;
      if (svc.na) { services.push({ itemId, label: svc.label, na: true, reason: svc.reason, risk: svc.risk }); continue; }
      const a = await run(svc.verbs.status);
      const en = await run(svc.verbs.enabled);
      services.push({
        itemId, label: svc.label, unit: svc.unit, timer: svc.timer, risk: svc.risk,
        requiresKeyForConfig: svc.requiresKeyForConfig, configPaths: svc.configPaths,
        managed: true,
        ...stateOf(a.out, en.out),
      });
    }
    ok({ distro, services });
  }

  /** status/enabled output -> booleans; null = unknown (no systemd and no probe for this service). */
  function stateOf(statusOut, enabledOut) {
    const st = lastLine(statusOut), en = lastLine(enabledOut);
    return {
      active: st === 'unknown' ? null : st === 'active',
      enabled: en === 'unknown' ? null : ['enabled', 'static', 'enabled-runtime'].includes(en),
      systemd: !(st === 'unknown' || en === 'unknown'),
    };
  }

  async function doReadConfig() {
    const distro = await detectDistro();
    const p = cfg.configPath;
    // Defence in depth - the path must be an exact catalog allowlist entry for this item+distro.
    if (!catalog.isConfigPathAllowed(cfg.itemId, distro, p)) return fail('config path not allowed');
    const ex = await run(`test -f '${p}' && echo DG_YES || echo DG_NO`);
    if (!/DG_YES/.test(ex.out)) return ok({ path: p, exists: false, content: '' });
    const c = await run(`sudo -n cat -- '${p}'`);
    if (c.code !== 0) { const sudo = /password is required|a terminal is required|^sudo:/im.test(c.out); return fail(sudo ? 'passwordless sudo is required to read this config' : 'read failed'); }
    ok({ path: p, exists: true, content: c.out });
  }

  // op:'action' - run ONE lifecycle action (start/stop/restart/enable/disable). The command is resolved
  // from the catalog (serviceAction) - never from the request. Reports the post-action status.
  async function doAction() {
    const distro = await detectDistro();
    let cmd;
    try { cmd = catalog.serviceAction(cfg.itemId, distro, cfg.action); }
    catch (e) { return fail(e.message); }
    const r = await run(cmd);
    let after = null;
    try {
      const svc = catalog.serviceFor(cfg.itemId, distro);
      if (svc && !svc.na) {
        const a = await run(svc.verbs.status); const en = await run(svc.verbs.enabled);
        after = stateOf(a.out, en.out);
      }
    } catch (e) {}
    if (r.code !== 0) {
      const sudo = /password is required|a terminal is required|^sudo:/im.test(r.out);
      return fail(sudo ? 'passwordless sudo is required for service control' : (r.out.trim().slice(-500) || `action exited ${r.code}`));
    }
    ok({ ok: true, action: cfg.action, after, out: r.out.trim().slice(-2000) });
  }

  const sudoErr = (out) => /password is required|a terminal is required|^sudo:/im.test(out) ? 'passwordless sudo is required for config editing' : '';

  // op:'writeconfig' - FIXED, guarded sequence. Content arrives base64-encoded (cfg.contentB64) and is
  // decoded on the remote, so the raw bytes NEVER touch the command string. The path is re-checked against
  // the catalog allowlist here. backup -> write -> validate -> (on fail) restore -> apply -> (if the service
  // fails to come back) restore + re-apply. A service is never left with a broken config.
  async function doWriteConfig() {
    const distro = await detectDistro();
    const p = cfg.configPath;
    if (!catalog.isConfigPathAllowed(cfg.itemId, distro, p)) return fail('config path not allowed');
    const svc = catalog.serviceFor(cfg.itemId, distro);
    if (!svc || svc.na) return fail('service not manageable on this distro');
    const b64 = cfg.contentB64;
    if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/=\s]*$/.test(b64)) return fail('invalid content encoding');

    const bak = `${p}.dockgate.bak.${Date.now()}`;
    const existed = (await run(`test -f '${p}' && echo Y || echo N`)).out.includes('Y');
    const restore = async () => { if (existed) await run(`sudo -n cp -a -- '${bak}' '${p}'`); else await run(`sudo -n rm -f -- '${p}'`); };

    if (existed) {
      const cp = await run(`sudo -n cp -a -- '${p}' '${bak}'`);
      if (cp.code !== 0) return fail(sudoErr(cp.out) || 'backup failed');
    }
    // write via base64 -> tee (bytes never interpolated as raw text)
    const w = await run(`printf '%s' '${b64}' | base64 -d | sudo -n tee -- '${p}' >/dev/null`);
    if (w.code !== 0) { await restore(); return fail(sudoErr(w.out) || 'write failed'); }

    // pre-apply validation where the service supports it (sshd -t / fail2ban-client -t / firewalld --check-config)
    let validatorOut = '';
    if (svc.validate) {
      const v = await run(svc.validate);
      validatorOut = v.out.trim().slice(-800);
      if (v.code !== 0) { await restore(); return fail('validation failed (config restored): ' + (validatorOut || 'invalid config')); }
    }
    // apply (reload for ssh, restart otherwise)
    const applyCmd = svc.verbs.apply || svc.verbs.restart;
    const ap = await run(applyCmd);
    // Always probe is-active (valid for timers too - an enabled timer reports "active"); a daemon/timer
    // that fails to come up gets the previous config restored and re-applied.
    const healthOk = ['active', 'unknown'].includes(lastLine((await run(svc.verbs.status)).out)); // unknown = no systemd, nothing to probe
    if (ap.code !== 0 || !healthOk) {
      await restore();
      const re = await run(applyCmd);
      const backOk = lastLine((await run(svc.verbs.status)).out) === 'active' || re.code === 0;
      return fail('service failed to start with the new config - previous config restored and ' + (backOk ? 'the service is back up' : 'the service is STILL DOWN, manual intervention needed') + (validatorOut ? ', ' + validatorOut : ''));
    }
    // Keep only the 5 most recent backups for this path (avoids unbounded .dockgate.bak.* in /etc).
    if (existed) await run(`for f in $(ls -1t '${p}'.dockgate.bak.* 2>/dev/null | tail -n +6); do sudo -n rm -f -- "$f"; done`);
    ok({ ok: true, backup: existed ? bak : null, validated: !!svc.validate, validatorOut });
  }

  // op:'oplist' - list current state for a service's rich ops (fail2ban bans / ufw rules).
  async function doOpList() {
    const distro = await detectDistro();
    let plan, meta;
    try { plan = catalog.serviceOpListPlan(cfg.itemId, distro); meta = catalog.serviceOpsMeta(cfg.itemId, distro); }
    catch (e) { return fail(e.message); }
    if (!plan) return ok({ kind: 'none', meta });
    if (plan.kind === 'text') {
      const r = await run(plan.cmd);
      const sudo = r.code !== 0 && /password is required|a terminal is required|^sudo:/im.test(r.out);
      return ok({ kind: 'text', text: sudo ? 'passwordless sudo is required to list rules' : r.out.slice(-8000), meta });
    }
    if (plan.kind === 'fail2ban') {
      const st = await run('sudo fail2ban-client status');
      if (st.code !== 0) { const sudo = /password is required|a terminal is required|^sudo:/im.test(st.out); return fail(sudo ? 'passwordless sudo is required for fail2ban' : 'fail2ban not reachable'); }
      const m = /Jail list:\s*(.*)/i.exec(st.out);
      const jails = m ? m[1].split(',').map(s => s.trim()).filter(s => /^[a-zA-Z0-9_.-]{1,64}$/.test(s)) : [];
      const out = [];
      for (const j of jails.slice(0, 20)) {
        const js = await run(`sudo fail2ban-client status ${j}`); // j is charset-validated above
        const bm = /Banned IP list:\s*(.*)/i.exec(js.out);
        const banned = bm ? bm[1].split(/\s+/).map(s => s.trim()).filter(Boolean) : [];
        out.push({ jail: j, banned });
      }
      return ok({ kind: 'fail2ban', jails: out, meta });
    }
    ok({ kind: 'none', meta });
  }

  // op:'op' - run a validated, parameterised op (ban/unban/allow/deny/delete). Confirm is gated at the
  // route; the worker re-validates the params and resolves the command from the catalog.
  async function doOp() {
    const distro = await detectDistro();
    let built;
    try { built = catalog.buildServiceOp(cfg.itemId, distro, cfg.opId, cfg.params || {}, { confirm: true }); }
    catch (e) { return fail(e.message); }
    const r = await run(built.cmd);
    if (r.code !== 0) { const sudo = /password is required|a terminal is required|^sudo:/im.test(r.out); return fail(sudo ? 'passwordless sudo is required' : (r.out.trim().slice(-500) || 'operation failed')); }
    ok({ ok: true, out: r.out.trim().slice(-2000) });
  }

  isRoot = lastLine((await run('id -u')).out) === '0';
  if (cfg.op === 'status') await doStatus();
  else if (cfg.op === 'readconfig') await doReadConfig();
  else if (cfg.op === 'action') await doAction();
  else if (cfg.op === 'writeconfig') await doWriteConfig();
  else if (cfg.op === 'oplist') await doOpList();
  else if (cfg.op === 'op') await doOp();
  else fail('unknown op: ' + cfg.op);
  return result;
}

module.exports = { perform };
if (require.main === module) {
  delete process.env.SSH_AUTH_SOCK; // auth strictly via the provided key/password - no agent fallback
  const { Client } = require('ssh2');
  const cfg = JSON.parse(process.argv[2] || '{}');
  const conn = new Client();
  const opts = require('./ssh-connect').workerConnectOpts(cfg); // auth + pinned host key
  let done = false;
  const fail = (m) => { if (done) return; done = true; process.stderr.write(String(m) + '\n'); try { conn.end(); } catch (e) {} process.exit(1); };
  const ok = (obj) => { if (done) return; done = true; try { conn.end(); } catch (e) {} process.stdout.write(JSON.stringify(obj)); process.exit(0); };
  setTimeout(() => fail('service-ctl timed out'), 25000);
  // one command on this connection: { code, out } (stdout+stderr merged). Never rejects.
  const exec = (cmd) => new Promise((resolve) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return resolve({ code: 1, out: String(err.message || err) });
      let out = '';
      stream.on('data', d => { out += d.toString(); });
      stream.stderr.on('data', d => { out += d.toString(); });
      stream.on('close', (code) => resolve({ code: code || 0, out }));
    });
  });
  conn.on('ready', () => { perform(cfg, exec).then(ok, (e) => fail(e && e.message ? e.message : String(e))); })
    .on('error', e => fail(e.message)).connect(opts);
}
