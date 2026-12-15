// Git > Git on the server...: can a person who logs in to the server run `git pull` in this stack's clone - and if
// not, what DockGate would change to put it right (GET/POST /api/compose/:project/git/by-hand, server/git-by-hand.js).
// It changes only the clone's .git/config and DockGate's key file on the server, after showing what and asking; a
// fix that still fails at the last check is put back.
(function () {
  const STEP = { key: 'key file', sshCommand: 'core.sshCommand', fetch: 'remote.origin.fetch', url: 'origin' };

  /** The pill for a health-check row's byHand ({ works, blocked, canFix } or { applicable: false }). */
  function pill(b) {
    if (!b || b.applicable === false) return '<span class="ui-sub">-</span>';
    if (b.works) return UI.pill('ok', 'works');
    if (b.canFix) return UI.pill('warn', 'can be fixed');
    return UI.pill('bad', 'does not work');
  }

  const planHtml = (plan) => `<div class="ui-sub" style="margin:10px 0 4px">DockGate would change only this clone's settings - not its files, branch or commits, not the server's ~/.ssh:</div>
    <ul style="margin:0;padding-left:18px">${plan.map(p => `<li style="margin:4px 0"><b>${escapeHtml(p.label)}</b>
      ${p.to ? `<div class="ui-sub td-mono" style="word-break:break-all">${escapeHtml(STEP[p.id] || p.id)}: ${p.from ? `${escapeHtml(p.from)} → ` : ''}${escapeHtml(p.to)}</div>` : ''}</li>`).join('')}</ul>
    <div class="ui-sub" style="margin-top:8px">It then checks the way you would (<span class="td-mono">git ls-remote</span> with the clone's own settings); if that still fails, every setting is put back as it was.</div>`;

  function view(c) {
    if (c.applicable === false) return `<div class="insight-card">${escapeHtml(c.reason)}</div>`;
    const who = c.user ? ` as <b>${escapeHtml(c.user)}</b>` : '';
    if (c.works && !(c.plan || []).length) return `<div class="insight-card success">✓ <span class="td-mono">git pull</span> works on the server${who}, in this stack's folder.</div>`;
    let h = c.works
      ? `<div class="insight-card success">✓ <span class="td-mono">git pull</span> works on the server${who}. Some settings differ from what DockGate uses (another branch would not be seen by hand, for one).</div>`
      : `<div class="insight-card warning"><span class="td-mono">git pull</span> does not work on the server${who}.${c.problem ? `<div class="ui-sub" style="margin-top:6px;white-space:pre-wrap;word-break:break-word">${escapeHtml(c.problem.slice(0, 600))}</div>` : ''}</div>`;
    if (c.blocked) h += `<div class="insight-card" style="margin-top:10px">${escapeHtml(c.reason)}</div>`;
    else if ((c.plan || []).length) h += planHtml(c.plan);
    return h;
  }

  /** Open the window for one stack. opts.onDone: after a fix. */
  async function open(project, opts = {}) {
    const enc = encodeURIComponent(project);
    let busy = true;
    const m = showModal(`Git on the server - ${escapeHtml(project)}`, '<div data-gbh class="text-sm text-muted">Checking the clone on the server (read only)...</div>',
      [{ label: 'Close', className: 'btn btn-secondary' }], { label: `Git on the server - ${project}`, keepAlive: () => busy });
    const ov = m.overlay, out = ov.querySelector('[data-gbh]'), footer = ov.querySelector('.modal-footer');
    const modalEl = ov.querySelector('.modal'); if (modalEl) modalEl.style.width = 'min(720px, 95vw)';
    const btn = (label, cls) => { const b = document.createElement('button'); b.className = `btn ${cls}`; b.textContent = label; b.hidden = true; footer.prepend(b); return b; };
    const fixBtn = btn('Fix', 'btn-primary'), againBtn = btn('Check again', 'btn-secondary'), accessBtn = btn('Access...', 'btn-secondary');
    const show = (c) => {
      out.className = ''; out.innerHTML = view(c);
      fixBtn.hidden = !(c.applicable !== false && !c.blocked && (c.plan || []).length);
      accessBtn.hidden = !(c.blocked === 'token' || c.blocked === 'no-key');
      againBtn.hidden = c.applicable === false;
    };
    const load = async () => {
      busy = true; out.className = 'text-sm text-muted'; out.textContent = 'Checking the clone on the server (read only)...';
      try { show(await API.get(`/compose/${enc}/git/by-hand`)); m.setStatus('done', 'checked'); }
      catch (e) { out.innerHTML = `<div class="insight-card danger">${escapeHtml(e.message)}</div>`; m.setStatus('failed', e.message); }
      finally { busy = false; }
    };
    againBtn.onclick = load;
    accessBtn.onclick = () => { if (window.GitAccess) window.GitAccess.open(project, { onSaved: load }); };
    fixBtn.onclick = async () => {
      busy = true; fixBtn.disabled = true; out.className = 'text-sm text-muted'; out.textContent = 'Changing the clone\'s settings, then checking...';
      try {
        const r = await API.post(`/compose/${enc}/git/by-hand`, {});
        if (r.works) {
          out.className = '';
          out.innerHTML = `<div class="insight-card success">✓ <span class="td-mono">git pull</span> works on the server now.${(r.changed || []).length ? `<div class="ui-sub" style="margin-top:6px">Changed: ${r.changed.map(p => escapeHtml(STEP[p.id] || p.id)).join(', ')}</div>` : ''}</div>`;
          fixBtn.hidden = true; m.setStatus('done', 'git pull works');
          if (opts.onDone) opts.onDone();
        } else {
          out.className = '';
          out.innerHTML = `<div class="insight-card warning">It still does not work, so nothing was kept${r.rolledBack ? ' - every setting is as it was' : ''}.<div class="ui-sub" style="margin-top:6px;white-space:pre-wrap;word-break:break-word">${escapeHtml(String(r.problem || '').slice(0, 600))}</div></div>
            <div class="ui-sub" style="margin-top:8px">Most often the key is not added to the repository yet: its public key goes into the repository's Deploy keys (GitHub: Settings > Deploy keys) - see <b>Access...</b>. One GitHub deploy key opens one repository only.</div>`;
          accessBtn.hidden = false; m.setStatus('failed', 'still not working');
        }
      } catch (e) { out.innerHTML = `<div class="insight-card danger">${escapeHtml(e.message)}</div>`; m.setStatus('failed', e.message); }
      finally { busy = false; fixBtn.disabled = false; }
    };
    load();
  }

  window.GitByHand = { open, pill };
})();
