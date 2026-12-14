// SPDX-License-Identifier: Apache-2.0
// The two-rep combine (scripts/bench/lib/reps.js, `report --runs a,b`): per task the reps are averaged first, a task
// counts only when every rep counts it, the label and verdict come from labels.js on the combined readings, and the
// judge agreement is the Pearson r and the same-sign count of two seats' per-task gaps. No model, AWS or network call.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const reps = require('../../../scripts/bench/lib/reps');
const { LABELS, VERDICTS } = require('../../../scripts/bench/lib/labels');

const row = (task_id, gap, counted = true) => ({ batch: 'b1', task_id, counted, gap: counted ? gap : null });
const reading = (rows) => ({ per_task: rows });

test('combineReading averages the reps per task and counts a task only when every rep counts it', () => {
  const combined = reps.combineReading([
    reading([row('t1', 1), row('t2', 0), row('t3', 2), row('t4', 1, false)]),
    reading([row('t1', 0), row('t2', 1), row('t3', 0), row('t4', 1)]),
  ]);
  assert.equal(combined.reps, 2);
  assert.equal(combined.tasks, 4);
  assert.equal(combined.tasks_counted, 3);
  assert.deepEqual(combined.per_task.map((r) => [r.task_id, r.gap]), [['t1', 0.5], ['t2', 0.5], ['t3', 1]]);
  assert.equal(combined.mean_gap, 0.6667);
  assert.equal(combined.t_interval.length, 2);
  assert.ok(combined.t_interval_exact[0] < combined.mean_gap && combined.t_interval_exact[1] > combined.mean_gap);
  assert.deepEqual(combined.not_counted, [{ batch: 'b1', task_id: 't4', counted_in: 1 }]);
});

test('combineReading of no reading or one counted task has no interval', () => {
  assert.equal(reps.combineReading([null, reading([row('t1', 1)])]), null);
  const one = reps.combineReading([reading([row('t1', 1)]), reading([row('t1', 3)])]);
  assert.equal(one.tasks_counted, 1);
  assert.equal(one.mean_gap, 2);
  assert.equal(one.t_interval, null);
});

test('pearson is null under 2 points or with no spread', () => {
  assert.equal(reps.pearson([1], [2]), null);
  assert.equal(reps.pearson([1, 1, 1], [1, 2, 3]), null);
  assert.equal(reps.pearson([1, 2, 3], [2, 4, 6]), 1);
  assert.equal(reps.pearson([1, 2, 3], [3, 2, 1]), -1);
});

test('seatAgreement averages each seat over the reps, then pairs the seats per task', () => {
  // Per rep: task -> seat -> gap.
  const rep1 = new Map([['b1\u0000t1', new Map([['luna', 1], ['grok', 1]])], ['b1\u0000t2', new Map([['luna', -1], ['grok', 1]])], ['b1\u0000t3', new Map([['luna', 2], ['grok', 0]])]]);
  const rep2 = new Map([['b1\u0000t1', new Map([['luna', 1], ['grok', 0]])], ['b1\u0000t2', new Map([['luna', -1], ['grok', 1]])], ['b1\u0000t3', new Map([['luna', 0], ['grok', 0]])]]);
  const out = reps.seatAgreement([rep1, rep2], ['b1\u0000t1', 'b1\u0000t2', 'b1\u0000t3']);
  assert.deepEqual(out.seats, ['grok', 'luna']);
  assert.deepEqual(out.seat_means, { grok: 0.5, luna: 0.3333 });
  assert.equal(out.pairs.length, 1);
  const [pair] = out.pairs;
  assert.deepEqual([pair.a, pair.b, pair.tasks], ['grok', 'luna', 3]);
  // grok gaps 0.5, 1, 0; luna 1, -1, 1: signs agree on t1 only.
  assert.equal(pair.same_sign, 1);
  assert.equal(typeof pair.r, 'number');
});

test('seatGaps reads with minus without per counted task and seat from the judge jobs', () => {
  const jobs = [];
  const scores = { luna: { with: 4, without: 3 }, grok: { with: 2, without: 4 } };
  for (const seat of Object.keys(scores))
    for (const arm of ['with', 'without'])
      jobs.push({ state: 'done', batch: 'b1', task: { id: 't1' }, seat, arm, file: `${seat}-${arm}`, score: scores[seat][arm] });
  jobs.push({ state: 'done', batch: 'b1', task: { id: 't9' }, seat: 'luna', arm: 'with', file: 'x', score: 5 });
  const readRecord = (job) => ({ status: 'valid', seat: job.seat, arm: job.arm, score: job.score });
  const gaps = reps.seatGaps(jobs, reading([row('t1', 0.5), row('t9', 1, false)]), { readRecord });
  assert.deepEqual([...gaps.keys()], ['b1\u0000t1']);
  assert.deepEqual(Object.fromEntries(gaps.get('b1\u0000t1')), { luna: 1, grok: -2 });
});

