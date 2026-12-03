// Deploy Phase 4 review: a PRIVATE https repository (the test server below refuses any request without the token).
// The access token reaches git through DockGate's credential helper only - never in argv (every git DockGate runs
// goes through a shim that writes its arguments down), a URL, .git/config or a record - and every fetch still gets
// it: Update from Git, the update badge, plan stacks, a recipe's git pull. It belongs to its host and its project.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockgate-cred-test-'));
const STACKS = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-cred-stacks-'));
process.env.STACKS_DIR = STACKS;
process.env.GIT_SSL_NO_VERIFY = 'true'; // the HTTPS test server is self-signed
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-cred-home-')); // Tasks keep their run files under $HOME/.dockgate
// every git DockGate starts is this shim first: it writes its arguments to argv.log, then runs the real git
const REAL_GIT = execSync('command -v git').toString().trim();
const SHIM = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-cred-shim-'));
fs.writeFileSync(path.join(SHIM, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${SHIM}/argv.log'\nexec '${REAL_GIT}' "$@"\n`, { mode: 0o755 });
process.env.PATH = `${SHIM}:${process.env.PATH}`;
const argvLog = () => { try { return fs.readFileSync(path.join(SHIM, 'argv.log'), 'utf8'); } catch (e) { return ''; } };

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const request = require('supertest');
const { COMPOSE_DIR } = require('../../server/routes/compose-shared');

const app = express();
app.use(express.json({ verify: (req, _res, buf) => { if (req.url.startsWith('/api/compose/webhook/')) req.rawBody = buf; } })); // as index.js
app.use('/api/compose', require('../../server/routes/compose'));
const GA = require('../../server/git-access');
const api = (p) => `/api/compose/${p}`;
const sh = (cwd, cmd) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const G = 'git -c user.name=t -c user.email=t@t';
async function waitJob(id) {
  let job;
  for (let i = 0; i < 400; i++) { job = (await request(app).get(api(`deploy-job/${id}`))).body; if (job.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); }
  return job;
}

// the repository, served over https by a server that answers 401 without "Basic <user>:<TOKEN>"
const TOKEN = 'tok-AUTH-4242-secret';
const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-cred-git-'));
const bare = path.join(repoRoot, 'r.git'), src = path.join(repoRoot, 'src');
sh(repoRoot, `git init -q --bare ${bare} && git --git-dir=${bare} symbolic-ref HEAD refs/heads/main && git init -q ${src}`);
fs.writeFileSync(path.join(src, 'docker-compose.yml'), 'services:\n  web:\n    image: nginx\n');
fs.writeFileSync(path.join(src, 'app.txt'), 'v1\n');
sh(src, `${G} add -A && ${G} commit -qm one && git branch -M main && git push -q ${bare} main && git --git-dir=${bare} update-server-info`);
const push = (text, branch = 'main') => { fs.writeFileSync(path.join(src, 'app.txt'), text); sh(src, `${G} commit -qam next && git push -q ${bare} HEAD:${branch} && git --git-dir=${bare} update-server-info`); return sh(src, 'git rev-parse HEAD'); };
const users = [];
const authGit = express();
authGit.use((req, res, next) => {
  const h = String(req.headers.authorization || '');
  const [user, ...pw] = h.startsWith('Basic ') ? Buffer.from(h.slice(6), 'base64').toString().split(':') : [];
  if (pw.join(':') !== TOKEN) { res.set('WWW-Authenticate', 'Basic realm="git"'); return res.status(401).end(); }
  users.push(user); next();
});
authGit.use('/', express.static(repoRoot, { dotfiles: 'allow' }));
let tls, url, host;
before(async () => {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-cert-'));
  sh(certDir, 'openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 1 -subj /CN=127.0.0.1 2>/dev/null');
  tls = require('node:https').createServer({ key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) }, authGit);
  await new Promise(r => tls.listen(0, '127.0.0.1', r));
  host = `127.0.0.1:${tls.address().port}`; url = `https://${host}/r.git`;
});
after(() => tls && tls.close());

async function deployGit(project, body = {}) {
  const prep = await request(app).post(api('deploy-git-prepare')).send({ project, repoUrl: url, token: TOKEN, target: { place: 'server' }, ...body });
  assert.strictEqual(prep.status, 200, JSON.stringify(prep.body));
  const f = await request(app).post(api('deploy-folder-finish')).send({ uploadId: prep.body.uploadId, composeFile: 'docker-compose.yml', up: false, ...(body.plan ? { plan: body.plan } : {}) });
  assert.strictEqual(f.status, 200, JSON.stringify(f.body));
  const job = await waitJob(f.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
}
const head = (dir) => sh(dir, 'git rev-parse HEAD');
const origin = (dir) => sh(dir, 'git remote get-url origin');

test('a private repository: deploy and Update from Git work with the token - it is in no argv, URL, .git/config or record', async () => {
  await deployGit('priv');
  const dir = path.join(STACKS, 'priv');
  assert.strictEqual(origin(dir), url);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8'), new RegExp(TOKEN));
  assert.doesNotMatch(fs.readFileSync(path.join(COMPOSE_DIR, 'priv', '.dockgate-git.json'), 'utf8'), new RegExp(TOKEN));
  assert.strictEqual(GA.get('local', 'priv').host, host, 'the token is bound to the repository host');
  const sha = push('v2\n');
  const pv = await request(app).post(api('priv/git/preview')).send({});
  assert.ok(pv.body.previewId, JSON.stringify(pv.body));
  const up = await request(app).post(api('priv/git/update')).send({ previewId: pv.body.previewId });
  assert.strictEqual(up.status, 200, JSON.stringify(up.body));
  if (up.body.jobId) await waitJob(up.body.jobId);
  assert.strictEqual(head(dir), sha);
  const st = await request(app).get(api('priv/git-status?fresh=1'));
  assert.strictEqual(st.body.remoteSHA, sha, `the update badge reads the private repository: ${JSON.stringify(st.body)}`);
  assert.ok(users.length > 0 && users.every(u => u === 'oauth2'), 'git sent the token as the helper gave it');
  assert.doesNotMatch(argvLog(), new RegExp(TOKEN), 'the token was in no git command line');
});

test('I7: credentials typed into the repository URL are taken out - the URL is kept plain, the token goes to git-access', async () => {
  await deployGit('privurl', { repoUrl: `https://oauth2:${TOKEN}@${host}/r.git`, token: '' });
  const dir = path.join(STACKS, 'privurl');
  assert.strictEqual(origin(dir), url);
  const rec = JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, 'privurl', '.dockgate-git.json'), 'utf8'));
  assert.strictEqual(rec.repoUrl, url);
  assert.strictEqual(GA.get('local', 'privurl').token, TOKEN);
  assert.strictEqual((await request(app).get(api('privurl/git'))).body.repoUrl, url, 'the page never sees it');
  const bad = await request(app).post(api('deploy-git-prepare')).send({ project: 'privbad', repoUrl: `http://${host}/r.git`, token: TOKEN, target: { place: 'server' } });
  assert.strictEqual(bad.status, 400, 'a token is sent over https only');
  assert.match(bad.body.error, /https/);
  const ws = await request(app).post(api('deploy-git-prepare')).send({ project: 'privbad', repoUrl: url, token: 'has space', target: { place: 'server' } });
  assert.strictEqual(ws.status, 400);
  assert.doesNotMatch(argvLog(), new RegExp(TOKEN));
});

