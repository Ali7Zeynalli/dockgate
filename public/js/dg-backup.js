// DockGate's own backup: the Settings > Backup page (export, import, restore) and "Restore from a backup" on the
// first-run screen. The server side is server/dg-backup*.js, server/dg-merge.js and server/automation-hold.js.
const DgBackup = (() => {
  const esc = (s) => escapeHtml(String(s == null ? '' : s));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const WORDS = { servers: ['server'], projects: ['project'], sshKeys: ['SSH key'], registries: ['registry login'], schedules: ['schedule'], recipes: ['deploy recipe'], uptime: ['uptime check'], scripts: ['script'] };
  const KINDS = { schedule: 'Schedule', recipe: 'Deploy recipe', project: 'Project', cert: 'Certificate renewal', autoscale: 'Swarm autoscaling' };
  const field = (id, label, type, auto, hint = '') => `<div class="input-group"><label for="${id}">${label}</label><input class="input" id="${id}" type="${type}" autocomplete="${auto}" style="width:100%">${hint ? `<div class="text-xs text-muted" style="margin-top:4px">${hint}</div>` : ''}</div>`;
  const note = (tone, html) => `<div class="insight-card ${tone}" style="margin-top:10px"><div>${html}</div></div>`;
  const fileField = (id) => `<div class="input-group"><label for="${id}">Backup file (.dgbackup)</label><input class="input" id="${id}" type="file" accept=".dgbackup" style="width:100%"></div>`;
  const INSIDE = 'The whole data folder of DockGate: servers with their login keys and passwords, projects and their Git access, webhooks, SSH keys, registry logins, schedules, deploy recipes, uptime checks, scripts and settings, the master key, and the old copies in data/backups.';
  const NOT_INSIDE = "Not in it: your apps' data (Docker volumes, databases) and the project folders on your servers (for example /opt/stacks). Back those up on their server.";

  const PARTS = { 'db.sqlite': ['Database', 'servers, keys, settings, history'], 'ssh-keys': ['ssh-keys', 'login keys of your servers (.pem)'], compose: ['compose', 'records and files of projects'], 'git-connect.json': ['git-connect.json', 'folders connected to Git'],
    'compose-overrides': ['compose-overrides', 'scaling of projects'], 'swarm-backups': ['swarm-backups', 'Swarm backups'], 'git-connect-backups': ['git-connect-backups', 'copies made by Connect to Git'], 'git-deploy-keys': ['git-deploy-keys', 'keys of Git access'],
    backups: ['data/backups', 'old copies and PostgreSQL backups'], other: ['Other files', 'everything else in the data folder'] };

  // ---------------------------------------------------------------- talking to the server
  /** Send a file as the raw body; onProgress(0..100). */
  function upload(path, file, { headers = {}, onProgress = () => {} } = {}) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `/api${path}`);
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)); };
      x.onerror = () => reject(new Error('The upload was cut: the connection to DockGate ended'));
      x.onload = () => {
        let d; try { d = JSON.parse(x.responseText); } catch (e) { d = { error: x.status === 413 ? 'The proxy in front of DockGate refuses a file of this size' : `DockGate answered ${x.status}` }; }
        if (x.status === 200) resolve(d); else reject(new Error(d.error || `DockGate answered ${x.status}`));
      };
      x.send(file);
    });
  }
  /** Wait for a job; onStep(text) while it runs. Resolves its result. */
  async function wait(base, started, onStep = () => {}) {
    for (let misses = 0; ;) {
      let s;
      try { s = await API.get(`${base}/job/${started.job}`); misses = 0; }
      catch (e) { if (e.status || ++misses > 10) throw e; } // a short break of the connection is no failure
      if (s && s.status === 'done') return s.result;
      if (s && s.status === 'error') throw new Error(s.error);
      if (s && s.step) onStep(s.step);
      await new Promise(r => setTimeout(r, 600));
    }
  }
  /** After a restore: wait until the restarted DockGate answers, then load the page again. */
  async function waitForRestart(bootBefore, say) {
    say('DockGate is starting again...');
    const until = Date.now() + 120000;
    while (Date.now() < until) {
      await new Promise(r => setTimeout(r, 1500));
      try { const s = await API.get('/auth/status'); if (s.boot !== bootBefore) { location.reload(); return; } } catch (e) { /* it is restarting: asked again */ }
    }
    say('DockGate did not come back within two minutes. Restart its container, then reload this page.');
  }

  // ---------------------------------------------------------------- the import list
  const pick = (kind, key, take, label) => `<label class="flex gap-1" style="align-items:center"><input type="checkbox" data-pick="${kind}" data-key="${esc(key)}" value="skip" ${take ? 'checked' : ''} aria-label="${esc(label)}"> Bring in</label>`;
  const choose = (kind, key, take, label) => `<select class="select" data-pick="${kind}" data-key="${esc(key)}" aria-label="${esc(label)}"><option value="">Keep mine</option><option value="backup" ${take ? 'selected' : ''}>Take the backup's</option></select>`;
  const serverRow = (s) => ({ cells: [`<b>${esc(s.name)}</b><div class="ui-sub">${esc(s.address)}</div>`,
    s.state === 'same' ? `${UI.pill('off', 'Same')} <span class="ui-sub">here already as ${esc(s.hereName || s.hereId)}</span>`
      : s.state === 'conflict' ? `${UI.pill('info', 'New')} <span class="ui-sub">its ID "${esc(s.id)}" is another server here: ${s.take ? `added as ${esc(s.newId)}` : 'left out'}</span>` : UI.pill('info', 'New'),
    s.state === 'same' ? '' : pick('servers', s.id, s.take, `Bring in server ${s.name}`)] });
  const projectRow = (p) => {
    const name = `<b>${esc(p.name)}</b><div class="ui-sub">${esc(p.server)}${p.folder ? `: ${esc(p.folder)}` : ''}</div>`;
    if (p.state === 'out') return { cells: [name, `${UI.pill('off', 'Left out')} <span class="ui-sub">${esc(p.why)}</span>`, ''] };
    if (p.state === 'same') return { cells: [name, `${UI.pill('off', 'Same')} <span class="ui-sub">here already</span>`, ''] };
    if (p.state === 'new') return { cells: [name, UI.pill('info', 'New'), pick('projects', p.name, p.take, `Bring in project ${p.name}`)] };
    return { cells: [name, `${UI.pill('warn', 'Conflict')} <span class="ui-sub">the name is used here: ${esc(p.here.server)}: ${esc(p.here.folder)}${p.canReplace ? '' : '. Yours stays: its containers use the files in that folder'}</span>`,
      p.canReplace ? choose('projects', p.name, p.take, `Project ${p.name}: which one`) : ''] };
  };
  const registryRow = (r) => ({ cells: [`<b>${esc(r.address)}</b><div class="ui-sub">${esc(r.username)}</div>`,
    r.state === 'same' ? UI.pill('off', 'Same') : r.state === 'new' ? UI.pill('info', 'New') : `${UI.pill('warn', 'Conflict')} <span class="ui-sub">${r.hereUsername === r.username ? 'another password is saved here' : `here: ${esc(r.hereUsername)}`}</span>`,
    r.state === 'conflict' ? choose('registries', r.address, r.take, `Registry ${r.address}: which login`) : ''] });
  function restLine(kind, title, list, after = '') {
    if (!list.length) return '';
    const n = (s) => list.filter(x => x.state === s).length, names = list.map(x => `${x.name || x.label}${x.state === 'out' ? ' (left out)' : x.state === 'same' ? ' (here already)' : ''}`).join(', ');
    const parts = [n('new') ? `${n('new')} new` : '', n('same') ? `${n('same')} here already` : '', n('out') ? `${n('out')} left out with ${n('out') === 1 ? 'its server' : 'their servers'}` : ''].filter(Boolean);
    return `<div class="ui-set"><div class="ui-set-l"><b>${title}</b><span>${esc(names)}</span></div><div class="ui-set-v">${parts.join(', ')}${n('new') && after ? `<div class="ui-sub">${after}</div>` : ''}</div></div>`;
  }
  function planHtml(p) {
    const cols = [{ label: 'Name' }, { label: 'In this DockGate' }, { label: '', align: 'right' }];
    const part = (title, rows, opt) => (rows.length ? `<div class="ui-ph"><div class="ui-ph-text"><div class="ui-ph-title">${title}</div></div></div>${UI.table(cols, rows, { minWidth: 520, ...opt })}` : '');
    const rest = restLine('sshKeys', 'SSH keys', p.sshKeys) + restLine('schedules', 'Schedules', p.schedules, 'come in turned off') + restLine('recipes', 'Deploy recipes', p.recipes, 'automatic start turned off')
      + restLine('uptime', 'Uptime checks', p.uptime) + restLine('scripts', 'Scripts', p.scripts);
    return `<div class="dgb-lists">${part('Servers', p.servers.map(serverRow)) + part('Projects', p.projects.map(projectRow)) + part('Registry logins', p.registries.map(registryRow))}${rest ? `<div class="ui-settings" style="margin-top:12px">${rest}</div>` : ''}</div>`
      + '<p class="text-xs text-muted" style="margin-top:10px">Your admin password, general settings (time zone, email, Telegram), logs and measurements stay as they are here. Old copies in the file (data/backups) are not brought in: they come back with Restore.</p>';
  }
  /** What a control of the list means for the server: null = the default. */
  const choiceOf = (el) => ({ value: el.type === 'checkbox' ? (el.checked ? null : el.value) : el.value || null });
  const takes = (p) => Object.keys(WORDS).reduce((n, k) => n + (p[k] || []).filter(x => x.take).length, 0);

  function resultHtml(r) {
    const parts = Object.entries(r.added).filter(([k, n]) => n && WORDS[k]).map(([k, n]) => plural(n, WORDS[k][0]));
    const url = (w) => `${location.origin}${w.path}`;
    return `<div class="dgb-lists"><p>${parts.length ? `<b>Added:</b> ${parts.join(', ')}.` : 'Nothing new: everything in the backup is here already.'}</p>`
      + (parts.length ? '<p class="text-sm text-muted">What starts by itself (schedules, recipes, webhooks) is turned off until you turn it on under <b>Waiting</b> on this page.</p>' : '')
      + (r.webhooks.length ? `<div class="ui-ph"><div class="ui-ph-text"><div class="ui-ph-title">Change these webhook addresses</div><div class="ui-ph-desc">GitHub, GitLab or your CI still call the other DockGate. The secrets stay the same.</div></div></div>${UI.table([{ label: 'For' }, { label: 'New address' }], r.webhooks.map(w => ({ cells: [`<b>${esc(w.name)}</b><div class="ui-sub">${w.kind === 'recipe' ? 'deploy recipe' : esc(w.repo || 'project')}</div>`, `<span class="td-mono" style="user-select:all;word-break:break-all">${esc(url(w))}</span>`] })), { minWidth: 480 })}` : '')
      + (r.warnings && r.warnings.length ? note('warning', `<b>Check these</b><ul style="margin:6px 0 0;padding-left:18px">${r.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`) : '')
      + (r.unreadable ? note('warning', `${plural(r.unreadable, 'saved secret')} could not be read in the backup (they were unreadable on the other DockGate too): set them again.`) : '')
      + (r.replaced ? note('info', `The folders that were replaced are kept in <span class="td-mono">${esc(r.replaced)}</span>.`) : '')
      + (r.saved ? `<p class="text-xs text-muted" style="margin-top:10px">To take this back: the copy made before, ${esc(r.saved)}, is on this page. It opens with the password of this backup.</p>` : '') + '</div>';
  }
  /** What an export put into the file: each part of the data folder, the total, and what is not in it. */
  function contentsHtml(r) {
    const sum = (k) => r.contents.reduce((n, c) => n + c[k], 0), cell = (a, b = '') => `<b>${esc(a)}</b>${b ? `<div class="ui-sub">${esc(b)}</div>` : ''}`;
    const rows = r.contents.map(c => ({ cells: [cell(...(PARTS[c.name] || [c.name])), String(c.files), formatBytes(c.bytes)] }));
    rows.push({ cells: [cell('Master key', 'inside the locked file'), '', ''] }, { cells: [cell('Total'), String(sum('files')), formatBytes(sum('bytes'))] });
    const list = (items) => `<ul style="margin:6px 0 0;padding-left:18px">${items.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
    return `<div class="dgb-lists"><p class="text-sm text-muted" style="margin-bottom:10px">${esc(r.name)}: ${formatBytes(r.size)}, compressed and locked with your password.</p>
      ${UI.table([{ label: 'In the file' }, { label: 'Files', align: 'right' }, { label: 'Size', align: 'right' }], rows, { minWidth: 360 })}
      ${r.warnings.length ? note('warning', `<b>Could not be copied, or needs a look</b>${list(r.warnings)}`) : ''}
      ${note('info', `<b>Not in the file</b>${list([...r.left, "Your apps' data (Docker volumes, databases) and the project folders on your servers"])}`)}</div>`;
  }
  const summaryHtml = (s) => `<div class="ui-settings">
      <div class="ui-set"><div class="ui-set-l"><b>Made</b></div><div class="ui-set-v">${esc(formatTime(s.createdAt))}, DockGate ${esc(s.version)}</div></div>
      <div class="ui-set"><div class="ui-set-l"><b>Servers</b><span>${esc(s.servers.map(x => x.name).join(', ') || 'none')}</span></div><div class="ui-set-v">${s.servers.length}</div></div>
      <div class="ui-set"><div class="ui-set-l"><b>Projects</b><span>${esc(s.projects.join(', ') || 'none')}</span></div><div class="ui-set-v">${s.projects.length}</div></div>
      <div class="ui-set"><div class="ui-set-l"><b>Also</b></div><div class="ui-set-v">${[plural(s.counts.sshKeys, 'SSH key'), plural(s.counts.registries, 'registry login'), plural(s.counts.schedules, 'schedule'), plural(s.counts.recipes, 'deploy recipe'), plural(s.counts.uptime, 'uptime check'), ...(s.counts.oldCopies ? [plural(s.counts.oldCopies, 'old copy', 'old copies')] : []), plural(s.counts.scripts, 'script')].join(', ')}</div></div>
    </div>`;

  // ---------------------------------------------------------------- dialogs
  const progress = (ov, text) => { let p = ov.querySelector('[data-dgb-step]'); if (!p) { p = document.createElement('div'); p.dataset.dgbStep = '1'; p.className = 'text-sm text-muted'; p.setAttribute('role', 'status'); p.style.marginTop = '10px'; ov.querySelector('.ui-dlg').appendChild(p); } p.textContent = text; };
  const val = (ov, sel) => ov.querySelector(sel).value;

  function exportDialog(min) {
    let made = false;
    const d = UI.dialog({ title: 'Export DockGate', saveLabel: 'Export', context: false,
      body: `<p class="text-sm text-muted">${INSIDE}</p><p class="text-sm text-muted">${NOT_INSIDE}</p>
        ${field('dgb-pw', 'Password for the file', 'password', 'new-password', `At least ${min} characters. Keep it safe: without it nobody can open the file, not even you.`)}
        ${field('dgb-pw2', 'The same password again', 'password', 'new-password')}
        ${field('dgb-admin', 'Your DockGate password', 'password', 'current-password', 'The file holds the login keys of your servers, so DockGate asks again.')}
        <label class="flex gap-1" style="align-items:center;margin-top:8px"><input type="checkbox" id="dgb-history" checked> With logs and measurements (activity, graphs, run logs)</label>
        <label class="flex gap-1" style="align-items:center;margin-top:8px"><input type="checkbox" id="dgb-backups" checked> <span>With the old copies in data/backups<span id="dgb-backups-size"></span></span></label>`,
      onSave: async (ov) => {
        if (made) return true;
        const pw = val(ov, '#dgb-pw');
        if (pw.length < min) throw new Error(`The password for the file needs at least ${min} characters.`);
        if (pw !== val(ov, '#dgb-pw2')) throw new Error('The two passwords are different.');
        if (!val(ov, '#dgb-admin')) throw new Error('Enter your DockGate password.');
        progress(ov, 'Making the file...');
        let r;
        try { r = await wait('/dg-backup', await API.post('/dg-backup/export', { password: pw, adminPassword: val(ov, '#dgb-admin'), history: ov.querySelector('#dgb-history').checked, backups: ov.querySelector('#dgb-backups').checked })); } catch (e) { progress(ov, ''); throw e; }
        const a = document.createElement('a'); a.href = `/api/dg-backup/export/${r.id}`; a.download = r.name; document.body.appendChild(a); a.click(); a.remove();
        showToast(`${r.name} (${formatBytes(r.size)}) is being downloaded`);
        ov.querySelector('.ui-dlg').innerHTML = contentsHtml(r); made = true;
        d.save.textContent = 'Close'; ov.querySelector('.modal-footer .btn-secondary').style.display = 'none';
        return false;
      } });
    API.get('/dg-backup/old-copies').then((o) => { const el = document.getElementById('dgb-backups-size'); if (el) el.textContent = ` (${plural(o.files, 'file')}, ${formatBytes(o.bytes)})`; })
      .catch((e) => console.warn('[backup] the size of data/backups is not known:', e.message)); // only a hint: the export works without it
  }

  /** File (or a copy kept here) + password -> opened. Returns { id, summary, password }. */
  async function openFile(ov, saved) {
    const f = saved ? null : ov.querySelector('#dgb-file').files[0];
    if (!saved && !f) throw new Error('Choose the backup file.');
    if (!val(ov, '#dgb-open')) throw new Error('Enter the password of the backup.');
    // a wrong password does not send a large file a second time
    if (!ov._dgb || ov._dgb.file !== f) ov._dgb = { file: f, id: (saved ? await API.post('/dg-backup/use-saved', { name: saved }) : await upload('/dg-backup/upload', f, { onProgress: (p) => progress(ov, `Uploading... ${p}%`) })).id };
    progress(ov, 'Opening...');
    try { return { id: ov._dgb.id, summary: await wait('/dg-backup', await API.post('/dg-backup/open', { id: ov._dgb.id, password: val(ov, '#dgb-open') })) }; }
    catch (e) { if (!/Wrong backup password/.test(e.message)) ov._dgb = null; throw e; }
    finally { progress(ov, ''); }
  }

  function importDialog(reload) {
    let step = 'file', id = null, plan = null;
    const choices = { servers: {}, projects: {}, registries: {} };
    const d = UI.dialog({ title: 'Import into this DockGate', saveLabel: 'Next', context: false, wide: true,
      body: `<p class="text-sm text-muted">Adds the servers and projects of another DockGate to this one. You see the list first; nothing is changed before you confirm.</p>${fileField('dgb-file')}${field('dgb-open', 'Password of the backup', 'password', 'off')}`,
      onSave: async (ov) => {
        const body = ov.querySelector('.ui-dlg');
        if (step === 'done') return true;
        if (step === 'file') {
          ({ id } = await openFile(ov));
          plan = await API.post('/dg-backup/plan', { id, choices });
          step = 'plan'; draw(body); return false;
        }
        progress(ov, 'Starting...');
        let r;
        try { r = await wait('/dg-backup', await API.post('/dg-backup/import', { id, choices }), (s) => progress(ov, `${s}...`)); } catch (e) { progress(ov, ''); throw e; }
        step = 'done'; body.innerHTML = resultHtml(r); d.save.textContent = 'Close'; ov.querySelector('.modal-footer .btn-secondary').style.display = 'none';
        reload(); if (typeof refreshServerSwitcher === 'function') refreshServerSwitcher();
        return false;
      } });
    function draw(body) {
      body.innerHTML = planHtml(plan); const n = takes(plan);
      d.save.textContent = n ? `Add ${n} to this DockGate` : 'Nothing to add'; setTimeout(() => { d.save.disabled = !n; }, 0);
      body.querySelectorAll('[data-pick]').forEach(el => el.addEventListener('change', async () => {
        const { value } = choiceOf(el), k = el.dataset.pick;
        if (value) choices[k][el.dataset.key] = value; else delete choices[k][el.dataset.key];
        d.save.disabled = true;
        try { plan = await API.post('/dg-backup/plan', { id, choices }); } catch (e) { showToast(e.message, 'error'); return; }
        const key = el.dataset.key; draw(body); body.querySelector(`[data-pick="${k}"][data-key="${CSS.escape(key)}"]`)?.focus();
      }));
    }
  }

  function restoreDialog(saved = null) {
    let step = 'file', id = null;
    const d = UI.dialog({ title: saved ? 'Go back to this copy' : 'Restore: replace everything', saveLabel: 'Next', context: false, danger: true,
      body: `<p class="text-sm text-muted">Everything in this DockGate is replaced with the backup. To add a backup to what is here, use Import instead.</p>${saved ? `<p class="td-mono text-sm">${esc(saved)}</p>` : fileField('dgb-file')}${field('dgb-open', 'Password of the backup', 'password', 'off', saved ? 'The password of the backup you imported or restored then.' : '')}`,
      onSave: async (ov) => {
        const body = ov.querySelector('.ui-dlg');
        if (step === 'file') {
          const o = await openFile(ov, saved); id = o.id; step = 'confirm';
          body.innerHTML = `${summaryHtml(o.summary)}${UI.explain('All servers, projects, keys and settings here are replaced, and you sign in with the admin password of the backup. DockGate restarts. Your containers keep running.', 'A copy of what is here is made first, with the password of this backup. Schedules and automatic deploys wait until you turn them on.')}
            ${field('dgb-admin', 'Your DockGate password', 'password', 'current-password')}${field('dgb-confirm', 'Type RESTORE to confirm', 'text', 'off')}`;
          d.save.textContent = 'Replace everything'; return false;
        }
        const boot = (await API.get('/auth/status')).boot;
        const started = await API.post('/dg-backup/restore', { id, adminPassword: val(ov, '#dgb-admin'), confirm: val(ov, '#dgb-confirm').trim() });
        ov.querySelector('.modal-footer .btn-secondary').style.display = 'none';
        const r = await wait('/auth/restore', started, (s) => progress(ov, `${s}...`));
        afterRestore(r, boot, (t) => progress(ov, t), () => { d.save.style.display = 'none'; });
        return false;
      } });
  }
  function afterRestore(r, boot, say, done) {
    done();
    if (r.restarting) return waitForRestart(boot, say);
    return say('Restored. DockGate can not restart itself here: restart it by hand, then reload this page and sign in with the admin password of the backup.');
  }

  // ---------------------------------------------------------------- Settings > Backup
  async function renderPage(el) {
    let s;
    try { s = await API.get('/dg-backup'); } catch (e) { el.innerHTML = UI.header('Backup', '') + UI.errorState(e); return; }
    const reload = () => renderPage(el);
    const waiting = s.hold.all || s.hold.items.length;
    el.innerHTML = `
      ${UI.header('Backup', "DockGate's own data in one file, locked with a password. With it you move to a new server, or bring two DockGates together.")}
      ${waiting ? `<div class="insight-card warning" style="margin-bottom:12px"><div><b>${s.hold.all ? 'Everything automatic is turned off' : 'Waiting: turned off after the import'}</b>
        <div class="text-sm">${s.hold.all ? 'This DockGate was restored from a backup. Schedules, deploy recipes, webhooks, scaling and certificate renewal do not run. Turn them on when the old DockGate is stopped, so nothing runs twice.' : 'These came in with a backup. Turn them on when the other DockGate no longer runs them, so nothing runs twice.'}</div></div>
        <div style="margin-left:auto">${UI.primary('Turn all on', 'data-dgb-on="all"')}</div></div>
        ${!s.hold.all ? UI.table([{ label: 'What' }, { label: 'Server' }, { label: '', align: 'right' }], s.hold.items.map(i => ({ cells: [`<b>${esc(i.label)}</b><div class="ui-sub">${KINDS[i.kind]}</div>`, esc(i.serverId === 'local' ? 'Local' : i.server), UI.btn('Turn on', `data-dgb-on="${esc(i.key)}"`)] })), { minWidth: 420 }) : ''}` : ''}
      ${UI.settings([
        { label: 'Export', desc: `The whole data folder of DockGate in one encrypted file. ${NOT_INSIDE}`, value: '', action: UI.btn('Export...', 'id="dgb-export"') },
        { label: 'Import', desc: 'Adds another DockGate\'s servers and projects to this one. You choose from a list; what is here stays.', value: '', action: UI.btn('Import...', 'id="dgb-import"') },
      ])}
      ${s.saved.length ? `${UI.header('Copies made before an import or a restore', 'To go back. DockGate keeps the newest five in data/backups; each opens with the password of the backup that came in then.')}
        ${UI.table([{ label: 'Copy' }, { label: 'Size' }, { label: '', align: 'right' }], s.saved.map(x => ({ cells: [`<b>${esc(formatTime(new Date(x.at).toISOString()))}</b><div class="ui-sub">${/before-import/.test(x.name) ? 'before an import' : 'before a restore'}</div>`, formatBytes(x.size), `${UI.btn('Go back...', `data-dgb-use="${esc(x.name)}"`)} ${UI.btn('Delete', `data-dgb-del="${esc(x.name)}"`, 'btn-danger')}`] })), { minWidth: 420 })}` : ''}
      <div class="ui-ph"><div class="ui-ph-text"><div class="ui-ph-title" style="color:var(--danger)">Danger zone</div></div></div>
      <div style="border:1px solid var(--danger);border-radius:var(--radius-lg);overflow:hidden">
        ${UI.settings([{ label: 'Restore', desc: 'Replaces everything in this DockGate with a backup. On a new, empty DockGate the first screen offers it too.', value: '', action: UI.btn('Restore...', 'id="dgb-restore"', 'btn-danger') }])}
      </div>`;
    el.querySelector('#dgb-export').onclick = () => exportDialog(s.minPassword);
    el.querySelector('#dgb-import').onclick = () => importDialog(reload);
    el.querySelector('#dgb-restore').onclick = () => restoreDialog();
    el.querySelectorAll('[data-dgb-on]').forEach(b => { b.onclick = async () => { b.disabled = true; try { await API.post('/dg-backup/hold/release', { key: b.dataset.dgbOn }); showToast('Turned on'); reload(); } catch (e) { showToast(e.message, 'error'); b.disabled = false; } }; });
    el.querySelectorAll('[data-dgb-use]').forEach(b => { b.onclick = () => restoreDialog(b.dataset.dgbUse); });
    el.querySelectorAll('[data-dgb-del]').forEach(b => { b.onclick = () => showConfirm('Delete this copy', 'You can not go back to it any more.', async () => { try { await API.del(`/dg-backup/saved/${encodeURIComponent(b.dataset.dgbDel)}`); reload(); } catch (e) { showToast(e.message, 'error'); } }, true); });
  }

  // ---------------------------------------------------------------- the first-run screen
  /** "Restore from a backup" inside the sign-in card. back() draws the normal setup screen again. */
  function renderFirstRun(form, { tokenRequired, back }) {
    form.style.width = '440px'; // the summary needs more room than the sign-in fields
    form.innerHTML = `<div style="font-size:18px;font-weight:600">Restore from a backup</div>
      <div style="color:var(--text-muted);font-size:13px;margin:4px 0 14px">Everything from your other DockGate comes back here.</div>
      <div class="ui-dlg" style="text-align:left">${fileField('dgb-file')}${field('dgb-open', 'Password of the backup', 'password', 'off')}${tokenRequired ? field('dgb-token', 'Setup token', 'text', 'off', 'In the DockGate logs: docker logs &lt;container&gt;') : ''}</div>
      <button class="btn btn-primary" type="submit" style="width:100%;margin-top:14px;justify-content:center">Open the backup</button>
      <div id="dgb-err" role="alert" style="color:var(--danger);font-size:12px;margin-top:10px;min-height:14px"></div>
      <button class="btn btn-secondary btn-sm" type="button" id="dgb-back">Back: start empty</button>`;
    const go = form.querySelector('button[type=submit]'), err = form.querySelector('#dgb-err'), say = (t) => progress(form, t);
    let opened = null, sent = null, token = '';
    form.querySelector('#dgb-back').onclick = back;
    form.onsubmit = async (e) => {
      e.preventDefault(); err.textContent = ''; go.disabled = true;
      try {
        if (!opened) {
          const f = val(form, '#dgb-file') && form.querySelector('#dgb-file').files[0]; token = tokenRequired ? val(form, '#dgb-token').trim() : '';
          if (!f) throw new Error('Choose the backup file.');
          if (!val(form, '#dgb-open')) throw new Error('Enter the password of the backup.');
          if (!sent || sent.file !== f) sent = { file: f, id: (await upload('/auth/restore/upload', f, { headers: token ? { 'X-Setup-Token': token } : {}, onProgress: (p) => say(`Uploading... ${p}%`) })).id };
          say('Opening...');
          let sum; try { sum = await wait('/auth/restore', await API.post('/auth/restore/open', { id: sent.id, password: val(form, '#dgb-open'), setupToken: token })); } catch (x) { if (!/Wrong backup password/.test(x.message)) sent = null; throw x; }
          opened = sent.id;
          form.querySelector('.ui-dlg').innerHTML = `${summaryHtml(sum)}<p class="text-xs text-muted" style="margin-top:10px">You then sign in with the admin password of that DockGate. Schedules and automatic deploys wait until you turn them on.</p>`;
          go.textContent = 'Restore'; return;
        }
        const boot = (await API.get('/auth/status')).boot;
        const r = await wait('/auth/restore', await API.post('/auth/restore/apply', { id: opened, setupToken: token }), (s) => say(`${s}...`));
        afterRestore(r, boot, say, () => { go.style.display = 'none'; form.querySelector('#dgb-back').style.display = 'none'; });
      } catch (x) { say(''); err.textContent = x.message; }
      finally { go.disabled = false; }
    };
  }

  return { renderPage, renderFirstRun, planHtml, resultHtml, contentsHtml, choiceOf, takes };
})();