test('combineSkill labels and suggests a verdict from the combined readings with the bench rules', () => {
  const up = (n, base) => reading(Array.from({ length: n }, (_, i) => row(`t${i}`, base + (i % 3) * 0.1)));
  const read = (A, B, bWaiting = []) => ({ summary: { skill: 's', A, B }, outcomeJobs: [], itemsJobs: [], bWaiting });
  const helps = reps.combineSkill('s', [read(up(12, 0.4), up(12, 0.1)), read(up(12, 0.5), up(12, 0.1))], { readRecord: () => null });
  assert.equal(helps.label, LABELS.helps);
  // Too few tasks counted on both reps together (12 of every 16) is NO DATA, as in the per-run report.
  const thin = reading([...Array.from({ length: 6 }, (_, i) => row(`t${i}`, 0.5 + (i % 3) * 0.1)), ...Array.from({ length: 10 }, (_, i) => row(`u${i}`, 0, false))]);
  const few = reps.combineSkill('s', [read(thin, thin), read(thin, thin)], { readRecord: () => null });
  assert.equal(few.label, LABELS.noData);
  assert.match(few.why, /6 of 16 tasks/);
  assert.equal(helps.verdict, VERDICTS.keep);
  const flat = (n) => reading(Array.from({ length: n }, (_, i) => row(`t${i}`, i % 2 ? 0.3 : -0.3)));
  const stale = reps.combineSkill('s', [read(flat(12), null, ['c1']), read(flat(12), null, ['c1'])], { readRecord: () => null });
  assert.equal(stale.label, LABELS.noData);
  assert.match(stale.why, /refreshed baseline in batch c1/);
  assert.equal(stale.verdict, VERDICTS.noData);
});

test('report --runs: two or more distinct run ids, never with --run, and an option of report only (exit 64)', () => {
  const bench = require('../../../scripts/bench/bench');
  const io = { errors: '', out: () => {}, err: (text) => { io.errors += text; } };
  const code = (argv) => { io.errors = ''; return bench.main(argv, io); };
  assert.equal(code(['report', '--skills', 'a', '--runs', 'r1']), bench.EX_USAGE);
  assert.match(io.errors, /--runs needs two or more run ids/);
  assert.equal(code(['report', '--skills', 'a', '--runs', 'r1,r1']), bench.EX_USAGE);
  assert.match(io.errors, /--runs names run r1 twice/);
  assert.equal(code(['report', '--skills', 'a', '--runs', 'r1,r2', '--run', 'r1']), bench.EX_USAGE);
  assert.match(io.errors, /--runs and --run/);
  assert.equal(code(['plan', '--skills', 'a', '--runs', 'r1,r2']), bench.EX_USAGE);
  assert.match(io.errors, /--runs is an option of report/);
  assert.match(bench.USAGE, /report --skills a,b --runs <id,id>/);
});

test('combineReps publishes labels only when every rep passed its controls, and renders one table', () => {
  const A = reading(Array.from({ length: 12 }, (_, i) => row(`t${i}`, 0.5 + (i % 3) * 0.1)));
  const runOf = (runId, status) => ({
    runId,
    report: { controls_status: status, controls: [] },
    reads: { s: { summary: { skill: 's', A, B: A }, outcomeJobs: [], itemsJobs: [], bWaiting: [] } },
  });
  const ok = reps.combineReps([runOf('r1', 'PASS'), runOf('r2', 'PASS')], { readRecord: () => null });
  assert.deepEqual(ok.runs, ['r1', 'r2']);
  assert.equal(ok.labels_published, true);
  const md = reps.renderRepsMarkdown(ok);
  assert.match(md, /\| s \| A \| \+0\.60 \[/);
  assert.match(md, /Runs: r1, r2/);
  const bad = reps.combineReps([runOf('r1', 'PASS'), runOf('r2', 'FAIL')], { readRecord: () => null });
  assert.equal(bad.labels_published, false);
  assert.match(reps.renderRepsMarkdown(bad), /withheld \(controls: r2 FAIL\)/);
});
