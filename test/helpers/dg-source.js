// Another DockGate for the backup tests: a child process with its own DATA_DIR (its own database and master key).
// source(seed) runs seed({ db, stmts, secrets, dataDir, fs, path }) there and exports a backup; returns { file, dataDir, out }.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const PW = 'backup password 1';

function source(seed, { history = true, backups = true, arg = {} } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-source-'));
  const file = path.join(dataDir, 'made.dgbackup');
  const code = `
    const fs = require('fs'), path = require('path');
    const dataDir = process.env.DATA_DIR;
    const { db, stmts } = require(${JSON.stringify(path.join(ROOT, 'server/db'))});
    for (const m of ['schedules', 'task-recipes', 'uptime', 'scripts', 'git-access', 'compose-scale', 'agent/keys', 'tasks', 'pg-studio']) require(${JSON.stringify(path.join(ROOT, 'server'))} + '/' + m);
    const secrets = require(${JSON.stringify(path.join(ROOT, 'server/auth/secrets'))});
    (async () => {
      const arg = ${JSON.stringify(arg)};
      const out = await (${seed.toString()})({ db, stmts, secrets, dataDir, fs, path, arg });
      const r = await require(${JSON.stringify(path.join(ROOT, 'server/dg-backup'))}).create({ password: ${JSON.stringify(PW)}, out: ${JSON.stringify(file)}, history: ${history}, backups: ${backups} });
      process.stdout.write('\\n@@' + JSON.stringify({ out, r }));
      process.exit(0);
    })().catch((e) => { console.error(e); process.exit(1); });
  `;
  const env = { ...process.env, DATA_DIR: dataDir, NODE_ENV: 'test' };
  delete env.DG_MASTER_KEY;
  const stdout = execFileSync(process.execPath, ['-e', code], { env, encoding: 'utf8', cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  return { file, dataDir, ...JSON.parse(stdout.slice(stdout.lastIndexOf('\n@@') + 3)) };
}

module.exports = { source, PW };