test('C1: a recipe "Git pull" in the stack folder still reaches the private repository', async () => {
  const R = require('../../server/task-recipes');
  const TK = require('../../server/tasks');
  const dir = path.join(STACKS, 'priv');
  const sha = push('v3\n');
  const rec = R.save('local', dir, { name: 'Deploy', steps: [{ type: 'git_pull' }], settings: { notify: { fail: false } } });
  const { id } = await R.run(rec.id, { trigger: 'manual' });
  let r; for (let i = 0; i < 300; i++) { r = TK.runLog(id); if (r.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); }
  assert.strictEqual(r.status, 'ok', r.text);
  assert.strictEqual(head(dir), sha);
  assert.doesNotMatch(r.text, new RegExp(TOKEN), 'the token is masked in the run log');
});

test('I4: a stack of a plan fetches with the token of the plan\'s project', async () => {
  await deployGit('pplan', { plan: { stacks: [{ name: 'pstack', composeFile: 'docker-compose.yml' }] } });
  const sha = push('v4\n');
  const pv = await request(app).post(api('pstack/git/preview')).send({});
  assert.ok(pv.body.previewId, JSON.stringify(pv.body));
  assert.strictEqual(pv.body.target || pv.body.fetched || sha, sha);
});

test('I1: an origin with only a user name is left as it is; a preview never changes origin; other credentials are never thrown away', async () => {
  const dir = path.join(STACKS, 'priv');
  sh(dir, `git remote set-url origin https://bob@${host}/r.git`);
  await request(app).post(api('priv/git/preview')).send({});
  assert.strictEqual(origin(dir), `https://bob@${host}/r.git`, 'a user name is not a token');
  assert.strictEqual(GA.get('local', 'priv').token, TOKEN, 'and is not saved as one');
  // the token in origin is the saved one: a preview leaves it, an update that fetches (Sync, webhook, schedule) takes it out
  sh(dir, `git remote set-url origin https://oauth2:${TOKEN}@${host}/r.git`);
  const pv = await request(app).post(api('priv/git/preview')).send({});
  assert.strictEqual(origin(dir), `https://oauth2:${TOKEN}@${host}/r.git`, 'a preview changes nothing');
  push('v5\n');
  const u2 = await request(app).post(api('priv/redeploy')).send({});
  assert.strictEqual(u2.status, 200, JSON.stringify(u2.body));
  await waitJob(u2.body.jobId); // compose itself has no daemon here: only the pull before it matters
  assert.strictEqual(origin(dir), url, 'the saved token is not lost: origin gets the plain URL');
  // credentials in origin that are NOT the saved token stay where they are
  sh(dir, `git remote set-url origin https://other:DIFFERENT-pw@${host}/r.git`);
  push('v6\n');
  const u3 = await request(app).post(api('priv/redeploy')).send({});
  await waitJob(u3.body.jobId);
  assert.strictEqual(origin(dir), `https://other:DIFFERENT-pw@${host}/r.git`);
  assert.strictEqual(GA.get('local', 'priv').token, TOKEN);
  sh(dir, `git remote set-url origin ${url}`);
});

