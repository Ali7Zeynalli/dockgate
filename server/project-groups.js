'use strict';
/**
 * One project per repository (Deploy > Projects): the Compose stacks whose files are in one checkout are one project.
 * Nothing is stored and nothing is renamed - the groups are read from the records that are there (a Git record and the
 * stacks of its deploy), and for stacks without one from where the server says their checkout is.
 *   groupRows(rows, { aroundOf, planOf, dirOf, rootOf })   sets row.group on the rows of a project with 2 stacks or more
 *   checkoutRoots(serverId, dirs, { run })                 folder -> its checkout, asked of the server and kept a while
 * group: { id, name, dir (the top folder), record (DockGate has its Git record), stacks: [names in order], starts: [the
 * stacks an update of the project starts] }
 */
const fs = require('fs');
const path = require('path');

const noSlash = (p) => String(p || '').replace(/\/+$/, '');
/** A folder people keep everything in (/opt, /root, a home): a checkout there - dotfiles - is not one project. */
const isShelf = (dir) => dir.split('/').filter(Boolean).length < 2 || /^\/home\/[^/]+$/.test(dir);

function groupRows(rows, { aroundOf, planOf, dirOf, rootOf = () => '' }) {
  const groups = new Map();
  for (const r of rows) {
    const dir = noSlash(dirOf(r));
    const around = dir ? aroundOf(dir) : null, root = around ? around.root : noSlash(dir && rootOf(dir));
    if (!root || (!around && isShelf(root))) continue;
    const id = around ? around.owner : root;
    if (!groups.has(id)) groups.set(id, { id, dir: root, record: !!around, rows: [] });
    groups.get(id).rows.push({ row: r, dir });
  }
  for (const g of groups.values()) {
    if (g.rows.length < 2) continue;
    const plan = g.record ? planOf(g.id) : [];
    const at = (n) => { const i = plan.indexOf(n); return i < 0 ? plan.length : i; };
    const stacks = g.rows.map(x => x.row.name).sort((a, b) => at(a) - at(b) || a.localeCompare(b));
    const top = g.rows.find(x => x.dir === g.dir);
    const group = { id: g.id, name: g.record ? g.id : top ? top.row.name : path.posix.basename(g.dir), dir: g.dir, record: g.record, stacks, starts: plan.filter(n => stacks.includes(n)) };
    for (const x of g.rows) x.row.group = group;
  }
  return rows;
}

// ---- where the checkout of a folder is. It hardly ever changes and the list is asked every 15 seconds: kept 10 minutes.
const KEEP_MS = 10 * 60 * 1000, RETRY_MS = 60 * 1000, PROBE_MS = 8000;
const known = new Map(); // "<server>\n<folder>" -> { root, until }
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
/** Looks for .git upwards without running git: a checkout of another user is found too ("dubious ownership"). */
const probeLine = (dirs) => `: dockgate-checkouts; for d in ${dirs.map(shq).join(' ')}; do r="$d"; while [ -n "$r" ] && [ "$r" != / ] && [ ! -e "$r/.git" ]; do r=$(dirname "$r"); done; [ -e "$r/.git" ] && [ "$r" != / ] && printf '%s\\t%s\\n' "$d" "$r"; done; true`;
function localRoot(dir) {
  for (let r = dir; r && r !== '/' && r !== '.'; r = path.dirname(r)) if (fs.existsSync(path.join(r, '.git'))) return r;
  return '';
}
/**
 * Map folder -> checkout ('' = none) of the folders of a server. run(cmd) -> { code, stdout } over SSH; null: this host.
 * A server that does not answer gives no projects now and is asked again after a minute - the list never waits longer.
 */
async function checkoutRoots(serverId, dirs, { run = null } = {}) {
  const now = Date.now(), key = (d) => `${serverId}\n${d}`;
  for (const [k, v] of known) if (v.until <= now) known.delete(k);
  const ask = [...new Set(dirs.map(noSlash).filter(d => d.startsWith('/') && !/[\n\t]/.test(d)))].filter(d => !known.has(key(d)));
  const keep = (d, root, ms) => known.set(key(d), { root: noSlash(root), until: now + ms });
  if (ask.length && !run) for (const d of ask) keep(d, localRoot(d), KEEP_MS);
  else if (ask.length) {
    let timer = null;
    try {
      const r = await Promise.race([run(probeLine(ask)), new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer in time')), PROBE_MS); })]);
      if (r.code !== 0) throw new Error(String(r.stderr || `exit code ${r.code}`).trim());
      const found = new Map(String(r.stdout || '').split('\n').filter(l => l.includes('\t')).map(l => l.split('\t')));
      for (const d of ask) keep(d, found.get(d) || '', KEEP_MS);
    } catch (e) {
      console.warn('[project-groups]', `the checkouts of ${serverId} were not read (${e.message})`);
      for (const d of ask) keep(d, '', RETRY_MS);
    } finally { clearTimeout(timer); }
  }
  return new Map(dirs.map(d => [noSlash(d), (known.get(key(noSlash(d))) || {}).root || '']));
}
const forget = () => known.clear();

module.exports = { groupRows, checkoutRoots, probeLine, forget };
