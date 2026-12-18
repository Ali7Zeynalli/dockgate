// The sign-in, setup and restore screens stay as they are while the user types: background requests (the Uptime badge,
// 4 seconds after the page opened) are answered 401 there, and that must not load the page again.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../../public/js/app.js'), 'utf8');
const code = src.match(/^window\.__authExpired = .*$/m)[0];
function expired(formOnScreen) {
  let reloads = 0;
  const ctx = { window: {}, location: { reload: () => { reloads++; } }, document: { getElementById: (id) => (id === 'auth-form' && formOnScreen ? {} : null) } };
  vm.runInNewContext(code, ctx);
  ctx.window.__authExpired();
  return reloads;
}

test('a 401 while the sign-in screen is shown does not load the page again', () => assert.equal(expired(true), 0));
test('a 401 in the panel (the session ended) goes to the sign-in screen', () => assert.equal(expired(false), 1));
test('the full-width sign-in button has its words in the middle', () => {
  assert.match(src.match(/<button[^>]*>\$\{btnLabel\}<\/button>/)[0], /width:100%[^"]*justify-content:center/);
});
