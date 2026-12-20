// Deploy > Projects, one project per repository: the stacks of one checkout are one row that opens to its stacks, and
// one page for what they share (Git, automatic deploy, deploys). The server says which stacks belong together: group
// { id, name, dir, record, stacks, starts } on their rows (server/project-groups.js). Pure functions - tested in
// test/unit/project-groups-ui.test.js.
const ProjectGroups = (() => {
  const esc = (s) => escapeHtml(String(s == null ? '' : s));
  const keyOf = (p) => (p.group ? `${p.otherServer ? p.otherServer.id : ''}\n${p.group.id}` : null);
  const runsWhole = (p) => p.total > 0 && p.running === p.total;

  /** The rows of the list: { stack } for one on its own, { group, stacks } where two or more belong together. */
  function arrange(list) {
    const by = new Map();
    for (const p of list || []) { const k = keyOf(p); if (k) by.set(k, [...(by.get(k) || []), p]); }
    const out = [], done = new Set();
    for (const p of list || []) {
      const k = keyOf(p), rows = k ? by.get(k) : null;
      if (!rows || rows.length < 2) { out.push({ stack: p }); continue; }
      if (done.has(k)) continue;
      done.add(k);
      const at = (x) => { const i = p.group.stacks.indexOf(x.name); return i < 0 ? p.group.stacks.length : i; };
      out.push({ group: p.group, stacks: [...rows].sort((a, b) => at(a) - at(b)) });
    }
    return out;
  }

  /** [kind of UI.pill, words]: how many of the stacks run; one on Swarm is counted on its own. */
  function state(stacks) {
    const here = stacks.filter(p => !p.onSwarm), swarm = stacks.length - here.length;
    const up = here.filter(runsWhole).length, some = here.some(p => p.running > 0), tail = swarm ? `, ${swarm} on Swarm` : '';
    if (!here.length) return ['info', 'on Swarm'];
    if (!some) return ['off', `stopped${tail}`];
    return [up === here.length ? 'ok' : 'warn', `${up} of ${here.length} running${tail}`];
  }

  /** The stack that holds the project's Git record goes last: the files in DockGate and the record go with it. */
  const deleteOrder = (rows) => { const last = (p) => (p.group && p.group.record && p.group.id === p.name ? 1 : 0); return [...rows].sort((a, b) => last(a) - last(b)); };
  /** May a delete of the whole project take its files? Never a checkout made by hand or an adopted folder. */
  const filesGo = (group, stacks) => group.record && !stacks.some(p => p.deploySource === 'adopt');
  function deleteText(group, stacks) {
    const kept = (stacks.find(p => p.filesLive && p.filesLive.serverFolder) || {}).filesLive;
    const folder = kept ? `${esc(kept.folder)}</span> in DockGate and <span class="td-mono">${esc(kept.serverFolder)}</span> on the server` : `${esc(group.dir)}</span>`;
    return `<div class="text-sm">These ${stacks.length} stacks are stopped and their containers removed: ${stacks.map(p => `<b>${esc(p.name)}</b>`).join(', ')}.</div>
      <div class="text-sm">Their files are in <span class="td-mono">${folder}${filesGo(group, stacks) ? '.' : '. They stay: DockGate did not make this folder.'}</div>`;
  }

  /** The tabs of a page: what the stacks of a project share is on the project's, the rest on the stack's. */
  function tabs({ group, whole, isGit }) {
    const shared = !!(group && group.record);
    const all = [['overview', 'Overview'], ['services', 'Services'], ['files', 'Files'], ['git', 'Git'], ['deploys', 'Deploys'], ['automation', 'Automation'], ['settings', 'Settings']];
    const has = { overview: true, settings: true, services: !whole, files: !whole, git: isGit && (whole ? shared : !shared), deploys: whole ? shared : !shared, automation: whole ? shared : !shared };
    return all.filter(([k]) => has[k]);
  }

  /** lists: [[stack, its deploys]] -> one list, newest first; a deploy of the whole project is listed once. */
  function mergeDeploys(lists, owner) {
    const seen = new Map();
    for (const [stack, rows] of lists) for (const d of rows) {
      if (seen.has(d.id)) continue;
      let whole = false;
      try { whole = !!(JSON.parse(d.details || 'null') || {}).whole; } catch (e) { /* cut short when it was stored: shown under its stack */ }
      seen.set(d.id, { ...d, stack: whole ? owner : stack, whole });
    }
    return [...seen.values()].sort((a, b) => (b.finished_at || 0) - (a.finished_at || 0) || b.id - a.id);
  }

  /** The row of a project with several stacks. opts: open, where (the text of the Where column). */
  function rowHtml({ group: g, stacks }, { open, where }) {
    const id = esc(g.id), other = stacks[0].otherServer, git = stacks.find(p => p.gitInfo && p.gitInfo.repoUrl) || stacks.find(p => p.isGit) || {}, info = git.gitInfo || {};
    const act = (verb) => `data-pg-action="${verb}" data-pg="${id}"`;
    const allUp = stacks.every(p => p.onSwarm || runsWhole(p));
    const actions = other
      ? `<button class="btn btn-xs btn-secondary" data-switch-server="${esc(other.id)}">Switch to ${esc(other.name)}</button>`
      : `${allUp && g.record ? `<button class="btn btn-xs btn-secondary" data-git-update="${id}" title="See what is new in Git, then pull it and start the stacks again">Update...</button>` : allUp ? `<button class="btn btn-xs btn-secondary" ${act('restart')}>${Icons.restart} Restart</button>` : `<button class="btn btn-xs btn-secondary" ${act('up')}>${Icons.play} Up</button>`}
        ${UI.menu([
          { label: `${Icons.eye} Open the project`, attrs: `data-open-group="${id}"` },
          '-',
          { label: `${Icons.play} Up, all stacks`, attrs: act('up') },
          { label: `${Icons.restart} Restart, all stacks...`, attrs: act('restart') },
          g.record ? { label: 'Update from Git...', attrs: `data-git-update="${id}"` } : null,
          { label: `${Icons.stop} Down, all stacks...`, attrs: act('down') },
          '-',
          { label: `${Icons.trash} Delete the project...`, attrs: `data-pg-delete="${id}"`, danger: true },
        ])}`;
    const name = other ? `<span style="font-weight:600">${esc(g.name)}</span>` : `<a href="#" data-open-group="${id}" style="color:inherit;font-weight:600">${esc(g.name)}</a>`;
    return `<tr${!other && g.record ? ` data-gitproj="${id}"` : ''}>
      <td style="text-align:center">${other ? '' : `<input type="checkbox" class="bulk-group" data-pg="${id}" aria-label="Select every stack of ${esc(g.name)}">`}</td>
      <td class="td-name"><button type="button" class="btn btn-xs btn-secondary" data-pg-toggle="${id}" aria-expanded="${!!open}" aria-label="Stacks of ${esc(g.name)}" style="padding:0 6px;margin-right:6px">${open ? '▾' : '▸'}</button>${name} <span class="ui-sub">${stacks.length} stacks</span><div class="td-mono text-xs text-muted" title="${esc(g.dir)}" style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(g.dir)}</div></td>
      <td class="text-sm">${esc(where)}</td>
      <td>${git.isGit || info.repoUrl || !g.record ? UI.chip(`git${info.branch ? `, ${esc(info.branch)}` : ''}`, { title: info.repoUrl || 'One Git checkout' }) : UI.chip('git')}</td>
      <td>${other ? UI.pill('off', 'on another server') : UI.pill(...state(stacks))}</td>
      <td class="text-sm">${stacks.map(p => esc(p.name)).join(', ')}</td>
      <td><div class="td-actions" style="justify-content:flex-end">${actions}</div></td></tr>`;
  }

  return { arrange, state, deleteOrder, filesGo, deleteText, tabs, mergeDeploys, rowHtml };
})();
