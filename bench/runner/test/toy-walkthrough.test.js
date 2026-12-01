// SPDX-License-Identifier: Apache-2.0
'use strict';

// Smoke test of the free toy walkthrough (bench/physical/toy/walkthrough.sh, DEBT D-82): the whole script end to end on
// the scripted controls, no model and no keys. It caught the D-342 move of plant-report and plant-trace to bench/bench.js,
// which left the walkthrough calling them through runner/bench.js (exit 2). Needs a Python with cedarpy (arm-python.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { PYTHON, cedar } = require('./arm-python.js');

const SCRIPT = path.join(__dirname, '..', '..', 'physical', 'toy', 'walkthrough.sh');

test('the toy walkthrough runs to its end: policy test, both controls, the plant report and the trace', { ...cedar, timeout: 600000 }, () => {
  const work = mkScratch('toy-walk-');
  const env = { ...process.env, TOY_PYTHON: PYTHON, TOY_WORK: work };
  // Steps 6 and 7 (Strands, arm) are their own opt-ins; this test covers steps 1 to 5.
  delete env.TOY_STRANDS_PYTHON;
  delete env.TOY_ARM_PYTHON;
  const r = spawnSync('nice', ['-n', '19', 'bash', SCRIPT], { env, encoding: 'utf8', timeout: 590000 });
  assert.equal(r.status, 0, `${r.stdout.slice(-2000)}\n${r.stderr.slice(-2000)}`);
  for (const s of ['2. plant-policy-test', '4. plant-report', '5. plant-trace', 'done']) assert.match(r.stdout, new RegExp(`== ${s.replace('.', '\\.')}`));
  assert.match(fs.readFileSync(path.join(work, 'report', 'plant-report.md'), 'utf8'), /^## Controls/m);
  assert.ok(fs.statSync(path.join(work, 'trace.html')).size > 0);
});
