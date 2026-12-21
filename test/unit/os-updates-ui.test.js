'use strict';
// Servers > Updates (public/js/os-updates.js): what a row says. A server that could not be checked must never look up to date.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');
const js = (f) => fs.readFileSync(path.join(__dirname, '../../public/js', f), 'utf8');
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ctx = { console, escapeHtml, window: { addEventListener() {} }, document: { addEventListener() {} },
  formatTime: (t) => `T${t}`,
  timeAgo: (t) => (typeof t === 'number' && t < 1e11 ? '5m ago' : 'wrong unit') }; // api.js: a number is seconds
vm.createContext(ctx);
vm.runInContext(js('ui-kit.js') + '\n;this.UI = UI;', ctx);
vm.runInContext(js('os-updates.js') + '\n;this.OsUpdates = OsUpdates;', ctx);
vm.runInContext(js('os-update-run.js') + '\n;this.OsUpdateRun = OsUpdateRun;', ctx);
const { OsUpdates, OsUpdateRun } = ctx;
const srv = (o) => ({ id: 's1', name: 'web', status: 'ok', pending: 0, security: 0, docker: 0, held: [], reboot: false, rebootWhy: [], release: null, refreshError: null, error: null, checking: false, checkedAt: 1766300000000, okAt: 1766300000000, os: 'Debian 12', manager: 'apt', ...o });
const row = (o) => OsUpdates.cells(srv(o)).join('|');

test('a failed, a locked and a never checked server do not read as up to date', () => {
  const bad = row({ status: 'error', pending: null, security: null, error: 'E: <b>Unmet</b> dependencies' });
  assert.match(bad, /Check failed/); assert.match(bad, /E: &lt;b&gt;Unmet/); assert.ok(!/Up to date|>0</.test(bad), bad);
  const locked = OsUpdates.cells({ id: 's3', name: 'db', status: 'locked' }).join('|');
  assert.match(locked, /access password/); assert.ok(!/Up to date/.test(locked));
  assert.match(row({ status: 'never', pending: null, checkedAt: null }), /Not checked yet/);
  assert.match(row({ status: 'unsupported', pending: null, error: 'No apt, dnf, yum or apk on this system' }), /No apt, dnf/);
});

test('numbers, reboot with its reason, Docker\'s packages, old lists, held packages, a newer release', () => {
  const t = row({ pending: 24, security: 6, docker: 2, reboot: true, rebootWhy: ['new kernel 5.15.0-100-generic (running 5.15.0-92-generic)'], held: ['nginx'], release: '24.04.1 LTS', refreshError: 'W: Failed to fetch' });
  for (const re of [/24/, /6/, /Reboot needed/, /new kernel 5\.15\.0-100/, /Docker/, /old package lists/i, /W: Failed to fetch/, /1 held/, /24\.04\.1 LTS/]) assert.match(t, re);
  assert.match(row({}), /Up to date/); assert.match(row({}), /5m ago/);
  assert.ok(!/Up to date/.test(row({ refreshError: 'sudo: a password is required' })), 'old lists with 0 updates are not "up to date"');
  assert.match(row({ pending: 3, security: null }), /unknown/, 'Alpine publishes no security data');
  assert.match(row({ checking: true }), /Checking/);
});

test('the reason of a failed check wraps instead of being cut off; a row has two buttons at most', () => {
  assert.match(row({ status: 'error', pending: null, error: 'connect ECONNREFUSED' }), /white-space:normal[^>]*>connect ECONNREFUSED/);
  assert.ok((row({ pending: 3 }).match(/<button/g) || []).length <= 2);
});

