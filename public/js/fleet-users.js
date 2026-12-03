// Servers > Users: which user exists on which server (role, lock state, keys), and one SSH key added to or removed
// from many servers at once. API: /api/fleet-users (server/routes/fleet-users.js). Roles come from roleOf / ROLES
// in server-security.js, so a user reads the same here as in a server's own Users & keys tab.

/**
 * The matrix: one column per server (locked / unreadable ones kept, with their status) and one row per user name
 * found on any readable server, root first. A cell is null when the user does not exist on that server; servers
 * that were not read have no cell at all (unknown, not "missing").
 */
function buildUserMatrix(servers) {
  // readable servers first: a row of locked / unreadable columns would push the useful ones off-screen
  const rank = { ok: 0, locked: 1, error: 2 };
  const columns = servers.map(s => ({ id: s.id, name: s.name, status: s.status, error: s.error || '' }))
    .sort((a, b) => ((rank[a.status] ?? 3) - (rank[b.status] ?? 3)) || String(a.name).localeCompare(String(b.name)));
  const readable = servers.filter(s => s.status === 'ok');
  const names = [...new Set(readable.flatMap(s => s.users.map(u => u.name)))]
    .sort((a, b) => (a === 'root' ? -1 : b === 'root' ? 1 : a.localeCompare(b)));
  const rows = names.map(name => {
    const cells = {};
    for (const s of readable) {
      const u = s.users.find(x => x.name === name);
      cells[s.id] = u ? { role: roleOf(u), locked: !!u.locked, keys: u.keys.length, isConnection: !!u.isConnection } : null;
    }
    return { name, cells };
  });
  return { columns, rows };
}

/** The users of one server for its table: root first, then by name; [] for a server that was not read. */
function fleetServerRows(server) {
  if (!server || server.status !== 'ok') return [];
  return [...server.users].sort((a, b) => (a.name === 'root' ? -1 : b.name === 'root' ? 1 : a.name.localeCompare(b.name)))
    .map(u => ({ name: u.name, role: roleOf(u), locked: !!u.locked, keys: u.keys.length, isConnection: !!u.isConnection }));
}

/** The server the page opens with: the one chosen last when it is still there, else the first readable, else the first. */
function pickFleetServer(servers, last) {
  if (!servers || !servers.length) return null;
  if (last && servers.some(s => s.id === last)) return last;
  return (servers.find(s => s.status === 'ok') || servers[0]).id;
}

/** One per-server / per-target result of a fleet key change, in a few words. */
function fleetResultText(r) {
  switch (r.status) {
    case 'added': return 'added';
    case 'already': return 'already there';
    case 'removed': return 'removed';
    case 'locked': return 'needs its access password - open the server first';
    case 'skipped': return `skipped: ${r.message || ''}`;
    case 'refused': return `refused: ${r.message || ''}`;
    default: return `failed: ${r.message || 'unknown error'}`;
  }
}

const FLEET_OK_STATUSES = new Set(['added', 'already', 'removed']);
const fleetResultList = (results) => `<ul class="text-sm" style="margin:8px 0 0;padding-left:18px">${results.map(r =>
  `<li><b>${escapeHtml(r.serverName || r.serverId)}</b>, ${escapeHtml(r.user)}: ${FLEET_OK_STATUSES.has(r.status) ? '' : '<span class="text-muted">'}${escapeHtml(fleetResultText(r))}${FLEET_OK_STATUSES.has(r.status) ? '' : '</span>'}</li>`).join('')}</ul>`;

function fleetCellHtml(c) {
  if (c === undefined) return '<span class="ui-sub">?</span>';
  if (c === null) return '<span class="ui-sub">-</span>';
  const role = c.role === null ? 'root' : (ROLES[c.role] ? ROLES[c.role].label : 'Custom');
  return `${escapeHtml(role)}${c.locked ? ' ' + UI.pill('bad', 'locked') : ''}${c.isConnection ? ' ' + UI.pill('info', 'DockGate') : ''}<div class="ui-sub">${c.keys} key${c.keys === 1 ? '' : 's'}</div>`;
}

