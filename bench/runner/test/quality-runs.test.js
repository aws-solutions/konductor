// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { judgeScore, runScore, readStudy, summarizeStudy } = require('../../report/quality-runs.js');

const J = ['gpt-5.6-luna', 'amazon-ergo', 'grok-4.7'];
const rec = (judge, arm, task, rep, dim, verdicts = {}) => ({
  judge, armId: arm, taskId: task, replicate: rep, judgeError: null,
  dimensions: { a: { score: dim, judged: 1, absent: 0 }, b: { score: null, judged: 0, absent: 0 } },
  criteria: Object.entries(verdicts).map(([id, verdict]) => ({ id, status: 'judged', verdict })),
});

/** Writes <root>/<step>/<batch>/<task>/<arm>/r<rep>/judgments-quality.json with one record per judge score in `scores`. */
function put(root, step, task, arm, rep, scores, verdicts = [{}, {}, {}]) {
  const dir = path.join(root, step, 'b', task, arm, `r${rep}`);
  fs.mkdirSync(dir, { recursive: true });
  const records = scores.map((s, i) => rec(J[i], arm, task, rep, s, verdicts[i]));
  fs.writeFileSync(path.join(dir, 'judgments-quality.json'), JSON.stringify({ records }));
}

test('judgeScore is the mean of the dimension scores that exist, on 0..100; an error or no dimension gives null', () => {
  assert.equal(judgeScore({ dimensions: { a: { score: 1 }, b: { score: 0.5 }, c: { score: null } } }), 75);
  assert.equal(judgeScore({ dimensions: { a: { score: null } } }), null);
  assert.equal(judgeScore({ judgeError: 'x', dimensions: { a: { score: 1 } } }), null);
  assert.equal(judgeScore({ judgeError: null }), null);
});

test('runScore is the median of three judges and null with fewer than three', () => {
  assert.equal(runScore({ a: 10, b: 50, c: 20 }), 20);
  assert.equal(runScore({ a: 10, b: 50 }), null);
});

test('summarizeStudy pairs by step, task and run number, counts win/loss/tie at 5 points, and leaves unscored runs out', () => {
  const root = mkScratch('qruns-');
  put(root, 'lite', 't-a', 'vanilla', 1, [0.5, 0.5, 0.5]);
  put(root, 'lite', 't-a', 'k', 1, [0.6, 0.6, 0.6]); // +10 win
  put(root, 'lite', 't-b', 'vanilla', 1, [0.5, 0.5, 0.5]);
  put(root, 'lite', 't-b', 'k', 1, [0.4, 0.4, 0.4]); // -10 loss
  put(root, 'std', 't-a', 'vanilla', 1, [0.5, 0.5, 0.5]);
  put(root, 'std', 't-a', 'k', 1, [0.52, 0.52, 0.52]); // +2 tie
  put(root, 'std', 't-c', 'vanilla', 1, [0.5, 0.5, 0.5]);
  put(root, 'std', 't-c', 'k', 1, [0.5, 0.5]); // two judges: left out with its partner
  const runs = readStudy(root);
  assert.equal(runs.length, 8);
  const s = summarizeStudy(runs, { classOf: (t) => (t === 't-a' ? 'x' : 'y') });
  assert.equal(s.base, 'vanilla');
  assert.equal(s.head, 'k');
  assert.equal(s.pairs, 3);
  assert.deepEqual([s.wins, s.losses, s.ties], [1, 1, 1]);
  assert.equal(s.leftOut.length, 2, 'the two-judge run and its partner');
  assert.ok(Math.abs(s.baseMean - 50) < 1e-9);
  assert.ok(Math.abs(s.headMean - (60 + 40 + 52) / 3) < 1e-9);
  assert.equal(s.byClass.x.pairs, 2);
  assert.ok(Math.abs(s.byClass.x.gap - 6) < 1e-9);
  assert.equal(s.byClass.y.pairs, 1);
});

test('a study judged on two pack revisions (a redo, D-441) says how many runs sit on each', () => {
  const root = mkScratch('qruns-');
  put(root, 'lite', 't-a', 'vanilla', 1, [0.5, 0.5, 0.5]);
  put(root, 'lite', 't-a', 'k', 1, [0.6, 0.6, 0.6]);
  const dir = path.join(root, 'lite', 'b', 't-a', 'k', 'r1', 'judgments-quality.json');
  const q = JSON.parse(fs.readFileSync(dir, 'utf8'));
  fs.writeFileSync(dir, JSON.stringify({ records: q.records.map((r) => ({ ...r, packRevision: 'new' })) }));
  const s = summarizeStudy(readStudy(root), { classOf: () => 'x' });
  assert.deepEqual(s.byPackRevision, { new: 1, unknown: 1 });
});

test('summarizeStudy agreement counts only points all three judges graded, and direction follows the 5-point class', () => {
  const root = mkScratch('qruns-');
  const v = (x, y, z) => [{ p1: x, p2: x }, { p1: y, p2: x }, { p1: z, p2: 'fail' }];
  put(root, 'lite', 't-a', 'vanilla', 1, [0.5, 0.5, 0.5], v('pass', 'pass', 'pass'));
  put(root, 'lite', 't-a', 'k', 1, [0.9, 0.9, 0.5]);
  const s = summarizeStudy(readStudy(root), { classOf: () => 'x' });
  assert.equal(s.agreement.points, 2);
  assert.equal(s.agreement.all3, 1, 'p1 all pass; p2 pass, pass, fail');
  assert.equal(s.agreement.pairwise['gpt-5.6-luna~amazon-ergo'], 2);
  assert.equal(s.agreement.pairwise['amazon-ergo~grok-4.7'], 1);
  assert.deepEqual(s.direction, { 'gpt-5.6-luna': 1, 'amazon-ergo': 1, 'grok-4.7': 0 });
  assert.deepEqual(s.judgeGap['gpt-5.6-luna'], 40);
});
