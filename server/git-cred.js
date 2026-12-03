// How DockGate gives a Git access token to git without writing it anywhere (Deploy Phase 4 review, I3).
// git asks a credential helper; DockGate's helper answers from three environment variables of that one git run -
// DG_GIT_HOST, DG_GIT_USER, DG_GIT_TOKEN - and only when git asks for that host over https. So the token is never
// in argv (`ps` and /proc/*/cmdline show argv to every user of the server), a URL, .git/config or a file in the
// project folder, and a redirect or an origin on another host never gets it.
//   locally:  git ...args(cred) with env(cred) on the child process
//   a shell line (Tasks, Connect to Git): shell(line, cred) defines a `git` function, the variables come from env /
//             a task's 0600 env file (vars(cred))
//   over SSH: remote(line, cred) -> { cmd, stdin }: the line reads the three values from its stdin first

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// Run by git as `sh -c '<helper> get'` (and with store / erase, which it ignores). It reads git's request
// (protocol=, host=, ... up to an empty line) and prints the user and token only for https and the saved host.
const HELPER = '!f() { test "$1" = get || exit 0; p=; h=; '
  + 'while IFS= read -r l; do [ -z "$l" ] && break; case "$l" in protocol=*) p=${l#protocol=};; host=*) h=${l#host=};; esac; done; '
  + 'h=$(printf %s "$h" | tr "[:upper:]" "[:lower:]"); '
  + '[ "$p" = https ] && [ -n "$DG_GIT_TOKEN" ] && [ "$h" = "$DG_GIT_HOST" ] || exit 0; '
  + 'printf "username=%s\\npassword=%s\\n" "$DG_GIT_USER" "$DG_GIT_TOKEN"; }; f';
// `credential.helper=` first: the helpers of the server's own git config are not asked before DockGate's - the
// token saved in DockGate for this project wins, as it did when it was part of the URL.
const ARGS = ['-c', 'credential.helper=', '-c', `credential.helper=${HELPER}`];
// GIT_TERMINAL_PROMPT=0 inside: an assignment in front of a function call is not exported by every sh (dash)
const GIT_FN = `git() { GIT_TERMINAL_PROMPT=0 command git ${ARGS.map(shq).join(' ')} "$@"; };`;
const READ = 'IFS= read -r DG_GIT_HOST; IFS= read -r DG_GIT_USER; IFS= read -r DG_GIT_TOKEN; export DG_GIT_HOST DG_GIT_USER DG_GIT_TOKEN;';

/** 'github.com' / 'git.example.com:8443' of an https URL (lower case); '' for anything else - a token never goes over http. */
function hostOf(url) {
  const m = /^https:\/\/(?:[^@/]*@)?([^/?#]+)/i.exec(String(url || '').trim());
  return m ? m[1].toLowerCase() : '';
}

/**
 * The credentials for one host: { host, user, token }, or null without a token or a host. A token given as
 * user:password keeps its user; otherwise the user name the host expects with a token.
 */
function credFor(token, host) {
  const t = String(token || ''), h = String(host || '').toLowerCase();
  if (!t || !h) return null;
  const i = t.indexOf(':');
  if (i > 0) return { host: h, user: t.slice(0, i), token: t.slice(i + 1) };
  const user = /(^|\.)github\.com(:\d+)?$|github/i.test(h) ? 'x-access-token' : /bitbucket/i.test(h) ? 'x-token-auth' : 'oauth2';
  return { host: h, user, token: t };
}

/** git's leading arguments (before the subcommand) for these credentials; [] without. */
const args = (cred) => (cred ? [...ARGS] : []);
/** The environment the helper reads; {} without credentials. */
const env = (cred) => (cred ? { DG_GIT_HOST: cred.host, DG_GIT_USER: cred.user, DG_GIT_TOKEN: cred.token } : {});
/** The same as task env values ({ key, value, secret }): the token is masked in a run's log. */
const vars = (cred) => (cred ? [{ key: 'DG_GIT_HOST', value: cred.host, secret: false }, { key: 'DG_GIT_USER', value: cred.user, secret: false }, { key: 'DG_GIT_TOKEN', value: cred.token, secret: true }] : []);
/** A shell line in which every `git` uses the helper (the variables must be in its environment). */
const shell = (line, cred) => (cred ? `${GIT_FN} ${line}` : line);
/** What a line that starts with READ reads from its stdin; null without credentials. */
const stdin = (cred) => (cred ? `${cred.host}\n${cred.user}\n${cred.token}\n` : null);
/** A shell line for SSH: { cmd, stdin } - the values come on stdin, never in the command. */
const remote = (line, cred) => (cred ? { cmd: `${READ} ${shell(line, cred)}`, stdin: stdin(cred) } : { cmd: line, stdin: null });

module.exports = { hostOf, credFor, args, env, vars, shell, remote, stdin, READ, HELPER };