/** A column head: the server name; a locked server gets a button that opens it (where its password is asked). */
function fleetColumnHead(c) {
  if (c.status === 'locked') return `${escapeHtml(c.name)} ${UI.btn('locked - open', `data-open="${escapeHtml(c.id)}" title="This server needs its access password in this session - open it to type it" aria-label="${escapeHtml(c.name)} needs its access password - open it"`)}`;
  if (c.status === 'error') return `${escapeHtml(c.name)} ${UI.pill('bad', 'unreadable')}`;
  return escapeHtml(c.name);
}

// The page: one server at a time (chosen above the table, remembered in this browser) - or every server side by side
// with "Compare all servers". Users changed on a server: Server Console > Security > Users & keys.
const FLEET_PICK_KEY = 'dg-fleet-users-server', FLEET_ALL_KEY = 'dg-fleet-users-all';
const fleetPref = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } return null; };

async function renderFleetUsersInto(el) {
  el.innerHTML = '<div class="skeleton" style="height:160px;width:100%"></div>';
  let d;
  try { d = await API.get('/fleet-users'); } catch (e) { el.innerHTML = UI.errorState(e, { title: 'Users on your servers could not be read' }); return; }
  const servers = d.servers || [];
  const reload = () => renderFleetUsersInto(el);
  let pick = pickFleetServer(servers, fleetPref(FLEET_PICK_KEY));
  let all = fleetPref(FLEET_ALL_KEY) === '1';
  const statusText = (s) => (s.status === 'locked' ? ' - needs its access password' : s.status === 'error' ? ' - could not be read' : ` - ${s.users.length} user${s.users.length === 1 ? '' : 's'}`);
  const draw = () => {
    const m = buildUserMatrix(servers);
    const cur = servers.find(s => s.id === pick);
    const notes = (all ? m.columns : (cur ? [{ id: cur.id, name: cur.name, status: cur.status, error: cur.error || '' }] : [])).filter(c => c.status !== 'ok').map(c => c.status === 'locked'
      ? `<div class="insight-card warning" style="margin-top:8px"><div><b>${escapeHtml(c.name)}</b> has an access password - type it once in this session to include it. ${UI.btn('Open server', `data-open="${escapeHtml(c.id)}"`)}</div></div>`
      : `<div class="insight-card danger" style="margin-top:8px"><div><b>${escapeHtml(c.name)}</b> could not be read: ${escapeHtml(c.error)}</div></div>`).join('');
    const one = cur && cur.status === 'ok'
      ? UI.table([{ label: 'User' }, { label: 'Role' }, { label: 'Locked' }, { label: 'SSH keys' }], fleetServerRows(cur).map(r => ({ cells: [
        `<b>${escapeHtml(r.name)}</b>${r.isConnection ? ' ' + UI.pill('info', 'DockGate') : ''}`,
        escapeHtml(r.role === null ? 'root' : (ROLES[r.role] ? ROLES[r.role].label : 'Custom')),
        r.locked ? UI.pill('bad', 'locked') : '<span class="ui-sub">no</span>',
        String(r.keys),
      ] })), { empty: 'No user can log in on this server.', minWidth: 0 }) : '';
    const matrix = m.columns.length ? UI.table([{ label: 'User' }, ...m.columns.map(c => ({ label: fleetColumnHead(c) }))],
      m.rows.map(r => ({ cells: [`<b>${escapeHtml(r.name)}</b>`, ...m.columns.map(c => fleetCellHtml(r.cells[c.id]))] })),
      { empty: 'No readable server.', minWidth: 240 + 160 * m.columns.length }) : '';
    el.innerHTML = `<div class="ui-page">
      ${UI.header('', all ? 'Every server side by side: a user per row, a server per column ("-" = no such user there).' : 'The users that can log in on a server: the role its rights match, whether it is locked and how many SSH keys it has. Change one: Server Console > Security > Users & keys.',
        `${UI.btn('Add a key...', 'data-fl-add', 'btn-primary')} ${UI.btn('Remove a key...', 'data-fl-remove', 'btn-danger')} ${UI.btn('Refresh', 'data-fl-refresh')}`)}
      ${servers.length ? `<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
        ${all ? '' : `<label class="ui-field" style="margin:0;min-width:260px"><span class="ui-label">Server</span><select class="select" data-fl-pick>${servers.map(s => `<option value="${escapeHtml(s.id)}" ${s.id === pick ? 'selected' : ''}>${escapeHtml(s.name)}${escapeHtml(statusText(s))}</option>`).join('')}</select></label>`}
        <label class="text-sm" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-fl-all ${all ? 'checked' : ''}> Compare all servers</label>
      </div>
      ${all ? matrix : one}${notes}` : '<div class="text-sm text-muted">No SSH servers yet - add one under Servers.</div>'}
    </div>`;
    el.querySelector('[data-fl-refresh]').onclick = reload;
    el.querySelector('[data-fl-add]').onclick = () => openFleetAddKey(servers, reload);
    el.querySelector('[data-fl-remove]').onclick = () => openFleetRemoveKey(reload);
    el.querySelector('[data-fl-pick]')?.addEventListener('change', (e) => { pick = e.target.value; fleetPref(FLEET_PICK_KEY, pick); draw(); });
    el.querySelector('[data-fl-all]')?.addEventListener('change', (e) => { all = e.target.checked; fleetPref(FLEET_ALL_KEY, all ? '1' : '0'); draw(); });
    el.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => Router.navigate('server-console', { id: b.dataset.open })));
  };
  draw();
}

