// Servers > Updates: installing updates on the chosen servers - the form, what goes on now, the report and the history.
// API: /api/os-updates/run and /runs (server/os-update-run.js). The reboot is always the user's choice; "no" is the default.
const OsUpdateRun = (() => {
  const e = (s) => escapeHtml(String(s == null ? '' : s));
  const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const when = (ms) => e(formatTime(new Date(ms).toISOString()));
  const box = (tone, html) => `<div class="insight-card ${tone}" style="margin-top:8px"><div>${html}</div></div>`;
  const STATES = { waiting: ['off', 'Waiting'], running: ['info', 'Working'], planned: ['warn', 'Reboot planned'], done: ['ok', 'Done'], failed: ['bad', 'Failed'], skipped: ['off', 'Not started'], locked: ['off', 'Locked'] };
  const RUNS = { running: ['info', 'Running'], done: ['ok', 'Done'], failed: ['bad', 'Failed'], stopped: ['warn', 'Stopped'] };
  const pill = (map, k) => UI.pill(...(map[k] || ['off', e(k)]));

  const rebootOptions = (all) => `${all ? '<option value="" selected>As chosen below</option>' : ''}<option value="no" ${all ? '' : 'selected'}>Do not reboot</option><option value="now">Reboot after the update, if needed</option><option value="at">Reboot at a time, if needed</option>`;
  const timeInput = (attr) => `<label class="ui-field" style="margin:0;width:120px;display:none"><span class="ui-label">Server's clock</span><input class="input" type="time" ${attr} value="04:00"></label>`;
  const showTime = (sel, time) => { time.closest('label').style.display = sel.value === 'at' ? '' : 'none'; };
  const field = (label, html) => `<label class="ui-field" style="margin:0;flex:1 1 0;min-width:min(210px,100%)"><span class="ui-label">${label}</span>${html}</label>`;

  /** One block per server: what to install, Docker's own packages, the reboot. */
  function formHtml(servers) {
    const one = (s) => {
      const known = s.security != null, all = s.pending - s.docker, first = known && s.security ? 'security' : 'all';
      return `<div class="card" style="padding:12px 14px;margin-bottom:10px" data-server="${e(s.id)}"><div style="margin-bottom:8px"><b>${e(s.name)}</b> <span class="ui-sub">${e(s.os || '')}</span></div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">
          ${field('What', `<select class="select" style="width:100%" data-f="what">${known ? `<option value="security" ${first === 'security' ? 'selected' : ''}>Security updates only (${s.security})</option>` : ''}<option value="all" ${first === 'all' ? 'selected' : ''}>Everything (${all})</option></select>`)}
          ${field('Reboot', `<select class="select" style="width:100%" data-f="reboot">${rebootOptions(false)}</select>`)}${timeInput('data-f="time"')}
        </div>
        ${s.docker ? `<label class="text-sm" style="display:flex;gap:6px;align-items:center;margin-top:8px"><input type="checkbox" data-f="docker" > Also Docker's own packages (${s.docker}) - Docker restarts, and the containers can stop for a moment</label>` : ''}
        ${s.id === 'local' ? '<div class="ui-sub" style="margin-top:6px">DockGate runs on this machine. It can be away for a moment; the update goes on, and this page comes back.</div>' : ''}</div>`;
    };
    const together = servers.length > 1 ? `<div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px">
      ${field('What, for all servers', '<select class="select" style="width:100%" data-all="what"><option value="">As chosen below</option><option value="security">Security updates only</option><option value="all">Everything</option></select>')}
      ${field('Reboot, for all servers', `<select class="select" style="width:100%" data-all="reboot">${rebootOptions(true)}</select>`)}${timeInput('data-all="time"')}</div>` : '';
    return `<p class="text-sm" style="margin:0 0 10px">${servers.length > 1 ? 'The servers are updated one after another. When one fails, the ones after it are not touched. ' : ''}Updated packages can not be taken back with a button: on an important server make a snapshot first.</p>
      ${together}<div>${[...servers].sort((a, b) => (a.id === 'local') - (b.id === 'local')).map(one).join('')}</div>`; // in the order they are updated
  }
  function wireForm(root) {
    const blocks = [...root.querySelectorAll('[data-server]')], f = (b, k) => b.querySelector(`[data-f=${k}]`), g = (k) => root.querySelector(`[data-all=${k}]`);
    for (const b of blocks) f(b, 'reboot').onchange = () => showTime(f(b, 'reboot'), f(b, 'time'));
    if (!g('reboot')) return;
    const spread = () => { showTime(g('reboot'), g('time')); if (!g('reboot').value) return; for (const b of blocks) { f(b, 'reboot').value = g('reboot').value; f(b, 'time').value = g('time').value; showTime(f(b, 'reboot'), f(b, 'time')); } };
    g('reboot').onchange = spread; g('time').onchange = spread;
    // a system that does not say which updates are security updates keeps "everything"; its own choice shows it
    g('what').onchange = () => { for (const b of blocks) if ([...f(b, 'what').options].some(o => o.value === g('what').value)) f(b, 'what').value = g('what').value; };
  }
  const readForm = (root) => [...root.querySelectorAll('[data-server]')].map(b => {
    const f = (k) => b.querySelector(`[data-f=${k}]`), reboot = f('reboot').value;
    return { serverId: b.dataset.server, what: f('what').value, docker: !!(f('docker') && f('docker').checked), reboot, ...(reboot === 'at' ? { time: f('time').value } : {}) };
  });

  function openUpdate(servers, started) {
    UI.dialog({
      title: servers.length === 1 ? `Update ${e(servers[0].name)}` : `Update ${servers.length} servers`, saveLabel: 'Update now', wide: true, context: false,
      body: formHtml(servers), onOpen: wireForm,
      onSave: async (ov) => { await API.post('/os-updates/run', { items: readForm(ov), confirm: true }); await started(); },
    });
  }
  function openReboot(s, started) {
    UI.dialog({
      title: `Reboot ${e(s.name)}`, saveLabel: 'Reboot', danger: true, context: false,
      body: `<p class="text-sm" style="margin:0 0 10px">Everything on this server stops until it is back${s.id === 'local' ? ', DockGate too' : ''}. DockGate waits for it and checks that the containers with a restart policy run again.</p>
        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">${field('When', '<select class="select" style="width:100%" data-when><option value="now">Now</option><option value="at">At a time</option></select>')}${timeInput('data-time')}</div>`,
      onOpen: (ov) => { const w = ov.querySelector('[data-when]'); w.onchange = () => showTime(w, ov.querySelector('[data-time]')); },
      onSave: async (ov) => {
        const reboot = ov.querySelector('[data-when]').value;
        await API.post('/os-updates/run', { items: [{ serverId: s.id, what: 'none', docker: false, reboot, ...(reboot === 'at' ? { time: ov.querySelector('[data-time]').value } : {}) }], confirm: true });
        await started();
      },
    });
  }

  /** What happened on one server, in a few words. */
  function result(i) {
    const out = [];
    if (['done', 'planned'].includes(i.status)) {
      if (i.what !== 'none') out.push(i.changes.length ? `${plural(i.changes.length, 'package')} updated` : 'Nothing to update');
      if (i.rebooted) out.push('Rebooted, the containers were checked'); else if (i.status === 'planned') out.push(`Reboots at ${e(i.time)} by the server's clock (your time: ${when(i.rebootAt)})${i.what === 'none' ? '' : ', if it is still needed'}`); else if (i.rebootNeeded) out.push('A reboot is still needed');
      if (i.left) out.push(`${plural(i.left, 'update')} left`);
    }
    return out.join('. ');
  }

  /** The card of the run in work. */
  function liveHtml(run) {
    const at = run.items.findIndex(i => i.status === 'running'), ended = run.items.filter(i => !['waiting', 'running'].includes(i.status)).length;
    const more = run.items.some(i => i.status === 'waiting');
    return `<div class="card" style="padding:14px 16px;margin-bottom:12px"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px"><b>Updating: server ${Math.min((at < 0 ? ended : at) + 1, run.items.length)} of ${run.items.length}</b><span style="flex:1"></span>
      ${run.stopping ? '<span class="ui-sub">Stops after this server</span>' : more ? UI.btn('Stop after this server', 'data-run-stop') : ''}</div>
      ${run.items.map(i => `<div style="display:flex;gap:10px;align-items:baseline;padding:5px 0;flex-wrap:wrap">${pill(STATES, i.status)}<b>${e(i.name)}</b><span class="ui-sub" style="flex:1;min-width:180px;white-space:normal;overflow-wrap:anywhere">${e(i.status === 'running' ? i.step : i.status === 'skipped' ? '' : i.error || result(i))}</span>${['waiting', 'locked', 'skipped'].includes(i.status) ? '' : UI.btn('Log', `data-run-log="${e(i.serverId)}"`)}</div>`).join('')}
      <div class="ui-sub" style="margin-top:6px">You can leave this page: the update goes on without it.</div></div>`;
  }

  function reportHtml(run) {
    return run.items.map(i => {
      if (i.status === 'locked') return `<div class="card" style="padding:12px 14px;margin-bottom:10px"><b>${e(i.name)}</b> ${pill(STATES, 'locked')}<div class="ui-sub">Needs its access password in this session</div></div>`;
      const failed = i.status === 'failed';
      return `<div class="card" style="padding:12px 14px;margin-bottom:10px"><div style="display:flex;gap:10px;align-items:center"><b>${e(i.name)}</b>${pill(STATES, i.status)}<span style="flex:1"></span>${i.startedAt === null || i.what === 'none' || i.status === 'skipped' ? '' : UI.btn('Log', `data-run-log="${e(i.serverId)}"`)}</div>
        ${result(i) ? `<div class="text-sm" style="margin-top:6px">${result(i)}</div>` : ''}${i.rebootNeeded && (i.rebootWhy || []).length ? `<div class="ui-sub">Reboot: ${e(i.rebootWhy.slice(0, 5).join(', '))}</div>` : ''}
        ${i.status === 'skipped' ? `<div class="text-sm" style="margin-top:6px">${e(String(i.error || '').replace(/^Not started: (.)/, (m, c) => c.toUpperCase()))}</div>` : i.error ? box(failed ? 'danger' : 'warning', e(i.error)) : ''}${(i.notes || []).map(n => box('warning', e(n))).join('')}
        ${i.changes.length ? `<details style="margin-top:8px"><summary class="text-sm" style="cursor:pointer">${failed ? `${plural(i.changes.length, 'package')} changed before it failed` : 'Which packages'}</summary><div style="max-height:36vh;overflow:auto;margin-top:6px">${UI.table([{ label: 'Package' }, { label: 'Version' }], i.changes.map(c => ({ cells: [`<span class="td-mono text-sm">${e(c.name)}</span>`, `<span class="td-mono text-xs" style="white-space:normal;overflow-wrap:anywhere">${c.from ? `${e(c.from)} → ` : 'new: '}${e(c.to)}</span>`] })), { minWidth: 0 })}</div></details>` : ''}</div>`;
    }).join('');
  }

  async function openLog(run, serverId) {
    const i = run.items.find(x => x.serverId === serverId) || { name: serverId };
    try {
      const { log } = await API.get(`/os-updates/runs/${encodeURIComponent(run.id)}/log/${encodeURIComponent(serverId)}`);
      const m = showModal(`Log of ${e(i.name)}`, `<pre class="td-mono text-xs" data-log style="max-height:60vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:0">${e(log || 'Nothing was written yet.')}</pre>`, [{ label: 'Close' }]);
      m.overlay.querySelector('.modal')?.classList.add('ui-modal-wide');
      const pre = m.overlay.querySelector('[data-log]'); pre.scrollTop = pre.scrollHeight;
    } catch (err) { showToast(err.message, 'error'); }
  }
  /** Listeners for the card or the report of `run`. */
  function bind(root, run, reload) {
    root.querySelectorAll('[data-run-log]').forEach(b => { b.onclick = () => openLog(run, b.dataset.runLog); });
    const stop = root.querySelector('[data-run-stop]');
    if (stop) stop.onclick = async () => { try { await API.post(`/os-updates/runs/${encodeURIComponent(run.id)}/stop`, {}); await reload(); } catch (err) { showToast(err.message, 'error'); } };
  }
  async function openReport(id) {
    try {
      const run = await API.get(`/os-updates/runs/${encodeURIComponent(id)}`);
      const m = showModal(`Update of ${when(run.createdAt)}`, `<div>${reportHtml(run)}</div>`, [{ label: 'Close' }]);
      m.overlay.querySelector('.modal')?.classList.add('ui-modal-wide');
      bind(m.overlay, run);
    } catch (err) { showToast(err.message, 'error'); }
  }
  async function openHistory() {
    try {
      const { runs } = await API.get('/os-updates/runs');
      const m = showModal('Update history', `<div style="max-height:60vh;overflow:auto">${UI.table([{ label: 'Started' }, { label: 'Servers' }, { label: 'Result' }, { label: '', align: 'right' }], runs.map(r => ({ cells: [
        when(r.createdAt), `<span style="white-space:normal">${e(r.items.map(i => i.name).join(', '))}</span>`, pill(RUNS, r.status), UI.btn('Report', `data-run="${e(r.id)}"`)] })), { empty: 'No update was started from here yet.', minWidth: 0 })}</div>`, [{ label: 'Close' }]);
      m.overlay.querySelector('.modal')?.classList.add('ui-modal-wide');
      m.overlay.querySelectorAll('[data-run]').forEach(b => { b.onclick = () => openReport(b.dataset.run); });
    } catch (err) { showToast(err.message, 'error'); }
  }

  return { formHtml, liveHtml, reportHtml, bind, openUpdate, openReboot, openReport, openHistory };
})();