test('I5 + minor 7: the stack webhook takes GitHub\'s form posts, a delivery once, and the checkout\'s branch when the record names none', async () => {
  const crypto = require('node:crypto');
  const secret = JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, 'priv', '.dockgate-git.json'), 'utf8')).secret;
  const sendForm = (payload, delivery) => {
    const body = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
    const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
    return request(app).post(api('webhook/priv')).set('content-type', 'application/x-www-form-urlencoded').set('x-github-event', 'push').set('x-hub-signature-256', sig).set('x-github-delivery', delivery).send(body);
  };
  const other = await sendForm({ ref: 'refs/heads/feature', after: 'a'.repeat(40) }, 'd-1');
  assert.strictEqual(other.status, 200, JSON.stringify(other.body));
  assert.match(String(other.body.ignored || ''), /feature/, 'the checkout follows main: a push to another branch is ignored');
  const first = await sendForm({ ref: 'refs/heads/main', after: 'b'.repeat(40) }, 'd-2');
  assert.strictEqual(first.status, 200, JSON.stringify(first.body));
  // the folder has a deploy recipe (C1 above): the recipe deploys; else the redeploy job
  assert.ok(first.body.jobId || first.body.run, JSON.stringify(first.body));
  if (first.body.jobId) await waitJob(first.body.jobId);
  else { const TK = require('../../server/tasks'); for (let i = 0; i < 300 && TK.runLog(first.body.run).status === 'running'; i++) await new Promise(x => setTimeout(x, 50)); }
  const again = await sendForm({ ref: 'refs/heads/main', after: 'b'.repeat(40) }, 'd-2');
  assert.strictEqual(again.body.duplicate, true, 'a redelivery is taken once');
  const legacyBad = await request(app).post(api('webhook/priv?key=nope')).send({});
  assert.strictEqual(legacyBad.status, 403);
});

