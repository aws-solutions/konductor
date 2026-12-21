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
const { validateKept, loadChecked, MANIFEST_KEY } = require('../../cap/baselineformats.js');
const { readSkillBaseline } = require('../../cap/baselineverify.js');
const { scenariosOf, bankLabel, bankOf, trimArm, sameBank } = require('../../cap/keptbank.js');

const SKILL = 'kiro-requirements-generation';
const BATCH = 'rules-c1';
// The skill's baseline as at d93462fc2 (batches rules-c1 and rules-v2), before row 71 re-authored it: not the live store.
const FIXTURE = path.join(__dirname, 'fixtures', 'keep-prune', `${SKILL}-baseline`);
const TASKS = JSON.parse(fs.readFileSync(path.join(FIXTURE, `tasks-${BATCH}.json`), 'utf8'));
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
  fs.cpSync(FIXTURE, path.join(dir, 'b', SKILL), { recursive: true });
  const file = path.join(dir, 'b', SKILL, `kept-${BATCH}.json`);
  write(file, JSON.stringify(keptFile([trim(IDS.slice(0, 6))])));
  assert.equal(loadChecked('kept', file, { tasks: TASKS }).data.trims.length, 1);
  const read = readSkillBaseline({ dir: path.join(dir, 'b'), skillsDir: path.join(dir, 'none'), skill: SKILL });
  assert.deepEqual(read.problems.filter((p) => /kept/.test(p)), []);
  assert.equal(read.batches.find((b) => b.batch === BATCH).kept.trims[0].kept.length, 6);
  assert.equal(read.batches.find((b) => b.batch === 'rules-v2').kept, null);
});

// D-370, Fable 2026-12-05 (Option 1): cap reads the full signed bank; every record and report names its bank, and a
// compare of two readings made on different banks is refused.
test('bank labels: "full N" without a trim, "kept K of N" after one, summed over a skill\'s batches', () => {
  assert.equal(bankLabel(16, 16), 'full 16');
  assert.equal(bankLabel(11, 16), 'kept 11 of 16');
  const file = keptFile([trim(IDS.slice(0, 6))]);
  assert.deepEqual(bankOf([{ tasks: TASKS, kept: file }, { tasks: TASKS, kept: null }]), { used: 14, total: 16, label: 'kept 14 of 16' });
  assert.deepEqual(bankOf([{ tasks: TASKS, kept: null }]), { used: 8, total: 8, label: 'full 8' });
});

test('sameBank: readings of one skill on one bank compare; on mixed banks the compare fails and names both', () => {
  assert.equal(sameBank([{ name: 'cap record', bank: 'full 16' }, { name: 'his run r1', bank: 'full 16' }]), 'full 16');
  assert.throws(() => sameBank([{ name: 'cap record', bank: 'full 16' }, { name: 'his run r1', bank: 'kept 11 of 16' }]),
    /mixed task banks: cap record on full 16, his run r1 on kept 11 of 16; compare readings made on one bank/);
  assert.throws(() => sameBank([{ name: 'old record', bank: null }, { name: 'cap record', bank: 'full 16' }]), /old record names no bank/);
});

test('a trim records which arm\'s run did the trimming (konductor or vanilla); the loader exposes it, a trim written before the field reads as konductor', () => {
  const file = keptFile([trim(IDS.slice(0, 6), { arm: 'vanilla' })]);
  assert.deepEqual(validateKept(file, { tasks: TASKS }).errors, []);
  assert.deepEqual(trimArm(file.trims[0]), { arm: 'vanilla', recorded: true });
  assert.deepEqual(trimArm(trim(IDS.slice(0, 6))), { arm: 'konductor', recorded: false }, 'his runner runs only under a konductor agent');
  assert.ok(validateKept(keptFile([trim(IDS.slice(0, 6), { arm: 'other' })]), { tasks: TASKS }).errors.length > 0, 'another arm is refused');
});
