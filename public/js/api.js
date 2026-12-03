// API Client - HTTP + WebSocket
const API = {
  base: '/api',

  // Shared response handling: a 401 on a non-auth call means the session expired -> bounce to login.
  async _res(res, path) {
    if (res.status === 401 && !String(path).startsWith('/auth') && typeof window.__authExpired === 'function') {
      window.__authExpired();
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      // the message as before; the HTTP status and the server's error code (EACCES, CHANGED...) ride along
      throw Object.assign(new Error(err.error || res.statusText), { status: res.status, code: err.code, data: err });
    }
    return res.json();
  },

  // A server with an access password, not yet unlocked in this session: ask for it once (one prompt per server,
  // shared by the requests that wait for it), unlock it, then send the request again.
  _unlocking: {},
  async _gate(send, path) {
    try { return await this._res(await send(), path); } // await: a refused answer must reach the catch
    catch (err) {
      const d = err && err.data;
      if (!(err.status === 403 && d && d.needsAccessPassword && d.serverId) || /^\/servers\/(active|[^/]+\/unlock)$/.test(path) || typeof window.promptAccessPassword !== 'function') throw err;
      const id = d.serverId;
      if (!this._unlocking[id]) {
        this._unlocking[id] = (async () => {
          const pw = await window.promptAccessPassword(d.serverName || id);
          if (pw == null) return false;
          try { await this.post(`/servers/${encodeURIComponent(id)}/unlock`, { accessPassword: pw }); return true; } catch (e2) { if (typeof showToast === 'function') showToast(e2.message, 'error'); return false; }
        })().finally(() => { setTimeout(() => { delete this._unlocking[id]; }, 0); });
      }
      if (!(await this._unlocking[id])) throw err;
      return this._res(await send(), path);
    }
  },

  async get(path) {
    return this._gate(() => fetch(this.base + path, { credentials: 'same-origin' }), path);
  },

  // A project kept in DockGate whose server copy was changed by hand answers 409 { mirrorDrift }: ask what to do
  // (files-live.js) and send the same request again with { mirror: 'overwrite' | 'keep' }. Cancel keeps the error.
  async _mirrorChoice(send, body, again) {
    try { return await send(); }
    catch (err) {
      const d = err && err.data;
      if (!(err.status === 409 && d && Array.isArray(d.mirrorDrift)) || (body && body.mirror) || !window.FilesLive) throw err;
      const choice = await window.FilesLive.askDrift(d.mirrorDrift);
      if (!choice) throw err;
      return again({ ...(body || {}), mirror: choice });
    }
  },

  async post(path, body = {}) {
    return this._mirrorChoice(() => this._gate(() => fetch(this.base + path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), path), body, (b) => this.post(path, b));
  },

  async put(path, body = {}) {
    return this._mirrorChoice(() => this._gate(() => fetch(this.base + path, {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), path), body, (b) => this.put(path, b));
  },

  async del(path) {
    return this._gate(() => fetch(this.base + path, { method: 'DELETE', credentials: 'same-origin' }), path);
  },

  async delete(path) { return this.del(path); },
};

// Runs an async fn over items WITHOUT swallowing per-item errors, then reports an accurate
// result toast (e.g. "Removed 3 OK, 1 failed"). Replaces the old `for...catch(e){}` + always-success pattern.
async function bulkRun(items, fn, noun = 'Done') {
  let ok = 0;
  const errors = [];
  for (const item of items) {
    try { await fn(item); ok++; }
    catch (e) { errors.push(e && e.message ? e.message : String(e)); }
  }
  const total = items.length;
  if (errors.length === 0) showToast(`${noun}: ${ok}/${total}`);
  else if (ok === 0) showToast(`${noun} failed (${total}): ${errors[0]}`, 'error', 8000);
  else showToast(`${noun}: ${ok} OK, ${errors.length} failed - ${errors[0]}`, 'warning', 8000);
  return { ok, failed: errors.length, errors, total };
}

// True when the active Docker server is a remote SSH host. Host-CLI ops (compose up/down,
// buildx, build cache prune, autostart, image build) only work on the local daemon, so the UI
// uses this to gate/disable those actions instead of letting the user hit a 400.
function isRemoteActive() {
  const active = (typeof Store !== 'undefined') ? Store.get('activeServer') : null;
  if (active) return !!(active.type && active.type !== 'local');
  return (localStorage.getItem('dcc_active_type') || 'local') !== 'local';
}

// Socket.IO connection
const socket = io({ transports: ['websocket', 'polling'], withCredentials: true });
// a live stream (terminal, logs, build...) to a server this session has not unlocked: ask for its access password;
// the stream is opened again by the page (reopen it) once unlocked
socket.on('gate:locked', async ({ serverId, error }) => {
  if (typeof window.promptAccessPassword !== 'function') { if (typeof showToast === 'function') showToast(error, 'error'); return; }
  if (API._unlocking[serverId]) return;
  API._unlocking[serverId] = (async () => { const pw = await window.promptAccessPassword(serverId); if (pw == null) return false; try { await API.post(`/servers/${encodeURIComponent(serverId)}/unlock`, { accessPassword: pw }); if (typeof showToast === 'function') showToast('Unlocked - open it again', 'success'); return true; } catch (e) { if (typeof showToast === 'function') showToast(e.message, 'error'); return false; } })().finally(() => setTimeout(() => { delete API._unlocking[serverId]; }, 0));
});

// Handshake rejected (no/expired session) -> just reflect "disconnected"; the REST 401 path drives
// the login screen. Deliberately NO reload here - api.js runs before the auth gate, so reloading on
// the login screen would loop.
socket.on('connect_error', () => {
  const el = document.getElementById('connection-status');
  const text = document.getElementById('connection-text');
  if (el) el.classList.add('disconnected');
  if (text) text.textContent = 'Disconnected';
});

socket.on('connect', () => {
  const el = document.getElementById('connection-status');
  const text = document.getElementById('connection-text');
  if (el) { el.classList.remove('disconnected'); }
  if (text) text.textContent = 'Connected';
  // After a reconnect the server destroyed the old log/stats/event/terminal streams.
  // The active streaming page registers a re-subscribe callback here so its stream resumes
  // instead of silently freezing. (On the very first connect no page is mounted yet -> no-op.)
  if (typeof window._activeResub === 'function') {
    try { window._activeResub(); } catch (e) { /* page may have navigated away */ }
  }
});

socket.on('disconnect', () => {
  const el = document.getElementById('connection-status');
  const text = document.getElementById('connection-text');
  if (el) { el.classList.add('disconnected'); }
  if (text) text.textContent = 'Disconnected';
});

// Toast notifications
function showToast(message, type = 'success', duration = 4000) {
  const container = document.getElementById('toast-container');

  // Limit toast count to prevent DOM bloat / Toast sayını limitlə ki, DOM şişməsin
  while (container.children.length >= 5) {
    container.removeChild(container.firstChild);
  }

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;

  const icons = {
    success: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg>',
    error: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>',
    warning: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    info: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  };

  // The icon SVG is static (safe for innerHTML), but message may be backend error text -
  // if it contains < > & we set it via textContent so the toast isn't broken (XSS/format safety)
  toast.innerHTML = icons[type] || icons.info;
  const msgSpan = document.createElement('span');
  msgSpan.textContent = message;
  toast.appendChild(msgSpan);
  container.appendChild(toast);
  setTimeout(() => { toast.style.opacity = '0'; toast.style.transform = 'translateX(100px)'; toast.style.transition = '300ms ease'; setTimeout(() => toast.remove(), 300); }, duration);
}

// Modal helper
/**
 * A click on the dark background of a window (overlay) calls close() only when the press started there too - a text
 * selection that ends outside the box is no click to close - and never for a window with fields to fill in, or one
 * marked data-keep-open (work going on): those close by × / Cancel only (a short nudge says the window stays on
 * purpose). A slip of the mouse lost what was typed or chosen. Every window that closes on its background uses it.
 */
function backdropClose(overlay, close) {
  let down = false;
  overlay.addEventListener('mousedown', (e) => { down = e.target === overlay; });
  overlay.onclick = (e) => {
    if (e.target !== overlay || !down) return;
    if (overlay.querySelector('input:not([type=hidden]), select, textarea, [data-keep-open]')) {
      const box = overlay.querySelector('.modal') || overlay.firstElementChild;
      if (box && box.animate) box.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.015)' }, { transform: 'scale(1)' }], { duration: 180 });
      return;
    }
    close();
  };
}

