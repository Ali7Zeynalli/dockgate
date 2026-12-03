// Deploy Phase 2b: where a project's files live (the project page's Settings row), Move files, and the choice when a
// file of a project kept in DockGate was changed by hand on its server (api.js asks through askDrift and sends the
// request again with { mirror: 'overwrite' | 'keep' }). Server side: server/routes/compose.js (move, mirror routes).
(function () {
  const KIND = {
    changed: 'changed on the server',
    deleted: 'deleted on the server',
    'server-only': 'the server has its own file with this name',
  };

  /** The drift list in words, one file per line (at most 15). */
  function driftText(list) {
    const l = Array.isArray(list) ? list : [];
    return l.slice(0, 15).map(d => `${d.path}: ${KIND[d.kind] || d.kind}`).join('\n') + (l.length > 15 ? `\n... and ${l.length - 15} more` : '');
  }

  /** One sentence: where the files of a project live (filesLive from GET /api/compose). */
  function describe(fl) {
    if (!fl) return '';
    if (fl.place === 'dockgate' && fl.remote) return `In DockGate (${fl.folder}), copied to ${fl.serverFolder} before each deploy. Edit them in the Files tab.`;
    if (fl.place === 'dockgate') return `In DockGate's data folder (${fl.folder}). A relative bind mount such as ./data points at a folder the host does not see - move the files to the host folder.`;
    if (fl.place === 'server' && fl.remote) return `On the server: ${fl.folder}`;
    if (fl.place === 'server') return `On this host: ${fl.folder}`;
    return `In ${fl.folder} (not moved by DockGate)`;
  }

  /** What Move files does, for its confirmation. */
  function moveText(fl) {
    if (!fl || !fl.move) return '';
    if (!fl.remote) return 'Stops the project, copies its files (with .git) to the host folder, copies the data of its bind mounts on the host, then starts it there. The old copy is kept aside in DockGate until the project is deleted.';
    if (fl.move === 'dockgate') return 'Copies the server folder\'s files (with .git) into DockGate - the folders its bind mounts use stay on the server. From then on DockGate keeps the files and Git, and copies them to the server before each deploy. Nothing restarts.';
    return 'Copies DockGate\'s files and .git to the server folder; from then on the files and Git live on the server. Nothing restarts; DockGate\'s copy is kept aside.';
  }

  /** Ask what to do with files changed by hand on the server: resolves 'overwrite', 'keep' or null (cancelled). */
  function askDrift(list) {
    return new Promise((resolve) => {
      const body = `<div class="ui-sub">These files of the server copy were changed by hand since DockGate last copied them:</div>
        <pre class="logs-viewer" style="max-height:220px;overflow:auto;font-size:12px;white-space:pre-wrap">${escapeHtml(driftText(list))}</pre>
        <div class="ui-sub"><b>Overwrite</b> puts DockGate's version on the server. <b>Keep the server's version</b> copies those files into DockGate first.</div>`;
      const m = showModal('Changed on the server', body, [
        { label: 'Cancel', className: 'btn btn-secondary', onClick: () => resolve(null) },
        { label: 'Keep the server\'s version', className: 'btn btn-secondary', onClick: () => resolve('keep') },
        { label: 'Overwrite', className: 'btn btn-danger', onClick: () => resolve('overwrite') },
      ]);
      const overlay = m && m.overlay;
      if (overlay) overlay.addEventListener('click', (e) => { if (e.target === overlay || e.target.closest('.modal-close')) resolve(null); });
    });
  }

  /** Confirm and start Move files; onJob(jobId) shows the job's log. */
  function openMove(project, fl, onJob) {
    const where = fl.move === 'server' ? (fl.remote ? 'to the server' : 'to the host folder') : 'into DockGate';
    showModal(`Move files ${where}`, `<div class="ui-sub">${escapeHtml(moveText(fl))}</div>`, [
      { label: 'Cancel', className: 'btn btn-secondary' },
      { label: 'Move files', className: 'btn btn-primary', onClick: async () => {
        try { const r = await API.post(`/compose/${encodeURIComponent(project)}/move`, { to: fl.move }); if (r && r.jobId) onJob(r.jobId); }
        catch (e) { showToast(e.message, 'error', 9000); }
      } },
    ]);
  }

  /** "Update from folder" uploads straight to the server folder: only for folder projects whose files live there. */
  function canUpdateFromFolder(p) {
    return !!p && p.deploySource === 'folder' && !(p.filesLive && p.filesLive.place === 'dockgate' && p.filesLive.remote);
  }

  /** The projects list's Where column (Deploy Phase 2c-1): the project's server, then where its files are. */
  function whereText(p, currentServerName) {
    const server = (p && p.otherServer && p.otherServer.name) || currentServerName || '';
    const fl = p && p.filesLive;
    if (!fl) return server;
    const files = fl.place === 'dockgate' ? (fl.remote ? 'in DockGate, copied there' : 'in DockGate') : fl.place === 'server' ? (fl.remote ? 'on the server' : 'on the host') : 'own folder';
    return `${server} · ${files}`;
  }

  window.FilesLive = { driftText, describe, moveText, askDrift, openMove, canUpdateFromFolder, whereText };
})();
