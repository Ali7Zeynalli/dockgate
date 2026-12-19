'use strict';
/**
 * The one automatic deploy of a project, as the card on its page shows it (stack page > Automation). It is a deploy
 * recipe (task-recipes.js) of a known form - nothing else is stored:
 *   the deploy                     [project_deploy] | [git_pull, compose_up] | [compose_up]
 *   then, if chosen, a check       check_url
 *   if it fails, if chosen         project_back | git_back, compose_up
 * A recipe with any other steps is "custom": the card changes when it runs, its steps are edited in Deploy > Tasks.
 *   pick(own, top)            which recipe of a project is its automatic deploy
 *   shape(recipe)             -> { base, custom, checkUrl, back }
 *   body(recipe, want, place) -> what task-recipes.save() gets for the choices of the card
 */
const DEPLOY = { project: ['project_deploy'], pull: ['git_pull', 'compose_up'], up: ['compose_up'] };
const BACK = { project: ['project_back'], pull: ['git_back', 'compose_up'], up: [] }; // without Git there is no version before
const CHECK = { type: 'check_url', tries: 20, every: 3 }; // a site needs a moment after its container started: about a minute
const bad = (msg) => Object.assign(new Error(msg), { statusCode: 400 });
const types = (steps) => (steps || []).map(s => s.type).join();

/** Does a recipe update the whole project from Git (the same way as Update from Git)? */
const isWhole = (r) => (r.steps || []).some(s => s.type === 'project_deploy');

/**
 * The recipe that deploys a project on its own. own: the recipes of the stack's folder, top: those of the project's
 * top folder when it is another one. One that updates the whole project comes first; a recipe of the top folder that
 * does not only counts when something starts it.
 */
function pick(own, top = []) {
  return top.find(isWhole) || own.find(isWhole) || own.find(r => r.hook) || own[0] || top.find(r => r.hook || r.schedule) || null;
}

function shape(r) {
  const last = r.steps[r.steps.length - 1], check = last && last.type === 'check_url' ? last : null;
  const main = types(check ? r.steps.slice(0, -1) : r.steps), back = types(r.onFail);
  const base = Object.keys(DEPLOY).find(k => DEPLOY[k].join() === main) || null;
  const custom = !base || (back !== '' && back !== BACK[base].join());
  return { base, custom, checkUrl: !custom && check ? check.url : '', back: !custom && back !== '' };
}

/** The steps of a kind of deploy; a step the recipe has already keeps its own fields (branch, build, tries ...). */
const stepsOf = (list, have) => list.map(type => (have || []).find(s => s.type === type) || { type, ...(type === 'compose_up' ? { build: true } : {}) });

/**
 * want: { push, schedule, onlyNew, checkUrl, back, whole } - what is undefined stays as it is (a new recipe: by hand).
 * place: { canWhole, gitRemote, branch } of the project. Returns the body for task-recipes.save().
 */
function body(r, want, place) {
  const now = r ? shape(r) : { base: place.canWhole ? 'project' : place.gitRemote ? 'pull' : 'up', custom: false, checkUrl: '', back: false };
  let { steps, onFail } = r || {}, base = now.base;
  if (want.whole) {
    if (!place.canWhole) throw bad('DockGate did not deploy this project from Git: there is nothing to update as a whole');
    if (now.custom) throw bad('This recipe has steps of its own: change them in Tasks');
    base = 'project';
  }
  if (!now.custom) {
    const url = String(want.checkUrl === undefined ? now.checkUrl : want.checkUrl || '').trim();
    if (url && !/^https?:\/\/[^\s'"`]+$/.test(url)) throw bad('The address to check must start with http:// or https://');
    const back = want.back === undefined ? now.back : !!want.back;
    const had = r && r.steps.find(s => s.type === 'check_url');
    steps = [...stepsOf(DEPLOY[base], r && r.steps), ...(url ? [{ ...CHECK, ...had, url }] : [])];
    onFail = back ? stepsOf(BACK[base], r && r.onFail) : [];
  }
  const schedule = want.schedule === undefined ? (r && r.schedule) || null : want.schedule || null;
  const settings = { ...((r && r.settings) || { notify: { fail: true } }) };
  const onlyNew = want.onlyNew === undefined ? (r && r.schedule ? !!settings.onlyNew : true) : !!want.onlyNew;
  settings.onlyNew = !!schedule && onlyNew && isWhole({ steps });
  return { name: r ? r.name : 'Deploy', steps, onFail, settings, schedule, hookBranch: r ? r.hookBranch : place.branch || null };
}

module.exports = { pick, shape, body, isWhole };
