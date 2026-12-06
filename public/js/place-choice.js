// Deploy > New project: the "Files live" choice of every new-project flow (Git, folder, editor, template) -
// On the server (the default: an SSH server's folder, or /opt/stacks/<name> on DockGate's own host) or In DockGate.
// GET /api/compose/places says what is possible on the server in use (server/routes/compose.js, Deploy Phase 2a).
(function () {
  /**
   * What to show for a project name: the choice and what is selected (`picked`: the user's choice so far, kept on a
   * redraw). opts.git: the Git flow - git on an SSH server then matters, and its absence is said where it is chosen.
   */
  function view(places, name, picked, opts = {}) {
    const v = viewFor(places, name, opts);
    const opt = picked && Array.from(v.options).find(o => o.value === picked && !o.disabled);
    if (opt) v.selected = picked;
    return v;
  }
  function viewFor(places, name, opts = {}) {
    const n = name || '<project>';
    const p = places || {};
    const srv = p.server || {}, dg = p.dockgate || {};
    if (p.remote) {
      // an SSH server (Deploy Phase 2b): the files live in the server folder, or DockGate keeps them and copies them there
      // On the server stays the default even without git there: In DockGate is only ever the user's own choice
      const noGit = opts.git && srv.git === false
        ? ' Git is not installed on this server - install git there first (e.g. apt install git, dnf install git), or the clone fails.' : '';
      const options = [
        { value: 'server', label: `On the server: ${String(srv.folder || '~/.dockgate/projects').replace(/\/+$/, '')}/${n} (or the folder above)`, disabled: !srv.available,
          help: `The files (and Git) live in this folder on the server and run there.${noGit}` },
        { value: 'dockgate', label: 'In DockGate, copied to the server', disabled: !dg.available,
          help: dg.available ? 'DockGate keeps the files (and Git) and copies them to the server before every deploy. There is no Git on the server then: Pull, Update and branches work in DockGate, the server only gets the files. Files the server makes itself (data, a .env made there) are left alone; a file changed by hand on the server is never overwritten without asking.' : (dg.reason || 'Not available') },
      ];
      return { choice: true, remote: true, selected: 'server', options, note: '' };
    }
    const options = [
      { value: 'server', label: `On this host: ${String(srv.folder || '/opt/stacks').replace(/\/+$/, '')}/${n}`, disabled: !srv.available,
        help: srv.available ? 'The project\'s files live in this host folder and run there - bind mounts like ./data are real folders on the host.' : (srv.reason || 'Not available') },
      { value: 'dockgate', label: 'In DockGate (its data folder)', disabled: !dg.available,
        help: 'Kept inside DockGate\'s data folder. A relative bind mount such as ./data then points at a folder the host does not see - the service gets an empty folder.' },
    ];
    const def = p.default === 'server' && srv.available ? 'server' : 'dockgate';
    return { choice: true, selected: def, options, note: '' };
  }

  /** The `target` part of a new-project request: the place, and a folder only when it is not the default one. */
  function target(place, folder, stacksFolder, name) {
    if (place !== 'server') return { place: 'dockgate' };
    const f = String(folder || '').trim().replace(/\/+$/, '');
    const def = `${String(stacksFolder || '').replace(/\/+$/, '')}/${name}`;
    return f && f !== def ? { place: 'server', folder: f } : { place: 'server' };
  }

  /** The `target` part for an SSH server: only the place - the form's own server-folder field gives the folder. */
  function remoteTarget(place) { return { place: place === 'dockgate' ? 'dockgate' : 'server' }; }

  /** The choice as HTML (radio buttons + folder field - not on an SSH server, whose form has its own), ids prefixed with `id`. */
  function html(v, id) {
    if (!v.choice) return `<div class="text-xs text-muted" data-place-note="${id}">${escapeHtml(v.note)}</div>`;
    return `<fieldset class="ui-field" style="border:0;padding:0;margin:0"><legend class="ui-label">Files live</legend>
      ${v.options.map(o => `<label class="text-sm" style="display:flex;gap:6px;align-items:flex-start;margin:3px 0${o.disabled ? ';opacity:.6' : ''}">
        <input type="radio" name="${id}-place" value="${o.value}" ${o.value === v.selected ? 'checked' : ''} ${o.disabled ? 'disabled' : ''}>
        <span><b>${escapeHtml(o.label)}</b><br><span class="text-xs text-muted">${escapeHtml(o.help)}</span></span></label>`).join('')}
      ${v.remote ? '' : `<label class="text-xs text-muted" for="${id}-folder" style="display:block;margin-top:4px">Another folder inside the host folder (optional)</label>
      <input class="input" id="${id}-folder" spellcheck="false" placeholder="leave empty for the folder above" style="width:100%;font-family:var(--font-mono)">`}</fieldset>`;
  }

  /**
   * Fill `el` from GET /compose/places; returns read() -> the target part for the request. nameInput (optional): the
   * form's project-name field - the folder shown follows it as it is typed, the choice made stays. opts: as for view().
   */
  async function mount(el, id, nameOf, nameInput, opts = {}) {
    let places = null;
    try { places = await API.get('/compose/places'); } catch (e) { el.innerHTML = ''; return () => undefined; }
    const draw = () => {
      const checked = el.querySelector(`input[name="${id}-place"]:checked`);
      const folder = el.querySelector(`#${id}-folder`);
      const typed = folder ? folder.value : '';
      el.innerHTML = html(view(places, nameOf() || '', checked ? checked.value : undefined, opts), id);
      const again = el.querySelector(`#${id}-folder`); if (again) again.value = typed;
    };
    draw();
    if (nameInput) nameInput.addEventListener('input', draw);
    return () => {
      const checked = el.querySelector(`input[name="${id}-place"]:checked`);
      if (places.remote) return remoteTarget(checked ? checked.value : 'server'); // the form's remote fields give the folder
      const folder = (el.querySelector(`#${id}-folder`) || {}).value || '';
      return target(checked ? checked.value : 'dockgate', folder, (places.server || {}).folder, nameOf());
    };
  }

  window.PlaceChoice = { view, target, remoteTarget, html, mount };
})();
