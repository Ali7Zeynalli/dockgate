'use strict';
// Deploy > Choose what to deploy: the default name of each stack (public/js/stack-names.js). Two compose files in one
// folder, folders with the same name or two files at the top got the same name, and the deploy was refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const vm = require('vm'); const path = require('path');

function load() {
  const ctx = {}; ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public/js/stack-names.js'), 'utf8'), ctx);
  return ctx.StackNames;
}
const f = (p, extra = {}) => ({ path: p, dir: path.posix.dirname(p), ...extra });

test('one name per stack: folder names as before, files of one folder told apart by their own name', () => {
  const { defaultStackNames } = load();
  assert.deepEqual(Array.from(defaultStackNames([f('docker-compose.yml'), f('api/docker-compose.yml')], 'shop')), ['shop', 'shop-api']);
  assert.deepEqual(Array.from(defaultStackNames([f('infra/docker-compose.yml'), f('infra/docker-compose.prod.yml')], 'app')), ['app-infra', 'app-infra-prod']);
  assert.deepEqual(Array.from(defaultStackNames([f('docker-compose.yml'), f('compose.dev.yaml')], 'App.X')), ['app-x', 'app-x-dev']);
});

test('the same folder name in two places, or nothing to tell them apart: numbered', () => {
  const { defaultStackNames } = load();
  assert.deepEqual(Array.from(defaultStackNames([f('a/infra/docker-compose.yml'), f('b/infra/docker-compose.yml')], 'app')), ['app-infra', 'app-infra-2']);
  assert.deepEqual(Array.from(defaultStackNames([f('x/compose.yml', { suggestedName: 'web' }), f('y/compose.yml', { suggestedName: 'web' })], 'app')), ['web', 'web-2']);
});

test('duplicateStackNames: the names given more than once (case and spaces do not make them differ)', () => {
  const { duplicateStackNames } = load();
  assert.deepEqual(Array.from(duplicateStackNames(['a', 'b', 'a', '', ''])), ['a']);
  assert.deepEqual(Array.from(duplicateStackNames(['Web', 'web '])), ['web']);
  assert.deepEqual(Array.from(duplicateStackNames(['a', 'b'])), []);
});
