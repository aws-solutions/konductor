// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-313: t5-qa-flaky-fix's hidden stability.test.js, run with no test/ folder beside it, used to start a bare
// `node --test` that found the file again and started itself without end. It must stop before any test runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp } = require('./helpers.js');

const STABILITY = path.join(__dirname, '../../packs/konductor/scenarios/t5/hidden/t5-qa-flaky-fix/stability.test.js');

test('stability.test.js with no test/ beside it stops at load, before it starts any suite (D-313)', () => {
  const dir = tmp();
  // A name no `node --test` glob matches, so a missing guard finds no tests and passes instead of recursing.
  const copy = path.join(dir, 'stability-copy.js');
  fs.copyFileSync(STABILITY, copy);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [copy], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
  assert.notEqual(r.status, 0, 'a run in place must fail');
  assert.match(r.stderr, /no test\/\*\.test\.js beside .*stability-copy\.js; run it in a task workspace, not in place/);
});
