// SPDX-License-Identifier: Apache-2.0
'use strict';

// A trim (Michael Lin's `trim` command) drops the easy tasks of a trusted run. In the shared store the frozen
// tasks-<batch>.json keeps the FULL set, and each trim is a record in kept-<batch>.json: the ids it kept. Both banks
// are rebuilt from the one copy, so a verdict made on the full set and one made on the trimmed set stay comparable.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const { BASELINES_DIR } = require('../../cap/frozen.js');
const { validateKept, loadChecked, MANIFEST_KEY } = require('../../cap/baselineformats.js');
const { readSkillBaseline } = require('../../cap/baselineverify.js');
const { scenariosOf } = require('../../cap/keptbank.js');

const SKILL = 'kiro-requirements-generation';
const BATCH = 'rules-c1';
const TASKS = JSON.parse(fs.readFileSync(path.join(BASELINES_DIR, SKILL, `tasks-${BATCH}.json`), 'utf8'));
const IDS = TASKS.scenarios.map((s) => s.id);
const trim = (kept, extra = {}) => ({ run_id: 'run-2026-12-01', threshold: 4.5, min_per_batch: 5, date: '2026-12-01', kept, ...extra });
const keptFile = (trims) => ({ format_version: 1, skill: SKILL, batch: BATCH, trims });

test('a trim of 8 tasks that keeps 6 gives the 6 back, and the full 8 stay in the frozen file', () => {
  assert.equal(IDS.length, 8);
  const file = keptFile([trim(IDS.slice(0, 6))]);
  assert.deepEqual(validateKept(file, { tasks: TASKS }).errors, []);
  assert.deepEqual(scenariosOf(TASKS, file).map((s) => s.id), IDS.slice(0, 6));
  assert.deepEqual(scenariosOf(TASKS, null).map((s) => s.id), IDS);
});

test('the latest trim decides; the full set is what no trim recorded', () => {
  const file = keptFile([trim(IDS.slice(0, 7)), trim(IDS.slice(0, 5), { run_id: 'run-2026-12-02' })]);
  assert.deepEqual(scenariosOf(TASKS, file).map((s) => s.id), IDS.slice(0, 5));
});

test('a kept id that is not a task, a repeat, or fewer than min_per_batch kept are refused', () => {
  const refused = (trims) => validateKept(keptFile(trims), { tasks: TASKS }).errors.length > 0;
  assert.ok(refused([trim([...IDS.slice(0, 5), 'no-such-task'])]));
  assert.ok(refused([trim([...IDS.slice(0, 5), IDS[0]])]));
  assert.ok(refused([trim(IDS.slice(0, 4), { min_per_batch: 4 })]), 'min_per_batch under 5 is refused');
  assert.ok(refused([trim(IDS.slice(0, 5), { min_per_batch: 6 })]), 'fewer kept than min_per_batch');
  assert.ok(refused([trim(IDS.slice(0, 5), { surprise: 1 })]), 'an unknown field is refused');
});

test('droppedTrims gives each trim as the tasks it dropped from the bank before it, the form the report reads', () => {
  const { droppedTrims } = require('../../cap/keptbank.js');
  const file = keptFile([trim(IDS.slice(0, 7)), trim(IDS.slice(0, 5), { run_id: 'run-2026-12-02', date: '2026-12-02' })]);
  assert.deepEqual(droppedTrims(TASKS, file).map((t) => [t.run_id, t.date, t.dropped]), [
    ['run-2026-12-01', '2026-12-01', [IDS[7]]],
    ['run-2026-12-02', '2026-12-02', [IDS[5], IDS[6]]],
  ]);
  assert.deepEqual(droppedTrims(TASKS, null), []);
});

test('kept-<batch>.json is a baseline file: the manifest may list it and the loader reads it', () => {
  assert.match(`${SKILL}/kept-${BATCH}.json`, MANIFEST_KEY);
  const dir = tmp();
  fs.cpSync(path.join(BASELINES_DIR, SKILL), path.join(dir, 'b', SKILL), { recursive: true });
  const file = path.join(dir, 'b', SKILL, `kept-${BATCH}.json`);
  write(file, JSON.stringify(keptFile([trim(IDS.slice(0, 6))])));
  assert.equal(loadChecked('kept', file, { tasks: TASKS }).data.trims.length, 1);
  const read = readSkillBaseline({ dir: path.join(dir, 'b'), skillsDir: path.join(dir, 'none'), skill: SKILL });
  assert.deepEqual(read.problems.filter((p) => /kept/.test(p)), []);
  assert.equal(read.batches.find((b) => b.batch === BATCH).kept.trims[0].kept.length, 6);
  assert.equal(read.batches.find((b) => b.batch === 'rules-v2').kept, null);
});
