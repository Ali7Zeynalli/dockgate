// Deploy > New project: the "Files live" choice of every new-project flow (Git, folder, editor, template) -
// On the server (the default: an SSH server's folder, or /opt/stacks/<name> on DockGate's own host) or In DockGate.
// GET /api/compose/places says what is possible on the server in use (server/routes/compose.js, Deploy Phase 2a).
(function () {
  /** What to show for a project name: a choice (this host) or a note (SSH server), and what is selected. */
  function view(places, name) {
    const n = name || '<project>';
    const p = places || {};
    const srv = p.server || {}, dg = p.dockgate || {};
    if (p.remote) {
      // an SSH server (Deploy Phase 2b): the files live in the server folder, or DockGate keeps them and copies them there
      const options = [
        { value: 'server', label: `On the server: ${String(srv.folder || '~/.dockgate/projects').replace(/\/+$/, '')}/${n} (or the folder above)`, disabled: !srv.available,
          help: 'The files (and Git) live in this folder on the server and run there.' },
        { value: 'dockgate', label: 'In DockGate, copied to the server', disabled: !dg.available,
          help: dg.available ? 'DockGate keeps the files (and Git) and copies them to the server before every deploy. Files the server makes itself (data, a .env made there) are left alone; a file changed by hand on the server is never overwritten without asking.' : (dg.reason || 'Not available') },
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

  /** Fill `el` from GET /compose/places; returns read(name) -> target for the request (undefined on an SSH server). */
  async function mount(el, id, nameOf) {
    let places = null;
    try { places = await API.get('/compose/places'); } catch (e) { el.innerHTML = ''; return () => undefined; }
    const draw = () => { el.innerHTML = html(view(places, nameOf() || ''), id); };
    draw();
    return () => {
      const checked = el.querySelector(`input[name="${id}-place"]:checked`);
      if (places.remote) return remoteTarget(checked ? checked.value : 'server'); // the form's remote fields give the folder
      const folder = (el.querySelector(`#${id}-folder`) || {}).value || '';
      return target(checked ? checked.value : 'dockgate', folder, (places.server || {}).folder, nameOf());
    };
  }

  window.PlaceChoice = { view, target, remoteTarget, html, mount };
})();
