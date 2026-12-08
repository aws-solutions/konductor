// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write, makeBench, makeRun } = require('./helpers.js');
const { addTask } = require('./helpers.js');
const { buildOverlay, stubScore } = require('../../report/dry-judge.js');
const { loadRuns } = require('../../report/load.js');
const { loadTasks } = require('../lib/tasks.js');
const { generateRunReport } = require('../../report/generate.js');

// A study folder as run-rerun-v5.sh makes it: <step>/<batch>/<task>/<arm>/rN (the run folder), with rN.done beside it.
function makeStudy(root, bench) {
  const study = path.join(root, 'study');
  for (const [arm, rep] of [['vanilla', 1], ['konductor-7pr', 1], ['vanilla', 2]]) {
    const u = path.join(study, 'lite', 'b1', 't1', arm, `r${rep}`);
    makeRun(u, bench, [{ arm, task: 't1', rep }]);
    write(`${u}.done`, '');
  }
  return study;
}

test('stubScore is the same for the same run and judge, and stays in 0..1', () => {
  assert.equal(stubScore('stub-a', 'vanilla', 't1', 1), stubScore('stub-a', 'vanilla', 't1', 1));
  assert.notEqual(stubScore('stub-a', 'vanilla', 't1', 1), stubScore('stub-b', 'vanilla', 't1', 1));
  for (const j of ['stub-a', 'stub-b', 'stub-c']) { const s = stubScore(j, 'k', 't', 3); assert.ok(s >= 0 && s <= 1); }
});

test('buildOverlay writes stub judgments beside symlinks of the study runs and never into the study', () => {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  const study = makeStudy(root, bench);
  const out = path.join(root, 'out');
  const dirs = buildOverlay({ study, out, hasRubric: () => true });
  assert.equal(dirs.length, 3);
  const u = path.join(out, 'runs', 'lite', 'b1', 't1', 'vanilla', 'r1');
  const j = JSON.parse(fs.readFileSync(path.join(u, 'judgments.json'), 'utf8'));
  assert.deepEqual(j.judges, ['stub-judge-1', 'stub-judge-2', 'stub-judge-3']);
  assert.equal(j.rubric.length, 3);
  assert.ok(j.rubric.every((r) => r.armId === 'vanilla' && r.taskId === 't1' && r.replicate === 1 && r.score >= 0 && r.score <= 1));
  assert.ok(fs.lstatSync(path.join(u, 'vanilla', 't1', '1', 'result.json')).isSymbolicLink(), 'a run folder holds links into the study');
  assert.ok(!fs.existsSync(path.join(study, 'lite', 'b1', 't1', 'vanilla', 'r1', 'judgments.json')), 'the study is not written');
  assert.match(fs.readFileSync(path.join(out, 'STUB-JUDGE-SCORES.txt'), 'utf8'), /not real judgments/);
});

test('buildOverlay refuses an output folder inside the study', () => {
  const root = tmp();
  const study = makeStudy(root, makeBench(path.join(root, 'bench')));
  assert.throws(() => buildOverlay({ study, out: path.join(study, 'dry'), hasRubric: () => true }), /inside the study/);
});

test('three unpaired cells (each arm missing one, and a task only vanilla ran) are listed, sorted, and leave the pairs alone', () => {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  addTask(bench, 't2', 'simple');
  const study = path.join(root, 'study');
  const runs = [['vanilla', 't1', 1], ['konductor-7pr', 't1', 1], ['vanilla', 't1', 2], ['konductor-7pr', 't1', 3], ['vanilla', 't2', 1]];
  for (const [arm, task, rep] of runs) {
    const u = path.join(study, 'lite', task === 't1' ? 'b1' : 'b2', task, arm, `r${rep}`);
    makeRun(u, bench, [{ arm, task, rep }]);
    write(`${u}.done`, '');
  }
  const out = path.join(root, 'out');
  const dirs = buildOverlay({ study, out, hasRubric: () => true });
  const res = generateRunReport({ run: loadRuns(dirs), tasks: loadTasks(bench), baseline: 'vanilla', out: path.join(out, 'report'), format: 'md', defaultDir: out, completePairs: true });
  const md = fs.readFileSync(res.written.find((w) => w.endsWith('report.md')), 'utf8');
  const un = res.json.completePairs.unpaired.map((u) => `${u.task} ${u.rep} have=${u.have} missing=${u.missing}`);
  assert.deepEqual(un, ['t1 r2 have=vanilla missing=konductor-7pr', 't1 r3 have=konductor-7pr missing=vanilla', 't2 r1 have=vanilla missing=konductor-7pr']);
  assert.equal(res.json.completePairs.pairs.length, 1);
  assert.match(md, /\| t1 \| b1 \| r2 \| vanilla \| konductor-7pr \|\n\| t1 \| b1 \| r3 \| konductor-7pr \| vanilla \|\n\| t2 \| b2 \| r1 \| vanilla \| konductor-7pr \|/);
  assert.match(md, /1 pair\(s\) scored; 3 unpaired cell\(s\) left out/);
  assert.ok(res.json.scores.rows.every((r) => r.n <= 1), 'only the one pair is scored');
});

test('the overlay renders through the report with --complete-pairs: pairs table, unpaired list', () => {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  const study = makeStudy(root, bench);
  const out = path.join(root, 'out');
  const dirs = buildOverlay({ study, out, hasRubric: (id) => id === 't1' });
  const res = generateRunReport({ run: loadRuns(dirs), tasks: loadTasks(bench), baseline: 'vanilla', out: path.join(out, 'report'), format: 'md', defaultDir: out, completePairs: true });
  const md = fs.readFileSync(res.written.find((w) => w.endsWith('report.md')), 'utf8');
  assert.match(md, /## Complete pairs/);
  assert.match(md, /### Unpaired tasks\n\n\| task \| batch \| replicate \| finished by \| missing \|\n\|---\|---\|---\|---\|---\|\n\| t1 \| b1 \| r2 \| vanilla \| konductor-7pr \|/);
  assert.equal(res.json.completePairs.pairs.length, 1);
});
