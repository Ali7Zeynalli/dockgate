// Servers > Updates: what every server can update, in one list. API: /api/os-updates (server/os-updates.js), which checks
// once a day and on demand. Nothing is installed from this page: Setup of a server does that.
const OsUpdates = (() => {
  const e = (s) => escapeHtml(String(s == null ? '' : s));
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const sub = (html) => `<div class="ui-sub">${html}</div>`;
  const why = (html) => `<div class="ui-sub" style="white-space:normal;overflow-wrap:anywhere;max-width:280px">${html}</div>`; // a reason is read whole
  const ago = (ms) => e(timeAgo(Math.floor(ms / 1000))); // timeAgo reads a number as seconds
  const dash = '<span class="ui-sub">-</span>';
  const COLUMNS = [{ label: 'Server' }, { label: 'State' }, { label: 'Updates' }, { label: 'Security' }, { label: 'Reboot' }, { label: 'Last check' }, { label: '', align: 'right' }];

  /** What needs a look first: security, a failed check, a reboot, updates; then the locked and the quiet ones. */
  function rank(s) {
    if (s.status === 'ok' && s.security) return 0;
    if (s.status === 'error') return 1;
    if (s.status === 'ok' && s.reboot) return 2;
    if (s.status === 'ok' && (s.pending || s.refreshError)) return 3;
    return s.status === 'ok' ? 5 : 4;
  }
  const sort = (list) => [...list].sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)));

  function state(s) {
    if (s.checking) return UI.pill('info', 'Checking...');
    if (s.status === 'never') return UI.pill('off', 'Not checked yet');
    if (s.status === 'error') return `${UI.pill('bad', 'Check failed')}${why(e(s.error))}`;
    if (s.status === 'unsupported') return `${UI.pill('off', 'Not supported')}${why(e(s.error))}`;
    const main = s.security ? UI.pill('bad', 'Security updates') : s.pending ? UI.pill('warn', 'Updates') : s.refreshError ? UI.pill('warn', 'Old package lists') : UI.pill('ok', 'Up to date');
    return main + (s.refreshError ? why(`Counted from old package lists: ${e(s.refreshError)}`) : '') + (s.release ? sub(`Release ${e(s.release)} is available`) : '');
  }

  /** The cells of one server's row. */
  function cells(s) {
    const id = `data-id="${e(s.id)}"`;
    if (s.status === 'locked') return [`<b>${e(s.name)}</b>`, `${UI.pill('off', 'Locked')}${why('Needs its access password in this session')}`, dash, dash, dash, dash, UI.btn('Open server', `data-osu="open" ${id}`)];
    const known = s.status === 'ok';
    const notes = [s.docker ? `${s.docker} of Docker` : '', (s.held || []).length ? `<span title="${e(s.held.join(', '))}">${s.held.length} held</span>` : ''].filter(Boolean);
    return [
      `<b>${e(s.name)}</b>${s.os ? sub(e(s.os)) : ''}`,
      state(s),
      known ? `<b>${s.pending}</b>${notes.length ? sub(notes.join(', ')) : ''}` : dash,
      !known ? dash : s.security == null ? '<span class="ui-sub" title="This system does not say which updates are security updates">unknown</span>' : s.security ? `<b style="color:var(--danger)">${s.security}</b>` : '0',
      !known ? dash : s.reboot ? `${UI.pill('warn', 'Reboot needed')}${(s.rebootWhy || []).length ? why(e(s.rebootWhy.slice(0, 4).join(', '))) : ''}` : '<span class="ui-sub">no</span>',
      s.checkedAt ? `${ago(s.checkedAt)}${s.status === 'error' ? sub(s.okAt ? `last good check ${ago(s.okAt)}` : 'never succeeded') : ''}` : dash,
      `${known && s.pending ? UI.btn('Packages...', `data-osu="packages" ${id}`) : ''} ${UI.btn('Check', `data-osu="check" ${id} ${s.checking ? 'disabled' : ''}`)}`,
    ];
  }

  /** The line above the table: only what there is to say. */
  function summary(list) {
    const ok = list.filter(s => s.status === 'ok'), n = (f, l = ok) => l.filter(f).length;
    const upd = n(s => s.pending), sec = n(s => s.security), rb = n(s => s.reboot), bad = n(s => s.status === 'error', list);
    const out = [upd ? `<b>${plural(upd, 'server')} with updates</b>` : '', sec ? `${sec} with security updates` : '', rb ? `${rb} ${rb === 1 ? 'needs' : 'need'} a reboot` : '', bad ? `${bad} could not be checked` : ''].filter(Boolean);
    return out.length ? out : [ok.length ? 'No updates found on the servers that were checked' : 'No server was checked yet'];
  }

  /** The packages of one server: security first, then Docker's own, then by name. */
  function packagesHtml(list) {
    const w = (p) => (p.security ? 0 : p.docker ? 1 : 2);
    return UI.table([{ label: 'Package' }, { label: 'Version' }],
      [...list].sort((a, b) => w(a) - w(b) || a.name.localeCompare(b.name)).map(p => ({ cells: [
        `<span class="td-mono text-sm">${e(p.name)}</span>${p.security ? ` ${UI.pill('bad', 'security')}` : ''}${p.docker ? ` <span title="Updating it can restart Docker, and with it the containers">${UI.pill('warn', 'Docker')}</span>` : ''}`,
        `<span class="td-mono text-xs" style="white-space:normal;overflow-wrap:anywhere">${p.from ? `${e(p.from)} → ` : 'new: '}${e(p.to)}</span>`,
      ] })), { empty: 'No updates.', minWidth: 0 });
  }

  return { COLUMNS, sort, cells, summary, packagesHtml };
})();

