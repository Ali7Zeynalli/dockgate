// Build from a private Git repository: DockGate clones it and sends the files as the build context, so the access
// token is never in a URL the Docker daemon clones (where it showed in the daemon host's `ps` and logs).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const BC = require('../../server/build-context');

const tarNames = (buf) => {
  const names = [];
  for (let off = 0; off + 512 <= buf.length;) {
    const h = buf.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(h.subarray(124, 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
    names.push(prefix ? `${prefix}/${name}` : name);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
};
const collect = (stream) => new Promise((res, rej) => { const c = []; stream.on('data', d => c.push(d)).on('end', () => res(Buffer.concat(c))).on('error', rej); });

test('build-context: the Docker URL fragment gives the ref and the folder', () => {
  assert.deepStrictEqual(BC.parseGitUrl('https://github.com/a/b.git#main:app/web'), { repo: 'https://github.com/a/b.git', ref: 'main', subdir: 'app/web' });
  assert.deepStrictEqual(BC.parseGitUrl('https://github.com/a/b.git#v1.2'), { repo: 'https://github.com/a/b.git', ref: 'v1.2', subdir: '' });
  assert.deepStrictEqual(BC.parseGitUrl('https://github.com/a/b.git#:docker'), { repo: 'https://github.com/a/b.git', ref: '', subdir: 'docker' });
  assert.deepStrictEqual(BC.parseGitUrl('https://github.com/a/b.git'), { repo: 'https://github.com/a/b.git', ref: '', subdir: '' });
});

test('build-context: a folder outside the repository and an option-like ref are refused', () => {
  assert.throws(() => BC.parseGitUrl('https://github.com/a/b.git#main:../etc'), /folder/i);
  assert.throws(() => BC.parseGitUrl('https://github.com/a/b.git#main:/etc'), /folder/i);
  assert.throws(() => BC.parseGitUrl('https://github.com/a/b.git#--upload-pack=x'), /ref/i);
});

test('build-context: the token goes to git through the credential helper - never in its arguments', async () => {
  const calls = [];
  const run = async (argv, opts) => { calls.push({ argv, env: opts.env }); if (argv.includes('init')) fs.mkdirSync(path.join(argv[argv.length - 1], '.git'), { recursive: true }); };
  const ctx = await BC.gitBuildContext('https://github.com/acme/private.git#main', 'ghp_SECRET123', { run });
  try {
    assert.ok(calls.length >= 3, 'init, fetch, checkout');
    for (const c of calls) assert.ok(!c.argv.join(' ').includes('ghp_SECRET123'), `no token in: ${c.argv.join(' ')}`);
    const fetch = calls.find(c => c.argv.includes('fetch'));
    assert.ok(fetch.argv.includes('https://github.com/acme/private.git') && fetch.argv.includes('main'));
    assert.strictEqual(fetch.env.DG_GIT_TOKEN, 'ghp_SECRET123');
    assert.strictEqual(fetch.env.DG_GIT_HOST, 'github.com');
  } finally { ctx.cleanup(); }
});

test('build-context: a real clone becomes a tar of the folder, without .git, and the temp folder goes away', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-bc-src-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...a], { cwd: src });
  git('init', '-q');
  fs.mkdirSync(path.join(src, 'app'));
  fs.writeFileSync(path.join(src, 'app', 'Dockerfile'), 'FROM scratch\n');
  fs.writeFileSync(path.join(src, 'README.md'), 'x\n');
  git('add', '.'); git('commit', '-qm', 'one');
  try {
    const ctx = await BC.gitBuildContext(`file://${src}#main:app`, null);
    const names = tarNames(await collect(ctx.stream));
    assert.ok(names.some(n => /(^|\/)Dockerfile$/.test(n)), `Dockerfile in ${names}`);
    assert.ok(!names.some(n => /README|\.git/.test(n)), `only the folder, no .git: ${names}`);
    await new Promise(r => setTimeout(r, 50));
    assert.ok(!fs.existsSync(ctx.dir), 'the clone is removed after the tar is read');
  } finally { fs.rmSync(src, { recursive: true, force: true }); }
});

test('build-context: a folder that is not in the repository is a clear error', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-bc-src-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...a], { cwd: src });
  git('init', '-q'); fs.writeFileSync(path.join(src, 'Dockerfile'), 'FROM scratch\n'); git('add', '.'); git('commit', '-qm', 'one');
  try {
    await assert.rejects(BC.gitBuildContext(`file://${src}#main:nope`, null), /nope/);
  } finally { fs.rmSync(src, { recursive: true, force: true }); }
});
