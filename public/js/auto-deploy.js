// The one automatic deploy of a project - the card on a stack's page > Automation: when it deploys (by hand, on every
// push, on a schedule), whether the site is checked after it, and whether a failed deploy goes back. Kept as a deploy
// recipe (server/auto-deploy.js); steps of its own are edited in Deploy > Tasks. API: GET/PUT /api/compose/:stack/auto-deploy.
//   cardHtml(state, { isGit, connect })     the card's inside
//   bind(el, { name, dir, state, isGit, render })
//   startedBy(deploy)                       "push (GitHub), ali" for a row of the deploy list
const AutoDeploy = (() => {
  const esc = (s) => escapeHtml(s);
  const PROVIDER = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', 'bitbucket-server': 'Bitbucket', gitea: 'Gitea', compose: 'older address' };
  const DEFAULT_EVERY = '*/15 * * * *', DEFAULT_NIGHTLY = '15 3 * * *'; // looking for a new commit is cheap; a deploy every time is not
  const CHECK_STATE = { same: 'nothing new', started: 'a new commit, its deploy was started', held: 'held', failed_before: 'waits', refused: 'can not update', error: 'could not look', busy: 'a deploy was running' };
  const line = (k, v) => `<div style="display:flex;gap:10px;padding:4px 0;flex-wrap:wrap"><span class="ui-sub" style="width:110px;flex:none">${k}</span><span style="min-width:200px;flex:1;overflow-wrap:anywhere">${v}</span></div>`;

  const details = (d) => { try { return JSON.parse(d.details || 'null') || {}; } catch (e) { return {}; /* cut short when it was stored: shown without them */ } };
  function startedBy(d) {
    const x = details(d), t = String(x.trigger || (d.kind === 'scheduled sync' ? 'schedule:git-sync' : 'manual'));
    const what = t === 'schedule:git-sync' ? 'Git sync schedule' : t === 'schedule' ? 'schedule' : t === 'ci' ? 'CI' : t.startsWith('webhook:') ? `push (${PROVIDER[t.slice(8)] || t.slice(8)})` : 'by hand';
    return x.by && x.by !== what ? `${what}, ${x.by}` : what;
  }

  function whenText(s) {
    const out = [];
    if (s.push) out.push(`On every push${s.branch ? ` to <b>${esc(s.branch)}</b>` : ''}`);
    if (s.schedule) out.push(`${esc(SchedulePicker.describe(s.schedule))}${s.onlyNew ? ', only when there is a new commit' : ', every time - also when nothing changed'}`);
    return out.join('<br>') || 'By hand only';
  }
  function olderHtml(s) {
    const parts = [];
    if (s.oldHook) parts.push(`<div style="padding:4px 0">The webhook address of earlier versions: a push to it ${s.recipe ? 'starts this deploy' : 'updates the project and starts it, without a check and without going back'}. ${UI.btn('Show address...', 'data-ad-oldhook')}</div>`);
    if (s.syncs.length) parts.push(`<div style="padding:4px 0">Git sync schedule <b>${s.syncs.map(x => esc(x.name || 'Git sync')).join(', ')}</b>: looks for new commits too. ${UI.btn('Open Schedules', 'data-ad-sched')}</div>`);
    if (!parts.length) return '';
    return `<details style="margin-top:12px"><summary style="cursor:pointer" class="ui-sub">Older ways that still work (${parts.length})</summary><div class="ui-sub">${parts.join('')}The same commit is deployed once, whatever saw it first.</div></details>`;
  }
  function othersHtml(s) {
    if (!s.others.length) return '';
    return `<details style="margin-top:8px"><summary style="cursor:pointer" class="ui-sub">Other recipes of this project (${s.others.length})</summary>${s.others.map(r => `<div style="display:flex;gap:8px;align-items:center;padding:4px 0;flex-wrap:wrap"><b>${esc(r.name)}</b><span class="ui-sub" style="flex:1;min-width:160px;overflow-wrap:anywhere">${r.steps.map(esc).join(' → ')}${r.push ? ', webhook' : ''}${r.schedule ? ', scheduled' : ''}</span>${UI.btn('Run', `data-ad-run="${r.id}" data-ad-dir="${esc(r.dir)}"`)} ${UI.btn('Edit', `data-ad-tasks="${esc(r.dir)}"`)}</div>`).join('')}</details>`;
  }

  function cardHtml(s, { isGit = false, connect = '' } = {}) {
    if (!s.dir) return '<div class="ui-sub">The folder of this stack is not known.</div>';
    const several = s.stacks.length > 1, r = s.recipe, git = isGit || s.canWhole;
    if (!r) {
      return `<div style="margin-bottom:6px">${UI.pill('muted', 'by hand only')}</div>
        <div class="ui-sub">${git ? `DockGate can deploy <b>${esc(s.project)}</b> by itself: on every push or when it finds a new commit, check that the site answers, and go back to the version before when it fails.${several ? ` All of its stacks are started: ${s.stacks.map(esc).join(', ')}.` : ''}` : 'A deploy of this stack with a check of the site after it. To deploy on every push, connect the stack to Git first.'}</div>
        <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">${UI.btn(git ? 'Turn on automatic deploy...' : 'Set up a deploy...', 'data-ad-edit', 'btn-primary')} ${git ? '' : connect}</div>${olderHtml(s)}${othersHtml(s)}`;
    }
    const last = s.schedule && s.onlyNew && s.lastCheck;
    return `<div style="margin-bottom:6px">${s.push || s.schedule ? UI.pill('ok', 'on') : UI.pill('muted', 'by hand only')}${r.running ? ` ${UI.pill('info', 'deploying now')}` : ''}</div>
      ${line('When', whenText(s))}
      ${line('What', r.custom ? `${r.steps.map(esc).join(' → ')}<div class="ui-sub">Steps of its own, recipe <b>${esc(r.name)}</b></div>` : s.whole ? `The newest commit${several ? `, then starts ${s.stacks.map(esc).join(', ')}` : ', then starts the stack'}` : r.steps.filter(x => !x.startsWith('check ')).map(esc).join(' → '))}
      ${r.custom ? '' : line('Then', s.checkUrl ? `Checks that <span class="td-mono">${esc(s.checkUrl)}</span> answers` : 'The site is not checked: a deploy is good when the containers start')}
      ${r.custom ? '' : line('If it fails', s.back ? 'Goes back to the version before and starts it. <span class="ui-sub">The data in databases and volumes stays as it is: it does not go back.</span>' : `The project stays as the failed deploy left it${r.git ? '' : ' (without Git there is no version before to go back to)'}`)}
      ${last ? line('Last look', `${esc(formatTime(new Date(last.at).toISOString()))} - ${esc(CHECK_STATE[last.state] || last.state)}${last.message ? `<div class="ui-sub">${esc(last.message)}</div>` : ''}`) : ''}
      ${s.canWhole && !s.whole && !r.custom ? `<div class="insight-card" style="margin-top:8px"><div>This recipe is from an earlier version: it pulls and starts only its own folder. ${UI.btn('Update the whole project instead...', 'data-ad-whole')}</div></div>` : ''}
      <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">${UI.btn('Deploy now', `data-ad-run="${r.id}" data-ad-dir="${esc(r.dir)}"`, 'btn-primary')} ${UI.btn('Change...', 'data-ad-edit')} ${s.push ? UI.btn('Webhook URL and secret...', `data-ad-hook="${r.id}"`) : ''} ${UI.btn(r.custom ? 'Edit the steps in Tasks' : 'More steps in Tasks', `data-ad-tasks="${esc(r.dir)}"`)}</div>${olderHtml(s)}${othersHtml(s)}`;
  }

  const tick = (f, on, label, sub = '') => `<label style="display:flex;gap:8px;align-items:flex-start;padding:4px 0;font-weight:400"><input type="checkbox" data-ad-f="${f}" ${on ? 'checked' : ''} style="margin-top:3px"><span>${label}${sub ? `<span class="ui-sub" style="display:block">${sub}</span>` : ''}</span></label>`;
  function formHtml(s, { isGit = false } = {}) {
    const r = s.recipe, git = r ? r.git : isGit || s.canWhole, whole = r ? s.whole : s.canWhole, custom = !!(r && r.custom);
    return `<div class="ui-label" style="margin-bottom:2px">When</div>
      <div class="ui-sub">By hand always works (<b>Deploy now</b>).</div>
      ${git ? tick('push', r ? s.push : true, `On every push${s.branch ? ` to ${esc(s.branch)}` : ''}`, 'You add DockGate\'s address to the repository once; it is shown after you save.') : ''}
      <div class="ui-sub" data-ad-pushoff style="display:none;padding-left:24px">Its address stops working when you save. Turned on again later, it gets a new address and secret.</div>
      ${tick('sched', !!s.schedule, 'On a schedule')}
      <div data-ad-sched-box style="padding-left:24px;${s.schedule ? '' : 'display:none'}">${SchedulePicker.html(s.schedule || (whole ? DEFAULT_EVERY : DEFAULT_NIGHTLY), { minutes: true })}
        ${whole ? tick('onlynew', s.schedule ? s.onlyNew : true, 'Only when there is a new commit', 'Without it every run starts the project again, also when nothing changed.') : '<div class="ui-sub" style="padding:4px 0">Every run starts the stack again, also when nothing changed.</div>'}</div>
      ${custom ? '<div class="ui-sub" style="margin-top:12px">This deploy has steps of its own. Its checks and what it does on a failure are in <b>Tasks</b>.</div>' : `
      <div class="ui-label" style="margin:14px 0 2px">After it</div>
      ${tick('check', !!s.checkUrl, 'Check that the site answers', 'Asked from the server, for about a minute. No good answer = the deploy failed.')}
      <div data-ad-url-box style="padding-left:24px;${s.checkUrl ? '' : 'display:none'}"><label class="ui-field"><span class="ui-label">Address</span><input class="input td-mono" data-ad-f="url" value="${esc(s.checkUrl)}" placeholder="https://shop.example.com/health"></label></div>
      ${git ? `<div class="ui-label" style="margin:14px 0 2px">If it fails</div>
      ${tick('back', r ? s.back : true, 'Go back to the version before and start it', 'The code and the containers go back. The data in databases and volumes does not: a migration that ran stays.')}` : ''}`}`;
  }
  /** What the dialog sends: only what it shows. */
  function readForm(ov, sp) {
    const f = (n) => ov.querySelector(`[data-ad-f="${n}"]`), on = (n) => (f(n) ? f(n).checked : undefined);
    const want = { push: on('push'), schedule: on('sched') ? sp.value() : null, onlyNew: on('onlynew'), back: on('back') };
    if (f('check')) {
      want.checkUrl = f('check').checked ? f('url').value.trim() : '';
      if (f('check').checked && !want.checkUrl) throw new Error('Write the address to check, or turn the check off');
    }
    return want;
  }

  const copyOnClick = (root) => root.querySelectorAll('input[readonly]').forEach(i => i.addEventListener('click', () => { i.select(); navigator.clipboard?.writeText(i.value).then(() => showToast('Copied')); }));
  const addressHtml = (url, secret) => {
    const local = /^(localhost|127\.|0\.0\.0\.0|::1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
    return `<div class="ui-sub"><b>GitHub:</b> Settings > Webhooks > Add webhook, content type <span class="td-mono">application/json</span>, the secret below, event <i>push</i>. <b>GitLab:</b> Settings > Webhooks, the secret as token. <b>Bitbucket:</b> Repository settings > Webhooks, the secret. From CI: <span class="td-mono">Authorization: Bearer &lt;secret&gt;</span>.</div>
      ${local ? `<div class="insight-card" style="margin-top:8px"><div>DockGate is open at <span class="td-mono">${esc(location.host)}</span>, which GitHub can not reach. Use DockGate's public HTTPS address in the URL, or choose a schedule instead.</div></div>` : ''}
      <label class="ui-field" style="margin-top:8px"><span class="ui-label">URL</span><input class="input td-mono" readonly value="${esc(url)}"></label>
      <label class="ui-field"><span class="ui-label">Secret</span><input class="input td-mono" readonly value="${esc(secret)}"></label>`;
  };
  async function showHook(id) {
    try {
      const h = await API.get(`/tasks/recipes/${id}/hook`);
      copyOnClick(showModal('Add the webhook to the repository', `${addressHtml(`${location.origin}/api/hooks/deploy/${h.hookId}`, h.secret)}<div class="ui-sub">More (other branches, the result on the commit, CI snippets): the recipe's <b>Webhook / CI...</b> in Tasks.</div>`, [{ label: 'Close' }]).overlay);
    } catch (e) { showToast(e.message, 'error', 9000); }
  }
  async function showOldHook(owner, render) {
    try {
      const git = await API.get(`/compose/${encodeURIComponent(owner)}/git`);
      const m = showModal('The webhook address of earlier versions', `<div class="ui-sub" style="margin-bottom:8px">It goes on working. A repository that uses it needs no change; for a new one take the webhook of <b>Automatic deploy</b>. An older form with <span class="td-mono">?key=</span> in the URL works too, but the secret then lands in logs: change it to this one.</div>
        ${addressHtml(`${location.origin}/api/compose/webhook/${encodeURIComponent(owner)}`, git.webhookSecret || '')}<div style="margin-top:4px">${UI.btn('New secret...', 'data-ad-newsecret')}</div>`, [{ label: 'Close' }]);
      copyOnClick(m.overlay);
      m.overlay.querySelector('[data-ad-newsecret]').onclick = () => { m.close(); showConfirm('New webhook secret', 'The current secret stops working at once - also an old <span class="td-mono">?key=</span> URL. Put the new secret into the repository\'s webhook.', async () => {
        try { await API.post(`/compose/${encodeURIComponent(owner)}/webhook-secret`); showToast('New secret made - update the repository\'s webhook', 'success'); await render(); showOldHook(owner, render); }
        catch (e) { showToast(e.message, 'error', 9000); }
      }, true); };
    } catch (e) { showToast(e.message, 'error', 9000); }
  }

  function bind(el, { name, dir, state: s, isGit, render }) {
    const put = (want) => API.put(`/compose/${encodeURIComponent(name)}/auto-deploy`, { ...want, dir });
    const on = (sel, fn) => el.querySelectorAll(sel).forEach(b => { b.onclick = () => fn(b); });
    on('[data-ad-edit]', () => {
      let sp;
      UI.dialog({ title: `Automatic deploy of ${esc(s.project)}`, saveLabel: 'Save', body: formHtml(s, { isGit }),
        onOpen: (ov) => {
          sp = SchedulePicker.bind(ov.querySelector('[data-ad-sched-box]'));
          const show = (f, box) => { const c = ov.querySelector(`[data-ad-f="${f}"]`); if (c) c.addEventListener('change', () => { ov.querySelector(box).style.display = c.checked ? '' : 'none'; }); };
          show('sched', '[data-ad-sched-box]'); show('check', '[data-ad-url-box]');
          const push = ov.querySelector('[data-ad-f="push"]');
          if (push && s.push) push.addEventListener('change', () => { ov.querySelector('[data-ad-pushoff]').style.display = push.checked ? 'none' : ''; });
        },
        onSave: async (ov) => {
          const now = await put(readForm(ov, sp));
          showToast('Saved', 'success');
          await render();
          if (now.push && !s.push) showHook(now.recipe.id);
        } });
    });
    on('[data-ad-whole]', () => showConfirm('Update the whole project', `The steps of <b>${esc(s.recipe.name)}</b> change: instead of <span class="td-mono">git pull</span> and <span class="td-mono">docker compose up</span> in one folder, it updates <b>${esc(s.project)}</b> the way <b>Update from Git</b> does and starts ${s.stacks.length > 1 ? `all of its stacks: ${s.stacks.map(esc).join(', ')}` : 'it'}. When it runs, its webhook and its check stay as they are.`, async () => {
      try { await put({ whole: true }); showToast('Changed', 'success'); await render(); } catch (e) { showToast(e.message, 'error', 9000); }
    }));
    on('[data-ad-run]', async (b) => {
      try { const r = await API.post(`/tasks/recipes/${b.dataset.adRun}/run`, {}); showToast('Deploy started', 'success'); Router.navigate('deploy', { tab: 'tasks', dir: b.dataset.adDir, view: 'runs', run: r.run || r.id }); }
      catch (e) { if (e.status === 409 || /running/i.test(e.message)) showToast('A deploy of this project is running already - see Tasks', 'warning', 8000); else showToast(e.message, 'error', 9000); }
    });
    on('[data-ad-hook]', (b) => showHook(b.dataset.adHook));
    on('[data-ad-oldhook]', () => showOldHook(s.oldHook.project, render));
    on('[data-ad-tasks]', (b) => Router.navigate('deploy', { tab: 'tasks', dir: b.dataset.adTasks, view: 'recipes' }));
    on('[data-ad-sched]', () => Router.navigate('srv-automation', { tab: 'schedules' }));
  }

  return { cardHtml, formHtml, bind, startedBy, details };
})();