function openFleetAddKey(servers, reload) {
  const m = showModal('Add an SSH key to many servers', `
    <div class="ui-field"><label for="fl-pub">Public key</label>
      <textarea class="input" id="fl-pub" rows="3" placeholder="ssh-ed25519 AAAA... you@laptop" spellcheck="false" style="width:100%;font-family:var(--font-mono);font-size:12px"></textarea></div>
    <fieldset class="ui-field" style="border:0;padding:0;margin:8px 0"><legend class="ui-label">To which user</legend>
      <label class="text-sm" style="display:block"><input type="radio" name="fl-target" value="conn" checked> The user DockGate connects as on each server</label>
      <label class="text-sm" style="display:block"><input type="radio" name="fl-target" value="name"> This user: <input class="input" id="fl-user" aria-label="User name" placeholder="alice" spellcheck="false" style="width:160px;font-family:var(--font-mono)"></label>
      <span class="ui-help">A server without that user is skipped - no user is created.</span></fieldset>
    <fieldset class="ui-field" style="border:0;padding:0;margin:8px 0"><legend class="ui-label">Servers</legend>
      ${servers.map(s => `<label class="text-sm" style="display:block"><input type="checkbox" data-fl-srv="${escapeHtml(s.id)}" ${s.status === 'ok' ? 'checked' : 'disabled'}> ${escapeHtml(s.name)}${s.status === 'ok' ? '' : ` <span class="text-muted">(${s.status === 'locked' ? 'needs its access password' : 'unreadable'})</span>`}</label>`).join('')}</fieldset>
    <div data-fl-out></div>`, [{ label: 'Close', className: 'btn btn-secondary', onClick: reload }]);
  const ov = m.overlay;
  const go = document.createElement('button'); go.className = 'btn btn-primary'; go.textContent = 'Add key';
  ov.querySelector('.modal-footer').appendChild(go);
  go.onclick = async () => {
    const serverIds = [...ov.querySelectorAll('[data-fl-srv]:checked')].map(x => x.dataset.flSrv);
    const byName = ov.querySelector('input[name="fl-target"]:checked').value === 'name';
    const body = { publicKey: ov.querySelector('#fl-pub').value.trim(), user: byName ? ov.querySelector('#fl-user').value.trim() : null, serverIds, confirm: true };
    const out = ov.querySelector('[data-fl-out]');
    if (!serverIds.length) { out.innerHTML = '<div class="insight-card danger">Choose at least one server.</div>'; return; }
    // an empty name would otherwise be read as "the user DockGate connects as" - often an admin
    if (byName && !body.user) { out.innerHTML = '<div class="insight-card danger">Type the user name, or choose the user DockGate connects as.</div>'; return; }
    go.disabled = true; out.innerHTML = '<div class="text-sm text-muted">Adding...</div>';
    try {
      const r = await API.post('/fleet-users/keys/add', body);
      out.innerHTML = `<div class="text-sm">Key <span class="td-mono">${escapeHtml(r.fingerprint)}</span>:</div>${fleetResultList(r.results)}`;
    } catch (e) { out.innerHTML = `<div class="insight-card danger">${escapeHtml(e.message)}</div>`; }
    go.disabled = false;
  };
}

