// SPDX-License-Identifier: Apache-2.0
'use strict';

// DEBT D-160: a budget-skipped row (`skipped: true`, no score) must not count as a run in lite-helper's `stage` and
// `summary`. The helper reads rows through the pinned checkout's pilot-table.js, so a fake one stands in for it here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const HELPER = path.join(__dirname, '..', '..', 'ops', 'workspace', 'lite-helper.js');

/** A fake pinned checkout whose pilotRows returns the rows stored in each run dir's rows.json. */
function fakeCheckout() {
  const R = mkScratch('litehelp-');
  const dir = path.join(R, 'bench', 'packs', 'konductor', 'scenarios');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pilot-table.js'),
    "const fs = require('fs'); const path = require('path');\n" +
    "exports.pilotRows = (dirs) => dirs.flatMap((d) => JSON.parse(fs.readFileSync(path.join(d, 'rows.json'), 'utf8')));\n");
  const runDir = path.join(R, 'run');
  fs.mkdirSync(runDir);
  fs.writeFileSync(path.join(runDir, 'run-config.json'), '{}');
  const rows = [
    { arm: 'vanilla', task: 't1-a', rep: 1, score: 80, credits: 2, loads: [], flags: {} },
    { arm: 'konductor', task: 't1-a', rep: 1, score: 90, credits: 3, loads: ['skill'], flags: {} },
    { arm: 'konductor', task: 't1-a', rep: 2, score: null, credits: null, loads: [], flags: { budget_skipped: 'x' }, skipped: true },
  ];
  fs.writeFileSync(path.join(runDir, 'rows.json'), JSON.stringify(rows));
  return { R, runDir };
}

test('stage counts a budget-skipped run in no arm', () => {
  const { R, runDir } = fakeCheckout();
  const r = spawnSync('node', [HELPER, 'stage', R, runDir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /konductor: 0 of 1 runs/);
  assert.match(r.stdout, /vanilla: 0 of 1 runs/);
});

test('summary counts the skipped run neither as a run nor as a run with no skill load', () => {
  const { R, runDir } = fakeCheckout();
  const out = path.join(R, 'summary.md');
  const r = spawnSync('node', [HELPER, 'summary', R, out, runDir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const row = fs.readFileSync(out, 'utf8').split('\n').find((l) => l.startsWith('| t1-a'));
  assert.match(row, /\| 1\/1 \| 0 of 1 \|/);
});
