// SPDX-License-Identifier: Apache-2.0
'use strict';

// The three tasks added to the rating sheet on 2026-11-30 (E2E tests, a threat model, a merged backlog): one run per arm and
// task by the rule the first 20 items used, the answer key shown only where a criterion grades against it, and no read_file
// work-log line. No model call, no run on disk.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const P = require('../../judge/pack/index.js');
const { sheetMarkdown, pickRun, usesAnswerKey, pairOrder, readSpec } = require('../../ops/rating-sheet/sheet.js');

const pack = P.loadPack('quality');
const byId = (id) => pack.criteria.find((c) => c.id === id);

test('pickRun: the run with the most judge splits first, ties in seeded order, skipping a run too long or not blind', () => {
  const runs = [{ run: 'r1', splits: 4, minutes: 30, cue: [] }, { run: 'r2', splits: 9, minutes: 55, cue: [] }, { run: 'r3', splits: 9, minutes: 20, cue: ['Plan: solo'] }, { run: 'r4', splits: 4, minutes: 25, cue: [] }];
  const got = pickRun(runs, { seed: 7, maxMinutes: 40 });
  assert.ok(['r1', 'r4'].includes(got.pick.run));
  assert.deepEqual(got.skipped.map((s) => [s.run, s.why]).sort(), [['r2', 'too long'], ['r3', 'arm cue']]);
  assert.equal(pickRun(runs, { seed: 7, maxMinutes: 40 }).pick.run, got.pick.run, 'the same seed picks the same run');
  // No run fits: the shortest blind one, marked over the limit.
  const none = pickRun([{ run: 'a', splits: 1, minutes: 60, cue: [] }, { run: 'b', splits: 2, minutes: 50, cue: [] }], { seed: 7, maxMinutes: 40 });
  assert.deepEqual([none.pick.run, none.overLimit], ['b', true]);
  assert.throws(() => pickRun([{ run: 'c', splits: 1, minutes: 10, cue: ['x'] }], { seed: 7, maxMinutes: 40 }), /no blind run/);
});

test('pairOrder: the two arms of a task in a seeded order, the same every time', () => {
  const a = pairOrder(['v', 'k'], 20261130, 't4');
  assert.deepEqual(pairOrder(['v', 'k'], 20261130, 't4'), a);
  assert.deepEqual([...a].sort(), ['k', 'v']);
});

test('the answer key is shown only for an item with a criterion that grades against it', () => {
  assert.equal(usesAnswerKey([byId('maint-naming'), byId('test-names')]), false);
  assert.equal(usesAnswerKey([byId('maint-naming'), byId('tm-grounded')]), true);
  assert.equal(usesAnswerKey([byId('mod-pattern-missing')]), true);
  const item = (criteria) => ({ itemId: 'item-21', taskPrompt: 'Do it.', answerKey: '# KEY TEXT', bundle: 'the work', changes: '', criteria });
  assert.doesNotMatch(sheetMarkdown({ pack, items: [item(['maint-naming'])] }), /KEY TEXT/);
  assert.match(sheetMarkdown({ pack, items: [item(['tm-grounded'])] }), /KEY TEXT/);
});

test('a read_file work-log line is refused in the sheet, so the sheet stays blind', () => {
  const it = { itemId: 'item-22', taskPrompt: 'x', bundle: 'done\n- read_file: path=a.js (completed)', changes: '', criteria: [] };
  assert.throws(() => sheetMarkdown({ pack, items: [it] }), /arm cue/);
});

test('the run list adds the three tasks after the first 20 runs, each from a v4 batch A or B', () => {
  const spec = readSpec(path.join(__dirname, '..', '..', 'ops', 'rating-sheet', 'runs-2026-11-30.json'));
  assert.equal(spec.runs.length, 20);
  assert.deepEqual(spec.additions.tasks.map((t) => t.task), ['probe-e2e-explicit-yes', 't4-threat-model-webhooks', 't12-parallel-backlog']);
  for (const t of spec.additions.tasks) assert.ok(['A', 'B'].includes(t.batch) && spec.roots[t.root], t.task);
  assert.equal(spec.additions.maxMinutes, 40);
  // The pack declares no artifact type for the E2E probe, so it waits for the owner's decision instead of adding empty items.
  assert.match(spec.additions.tasks[0].pending, /declares no artifact type/);
  assert.equal(P.declaredArtifacts(pack, { id: 'probe-e2e-explicit-yes', class: 'sop', phase: 'testing', prompt: 'generate tests' }).length, 0);
});