test('what needs a look comes first; the summary counts it', () => {
  const list = [srv({ id: 'ok', name: 'a' }), srv({ id: 'upd', name: 'b', pending: 3 }), srv({ id: 'err', name: 'c', status: 'error', pending: null }), srv({ id: 'sec', name: 'd', pending: 1, security: 1 }), { id: 'l', name: 'e', status: 'locked' }, srv({ id: 'rb', name: 'f', reboot: true })];
  assert.deepEqual([...OsUpdates.sort(list)].map(s => s.id), ['sec', 'err', 'rb', 'upd', 'l', 'ok']);
  const t = OsUpdates.summary(list).join('|');
  assert.match(t, /2 servers with updates/); assert.match(t, /1 with security/); assert.match(t, /1 needs? a reboot/); assert.match(t, /1 could not be checked/);
});

test('packages: security first, then Docker\'s, then by name; versions escaped', () => {
  const p = (name, o) => ({ name, from: '1', to: '<2>', security: false, docker: false, ...o });
  const html = OsUpdates.packagesHtml([p('zlib'), p('docker-ce', { docker: true }), p('openssl', { security: true }), p('newpkg', { from: null })]);
  assert.ok(html.indexOf('openssl') < html.indexOf('docker-ce') && html.indexOf('docker-ce') < html.indexOf('newpkg') && html.indexOf('newpkg') < html.indexOf('zlib'));
  assert.ok(!html.includes('<2>')); assert.match(html, /new/);
  assert.match(html, /1 → &lt;2&gt;/, 'both versions in one cell: in a narrow window the new one must not be cut off');
});

test('buttons: Update where there is something to install, Reboot where one is needed, Cancel for a planned one; a failed check offers only Check', () => {
  const acts = (o) => [...row(o).matchAll(/data-osu="([a-z-]+)"/g)].map(m => m[1]);
  assert.deepEqual(acts({ pending: 3 }), ['update', 'packages']); assert.deepEqual(acts({}), ['check']);
  assert.deepEqual(acts({ reboot: true }), ['reboot', 'check']); assert.deepEqual(acts({ reboot: true, plannedAt: 1766300000000 }), ['cancel-reboot', 'check']);
  assert.deepEqual(acts({ status: 'error', pending: null }), ['check']);
});

test('update form: no reboot is the default, Docker is not ticked, security is offered only where it is known', () => {
  const f = (o) => OsUpdateRun.formHtml([srv(o)]);
  const a = f({ pending: 24, security: 6, docker: 2 });
  assert.match(a, /<option value="no" selected>Do not reboot/); assert.match(a, /<option value="security" selected>Security updates only \(6\)/); assert.match(a, /Everything \(22\)/);
  assert.match(a, /<input type="checkbox" data-f="docker"\s*>/); assert.match(a, /containers/);
  const b = f({ pending: 3, security: null }); assert.ok(!/value="security"/.test(b)); assert.match(b, /<option value="all" selected>/);
  assert.ok(!/data-all/.test(b), 'one server needs no "for all"'); assert.match(OsUpdateRun.formHtml([srv({ pending: 1 }), srv({ id: 's2', pending: 1 })]), /data-all="reboot"/);
  assert.match(OsUpdateRun.formHtml([srv({ pending: 1 }), srv({ id: 's2', pending: 1 })]), /data-all="reboot"[^>]*><option value="" selected>As chosen below/, 'the upper field does not claim a choice that a server below may not have');
  assert.match(f({ id: 'local', name: 'Local', pending: 3 }), /DockGate/, 'its own machine: DockGate can be away for a moment');
});