// opts.keepAlive(): work is going on in this window - closing it then only tucks it away: a chip in the bottom right
// corner (opts.label) brings it back exactly as it was, and the work goes on meanwhile. setStatus('done' | 'failed',
// text) marks the chip when the work ends (and says so when the window is tucked away). Idle, × closes it as always.
function showModal(title, bodyHtml, actions = [], opts = {}) {
  const root = document.getElementById('modal-root');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal">
      <div class="modal-header">
        <div class="modal-title">${title}</div>
        <button class="btn-icon modal-close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
      </div>
      <div class="modal-body"><form class="dg-mform" style="display:contents" autocomplete="off">${bodyHtml}</form></div>
      <div class="modal-footer" id="modal-footer"></div>
    </div>
  `;

  const footer = overlay.querySelector('#modal-footer');
  actions.forEach(a => {
    const btn = document.createElement('button');
    btn.className = a.className || 'btn btn-secondary';
    btn.textContent = a.label;
    btn.onclick = () => { if (a.onClick) a.onClick(); closeModal(); };
    footer.appendChild(btn);
  });

  overlay.querySelector('.modal-close').onclick = closeModal;
  // Keep any password field inside a <form> (silences the "password field not in a form" DOM warning)
  // without letting Enter/implicit-submit reload the page; give the other fields autocomplete="off" so
  // Chrome doesn't warn "inputs should have autocomplete attributes".
  overlay.querySelector('.dg-mform')?.addEventListener('submit', (e) => e.preventDefault());
  overlay.querySelectorAll('.dg-mform input:not([autocomplete]), .dg-mform textarea:not([autocomplete]), .dg-mform select:not([autocomplete])').forEach(el => el.setAttribute('autocomplete', 'off'));
  backdropClose(overlay, () => closeModal());

  let chip = null, finished = null;
  const label = opts.label || String(title).replace(/<[^>]*>/g, '');
  function trayEl() {
    let t = document.getElementById('dg-task-tray');
    if (!t) { t = document.createElement('div'); t.id = 'dg-task-tray'; t.className = 'dg-task-tray'; t.setAttribute('aria-label', 'Windows working in the background'); document.body.appendChild(t); }
    return t;
  }
  function drawChip() {
    if (!chip) return;
    const icon = finished === 'done' ? '\u2713' : finished === 'failed' ? '\u2717' : '\u27F3'; // check, cross, turning arrow
    chip.className = `dg-task-chip${finished ? ` dg-task-${finished}` : ''}`;
    chip.innerHTML = `<span class="dg-task-icon${finished ? '' : ' dg-task-spin'}" aria-hidden="true">${icon}</span> <span>${escapeHtml(label)}</span>`;
    chip.title = finished ? `${label} - ${finished === 'done' ? 'finished' : 'failed'}: open it` : `${label} - still working: open it`;
  }
  function minimize() {
    overlay.style.display = 'none';
    chip = document.createElement('button'); chip.type = 'button'; chip.setAttribute('data-dg-task', '');
    chip.onclick = restore;
    drawChip(); trayEl().appendChild(chip);
  }
  function restore() {
    overlay.style.display = '';
    if (chip) { chip.remove(); chip = null; }
  }
  function closeModal() {
    if (overlay.style.display !== 'none' && typeof opts.keepAlive === 'function' && opts.keepAlive()) return minimize();
    overlay.remove();
    if (chip) { chip.remove(); chip = null; }
  }
  function setStatus(state, text = '') {
    finished = state === 'done' || state === 'failed' ? state : null;
    drawChip();
    if (finished && chip) showToast(`${label}: ${text || (finished === 'done' ? 'finished' : 'failed')}`, finished === 'done' ? 'success' : 'error', 8000);
  }
  root.appendChild(overlay);
  return { close: closeModal, overlay, setStatus, restore };
}

// Confirm dialog
// Banner showing WHICH server an action targets (Local = neutral, remote = amber to stand out) so you
// can't confuse Local with a remote prod host before a destructive action. Reusable by showConfirm AND
// any custom destructive showModal (e.g. Compose "Delete project").
function serverContextBanner() {
  // In Server Console the action targets the console's server, not the header's active server.
  const consoleSrv = (typeof Store !== 'undefined' && String(Store.get('currentPage') || '').startsWith('srv-')) ? window.__consoleServer : null;
  const active = consoleSrv || ((typeof Store !== 'undefined') ? Store.get('activeServer') : null);
  const isRemote = active && active.id !== 'local' && active.type !== 'local';
  const who = isRemote
    ? `🔐 On remote server: <strong>${escapeHtml(active.name || active.id)}</strong>${active.host ? ', ' + escapeHtml(active.host) : ''}`
    : '🖥 On Local Docker';
  return `<div style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;margin-bottom:10px;padding:7px 10px;border-radius:8px;background:${isRemote ? 'rgba(245,158,11,.12)' : 'var(--bg-primary)'};color:${isRemote ? 'var(--warning,#f59e0b)' : 'var(--text-muted)'};border:1px solid ${isRemote ? 'var(--warning,#f59e0b)' : 'var(--border)'}">${who}</div>`;
}

