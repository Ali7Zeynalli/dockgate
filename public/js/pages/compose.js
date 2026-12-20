// Compose Page
Router.register('compose', async (content, params = {}) => {
  // Capture navId to detect stale renders / Köhnə renderləri aşkar etmək üçün navId-ni saxla
  const pageNavId = Router._navId;
  let refreshTimer = null;
  let deployTimer = null;

  // The Compose editor (New Project / Edit YAML) now lives in the shared global openComposeEditor()
  // (public/js/compose-editor.js) so the Templates page can reuse it to deploy stack templates.

  // "New project": pick where the project comes from, then the existing flow for that source opens.
  function openDeployWizard(remote) {
    // [key, title, "when to pick it", available here]
    const opts = [
      ['git', 'From a Git repository', 'The code is on GitHub, GitLab, Bitbucket or your own Git server. DockGate clones it; later a push can deploy it.', true],
      ['folder', 'Upload a folder', 'The project is on your computer: a folder with a compose file (and its Dockerfile). You can connect it to Git later.', true],
      ['adopt', 'Already on the server', remote ? 'The compose folder is on this server already (copied with scp, cloned by hand, running). DockGate takes it over where it is - nothing is copied.' : 'The compose folder is in /opt/stacks on this host already. DockGate takes it over where it is - nothing is copied. (Stacks started elsewhere with docker compose show in the list by themselves.)', true],
      ['editor', 'Write a compose file', 'A small stack you write or paste here: an image or two, ports, volumes.', true],
      ['template', 'App template', '500+ ready-made apps - databases, CMS, monitoring, tools - with their settings filled in.', true],
      ['connect', 'Connect a stack to Git', 'A stack you uploaded as files should now come from a repository. Its folder becomes a Git checkout in place.', true],
    ];
    let choice = 'git';
    const d = UI.dialog({
      title: 'New project', saveLabel: 'Continue', wide: true,
      body: `<p class="text-sm text-muted" style="margin:0 0 10px">Where does the project come from?</p>
        <div class="ui-choice">${opts.map(([k, t, desc, ok]) => `<button type="button" class="ui-choice-opt" data-src="${k}" aria-pressed="${k === choice}"${ok ? '' : ' disabled style="opacity:.55"'}><b>${t}</b><span>${desc}</span></button>`).join('')}</div>`,
      onOpen: (ov) => ov.querySelectorAll('[data-src]:not([disabled])').forEach(b => b.addEventListener('click', () => {
        choice = b.dataset.src;
        ov.querySelectorAll('[data-src]').forEach(x => x.setAttribute('aria-pressed', x === b));
      })),
      onSave: () => {
        setTimeout(() => {
          if (choice === 'editor') openComposeEditor(null);
          else if (choice === 'git') openGitDeploy();
          else if (choice === 'folder') openFolderDeploy();
          else if (choice === 'adopt') openAdoptFromServer();
          else if (choice === 'connect') pickStackToConnect();
          else Router.navigate('deploy', { tab: 'templates' });
        }, 0);
      },
    });
    return d;
  }
  // "Connect a stack to Git": pick one of the stacks that are not a Git checkout, then Connect to Git.
  async function pickStackToConnect() {
    let list = [];
    // kept in DockGate for an SSH server: Connect to Git is refused there (move the files to the server first)
    try { list = (await API.get('/compose')).filter(p => !(p.isGit || p.deploySource === 'git') && !p.onSwarm && (p.workingDir || p.deploySource === 'folder') && !(p.filesLive && p.filesLive.place === 'dockgate' && p.filesLive.remote)); } catch (e) { showToast(e.message, 'error'); return; }
    if (!list.length) { showModal('Connect a stack to Git', '<p class="text-sm">Every stack on this server is a Git checkout already, or there is none yet. Deploy one first (Upload a folder, Write a compose file...).</p>', [{ label: 'Close' }]); return; }
    const m = showModal('Connect a stack to Git', `<p class="text-sm text-muted" style="margin:0 0 8px">Which stack?</p>${list.map(p => `<button type="button" class="ui-choice-opt" data-pick="${escapeHtml(p.name)}" style="width:100%;margin-bottom:6px;text-align:left"><b>${escapeHtml(p.name)}</b><span class="td-mono">${escapeHtml(p.workingDir || '')}</span></button>`).join('')}`, [{ label: 'Cancel' }]);
    m.overlay.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { m.close(); window.GitConnect.open({ project: b.dataset.pick }, { onDone: () => Router.navigate('deploy', { tab: 'compose', project: b.dataset.pick }) }); });
  }

  // Git > Access...: how DockGate reaches the repository of this stack (server/git-access.js).
  // Projects > Git > Git health check...: every Git project of this server - where its Git is, how DockGate gets in, a
  // key that is on another GitHub repository, and whether the repository answers now; a fix next to each problem.
  async function openGitHealth() {
    let working = true;
    const m = showModal('Git health check', '<div data-gh class="text-sm text-muted">Asking every repository (read only - nothing is changed)...</div>', [{ label: 'Close', className: 'btn btn-secondary' }], { label: 'Git health check', keepAlive: () => working });
    const ov = m.overlay, out = ov.querySelector('[data-gh]');
    const modalEl = ov.querySelector('.modal'); if (modalEl) modalEl.style.width = 'min(1000px, 96vw)';
    const run = async () => {
      working = true; out.className = 'text-sm text-muted'; out.textContent = 'Asking every repository (read only - nothing is changed)...';
      let res;
      try { res = await API.get('/compose/git-health'); } catch (e) { working = false; m.setStatus('failed', e.message); out.innerHTML = `<div class="insight-card danger">${escapeHtml(e.message)}</div>`; return; }
      working = false;
      const ps = res.projects || [];
      const bad = ps.filter(p => p.state !== 'ok' || p.reach === 'failed' || p.keyConflict).length;
      m.setStatus('done', bad ? `${bad} project(s) need a look` : 'every project is fine');
      out.className = '';
      if (!ps.length) { out.innerHTML = '<div class="insight-card">No Git project on this server.</div>'; return; }
      const reach = (p) => p.state === 'gone' ? UI.pill('bad', 'folder gone') : p.state === 'error' ? UI.pill('bad', 'error') : p.reach === 'ok' ? UI.pill('ok', 'answers') : UI.pill('bad', 'refused');
      out.innerHTML = `<div class="ui-sub" style="margin-bottom:8px">${bad ? `<b>${bad}</b> of ${ps.length} project(s) need a look.` : `All ${ps.length} project(s) reach their repository.`} Read only: nothing was changed.</div>
        ${UI.table([{ label: 'Project' }, { label: 'Git is' }, { label: 'Access' }, { label: 'Repository' }, { label: 'git pull on the server' }, { label: '', align: 'right' }], ps.map(p => ({ cells: [
          `<b>${escapeHtml(p.project)}</b>`,
          p.where ? `${escapeHtml(p.where.kind === 'dockgate' ? 'In DockGate' : p.where.kind === 'server' ? `On ${p.where.serverName}` : 'This host')}<div class="ui-sub td-mono" style="word-break:break-all">${escapeHtml(p.where.folder || '')}</div>` : '<span class="ui-sub">-</span>',
          p.access ? `${escapeHtml(p.access.label)}${p.keyConflict ? `<div class="ui-sub" style="color:var(--warning)">${escapeHtml(p.keyConflict)}</div>` : ''}` : '<span class="ui-sub">-</span>',
          `${reach(p)}${p.problem ? `<div class="ui-sub" style="white-space:pre-wrap;max-width:360px">${escapeHtml(p.problem.slice(0, 400))}</div>` : ''}`,
          `${window.GitByHand.pill(p.byHand)}${p.byHand && p.byHand.applicable !== false && !p.byHand.works && p.byHand.reason ? `<div class="ui-sub" style="max-width:260px">${escapeHtml(p.byHand.reason.slice(0, 220))}</div>` : ''}${p.byHand && p.byHand.applicable !== false && !p.byHand.works ? `<div style="margin-top:4px">${UI.btn('Git on the server...', `data-gh-byhand="${escapeHtml(p.project)}"`, 'btn-xs')}</div>` : ''}`,
          `${p.state === 'gone' ? UI.btn('Remove from DockGate...', `data-gh-rm="${escapeHtml(p.project)}"`, 'btn-xs btn-danger') : ''}${p.state === 'ok' && (p.reach === 'failed' || p.keyConflict) ? UI.btn('Access...', `data-gh-access="${escapeHtml(p.project)}"`, 'btn-xs') : ''} ${UI.btn('Open', `data-gh-open="${escapeHtml(p.project)}"`, 'btn-xs btn-secondary')}`,
        ] })), { minWidth: 0 })}`;
      out.querySelectorAll('[data-gh-access]').forEach(b => b.onclick = () => openGitAccess(b.dataset.ghAccess, { onSaved: run }));
      out.querySelectorAll('[data-gh-byhand]').forEach(b => b.onclick = () => window.GitByHand.open(b.dataset.ghByhand, { onDone: run }));
      out.querySelectorAll('[data-gh-open]').forEach(b => b.onclick = () => { m.close(); Router.navigate('deploy', { tab: 'compose', project: b.dataset.ghOpen }); });
      out.querySelectorAll('[data-gh-rm]').forEach(b => b.onclick = () => showConfirm('Remove from DockGate', `The folder of <b>${escapeHtml(b.dataset.ghRm)}</b> is not there any more. DockGate's record of it, its saved access token and hold go; a copy is kept in data/backups. Nothing on the server is touched.`, async () => {
        try { const r = await API.post('/compose/stale/remove', { server: res.server, projects: [b.dataset.ghRm] }); showToast(r.removed && r.removed.length ? 'Removed from DockGate' : `Not removed: ${(r.refused && r.refused[0] && r.refused[0].reason) || ''}`, r.removed && r.removed.length ? 'success' : 'error', 8000); run(); }
        catch (e) { showToast(e.message, 'error'); }
      }, true));
    };
    run();
  }

  // Projects > Git > Check for old records...: DockGate's records of this server whose folder is gone (deleted or moved
  // outside DockGate). The server is asked once; ticked records are taken away from DockGate only (a copy is kept).
  async function openStaleRecords() {
    const m = showModal('Old records', '<div data-st class="text-sm text-muted">Asking the server which folders are still there...</div>', [{ label: 'Close', className: 'btn btn-secondary' }]);
    const ov = m.overlay; const out = ov.querySelector('[data-st]');
    const modalEl = ov.querySelector('.modal'); if (modalEl) modalEl.style.width = 'min(820px, 95vw)';
    const go = document.createElement('button'); go.className = 'btn btn-danger'; go.textContent = 'Remove from DockGate'; go.hidden = true;
    ov.querySelector('.modal-footer').appendChild(go);
    const STATE = { gone: ['bad', 'folder gone'], 'gone-running': ['warn', 'folder gone, containers there'], stopped: ['info', 'no containers'] };
    const HINT = { gone: 'can be removed', 'gone-running': 'its containers still run from somewhere - look before removing', stopped: 'its folder is there - start it or Delete it' };
    let res;
    try { res = await API.get('/compose/stale'); } catch (e) { out.innerHTML = `<div class="insight-card danger">${escapeHtml(e.message)}</div>`; return; }
    const recs = res.records || [];
    if (!recs.length) { out.innerHTML = '<div class="insight-card success">Every project of this server has its folder - nothing to clean up.</div>'; return; }
    out.className = '';
    out.innerHTML = `<div class="ui-sub" style="margin-bottom:8px">Projects DockGate keeps a record of on this server that need a look. Only a record whose folder is gone and that has no containers can be removed: DockGate's record, its saved access token and hold go, a copy is kept in data/backups - nothing on the server is touched.</div>
      ${UI.table([{ label: '' }, { label: 'Project' }, { label: 'Folder' }, { label: 'State' }], recs.map(r => ({ cells: [
        r.state === 'gone' ? `<input type="checkbox" data-st-pick="${escapeHtml(r.project)}" aria-label="Remove ${escapeHtml(r.project)}">` : '',
        `<b>${escapeHtml(r.project)}</b>`, `<span class="td-mono" style="word-break:break-all">${escapeHtml(r.folder)}</span>`,
        `${UI.pill(...STATE[r.state])}<div class="ui-sub">${HINT[r.state]}</div>`,
      ] })), { minWidth: 0 })}`;
    const picks = () => [...out.querySelectorAll('[data-st-pick]:checked')].map(c => c.dataset.stPick);
    out.querySelectorAll('[data-st-pick]').forEach(c => c.addEventListener('change', () => { go.hidden = !picks().length; }));
    go.onclick = () => { const names = picks(); if (!names.length) return; showConfirm('Remove from DockGate', `DockGate's records of <b>${names.map(escapeHtml).join(', ')}</b> go (a copy is kept in data/backups). Nothing on the server is touched.`, async () => {
      try {
        const r = await API.post('/compose/stale/remove', { server: res.server, projects: names });
        showToast(`${(r.removed || []).length} removed${(r.refused || []).length ? `, ${r.refused.length} kept: ${r.refused.map(x => `${x.project} (${x.reason})`).join('; ')}` : ''}`, (r.refused || []).length ? 'warning' : 'success', 9000);
        m.close(); render();
      } catch (e) { showToast(e.message, 'error'); }
    }, true); };
  }

  // onSaved: called after Save (the Update from Git window asks the repository again)
  async function openGitAccess(project, { onSaved } = {}) {
    let cur, keys = [];
    try { cur = await API.get(`/compose/${encodeURIComponent(project)}/git-access`); } catch (e) { return showToast(e.message, 'error', 8000); }
    try { keys = await API.get('/ssh-keys'); } catch (e) { /* none */ }
    if (cur.managed && (cur.ownKey || cur.ownToken)) return showModal(`Git access - ${escapeHtml(project)}`, `<p class="text-sm">DockGate cloned this stack and uses the ${cur.ownKey ? 'SSH key' : 'access token'} it was cloned with.</p>`, [{ label: 'Close', className: 'btn btn-secondary' }]);
    const opt = (v, l, d) => `<label class="ui-choice-opt" style="display:flex;gap:8px;align-items:flex-start;margin-bottom:6px"><input type="radio" name="ga-m" value="${v}" ${cur.method === v ? 'checked' : ''}> <span><b>${l}</b><div class="ui-sub">${d}</div></span></label>`;
    UI.dialog({ title: `Git access - ${escapeHtml(project)}`, saveLabel: 'Save', wide: true,
      body: `<div class="ui-sub" style="margin-bottom:8px">Repository <span class="td-mono">${escapeHtml(cur.repoUrl || '-')}</span>${cur.branch ? `, branch <span class="td-mono">${escapeHtml(cur.branch)}</span>` : ''}. Used by Update from Git, Update all, the update badge, the webhook and schedules.</div>
        ${opt('server', "The server's own git setup", "The SSH user's key or credential helper on the server - what you set up there yourself. Works for public repositories.")}
        ${opt('token', 'Access token (HTTPS)', 'A GitHub / GitLab / Bitbucket token with read access to the repository. Stored encrypted in DockGate; never written into the repository.')}
        <div data-ga="token" style="margin:0 0 10px 26px"><input class="input" type="password" id="ga-token" autocomplete="off" placeholder="${cur.hasToken ? '•••••••• saved - type to replace' : 'ghp_... / glpat-...'}"></div>
        ${opt('key', 'SSH key', 'One of Servers > SSH keys. Add its public key to the repository\'s Deploy keys (read access is enough).')}
        <div data-ga="key" style="margin:0 0 10px 26px">${`<select class="select" id="ga-key">${keys.map(k => `<option value="${escapeHtml(k.id)}" ${String(cur.keyId) === String(k.id) ? 'selected' : ''}>${escapeHtml(k.name || k.id)}</option>`).join('')}</select><div class="ui-sub" data-ga-used style="color:var(--warning);margin-top:4px"></div><button type="button" class="btn btn-secondary btn-sm" data-ga-newkey style="margin-top:6px" title="GitHub takes a deploy key into one repository only - DockGate makes one for this repository">New key for this repository</button><div data-ga-newkey-box></div>`}${keys.length ? '' : '<div class="ui-sub">No SSH keys yet - make one for this repository above.</div>'}</div>
        <div style="display:flex;gap:8px;align-items:center">${UI.btn('Test', 'data-ga-test')}<span class="text-sm" id="ga-res"></span></div>`,
      onOpen: (ov) => {
        const sync = () => { const m = (ov.querySelector('input[name=ga-m]:checked') || {}).value; ov.querySelectorAll('[data-ga]').forEach(x => { x.style.display = x.dataset.ga === m ? '' : 'none'; }); };
        ov.querySelectorAll('input[name=ga-m]').forEach(r => r.addEventListener('change', sync)); sync();
        // a key on another GitHub repository: said here, before it is saved
        const used = () => window.GitWindow.keyUsageNote(ov.querySelector('[data-ga-used]'), (ov.querySelector('input[name=ga-m]:checked') || {}).value === 'key' ? (ov.querySelector('#ga-key') || {}).value : '', cur.repoUrl, project);
        ov.querySelector('#ga-key')?.addEventListener('change', used); ov.querySelectorAll('input[name=ga-m]').forEach(r => r.addEventListener('change', used)); used();
        ov.querySelector('[data-ga-newkey]')?.addEventListener('click', async (e) => {
          e.currentTarget.disabled = true;
          await window.GitWindow.newRepoKey(cur.repoUrl, ov.querySelector('#ga-key'), ov.querySelector('[data-ga-newkey-box]'));
          e.currentTarget.disabled = false;
        });
        ov.querySelector('[data-ga-test]').onclick = async () => {
          const res = ov.querySelector('#ga-res'); res.textContent = 'Asking the repository...'; res.style.color = '';
          const m = (ov.querySelector('input[name=ga-m]:checked') || {}).value;
          try {
            const r = await API.post(`/compose/${encodeURIComponent(project)}/git-access/test`, { method: m, token: (ov.querySelector('#ga-token') || {}).value || '', keyId: (ov.querySelector('#ga-key') || {}).value || '' });
            res.style.color = r.ok ? 'var(--success)' : 'var(--danger)'; res.style.whiteSpace = 'pre-wrap';
            res.textContent = r.ok ? `✓ Reachable - ${r.branches} branch(es)` : `✗ ${r.error}`;
          } catch (e) { res.style.color = 'var(--danger)'; res.textContent = e.message; }
        };
      },
      onSave: async (ov) => {
        const m = (ov.querySelector('input[name=ga-m]:checked') || {}).value;
        await API.put(`/compose/${encodeURIComponent(project)}/git-access`, { method: m, token: (ov.querySelector('#ga-token') || {}).value || '', keyId: (ov.querySelector('#ga-key') || {}).value || '' });
        showToast(m === 'server' ? "Saved - the server's own git setup is used" : 'Saved - Git updates use it from now on', 'success');
        if (onSaved) setTimeout(onSaved, 0); // after the dialog has closed
      } });
  }
  // The Update from Git window (git-window.js) offers it when the repository refused or could not be read
  window.GitAccess = { open: openGitAccess };

  /** What Update all updates: a project with several stacks once, under the name with its Git record. */
  const gitTargets = (rows) => ProjectGroups.arrange(rows).flatMap(i => (i.group && i.group.record ? [{ name: i.group.id }] : i.group ? i.stacks : [i.stack])).filter(p => p.isGit === undefined || p.isGit || p.deploySource === 'git');
  // The projects with several stacks of the list as it was read last: id -> { group, stacks } (project-groups.js)
  let groupsNow = new Map(), rowsNow = [];
  const readGroups = (list) => { rowsNow = (list || []).filter(p => !p.otherServer); groupsNow = new Map(ProjectGroups.arrange(rowsNow).filter(i => i.group).map(i => [i.group.id, i])); };
  const groupAct = (verb, item) => {
    const g = item.group, names = item.stacks.map(p => p.name), all = names.map(escapeHtml).join(', ');
    const run = async () => {
      try { const r = await API.post(`/compose/${encodeURIComponent(g.record ? g.id : names[0])}/stacks/${verb}`, { stacks: names }); openDeployLog(r.jobId, g.name); render(); }
      catch (e) { showToast(e.message, 'error', 9000); }
    };
    if (verb === 'down') showDeleteConfirm(`Down - ${escapeHtml(g.name)}`, { message: `Stop the project and remove the containers of its ${names.length} stacks: ${all}? Volumes stay.`, phrase: g.name, confirmLabel: 'Down', onConfirm: run });
    else if (verb === 'restart') showConfirm('Restart the project', `Restart every service of ${all}? They will be briefly interrupted.`, run, true);
    else run();
  };
  /** The logs of a stack: of its one container, or its Services tab to pick one. */
  async function openStackLogs(name) {
    let services = [];
    try { services = (await API.get(`/compose/${encodeURIComponent(name)}`)).services || []; } catch (e) { showToast(e.message, 'error'); return; }
    if (services.length === 1 && services[0].containerId) Router.navigate('container-detail', { id: services[0].containerId, tab: 'logs' });
    else Router.navigate('deploy', { tab: 'compose', project: name, ptab: 'services' });
  }

  // The handlers of the stack buttons (data-* attributes) - used by the list and by a project's page.
  function wireActions(projects, root = content) {
      root.querySelectorAll('[data-open-group]').forEach(b => b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); Router.navigate('deploy', { tab: 'compose', repo: b.dataset.openGroup, ...(b.dataset.gtab ? { ptab: b.dataset.gtab } : {}) }); }));
      root.querySelectorAll('[data-pg-action]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); const i = groupsNow.get(b.dataset.pg); if (i) groupAct(b.dataset.pgAction, i); }));
      root.querySelectorAll('[data-pg-delete]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); const i = groupsNow.get(b.dataset.pgDelete); if (i) openDeleteGroup(i); }));
      root.querySelectorAll('[data-stack-logs]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); openStackLogs(b.dataset.stackLogs); }));
      // Git ▾ > Update all from Git: every Git stack of this server previewed, the ones that can move forward pulled
      document.getElementById('global-git-update-all')?.addEventListener('click', () => {
        // this server only: the All servers view lists other servers' projects too - never pulled and started from here
        const git = gitTargets((projects || []).filter(p => !p.otherServer));
        if (!git.length) { showToast('No Git stacks on this server', 'info'); return; }
        window.GitWindow.openAll(git, { openLog: openDeployLog, onDone: render });
      });
      document.getElementById('global-git-pull-custom')?.addEventListener('click', () => openCustomPathGitPullModal());
      document.getElementById('global-stale-records')?.addEventListener('click', () => openStaleRecords());
      document.getElementById('global-git-health')?.addEventListener('click', () => openGitHealth());
      root.querySelectorAll('[data-files]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); openProjectFiles(btn.dataset.files); }));
      root.querySelectorAll('[data-tasks]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); Router.navigate('deploy', { tab: 'tasks', dir: btn.dataset.tasks }); }));
      root.querySelectorAll('[data-openfolder]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); QuickFiles.open(btn.dataset.openfolder); }));
      root.querySelectorAll('[data-term]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); openProjectTerminal(btn.dataset.term, btn.dataset.cwd); }));
      root.querySelectorAll('[data-delproj]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); openDeleteProject(btn.dataset.delproj, !!btn.dataset.remote, !!btn.dataset.adopted); }));
      root.querySelectorAll('[data-update]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); openFolderDeploy({ update: btn.dataset.update, remotePath: btn.dataset.rpath, services: (btn.dataset.services || '').split(',').filter(Boolean) }); }));
      root.querySelectorAll('[data-edit]').forEach(btn => {
        btn.addEventListener('click', (e) => { e.stopPropagation(); openComposeEditor(btn.dataset.edit); });
      });

      // Bulk Delete UI logic
      const bulkAll = root.querySelector('.bulk-all');
      const bulkItems = root.querySelectorAll('.bulk-item');
      const bulkBtn = document.getElementById('compose-bulk-delete');
      const bulkCount = document.getElementById('bulk-count');
      const bulkGroups = [...root.querySelectorAll('.bulk-group')];
      const stacksIn = (g) => Array.from(bulkItems).filter(i => i.dataset.pgIn === g.dataset.pg);
      const updateBulkBtn = () => {
        const selected = Array.from(bulkItems).filter(i => i.checked);
        for (const g of bulkGroups) { const of = stacksIn(g), n = of.filter(i => i.checked).length; g.checked = n === of.length; g.indeterminate = n > 0 && n < of.length; }
        if (selected.length > 0) {
          bulkBtn.style.display = 'inline-flex';
          bulkCount.textContent = selected.length;
          if (bulkAll) bulkAll.checked = selected.length === bulkItems.length;
        } else {
          bulkBtn.style.display = 'none';
          if (bulkAll) bulkAll.checked = false;
        }
      };
      if (bulkAll) bulkAll.addEventListener('change', (e) => {
        bulkItems.forEach(i => i.checked = e.target.checked);
        updateBulkBtn();
      });
      bulkItems.forEach(i => i.addEventListener('change', updateBulkBtn));
      bulkGroups.forEach(g => g.addEventListener('change', () => { stacksIn(g).forEach(i => { i.checked = g.checked; }); updateBulkBtn(); }));
      bulkBtn?.addEventListener('click', () => {
        const projs = Array.from(bulkItems).filter(i => i.checked).map(i => ({
          name: i.dataset.proj, isRemote: !!i.dataset.remote, isAdopted: !!i.dataset.adopted
        }));
        if (projs.length) openBulkDeleteProject(projs);
      });


      root.querySelectorAll('[data-git-access]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); openGitAccess(btn.dataset.gitAccess); }));
      root.querySelectorAll('[data-git-byhand]').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); window.GitByHand.open(btn.dataset.gitByhand); }));
      // Every Git update opens one window: preview first, then Pull / Force pull (public/js/git-window.js)
      root.querySelectorAll('[data-git-update]').forEach(btn => btn.addEventListener('click', (e) => {
        e.stopPropagation();
        window.GitWindow.open(btn.dataset.gitUpdate, { openLog: openDeployLog, onDone: render });
      }));
      root.querySelectorAll('[data-cp-gotab]').forEach(btn => btn.addEventListener('click', () => Router.navigate('deploy', { ...params, tab: 'compose', ptab: btn.dataset.cpGotab }, { replace: true })));

      // "⋯ More" row menus - position:fixed so the table's overflow can't clip them. Items keep their
      // data-* attrs, so every action handler (wired above + the data-action block below) still fires;
      // here we only open/close the menu and place it under its toggle.
      root.querySelectorAll('.row-menu-toggle').forEach(t => t.addEventListener('click', (e) => {
        e.stopPropagation();
        const pop = t.parentElement.querySelector('.row-menu-pop');
        const isOpen = pop.style.display === 'flex';
        root.querySelectorAll('.row-menu-pop').forEach(p => p.style.display = 'none');
        if (!isOpen) {
          pop.style.display = 'flex';
          const r = t.getBoundingClientRect();
          const w = pop.offsetWidth || 190;
          pop.style.top = (r.bottom + 4) + 'px';
          pop.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
        }
      }));
      root.querySelectorAll('.row-menu-pop .rmi').forEach(b => b.addEventListener('click', () => { const p = b.closest('.row-menu-pop'); if (p) p.style.display = 'none'; }));
      if (!window._cmRowMenu) {
        window._cmRowMenu = true;
        document.addEventListener('click', (e) => { if (!e.target.closest('.row-menu')) document.querySelectorAll('.row-menu-pop').forEach(p => p.style.display = 'none'); });
        window.addEventListener('resize', () => document.querySelectorAll('.row-menu-pop').forEach(p => p.style.display = 'none'));
      }

      // For git projects, check (server-cached) whether the repo has newer commits -> show an interactive "update" badge.
      root.querySelectorAll('tr[data-gitproj]').forEach(async (tr) => {
        const proj = tr.dataset.gitproj;
        try {
          const st = await API.get(`/compose/${proj}/git-status`);
          if (!st || !(st.behind || st.pulled)) return;
          const cell = tr.querySelector('.td-name');
          if (cell && !cell.querySelector('.upd-badge')) {
            const badge = document.createElement('span');
            badge.className = 'upd-badge';
            badge.style.cssText = 'background:var(--accent);color:#fff;font-size:9px;font-weight:700;padding:2px 7px;border-radius:9px;letter-spacing:.4px;vertical-align:middle;cursor:pointer;margin-left:5px;display:inline-flex;align-items:center;gap:3px;';
            if (st.pulled) {
              // pulled without starting: the newest commit is in the folder, the stack still runs the deployed one
              badge.title = 'The newest commit is pulled but not started - Up (or Rebuild) starts it';
              badge.textContent = 'NOT STARTED';
              badge.onclick = (e) => { e.stopPropagation(); Router.navigate('deploy', { tab: 'compose', ...(groupsNow.has(proj) ? { repo: proj } : { project: proj }) }); };
            } else {
              badge.title = 'New commits in Git - click to see them and update';
              badge.innerHTML = 'UPDATE ↻';
              badge.onclick = (e) => { e.stopPropagation(); window.GitWindow.open(proj, { openLog: openDeployLog, onDone: render }); };
            }
            cell.appendChild(badge);
          }
        } catch (e) { /* unreachable repo / not git - no badge */ }
      });

      root.querySelectorAll('[data-action]').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const action = btn.dataset.action;
          const project = btn.dataset.project;
          const run = async (qs = '') => {
            try {
              const r = await API.post(`/compose/${project}/${action}${qs}`);
              if (r && r.jobId) { openDeployLog(r.jobId, project); render(); } // long op -> live console
              else { showToast('Success'); render(); } // fast op (down/restart) -> toast
            } catch (err) { showToast(err.message, 'error'); }
          };
          // rebuild -> scan the project for ALL compose files (any name/location) + their services, let the
          // user pick which file(s)/services to rebuild, then run with the exact -f.
          if (action === 'rebuild') {
            const plan = await chooseRebuildPlan(project);
            if (!plan) return; // cancelled / nothing found
            try {
              const r = await API.post(`/compose/${project}/rebuild`, { plan });
              if (r && r.jobId) { openDeployLog(r.jobId, project); render(); }
            } catch (err) { showToast(err.message, 'error', 12000); }
          // down/restart are disruptive - confirm first (down removes containers; restart interrupts)
          } else if (action === 'down') {
            showDeleteConfirm('Compose Down', { message: `Stop and remove all containers in "${project}"?`, phrase: project, onConfirm: () => run() });
          } else if (action === 'restart') {
            showConfirm('Compose Restart', `Restart all services in "${project}"? They will be briefly interrupted.`, () => run(), true);
          } else {
            run();
          }
        });
      });

      root.querySelectorAll('[data-open-proj]').forEach(el => el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); Router.navigate('deploy', { tab: 'compose', project: el.dataset.openProj }); }));
      root.querySelectorAll('[data-history]').forEach(btn => btn.addEventListener('click', () => openDeployHistory(btn.dataset.history)));
      root.querySelectorAll('[data-scaling]').forEach(btn => btn.addEventListener('click', () => window.ComposeScaling.open(btn.dataset.scaling)));
      root.querySelectorAll('[data-git-connect]').forEach(btn => btn.addEventListener('click', () => window.GitConnect.open({ project: btn.dataset.gitConnect }, { onDone: () => Router.navigate(Store.get('currentPage'), Store.get('currentParams') || {}) })));
      root.querySelectorAll('[data-open-stack]').forEach(btn => btn.addEventListener('click', () => Router.navigate('swarm', { tab: 'swarm-stacks', stack: btn.dataset.openStack })));
      root.querySelectorAll('[data-move-back]').forEach(btn => btn.addEventListener('click', () => (window.SwarmUI && window.SwarmUI.moveBack ? window.SwarmUI.moveBack(btn.dataset.moveBack, () => render()) : Router.navigate('swarm', { tab: 'swarm-stacks' }))));
      root.querySelectorAll('[data-move-swarm]').forEach(btn => btn.addEventListener('click', () => (window.SwarmUI && window.SwarmUI.moveProject ? window.SwarmUI.moveProject(btn.dataset.moveSwarm, () => render()) : Router.navigate('swarm', { tab: 'swarm-migrate', project: btn.dataset.moveSwarm }))));
  }


  // A project's own page (Deploy > Compose stacks -> a stack): Overview, Services, Files, Deploys, Automation, Settings.
  // The buttons carry the same data-* attributes as the list, so wireActions() handles them.
  let projSeq = 0; // a newer render of the page makes an older one stop (else its buttons got two handlers: two dialogs, two pulls)
  // whole: the id of a project with several stacks - its page holds what they share (Git, deploys, automation); a
  // stack's own page keeps the rest.
  async function renderProject(name, whole = null) {
    const my = ++projSeq; const stale = () => my !== projSeq || !Router.isActiveNav(pageNavId);
    const tab = params.ptab || 'overview';
    let list = [], data = { services: [] }, git = { gitManaged: false }, item = null;
    if (whole) {
      try { list = await API.get('/compose'); } catch (e) { content.innerHTML = UI.errorState(e); return; }
      if (stale()) return;
      readGroups(list); item = groupsNow.get(whole) || null;
      // one stack is left of it, or it never had more: that stack's page
      if (!item) { Router.navigate('deploy', { tab: 'compose', project: ((list || []).find(x => x.group && x.group.id === whole) || { name: whole }).name, ...(params.ptab ? { ptab: params.ptab } : {}) }, { replace: true }); return; }
      name = item.group.record ? item.group.id : item.stacks[0].name;
    }
    const enc = encodeURIComponent(name);
    if (item) { if (item.group.record) git = await API.get(`/compose/${enc}/git`).catch(() => ({ gitManaged: false })); }
    else try {
      [list, data, git] = await Promise.all([API.get('/compose'), API.get(`/compose/${enc}`).catch(() => ({ services: [] })), API.get(`/compose/${enc}/git`).catch(() => ({ gitManaged: false }))]);
    } catch (e) { content.innerHTML = UI.errorState(e); return; }
    if (stale()) return;
    readGroups(list);
    const p = item ? { ...(item.stacks.find(x => x.name === name) || { name }), isGit: item.group.record, workingDir: item.group.dir, total: 1, onSwarm: false, swarmPart: null } : (list || []).find(x => x.name === name);
    if (!p) { content.innerHTML = `<div class="card" style="padding:20px"><b>No stack called ${escapeHtml(name)} on this server.</b><div style="margin-top:10px">${UI.btn('Back to the stacks', 'data-cp-back')}</div></div>`; content.querySelector('[data-cp-back]').onclick = () => Router.navigate('deploy', { tab: 'compose' }); return; }
    const group = item ? item.group : p.group || null, part = !item && group && group.record; // part: a stack whose Git is its project's
    if (part && ['git', 'deploys', 'automation'].includes(tab)) { Router.navigate('deploy', { tab: 'compose', repo: group.id, ptab: tab }, { replace: true }); return; }
    const isGit = !!(git.gitManaged || p.isGit || p.deploySource === 'git');
    const managed = git.gitManaged && git.type === 'managed';
    const n = escapeHtml(name), here = { tab: 'compose', ...(item ? { repo: whole } : { project: name }) };
    const wd = p.workingDir || data.workingDir || '';
    const srv = Store.get('activeServer') || {};
    const ssh = srv.type === 'ssh';
    const srcLabel = part ? `Git - the repository of ${group.name}` : isGit ? (managed ? 'Git - cloned by DockGate' : 'Git - checkout on the server') : p.deploySource === 'folder' ? 'Uploaded folder' : p.deploySource === 'adopt' ? 'Adopted in place' : p.deploySource === 'editor' ? 'Written in the editor' : 'Started outside DockGate';
    const state = item ? UI.pill(...ProjectGroups.state(item.stacks)) : p.onSwarm ? UI.pill('info', 'on Swarm') : p.total === 0 ? UI.pill('muted', 'not deployed') : p.running === p.total ? UI.pill('ok', `${p.running}/${p.total} running`) : UI.pill(p.running ? 'warn' : 'bad', `${p.running}/${p.total} running`);
    const T = ProjectGroups.tabs({ group, whole: !!item, isGit });
    content.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <button class="btn btn-secondary btn-sm" data-cp-back>← Projects</button>
        ${!item && group ? `<button class="btn btn-secondary btn-sm" data-open-group="${escapeHtml(group.id)}" title="The project this stack belongs to">← ${escapeHtml(group.name)}</button>` : ''}
        <h2 style="margin:0;font-size:20px">${item ? escapeHtml(group.name) : n}</h2>
        ${item ? UI.chip(`${item.stacks.length} stacks`) : group ? UI.chip('stack') : ''}
        ${UI.chip(isGit ? `git${git.branch ? ', ' + escapeHtml(git.branch) : ''}` : srcLabel)} ${state}
        <span style="flex:1"></span>
        ${item ? `
          <button class="btn btn-secondary btn-sm" data-pg-action="up" data-pg="${escapeHtml(group.id)}">${Icons.play} Up</button>
          <button class="btn btn-secondary btn-sm" data-pg-action="restart" data-pg="${escapeHtml(group.id)}">${Icons.restart} Restart</button>
          ${group.record ? `<button class="btn btn-primary btn-sm" data-git-update="${n}" title="See what is new in Git, then pull it and start the stacks again">Update from Git...</button>` : ''}
          <button class="btn btn-secondary btn-sm" data-pg-action="down" data-pg="${escapeHtml(group.id)}">${Icons.stop} Down</button>`
        : p.onSwarm ? `<button class="btn btn-secondary btn-sm" data-open-stack="${escapeHtml(p.swarmPart ? p.swarmPart.stack : name)}">Open stack</button>` : `
          <button class="btn btn-secondary btn-sm" data-action="up" data-project="${n}">${Icons.play} Up</button>
          ${p.total ? `<button class="btn btn-secondary btn-sm" data-action="restart" data-project="${n}">${Icons.restart} Restart</button>` : ''}
          <button class="btn btn-secondary btn-sm" data-action="rebuild" data-project="${n}" data-services="${escapeHtml((p.services || []).join(','))}">${Icons.layers} Rebuild...</button>
          ${isGit && !part ? `<button class="btn btn-primary btn-sm" data-git-update="${n}" title="See what is new in Git, then pull it (and start the stack again)">Update from Git...</button>` : ''}
          ${p.total ? `<button class="btn btn-secondary btn-sm" data-action="down" data-project="${n}">${Icons.stop} Down</button>` : ''}`}
        <button class="btn btn-secondary btn-sm" data-cp-refresh title="Refresh">${Icons.refresh}</button>
      </div>
      <div class="tabs" id="cp-tabs">${T.map(([k, l]) => `<button class="tab ${tab === k ? 'active' : ''}" data-cp-tab="${k}">${l}</button>`).join('')}</div>
      <div id="cp-body" style="margin-top:14px"></div>
      <div id="deploy-console" style="margin-top:18px"></div>`;
    content.querySelector('[data-cp-back]').onclick = () => Router.navigate('deploy', { tab: 'compose' });
    content.querySelector('[data-cp-refresh]').onclick = () => render();
    content.querySelectorAll('[data-cp-tab]').forEach(b => b.onclick = () => Router.navigate('deploy', { ...here, ptab: b.dataset.cpTab }, { replace: true }));
    wireActions([], content.firstElementChild);
    renderDeploys();
    const body = content.querySelector('#cp-body');
    const card = (title, inner, extra = '') => `<div class="card" style="padding:14px 16px${extra}"><div style="font-weight:600;margin-bottom:8px">${title}</div>${inner}</div>`;
    const pathv = (v) => `<span class="td-mono" title="${escapeHtml(v || '')}" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left">${escapeHtml(v || '-')}</span>`;
    const row = (k, v) => `<div style="display:flex;gap:10px;padding:3px 0"><span class="ui-sub" style="width:130px;flex:none">${k}</span><span style="min-width:0;flex:1;word-break:break-all">${v}</span></div>`;
    // where the Git of the stack is, how DockGate reaches the repository, its last update (GET .../git: where, access, lastUpdate)
    const RESULT = { done: 'done', skipped: 'skipped', failed: 'failed' };
    const gitFacts = (g) => (g && g.where ? `${row('Git is', escapeHtml(g.where.label))}${row('Access', escapeHtml(g.access ? g.access.label : '-'))}${row('Last update', g.lastUpdate ? `${escapeHtml(RESULT[g.lastUpdate.result] || g.lastUpdate.result)} - ${escapeHtml(formatTime(new Date(g.lastUpdate.at).toISOString()))}${g.lastUpdate.result !== 'done' && g.lastUpdate.message ? `<div class="ui-sub">${escapeHtml(g.lastUpdate.message.slice(0, 200))}</div>` : ''}` : '<span class="ui-sub">none yet</span>')}` : '');

    const deployLists = () => Promise.all([...new Set([name, ...item.stacks.map(x => x.name)])].map(async x => [x, (await API.get(`/compose/${encodeURIComponent(x)}/deploys`)).deploys || []])).then(l => ProjectGroups.mergeDeploys(l, name));

    if (tab === 'overview') {
      let last = null;
      try { last = item ? (await deployLists())[0] || null : ((await API.get(`/compose/${enc}/deploys`)).deploys || [])[0] || null; } catch (e) { /* none */ }
      if (stale()) return;
      // the stacks an update leaves as they are: in the same checkout, not in the deploy DockGate keeps
      const left = item && group.record ? item.stacks.map(x => x.name).filter(x => !group.starts.includes(x)) : [];
      const updateNote = item && group.record ? row('An update starts', `${group.starts.map(escapeHtml).join(', ') || '-'}${left.length ? `<div class="ui-sub">Not ${left.map(escapeHtml).join(', ')}: in the same folder, but not deployed with it.</div>` : ''}`) : '';
      // the list shows it as Git, the server can not read its checkout: the reason, not empty fields
      const gitProblem = isGit ? window.GitWindow.gitReadProblem(git) : null;
      const gitCard = part
        ? card('Project', `<div class="ui-sub">This stack is one of the ${group.stacks.length} of <b>${escapeHtml(group.name)}</b>: ${group.stacks.map(escapeHtml).join(', ')}. Their code comes from one repository, so Git, the automatic deploy and the list of deploys are the project's.</div><div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">${UI.btn('Open the project', `data-open-group="${escapeHtml(group.id)}"`, 'btn-primary')} ${UI.btn('Automatic deploy', `data-open-group="${escapeHtml(group.id)}" data-gtab="automation"`)}</div>`)
        : item && !group.record
        ? card('Git', `<div class="ui-sub">These stacks are in one Git checkout that was not deployed by DockGate. Update from Git, the automatic deploy and the deploys are on the page of each stack: an update there starts that stack.</div>`)
        : isGit && gitProblem
        ? card('Git', `<div class="insight-card warning" style="word-break:break-word">${escapeHtml(gitProblem)}</div>${git.folderGone ? `<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">${UI.btn('Remove from DockGate...', 'data-cp-rmrecord', 'btn-danger')}</div><div class="ui-sub" style="margin-top:6px">Takes DockGate's record of it away (a copy is kept in data/backups); nothing on the server is touched. To run it again, deploy it from Git as a new project.</div>` : ''}`)
        : isGit
        ? card('Git', `${row('Repository', `<span class="td-mono">${escapeHtml(git.repoUrl || (p.gitInfo && p.gitInfo.repoUrl) || '-')}</span>`)}${row('Branch', escapeHtml(git.branch || '-'))}${row('Commit', `<span class="td-mono">${escapeHtml((git.deployedCommit || '').slice(0, 7) || '-')}</span>`)}${gitFacts(git)}${updateNote}
            <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">${UI.btn('Update from Git...', `data-git-update="${n}"`, 'btn-primary')} ${UI.btn('History', `data-cp-gotab="git"`)} ${UI.btn('Access...', `data-git-access="${n}" title="How DockGate reaches the repository: the server's own git setup, an access token or an SSH key"`)}${git.where && git.where.kind === 'server' ? ` ${UI.btn('Git on the server...', `data-git-byhand="${n}" title="Can you run git pull on the server, in this folder? Check it, and put it right"`)}` : ''}</div>`)
        : card('Git', `<div class="ui-sub">This stack's files are not a Git checkout. Connect it to a repository to pull new code, deploy on every push and keep a history of commits.</div><div style="margin-top:8px">${UI.btn('Connect to Git...', `data-git-connect="${n}"`, 'btn-primary')}</div>`);
      const lastCard = card('Last deploy', last ? `${item ? row('What', last.whole ? 'every stack' : escapeHtml(last.stack)) : ''}${row('When', formatTime(new Date(last.finished_at || last.started_at).toISOString()))}${row('How', escapeHtml(last.kind || 'deploy') + (last.git_commit ? `, <span class="td-mono">${escapeHtml(last.git_commit.slice(0, 7))}</span>` : ''))}${row('Result', last.status === 'done' ? UI.pill('ok', 'deployed') : UI.pill('bad', 'failed'))}${item && !group.record ? '' : `<div style="margin-top:8px">${part ? UI.btn('All deploys', `data-open-group="${escapeHtml(group.id)}" data-gtab="deploys"`) : UI.btn('All deploys', 'data-cp-go="deploys"')}</div>`}` : '<div class="ui-sub">No deploys recorded yet.</div>');
      body.innerHTML = item ? `${card('Stacks', stacksTable(item.stacks))}
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:12px;margin-top:12px">${gitCard}${lastCard}</div>`
      : `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px">
        ${card('Stack', `${row('Source', escapeHtml(srcLabel))}${row('State', state)}${row('Folder', pathv(wd))}${row('Compose files', pathv(p.configFiles || data.configFiles))}${row('Server', escapeHtml(srv.name || srv.id || 'Local'))}`)}
        ${gitCard}
        ${lastCard}
        ${card('Services', (data.services || []).length ? (data.services || []).map(s => `<div style="display:flex;gap:8px;align-items:center;padding:3px 0"><b style="flex:1">${escapeHtml(s.name)}</b><span class="badge badge-${escapeHtml(s.state)}">${escapeHtml(s.status || s.state)}</span></div>`).join('') : '<div class="ui-sub">No containers yet - press Up.</div>')}
      </div>${stackImageNote(p) ? `<div style="margin-top:12px">${stackImageNote(p)}</div>` : ''}`;
      body.querySelector('[data-cp-rmrecord]')?.addEventListener('click', () => showConfirm('Remove from DockGate', `The folder of <b>${escapeHtml(name)}</b> is not there any more. DockGate's record of it, its saved access token and hold go; a copy of the record is kept in data/backups. Nothing on the server is touched.`, async () => {
        try {
          const r = await API.post('/compose/stale/remove', { server: git.serverId || 'local', projects: [name] });
          if (r.removed && r.removed.includes(name)) { showToast(`${name} removed from DockGate`, 'success'); Router.navigate('deploy', { tab: 'compose' }); }
          else showToast(`Not removed: ${(r.refused && r.refused[0] && r.refused[0].reason) || 'unknown'}`, 'error', 9000);
        } catch (e) { showToast(e.message, 'error'); }
      }, true));
    } else if (tab === 'git') {
      // Git: where the code comes from, every update of it (Pull, Force pull, branch, go back, undo) and what can be undone
      let hist = [], hold = null;
      try { const h = await API.get(`/compose/${enc}/git/history`); hist = h.updates || []; hold = h.hold || null; } catch (e) { /* the table says it is empty */ }
      if (stale()) return;
      const gitProblem = window.GitWindow.gitReadProblem(git); // its checkout can not be read: said on top of the tab
      const rows = hist.map(r => {
        const t = window.GitWindow.historyRowText(r);
        const files = (r.files || []).length;
        return { cells: [
          `<span class="ui-sub">${escapeHtml(formatTime(new Date(r.created_at).toISOString()))}</span>`,
          `${escapeHtml(t.what)}${files ? `<div class="ui-sub">${files} file${files === 1 ? '' : 's'}${r.backup_branch ? `, backup ${escapeHtml(r.backup_branch)}` : ''}</div>` : (r.backup_branch ? `<div class="ui-sub">backup ${escapeHtml(r.backup_branch)}</div>` : '')}`,
          `<span style="color:${r.result === 'done' && r.deploy !== 'failed' ? 'inherit' : 'var(--warning,#d29922)'}">${escapeHtml(t.result)}</span>`,
          `<span class="ui-sub">${escapeHtml(t.source)}</span>`,
          `${t.canUndo ? UI.btn('Undo...', `data-gw-undo="${r.id}"`) : ''} ${t.canGoBack ? UI.btn('Go back...', `data-gw-back="${escapeHtml(r.from_commit)}" title="Preview going back to ${escapeHtml(String(r.from_commit).slice(0, 7))}, the commit before this update"`) : ''}`,
        ] };
      });
      body.innerHTML = `${gitProblem ? `<div class="insight-card warning" style="margin-bottom:12px;word-break:break-word">${escapeHtml(gitProblem)}</div>` : ''}${card('Git', `${row('Repository', `<span class="td-mono">${escapeHtml(git.repoUrl || '-')}</span>`)}${row('Branch', escapeHtml(git.branch || '(the repository\'s default)'))}${row('Deployed commit', `<span class="td-mono">${escapeHtml(String(git.deployedCommit || '-').slice(0, 12))}</span>`)}${gitFacts(git)}${item ? row('An update starts', group.starts.map(escapeHtml).join(', ') || '-') : ''}
          <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">${UI.btn('Update from Git...', `data-git-update="${n}"`, 'btn-primary')} ${UI.btn('Change branch...', 'data-gw-branch')} ${UI.btn('Access...', `data-git-access="${n}"`)}${git.where && git.where.kind === 'server' ? ` ${UI.btn('Git on the server...', `data-git-byhand="${n}" title="Can you run git pull on the server, in this folder? Check it, and put it right"`)}` : ''}</div>`)}
        ${hold ? `<div class="insight-card warning" style="margin-top:12px">Held at <span class="td-mono">${escapeHtml(String(hold.commit).slice(0, 7))}</span> after ${escapeHtml(hold.reason || 'a change by hand')} (${escapeHtml(formatTime(new Date(hold.at).toISOString()))}) - schedules, webhooks, Update all and deploy recipes run by their webhook or schedule leave it here. <b>Update from Git...</b> moves it on.</div>` : ''}
        <div style="margin-top:12px">${card('History', UI.table([{ label: 'When' }, { label: 'Update' }, { label: 'Result' }, { label: 'By' }, { label: '', align: 'right' }], rows, { empty: 'No updates yet - every Pull, Force pull, branch change, go back and undo is listed here.', minWidth: 720 }))}</div>`;
      const opts = { openLog: openDeployLog, onDone: render };
      body.querySelector('[data-gw-branch]').onclick = () => window.GitWindow.open(name, { ...opts, focusBranch: true });
      body.querySelectorAll('[data-gw-back]').forEach(b => b.onclick = () => window.GitWindow.open(name, { ...opts, target: b.dataset.gwBack }));
      body.querySelectorAll('[data-gw-undo]').forEach(b => b.onclick = () => {
        const r = hist.find(x => String(x.id) === b.dataset.gwUndo);
        showConfirm('Undo this update', `The copy goes back to <b>${escapeHtml(r.backup_branch)}</b>${r.backup_patch ? ' with the changes it had then' : ''}, and ${item ? 'its stacks start' : 'the stack starts'} again. What the copy has now (also anything changed since) is kept in a new backup first, so this Undo can be undone too. Files outside Git are not touched.`, async () => {
          try { const j = await API.post(`/compose/${enc}/git/undo`, { historyId: r.id, redeploy: true }); openDeployLog(j.jobId, name); render(); }
          catch (e) { showToast(e.message, 'error', 9000); }
        });
      });
    } else if (tab === 'services') {
      body.innerHTML = (data.services || []).length ? UI.table([{ label: 'Service' }, { label: 'Container' }, { label: 'Image' }, { label: 'State' }, { label: 'Ports' }, { label: '', align: 'right' }], data.services.map(s => ({ cells: [
        `<b>${escapeHtml(s.name)}</b>`, `<span class="td-mono text-sm">${escapeHtml(s.containerName)}</span>`, `<span class="td-mono text-xs">${escapeHtml(s.image || '')}</span>`,
        `<span class="badge badge-${escapeHtml(s.state)}">${escapeHtml(s.status || s.state)}</span>`,
        `<span class="td-mono text-xs">${escapeHtml([...new Set((s.ports || []).filter(x => x.PublicPort).map(x => `${x.PublicPort} -> ${x.PrivatePort}`))].join(', ') || '-')}</span>`,
        `${UI.btn('Logs', `data-cp-ctr="${escapeHtml(s.containerId)}" data-cp-ctab="logs"`, 'btn-xs')} ${UI.btn('Terminal', `data-cp-ctr="${escapeHtml(s.containerId)}" data-cp-ctab="terminal"`, 'btn-xs')} ${UI.btn('Open', `data-cp-ctr="${escapeHtml(s.containerId)}" data-cp-ctab="overview"`, 'btn-xs')}`,
      ] })), { minWidth: 0 }) : '<div class="card" style="padding:20px"><b>No containers.</b><div class="ui-sub">Press Up to start the stack.</div></div>';
      if (part) body.insertAdjacentHTML('beforeend', `<div style="margin-top:12px">${card('Scaling & health', `<div class="ui-sub">Replicas with one click, auto-heal, Auto Scaling and updates without downtime - without Swarm.</div><div style="margin-top:8px">${UI.btn('Scaling & health...', `data-scaling="${n}"`)}</div>`)}</div>`);
      body.querySelectorAll('[data-cp-ctr]').forEach(b => b.onclick = () => Router.navigate('container-detail', { id: b.dataset.cpCtr, tab: b.dataset.cpCtab }));
    } else if (tab === 'files') {
      let own = true;
      try { await API.get(`/compose/${enc}/dir?sub=`); } catch (e) { own = false; }
      if (stale()) return;
      if (!own && wd) {
        body.innerHTML = `<div class="ui-sub" style="margin-bottom:8px">This stack was not deployed by DockGate - its folder on the server, <span class="td-mono">${escapeHtml(wd)}</span>:</div><div class="card" style="padding:0;overflow:hidden"><div id="cp-fb" style="min-height:420px"></div></div><div style="margin-top:10px;display:flex;gap:6px">${UI.btn('Terminal in this folder', `data-term="${n}" data-cwd="${escapeHtml(wd)}"`)}</div>`;
        FileBrowser.mount(body.querySelector('#cp-fb'), { compact: true, startPath: wd });
        wireActions([], body);
        return;
      }
      body.innerHTML = `<div class="card" style="padding:14px 16px"><div id="cp-files"></div><div style="margin-top:10px;display:flex;gap:6px">${UI.btn('Edit YAML', `data-edit="${n}"`)} ${wd ? UI.btn('Open folder in Files', `data-openfolder="${escapeHtml(wd)}"`) : ''} ${UI.btn('Terminal in this folder', `data-term="${n}" data-cwd="${escapeHtml(wd)}"`)}</div></div>`;
      openProjectFiles(name, body.querySelector('#cp-files'));
    } else if (tab === 'deploys') {
      body.innerHTML = '<div class="card" style="padding:14px 16px"><div style="font-weight:600;margin-bottom:8px">Deploys</div><div id="cp-hist"></div></div><div id="cp-runs"></div>';
      const listed = await openDeployHistory(name, body.querySelector('#cp-hist'), wd, item ? deployLists : null) || [];
      if (stale() || !wd) return;
      // what is not a deploy of the list above: a run that goes on now, and the tasks and other recipes of the folder
      let runs = [];
      const dirs = item ? [...new Set([wd, ...item.stacks.map(x => x.workingDir).filter(Boolean)])] : [wd];
      try { runs = (await Promise.all(dirs.map(async d => ((await API.get(`/tasks/runs?dir=${encodeURIComponent(d)}&limit=20`)).runs || []).map(r => ({ ...r, dir: r.dir || d }))))).flat().sort((a, b) => (b.started_at || b.startedAt) - (a.started_at || a.startedAt)).slice(0, 20); } catch (e) { body.querySelector('#cp-runs').innerHTML = `<div class="ui-sub" style="margin-top:12px">The task runs of the folder could not be read: ${escapeHtml(e.message)}</div>`; return; }
      if (stale()) return;
      const known = new Set(listed.map(d => AutoDeploy.details(d).run).filter(Boolean));
      runs = runs.filter(r => !known.has(r.id));
      if (runs.length) {
        const st = { ok: ['ok', 'ok'], failed: ['bad', 'failed'], running: ['info', 'running'], cancelled: ['warn', 'cancelled'], timeout: ['warn', 'time limit'] };
        body.querySelector('#cp-runs').innerHTML = `<div style="margin-top:12px">${card(item ? 'Other runs in the folders of this project' : 'Other runs in this folder', UI.table([{ label: 'When' }, { label: 'What' }, { label: 'Started by' }, { label: 'Result' }, { label: '', align: 'right' }], runs.map(r => ({ cells: [
          formatTime(new Date(r.started_at || r.startedAt).toISOString()), `${escapeHtml(r.name || '')}<div class="ui-sub">${r.kind === 'recipe' ? 'recipe' : 'task'}</div>`, escapeHtml(AutoDeploy.startedBy({ details: JSON.stringify({ trigger: r.trigger }) })),
          UI.pill(...(st[r.status] || ['', r.status])), UI.btn('Log', `data-dep-log="${r.id}" data-dep-dir="${escapeHtml(r.dir)}"`),
        ] })), { minWidth: 0 }))}</div>`;
        wireDeployLogs(body.querySelector('#cp-runs'));
      }
    } else if (tab === 'automation') {
      body.innerHTML = '<div class="ui-sub">Loading...</div>';
      let auto;
      try { auto = await API.get(`/compose/${enc}/auto-deploy${wd ? `?dir=${encodeURIComponent(wd)}` : ''}`); } catch (e) { if (!stale()) body.innerHTML = UI.errorState(e); return; }
      if (stale()) return;
      body.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:12px;align-items:start">
        ${card('Automatic deploy', AutoDeploy.cardHtml(auto, { isGit, connect: UI.btn('Connect to Git...', `data-git-connect="${n}"`) }))}
        ${card('Scaling & health', item
          ? `<div class="ui-sub">Replicas, auto-heal and Auto Scaling belong to one stack:</div><div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">${item.stacks.map(x => UI.btn(`${escapeHtml(x.name)}...`, `data-scaling="${escapeHtml(x.name)}"`)).join('')}</div>`
          : `<div class="ui-sub">Replicas with one click, auto-heal, Auto Scaling and updates without downtime - without Swarm.</div><div style="margin-top:8px">${UI.btn('Scaling & health...', `data-scaling="${n}"`)}</div>`)}
      </div>`;
      AutoDeploy.bind(body, { name, dir: wd, state: auto, isGit, render });
    } else if (tab === 'settings' && item) {
      const fl = (item.stacks.find(x => x.filesLive) || {}).filesLive;
      body.innerHTML = UI.settings([
        { label: 'Folder', desc: fl ? escapeHtml(window.FilesLive.describe({ ...fl, folder: fl.place === 'dockgate' ? fl.folder : group.dir })) : `<span class="td-mono">${escapeHtml(group.dir)}</span>`, action: UI.btn('Open folder in Files', `data-openfolder="${escapeHtml(group.dir)}"`) },
        ...(fl && fl.place === 'dockgate' && fl.remote && group.record ? [{ label: 'Files live', desc: 'Kept in DockGate, copied to the server.', action: UI.btn('Copy to the server now', 'data-mirror-copy') }] : []),
        { label: 'Environment', desc: 'The env files of the folder (.env, .env.local, .env.production..., also in subfolders) and the values DockGate gives to its tasks and recipes.', action: UI.btn('Open...', `data-cp-env="${escapeHtml(group.dir)}"`) },
        { label: 'Terminal', desc: 'A shell in the project folder on the server.', action: UI.btn('Open', `data-term="${escapeHtml(group.name)}" data-cwd="${escapeHtml(group.dir)}"`) },
        { label: 'Compose files, scaling', desc: 'Each stack has its own: open it under Overview.', action: '' },
        { label: 'Delete the project', desc: `Stops and removes the containers of ${item.stacks.map(x => escapeHtml(x.name)).join(', ')}; optionally the files. Volumes stay unless you remove them.`, action: UI.btn('Delete...', `data-pg-delete="${escapeHtml(group.id)}"`, 'btn-danger') },
      ]);
    } else if (tab === 'settings') {
      body.innerHTML = UI.settings([
        { label: 'Compose file', desc: 'Edit docker-compose.yml and redeploy.', action: UI.btn('Edit YAML', `data-edit="${n}"`) },
        ...(p.filesLive ? [{ label: 'Files live', desc: escapeHtml(window.FilesLive.describe(p.filesLive)),
          action: [p.filesLive.place === 'dockgate' && p.filesLive.remote ? UI.btn('Copy to the server now', 'data-mirror-copy') : '', p.filesLive.move ? UI.btn('Move files...', 'data-move-files') : ''].join(' ') }] : []),
        ...(window.FilesLive.canUpdateFromFolder(p) ? [{ label: 'New version from a folder', desc: 'Upload the folder again and rebuild.', action: UI.btn('Update from folder...', `data-update="${n}" data-rpath="${escapeHtml(wd)}" data-services="${escapeHtml((p.services || []).join(','))}"`) }] : []),
        part ? { label: 'Git', desc: `The project's: ${escapeHtml(group.name)}.`, action: UI.btn('Open the project', `data-open-group="${escapeHtml(group.id)}" data-gtab="git"`) } : { label: 'Git', desc: isGit ? `${escapeHtml(git.repoUrl || '')}, ${escapeHtml(git.branch || '')}` : 'Not connected.', action: isGit ? UI.btn('Update from Git...', `data-git-update="${n}"`) : UI.btn('Connect to Git...', `data-git-connect="${n}"`) },
        { label: 'Environment', desc: 'The env files of the folder (.env, .env.local, .env.production..., also in subfolders) and the values DockGate gives to its tasks and recipes.', action: wd ? UI.btn('Open...', `data-cp-env="${escapeHtml(wd)}"`) : '' },
        { label: 'Scaling & health', desc: 'Replicas, auto-heal, Auto Scaling, Roll out.', action: UI.btn('Open...', `data-scaling="${n}"`) },
        ...(window.__swarmActive && !p.onSwarm && p.total > 0 ? [{ label: 'Swarm', desc: 'Run this stack on the Swarm cluster.', action: UI.btn('Move to Swarm...', `data-move-swarm="${n}"`) }] : []),
        { label: 'Terminal', desc: 'A shell in the project folder on the server.', action: UI.btn('Open', `data-term="${n}" data-cwd="${escapeHtml(wd)}"`) },
        { label: 'Delete the stack', desc: 'Stops and removes the containers; optionally the files. Volumes stay unless you remove them.', action: UI.btn('Delete...', `data-delproj="${n}" data-remote="${p.remote ? 1 : ''}" data-adopted="${p.deploySource === 'adopt' ? 1 : ''}"`, 'btn-danger') },
      ]);
    }
    body.querySelectorAll('[data-cp-env]').forEach(b => b.onclick = () => Router.navigate('deploy', { tab: 'tasks', dir: b.dataset.cpEnv, view: 'env' }));
    body.querySelector('[data-move-files]')?.addEventListener('click', () => window.FilesLive.openMove(name, p.filesLive, (jobId) => { openDeployLog(jobId, name); render(); }));
    body.querySelector('[data-mirror-copy]')?.addEventListener('click', async () => {
      try { const r = await API.post(`/compose/${enc}/mirror`, {}); showToast(`Copied to the server: ${r.uploaded} up, ${r.removed} removed${r.kept ? `, ${r.kept} taken from the server` : ''}`); }
      catch (e) { showToast(e.message, 'error', 9000); }
    });
    body.querySelectorAll('[data-cp-go]').forEach(b => b.onclick = () => Router.navigate('deploy', { ...here, ptab: b.dataset.cpGo }, { replace: true }));
    wireActions([], body);
  }

  /** The "..." menu of a stack, the same in the list and on its project's page. */
  function stackMenu(p) {
    const n = escapeHtml(p.name), isGit = !!(p.isGit || p.deploySource === 'git'), part = !!(p.group && p.group.record);
    return UI.menu([
      { label: `${Icons.eye} Open the stack`, attrs: `data-open-proj="${n}"` },
      p.onSwarm && window.__swarmActive ? { label: `${Icons.layers} Move back to Compose...`, attrs: `data-move-back="${escapeHtml(p.swarmPart ? p.swarmPart.stack : p.name)}"` } : null,
      '-',
      { label: `${Icons.play} Up`, attrs: `data-action="up" data-project="${n}"` },
      { label: `${Icons.restart} Restart`, attrs: `data-action="restart" data-project="${n}"` },
      { label: `${Icons.layers} Rebuild...`, attrs: `data-action="rebuild" data-project="${n}" data-services="${escapeHtml((p.services || []).join(','))}"` },
      isGit && !part ? { label: 'Update from Git...', attrs: `data-git-update="${n}"` } : null,
      p.total > 0 ? { label: 'Logs', attrs: `data-stack-logs="${n}"` } : null,
      { label: `${Icons.stop} Down`, attrs: `data-action="down" data-project="${n}"` },
      '-',
      { label: `${Icons.trash} Delete stack...`, attrs: `data-delproj="${n}" data-remote="${p.remote ? 1 : ''}" data-adopted="${p.deploySource === 'adopt' ? 1 : ''}"`, danger: true },
    ]);
  }
  const stackState = (p) => `${p.swarmPart ? `${UI.pill('info', 'Part on Swarm')}<div class="ui-sub">${escapeHtml(p.swarmPart.services.join(', '))} in stack ${escapeHtml(p.swarmPart.stack)}, ${p.running}/${p.total} here</div>` : p.onSwarm ? `${UI.pill('info', 'Runs on Swarm')}<div class="ui-sub">Swarm > Stacks</div>` : p.total === 0 ? UI.pill('off', 'not deployed') : p.running === p.total ? UI.pill('ok', `${p.running}/${p.total} running`) : p.running > 0 ? UI.pill('warn', `${p.running}/${p.total} running`) : UI.pill('off', 'stopped')}${stackImageNote(p)}`;
  /** The stacks on their project's page. */
  function stacksTable(stacks) {
    return UI.table([{ label: 'Stack' }, { label: 'State' }, { label: 'Services' }, { label: '', align: 'right' }], stacks.map(p => ({ cells: [
      `<a href="#" data-open-proj="${escapeHtml(p.name)}" style="color:inherit;font-weight:600">${escapeHtml(p.name)}</a><div class="td-mono text-xs text-muted" style="word-break:break-all">${escapeHtml(p.workingDir || '')}</div>`,
      stackState(p), `<span class="text-sm">${(p.services || []).map(x => escapeHtml(x)).join(', ') || '-'}</span>`,
      `<div class="td-actions" style="justify-content:flex-end">${p.onSwarm ? '' : p.total > 0 && p.running === p.total ? UI.btn('Logs', `data-stack-logs="${escapeHtml(p.name)}"`) : UI.btn('Up', `data-action="up" data-project="${escapeHtml(p.name)}"`)} ${stackMenu(p)}</div>`,
    ] })), { minWidth: 0 });
  }
  // which projects of the list are open: remembered for this browser
  const OPEN_KEY = 'dg-projects-open';
  const openIds = () => { try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '[]')); } catch (e) { return new Set(); /* storage blocked: closed */ } };
  const setOpen = (id, on) => { const s = openIds(); if (on) s.add(id); else s.delete(id); try { localStorage.setItem(OPEN_KEY, JSON.stringify([...s])); } catch (e) { /* storage blocked: until the next refresh */ } };

  async function render() {
    if (params.repo) return renderProject(null, params.repo);
    if (params.project) return renderProject(params.project);
    try {
      // Server filter (Deploy Phase 2c-1): this server, or every server's projects (a per-viewer choice, remembered)
      let serverFilter = 'this';
      try { serverFilter = localStorage.getItem('dg-projects-server') === 'all' ? 'all' : 'this'; } catch (e) { /* storage blocked: this server */ }
      const [projects, swSt] = await Promise.all([API.get(serverFilter === 'all' ? '/compose?server=all' : '/compose'), API.get('/swarm/status').catch(() => null)]);
      const act = Store.get('activeServer');
      const activeName = act && act.id && act.id !== 'local' ? (act.name || act.id) : 'This DockGate host'; // the same words as the server's list
      window.__swarmActive = !!(swSt && swSt.state === 'active' && swSt.manager); // offers "Move to Swarm..." in the row menu

      // Abort if user navigated away / İstifadəçi başqa səhifəyə keçibsə dayandır
      if (!Router.isActiveNav(pageNavId)) return;
      // Compose runs the host `docker compose` CLI. On a remote SSH host it targets that daemon via
      // DOCKER_HOST=ssh (DockGate-managed projects only; key-auth, no passphrase). The backend returns a
      // clear 400 if unsupported, so we no longer pre-disable - just show an informational note.
      const remote = isRemoteActive();
      const dis = '';
      const hereProjects = (projects || []).filter(p => !p.otherServer); // the header counts this server's stacks only
      readGroups(projects);
      const items = ProjectGroups.arrange(projects || []), opened = openIds();
      const hereItems = items.filter(i => !(i.stack || i.stacks[0]).otherServer), several = hereItems.some(i => i.group);
      const gitProjects = gitTargets(hereProjects);
      const other = (p) => !!p.otherServer;
      content.innerHTML = `
        ${UI.header('Projects', `${hereItems.length} Compose project${hereItems.length === 1 ? '' : 's'}${several ? ` (${hereProjects.length} stacks)` : ''} on this server${gitProjects.length ? `, ${gitProjects.length} from Git` : ''}. ${several ? 'A repository with several stacks is one project: ▸ shows its stacks. ' : ''}Click one to open its files, YAML, terminal and Git; its ⋯ menu has Up, Restart, Update from Git, Down and Delete.`,
          `<select class="input input-sm" id="compose-server-filter" aria-label="Server" title="Which server's projects" style="width:auto"><option value="this"${serverFilter === 'this' ? ' selected' : ''}>This server</option><option value="all"${serverFilter === 'all' ? ' selected' : ''}>All servers</option></select>
           <button class="btn btn-secondary btn-sm" id="compose-refresh" title="Refresh">${Icons.refresh}</button>
           <button class="btn btn-secondary btn-sm" id="compose-bulk-delete" style="display:none;color:var(--danger)">${Icons.trash} Delete <span id="bulk-count">0</span>...</button>
           <div class="row-menu" style="position:relative;display:inline-block">
             <button class="btn btn-secondary btn-sm row-menu-toggle" id="global-git-btn" title="Git actions for every Git stack on this server">
               <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><line x1="6" y1="3" x2="6" y2="15"></line><circle cx="18" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><path d="M18 9a9 9 0 0 1-9 9"></path></svg>
               Git${gitProjects.length ? ` (${gitProjects.length})` : ''} ▾
             </button>
             <div class="row-menu-pop" style="min-width:260px">
               <button class="rmi" id="global-git-update-all">Update all from Git...</button>
               <div style="border-top:1px solid var(--border);margin:4px 0"></div>
               <button class="rmi" id="global-git-pull-custom">Pull and deploy a server path...</button>
               <div style="border-top:1px solid var(--border);margin:4px 0"></div>
               <button class="rmi" id="global-git-health">Git health check...</button>
               <button class="rmi" id="global-stale-records">Check for old records...</button>
             </div>
           </div>
           <button class="btn btn-primary btn-sm" id="compose-deploy-wizard">${Icons.compose} New project</button>`)}
        <div id="deploy-banner"></div>
        ${remote ? '<div class="card mb-3" style="border-left:3px solid var(--accent);padding:10px 14px;font-size:13px;color:var(--text-secondary)">Remote host active - new projects (Git, folder, editor, template) are put in a folder <strong>on this server</strong> and run there, with any SSH login. Projects written in the editor before keep their files in DockGate and still need a key without a passphrase.</div>' : ''}
        ${projects.length === 0 ? `<div class="empty-state"><h3>No stacks yet</h3><p>Deploy one from a compose file, a Git repository, a folder or a template.</p></div>` : `
          <div class="table-wrapper">
            <table>
              <thead><tr><th style="width:36px;text-align:center"><input type="checkbox" class="bulk-all" aria-label="Select all"></th><th>Stack</th><th>Where</th><th>Source</th><th>State</th><th>Services</th><th style="text-align:right">Actions</th></tr></thead>
              <tbody>
                ${items.flatMap(i => (i.group ? [{ head: i, open: opened.has(i.group.id) && !other(i.stacks[0]) }, ...(other(i.stacks[0]) ? [] : i.stacks.map(p => ({ p, of: i.group, hidden: !opened.has(i.group.id) })))] : [{ p: i.stack }])).map(({ p, head, open, of, hidden }) => {
                  if (head) return ProjectGroups.rowHtml(head, { open, where: window.FilesLive.whereText(head.stacks[0], activeName) });
                  const part = !!(of && of.record); // its Git is on the project's row
                  const isGit = !!(p.isGit || p.deploySource === 'git');
                  if (p.otherServer) {
                    // another server's project (All servers): from its record - switch to that server to work with it
                    return `<tr><td></td>
                      <td class="td-name"><span style="font-weight:600">${escapeHtml(p.name)}</span>${p.workingDir ? `<div class="td-mono text-xs text-muted">${escapeHtml(p.workingDir)}</div>` : ''}</td>
                      <td class="text-sm">${escapeHtml(window.FilesLive.whereText(p, activeName))}</td>
                      <td>${isGit ? UI.chip(`git${p.gitInfo && p.gitInfo.branch ? ', ' + escapeHtml(p.gitInfo.branch) : ''}`) : UI.chip(escapeHtml(p.deploySource || 'folder'))}</td>
                      <td>${p.locked ? UI.pill('warn', 'locked - switch to see it') : UI.pill('off', 'on another server')}</td><td class="text-sm">-</td>
                      <td><div class="td-actions" style="justify-content:flex-end"><button class="btn btn-xs btn-secondary" data-switch-server="${escapeHtml(p.otherServer.id)}">Switch to ${escapeHtml(p.otherServer.name)}</button></div></td></tr>`;
                  }
                  const gitBranch = p.gitInfo?.branch || '';
                  return `<tr${isGit && !part ? ` data-gitproj="${escapeHtml(p.name)}"` : ''}${of ? ` data-pg-in="${escapeHtml(of.id)}"${hidden ? ' hidden' : ''}` : ''}>
                  <td style="text-align:center"><input type="checkbox" class="bulk-item"${of ? ` data-pg-in="${escapeHtml(of.id)}"` : ''} aria-label="Select ${escapeHtml(p.name)}" data-proj="${escapeHtml(p.name)}" data-remote="${p.remote ? 1 : ''}" data-adopted="${p.deploySource === 'adopt' ? 1 : ''}"></td>
                  <td class="td-name"${of ? ' style="padding-left:44px"' : ''}><a href="#" data-open-proj="${escapeHtml(p.name)}" style="color:inherit;font-weight:600">${escapeHtml(p.name)}</a>${p.workingDir ? `<div class="td-mono text-xs text-muted" title="${escapeHtml(p.workingDir)}" style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(p.workingDir)}</div>` : ''}</td>
                  <td class="text-sm">${escapeHtml(window.FilesLive.whereText(p, activeName))}</td>
                  <td>${part && p.deploySource === 'git' ? '' : isGit ? UI.chip(`git${gitBranch ? ', ' + escapeHtml(gitBranch) : ''}`, { title: p.gitInfo?.repoUrl || 'Git' }) + (p.gitProblem ? ` <span title="${escapeHtml(p.gitProblem)}">${UI.pill('warn', 'Git can not read it')}</span>` : '') : p.deploySource === 'adopt' ? UI.chip('adopted', { title: 'Adopted in place: the compose file lives on the server. Deleting stops and untracks it but never removes your folder.' }) : p.deploySource ? UI.chip(escapeHtml(p.deploySource)) : UI.chip('external', { title: 'Started outside DockGate (docker compose up on the server)' })}${p.folderGone ? ` <span title="Its folder is not there any more - deleted or moved outside DockGate. Git > Check for old records... removes the record">${UI.pill('bad', 'folder gone')}</span>` : ''}</td>
                  <td>${stackState(p)}</td>
                  <td class="text-sm">${(p.services || []).map(x => escapeHtml(x)).join(', ') || '-'}</td>
                  <td><div class="td-actions" style="justify-content:flex-end">
                    ${p.onSwarm ? `<button class="btn btn-xs btn-secondary" data-open-stack="${escapeHtml(p.swarmPart ? p.swarmPart.stack : p.name)}" title="Open its stack in Swarm > Stacks">Open stack</button>`
                      : p.running > 0 && p.running === p.total
                      ? (isGit && !part ? `<button class="btn btn-xs btn-secondary" data-git-update="${escapeHtml(p.name)}" title="See what is new in Git, then pull it">Update...</button>` : `<button class="btn btn-xs btn-secondary" data-action="restart" data-project="${escapeHtml(p.name)}" ${dis}>${Icons.restart} Restart</button>`)
                      : `<button class="btn btn-xs btn-secondary" data-action="up" data-project="${escapeHtml(p.name)}" ${dis}>${Icons.play} Up</button>`}
                    ${!p.onSwarm && p.total > 0 && window.__swarmActive ? `<button class="btn btn-xs btn-secondary" data-move-swarm="${escapeHtml(p.name)}" title="Run this project as a Swarm stack">${Icons.layers} Move to Swarm...</button>` : ''}
                    ${stackMenu(p)}
                  </div></td>
                </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
        <div id="deploy-console" style="margin-top:18px"></div>
      `;

      renderDeploys();
      document.getElementById('compose-refresh')?.addEventListener('click', render);
      document.getElementById('compose-server-filter')?.addEventListener('change', (e) => {
        try { localStorage.setItem('dg-projects-server', e.target.value); } catch (er) { /* storage blocked: the choice lasts until the next render */ }
        render();
      });
      content.querySelectorAll('[data-switch-server]').forEach(b => b.addEventListener('click', async () => {
        try { if (await window.useServer(b.dataset.switchServer)) render(); } catch (e) { showToast(e.message, 'error'); }
      }));
      document.getElementById('compose-deploy-wizard')?.addEventListener('click', () => openDeployWizard(remote));
      content.querySelectorAll('[data-pg-toggle]').forEach(b => b.addEventListener('click', () => {
        const id = b.dataset.pgToggle, on = b.getAttribute('aria-expanded') !== 'true';
        if (!content.querySelector(`tr[data-pg-in="${CSS.escape(id)}"]`)) return; // another server's: its stacks are named in the row
        b.setAttribute('aria-expanded', String(on)); b.textContent = on ? '▾' : '▸';
        content.querySelectorAll(`tr[data-pg-in="${CSS.escape(id)}"]`).forEach(r => { r.hidden = !on; });
        setOpen(id, on);
      }));

      wireActions(projects);
    } catch (err) { content.innerHTML = `${UI.errorState(err)}`; }
  }

  // Pull & Deploy directly from any server directory where a git repository is checked out
  function openCustomPathGitPullModal() {
    const remote = isRemoteActive();
    const body = `
      <div style="display:flex;flex-direction:column;gap:12px">
        <div class="text-sm text-muted">Point directly to an existing Git checkout folder on the ${remote ? 'remote server' : 'host'}, pull from Git in-place, and optionally run <code>docker compose up -d --build</code>.</div>
        <div class="input-group">
          <label>Server directory path *</label>
          <div style="display:flex;gap:6px">
            <input class="input" id="cp-path" placeholder="/var/www/my-app or ~/.dockgate/projects/my-app" style="flex:1;font-family:var(--font-mono,monospace)">
            ${remote ? `<button type="button" class="btn btn-secondary btn-sm" id="cp-browse">📁 Browse</button>` : ''}
          </div>
        </div>
        <div class="input-group">
          <label>Branch (optional)</label>
          <input class="input" id="cp-branch" placeholder="main (leave empty for current branch)">
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:2px">
          <div style="display:flex;align-items:center;gap:8px">
            <input type="checkbox" id="cp-up" checked style="cursor:pointer">
            <label for="cp-up" style="font-size:12px;cursor:pointer;margin:0"><strong>Deploy containers after pull</strong> (runs <code>docker compose up -d --build</code>)</label>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <input type="checkbox" id="cp-force" style="cursor:pointer">
            <label for="cp-force" style="font-size:12px;cursor:pointer;margin:0"><strong>Force reset (git reset --hard)</strong> - discard uncommitted local changes</label>
          </div>
        </div>
      </div>
    `;
    const m = showModal('Pull & Deploy from Server Directory', body, [
      { label: 'Cancel', className: 'btn btn-secondary' },
      { label: '🚀 Start Git Pull', className: 'btn btn-primary', id: 'cp-run-btn' }
    ]);
    const root = m.overlay;

    root.querySelector('#cp-browse')?.addEventListener('click', () => {
      openRemoteFolderPicker((selected) => { root.querySelector('#cp-path').value = selected; });
    });

    root.querySelector('#cp-run-btn')?.addEventListener('click', async () => {
      const targetPath = root.querySelector('#cp-path').value.trim();
      if (!targetPath) { showToast('Server directory path is required', 'warning'); return; }
      const branch = root.querySelector('#cp-branch').value.trim();
      const force = root.querySelector('#cp-force').checked;
      const up = root.querySelector('#cp-up').checked;
      m.close();
      try {
        const r = await API.post('/compose/git-pull-path', { targetPath, branch, force, up });
        if (r && r.jobId) openDeployLog(r.jobId, r.root || 'git-pull');
        showToast(up ? 'Pulling and deploying in-place...' : 'Pulling repository files...', 'info', 4000);
        render();
      } catch (err) { showToast(err.message, 'error', 10000); }
    });
  }

  // Read a File as base64 (without the data: prefix)
  function fileToB64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  // #2-B - clone a Git repo -> managed project -> up. Shows the webhook URL for push-triggered re-deploys.
  async function openGitDeploy() {
    const remote = isRemoteActive();
    let keys = [];
    try { keys = await API.get('/ssh-keys'); } catch (e) {}
    const keyOpts = keys.map(k => `<option value="${k.id}">${escapeHtml(k.name)} (${escapeHtml(k.key_type)})</option>`).join('');
    const body = `<div style="display:flex;flex-direction:column;gap:10px">
      <div class="input-group"><label>Repository URL *</label><input class="input" id="gd-url" placeholder="https://github.com/user/repo"></div>
      <div class="input-group"><label>Branch (optional)</label><input class="input" id="gd-branch" placeholder="main"></div>
      <div class="input-group"><label>Project name *</label><input class="input" id="gd-name" placeholder="my-app"></div>
      <div data-gd-place></div>
      ${remote ? `<div class="card" style="padding:9px 12px;background:var(--accent-dim)">
        <div style="font-weight:600;font-size:13px;margin-bottom:6px">Deploy target: remote server ⭐</div>
        <label class="text-xs text-muted">Folder on the server (files live &amp; run here)</label>
        <div style="display:flex;gap:6px;margin-top:2px">
          <input class="input" id="gd-rpath" placeholder="~/.dockgate/projects/&lt;project&gt;" style="flex:1;font-family:var(--font-mono,monospace)">
          <button type="button" class="btn btn-secondary btn-sm" id="gd-browse" style="white-space:nowrap">📁 Browse</button>
        </div>
        <span class="text-xs text-muted" style="margin-top:4px;display:block">Default <code>~/.dockgate/projects/&lt;project&gt;</code>. <strong>Browse</strong> to pick another parent - the project folder is created under it.</span>
      </div>` : ''}
      <div class="input-group"><label>Auth (for private repos)</label>
        <select class="select" id="gd-auth"><option value="token">Public / access token</option><option value="sshkey">SSH key (from store)</option></select>
      </div>
      <div class="input-group" id="gd-token-row"><label>Access token</label><input class="input" id="gd-token" type="password" placeholder="GitHub PAT with repo scope - not logged" autocomplete="new-password"></div>
      <div class="input-group" id="gd-key-row" style="display:none"><label>SSH key</label>
        ${`<select class="select" id="gd-key">${keyOpts}</select><div class="text-xs" id="gd-key-used" style="color:var(--warning);margin-top:4px"></div><button type="button" class="btn btn-secondary btn-sm" id="gd-newkey" style="margin-top:6px" title="GitHub takes a deploy key into one repository only - DockGate makes one for this repository">New key for this repository</button><div id="gd-newkey-box"></div>`}${keys.length ? '' : '<div class="text-xs">No SSH keys yet - make one for this repository.</div>'}
        <span class="text-xs text-muted" style="margin-top:4px;display:block">Use the SSH URL <code>git@github.com:owner/repo.git</code>, and add this key's public part to your Git host.</span>
        ${keys.length ? `<button type="button" class="btn btn-secondary btn-sm" id="gd-test" style="margin-top:6px;align-self:flex-start">Test key ↔ repo</button>` : ''}
      </div>
      <div class="text-xs text-muted">${remote ? '<strong>Deploys to the active remote host</strong>: the server clones the repository into its folder and runs it there (On the server), or DockGate clones it and copies the files to that folder before each deploy (In DockGate). ' : ''}DockGate clones the repo, then lets you <strong>choose which compose file(s)/services to deploy</strong> (multi-stack, like Deploy from folder). You'll get a <strong>webhook URL</strong> to auto-redeploy on push.</div>
    </div>`;
    const m = showModal('Deploy from Git', body, []);
    const root = m.overlay;
    const readPlace = root.querySelector('[data-gd-place]') ? await window.PlaceChoice.mount(root.querySelector('[data-gd-place]'), 'gd', () => root.querySelector('#gd-name').value.trim(), root.querySelector('#gd-name'), { git: true }) : () => undefined;
    root.querySelector('#gd-browse')?.addEventListener('click', () => {
      const project = root.querySelector('#gd-name').value.trim() || 'project';
      openRemoteFolderPicker((parentDir) => { root.querySelector('#gd-rpath').value = (parentDir === '/' ? '' : parentDir) + '/' + project; });
    });
    const authSel = root.querySelector('#gd-auth');
    authSel.addEventListener('change', () => {
      const ssh = authSel.value === 'sshkey';
      root.querySelector('#gd-token-row').style.display = ssh ? 'none' : '';
      root.querySelector('#gd-key-row').style.display = ssh ? '' : 'none';
      root.querySelector('#gd-url').placeholder = ssh ? 'git@github.com:owner/repo.git' : 'https://github.com/user/repo';
    });
    // the chosen key on another GitHub repository: said before the deploy (one deploy key = one repository on GitHub)
    const gdKeyUsed = () => window.GitWindow.keyUsageNote(root.querySelector('#gd-key-used'), authSel.value === 'sshkey' ? (root.querySelector('#gd-key') || {}).value : '', root.querySelector('#gd-url').value.trim());
    root.querySelector('#gd-key')?.addEventListener('change', gdKeyUsed); root.querySelector('#gd-url').addEventListener('change', gdKeyUsed); authSel.addEventListener('change', gdKeyUsed);
    root.querySelector('#gd-newkey')?.addEventListener('click', async (e) => {
      const b = e.currentTarget; b.disabled = true;
      const r = await window.GitWindow.newRepoKey(root.querySelector('#gd-url').value.trim(), root.querySelector('#gd-key'), root.querySelector('#gd-newkey-box'));
      if (r && r.repoUrl) root.querySelector('#gd-url').value = r.repoUrl; // a key needs the SSH URL
      b.disabled = false; gdKeyUsed();
    });
    root.querySelector('#gd-test')?.addEventListener('click', async (e) => {
      const tb = e.currentTarget;
      const keyId = root.querySelector('#gd-key')?.value;
      const repoUrl = root.querySelector('#gd-url').value.trim();
      if (!keyId || !repoUrl) { showToast('Pick a key and enter the SSH repo URL', 'warning'); return; }
      tb.disabled = true; tb.textContent = 'Testing...';
      // tested where the clone runs: on the SSH server, unless the files are kept in DockGate
      const where = remote && (readPlace() || {}).place !== 'dockgate' ? 'server' : 'dockgate';
      try { const r = await API.post(`/ssh-keys/${keyId}/test`, { repoUrl, where }); showToast(`✓ Key works - the repository answers ${r.where === 'DockGate' ? 'DockGate' : r.where}`, 'success', 5000); }
      catch (err) { showToast(err.message, 'error', 9000); }
      finally { tb.disabled = false; tb.textContent = 'Test key ↔ repo'; }
    });
    root.querySelector('#gd-url').addEventListener('input', (e) => {
      const nameInput = root.querySelector('#gd-name');
      if (!nameInput.value) {
        const repo = (e.target.value.split('/').pop() || '').replace(/\.git$/, '');
        if (repo) nameInput.value = repo.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
      }
    });
    const footer = root.querySelector('#modal-footer');
    
    const btnCloneOnly = document.createElement('button');
    btnCloneOnly.className = 'btn btn-secondary';
    btnCloneOnly.innerHTML = '📦 Clone only (Stage)';
    btnCloneOnly.title = 'Clone the repository and register it without starting containers - start later from the list';
    
    const btnDeploy = document.createElement('button');
    btnDeploy.className = 'btn btn-primary';
    btnDeploy.innerHTML = '🚀 Clone &amp; Deploy...';
    btnDeploy.title = 'Clone and choose what to deploy immediately';
    
    footer.appendChild(btnCloneOnly);
    footer.appendChild(btnDeploy);

    const runGitFlow = async (autoUp) => {
      const project = root.querySelector('#gd-name').value.trim();
      const repoUrl = root.querySelector('#gd-url').value.trim();
      if (!project || !repoUrl) { showToast('Repo URL and project name are required', 'warning'); return; }
      const useKey = authSel.value === 'sshkey';
      const keyId = useKey ? (root.querySelector('#gd-key')?.value || '') : '';
      if (useKey && !keyId) { showToast('Select an SSH key (or create one in Servers > SSH Keys)', 'warning'); return; }
      
      btnCloneOnly.disabled = true;
      btnDeploy.disabled = true;
      if (autoUp) btnDeploy.textContent = 'Cloning...';
      else btnCloneOnly.textContent = 'Cloning...';

      const reset = () => {
        btnCloneOnly.disabled = false;
        btnDeploy.disabled = false;
        btnCloneOnly.innerHTML = '📦 Clone only (Stage)';
        btnDeploy.innerHTML = '🚀 Clone &amp; Deploy...';
      };

      let stagedId = null; // the clone of step 1: given back when the window gives up on it
      try {
        const target = remote ? { mode: 'remote', remotePath: (root.querySelector('#gd-rpath')?.value || '').trim(), ...(readPlace() || {}) } : readPlace();
        const prep = await API.post('/compose/deploy-git-prepare', {
          project, repoUrl, branch: root.querySelector('#gd-branch').value.trim(),
          token: useKey ? '' : root.querySelector('#gd-token').value, keyId, target,
        });
        stagedId = prep.uploadId;
        const files = prep.files || [];
        if (!files.length) {
          if (!autoUp) {
            const plan = { createNets: [], stacks: [{ name: project, composeFile: 'compose.yaml', services: [], build: false, noCache: false, pull: false, noDeps: false }] };
            const fin = await API.post('/compose/deploy-folder-finish', { uploadId: prep.uploadId, up: false, plan });
            m.close();
            if (fin && fin.jobId) openDeployLog(fin.jobId, project);
            showToast(`✓ Cloned & registered "${project}". You can pull code or edit compose files anytime.`, 'success', 7000);
            render();
            return;
          } else {
            showToast('No docker-compose files found in the repo. Use "📦 Clone only (Stage)" to connect repository without starting containers.', 'warning', 9000);
            API.post('/compose/deploy-folder-abort', { uploadId: prep.uploadId }).catch(() => {});
            reset();
            return;
          }
        }

        if (!autoUp && files.length === 1) {
          // Single-stack Clone Only: stage directly without requiring another modal popup!
          const f = files[0];
          const plan = { createNets: f.externalNets || [], stacks: [{ name: project, composeFile: f.absFile || f.path, services: [], build: f.hasBuild, noCache: false, pull: false, noDeps: false }] };
          const fin = await API.post('/compose/deploy-folder-finish', { uploadId: prep.uploadId, up: false, plan });
          m.close();
          if (fin && fin.jobId) openDeployLog(fin.jobId, project);
          showToast(`✓ Cloned & registered "${project}". You can start it anytime with "Up".`, 'success', 7000);
          render();
          return;
        }

        // Multi-stack or Deploy mode: open plan picker
        if (autoUp) btnDeploy.textContent = 'Choose...';
        else btnCloneOnly.textContent = 'Choose...';

        // A choice the server refuses for a reason that can be fixed here (a stack name that exists, a compose file
        // that does not parse) keeps the clone: the picker opens again. It used to end in "Upload session expired".
        let plan, fin;
        for (;;) {
          plan = await chooseDeployPlan(files, project);
          if (!plan) {
            API.post('/compose/deploy-folder-abort', { uploadId: prep.uploadId }).catch(() => {});
            reset();
            return;
          }
          try { fin = await API.post('/compose/deploy-folder-finish', { uploadId: prep.uploadId, up: plan.up, plan }); break; }
          catch (e) {
            if (!(e.data && e.data.sessionKept)) throw e;
            showToast(`${e.message} - choose again, the repository is already cloned.`, 'error', 12000);
          }
        }
        stagedId = null; // the deploy job owns the clone now
        m.close();
        if (fin && fin.jobId) openDeployLog(fin.jobId, project);
        showToast(plan.up ? 'Deploying - watch the live console. Auto-redeploy webhook ready.' : `✓ Cloned & staged "${project}". Start stacks from list when ready.`, 'info', 7000);
        render();
      } catch (e) {
        // a step-2 refusal outside the picker keeps the clone on the server: this window gives it back
        if (stagedId && e.data && e.data.sessionKept) { API.post('/compose/deploy-folder-abort', { uploadId: stagedId }).catch(() => {}); stagedId = null; }
        if (e.data?.projectExists || /already exists/i.test(e.message)) {
          showConfirm('Project Already Exists', `Project "<strong>${escapeHtml(project)}</strong>" is already registered in DockGate.<br><br>Pull the newest commit of this project and start it again now?`, async () => {
            m.close();
            try {
              const r = await API.post(`/compose/${project}/git-sync`, {});
              if (r && r.jobId) openDeployLog(r.jobId, project);
              showToast(`⚡ Syncing & deploying "${project}" from Git...`, 'info', 4000);
              render();
            } catch (err) { showToast(err.message, 'error', 9000); }
          });
        } else {
          showToast(e.message, 'error', 12000);
        }
        reset();
      }
    };

    btnCloneOnly.addEventListener('click', () => runGitFlow(false));
    btnDeploy.addEventListener('click', () => runGitFlow(true));
  }

  // Remote folder picker - navigate the active server's directory tree and pick a parent folder.
  async function openRemoteFolderPicker(onPick) {
    let cwd = '/';
    try { const ctx = await API.get('/files/context'); cwd = ctx.home || '/'; } catch (e) {}
    const m = showModal('Choose a folder on the server', `
      <div class="text-xs text-muted mb-2">Open a folder, then <strong>Select</strong> it - the project folder is created inside the selected folder.</div>
      <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px">
        <button class="btn btn-xs btn-secondary" id="rp-up">⬆ Up</button>
        <code id="rp-path" class="text-xs" style="flex:1;word-break:break-all"></code>
      </div>
      <div id="rp-list" style="max-height:48vh;overflow-y:auto;border:1px solid var(--border);border-radius:6px"></div>`,
      [{ label: 'Cancel', className: 'btn btn-secondary' }]);
    const root = m.overlay;
    const sel = document.createElement('button'); sel.className = 'btn btn-primary'; sel.textContent = 'Select this folder';
    root.querySelector('#modal-footer').appendChild(sel);
    sel.addEventListener('click', () => { m.close(); onPick(cwd); });
    const parentOf = (p) => { if (!p || p === '/') return '/'; const i = p.replace(/\/$/, '').lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };
    root.querySelector('#rp-up').addEventListener('click', () => { cwd = parentOf(cwd); load(); });
    async function load() {
      const list = root.querySelector('#rp-list');
      list.innerHTML = '<div class="text-muted text-sm" style="padding:10px">Loading...</div>';
      try {
        const d = await API.get(`/files?path=${encodeURIComponent(cwd)}`);
        cwd = d.path;
        root.querySelector('#rp-path').textContent = cwd;
        const dirs = (d.entries || []).filter(e => e.type === 'dir');
        list.innerHTML = dirs.length
          ? dirs.map(e => `<div class="rp-dir" data-d="${escapeHtml(e.name)}" style="padding:6px 10px;cursor:pointer">📁 ${escapeHtml(e.name)}</div>`).join('')
          : '<div class="text-muted text-sm" style="padding:10px">No sub-folders here - Select to use this folder.</div>';
        list.querySelectorAll('.rp-dir').forEach(el => el.addEventListener('click', () => { cwd = (cwd === '/' ? '' : cwd) + '/' + el.dataset.d; load(); }));
      } catch (e) { list.innerHTML = `<div class="text-danger" style="padding:10px">${escapeHtml(e.message)}</div>`; }
    }
    load();
  }

  // Adopt from server - register compose file(s) that ALREADY live on the active remote host, IN PLACE (a
  // pointer at their own folder; no upload, no copy). Browse > Scan a folder (recursive, bounded) -> reuse the
  // multi-select chooseDeployPlan picker > POST /adopt-finish -> live deploy log. Adopted projects are
  // delete-safe (the server-side guard never removes the user's folder).
  async function openAdoptFromServer() {
    let cwd = '/', host = 'the server';
    if (isRemoteActive()) {
      try { const ctx = await API.get('/files/context'); cwd = ctx.home || '/'; host = ctx.host || ctx.serverId || 'the server'; } catch (e) { /* start at / */ }
    } else {
      // this host: only inside its stacks folder (the host folder DockGate's container sees - Deploy Phase 3)
      host = 'this host';
      try { const pl = await API.get('/compose/places'); if (!pl.server.available) { showToast(pl.server.reason, 'warning', 9000); return; } cwd = pl.server.folder; } catch (e) { showToast(e.message, 'error'); return; }
    }
    const m = showModal('Adopt from server - pick a folder to scan', `
      <div class="text-xs text-muted mb-2">Browse to a folder on <strong>${escapeHtml(host)}</strong>, then <strong>Scan</strong> it - DockGate finds every existing <code>docker-compose</code> file under it (subfolders included) so you can adopt several at once. The files stay exactly where they are.</div>
      <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px">
        <button class="btn btn-xs btn-secondary" id="ap-up">⬆ Up</button>
        <code id="ap-path" class="text-xs" style="flex:1;word-break:break-all"></code>
      </div>
      <div id="ap-list" style="max-height:44vh;overflow-y:auto;border:1px solid var(--border);border-radius:6px"></div>
      <div id="ap-note" class="text-xs text-muted" style="margin-top:6px"></div>`,
      [{ label: 'Cancel', className: 'btn btn-secondary' }]);
    const root = m.overlay;
    const scanBtn = document.createElement('button');
    scanBtn.className = 'btn btn-primary'; scanBtn.textContent = '🔍 Scan this folder';
    root.querySelector('#modal-footer').appendChild(scanBtn);
    const parentOf = (p) => { if (!p || p === '/') return '/'; const i = p.replace(/\/$/, '').lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };
    root.querySelector('#ap-up').addEventListener('click', () => { cwd = parentOf(cwd); loadDirs(); });
    async function loadDirs() {
      const list = root.querySelector('#ap-list');
      list.innerHTML = '<div class="text-muted text-sm" style="padding:10px">Loading...</div>';
      try {
        const d = await API.get(`/files?path=${encodeURIComponent(cwd)}`);
        cwd = d.path; root.querySelector('#ap-path').textContent = cwd;
        const dirs = (d.entries || []).filter(e => e.type === 'dir');
        list.innerHTML = dirs.length
          ? dirs.map(e => `<div class="ap-dir" data-d="${escapeHtml(e.name)}" style="padding:6px 10px;cursor:pointer">📁 ${escapeHtml(e.name)}</div>`).join('')
          : '<div class="text-muted text-sm" style="padding:10px">No sub-folders here - Scan to search this folder.</div>';
        list.querySelectorAll('.ap-dir').forEach(el => el.addEventListener('click', () => { cwd = (cwd === '/' ? '' : cwd) + '/' + el.dataset.d; loadDirs(); }));
      } catch (e) { list.innerHTML = `<div class="text-danger" style="padding:10px">${escapeHtml(e.message)}</div>`; }
    }
    loadDirs();
    scanBtn.addEventListener('click', async () => {
      scanBtn.disabled = true; scanBtn.textContent = 'Scanning...';
      root.querySelector('#ap-note').textContent = 'Searching for compose files... (bounded scan, may take a few seconds)';
      let scan;
      try { scan = await API.post('/compose/adopt-scan', { root: cwd }); }
      catch (e) { showToast(e.message, 'error', 9000); scanBtn.disabled = false; scanBtn.textContent = '🔍 Scan this folder'; root.querySelector('#ap-note').textContent = ''; return; }
      const files = scan.files || [];
      if (!files.length) { root.querySelector('#ap-note').innerHTML = `<span style="color:var(--warning)">No compose files found under <code>${escapeHtml(scan.root || cwd)}</code>. Browse elsewhere and scan again.</span>`; scanBtn.disabled = false; scanBtn.textContent = '🔍 Scan this folder'; return; }
      if (scan.truncated) showToast('Many compose files found - results were capped. Scan a narrower folder if some are missing.', 'warning', 7000);
      m.close();
      const plan = await chooseDeployPlan(files, null, { adopt: true });
      if (!plan) return; // cancelled - nothing was registered
      try {
        const fin = await API.post('/compose/adopt-finish', { up: plan.up, createNets: plan.createNets, stacks: plan.stacks });
        openDeployLog(fin.jobId, plan.up ? 'Adopt & deploy' : 'Adopt (track)');
        showToast(plan.up ? 'Adopting & deploying - watch the live log.' : 'Adopting (tracking) - watch the live log.', 'info', 5000);
        render();
      } catch (e) { showToast(e.message, 'error', 12000); }
    });
  }

  // Delete a whole project: down (+volumes opt) + remove its files (remote folder / local managed dir).
  function openDeleteGroup({ group: g, stacks }) {
    const left = ProjectGroups.deleteOrder(stacks), total = left.length; // one by one, the one with the Git record last
    UI.dialog({ title: 'Delete the project', saveLabel: 'Delete', danger: true, body: `<div style="display:flex;flex-direction:column;gap:10px">
      <div class="text-sm">Delete <strong>${escapeHtml(g.name)}</strong>, the whole project?</div>
      ${ProjectGroups.deleteText(g, stacks)}
      ${ProjectGroups.filesGo(g, stacks) ? '<label style="display:flex;gap:8px;align-items:flex-start;font-weight:400"><input type="checkbox" id="dpg-files" checked> Remove the project files too</label>' : ''}
      <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400;color:var(--danger,#f85149)"><input type="checkbox" id="dpg-vols"><span>Also delete the data volumes of every stack - <strong>irreversible data loss</strong></span></label>
      <label class="text-xs text-muted" for="dpg-confirm">Type <code style="background:var(--bg-primary);padding:1px 6px;border-radius:4px;border:1px solid var(--border);font-weight:600">${escapeHtml(g.name)}</code> to confirm:</label>
      <input class="input" id="dpg-confirm" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${escapeHtml(g.name)}">
      <div class="ui-sub" id="dpg-say" role="status"></div></div>`,
    onSave: async (ov) => {
      if (ov.querySelector('#dpg-confirm').value.trim() !== g.name) throw new Error(`Type ${g.name} to confirm`);
      const files = ov.querySelector('#dpg-files'), say = ov.querySelector('#dpg-say');
      const qs = `volumes=${ov.querySelector('#dpg-vols').checked ? 1 : 0}&files=${files && files.checked ? 1 : 0}`;
      while (left.length) { // what failed stays first in the line: Delete again goes on from there
        say.textContent = `Deleting ${left[0].name} (${total - left.length + 1} of ${total})...`;
        try { await API.del(`/compose/${encodeURIComponent(left[0].name)}?${qs}`); }
        catch (e) { say.textContent = left.length < total ? `${total - left.length} of ${total} stacks are deleted.` : ''; throw new Error(`${left[0].name} was not deleted: ${e.message}`, { cause: e }); }
        left.shift();
      }
      showToast(`Deleted ${g.name}: ${stacks.map(p => p.name).join(', ')}`);
      if (params.repo) Router.navigate('deploy', { tab: 'compose' }); else render();
    } });
  }

  function openDeleteProject(project, isRemote, isAdopted) {
    // one stack of several: the checkout is the others' too - it goes with the last of them, or with the whole project
    const g = (rowsNow.find(p => p.name === project) || {}).group, rest = g ? g.stacks.filter(x => x !== project) : [];
    const body = `<div style="display:flex;flex-direction:column;gap:10px">
      ${serverContextBanner()}
      <div class="text-sm">Delete ${g ? 'the stack' : 'project'} <strong>${escapeHtml(project)}</strong>${g ? ` of ${escapeHtml(g.name)}` : ''}?</div>
      ${g ? `<div class="text-sm">${rest.map(x => `<b>${escapeHtml(x)}</b>`).join(', ')} ${rest.length === 1 ? 'stays' : 'stay'} as ${rest.length === 1 ? 'it is' : 'they are'}, and so do the files in <span class="td-mono">${escapeHtml(g.dir)}</span>: ${rest.length === 1 ? 'it uses' : 'they use'} them.${g.record ? ' An update of the project does not start this stack again.' : ''}</div>` : ''}
      ${isAdopted ? `<div class="card" style="padding:8px 10px;background:var(--accent-dim);font-size:12px">📌 <strong>Adopted in place.</strong> DockGate will stop the containers (<code>down</code>) and untrack the project, but <strong>never deletes your folder on the server</strong> - the files are yours.</div>` : ''}
      <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400"><input type="checkbox" id="del-down" checked disabled> Stop &amp; remove containers (<code>docker compose down</code>)</label>
      ${g ? '' : isAdopted
        ? `<label style="display:flex;gap:8px;align-items:flex-start;font-weight:400;opacity:.55"><input type="checkbox" id="del-files" disabled> Remove the project files - <strong>disabled for adopted projects</strong> (your folder is never deleted)</label>`
        : `<label style="display:flex;gap:8px;align-items:flex-start;font-weight:400"><input type="checkbox" id="del-files" checked> Remove the project files ${isRemote ? '(the folder on the remote server)' : '(DockGate-managed files)'}</label>`}
      <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400;color:var(--danger,#f85149)"><input type="checkbox" id="del-vols"> Also delete data volumes - <strong>irreversible data loss</strong></label>
      <label class="text-xs text-muted" style="display:block;margin-top:4px">Type <code style="background:var(--bg-primary);padding:1px 6px;border-radius:4px;border:1px solid var(--border);font-weight:600">${escapeHtml(project)}</code> to confirm:</label>
      <input class="input" id="del-confirm" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="${escapeHtml(project)}" style="width:100%;margin-top:6px" />
    </div>`;
    const m = showModal('Delete project', body, [{ label: 'Cancel', className: 'btn btn-secondary' }]);
    const root = m.overlay;
    const btn = document.createElement('button'); btn.className = 'btn btn-danger'; btn.textContent = 'Delete';
    btn.disabled = true; btn.style.opacity = '0.5'; btn.style.cursor = 'not-allowed';
    root.querySelector('#modal-footer').appendChild(btn);
    const delInput = root.querySelector('#del-confirm');
    const delMatches = () => delInput.value.trim() === project;
    const delSync = () => { const ok = delMatches(); btn.disabled = !ok; btn.style.opacity = ok ? '1' : '0.5'; btn.style.cursor = ok ? 'pointer' : 'not-allowed'; };
    delInput.addEventListener('input', delSync);
    delInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && delMatches()) { e.preventDefault(); btn.click(); } });
    setTimeout(() => delInput.focus(), 50);
    btn.addEventListener('click', async () => {
      if (!delMatches()) return;
      btn.disabled = true; btn.textContent = 'Deleting...';
      const vols = root.querySelector('#del-vols').checked ? 1 : 0;
      // a stack of several: DockGate keeps the files while another one uses them; a checkout made by hand is never removed
      const files = g ? (g.record ? 1 : 0) : root.querySelector('#del-files').checked ? 1 : 0;
      try {
        const done = await API.del(`/compose/${project}?volumes=${vols}&files=${files}`);
        // a clone shared by the stacks of one deploy stays for the others: say so, it was asked to be removed
        const kept = done && done.keptFiles;
        if (kept && !g) showToast(`Deleted "${project}". Its files stay in ${kept.folder}: ${kept.sharedWith.join(', ')} ${kept.sharedWith.length === 1 ? 'uses' : 'use'} them - they go with the last of these stacks.`, 'info', 14000);
        else showToast(`Deleted "${project}"`);
        m.close();
        render();
      } catch (e) { showToast(e.message, 'error', 11000); btn.disabled = false; btn.textContent = 'Delete'; }
    });
  }

  function openBulkDeleteProject(projs) {
    const hasAdopted = projs.some(p => p.isAdopted);
    const body = `<div style="display:flex;flex-direction:column;gap:10px">
      ${serverContextBanner()}
      <div class="text-sm">Delete <strong>${projs.length}</strong> selected project(s)?</div>
      ${hasAdopted ? `<div class="card" style="padding:8px 10px;background:var(--accent-dim);font-size:12px">📌 <strong>Includes adopted projects.</strong> DockGate will stop the containers and untrack them, but <strong>never deletes your folder on the server</strong>.</div>` : ''}
      <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400"><input type="checkbox" id="bdel-down" checked disabled> Stop &amp; remove containers (<code>docker compose down</code>)</label>
      <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400"><input type="checkbox" id="bdel-files" checked> Remove project files (ignored for adopted projects)</label>
      <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400;color:var(--danger,#f85149)"><input type="checkbox" id="bdel-vols"> Also delete data volumes - <strong>irreversible data loss</strong></label>
      <label class="text-xs text-muted" style="display:block;margin-top:4px">Type <code style="background:var(--bg-primary);padding:1px 6px;border-radius:4px;border:1px solid var(--border);font-weight:600">DELETE</code> to confirm:</label>
      <input class="input" id="bdel-confirm" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="DELETE" style="width:100%;margin-top:6px" />
      <div id="bdel-progress" class="text-sm" style="margin-top:10px;display:none;color:var(--accent)"></div>
    </div>`;
    const m = showModal('Bulk Delete Projects', body, [{ label: 'Cancel', className: 'btn btn-secondary' }]);
    const root = m.overlay;
    const btn = document.createElement('button'); btn.className = 'btn btn-danger'; btn.textContent = 'Delete Selected';
    btn.disabled = true; btn.style.opacity = '0.5'; btn.style.cursor = 'not-allowed';
    root.querySelector('#modal-footer').appendChild(btn);
    const delInput = root.querySelector('#bdel-confirm');
    const delMatches = () => delInput.value.trim() === 'DELETE';
    const delSync = () => { const ok = delMatches(); btn.disabled = !ok; btn.style.opacity = ok ? '1' : '0.5'; btn.style.cursor = ok ? 'pointer' : 'not-allowed'; };
    delInput.addEventListener('input', delSync);
    delInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && delMatches()) { e.preventDefault(); btn.click(); } });
    setTimeout(() => delInput.focus(), 50);

    btn.addEventListener('click', async () => {
      if (!delMatches()) return;
      btn.disabled = true; btn.textContent = 'Deleting...'; delInput.disabled = true;
      const fCb = root.querySelector('#bdel-files'); fCb.disabled = true;
      const vCb = root.querySelector('#bdel-vols'); vCb.disabled = true;
      
      const vols = vCb.checked ? 1 : 0;
      const filesChecked = fCb.checked;
      const prog = root.querySelector('#bdel-progress');
      prog.style.display = 'block';

      projs = ProjectGroups.deleteOrder(projs.map(p => ({ ...p, group: (rowsNow.find(x => x.name === p.name) || {}).group })));
      let success = 0, fails = 0;
      for (let i = 0; i < projs.length; i++) {
        const p = projs[i];
        prog.textContent = `Deleting ${i+1}/${projs.length}: ${escapeHtml(p.name)}...`;
        const files = (filesChecked && !p.isAdopted && !(p.group && !p.group.record)) ? 1 : 0; // a checkout made by hand stays
        try {
          await API.del(`/compose/${p.name}?volumes=${vols}&files=${files}`);
          success++;
        } catch(e) {
          fails++;
          showToast(`Failed to delete "${p.name}": ${e.message}`, 'error', 7000);
        }
      }
      
      m.close();
      if (success > 0) showToast(`Successfully deleted ${success} project(s)`);
      if (fails > 0) showToast(`${fails} project(s) failed to delete`, 'error');
      render();
    });
  }

  // Phase 1 - browse/edit ALL files of a managed project (Dockerfile, .dockerignore, .env, configs...)
  function fileIcon(f, composeFile) {
    if (f.type === 'dir') return '📁';
    if (f.path === composeFile) return '🐳';
    const n = f.path.split('/').pop().toLowerCase();
    if (n === 'dockerfile' || n.endsWith('.dockerfile')) return '📦';
    if (n === '.dockerignore' || n === '.gitignore') return '🚫';
    if (n === '.env' || n.startsWith('.env')) return '🔑';
    return '📄';
  }
  function openFileEditor(project, filePath, content, onSave) {
    const m = showModal(`Edit - ${escapeHtml(filePath)}`, `<textarea id="pf-edit" class="input" spellcheck="false" style="width:100%;height:50vh;font-family:var(--font-mono,monospace);font-size:13px;white-space:pre;overflow:auto"></textarea>`, [{ label: 'Cancel', className: 'btn btn-secondary' }]);
    const root = m.overlay;
    root.querySelector('#pf-edit').value = content; // set via value (avoids HTML-escaping issues)
    const save = document.createElement('button'); save.className = 'btn btn-primary'; save.textContent = 'Save';
    root.querySelector('#modal-footer').appendChild(save);
    save.addEventListener('click', async () => {
      save.disabled = true; save.textContent = 'Saving...';
      try {
        await API.put(`/compose/${project}/filecontent`, { path: filePath, content: root.querySelector('#pf-edit').value });
        showToast('Saved');
        m.close();
        if (onSave) onSave();
      } catch (e) { showToast(e.message, 'error', 9000); save.disabled = false; save.textContent = 'Save'; }
    });
  }
  async function editFileFromTree(project, filePath, onSave) {
    try {
      const d = await API.get(`/compose/${project}/filecontent?path=${encodeURIComponent(filePath)}`);
      if (d.isBinary) { showToast(`Binary file (${formatBytes(d.size)}) - not editable here`, 'warning', 4000); return; }
      openFileEditor(project, filePath, d.content, onSave);
    } catch (e) { showToast(e.message, 'error'); }
  }
  async function openProjectFiles(project, target) {
    // Lazy, ONE-folder-at-a-time browser (like the File Manager page) - fast even for projects with
    // node_modules / data-volume dirs, because it never recursively walks the whole tree over SFTP.
    let cwd = '';          // project-relative folder we're viewing
    let composeFile = null;
    const filesBody = `
      <div class="text-xs text-muted mb-2">Project files (Dockerfile, .env, configs...). Click a folder to open it. The compose file is editable here.</div>
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
        <button class="btn btn-xs btn-secondary" id="pf-up" title="Up one level">⬆</button>
        <div id="pf-crumb" style="flex:1;font-family:var(--font-mono,monospace);font-size:12px;overflow-x:auto;white-space:nowrap">/</div>
        <button class="btn btn-xs btn-secondary" id="pf-refresh" title="Refresh">${Icons.refresh}</button>
      </div>
      <div id="pf-list" style="max-height:${target ? 'none' : '54vh'};overflow-y:auto"><div class="text-muted text-sm" style="padding:14px">Loading...</div></div>`;
    let root;
    const newBtn = document.createElement('button'); newBtn.className = 'btn btn-secondary btn-sm'; newBtn.textContent = '+ New file';
    if (target) { target.innerHTML = filesBody; root = target; root.querySelector('#pf-refresh').after(newBtn); }
    else { root = showModal(`Files - ${escapeHtml(project)}`, filesBody, [{ label: 'Close', className: 'btn btn-secondary' }]).overlay; root.querySelector('#modal-footer').prepend(newBtn); }
    newBtn.addEventListener('click', () => {
      const name = prompt('New file name (in the current folder), e.g. Dockerfile or app.conf');
      if (!name || !name.trim()) return;
      const full = cwd ? cwd + '/' + name.trim().replace(/^\/+/, '') : name.trim().replace(/^\/+/, '');
      openFileEditor(project, full, '', list);
    });
    const parentOf = (p) => { if (!p) return ''; const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
    root.querySelector('#pf-up').addEventListener('click', () => { cwd = parentOf(cwd); list(); });
    root.querySelector('#pf-refresh').addEventListener('click', list);
    function rowHtml(e) {
      const full = cwd ? cwd + '/' + e.name : e.name;
      if (e.type === 'dir') {
        return `<div style="display:flex;align-items:center;gap:8px;padding:6px 0"><span>📁</span><a href="#" data-cd="${escapeHtml(e.name)}" class="td-mono text-sm" style="flex:1;text-decoration:none;cursor:pointer">${escapeHtml(e.name)}/</a></div>`;
      }
      const isCompose = full === composeFile;
      return `<div style="display:flex;align-items:center;gap:8px;padding:6px 0">
        <span>${fileIcon({ type: 'file', path: full }, composeFile)}</span>
        <span class="td-mono text-sm" style="flex:1;overflow:hidden;text-overflow:ellipsis">${escapeHtml(e.name)}${isCompose ? ' <span class="badge badge-running" style="font-size:9px">compose</span>' : ''}</span>
        <span class="text-xs text-muted">${formatBytes(e.size)}</span>
        <button class="btn btn-xs btn-secondary" data-edit-file="${escapeHtml(full)}">Edit</button>
        ${isCompose ? '' : `<button class="btn btn-xs btn-ghost text-danger" data-del-file="${escapeHtml(full)}">${Icons.trash}</button>`}
      </div>`;
    }
    async function list() {
      const el = root.querySelector('#pf-list');
      if (!el) return;
      el.innerHTML = '<div class="text-muted text-sm" style="padding:14px">Loading...</div>';
      let d;
      try { d = await API.get(`/compose/${project}/dir?sub=${encodeURIComponent(cwd)}`); }
      catch (e) { if (root.querySelector('#pf-list')) el.innerHTML = `<div class="text-danger text-sm" style="padding:14px">${escapeHtml(e.message)}</div>`; return; }
      if (!root.querySelector('#pf-list')) return; // modal closed during the fetch
      composeFile = d.composeFile;
      const crumb = root.querySelector('#pf-crumb'); if (crumb) crumb.textContent = '/' + cwd;
      el.innerHTML = (d.entries || []).length ? d.entries.map(rowHtml).join('') : '<div class="text-muted text-sm" style="padding:14px">Empty folder.</div>';
      el.querySelectorAll('[data-cd]').forEach(a => a.addEventListener('click', (ev) => { ev.preventDefault(); cwd = cwd ? cwd + '/' + a.dataset.cd : a.dataset.cd; list(); }));
      el.querySelectorAll('[data-edit-file]').forEach(b => b.addEventListener('click', () => editFileFromTree(project, b.dataset.editFile, list)));
      el.querySelectorAll('[data-del-file]').forEach(b => b.addEventListener('click', () => {
        showDeleteConfirm('Delete file', { message: `Delete "${escapeHtml(b.dataset.delFile)}"?`, phrase: b.dataset.delFile, onConfirm: async () => {
          try { await API.del(`/compose/${project}/filecontent?path=${encodeURIComponent(b.dataset.delFile)}`); showToast('Deleted'); list(); }
          catch (e) { showToast(e.message, 'error'); }
        } });
      }));
    }
    list();
  }

  // #2-A v2 - upload a project folder FILE BY FILE (staging session) with a live "uploaded n / total"
  // list, then finish -> validate -> compose up. opts.update = re-upload an existing remote project to
  // its stored folder + rebuild (project name & path locked; optional clean replace).
  // Small picker: choose which services to (re)build. Returns chosen names, [] for "all", or null if cancelled.
  function chooseServices(services, project, verb) {
    return new Promise((resolve) => {
      const list = (services || []).filter(Boolean);
      if (!list.length) return resolve([]); // services unknown -> act on the whole project
      let settled = false;
      const settle = (v) => { if (settled) return; settled = true; resolve(v); };
      const rows = list.map(s => `<label style="display:block;margin:5px 0;font-size:13px"><input type="checkbox" class="cs-svc" value="${escapeHtml(s)}" checked> ${escapeHtml(s)}</label>`).join('');
      const body = `<div class="text-xs text-muted" style="margin-bottom:8px">${verb || 'Rebuild'} which services of <b>${escapeHtml(project)}</b>? Unchecked services are left running, untouched (<code>--no-deps</code>).</div>${rows}`;
      const m = showModal(`${verb || 'Rebuild'} services`, body, [{ label: 'Cancel', className: 'btn btn-secondary', onClick: () => settle(null) }]);
      const r = m.overlay;
      r.querySelector('.modal-close').onclick = () => { settle(null); m.close(); };
      backdropClose(r, () => { settle(null); m.close(); });
      const go = document.createElement('button');
      go.className = 'btn btn-primary'; go.textContent = verb || 'Rebuild';
      r.querySelector('#modal-footer').appendChild(go);
      go.onclick = () => {
        const chosen = [...r.querySelectorAll('.cs-svc')].filter(x => x.checked).map(x => x.value);
        if (!chosen.length) return showToast('Select at least one service', 'warning');
        settle(chosen.length === list.length ? [] : chosen); // all selected -> [] (whole project, no --no-deps)
        m.close();
      };
    });
  }

  // Rebuild picker: scan the project for ALL compose files (any name/location) + services, let the user pick
  // which file(s)/services to rebuild + flags, with a live command preview. Returns a plan { stacks:[...] } or null.
  async function chooseRebuildPlan(project) {
    const loading = showModal(`Rebuild - ${escapeHtml(project)}`, `<div class="text-sm text-muted">Scanning the project for compose files...</div>`, [{ label: 'Cancel', className: 'btn btn-secondary' }]);
    let scan;
    try { scan = await API.get(`/compose/${encodeURIComponent(project)}/compose-files`); }
    catch (e) { loading.close(); showModal('Rebuild', `<div class="text-sm" style="color:var(--danger);white-space:pre-wrap;word-break:break-all">${escapeHtml(e.message)}</div>`, [{ label: 'Close', className: 'btn btn-secondary' }]); return null; }
    loading.close();
    if (!scan || !scan.ok || !(scan.files || []).length) { showModal('Rebuild', `<div class="text-sm">${escapeHtml((scan && scan.reason) || 'No compose files found for this project.')}</div>`, [{ label: 'Close', className: 'btn btn-secondary' }]); return null; }
    return new Promise((resolve) => {
      const where = scan.remote ? ' <span class="text-xs text-muted">(on remote server)</span>' : '';
      const fileRows = scan.files.map((f, i) => {
        const svcChecks = (f.services || []).length
          ? f.services.map(s => `<label style="display:inline-flex;align-items:center;gap:4px;margin:2px 10px 2px 0;font-size:12px"><input type="checkbox" class="rb-svc" data-fi="${i}" value="${escapeHtml(s)}" ${f.current ? 'checked' : ''}> ${escapeHtml(s)}</label>`).join('')
          : '<span class="text-xs text-muted">no services parsed</span>';
        return `<div class="card" style="padding:10px;margin-bottom:8px;background:var(--bg-primary)">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:2px"><code style="font-size:12px">${escapeHtml(f.path)}</code>${f.current ? '<span class="badge badge-running" style="font-size:10px">current</span>' : ''}</div>
          <div class="text-xs text-muted" style="margin-bottom:6px;word-break:break-all">📁 <code>${escapeHtml(f.file)}</code></div>
          <div>${svcChecks}</div></div>`;
      }).join('');
      const body = `
        <div class="text-xs text-muted" style="margin-bottom:8px">Pick which services to rebuild, in which compose file${where}. Found <b>${scan.files.length}</b> file(s) (source: <b>${escapeHtml(scan.source || 'scan')}</b>) under <code>${escapeHtml(scan.scanRoot || '')}</code>. Unticked services stay untouched (<code>--no-deps</code>).</div>
        ${fileRows}
        <div style="display:flex;gap:16px;margin:6px 0 8px;flex-wrap:wrap">
          <label style="font-size:12px"><input type="checkbox" id="rb-force"> force-recreate</label>
          <label style="font-size:12px"><input type="checkbox" id="rb-nocache"> no-cache (clean build)</label>
        </div>
        <div class="text-xs text-muted" style="margin-bottom:2px">Command preview:</div>
        <pre id="rb-preview" class="logs-viewer" style="font-size:11px;white-space:pre-wrap;word-break:break-all;margin:0;max-height:130px;overflow:auto"></pre>`;
      const m = showModal(`Rebuild - ${escapeHtml(project)}`, body, [{ label: 'Cancel', className: 'btn btn-secondary', onClick: () => resolve(null) }]);
      const root = m.overlay;
      root.querySelector('.modal-close').onclick = () => { resolve(null); m.close(); };
      backdropClose(root, () => { resolve(null); m.close(); });
      const collect = () => {
        const force = root.querySelector('#rb-force').checked, noCache = root.querySelector('#rb-nocache').checked;
        return scan.files.map((f, i) => {
          const services = [...root.querySelectorAll(`.rb-svc[data-fi="${i}"]`)].filter(x => x.checked).map(x => x.value);
          if (!services.length) return null;
          const all = (f.services || []).length === services.length;
          return { file: f.file, base: f.path.split('/').pop(), services: all ? [] : services, noCache, force };
        }).filter(Boolean);
      };
      const preview = () => {
        const stacks = collect();
        root.querySelector('#rb-preview').textContent = stacks.length
          ? stacks.map(s => `docker compose -p ${project} -f ${s.base}${s.noCache ? '  (build --no-cache first)' : ''} up -d --build${s.force ? ' --force-recreate' : ''}${s.services.length ? ' --no-deps ' + s.services.join(' ') : ''}`).join('\n')
          : '(tick at least one service)';
      };
      root.querySelectorAll('.rb-svc, #rb-force, #rb-nocache').forEach(el => el.addEventListener('change', preview));
      preview();
      const go = document.createElement('button');
      go.className = 'btn btn-primary'; go.textContent = 'Rebuild';
      root.querySelector('#modal-footer').appendChild(go);
      go.onclick = () => {
        const stacks = collect();
        if (!stacks.length) return showToast('Tick at least one service to rebuild', 'warning');
        resolve({ stacks: stacks.map(s => ({ file: s.file, services: s.services, noCache: s.noCache, force: s.force })) });
        m.close();
      };
    });
  }

  // A clickable "?" help badge (opens the folder-deploy guide). Wire its click after the modal mounts.
  function helpBadge(id, label) {
    return `<button type="button" id="${id}" title="How folder deploy works" style="display:inline-flex;align-items:center;justify-content:center;gap:5px;height:20px;padding:0 8px;border-radius:10px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-secondary);font-size:11px;font-weight:600;cursor:pointer;line-height:1">
      <span style="display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border-radius:50%;background:var(--accent);color:#fff;font-weight:700">?</span>${label ? ' ' + label : ''}</button>`;
  }

  // The full "how to use folder deploy" guide - opened by the "?" badges.
  // Explains the per-stack build flags (build / no-cache / pull / no-deps) - opened from the "?" in the picker.
  function openFlagHelp() {
    showModal('Build flags - what they mean', `
      <div style="display:flex;flex-direction:column;gap:11px;font-size:13px;line-height:1.5">
        <div><strong>build</strong> - Rebuild the image from the <code>Dockerfile</code> before starting (instead of reusing the existing image). <strong>Tick when the code changed.</strong></div>
        <div><strong>no-cache</strong> - Build <strong>without Docker's cache</strong>, every layer from scratch. A clean but <strong>slow</strong> rebuild - only if the cache is stale. Usually leave off.</div>
        <div><strong>pull</strong> - Pull the latest <strong>base images</strong> (<code>FROM node:20</code> ...) before building/starting. Only for a fresh base image. Usually leave off.</div>
        <div><strong>no-deps</strong> - Touch <strong>only the selected service(s)</strong> - don't start/recreate their dependencies (database, backend...). <strong>Protects data</strong> - tick it to update one service without restarting the rest.</div>
      </div>`, [{ label: 'Got it', className: 'btn btn-primary' }]);
  }

  function openDeployHelp() {
    const body = `<div style="font-size:13px;line-height:1.6;max-height:62vh;overflow:auto;padding-right:4px">
      <p style="margin-top:0;color:var(--text-secondary)">DockGate ships your project folder to the target (your local Docker, or a remote SSH host if one is active in the header) and runs <code>docker compose</code> on it - with a live, per-step terminal so you see exactly what happens.</p>

      <h4 style="margin:14px 0 4px">1, Pick the folder</h4>
      <ul style="margin:0;padding-left:18px">
        <li>Select your project's <b>root folder</b>. Files upload one by one (<code>.git</code> and <code>node_modules</code> are skipped).</li>
        <li><b>~1 GB limit</b> (single file up to ~384 MB). If you hit it, exclude build output (<code>.next</code>, <code>dist</code>, large assets) before deploying.</li>
        <li><b>Local vs remote:</b> with a remote SSH server active in the header, files are uploaded to <i>that server</i> and run there (bind-mounts &amp; builds resolve on the remote). Otherwise they run on local Docker.</li>
      </ul>

      <h4 style="margin:14px 0 4px">2, Choose what to deploy</h4>
      <p style="margin:0 0 6px">After upload, DockGate scans for <b>every</b> compose file (any <code>*.yml</code>/<code>*.yaml</code> that defines <code>services:</code> - including subfolders and non-standard names like <code>docker-compose.app.yml</code>). Each file becomes a card:</p>
      <ul style="margin:0;padding-left:18px">
        <li><b>Include checkbox</b> - tick the compose file(s) to deploy. <b>Each file = its own stack</b> (its own compose project), deployed top -> bottom.</li>
        <li><b>Services</b> - tick which to start. All ticked = deploy everything; tick a subset to start only those.</li>
        <li><b>build</b> - build images from the Dockerfile first (<code>--build</code>).</li>
        <li><b>no-cache</b> - rebuild from scratch, ignoring the build cache.</li>
        <li><b>pull</b> - pull the newest images first (<code>--pull always</code>).</li>
        <li><b>no-deps</b> - start only the chosen services, don't auto-start their <code>depends_on</code>.</li>
        <li><b>name</b> - the compose <b>project name</b> for this stack (how it shows in the Compose list). Editable.</li>
      </ul>
      <p style="margin:6px 0 0"><b>External networks</b> - if a selected compose uses an <code>external:</code> network, it's listed at the top. Leave it ticked and DockGate <b>creates it before</b> the stacks start, so the deploy won't fail with "network not found".</p>

      <h4 style="margin:14px 0 4px">3, Deploy</h4>
      <p style="margin:0">Click <b>Deploy</b>. The <b>Deploys</b> console shows each step - ensure network, then each stack - going <code>- pending -> ⏳ running -> ✓ done / ✗ failed</code>, with the live <code>docker compose</code> output in a real terminal. You can close the modal; the deploy keeps running on the server. Re-open it anytime from <b>Deploys -> view log</b>.</p>

      <h4 style="margin:14px 0 4px">Three folders, each with its own compose?</h4>
      <p style="margin:0">That's the multi-stack case: select all three in the picker, give each a name, tick a shared external network if they use one, and they deploy in order as three separate projects.</p>

      <h4 style="margin:14px 0 4px">Tips</h4>
      <ul style="margin:0 0 4px;padding-left:18px">
        <li>"No services parsed" means the file's <code>${'${VAR}'}</code> couldn't resolve (e.g. a missing <code>.env</code>) - it still deploys, just with all services.</li>
        <li>To re-deploy later, use the stack's <b>Rebuild</b> / <b>Update</b> in the Compose list.</li>
        <li>Secrets you upload (<code>.env</code>, certs) pass through DockGate - only deploy folders you trust over a trusted network.</li>
      </ul>
    </div>`;
    showModal('Deploy from folder - guide', body, [{ label: 'Got it', className: 'btn btn-primary' }]);
  }

  // After an upload is scanned, let the user PICK which compose file(s) to deploy, which services, and how
  // to build. Each compose file = its own stack (own project). Resolves to a plan, or null if cancelled.
  function chooseDeployPlan(files, defaultProject, opts = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (v) => { if (settled) return; settled = true; resolve(v); };
      const aware = Array.isArray(opts.affectedStacks);   // change-aware redeploy: only changed stacks pre-checked
      const affected = new Set(opts.affectedStacks || []);
      const isOn = (f) => opts.adopt ? !f.alreadyManaged : (!aware || affected.has(f.path));
      // one name per stack (stack-names.js): two files of one folder, or folders of one name, no longer get the same
      const defaultNames = window.StackNames.defaultStackNames(files, defaultProject);
      const cards = files.map((f, i) => {
        const on = isOn(f);
        const stackName = defaultNames[i];
        const svcRows = (f.services || []).length
          ? f.services.map(s => `<label style="margin-right:12px;font-size:12px"><input type="checkbox" class="fd-svc" data-i="${i}" value="${escapeHtml(s)}" ${on ? 'checked' : ''}> ${escapeHtml(s)}</label>`).join('')
          : '<span class="text-muted text-xs">no services parsed - all will be deployed</span>';
        const nets = (f.externalNets || []).length ? `<div class="text-xs text-muted" style="margin-top:2px">external network: ${f.externalNets.map(escapeHtml).join(', ')}</div>` : '';
        const err = f.parseError ? `<div class="text-xs" style="color:var(--warning);margin-top:2px">⚠ ${escapeHtml(f.parseError)}</div>` : '';
        return `<div class="card fd-card" style="padding:10px;margin-bottom:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <label style="font-weight:600;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input type="checkbox" class="fd-stack" data-i="${i}" ${on ? 'checked' : ''}> <code>${escapeHtml(f.path)}</code>${opts.adopt ? (f.alreadyManaged ? ` <span class="badge" style="font-size:10px;background:var(--bg-tertiary)">already adopted: ${escapeHtml(f.alreadyManaged)}</span>` : (f.runningProject ? ` <span class="badge badge-running" style="font-size:10px">running: ${escapeHtml(f.runningProject)}</span>` : '')) : ''}${aware ? (affected.has(f.path) ? ' <span style="font-size:11px;color:var(--accent);font-weight:600">● changed</span>' : ' <span style="font-size:11px;color:var(--text-muted);font-weight:400">no change, untouched</span>') : ''}</label>
            <span style="display:flex;gap:2px;flex:none"><button type="button" class="btn-icon fd-up" title="Move up (deploy earlier)">▲</button><button type="button" class="btn-icon fd-down" title="Move down (deploy later)">▼</button></span>
          </div>
          ${err}${nets}
          <div style="margin:6px 0 6px">${svcRows}</div>
          <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;font-size:12px">
            <label title="Rebuild the image from the Dockerfile before starting - tick when the code changed"><input type="checkbox" class="fd-build" data-i="${i}" ${f.hasBuild ? 'checked' : ''}> build</label>
            <label title="Build without Docker's cache - a full clean rebuild (slower; rarely needed)"><input type="checkbox" class="fd-nocache" data-i="${i}"> no-cache</label>
            <label title="Pull the latest base images (FROM ...) before building/starting"><input type="checkbox" class="fd-pull" data-i="${i}"> pull</label>
            <label title="Touch only the selected service(s) - don't restart their dependencies (DB, etc.); protects data"><input type="checkbox" class="fd-nodeps" data-i="${i}"> no-deps</label>
            <button type="button" class="btn-icon fd-flaghelp" title="What do build / no-cache / pull / no-deps mean?" style="width:20px;height:20px;font-size:12px;flex:none">?</button>
            <span>name: <input class="input" id="fd-sname-${i}" style="width:170px;display:inline-block;padding:2px 6px" value="${escapeHtml(stackName)}"></span>
            ${opts.adopt && f.runningProject ? `<span class="text-xs" style="color:var(--warning)" title="A project is already running in this folder as '${escapeHtml(f.runningProject)}'. Keep this exact name so Up/Down control those containers - a different name just tracks an empty separate entry.">⚠ keep name to control the running stack</span>` : ''}
          </div>
        </div>`;
      }).join('');
      const allNets = [...new Set(files.flatMap(f => f.externalNets || []))];
      const netRows = allNets.length ? `<div class="card" style="padding:8px 10px;margin-bottom:8px"><div style="font-weight:600;font-size:13px;margin-bottom:4px">External networks (created before deploy)</div>${allNets.map(n => `<label style="margin-right:12px;font-size:12px"><input type="checkbox" class="fd-net" value="${escapeHtml(n)}" checked> ${escapeHtml(n)}</label>`).join('')}</div>` : '';
      // Change-aware redeploy: show what changed since the last deploy + a note that unticked stacks stay untouched.
      const sh = s => (s || '').slice(0, 7);
      const diffBox = (opts.diff && (opts.diff.changedFiles || []).length)
        ? `<div class="card" style="padding:8px 10px;margin-bottom:8px;background:var(--accent-dim)"><div style="font-weight:600;font-size:13px;margin-bottom:4px">📦 Changed since last deploy (${sh(opts.diff.fromSHA)} -> ${sh(opts.diff.toSHA)})</div><div style="font-family:var(--font-mono,monospace);font-size:11px;max-height:120px;overflow:auto;opacity:.9">${opts.diff.changedFiles.slice(0, 60).map(escapeHtml).join('<br>')}${opts.diff.changedFiles.length > 60 ? '<br>...' : ''}</div><div class="text-xs text-muted" style="margin-top:4px">Only the changed stack(s) are pre-selected - unticked stacks keep running, untouched (data preserved).</div></div>`
        : (aware && opts.diff && opts.diff.upToDate ? `<div class="card" style="padding:8px 10px;margin-bottom:8px"><span class="text-sm">✓ Already at the latest commit - nothing new pulled. Tick a stack below to re-deploy it anyway.</span></div>` : '');
      const body = `<div style="display:flex;flex-direction:column">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
          <div class="text-xs text-muted">Pick which compose file(s) to deploy, which services, and how to build. Each file = its own stack (own project), deployed top -> bottom.</div>
          ${helpBadge('cdp-help', 'Help')}
        </div>
        ${diffBox}${netRows}${cards}</div>`;
      const m2 = showModal(opts.adopt ? 'Choose what to adopt' : 'Choose what to deploy', body, [{ label: 'Cancel', className: 'btn btn-secondary', onClick: () => settle(null) }]);
      const r2 = m2.overlay;
      r2.querySelector('#cdp-help').onclick = openDeployHelp;
      r2.querySelectorAll('.fd-flaghelp').forEach(b => b.onclick = openFlagHelp);
      // Reorder stacks (deploy order = top -> bottom). Moving the card moves its checkbox in the DOM,
      // and the Deploy handler reads .fd-stack in DOM order - so the plan order follows.
      const reorder = (card, dir) => {
        if (!card) return;
        if (dir < 0 && card.previousElementSibling && card.previousElementSibling.classList.contains('fd-card')) card.parentNode.insertBefore(card, card.previousElementSibling);
        if (dir > 0 && card.nextElementSibling && card.nextElementSibling.classList.contains('fd-card')) card.parentNode.insertBefore(card.nextElementSibling, card);
      };
      r2.querySelectorAll('.fd-up').forEach(b => b.onclick = () => reorder(b.closest('.fd-card'), -1));
      r2.querySelectorAll('.fd-down').forEach(b => b.onclick = () => reorder(b.closest('.fd-card'), 1));
      r2.querySelector('.modal-close').onclick = () => { settle(null); m2.close(); };
      backdropClose(r2, () => { settle(null); m2.close(); });
      // a name given to two ticked stacks: both fields are marked at once, and the deploy waits until they differ
      const markDuplicates = () => {
        const fields = files.map((_, i) => ({ i, input: r2.querySelector(`#fd-sname-${i}`), on: !!(r2.querySelector(`.fd-stack[data-i="${i}"]`) || {}).checked }));
        const dup = new Set(window.StackNames.duplicateStackNames(fields.filter(x => x.on && x.input).map(x => x.input.value)));
        for (const x of fields) {
          if (!x.input) continue;
          const bad = x.on && dup.has(window.StackNames.clean(x.input.value));
          x.input.style.borderColor = bad ? 'var(--danger)' : '';
          x.input.title = bad ? 'Another ticked stack has this name - give each one its own' : '';
          x.input.setAttribute('aria-invalid', bad ? 'true' : 'false');
        }
        return [...dup];
      };
      r2.querySelectorAll('[id^="fd-sname-"], .fd-stack').forEach(el => el.addEventListener('input', markDuplicates));
      r2.querySelectorAll('.fd-stack').forEach(el => el.addEventListener('change', markDuplicates));
      markDuplicates();
      const buildPlan = () => {
        const stacks = [];
        r2.querySelectorAll('.fd-stack').forEach(cb => {
          if (!cb.checked) return;
          const i = cb.dataset.i, f = files[i];
          const all = f.services || [];
          const chosen = [...r2.querySelectorAll(`.fd-svc[data-i="${i}"]`)].filter(x => x.checked).map(x => x.value);
          stacks.push({
            name: (r2.querySelector(`#fd-sname-${i}`).value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
            composeFile: f.absFile || f.path,
            services: (chosen.length && chosen.length < all.length) ? chosen : [], // [] = all services
            build: r2.querySelector(`.fd-build[data-i="${i}"]`).checked,
            noCache: r2.querySelector(`.fd-nocache[data-i="${i}"]`).checked,
            pull: r2.querySelector(`.fd-pull[data-i="${i}"]`).checked,
            noDeps: r2.querySelector(`.fd-nodeps[data-i="${i}"]`).checked,
          });
        });
        if (!stacks.length) { showToast('Select at least one compose file', 'warning'); return null; }
        if (stacks.some(s => !s.name)) { showToast('Each stack needs a name', 'warning'); return null; }
        const dup = markDuplicates();
        if (dup.length) { showToast(`Two stacks have the same name (${dup.join(', ')}) - give each one its own name`, 'warning', 8000); return null; }
        const createNets = [...r2.querySelectorAll('.fd-net')].filter(x => x.checked).map(x => x.value);
        return { createNets, stacks };
      };
      // "Stage" = place the files but don't start anything; deploy each from the Compose list (Up) later.
      // Adopt: "Add (track only)" is the primary action (target folders are usually already running, so a
      // fresh `up` would needlessly recreate containers); "Add & Deploy" is the secondary. Folder/git deploy
      // keeps its original "Stage" (secondary) / "Deploy now" (primary) emphasis.
      const stage = document.createElement('button');
      stage.className = opts.adopt ? 'btn btn-primary' : 'btn btn-secondary';
      stage.textContent = opts.adopt ? 'Add (track only)' : 'Stage (deploy later)';
      stage.title = opts.adopt ? 'Register the selected project(s) without touching containers - ideal when the folder is already running' : "Upload/clone the files but don't run - start each stack from the list when you're ready";
      r2.querySelector('#modal-footer').appendChild(stage);
      stage.onclick = () => { const p = buildPlan(); if (p) { settle({ ...p, up: false }); m2.close(); } };
      const deploy = document.createElement('button');
      deploy.className = opts.adopt ? 'btn btn-secondary' : 'btn btn-primary';
      deploy.textContent = opts.adopt ? 'Add & Deploy' : 'Deploy now';
      r2.querySelector('#modal-footer').appendChild(deploy);
      deploy.onclick = () => { const p = buildPlan(); if (p) { settle({ ...p, up: true }); m2.close(); } };
    });
  }

  function openFolderDeploy(opts = {}) {
    const isUpdate = !!opts.update;
    const remote = isUpdate ? true : isRemoteActive();
    const body = `<div style="display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;justify-content:flex-end">${helpBadge('fd-help', 'How this works')}</div>
      <div class="input-group"><label>Project name *</label><input class="input" id="fd-name" placeholder="my-app" value="${isUpdate ? escapeHtml(opts.update) : ''}" ${isUpdate ? 'readonly' : ''}></div>
      ${isUpdate ? `
      <div class="card" style="padding:10px 12px;background:var(--accent-dim)">
        <div style="font-weight:600;font-size:13px;margin-bottom:4px">↻ Update on the remote server</div>
        <div class="text-xs text-muted">Re-pick the updated folder - files are uploaded to <code>${escapeHtml(opts.remotePath || 'its existing folder')}</code> and <code>docker compose up -d --build</code> applies the changes.</div>
        <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400;margin-top:8px;font-size:13px"><input type="checkbox" id="fd-clean"> Clean replace - delete the folder's contents first (removes files you've dropped from the project)</label>
      </div>` : remote ? `
      <div class="card" style="padding:10px 12px;background:var(--accent-dim)">
        <div style="font-weight:600;font-size:13px;margin-bottom:6px">Deploy target: remote server ⭐</div>
        <div class="input-group"><label>Folder on the server (files live &amp; run here)</label>
          <div style="display:flex;gap:6px">
            <input class="input" id="fd-rpath" placeholder="~/.dockgate/projects/&lt;project&gt;" style="flex:1;font-family:var(--font-mono,monospace)">
            <button type="button" class="btn btn-secondary btn-sm" id="fd-browse" style="white-space:nowrap">📁 Browse</button>
          </div>
          <span class="text-xs text-muted" style="margin-top:4px;display:block">Default <code>~/.dockgate/projects/&lt;project&gt;</code>. <strong>Browse</strong> to pick another parent - the project folder is created under it.</span>
        </div>
        <div class="text-xs" style="margin-top:6px;color:var(--text-secondary)">📌 These files stay on the server and survive <strong>Down / Up / restart</strong>. They're removed only when you <strong>Delete</strong> the project with “remove files”.</div>
        <div data-fd-place style="margin-top:8px"></div>
      </div>` : '<div data-fd-place></div>'}
      <div class="input-group"><label>Project folder (must contain a docker-compose.yml)</label>
        <input type="file" id="fd-folder" webkitdirectory directory multiple style="font-size:12px">
        <span class="text-xs text-muted" id="fd-info" style="margin-top:4px;display:block">No folder selected.</span>
      </div>
      <div id="fd-progress" style="display:none">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
          <span class="text-sm" id="fd-counter">0 / 0</span>
          <span class="text-xs text-muted" id="fd-remaining"></span>
        </div>
        <div style="height:6px;background:var(--bg-tertiary);border-radius:3px;overflow:hidden"><div id="fd-bar" style="height:100%;width:0%;background:var(--accent);transition:width .2s"></div></div>
        <div id="fd-list" style="margin-top:8px;max-height:180px;overflow-y:auto;font-size:12px;font-family:var(--font-mono,monospace);line-height:1.7"></div>
        <pre id="fd-joblog" class="logs-viewer" style="display:none;margin-top:8px;max-height:200px;overflow:auto;font-size:11px;white-space:pre-wrap;word-break:break-word"></pre>
        <div id="fd-jobnote" class="text-xs text-muted" style="display:none;margin-top:6px">You can close this - the deploy keeps running on the server.</div>
      </div>
      <div class="text-xs text-muted">${remote ? '<strong>Deploys to the active remote host</strong> (over SSH). ' : ''}Files upload one by one, then <code>docker compose up</code> runs. <code>.git</code> / <code>node_modules</code> are skipped. Bind-mount paths resolve on the daemon's host. ~1GB max (single file up to ~384MB).</div>
    </div>`;
    const m = showModal(isUpdate ? `Update “${opts.update}” from folder` : 'Deploy from folder', body, []);
    const root = m.overlay;
    let readPlace = () => undefined; // this host: "Files live" (On the server / In DockGate)
    if (root.querySelector('[data-fd-place]')) window.PlaceChoice.mount(root.querySelector('[data-fd-place]'), 'fd', () => root.querySelector('#fd-name').value.trim(), root.querySelector('#fd-name')).then(f => { readPlace = f; });
    root.querySelector('#fd-help')?.addEventListener('click', openDeployHelp);
    let picked = [];
    let uploadId = null; // active staging session - aborted if the modal closes mid-upload
    root.querySelector('#fd-folder').addEventListener('change', (e) => {
      picked = [...e.target.files].filter(f => {
        const rel = f.webkitRelativePath.split('/').slice(1).join('/');
        return rel && !rel.startsWith('.git/') && !/(^|\/)node_modules\//.test(rel);
      });
      const folderName = e.target.files[0]?.webkitRelativePath.split('/')[0];
      const nameInput = root.querySelector('#fd-name');
      if (folderName && !nameInput.value) nameInput.value = folderName.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
      const hasCompose = picked.some(f => /(^|\/)(docker-)?compose\.ya?ml$/.test(f.webkitRelativePath));
      const bytes = picked.reduce((a, f) => a + f.size, 0);
      root.querySelector('#fd-info').innerHTML = `${picked.length} file(s), ${formatBytes(bytes)}${hasCompose ? '' : ' - <span style="color:var(--warning)">⚠ no docker-compose.yml found</span>'}`;
    });
    // Browse the remote server's folders -> pick a PARENT -> project folder is created under it.
    root.querySelector('#fd-browse')?.addEventListener('click', () => {
      const project = root.querySelector('#fd-name').value.trim() || 'project';
      openRemoteFolderPicker((parentDir) => {
        root.querySelector('#fd-rpath').value = (parentDir === '/' ? '' : parentDir) + '/' + project;
      });
    });
    const btn = document.createElement('button');
    btn.className = 'btn btn-primary'; btn.textContent = isUpdate ? 'Update & Rebuild' : 'Deploy';
    root.querySelector('#modal-footer').appendChild(btn);
    btn.addEventListener('click', async () => {
      const project = root.querySelector('#fd-name').value.trim();
      if (!project) { showToast('Project name required', 'warning'); return; }
      if (!picked.length) { showToast('Select a project folder first', 'warning'); return; }
      const bytes = picked.reduce((a, f) => a + f.size, 0);
      if (bytes > 1024 * 1024 * 1024) { showToast('Folder exceeds the 1GB limit', 'error'); return; }
      // A single file is uploaded as base64 JSON, which JSON.parse/V8 caps near ~384MB. Catch it here
      // with a clear message instead of a cryptic server error on the biggest file.
      const tooBig = picked.find(f => f.size > 380 * 1024 * 1024);
      if (tooBig) { showToast(`"${tooBig.name || tooBig.webkitRelativePath || 'a file'}" is over ~380MB - single files that large can't be uploaded this way. Use a pre-built image or git deploy.`, 'error', 11000); return; }
      btn.disabled = true; btn.textContent = 'Uploading...';
      const prog = root.querySelector('#fd-progress');
      const list = root.querySelector('#fd-list');
      const bar = root.querySelector('#fd-bar');
      const counter = root.querySelector('#fd-counter');
      const remaining = root.querySelector('#fd-remaining');
      prog.style.display = 'block';
      // Render the full file list once; each row's status icon is updated in place as it uploads.
      list.innerHTML = picked.map((f, i) => {
        const rel = f.webkitRelativePath.split('/').slice(1).join('/');
        return `<div id="fd-row-${i}" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><span id="fd-st-${i}">-</span> ${escapeHtml(rel)} <span class="text-muted">(${formatBytes(f.size)})</span></div>`;
      }).join('');
      const setStatus = (i, icon, color) => { const el = root.querySelector(`#fd-st-${i}`); if (el) { el.textContent = icon; el.style.color = color || ''; } };
      try {
        const startBody = { project };
        if (isUpdate) {
          startBody.update = true;
          startBody.target = { clean: !!root.querySelector('#fd-clean')?.checked };
        } else if (remote) {
          const rpath = (root.querySelector('#fd-rpath')?.value || '').trim() || `~/.dockgate/projects/${project}`;
          startBody.target = { mode: 'remote', remotePath: rpath, ...(readPlace() || {}) };
        } else {
          startBody.target = readPlace();
        }
        const started = await API.post('/compose/deploy-folder-start', startBody);
        uploadId = started.uploadId;
        for (let i = 0; i < picked.length; i++) {
          const f = picked[i];
          setStatus(i, '⏳', 'var(--accent)');
          root.querySelector(`#fd-row-${i}`)?.scrollIntoView({ block: 'nearest' });
          const b64 = await fileToB64(f);
          await API.post('/compose/deploy-folder-file', { uploadId, path: f.webkitRelativePath.split('/').slice(1).join('/'), b64 });
          setStatus(i, '✓', 'var(--success,#3fb950)');
          counter.textContent = `${i + 1} / ${picked.length}`;
          remaining.textContent = i + 1 < picked.length ? `${picked.length - i - 1} remaining` : 'validating & starting...';
          bar.style.width = `${Math.round(((i + 1) / picked.length) * 100)}%`;
        }
        // Upload done. Fresh deploy -> scan + pick compose file(s)/services/build. Update -> pick which services to rebuild.
        let plan = null, updateServices;
        const cancelDeploy = (resetLabel) => { if (uploadId) { API.post('/compose/deploy-folder-abort', { uploadId }).catch(() => {}); uploadId = null; } btn.disabled = false; btn.textContent = resetLabel; remaining.textContent = 'cancelled'; };
        if (!isUpdate) {
          btn.textContent = 'Scanning...'; remaining.textContent = 'scanning compose files...';
          let scan = { files: [] };
          try { scan = await API.post('/compose/deploy-folder-scan', { uploadId }); } catch (e) {}
          if ((scan.files || []).length) {
            plan = await chooseDeployPlan(scan.files, project);
            if (!plan) { cancelDeploy('Deploy'); return; }
          }
        } else if ((opts.services || []).length) {
          const svc = await chooseServices(opts.services, project, 'Rebuild');
          if (svc === null) { cancelDeploy('Update & Rebuild'); return; }
          updateServices = svc; // [] = all
        }
        // Hand off to a background job that keeps running even if this modal closes.
        btn.textContent = isUpdate ? 'Rebuilding...' : 'Starting...';
        const finished = await API.post('/compose/deploy-folder-finish', { uploadId, up: plan ? plan.up : true, plan, services: updateServices });
        uploadId = null; // the backend job owns the staging now - aborting on close no longer applies
        const joblog = root.querySelector('#fd-joblog');
        joblog.style.display = 'block';
        root.querySelector('#fd-jobnote').style.display = 'block';
        const phaseLabel = { starting: 'starting...', clean: 'cleaning the folder...', upload: 'uploading to the server...', up: 'docker compose up...', done: 'done', error: 'failed' };
        // Poll the job; closing the modal just stops polling - the deploy still finishes server-side.
        while (true) {
          let job;
          try { job = await API.get(`/compose/deploy-job/${finished.jobId}`); }
          catch (e) { remaining.textContent = 'running in background'; break; } // job expired or modal gone
          if (!document.body.contains(root)) return; // modal closed -> leave it running on the backend
          joblog.textContent = job.log || '';
          joblog.scrollTop = joblog.scrollHeight;
          remaining.textContent = phaseLabel[job.phase] || job.phase;
          if (job.status === 'done') {
            bar.style.width = '100%';
            showToast(job.result?.updated ? `Updated "${project}"` : `Deployed "${project}"`, 'success', 5000);
            // Swap the Deploy button for a fresh Close (clone drops the old deploy listener).
            const closeBtn = btn.cloneNode(true);
            closeBtn.textContent = 'Close'; closeBtn.disabled = false; closeBtn.className = 'btn btn-secondary';
            btn.replaceWith(closeBtn);
            closeBtn.addEventListener('click', () => m.close());
            render();
            return;
          }
          if (job.status === 'error') {
            showToast(job.error || 'Deploy failed', 'error', 12000);
            btn.disabled = false; btn.textContent = isUpdate ? 'Update & Rebuild' : 'Deploy';
            remaining.textContent = 'failed';
            return;
          }
          await new Promise(r => setTimeout(r, 1000));
        }
      } catch (e) {
        // Failure during the upload phase (before the job starts) -> mark the file + drop staging.
        const idx = [...list.querySelectorAll('[id^="fd-st-"]')].findIndex(el => el.textContent !== '✓');
        if (idx >= 0) setStatus(idx, '✗', 'var(--danger,#f85149)');
        if (uploadId) { API.post('/compose/deploy-folder-abort', { uploadId }).catch(() => {}); uploadId = null; }
        showToast(e.message, 'error', 11000);
        btn.disabled = false; btn.textContent = isUpdate ? 'Update & Rebuild' : 'Deploy';
        remaining.textContent = 'failed';
      }
    });
  }

  // ① Deploys console - running/recent background deploy jobs, re-openable live log (modal can be closed).
  async function renderDeploys() {
    const el = document.getElementById('deploy-console');
    const banner = document.getElementById('deploy-banner');
    if (!el && !banner) return;
    let jobs = [];
    try { jobs = await API.get('/compose/deploy-jobs'); } catch (e) { return; }
    if (!document.getElementById('deploy-console') && !document.getElementById('deploy-banner')) return;
    const running = jobs.filter(j => j.status === 'running');
    // Prominent TOP banner for any deploy in progress - live step + progress bar + one-click Watch, so a
    // running process is impossible to miss (auto-surfaces webhook-triggered deploys too).
    if (banner) {
      banner.innerHTML = running.length ? (`<style>@keyframes spin{to{transform:rotate(360deg)}}</style>` + running.map(j => {
        const steps = j.steps || [];
        const done = steps.filter(s => s.status === 'done').length;
        const cur = steps.find(s => s.status === 'running');
        const pct = steps.length ? Math.max(8, Math.round(done / steps.length * 100)) : 35;
        return `<div class="card mb-2" style="border-left:3px solid var(--accent);padding:10px 14px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          <span class="spinner" style="display:inline-block;width:14px;height:14px;border:2px solid var(--accent);border-top-color:transparent;border-radius:50%;animation:spin .7s linear infinite;flex:none"></span>
          <div style="flex:1;min-width:200px">
            <div style="font-weight:600;font-size:13px">Deploying <strong>${escapeHtml(j.project)}</strong> - ${escapeHtml(cur ? cur.label : j.phase)}${steps.length ? ` <span class="text-muted">(${done}/${steps.length})</span>` : ''}</div>
            <div style="height:5px;background:var(--border);border-radius:3px;margin-top:6px;overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--accent);transition:width .4s"></div></div>
          </div>
          <button class="btn btn-sm btn-primary" data-joblog="${j.id}" data-jobproj="${escapeHtml(j.project)}">${Icons.eye || '👁'} Watch</button>
        </div>`;
      }).join('')) : '';
      banner.querySelectorAll('[data-joblog]').forEach(b => b.addEventListener('click', () => openDeployLog(b.dataset.joblog, b.dataset.jobproj)));
    }
    // History table (recent jobs) at the bottom - now with an inline progress bar on running rows.
    if (!el) return;
    if (!jobs.length) { el.innerHTML = ''; return; }
    const active = running.length;
    const icon = (s) => s === 'running' ? '<span class="spinner" style="display:inline-block;width:10px;height:10px;border:2px solid var(--accent);border-top-color:transparent;border-radius:50%;animation:spin 0.7s linear infinite"></span>' : (s === 'done' ? '<span style="color:var(--success,#3fb950)">✓</span>' : '<span style="color:var(--danger,#f85149)">✗</span>');
    const collapsed = localStorage.getItem('dcc_deploys_collapsed') === '1';
    el.innerHTML = `
      <style>@keyframes spin{to{transform:rotate(360deg)}}</style>
      <div id="deploys-head" style="font-weight:600;font-size:13px;margin-bottom:6px;cursor:pointer;user-select:none;display:flex;align-items:center;gap:6px"><span id="deploys-arrow">${collapsed ? '▸' : '▾'}</span> Deploys${active ? ` <span class="badge badge-running" style="font-size:10px">${active} active</span>` : ''} <span class="text-muted text-xs" style="font-weight:400">(${jobs.length})</span></div>
      <div id="deploys-body" style="${collapsed ? 'display:none' : ''}"><div class="table-wrapper"><table><tbody>${jobs.map(j => {
        const steps = j.steps || []; const done = steps.filter(s => s.status === 'done').length;
        const pct = steps.length ? Math.max(8, Math.round(done / steps.length * 100)) : 35;
        return `<tr>
        <td style="width:24px">${icon(j.status)}</td>
        <td class="td-name">${escapeHtml(j.project)}</td>
        <td class="text-xs text-muted" style="min-width:160px">${escapeHtml(j.phase)}${steps.length ? ` <span style="opacity:.7">(${done}/${steps.length})</span>` : ''}${j.status === 'running' ? `<div style="height:4px;background:var(--border);border-radius:2px;margin-top:3px;overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--accent)"></div></div>` : ''}</td>
        <td class="text-xs text-muted">${j.finishedAt ? timeAgo(j.finishedAt) : 'running...'}</td>
        <td style="text-align:right"><button class="btn btn-xs btn-secondary" data-joblog="${j.id}" data-jobproj="${escapeHtml(j.project)}">view log</button></td>
      </tr>`; }).join('')}</tbody></table></div></div>`;
    el.querySelector('#deploys-head')?.addEventListener('click', () => {
      const body = el.querySelector('#deploys-body'), arrow = el.querySelector('#deploys-arrow');
      const willCollapse = body.style.display !== 'none';
      body.style.display = willCollapse ? 'none' : '';
      if (arrow) arrow.textContent = willCollapse ? '▸' : '▾';
      localStorage.setItem('dcc_deploys_collapsed', willCollapse ? '1' : '0');
    });
    el.querySelectorAll('[data-joblog]').forEach(b => b.addEventListener('click', () => openDeployLog(b.dataset.joblog, b.dataset.jobproj)));
  }

  // Per-step status icon for the deploy console (mirrors the per-file upload rows).
  function deployStepIcon(s) {
    if (s === 'done') return '<span style="color:var(--success,#3fb950)">✓</span>';
    if (s === 'failed') return '<span style="color:var(--danger,#f85149)">✗</span>';
    if (s === 'running') return '<span style="color:var(--accent)">⏳</span>';
    if (s === 'skipped') return '<span class="text-muted">∅</span>';
    return '<span class="text-muted">-</span>';
  }

  // Re-openable live log for a deploy job - per-step status + a real terminal (xterm) so docker's
  // \r progress bars and ANSI colors render correctly. Poll until done; closing just stops polling.
  // Newer images of the stack's services and its last image update (from GET /compose).
  function stackImageNote(p) {
    let out = '';
    for (const u of p.imageUpdates || []) {
      const what = u.pulled ? `newer image pulled${u.to ? `, ${escapeHtml(u.to)}` : ''}` : `${u.from && u.to ? (u.from === u.to ? `newer build of ${escapeHtml(u.to)}` : `${escapeHtml(u.from)} -> ${escapeHtml(u.to)}`) : 'newer image'}`;
      out += `<div style="margin-top:4px">${UI.pill('info', `${escapeHtml(u.service)}: ${what}`)}</div>`;
    }
    const l = p.lastImageUpdate;
    if (l) {
      const ago = l.finished_at ? timeAgo(new Date(l.finished_at).toISOString()) : '';
      const ver = `${escapeHtml(l.from_version || String(l.from_image_id || '').slice(7, 19))} -> ${escapeHtml(l.to_version || String(l.to_image_id || '').slice(7, 19))}`;
      const res = l.status === 'updated' ? (l.kind === 'rollback' ? 'rolled back' : 'updated') : l.status === 'rolled_back' ? 'update failed, previous image put back' : 'update failed';
      out += `<div class="ui-sub" style="margin-top:4px" title="${escapeHtml(l.error || '')}">${escapeHtml(l.service || l.container_name)} ${res} ${escapeHtml(ago)}${l.status === 'updated' ? `, ${ver}` : ''}</div>`;
    }
    return out;
  }

  // Deploy history: every deploy of the stack with the compose files it used. "Changes" compares a deploy with
  // the one before it; "Redeploy this" puts its files back and runs `up -d` (volumes untouched).
  const wireDeployLogs = (el) => el.querySelectorAll('[data-dep-log]').forEach(b => b.addEventListener('click', () => Router.navigate('deploy', { tab: 'tasks', dir: b.dataset.depDir, view: 'runs', run: b.dataset.depLog })));
  // -> the deploys it lists. dir: the stack's folder, where the runs of older entries are.
  // readAll: the deploys of every stack of a project with several, merged (stack, whole on each).
  async function openDeployHistory(project, target, dir = '', readAll = null) {
    let rows = [];
    try { rows = readAll ? (await readAll()).slice(0, 20) : (await API.get(`/compose/${encodeURIComponent(project)}/deploys`)).deploys || []; }
    catch (e) { showToast(e.message, 'error'); return; }
    const when = (ms) => (ms ? formatTime(new Date(ms).toISOString()) : '-'); // stored in milliseconds
    const kindLabel = { recipe: 'deploy recipe', 'scheduled sync': 'deploy', scale: 'replicas', 'scale-reset': 'back to the files', editor: 'editor', redeploy: 'earlier version', up: 'Up', rebuild: 'rebuild', deploy: 'deploy', 'image update': 'image update', 'image rollback': 'image roll back' };
    const detailText = (d) => { try { const x = JSON.parse(d.details || 'null'); return x && x.recipe ? `<div class="ui-sub">${escapeHtml(x.recipe)}</div>` : x && x.service ? `<div class="ui-sub">${escapeHtml(x.service)}: ${escapeHtml(x.from || '?')} -> ${escapeHtml(x.to || '?')}</div>` : ''; } catch (e) { return ''; } };
    const srcText = (d) => d.source === 'git' ? `git${d.git_commit ? ` <span class="td-mono">${escapeHtml(d.git_commit.slice(0, 7))}</span>` : ''}` : escapeHtml(d.source || '');
    const run = (d) => { const x = AutoDeploy.details(d), at = x.dir || dir; return x.run && at ? UI.btn('Log', `data-dep-log="${escapeHtml(String(x.run))}" data-dep-dir="${escapeHtml(at)}"`) : ''; };
    // the files of a deploy of every stack are one stack's: the project goes back with Git, not with them
    const withFiles = rows.filter(d => d.has_files && !(readAll && d.whole));
    const stackOf = (d) => (readAll ? d.stack : project);
    const currentOf = (d) => withFiles.find(x => stackOf(x) === stackOf(d));
    const body = rows.length ? UI.table([{ label: 'When' }, ...(readAll ? [{ label: 'Stack' }] : []), { label: 'How' }, { label: 'Started by' }, { label: 'Result' }, { label: '', align: 'right' }], rows.map((d, i) => {
      const prev = withFiles.find(x => x.id < d.id && stackOf(x) === stackOf(d)), current = currentOf(d), own = withFiles.includes(d);
      const same = current && d.files_hash && d.files_hash === current.files_hash;
      return { cells: [
        `${when(d.finished_at || d.started_at)}${!readAll && d.id === (current && current.id) ? '<div class="ui-sub">files in use now</div>' : ''}`,
        ...(readAll ? [d.whole ? 'every stack' : escapeHtml(d.stack)] : []),
        `${escapeHtml(kindLabel[d.kind] || d.kind || 'deploy')}${d.source && d.source !== d.kind ? `, ${srcText(d)}` : ''}${detailText(d)}`,
        escapeHtml(AutoDeploy.startedBy(d)),
        d.status === 'done' ? UI.pill('ok', 'deployed') : `${UI.pill('bad', 'failed')}${d.error ? `<div class="ui-sub" title="${escapeHtml(d.error)}" style="max-width:420px;white-space:normal;word-break:break-word">${escapeHtml(d.error.slice(0, 240))}</div>` : ''}`,
        `${run(d)} ${own && prev ? UI.btn('Changes', `data-hdiff="${d.id}" data-hprev="${prev.id}"`) : ''} ${own && !same ? UI.btn('Redeploy this...', `data-hredeploy="${d.id}"`) : ''}`,
      ] };
    }), { minWidth: 0 }) : `<p class="text-sm text-muted">No deploys recorded yet. From now on every deploy of this ${readAll ? 'project' : 'stack'} is listed here with the compose files it used.</p>`;
    const histBody = `<p class="text-sm text-muted" style="margin:0 0 10px">The last 20 deploys on this server. Redeploying an older one restores its compose files and runs <span class="td-mono">up -d</span>; volumes are not touched.${readAll ? ' To bring every stack back to an earlier commit, use <b>Go back...</b> on the Git tab.' : ''}</p>${body}`;
    const m = target ? (target.innerHTML = histBody, { overlay: target, close() {} }) : showModal(`Deploys of ${project}`, histBody, [{ label: 'Close', className: 'btn btn-secondary' }]);
    if (!target) m.overlay.querySelector('.modal')?.classList.add('ui-modal-wide');
    wireDeployLogs(m.overlay);
    m.overlay.querySelectorAll('[data-hdiff]').forEach(b => b.addEventListener('click', async () => {
      try {
        const at = stackOf(rows.find(x => String(x.id) === b.dataset.hdiff));
        const [a, c] = await Promise.all([API.get(`/compose/${encodeURIComponent(at)}/deploys/${b.dataset.hprev}`), API.get(`/compose/${encodeURIComponent(at)}/deploys/${b.dataset.hdiff}`)]);
        const names = [...new Set([...Object.keys(a.files || {}), ...Object.keys(c.files || {})])];
        const html = names.map(n => `<div class="ui-sub td-mono" style="margin:8px 0 4px">${escapeHtml(n)}</div>${lineDiffHtml((a.files || {})[n] || '', (c.files || {})[n] || '')}`).join('');
        showModal('Changes in this deploy', `<p class="text-sm text-muted" style="margin:0 0 6px">Compared with the deploy before it (${escapeHtml(when(a.finished_at))}).</p>${html || '<p class="text-sm">No file changes.</p>'}`, [{ label: 'Close', className: 'btn btn-secondary' }]);
      } catch (e) { showToast(e.message, 'error'); }
    }));
    m.overlay.querySelectorAll('[data-hredeploy]').forEach(b => b.addEventListener('click', () => {
      const d = rows.find(x => String(x.id) === b.dataset.hredeploy), stack = stackOf(d);
      secConfirm({
        title: `Redeploy ${stack} as of ${when(d.finished_at)}`,
        change: `The compose files saved at that deploy${d.git_commit ? ` (git ${escapeHtml(d.git_commit.slice(0, 7))})` : ''} replace the current ones, then <span class="td-mono">docker compose up -d</span> recreates what changed.`,
        protects: 'Volumes and their data stay. The current files are in this history too, so you can come back to them.' + (d.source === 'git' ? ' For a Git stack the next sync deploys the latest commit again.' : ''),
        confirmLabel: 'Redeploy',
        onConfirm: async () => {
          try { const r = await API.post(`/compose/${encodeURIComponent(stack)}/deploys/${d.id}/redeploy`, {}); m.close(); if (r.jobId) openDeployLog(r.jobId, stack); }
          catch (e) { showToast(e.message, 'error', 8000); }
        },
      });
    }));
    return rows;
  }

  function openDeployLog(jobId, project) {
    let jobRunning = true; // the deploy is still going on: closing the window tucks it into the corner
    const modalRoot = document.getElementById('modal-root');
    const m = showModal(`Deploy - ${escapeHtml(project)}`, `
      <style>@keyframes dlpulse{0%,100%{opacity:1}50%{opacity:.45}}</style>
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
        <div class="text-xs text-muted" id="dl-phase" style="flex:1;min-width:120px">...</div>
        <button class="btn btn-xs btn-secondary" id="dl-copy" type="button" title="Copy the whole log">📋 Copy</button>
        <button class="btn btn-xs btn-secondary" id="dl-dl" type="button" title="Download the log as a .txt file">⬇ Download</button>
        <button class="btn btn-xs btn-secondary" id="dl-full" type="button" title="Fullscreen">⛶</button>
      </div>
      <div id="dl-steps" style="margin-bottom:10px"></div>
      <div id="dl-term" style="height:58vh;background:#000;border-radius:6px;overflow:hidden;padding:6px"></div>`,
      [{ label: 'Close', className: 'btn btn-secondary' }],
      { label: `Deploy - ${project}`, keepAlive: () => jobRunning }); // closed while it runs: tucked away, the log goes on
    const root = m.overlay;
    const modalEl = root.querySelector('.modal');
    if (modalEl) { modalEl.style.width = 'min(1080px, 95vw)'; modalEl.style.maxWidth = '95vw'; }
    // Real terminal so \r/ANSI render right; fall back to a <pre> if xterm isn't available.
    let term = null, fit = null, pre = null, written = 0, fullLog = '';
    const host = root.querySelector('#dl-term');
    const refit = () => { try { fit && fit.fit(); } catch (e) {} };
    try {
      if (typeof Terminal === 'undefined') throw new Error('no xterm');
      term = new Terminal({ convertEol: true, disableStdin: true, fontSize: 12.5, scrollback: 50000, fontFamily: 'var(--font-mono), monospace', theme: { background: '#000000', foreground: '#e8ecf4' } });
      try { fit = new window.FitAddon.FitAddon(); term.loadAddon(fit); } catch (e) {}
      term.open(host); refit();
    } catch (e) {
      pre = document.createElement('pre');
      pre.className = 'logs-viewer';
      pre.style.cssText = 'margin:0;height:100%;overflow:auto;font-size:12px;white-space:pre-wrap;word-break:break-word';
      host.style.padding = '0';
      host.appendChild(pre);
    }
    window.addEventListener('resize', refit);

    // Toolbar: copy / download the full log, and a fullscreen toggle.
    root.querySelector('#dl-copy')?.addEventListener('click', () => { navigator.clipboard?.writeText(fullLog).then(() => showToast('Log copied', 'success', 2000)); });
    root.querySelector('#dl-dl')?.addEventListener('click', () => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([fullLog], { type: 'text/plain' }));
      a.download = `${project}-deploy.log`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    let full = false;
    root.querySelector('#dl-full')?.addEventListener('click', () => {
      full = !full;
      if (modalEl) {
        if (full) { Object.assign(modalEl.style, { position: 'fixed', inset: '10px', width: 'auto', maxWidth: 'none', height: 'auto', maxHeight: 'none', margin: '0' }); host.style.height = 'calc(100vh - 200px)'; }
        else { Object.assign(modalEl.style, { position: '', inset: '', width: 'min(1080px, 95vw)', maxWidth: '95vw', height: '', maxHeight: '', margin: '' }); host.style.height = '58vh'; }
      }
      setTimeout(refit, 60);
    });

    // Poll: stream the log live; STOP polling when the job finishes but KEEP the terminal alive so the log
    // stays readable. (Previously the terminal was disposed the moment polling stopped -> black screen on re-open.)
    let polling = true;
    (async () => {
      while (polling && document.body.contains(root)) {
        let job;
        try { job = await API.get(`/compose/deploy-job/${jobId}`); }
        catch (e) { const p = root.querySelector('#dl-phase'); if (p) p.textContent = 'job expired (log no longer available)'; break; }
        if (!document.body.contains(root)) break;
        const phEl = root.querySelector('#dl-phase'), stepsEl = root.querySelector('#dl-steps');
        if (phEl) phEl.textContent = `${job.status}, ${job.phase}`;
        if (stepsEl) stepsEl.innerHTML = (job.steps || []).map((s, i, arr) => {
          const done = s.status === 'done', failed = s.status === 'failed', running = s.status === 'running', skipped = s.status === 'skipped';
          const color = done ? 'var(--success,#3fb950)' : failed ? 'var(--danger,#f85149)' : running ? 'var(--accent)' : skipped ? 'var(--warning,#d29922)' : 'var(--border-hover,#888)';
          const mark = done ? '✓' : failed ? '✗' : running ? '●' : skipped ? '∅' : (i + 1);
          const line = i < arr.length - 1 ? `<div style="width:2px;height:10px;margin-left:10px;background:${done ? 'var(--success,#3fb950)' : 'var(--border)'}"></div>` : '';
          return `<div style="display:flex;align-items:center;gap:9px">
              <span style="flex:none;width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:#fff;background:${color}${running ? ';animation:dlpulse 1s ease-in-out infinite' : ''}">${mark}</span>
              <span style="font-size:12.5px;${running ? 'font-weight:600' : s.status === 'pending' ? 'opacity:.55' : ''}">${escapeHtml(s.label)}</span>
            </div>${line}`;
        }).join('');
        const log = job.log || ''; fullLog = log;
        if (term) { if (log.length > written) { term.write(log.slice(written)); written = log.length; } }
        else if (pre) { pre.textContent = log; pre.scrollTop = pre.scrollHeight; }
        if (job.status !== 'running') {
          jobRunning = false; m.setStatus(job.status === 'done' ? 'done' : 'failed', job.status === 'done' ? 'finished' : (job.error || job.status));
          renderDeploys();
          // the list was drawn when the deploy started (one stack recorded, nothing running): it read "not deployed"
          // until the next automatic refresh - which waits while this window is open
          if (!params.project) render();
          if (job.status === 'done' && /^[\w.-]+$/.test(project || '') && !params.project && !params.repo && !root.querySelector('[data-dl-open]')) { // a finished deploy -> its page
            const b = document.createElement('button'); b.className = 'btn btn-primary'; b.dataset.dlOpen = '1'; b.textContent = 'Open the project';
            b.onclick = () => { m.close(); Router.navigate('deploy', { tab: 'compose', repo: project }); }; // one with a single stack opens that stack
            root.querySelector('#modal-footer')?.prepend(b);
          }
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }
    })();

    // Dispose ONLY when the modal actually closes (X / backdrop / Close) - never on a finished-job break.
    const obs = new MutationObserver(() => {
      if (document.body.contains(root)) return;
      obs.disconnect(); polling = false;
      window.removeEventListener('resize', refit);
      try { if (term) term.dispose(); } catch (e) {}
    });
    obs.observe(modalRoot, { childList: true });
  }

  // Interactive shell opened directly in a project's folder, on the active server (remote SSH host, or the
  // local DockGate container). Reuses the hostterm:* socket channel; cwd is the project's working dir.
  function openProjectTerminal(project, cwd) {
    const modalRoot = document.getElementById('modal-root');
    const m = showModal(`Terminal - ${escapeHtml(project)}`, `
      <div class="text-xs text-muted" id="pt-status" style="margin-bottom:6px">Connecting...</div>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
        <div class="text-xs text-muted" style="flex:1;min-width:160px">Folder: <code>${escapeHtml(cwd || '(home)')}</code>, interactive shell on the active server</div>
        <div style="display:flex;gap:4px;align-items:center">
          <span class="text-xs text-muted">Size:</span>
          <button class="btn btn-xs btn-secondary" data-tsize="normal" type="button" title="Normal size">Normal</button>
          <button class="btn btn-xs btn-secondary" data-tsize="large" type="button" title="Larger">Large</button>
          <button class="btn btn-xs btn-secondary" data-tsize="full" type="button" title="Full screen">⛶ Full screen</button>
        </div>
      </div>
      <div id="pt-term" style="height:52vh;background:#000;border-radius:6px;overflow:hidden;padding:6px"></div>`,
      [{ label: 'Close', className: 'btn btn-secondary' }]);
    const root = m.overlay;
    const host = root.querySelector('#pt-term');
    const statusEl = root.querySelector('#pt-status');
    if (typeof Terminal === 'undefined') { if (statusEl) statusEl.textContent = 'Terminal unavailable (xterm not loaded)'; return; }
    const term = new Terminal({ cursorBlink: true, fontSize: 13, scrollback: 5000, fontFamily: 'var(--font-mono), monospace', theme: { background: '#000000', foreground: '#e8ecf4' } });
    let fit = null;
    try { fit = new window.FitAddon.FitAddon(); term.loadAddon(fit); } catch (e) {}
    term.open(host);
    try { fit && fit.fit(); } catch (e) {}

    const onData = ({ data }) => term.write(data);
    const onEnd = () => { term.write('\r\n\x1b[33m- session ended -\x1b[0m\r\n'); if (statusEl) statusEl.textContent = 'Session ended'; };
    const onErr = ({ error }) => { term.write(`\r\n\x1b[31m- error: ${error || 'unknown'} -\x1b[0m\r\n`); if (statusEl) statusEl.textContent = 'Error: ' + (error || 'unknown'); };
    const resize = () => { try { fit && fit.fit(); socket.emit('hostterm:resize', { cols: term.cols, rows: term.rows }); } catch (e) {} };
    const onReady = ({ host: h }) => { if (statusEl) statusEl.textContent = 'Connected to ' + (h || 'host'); resize(); };

    socket.on('hostterm:data', onData).on('hostterm:end', onEnd).on('hostterm:error', onErr).on('hostterm:ready', onReady);
    term.onData(d => socket.emit('hostterm:input', d));
    window.addEventListener('resize', resize);

    // Terminal size control: Adi (normal) / Böyük (large) / ⛶ Tam ekran (full screen). Resizes the terminal
    // host AND the modal, then re-fits xterm so the shell's cols/rows track the new size. Remembered per browser.
    const modalEl = root.querySelector('.modal');
    const sizeBtns = root.querySelectorAll('[data-tsize]');
    function setTermSize(mode) {
      if (mode === 'full') { modalEl.style.maxWidth = '97vw'; modalEl.style.width = '97vw'; modalEl.style.maxHeight = '95vh'; host.style.height = '82vh'; }
      else if (mode === 'large') { modalEl.style.maxWidth = '1000px'; modalEl.style.width = '92vw'; modalEl.style.maxHeight = '92vh'; host.style.height = '72vh'; }
      else { mode = 'normal'; modalEl.style.maxWidth = ''; modalEl.style.width = ''; modalEl.style.maxHeight = ''; host.style.height = '52vh'; }
      sizeBtns.forEach(b => { const on = b.dataset.tsize === mode; b.classList.toggle('btn-primary', on); b.classList.toggle('btn-secondary', !on); });
      try { localStorage.setItem('dg_term_size', mode); } catch (e) {}
      setTimeout(resize, 70);
    }
    sizeBtns.forEach(b => b.addEventListener('click', () => setTermSize(b.dataset.tsize)));
    let savedSize = 'normal'; try { savedSize = localStorage.getItem('dg_term_size') || 'normal'; } catch (e) {}
    setTermSize(savedSize);

    socket.emit('hostterm:stop');
    setTimeout(() => { socket.emit('hostterm:start', { cols: term.cols || 80, rows: term.rows || 24, cwd: cwd || '' }); setTimeout(resize, 120); }, 60);

    // Clean up when the modal closes (X, backdrop, or Close button all remove the overlay from modal-root).
    const obs = new MutationObserver(() => {
      if (document.body.contains(root)) return;
      obs.disconnect();
      socket.emit('hostterm:stop');
      socket.off('hostterm:data', onData).off('hostterm:end', onEnd).off('hostterm:error', onErr).off('hostterm:ready', onReady);
      window.removeEventListener('resize', resize);
      try { term.dispose(); } catch (e) {}
    });
    obs.observe(modalRoot, { childList: true });
  }

  await render();
  // Auto-refresh project running counts; skip while a modal/input is active
  refreshTimer = setInterval(() => { if (!params.project && !params.repo && !shouldSkipAutoRefresh()) render(); }, 15000); // a project's page refreshes itself (Refresh button)
  // Refresh the Deploys console more often while something is running (cheap; in-memory job list)
  deployTimer = setInterval(() => { if (!shouldSkipAutoRefresh()) renderDeploys(); }, 3000);
  return () => { if (refreshTimer) clearInterval(refreshTimer); if (deployTimer) clearInterval(deployTimer); };
});