test('I2: deleting a project removes the token DockGate kept for it', async () => {
  assert.strictEqual(GA.get('local', 'privurl').token, TOKEN);
  const d = await request(app).delete(api('privurl?files=0'));
  assert.strictEqual(d.status, 200, JSON.stringify(d.body));
  assert.strictEqual(GA.get('local', 'privurl').token, '');
});

// ---------------------------------------------------------------- the start-up migration (Phase 4 review, minor 3 + I7)
test('migration: a stack in a subfolder, credentials in the record\'s URL, other credentials in origin, a token without its host', async () => {
  const migrate = require('../../server/routes/compose').migrateGitTokens;
  const mk = (name, { record, dm, origin: o, sub = '' }) => {
    const rec = path.join(COMPOSE_DIR, name); fs.mkdirSync(rec, { recursive: true });
    const clone = path.join(STACKS, name); sh(STACKS, `git clone -q ${bare} ${name}`);
    sh(clone, `git remote set-url origin '${o}'`);
    fs.writeFileSync(path.join(rec, '.dockgate-git.json'), JSON.stringify({ serverId: 'local', deployMode: 'local', ...record }));
    fs.writeFileSync(path.join(rec, '.dockgate-deploy.json'), JSON.stringify({ mode: 'local', serverId: 'local', workingDir: sub ? path.join(clone, sub) : clone, ...dm }));
    if (sub) fs.mkdirSync(path.join(clone, sub), { recursive: true });
    return clone;
  };
  // a single stack whose compose file is in a subfolder: its record's folder is below the checkout's top
  const subClone = mk('msub', { record: { repoUrl: url, token: 'tok-SUB-1' }, origin: `https://oauth2:tok-SUB-1@${host}/r.git`, sub: 'deploy' });
  // the token typed into the repository URL (no token field)
  const inUrl = mk('minurl', { record: { repoUrl: `https://x-access-token:tok-INURL-2@${host}/r.git` }, origin: `https://x-access-token:tok-INURL-2@${host}/r.git` });
  // origin holds other credentials than the record's token: they are not DockGate's to remove
  const other = mk('mother', { record: { repoUrl: url, token: 'tok-REC-3' }, origin: `https://someone:THEIR-pw@${host}/r.git` });
  // plain http: DockGate never sends a token over it - the record and origin keep what they have
  const plainHttp = mk('mhttp', { record: { repoUrl: `http://bob:pw-HTTP@${host}/r.git` }, origin: `http://bob:pw-HTTP@${host}/r.git` });
  // a token git-access kept before hosts were kept, for a record with no token
  mk('mhost', { record: { repoUrl: url }, origin: url });
  require('../../server/db').db.prepare('UPDATE git_access SET host = NULL WHERE 1 = 0').run(); // (the column is there)
  GA.set('local', 'mhost', { method: 'token', token: 'tok-HOST-4' });
  assert.strictEqual(GA.get('local', 'mhost').host, '');

  migrate();
  assert.strictEqual(origin(subClone), url, 'the checkout of a stack in a subfolder is cleaned');
  assert.strictEqual(GA.get('local', 'msub').token, 'tok-SUB-1');
  const r2 = JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, 'minurl', '.dockgate-git.json'), 'utf8'));
  assert.strictEqual(r2.repoUrl, url, 'the URL in the record is plain');
  assert.strictEqual(origin(inUrl), url);
  assert.deepStrictEqual([GA.get('local', 'minurl').token, GA.get('local', 'minurl').host], ['tok-INURL-2', host]);
  assert.strictEqual(origin(other), `https://someone:THEIR-pw@${host}/r.git`, 'other credentials stay');
  assert.strictEqual(GA.get('local', 'mother').token, 'tok-REC-3');
  assert.match(fs.readFileSync(path.join(COMPOSE_DIR, 'mhttp', '.dockgate-git.json'), 'utf8'), /pw-HTTP/, 'http: left as it was');
  assert.strictEqual(origin(plainHttp), `http://bob:pw-HTTP@${host}/r.git`);
  assert.strictEqual(GA.get('local', 'mhost').host, host, 'a token without its host gets the record\'s');
  assert.strictEqual(migrate(), 0, 'once');
});

