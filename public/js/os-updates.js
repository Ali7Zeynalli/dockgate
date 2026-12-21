// Servers > Updates: what every server can update, in one list. API: /api/os-updates (server/os-updates.js), which checks
// once a day and on demand. Installing them and the report of it: os-update-run.js.
const OsUpdates = (() => {
  const e = (s) => escapeHtml(String(s == null ? '' : s));
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const sub = (html) => `<div class="ui-sub">${html}</div>`;
  const why = (html) => `<div class="ui-sub" style="white-space:normal;overflow-wrap:anywhere;max-width:280px">${html}</div>`; // a reason is read whole
  const ago = (ms) => e(timeAgo(Math.floor(ms / 1000))); // timeAgo reads a number as seconds
  const dash = '<span class="ui-sub">-</span>';
  const COLUMNS = [{ label: '', width: '28px' }, { label: 'Server' }, { label: 'State' }, { label: 'Updates' }, { label: 'Security' }, { label: 'Reboot' }, { label: 'Last check' }, { label: '', align: 'right' }];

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
    if (s.status === 'locked') return ['', `<b>${e(s.name)}</b>`, `${UI.pill('off', 'Locked')}${why('Needs its access password in this session')}`, dash, dash, dash, dash, UI.btn('Unlock...', `data-osu="unlock" ${id}`)];
    const known = s.status === 'ok';
    const notes = [s.docker ? `${s.docker} of Docker` : '', (s.held || []).length ? `<span title="${e(s.held.join(', '))}">${s.held.length} held</span>` : ''].filter(Boolean);
    const planned = s.plannedAt ? why(`Reboot planned: ${e(formatTime(new Date(s.plannedAt).toISOString()))} (your time) ${UI.btn('Cancel', `data-osu="cancel-reboot" ${id}`)}`) : '';
    const askReboot = known && s.reboot && !s.plannedAt ? `<div style="margin-top:4px">${UI.btn('Reboot...', `data-osu="reboot" ${id}`)}</div>` : '';
    return [
      known && s.pending ? `<input type="checkbox" data-osu-pick="${e(s.id)}" aria-label="Choose ${e(s.name)}">` : '',
      `<b>${e(s.name)}</b>${s.os ? sub(e(s.os)) : ''}`,
      state(s),
      known ? `<b>${s.pending}</b>${notes.length ? sub(notes.join(', ')) : ''}` : dash,
      !known ? dash : s.security == null ? '<span class="ui-sub" title="This system does not say which updates are security updates">unknown</span>' : s.security ? `<b style="color:var(--danger)">${s.security}</b>` : '0',
      !known ? dash : s.reboot ? `${UI.pill('warn', 'Reboot needed')}${(s.rebootWhy || []).length ? why(e(s.rebootWhy.slice(0, 4).join(', '))) : ''}${askReboot}${planned}` : planned || '<span class="ui-sub">no</span>',
      s.checkedAt ? `${ago(s.checkedAt)}${s.status === 'error' ? sub(s.okAt ? `last good check ${ago(s.okAt)}` : 'never succeeded') : ''}` : dash,
      known && s.pending ? `${UI.btn('Update...', `data-osu="update" ${id}`, 'btn-primary')} ${UI.btn('Packages...', `data-osu="packages" ${id}`)}` : `${UI.btn('Check', `data-osu="check" ${id} ${s.checking ? 'disabled' : ''}`)}`,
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

  /** The access passwords of locked servers: one field each, as every server has its own. */
  const unlockHtml = (servers) => `<p class="text-sm" style="margin:0 0 10px">Type the <b>access password</b> of ${servers.length === 1 ? 'this server' : 'each server; one left empty stays locked'}. It counts for this login only, for 12 hours at most.</p>
    ${servers.map(s => `<label class="ui-field"><span class="ui-label">${e(s.name)}</span><input class="input" type="password" autocomplete="off" data-unlock="${e(s.id)}" style="width:100%"><span class="text-sm" data-unlock-error="${e(s.id)}" style="color:var(--danger)" role="alert"></span></label>`).join('')}`;
  /** Unlock the servers whose password was typed: { id: password } -> { done: [id], wrong: [{ id, error }] } */
  async function unlock(servers, typed) {
    const done = [], wrong = [];
    for (const s of servers) if (typed[s.id]) {
      try { await API.post(`/servers/${encodeURIComponent(s.id)}/unlock`, { accessPassword: typed[s.id] }); done.push(s.id); }
      catch (err) { wrong.push({ id: s.id, error: err.message }); }
    }
    return { done, wrong };
  }
  /** The dialog; `changed` is called when at least one server was unlocked. A wrong password keeps it open. */
  function openUnlock(servers, changed) {
    const open = new Set();
    UI.dialog({
      title: servers.length === 1 ? `Unlock ${e(servers[0].name)}` : `Unlock ${servers.length} servers`, saveLabel: 'Unlock', context: false, body: unlockHtml(servers),
      onOpen: (ov) => {
        const fields = [...ov.querySelectorAll('[data-unlock]')]; setTimeout(() => fields[0].focus(), 50);
        for (const f of fields) f.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); ov.querySelector('.btn-primary')?.click(); } });
      },
      onSave: async (ov) => {
        const field = (id) => [...ov.querySelectorAll('[data-unlock]')].find(f => f.dataset.unlock === id), said = (id) => [...ov.querySelectorAll('[data-unlock-error]')].find(x => x.dataset.unlockError === id);
        const left = servers.filter(s => !open.has(s.id)), typed = Object.fromEntries(left.map(s => [s.id, field(s.id).value]));
        if (!left.some(s => typed[s.id])) throw new Error('Type the access password first');
        const r = await unlock(left, typed);
        for (const s of left) said(s.id).textContent = (r.wrong.find(w => w.id === s.id) || {}).error || '';
        for (const id of r.done) { open.add(id); field(id).disabled = true; }
        if (r.done.length) await changed();
        if (r.wrong.length) throw new Error(`${plural(r.wrong.length, 'server')} still locked`);
      },
    });
  }

  return { COLUMNS, sort, cells, summary, packagesHtml, unlockHtml, unlock, openUnlock };
})();

