// Run one command on an open ssh2 connection (used by the security worker).
'use strict';

/**
 * Run `cmd` on `conn` and collect stdout + stderr.
 * input: when a string, it is written to the command's stdin and stdin is closed - a password reaches
 * chpasswd this way, never through the command line. Without it stdin is left as it was.
 * Resolves { code, out }; a timeout resolves { code: 124, out: 'timed out' }.
 */
function run(conn, cmd, timeoutMs = 600000, input = null) {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve({ code: 124, out: 'timed out' }); } }, timeoutMs);
    conn.exec(cmd, (err, stream) => {
      if (err) { clearTimeout(t); done = true; return resolve({ code: 1, out: String(err.message || err) }); }
      let out = '';
      stream.on('data', d => { out += d.toString(); });
      stream.stderr.on('data', d => { out += d.toString(); });
      stream.on('close', (code) => { if (done) return; done = true; clearTimeout(t); resolve({ code: code == null ? 1 : code, out }); });
      if (typeof input === 'string') stream.end(input);
    });
  });
}

module.exports = { run };