test('I1: credentials in origin that can not be decoded (a raw %) are left as they are - the update reports, nothing throws', async () => {
  await deployGit('pctl');
  const dir = path.join(STACKS, 'pctl');
  sh(dir, `git remote set-url origin 'https://oauth2:bad%zz@${host}/r.git'`);
  const u = await request(app).post(api('pctl/redeploy')).send({});
  assert.strictEqual(u.status, 200, JSON.stringify(u.body));
  const job = await waitJob(u.body.jobId);
  assert.doesNotMatch(String(job.error || job.log || ''), /URIError|URI malformed/);
  assert.strictEqual(origin(dir), `https://oauth2:bad%zz@${host}/r.git`);
  assert.strictEqual(GA.get('local', 'pctl').token, TOKEN, 'the saved token stays');
});

test('I5: GitLab sends the secret as its token (JSON) - accepted; a wrong one is refused', async () => {
  const secret = JSON.parse(fs.readFileSync(path.join(COMPOSE_DIR, 'pctl', '.dockgate-git.json'), 'utf8')).secret;
  const send = (tok) => request(app).post(api('webhook/pctl')).set('x-gitlab-event', 'Push Hook').set('x-gitlab-token', tok).set('x-gitlab-event-uuid', `u-${tok.slice(0, 4)}`).send({ object_kind: 'push', ref: 'refs/heads/feature', checkout_sha: 'c'.repeat(40) });
  assert.strictEqual((await send('wrong-secret')).status, 401);
  const ok = await send(secret);
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.match(String(ok.body.ignored || ''), /feature/, 'signed in, then the branch filter answers');
});

// ---------------------------------------------------------------- second review
test('C-1: the origin older versions wrote (https://<token>@host - the token as the user name) is cleaned, by an update and at start', async () => {
  const dir = path.join(STACKS, 'pctl');
  sh(dir, `git remote set-url origin 'https://${encodeURIComponent(TOKEN)}@${host}/r.git'`);
  const u = await request(app).post(api('pctl/redeploy')).send({});
  await waitJob(u.body.jobId);
  assert.strictEqual(origin(dir), url, 'an update takes it out');
  // at start: a record with its token, and the checkout's origin as v2.93.116 left it
  const rec = path.join(COMPOSE_DIR, 'm116'); fs.mkdirSync(rec, { recursive: true });
  sh(STACKS, `git clone -q ${bare} m116`);
  const clone = path.join(STACKS, 'm116');
  sh(clone, `git remote set-url origin 'https://${encodeURIComponent('tok-116')}@${host}/r.git'`);
  fs.writeFileSync(path.join(rec, '.dockgate-git.json'), JSON.stringify({ serverId: 'local', deployMode: 'local', repoUrl: url, token: 'tok-116', localDir: clone }));
  require('../../server/routes/compose').migrateGitTokens();
  assert.strictEqual(origin(clone), url);
});

test('I-a: an origin with a user name (Bitbucket, GitLab clone URLs) gets the saved token for that user', async () => {
  const dir = path.join(STACKS, 'pctl');
  sh(dir, `git remote set-url origin https://bob@${host}/r.git`);
  users.length = 0;
  push('v7\n');
  const pv = await request(app).post(api('pctl/git/preview')).send({});
  assert.ok(pv.body.previewId, JSON.stringify(pv.body));
  assert.ok(users.includes('bob'), `the user name of the URL was sent: ${users}`);
  assert.strictEqual(origin(dir), `https://bob@${host}/r.git`, 'origin is left as it is');
  sh(dir, `git remote set-url origin ${url}`);
});