function showConfirm(title, message, onConfirm, danger = false) {
  return showModal(title, `${serverContextBanner()}<p style="color: var(--text-secondary)">${message}</p>`, [
    { label: 'Cancel', className: 'btn btn-secondary' },
    { label: 'Confirm', className: danger ? 'btn btn-danger' : 'btn btn-primary', onClick: onConfirm },
  ]);
}

// GitHub-style delete confirmation: the destructive button stays DISABLED until the user types the exact
// confirmation phrase. A misclick can't delete the wrong thing - you must read and retype what's at stake.
//   opts.message      - HTML describing what will be deleted (shown under the server-context banner)
//   opts.phrase       - the exact text the user must type. For a single named resource pass its name/id
//                       (true GitHub feel); for bulk/prune/clear (no single name) pass the literal 'delete'.
//   opts.confirmLabel - destructive button text (default 'Delete')
//   opts.onConfirm    - runs once the typed phrase matches and the button (or Enter) is pressed
function showDeleteConfirm(title, opts = {}) {
  const { message = '', phrase = 'delete', confirmLabel = 'Delete', onConfirm = () => {} } = opts;
  const phraseStr = String(phrase).trim() || 'delete';
  const m = showModal(title, `
    ${serverContextBanner()}
    <p style="color: var(--text-secondary)">${message}</p>
    <label class="text-xs text-muted" style="display:block;margin-top:4px">Type <code style="background:var(--bg-primary);padding:1px 6px;border-radius:4px;border:1px solid var(--border);font-weight:600">${escapeHtml(phraseStr)}</code> to confirm:</label>
    <input class="input" id="dg-del-confirm" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="${escapeHtml(phraseStr)}" style="width:100%;margin-top:6px" />
  `, [{ label: 'Cancel', className: 'btn btn-secondary' }]);
  // Scope queries to THIS overlay - modals can stack and ids repeat.
  const scope = m.overlay;
  const input = scope.querySelector('#dg-del-confirm');
  const footer = scope.querySelector('#modal-footer');
  const delBtn = document.createElement('button');
  delBtn.className = 'btn btn-danger';
  delBtn.textContent = confirmLabel;
  delBtn.disabled = true;
  delBtn.style.opacity = '0.5';
  delBtn.style.cursor = 'not-allowed';
  footer.appendChild(delBtn);
  const matches = () => input.value.trim() === phraseStr;
  const sync = () => { const ok = matches(); delBtn.disabled = !ok; delBtn.style.opacity = ok ? '1' : '0.5'; delBtn.style.cursor = ok ? 'pointer' : 'not-allowed'; };
  const fire = () => { if (!matches()) return; m.close(); try { const r = onConfirm(); if (r && typeof r.catch === 'function') r.catch(e => showToast(e.message || String(e), 'error')); } catch (e) { showToast(e.message || String(e), 'error'); } };
  input.addEventListener('input', sync);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fire(); } });
  delBtn.addEventListener('click', fire);
  setTimeout(() => input.focus(), 50);
  return m;
}