function openFleetRemoveKey(reload) {
  const m = showModal('Remove an SSH key from every server', `
    <div class="ui-field"><label for="fl-key">Fingerprint (SHA256:...) or the public key</label>
      <textarea class="input" id="fl-key" rows="2" spellcheck="false" style="width:100%;font-family:var(--font-mono);font-size:12px"></textarea></div>
    <div data-fl-found></div>`, [{ label: 'Close', className: 'btn btn-secondary', onClick: reload }]);
  const ov = m.overlay;
  const footer = ov.querySelector('.modal-footer');
  const find = document.createElement('button'); find.className = 'btn btn-secondary'; find.textContent = 'Find';
  const go = document.createElement('button'); go.className = 'btn btn-danger'; go.textContent = 'Remove'; go.disabled = true;
  footer.append(find, go);
  const out = ov.querySelector('[data-fl-found]');
  let fingerprint = null;
  find.onclick = async () => {
    find.disabled = true; go.disabled = true; out.innerHTML = '<div class="text-sm text-muted">Looking on every server...</div>';
    try {
      const r = await API.post('/fleet-users/keys/find', { key: ov.querySelector('#fl-key').value.trim() });
      fingerprint = r.fingerprint;
      const missed = r.servers.filter(s => s.status !== 'ok');
      out.innerHTML = `<div class="text-sm">Key <span class="td-mono">${escapeHtml(r.fingerprint)}</span> is on:</div>
        ${r.found.length ? r.found.map(f => `<label class="text-sm" style="display:block"><input type="checkbox" data-fl-t="${escapeHtml(f.serverId)}" data-fl-u="${escapeHtml(f.user)}" data-fl-n="${escapeHtml(f.serverName)}" ${f.refused ? 'disabled' : 'checked'}> <b>${escapeHtml(f.serverName)}</b>, ${escapeHtml(f.user)}${f.comment ? ` <span class="text-muted">(${escapeHtml(f.comment)})</span>` : ''}${f.refused ? ` - <span class="text-muted">${escapeHtml(f.refused)}</span>` : ''}</label>`).join('') : '<div class="text-sm text-muted">no server and user that DockGate could read.</div>'}
        ${missed.length ? `<div class="text-sm text-muted" style="margin-top:6px">Not searched: ${missed.map(s => `${escapeHtml(s.name)} (${s.status === 'locked' ? 'needs its access password' : escapeHtml(s.error || 'unreadable')})`).join(', ')}</div>` : ''}`;
      go.disabled = !r.found.some(f => !f.refused);
    } catch (e) { out.innerHTML = `<div class="insight-card danger">${escapeHtml(e.message)}</div>`; }
    find.disabled = false;
  };
  go.onclick = () => {
    const checked = [...ov.querySelectorAll('[data-fl-t]:checked')];
    const targets = checked.map(x => ({ serverId: x.dataset.flT, user: x.dataset.flU }));
    const places = checked.map(x => `${escapeHtml(x.dataset.flU)} on ${escapeHtml(x.dataset.flN)}`).join(', ');
    if (!targets.length || !fingerprint) return;
    // Not secConfirm: its banner names the server in use, and this change is on other servers.
    showModal('Remove the key', `<div class="text-sm">The key <span class="td-mono">${escapeHtml(fingerprint)}</span> is removed from ${targets.length} place${targets.length === 1 ? '' : 's'}: ${places}. Whoever holds its private half can no longer log in there.</div>
      <div class="text-sm text-muted" style="margin-top:8px">Refused where DockGate connects with this key, and where it is the last key while password login is off. Undo: add the public key again (Add a key...).</div>`, [
      { label: 'Cancel', className: 'btn btn-secondary' },
      { label: 'Remove', className: 'btn btn-danger', onClick: async () => {
        go.disabled = true;
        try { const r = await API.post('/fleet-users/keys/remove', { fingerprint, targets, confirm: true }); out.innerHTML = fleetResultList(r.results); }
        catch (e) { out.innerHTML = `<div class="insight-card danger">${escapeHtml(e.message)}</div>`; }
      } },
    ]);
  };
}
