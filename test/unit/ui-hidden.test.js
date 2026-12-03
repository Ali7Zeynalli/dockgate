'use strict';
// A button hidden with the `hidden` attribute stays hidden: .btn sets display: inline-flex, which wins over the browser's
// own [hidden] { display: none } - the Update from Git window showed its Pull / Force pull buttons empty while it waited.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the stylesheet keeps a .btn with the hidden attribute out of view', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'css', 'components.css'), 'utf8');
  const rule = /\.btn\[hidden\]\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, 'a .btn[hidden] rule');
  assert.match(rule[1], /display:\s*none/);
});