// Utility functions
function formatBytes(bytes, decimals = 1) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i];
}

// Selected display timezone. 'auto' (or unset) = browser/host default; otherwise an IANA zone.
function getDisplayTimeZone() {
  const tz = (typeof Store !== 'undefined' && Store.get('settings') && Store.get('settings').timezone)
    || localStorage.getItem('dcc_timezone') || 'auto';
  return tz;
}

// Parse a timestamp into a Date. Accepts: unix seconds (number), SQLite UTC string
// ("YYYY-MM-DD HH:MM:SS"), or any ISO/Date-parsable string.
function parseTs(ts) {
  if (ts == null || ts === '') return null;
  if (typeof ts === 'number') return new Date(ts * 1000);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(ts))) return new Date(String(ts).replace(' ', 'T') + 'Z');
  const d = new Date(ts);
  return isNaN(d) ? null : d;
}

// Format an absolute date/time in the user's selected timezone.
function formatTime(ts, opts = {}) {
  const d = parseTs(ts);
  if (!d) return '-';
  const tz = getDisplayTimeZone();
  const fmtOpts = (tz && tz !== 'auto') ? { ...opts, timeZone: tz } : opts;
  return d.toLocaleString([], fmtOpts);
}

function timeAgo(timestamp) {
  const seconds = typeof timestamp === 'number'
    ? Math.floor(Date.now() / 1000 - timestamp)
    : Math.floor((Date.now() - new Date(timestamp).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
  if (seconds < 604800) return Math.floor(seconds / 86400) + 'd ago';
  // Older than a week -> absolute date in the selected timezone
  const tz = getDisplayTimeZone();
  const d = new Date(typeof timestamp === 'number' ? timestamp * 1000 : timestamp);
  return d.toLocaleDateString([], (tz && tz !== 'auto') ? { timeZone: tz } : {});
}

// Escape for safe insertion into HTML - including " and ' so values placed inside quoted attributes
// (e.g. data-* in template strings) can't break out. The DOM textContent trick escapes & < > but NOT
// quotes, so we map all five explicitly.
function escapeHtml(str) {
  return str == null ? '' : String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Parse pasted .env text into [{key, val}] - skips blank lines and # comments, splits on the first '=',
// strips an optional "export " prefix and surrounding quotes. Used by the Run modal / Compose editor.
function parseDotEnv(text) {
  return String(text || '').split(/\r?\n/).map(line => {
    let s = line.trim();
    if (!s || s.startsWith('#')) return null;
    if (s.startsWith('export ')) s = s.slice(7).trim();
    const i = s.indexOf('=');
    if (i === -1) return null;
    const key = s.slice(0, i).trim();
    let val = s.slice(i + 1).trim();
    if (val.length >= 2 && ((val[0] === '"' && val.endsWith('"')) || (val[0] === "'" && val.endsWith("'")))) {
      val = val.slice(1, -1);
    }
    return key ? { key, val } : null;
  }).filter(Boolean);
}

// Returns the correct host for a published port link.
// Local active server -> the host you reached DockGate on (window.location.hostname).
// Remote SSH server -> that server's host (the ports live on the remote machine, not localhost).
function dockerHostUrl(port) {
  let type, host;
  const active = (typeof Store !== 'undefined') ? Store.get('activeServer') : null;
  if (active) { type = active.type; host = active.host; }
  else {
    // Hard-refresh fallback - if the switcher hasn't loaded yet, read from localStorage
    type = localStorage.getItem('dcc_active_type');
    host = localStorage.getItem('dcc_active_host');
  }
  const targetHost = (type && type !== 'local' && host) ? host : window.location.hostname;
  return `http://${targetHost}:${port}`;
}

// A full re-render during auto-refresh loses focus/scroll. If a modal is open or
// the user is typing in an input/search, skip this tick. True -> skip the render.
function shouldSkipAutoRefresh() {
  const modalOpen = document.querySelector('.modal-overlay');
  const ae = document.activeElement;
  const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
  return !!(modalOpen || typing);
}

function syntaxHighlightJSON(json) {
  if (typeof json !== 'string') json = JSON.stringify(json, null, 2);
  return json.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g, (match) => {
    let cls = 'json-number';
    if (/^"/.test(match)) { cls = /:$/.test(match) ? 'json-key' : 'json-string'; }
    else if (/true|false/.test(match)) cls = 'json-boolean';
    else if (/null/.test(match)) cls = 'json-null';
    return `<span class="${cls}">${match}</span>`;
  });
}

// SVG Icons
const Icons = {
  dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>',
  container: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" y1="22" x2="12" y2="12"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>',
  volume: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 5c0 1.1-3.13 2-7 2S7 6.1 7 5"/><ellipse cx="14" cy="5" rx="7" ry="2"/><path d="M21 5v6c0 1.1-3.13 2-7 2s-7-.9-7-2V5"/><path d="M3 13c0 1.1 3.13 2 7 2"/><path d="M3 19c0 1.1 3.13 2 7 2s7-.9 7-2"/><path d="M3 13v6"/><path d="M17 17v4"/></svg>',
  network: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/></svg>',
  compose: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 16h6"/><path d="M19 13v6"/><path d="M21 10V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6"/><path d="M3 10h18"/></svg>',
  logs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg>',
  events: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4"/><path d="m16.2 7.8 2.9-2.9"/><path d="M18 12h4"/><path d="m16.2 16.2 2.9 2.9"/><path d="M12 18v4"/><path d="m4.9 19.1 2.9-2.9"/><path d="M2 12h4"/><path d="m4.9 4.9 2.9 2.9"/></svg>',
  system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><circle cx="6" cy="6" r="1"/><circle cx="6" cy="18" r="1"/></svg>',
  cleanup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>',
  restart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>',
  terminal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  starFilled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  externalLink: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
  chevronRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
  arrowUp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
  arrowDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/></svg>',
  layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
  registry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" y1="16" x2="6.01" y2="16"/><line x1="10" y1="16" x2="10.01" y2="16"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>',
  template: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>',
};
