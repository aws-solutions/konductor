// SPDX-License-Identifier: Apache-2.0
// Pins every path createLayout (scripts/bench/lib/layout.js) builds, for a plain layout and a shared, labelled one, against
// tests/fixtures/bench/layout-pin.json, written from the code before D-480 split the function. A split must not move a
// path. UPDATE_GOLDEN=1 rewrites the golden (only on purpose).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createLayout } = require('../../../scripts/bench/lib/layout');

const GOLDEN = path.join(__dirname, '..', '..', 'fixtures', 'bench', 'layout-pin.json');
const ROOT = path.join(path.sep, 'work', 'repo');
// The arguments each path function takes, in order; every arm is tried for the arm-dependent ones.
const CALLS = {
  skillDir: [['risk-management'], ['convention-control']],
  skillMd: [['risk-management']],
  baselineDir: [['risk-management'], ['convention-control']],
  rulesFile: [['risk-management']],
  tasksFile: [['risk-management', 'a']],
  bucketsFile: [['risk-management', 'a']],
  keptFile: [['risk-management', 'b']],
  answerFile: [['risk-management', 'a', 't01', 'with'], ['risk-management', 'a', 't01', 'without']],
  checklistFile: [['risk-management', 'a', 't01']],
  subjectRunDir: [['risk-management', 'a', 't01', 'with'], ['risk-management', 'a', 't01', 'without']],
  judgmentFile: [['items', 'risk-management', 'a', 't01', 'gpt', 'with'], ['outcome', 'risk-management', 'a', 't01', 'deepseek', 'without']],
};
const BAD = [['answerFile', ['../x', 'a', 't01', 'with']], ['answerFile', ['s', 'a', 't01', 'both']], ['tasksFile', ['s', '../b']], ['judgmentFile', ['loud', 's', 'a', 't', 1, 'with']]];

function snapshot(layout) {
  const out = {};
  for (const [key, value] of Object.entries(layout).sort(([a], [b]) => a.localeCompare(b))) {
    if (typeof value !== 'function') out[key] = value;
    else if (CALLS[key]) out[key] = CALLS[key].map((args) => { try { return layout[key](...args); } catch (e) { return `throws: ${e.message}`; } });
  }
  out.batchesOfMissing = layout.batches('no-such-skill');
  out.errors = BAD.map(([key, args]) => { try { return layout[key](...args); } catch (e) { return `${e.name}: ${e.message}`; } });
  return out;
}

const LAYOUTS = {
  plain: () => createLayout({ root: ROOT, runId: 'r1' }),
  shared: () => createLayout({ root: ROOT, runId: 'r2', skillsRoot: path.join(ROOT, 'other'), onlyTasks: ['t01'], sharedRunId: 'r1', reportLabel: 'e',
    baselinesDir: path.join(ROOT, 'held'), contextFiles: ['context/a.md'], readStaleRules: true }),
};

test('every path createLayout builds is the pinned one (D-480 splits it without moving a path)', () => {
  const got = Object.fromEntries(Object.entries(LAYOUTS).map(([k, f]) => [k, snapshot(f())]));
  if (process.env.UPDATE_GOLDEN) fs.writeFileSync(GOLDEN, `${JSON.stringify(got, null, 2)}\n`);
  assert.deepEqual(got, JSON.parse(fs.readFileSync(GOLDEN, 'utf8')));
  assert.ok(Object.keys(CALLS).every((k) => typeof LAYOUTS.plain()[k] === 'function'), 'every pinned function still exists');
});