async function renderOsUpdatesInto(el) {
  el.innerHTML = '<div class="skeleton" style="height:160px;width:100%"></div>';
  const page = document.createElement('div'); // a poll that comes back after the user left finds its page gone and stops
  const picked = new Set();
  let data, timer = null;
  const load = async () => { data = await API.get('/os-updates'); };
  try { await load(); } catch (err) { el.innerHTML = UI.errorState(err, { title: 'The updates of your servers could not be read' }); return; }
  el.replaceChildren(page);

  let lost = false;
  const again = () => {
    clearTimeout(timer);
    if (data.run || data.servers.some(s => s.checking)) timer = setTimeout(async () => {
      if (!page.isConnected) return;
      const was = data.run;
      try { await load(); lost = false; }
      catch (err) { // an update of DockGate's own machine can restart DockGate: keep asking
        if (!lost) showToast(`No answer from DockGate, trying again: ${err.message}`, 'info', 6000);
        lost = true; again(); return;
      }
      if (!page.isConnected) return;
      draw();
      if (was && !data.run) OsUpdateRun.openReport(was.id);
    }, 2000);
  };
  const reload = async () => { await load(); draw(); };
  const check = async (serverIds) => {
    try {
      const r = await API.post('/os-updates/check', serverIds ? { serverIds } : {});
      if (r.locked.length) showToast(`${r.locked.length} locked server${r.locked.length === 1 ? ' was' : 's were'} left out - unlock ${r.locked.length === 1 ? 'it' : 'them'} in the list`, 'info', 8000);
      await reload();
    } catch (err) { showToast(err.message, 'error'); }
  };
  const update = (servers) => OsUpdateRun.openUpdate(servers, async () => { picked.clear(); await reload(); });
  const openPackages = async (s) => {
    try {
      const r = await API.get(`/os-updates/${encodeURIComponent(s.id)}/packages`);
      showModal(`Updates for ${escapeHtml(s.name)}`, `<div style="max-height:60vh;overflow:auto">${OsUpdates.packagesHtml(r.packages)}</div>`, [{ label: 'Close' }, { label: 'Update...', className: 'btn btn-primary', onClick: () => setTimeout(() => update([s]), 0) }]);
    } catch (err) { showToast(err.message, 'error'); }
  };
  const actions = {
    packages: openPackages, update: (s) => update([s]), check: (s) => check([s.id]), unlock: (s) => OsUpdates.openUnlock([s], reload),
    reboot: (s) => OsUpdateRun.openReboot(s, reload),
    'cancel-reboot': async (s) => { try { await API.post(`/os-updates/planned/${encodeURIComponent(s.id)}/cancel`, {}); showToast('The planned reboot was cancelled'); await reload(); } catch (err) { showToast(err.message, 'error'); } },
  };
  function draw() {
    const list = OsUpdates.sort(data.servers), busy = list.some(s => s.checking), can = list.filter(s => s.status === 'ok' && s.pending), locked = list.filter(s => s.status === 'locked');
    for (const id of [...picked]) if (!can.some(s => s.id === id)) picked.delete(id);
    page.innerHTML = `<div class="ui-page">
      ${UI.header('', 'What every server can update: its packages, how many are security updates, and whether it waits for a reboot. A check installs nothing; an update installs what you choose, and reboots only if you say so.',
        `${locked.length > 1 ? `${UI.btn(`Unlock ${locked.length} servers...`, 'data-osu-unlock')} ` : ''}${UI.btn('History...', 'data-osu-history')} ${UI.btn(busy ? 'Checking...' : 'Check all', `data-osu-all ${busy ? 'disabled' : ''}`)} ${UI.btn('Update selected...', 'data-osu-update', 'btn-primary')}`)}
      ${data.run ? `<div data-osu-run>${OsUpdateRun.liveHtml(data.run)}</div>` : ''}
      ${list.length ? `${UI.statusLine(OsUpdates.summary(list))}
      ${UI.table(OsUpdates.COLUMNS, list.map(s => ({ cells: OsUpdates.cells(s) })), { minWidth: 860 })}
      <label class="text-sm" style="display:flex;gap:6px;align-items:center;margin-top:10px"><input type="checkbox" data-osu-daily ${data.daily ? 'checked' : ''}> Check once a day, and send a message when there is something new (Settings > Notifications)</label>`
        : '<div class="text-sm text-muted">No servers yet - add one under Servers.</div>'}</div>`;
    const go = page.querySelector('[data-osu-update]');
    const count = () => { go.disabled = !picked.size || !!data.run; go.textContent = picked.size ? `Update ${picked.size} server${picked.size === 1 ? '' : 's'}...` : 'Update selected...'; };
    page.querySelectorAll('[data-osu-pick]').forEach(c => { c.checked = picked.has(c.dataset.osuPick); c.onchange = () => { if (c.checked) picked.add(c.dataset.osuPick); else picked.delete(c.dataset.osuPick); count(); }; });
    count();
    go.onclick = () => update(list.filter(s => picked.has(s.id)));
    page.querySelector('[data-osu-unlock]')?.addEventListener('click', () => OsUpdates.openUnlock(locked, reload));
    page.querySelector('[data-osu-history]').onclick = () => OsUpdateRun.openHistory();
    page.querySelector('[data-osu-all]').onclick = () => check();
    if (data.run) { OsUpdateRun.bind(page.querySelector('[data-osu-run]'), data.run, reload); page.querySelectorAll('[data-osu=update],[data-osu=reboot]').forEach(b => { b.disabled = true; b.title = 'An update is running'; }); }
    page.querySelector('[data-osu-daily]')?.addEventListener('change', async (ev) => {
      const on = ev.target.checked;
      try { await API.put('/os-updates/settings', { daily: on }); data.daily = on; showToast(on ? 'Checked once a day' : 'No daily check'); }
      catch (err) { ev.target.checked = !on; showToast(err.message, 'error'); }
    });
    page.querySelectorAll('[data-osu]').forEach(b => b.addEventListener('click', () => actions[b.dataset.osu](data.servers.find(x => x.id === b.dataset.id))));
    again();
  }
  draw();
}