async function renderOsUpdatesInto(el) {
  el.innerHTML = '<div class="skeleton" style="height:160px;width:100%"></div>';
  const page = document.createElement('div'); // a poll that comes back after the user left finds its page gone and stops
  let data, timer = null;
  const load = async () => { data = await API.get('/os-updates'); };
  try { await load(); } catch (err) { el.innerHTML = UI.errorState(err, { title: 'The updates of your servers could not be read' }); return; }
  el.replaceChildren(page);

  const again = () => {
    clearTimeout(timer);
    if (data.servers.some(s => s.checking)) timer = setTimeout(async () => {
      if (!page.isConnected) return;
      try { await load(); } catch (err) { showToast(err.message, 'error'); return; }
      if (page.isConnected) draw();
    }, 2000);
  };
  const check = async (serverIds) => {
    try {
      const r = await API.post('/os-updates/check', serverIds ? { serverIds } : {});
      if (r.locked.length) showToast(`${r.locked.length} locked server${r.locked.length === 1 ? ' was' : 's were'} left out - open it and type its access password`, 'info', 8000);
      await load(); draw();
    } catch (err) { showToast(err.message, 'error'); }
  };
  const openPackages = async (s) => {
    try {
      const r = await API.get(`/os-updates/${encodeURIComponent(s.id)}/packages`);
      showModal(`Updates for ${escapeHtml(s.name)}`, `<div style="max-height:60vh;overflow:auto">${OsUpdates.packagesHtml(r.packages)}</div>`, [
        ...(s.id === 'local' ? [] : [{ label: 'Install them in Setup...', onClick: () => Router.navigate('server-console', { id: s.id, tab: 'setup' }) }]), { label: 'Close' }]);
    } catch (err) { showToast(err.message, 'error'); }
  };
  function draw() {
    const list = OsUpdates.sort(data.servers), busy = list.some(s => s.checking);
    page.innerHTML = `<div class="ui-page">
      ${UI.header('', 'What every server can update: its packages, how many are security updates, and whether it waits for a reboot. A check brings the package lists up to date and installs nothing.',
        UI.btn(busy ? 'Checking...' : 'Check all', `data-osu-all ${busy ? 'disabled' : ''}`, 'btn-primary'))}
      ${list.length ? `${UI.statusLine(OsUpdates.summary(list))}
      ${UI.table(OsUpdates.COLUMNS, list.map(s => ({ cells: OsUpdates.cells(s) })), { minWidth: 860 })}
      <label class="text-sm" style="display:flex;gap:6px;align-items:center;margin-top:10px"><input type="checkbox" data-osu-daily ${data.daily ? 'checked' : ''}> Check once a day, and send a message when there is something new (Settings > Notifications)</label>`
        : '<div class="text-sm text-muted">No servers yet - add one under Servers.</div>'}</div>`;
    page.querySelector('[data-osu-all]').onclick = () => check();
    page.querySelector('[data-osu-daily]')?.addEventListener('change', async (ev) => {
      const on = ev.target.checked;
      try { await API.put('/os-updates/settings', { daily: on }); data.daily = on; showToast(on ? 'Checked once a day' : 'No daily check'); }
      catch (err) { ev.target.checked = !on; showToast(err.message, 'error'); }
    });
    page.querySelectorAll('[data-osu]').forEach(b => b.addEventListener('click', () => {
      const s = data.servers.find(x => x.id === b.dataset.id);
      if (b.dataset.osu === 'packages') openPackages(s);
      else if (b.dataset.osu === 'check') check([s.id]);
      else Router.navigate('server-console', { id: s.id });
    }));
    again();
  }
  draw();
}
