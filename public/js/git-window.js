// Deploy > Update from Git: ONE window for every Git update of a compose project - a preview first (what comes, what
// changes, what this server copy has of its own), then Pull (forward only) or Force pull (a backup is kept, Undo in
// the Git tab), a branch change or going back to an earlier commit; and "Update all from Git" for every Git project
// of the server (Pull only). API: /api/compose/:project/git/{preview,update,undo,history} (server/routes/compose.js).
(function () {
  const short = (h) => String(h || '').slice(0, 7);
  const STATUS = { A: 'added', M: 'changed', D: 'deleted', T: 'type changed', R: 'renamed', C: 'copied' };
  const MAX_ITEMS = 60;
  const MODE = { pull: 'Pull', force: 'Force pull', branch: 'Branch change', back: 'Go back', undo: 'Undo', outside: 'Changed outside DockGate' };
  const SOURCE = { button: 'by hand', schedule: 'schedule', webhook: 'webhook', 'update-all': 'Update all', 'sync-all': 'Update all', 'pull-all': 'Pull all', recipe: 'deploy recipe' };

  /**
   * What the window shows for a preview (POST .../git/preview): its title, whether Pull is possible (and why not),
   * what a force would replace (kept in the backup) or why even a force is refused, and the sections.
   */
  function gitPreviewView(p) {
    const title = p.switching ? `Change branch ${p.currentBranch || '?'} -> ${p.branch}` : p.target ? `Go back to ${short(p.fetched)}` : `${p.branch}: ${short(p.head)} -> ${short(p.fetched)}`;
    // going back: the later commits are left out of this copy, not lost - they stay in the repository
    // ...except a commit in no remote branch (made here by hand): that one is lost to the backup like any force
    const forceLoses = [...(p.changedHere || []).map(f => `${f} (changed here)`), ...(p.ahead || []).filter(c => !p.target || c.local).map(c => `commit ${short(c.hash)} ${c.subject}`)];
    const here = [
      ...(p.changedHere || []).map(f => ((p.keptFromServer || []).includes(f)
        ? { level: 'info', text: `${f} - kept from the server when it was connected (differs from the repository on purpose)` }
        : { level: 'warn', text: `${f} - changed here, not committed` })),
      ...(p.ahead || []).map(c => (p.target && !c.local
        ? { level: 'info', text: `commit ${short(c.hash)} ${c.subject} - left out by going back (it stays in the repository)` }
        : { level: 'warn', text: `commit ${short(c.hash)} ${c.subject} - only in this copy` })),
      ...(p.untrackedInTheWay || []).map(f => ((p.inTheWaySame || []).includes(f)
        ? { level: 'info', text: `${f} - exists here outside Git, the same as in the update` }
        : { level: 'bad', text: `${f} - exists here outside Git and differs from the update - it would be written over` })),
      ...(p.untracked ? [{ level: 'info', text: `${p.untracked} file${p.untracked === 1 ? '' : 's'} outside Git - never touched` }] : []),
    ];
    return {
      title,
      upToDate: !!p.upToDate,
      canPull: !!p.canPull,
      pullLabel: p.switching ? 'Change branch' : p.target ? 'Go back' : 'Pull',
      pullTitle: p.canPull ? '' : (p.reason || ''),
      forceLabel: p.switching ? 'Force change branch...' : p.target ? 'Go back (force)...' : 'Force pull...',
      forceLoses,
      forceBlocked: (p.untrackedInTheWay || []).length ? `Move these away first: ${p.untrackedInTheWay.slice(0, 10).join(', ')}` : '',
      // files in the way can be set aside on the user's word (then Pull / Force pull go on); not for a branch change
      inTheWay: (p.untrackedInTheWay || []).length, inTheWaySame: (p.inTheWaySame || []).length, canSetAside: !p.switching && !p.target && (p.untrackedInTheWay || []).length > 0,
      onlyInTheWay: !p.switching && !p.target && (p.untrackedInTheWay || []).length > 0 && !(p.changedHere || []).length && !(p.ahead || []).length,
      sections: [
        { key: 'incoming', title: `Incoming commits (${(p.incoming || []).length})`, items: (p.incoming || []).map(c => `${short(c.hash)} ${c.subject}${c.author ? ` - ${c.author}` : ''}`) },
        { key: 'files', title: `Files that change (${(p.files || []).length})`, items: (p.files || []).map(f => `${STATUS[f.status] || f.status} ${f.path}`) },
        { key: 'here', title: 'This copy on the server', items: here },
      ],
    };
  }

  /** One history row (GET .../git/history) in words, and whether Undo / Go back apply to it. */
  function historyRowText(r) {
    const range = `${short(r.from_commit)} -> ${short(r.to_commit)}`;
    const what = `${MODE[r.mode] || r.mode}${r.mode !== 'undo' && r.branch ? ' ' + r.branch : ''} ${range}`;
    let result;
    if (r.result === 'done') {
      if (r.mode === 'undo') result = r.deploy === 'done' ? 'restored and started' : r.deploy === 'failed' ? 'restored, the start failed' : 'files restored';
      else result = r.deploy === 'done' ? 'updated and started' : r.deploy === 'failed' ? 'files updated, the start failed' : r.deploy === 'running' ? 'files updated, starting...' : 'files updated';
    } else if (r.result === 'skipped') result = `skipped: ${r.message || ''}`;
    else result = `failed: ${r.message || ''}`;
    return {
      // who ran it (2c) - with DockGate's one account the address it came from tells sessions apart
      what, result, source: `${SOURCE[r.source] || r.source || ''}${r.user ? ` by ${r.user}` : ''}${r.user && r.source_ip ? ` from ${String(r.source_ip).replace(/^::ffff:/, '')}` : ''}`,
      canUndo: r.result === 'done' && !!r.backup_branch,
      canGoBack: r.result === 'done' && !!r.from_commit && r.mode !== 'undo',
    };
  }

  const list = (items, render) => {
    const shown = items.slice(0, MAX_ITEMS).map(render).join('');
    return `<ul style="margin:4px 0 0;padding-left:18px">${shown}${items.length > MAX_ITEMS ? `<li class="text-muted">and ${items.length - MAX_ITEMS} more</li>` : ''}</ul>`;
  };
  const LEVEL_COLOR = { warn: 'var(--warning,#d29922)', bad: 'var(--danger,#f85149)', info: 'var(--text-muted)' };

  /** The window for one project. opts: { openLog(jobId, project), onDone(), branch, target, focusBranch } */
  function open(project, opts = {}) {
    const enc = encodeURIComponent(project);
    let busy = false; // the repository is being asked / an update is being started: closing tucks the window away
    const m = showModal(`Update from Git - ${escapeHtml(project)}`, '<div data-gw class="text-sm text-muted">Asking the repository what is new...</div>', [{ label: 'Close', className: 'btn btn-secondary' }], { label: `Update from Git - ${project}`, keepAlive: () => busy });
    const ov = m.overlay;
    const modalEl = ov.querySelector('.modal'); if (modalEl) { modalEl.style.width = 'min(760px, 95vw)'; }
    const footer = ov.querySelector('.modal-footer');
    const force = document.createElement('button'); force.className = 'btn btn-danger'; force.hidden = true;
    const pull = document.createElement('button'); pull.className = 'btn btn-primary'; pull.hidden = true;
    footer.append(force, pull);
    const out = ov.querySelector('[data-gw]');
    let pv = null;

    const run = async (mode) => {
      const redeploy = !!(ov.querySelector('#gw-redeploy') || {}).checked;
      const aside = ov.querySelector('#gw-aside');
      const moveAside = !!(aside && aside.checked);
      pull.disabled = force.disabled = true;
      busy = true;
      try {
        const r = await API.post(`/compose/${enc}/git/update`, { previewId: pv.previewId, mode, redeploy, ...(moveAside ? { moveAside: true, moveCount: (pv.untrackedInTheWay || []).length } : {}) });
        busy = false; m.setStatus('done', 'the update started - its log is open'); m.close();
        if (opts.openLog) opts.openLog(r.jobId, project);
        if (opts.onDone) opts.onDone();
      } catch (e) {
        busy = false; m.setStatus('failed', e.message);
        showToast(e.message, 'error', 9000);
        if (/preview again/.test(e.message)) load({});
        else pull.disabled = force.disabled = false;
      }
    };
    pull.onclick = () => run('pull');
    force.onclick = () => {
      const v = gitPreviewView(pv);
      showConfirm(v.forceLabel.replace(/\.\.\.$/, ''), `This copy becomes <b>${escapeHtml(pv.branch)}</b> at <span class="td-mono">${escapeHtml(short(pv.fetched))}</span>.
        ${v.forceLoses.length ? `Replaced here, and kept in a backup branch (Undo in the Git tab):${list(v.forceLoses, x => `<li>${escapeHtml(x)}</li>`)}` : 'Nothing of this copy is lost.'}
        ${(ov.querySelector('#gw-aside') || {}).checked ? `<div style="margin-top:6px">${v.inTheWay} file${v.inTheWay === 1 ? '' : 's'} in the way ${v.inTheWay === 1 ? 'is' : 'are'} set aside into <span class="td-mono">.git/dockgate-aside</span> first - Undo puts them back.</div>` : ''}
        <div class="text-xs text-muted" style="margin-top:6px">Files outside Git (.env, data) are never touched.</div>`, () => run('force'), true);
    };

    async function load(body) {
      out.innerHTML = '<div class="text-sm text-muted">Asking the repository what is new...</div>';
      pull.hidden = force.hidden = true;
      busy = true;
      try { pv = await API.post(`/compose/${enc}/git/preview`, body); busy = false; m.setStatus('done', 'what is new is shown'); }
      catch (e) {
        busy = false; m.setStatus('failed', e.message);
        out.innerHTML = `<div class="insight-card danger">${escapeHtml(e.message)}</div><div data-gw-fix style="margin-top:8px"></div>${branchRow(body.branch || '')}`;
        // the repository refused or could not be read: choose a token or an SSH key here, then it is asked again
        const fix = needsAccess(e) && accessButton(project, () => load(body), false);
        if (fix) out.querySelector('[data-gw-fix]').append(fix, Object.assign(document.createElement('span'), { className: 'text-sm text-muted', textContent: ' an access token or an SSH key - asked again after you save' }));
        wireBranch(); return;
      }
      const v = gitPreviewView(pv);
      out.innerHTML = `
        <div class="ui-sub td-mono" style="word-break:break-all">${escapeHtml(pv.repoUrl || '')}</div>
        <div style="font-weight:600;margin:6px 0 10px">${escapeHtml(v.title)}</div>
        ${v.upToDate ? '<div class="insight-card success" style="margin-bottom:8px">Already at the newest commit - nothing to pull.</div>' : ''}
        ${v.sections.filter(s => s.items.length).map(s => `<div class="card" style="padding:10px 12px;margin-bottom:8px"><div style="font-weight:600;font-size:13px">${escapeHtml(s.title)}</div>
          ${s.key === 'here' ? list(s.items, i => `<li style="color:${LEVEL_COLOR[i.level]}">${escapeHtml(i.text)}</li>`) : list(s.items, i => `<li class="td-mono" style="font-size:12px">${escapeHtml(i)}</li>`)}</div>`).join('')}
        ${!v.canPull && !v.upToDate && v.pullTitle ? `<div class="insight-card warning" style="margin-bottom:8px">${escapeHtml(v.pullTitle)}</div>` : ''}
        ${v.canSetAside ? `<label class="text-sm" style="display:flex;gap:6px;align-items:flex-start;margin-bottom:8px"><input type="checkbox" id="gw-aside" style="margin-top:3px">
          <span>I know these files - <b>move the ${v.inTheWay} file${v.inTheWay === 1 ? '' : 's'} in the way to a backup</b> and continue.
          <span class="ui-sub" style="display:block">${v.inTheWaySame === v.inTheWay ? `All of them are exactly what the update brings (copied here outside Git) - nothing is lost.` : `${v.inTheWaySame} of them are the same as in the update, ${v.inTheWay - v.inTheWaySame} differ.`} They are kept in <span class="td-mono">.git/dockgate-aside</span>, never deleted; <b>Undo</b> in the Git tab puts them back. Other files outside Git (.env, data) are not touched.</span></span></label>` : ''}
        ${branchRow(pv.switching ? pv.branch : (pv.currentBranch || pv.branch))}
        <label class="text-sm" style="display:flex;gap:6px;align-items:center;margin-top:8px"><input type="checkbox" id="gw-redeploy" ${opts.redeploy === false ? '' : 'checked'}> Start the stack again after the update (docker compose up --build)</label>${pv.filesInDockGate ? '<div class="text-sm" data-gw-copynote style="color:var(--warning);margin-top:4px"></div>' : ''}`;
      wireBranch();
      // kept in DockGate: without a start the update stays in DockGate - the server keeps its old files
      const copyNote = out.querySelector('[data-gw-copynote]');
      if (copyNote) {
        const say = () => { copyNote.textContent = out.querySelector('#gw-redeploy').checked ? '' : 'The files are kept in DockGate: without a start they are not copied to the server - it keeps the old ones (Settings > Files live > Copy to the server now copies them).'; };
        out.querySelector('#gw-redeploy').addEventListener('change', say); say();
      }
      const asideBox = out.querySelector('#gw-aside');
      const setButtons = () => {
        const aside = !!(asideBox && asideBox.checked);
        // set aside: Pull goes on when nothing but those files was in its way; Force pull always
        pull.textContent = v.pullLabel; pull.hidden = v.upToDate; pull.disabled = !(v.canPull || (aside && v.onlyInTheWay)); pull.title = pull.disabled ? v.pullTitle : '';
        force.textContent = v.forceLabel; force.hidden = v.upToDate || v.canPull && !pv.target; force.disabled = !!v.forceBlocked && !aside; force.title = force.disabled ? v.forceBlocked : '';
      };
      if (asideBox) asideBox.addEventListener('change', setButtons);
      setButtons();
    }
    const branchRow = (b) => `<div style="display:flex;gap:6px;align-items:center;margin-top:8px;flex-wrap:wrap">
        <label for="gw-branch" class="text-sm">Branch</label>
        <input class="input" id="gw-branch" value="${escapeHtml(b)}" spellcheck="false" style="width:200px;font-family:var(--font-mono)">
        <button type="button" class="btn btn-secondary btn-sm" data-gw-branch>Preview this branch</button></div>`;
    function wireBranch() {
      const btn = ov.querySelector('[data-gw-branch]');
      if (btn) btn.onclick = () => { const b = ov.querySelector('#gw-branch').value.trim(); load(b ? { branch: b } : {}); };
      if (opts.focusBranch) { const i = ov.querySelector('#gw-branch'); if (i) i.focus(); opts.focusBranch = false; }
    }
    load(opts.target ? { target: opts.target } : (opts.branch ? { branch: opts.branch } : {}));
    return m;
  }

  /**
   * Pull one project of "Update all" with its preview; a preview that got too old while the list was open (410) is
   * taken again and the pull goes on when it still can. Returns the update's answer ({ jobId }) or { upToDate: true };
   * throws with the reason when the project is blocked by now.
   */
  async function updateOne(api, name, preview, redeploy) {
    const url = `/compose/${encodeURIComponent(name)}/git`;
    try { return await api.post(`${url}/update`, { previewId: preview.previewId, mode: 'pull', redeploy }); }
    catch (e) {
      if (e.status !== 410) throw e;
      const fresh = await api.post(`${url}/preview`, { bulk: true });
      if (fresh.upToDate) return { upToDate: true };
      if (!fresh.canPull) throw Object.assign(new Error(`blocked now: ${fresh.reason}`), { status: 409 });
      return api.post(`${url}/update`, { previewId: fresh.previewId, mode: 'pull', redeploy });
    }
  }

  /** "Update all from Git": every given project previewed, the ones that can move forward pulled (never forced). */
  function openAll(projects, opts = {}) {
    const names = (projects || []).map(p => p.name || p);
    const m = showModal(`Update all from Git - ${names.length} project${names.length === 1 ? '' : 's'}`, `
      <div class="text-sm text-muted" style="margin-bottom:8px">Each project is previewed first. Only projects that can move forward are pulled; the others say why - open them to decide (Force pull).</div>
      <div class="table-wrapper" style="max-height:52vh;overflow:auto"><table><thead><tr><th></th><th>Project</th><th>State</th><th></th></tr></thead><tbody>
      ${names.map(n => `<tr data-ua="${escapeHtml(n)}"><td><input type="checkbox" disabled aria-label="Pull ${escapeHtml(n)}"></td><td><b>${escapeHtml(n)}</b></td><td class="text-sm" data-ua-state>checking...</td><td data-ua-open></td></tr>`).join('')}
      </tbody></table></div>
      <label class="text-sm" style="display:flex;gap:6px;align-items:center;margin-top:8px"><input type="checkbox" id="ua-redeploy" checked> Start each stack again after its update</label>`,
      [{ label: 'Close', className: 'btn btn-secondary', onClick: () => opts.onDone && opts.onDone() }],
      { label: `Update all from Git - ${names.length} project${names.length === 1 ? '' : 's'}`, keepAlive: () => working > 0 });
    let working = 0; // rows being previewed or pulled: closing tucks the window away meanwhile
    const ov = m.overlay;
    const go = document.createElement('button'); go.className = 'btn btn-primary'; go.textContent = 'Pull selected'; go.disabled = true;
    ov.querySelector('.modal-footer').appendChild(go);
    const previews = {};
    const row = (n) => ov.querySelector(`tr[data-ua="${CSS.escape(n)}"]`);
    const setState = (n, html) => { const r = row(n); if (r) r.querySelector('[data-ua-state]').innerHTML = html; };
    const queue = [...names];
    const worker = async () => {
      working++;
      try { while (queue.length) { await previewRow(queue.shift()); } }
      finally { working--; if (!working) m.setStatus('done', 'every project was checked'); }
    };
    // one row: its preview; a repository that refused or could not be read gets Access... and is asked again after Save
    const previewRow = async (n) => {
      row(n).querySelector('[data-ua-open]').innerHTML = '';
      setState(n, 'checking...');
      {
        try {
          const p = await API.post(`/compose/${encodeURIComponent(n)}/git/preview`, { bulk: true }); // Update all: a held stack waits
          previews[n] = p;
          const cb = row(n).querySelector('input');
          if (p.upToDate) setState(n, '<span class="text-muted">up to date</span>');
          else if (p.canPull) { cb.disabled = false; cb.checked = true; setState(n, `${p.incoming.length} new commit${p.incoming.length === 1 ? '' : 's'} on ${escapeHtml(p.branch)}`); }
          else {
            setState(n, `<span style="color:var(--warning,#d29922)">blocked: ${escapeHtml(p.reason)}</span>`);
            const b = document.createElement('button'); b.className = 'btn btn-xs btn-secondary'; b.textContent = 'Open';
            b.onclick = () => open(n, { openLog: opts.openLog, onDone: opts.onDone });
            row(n).querySelector('[data-ua-open]').appendChild(b);
          }
        } catch (e) {
          setState(n, `<span style="color:var(--danger,#f85149)">${escapeHtml(e.message)}</span>`);
          const fix = needsAccess(e) && accessButton(n, () => previewRow(n), true);
          if (fix) row(n).querySelector('[data-ua-open]').appendChild(fix);
        }
        go.disabled = !ov.querySelector('tbody input:checked');
      }
    };
    Promise.all([worker(), worker(), worker()]);
    go.onclick = async () => {
      go.disabled = true;
      working++;
      try { await pullSelected(); } finally { working--; m.setStatus('done', 'the selected projects were pulled'); }
    };
    const pullSelected = async () => {
      const redeploy = ov.querySelector('#ua-redeploy').checked;
      for (const cb of [...ov.querySelectorAll('tbody input:checked')]) {
        const n = cb.closest('tr').dataset.ua; cb.disabled = true;
        setState(n, 'pulling...');
        try {
          const r = await updateOne(API, n, previews[n], redeploy);
          if (r.upToDate) { setState(n, '<span class="text-muted">up to date</span>'); continue; }
          let job = { status: 'running' };
          for (let i = 0; i < 1800 && job.status === 'running'; i++) { await new Promise(x => setTimeout(x, 1000)); job = await API.get(`/compose/deploy-job/${r.jobId}`); }
          setState(n, job.status === 'done' ? '<span style="color:var(--success,#3fb950)">updated</span>' : `<span style="color:var(--danger,#f85149)">${escapeHtml(job.error || 'failed')}</span>`);
        } catch (e) { setState(n, `<span style="color:var(--danger,#f85149)">${escapeHtml(e.message)}</span>`); }
      }
    };
    return m;
  }

  /**
   * Is this error of a preview one the access to the repository may fix (a token or an SSH key in Access...)? A failed
   * read / fetch of the repository (502) or git's access messages; not a folder git refuses, a lock or "not Git".
   */
  function needsAccess(e) {
    if (!e) return false;
    if (e.status === 502) return true;
    return /Git > Access|access token|could not read (Username|Password)|Permission denied \(publickey\)|Authentication failed/i.test(String(e.message || ''));
  }
  /** An Access... button (token / SSH key) for project; after Save, after() runs. null where the dialog is not there. */
  function accessButton(project, after, small) {
    if (!window.GitAccess) return null;
    const b = document.createElement('button'); b.className = `btn ${small ? 'btn-xs ' : 'btn-sm '}btn-secondary`; b.textContent = 'Access...';
    b.title = 'How DockGate reaches the repository: an access token or an SSH key - DockGate asks again after you save';
    b.onclick = () => window.GitAccess.open(project, { onSaved: after });
    return b;
  }

  /**
   * Why the page of a stack the list shows as Git has no repository, branch or commit to show: the reason the server
   * gave (GET .../git: gitError), or a general one. null when the stack's Git was read.
   */
  function gitReadProblem(git) {
    if (git && git.gitManaged && !git.folderGone) return null; // folderGone: the record is read, its folder is not there
    return (git && git.gitError) || "DockGate can not read this stack's Git checkout (its folder may be gone, or git on the server refused it)";
  }

  /**
   * Under an SSH key choice: says when the key is already connected to another GitHub repository (GitHub takes one
   * deploy key into one repository only) - el gets the text, or is emptied. project: the project itself, not counted.
   */
  let keyCheck = 0;
  async function keyUsageNote(el, keyId, repoUrl, project) {
    if (!el) return;
    const mine = ++keyCheck;
    if (!keyId || !String(repoUrl || '').trim()) { el.textContent = ''; return; }
    try {
      const r = await API.get(`/compose/key-usages?key=${encodeURIComponent(keyId)}&repo=${encodeURIComponent(repoUrl)}${project ? `&project=${encodeURIComponent(project)}` : ''}`);
      if (mine === keyCheck) el.textContent = r.message || '';
    } catch (e) { if (mine === keyCheck) el.textContent = ''; } // the note is a hint: the deploy itself says what is wrong
  }

  /**
   * "New key for this repository": DockGate makes an SSH key for this one repository (GitHub takes a deploy key into one
   * repository only), puts it into select (chosen) and shows in box its public half, a Copy button and the host's page
   * where it is added. Returns { key, repoUrl (SSH form), addUrl } or null when it could not be made.
   */
  async function newRepoKey(repoUrl, select, box) {
    if (!String(repoUrl || '').trim()) { showToast('Type the repository URL first', 'warning'); return null; }
    let r;
    try { r = await API.post('/compose/repo-key', { repoUrl }); } catch (e) { showToast(e.message, 'error', 8000); return null; }
    if (select) {
      const o = document.createElement('option'); o.value = String(r.key.id); o.textContent = r.key.name;
      select.appendChild(o); select.value = String(r.key.id); select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (box) {
      box.innerHTML = `<div class="insight-card" style="margin-top:6px"><div style="width:100%">
        <div class="text-sm"><b>${escapeHtml(r.key.name)}</b> was made for this repository. Add its public key as a <b>deploy key</b> of the repository${r.addUrl ? ` - <a href="${escapeHtml(r.addUrl)}" target="_blank" rel="noopener noreferrer">open the page ↗</a>` : ' (the repository\'s settings > Deploy keys)'}. Leave <i>Allow write access</i> unticked. Then press Test.</div>
        <div style="display:flex;gap:6px;margin-top:6px"><input class="input td-mono" readonly data-rk-pub style="flex:1;min-width:0" value="${escapeHtml(r.key.public_key)}" aria-label="Public key"><button type="button" class="btn btn-secondary btn-sm" data-rk-copy>Copy</button></div>
      </div></div>`;
      const pub = box.querySelector('[data-rk-pub]');
      box.querySelector('[data-rk-copy]').onclick = () => { pub.select(); (navigator.clipboard ? navigator.clipboard.writeText(pub.value) : Promise.reject()).then(() => showToast('Public key copied'), () => document.execCommand && document.execCommand('copy')); };
    }
    return r;
  }

  window.GitWindow = { open, openAll, gitPreviewView, historyRowText, updateOne, needsAccess, gitReadProblem, keyUsageNote, newRepoKey };
})();