test('a run: every state in words, errors escaped, the report names what changed and what was not started', () => {
  const item = (o) => ({ serverId: 's1', name: 'web', what: 'all', reboot: 'no', status: 'done', step: null, error: null, changes: [], notes: [], left: 0, rebootNeeded: false, rebooted: false, rebootAt: null, ...o });
  const run = (...items) => ({ id: 'r', createdAt: 1766300000000, finishedAt: 1766300060000, status: 'failed', items });
  const t = OsUpdateRun.reportHtml(run(item({ changes: [{ name: 'openssl', from: '1', to: '2' }], rebootNeeded: true, notes: ['Not running any more: job'] }), item({ serverId: 's2', name: 'db', status: 'failed', error: '<E>: broken' }), item({ serverId: 's3', name: 'c', status: 'skipped', error: 'Not started: the server before it failed' }), { serverId: 's4', name: 'x', status: 'locked' }));
  for (const re of [/1 package updated/, /openssl/, /1 → 2/, /reboot is still needed/i, /Not running any more: job/, /&lt;E&gt;: broken/, /Not started/, /access password/]) assert.match(t, re);
  const live = OsUpdateRun.liveHtml({ ...run(item({ status: 'running', step: 'Installing the updates' }), item({ serverId: 's2', name: 'db', status: 'waiting' })), status: 'running', stopping: false });
  assert.match(live, /1 of 2/); assert.match(live, /Installing the updates/); assert.match(live, /data-run-stop/);
  assert.ok(!/data-run-stop/.test(OsUpdateRun.liveHtml({ ...run(item({ status: 'running' })), status: 'running', stopping: false })), 'nothing comes after the last one');
  assert.match(OsUpdateRun.reportHtml(run(item({ status: 'planned', rebootAt: 1766300000000 }))), /Reboot planned/);
  assert.match(OsUpdateRun.reportHtml(run(item({ what: 'none', rebooted: true }))), /Rebooted/);
});

test('a planned reboot is shown by the clock it was chosen on; the form has DockGate\'s own machine last, as it is updated', () => {
  const item = { serverId: 's1', name: 'web', what: 'all', reboot: 'at', time: '05:30', status: 'planned', step: null, error: null, changes: [], notes: [], left: 0, rebootNeeded: true, rebooted: false, rebootAt: 1766300000000 };
  assert.match(OsUpdateRun.reportHtml({ id: 'r', items: [item] }), /Reboots at 05:30 by the server&#39;s clock|Reboots at 05:30 by the server's clock/);
  assert.match(OsUpdateRun.reportHtml({ id: 'r', items: [item] }), /if it is still needed/); assert.ok(!/still needed/.test(OsUpdateRun.reportHtml({ id: 'r', items: [{ ...item, what: 'none' }] })), 'only a reboot: it is done in any case');
  assert.match(row({ reboot: true, plannedAt: 1766300000000 }), /Reboot planned: [^<]*\(your time\)/);
  const html = OsUpdateRun.formHtml([srv({ id: 'local', name: 'Local', pending: 1 }), srv({ id: 's2', name: 'web', pending: 1 })]);
  assert.ok(html.indexOf('data-server="s2"') < html.indexOf('data-server="local"'));
  const skipped = OsUpdateRun.reportHtml({ id: 'r', items: [{ ...item, status: 'skipped', error: 'Not started: you stopped the run' }] });
  assert.equal(skipped.match(/Not started/g).length, 1, 'said once');
});

test('locked servers: unlocked from the page, with a password for each; a wrong one is named, the right ones stay unlocked', async () => {
  const l = [{ id: 'a', name: '<A>', status: 'locked' }, { id: 'b', name: 'B', status: 'locked' }, { id: 'c', name: 'C', status: 'locked' }];
  const cells = OsUpdates.cells(l[0]).join('|'); assert.match(cells, /data-osu="unlock" data-id="a"/); assert.ok(!/data-osu="open"/.test(cells));
  const html = OsUpdates.unlockHtml(l);
  assert.equal(html.match(/type="password"/g).length, 3); assert.match(html, /&lt;A&gt;/); assert.ok(!/<A>/.test(html)); assert.match(html, /12 hours/);
  const sent = []; ctx.API = { post: async (p, b) => { sent.push([p, b.accessPassword]); if (b.accessPassword === 'bad') throw new Error('Access password is incorrect'); return {}; } };
  const r = await OsUpdates.unlock(l, { a: 'good', b: 'bad', c: '' });
  assert.deepEqual(sent, [['/servers/a/unlock', 'good'], ['/servers/b/unlock', 'bad']], 'an empty field asks nothing');
  assert.equal(r.done.join(), 'a'); assert.equal(r.wrong.map(x => `${x.id}: ${x.error}`).join(), 'b: Access password is incorrect');
});