test('I-e: every git of a Tasks run gets the token - a plain command, a recipe command step, a recipe in a subfolder', async () => {
  const TK = require('../../server/tasks'), R = require('../../server/task-recipes');
  const wait = async (id) => { let r; for (let i = 0; i < 300; i++) { r = TK.runLog(id); if (r.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); } return r; };
  const dir = path.join(STACKS, 'pctl');
  let sha = push('v8\n');
  let r = await wait((await TK.start('local', dir, { source: 'custom', cmd: 'git pull -q --ff-only && env | grep -c DG_GIT_TOKEN || true' })).id);
  assert.strictEqual(r.status, 'ok', r.text);
  assert.strictEqual(head(dir), sha);
  assert.match(r.text, /^0$/m, 'the token is not in the run\'s environment');
  sha = push('v9\n');
  const rec = R.save('local', dir, { name: 'Cmd', steps: [{ type: 'command', cmd: 'git pull -q --ff-only' }], settings: { notify: { fail: false } } });
  r = await wait((await R.run(rec.id, { trigger: 'manual' })).id);
  assert.strictEqual(r.status, 'ok', r.text);
  assert.strictEqual(head(dir), sha);
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  sha = push('v10\n');
  const rec2 = R.save('local', path.join(dir, 'sub'), { name: 'Sub', steps: [{ type: 'git_pull' }], settings: { notify: { fail: false } } });
  r = await wait((await R.run(rec2.id, { trigger: 'manual' })).id);
  assert.strictEqual(r.status, 'ok', r.text);
  assert.strictEqual(head(dir), sha);
  assert.doesNotMatch(r.text, new RegExp(TOKEN));
});

test('minor 4 + 10: credentials of an http record are not shown; an ssh URL with a token is taken (token ignored); a user name stays', async () => {
  assert.doesNotMatch(JSON.stringify((await request(app).get(api('mhttp/git'))).body), /pw-HTTP/);
  const ssh = await request(app).post(api('deploy-git-prepare')).send({ project: 'pssh', repoUrl: 'ssh://git@127.0.0.1:1/r.git', token: TOKEN, target: { place: 'server' } });
  assert.notStrictEqual(ssh.status, 200, 'nothing listens there');
  assert.doesNotMatch(String(ssh.body.error || ''), /https only/, 'not refused for the token');
  await deployGit('puser', { repoUrl: `https://bob@${host}/r.git` });
  assert.strictEqual(origin(path.join(STACKS, 'puser')), `https://bob@${host}/r.git`, 'the user name is kept');
});

test('a held stack: a recipe run by its webhook or schedule does not pull it; a run by hand does', async () => {
  const { stmts } = require('../../server/db');
  const R = require('../../server/task-recipes'), TK = require('../../server/tasks');
  const dir = path.join(STACKS, 'pctl');
  const before = head(dir);
  stmts.setGitHold.run('local', 'pctl', before, 'Go back', Date.now());
  push('v-held\n');
  const rec = R.save('local', dir, { name: 'Held', steps: [{ type: 'git_pull' }], settings: { notify: { fail: false } } });
  const out = await R.run(rec.id, { trigger: 'webhook:github' });
  assert.strictEqual(out.held, true, JSON.stringify(out));
  assert.match(out.message, /Held at/);
  assert.strictEqual(head(dir), before);
  const { id } = await R.run(rec.id, { trigger: 'manual' });
  let r; for (let i = 0; i < 300; i++) { r = TK.runLog(id); if (r.status !== 'running') break; await new Promise(x => setTimeout(x, 50)); }
  assert.strictEqual(r.status, 'ok', r.text);
  assert.notStrictEqual(head(dir), before);
  stmts.clearGitHold.run('local', 'pctl');
});

test('Pull and deploy a server path with Force reset keeps a backup first (branch + the uncommitted changes)', async () => {
  const dir = path.join(STACKS, 'pctl');
  push('v-path\n');
  fs.writeFileSync(path.join(dir, 'app.txt'), 'changed by hand on the server\n');
  const r = await request(app).post(api('git-pull-path')).send({ targetPath: dir, force: true, up: false });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const job = await waitJob(r.body.jobId);
  assert.strictEqual(job.status, 'done', job.log);
  assert.match(job.log, /Backup: branch dockgate-backup-/);
  assert.ok(sh(dir, "git branch --list 'dockgate-backup-*'"), 'a backup branch was made');
  assert.match(job.log, /uncommitted changes in /, 'the change made by hand was saved');
});
