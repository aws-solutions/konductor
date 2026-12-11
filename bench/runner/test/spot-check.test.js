// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { readStudy, summarizeStudy } = require('../../report/quality-runs.js');
const { pickPairs, panelMark, buildSpotCheck, parseSheet, scoreSpotCheck } = require('../../ops/rating-sheet/spot-check.js');

const J = ['gpt-5.6-luna', 'amazon-ergo', 'grok-4.7'];
const CLASS = { t1: 'hard', t2: 'hard', t3: 'design', t4: 'review' };

/** One run folder with a judgments file (all three judges give `score` and mark point p1 `mark`), a prompt and a result. */
function put(root, task, arm, rep, score, mark = 'pass', graded = true) {
  const dir = path.join(root, 'lite', 'b', task, arm, `r${rep}`);
  fs.mkdirSync(path.join(dir, arm, task, '1'), { recursive: true });
  const records = J.map((judge) => ({ judge, armId: arm, taskId: task, replicate: rep, judgeError: null, dimensions: { a: { score } }, criteria: graded ? [{ id: 'p1', status: 'judged', verdict: mark }] : [{ id: 'p1', status: 'absent', verdict: 'fail' }] }));
  fs.writeFileSync(path.join(dir, 'judgments-quality.json'), JSON.stringify({ records }));
  fs.writeFileSync(path.join(dir, arm, task, '1', 'prompt.txt'), `Please do ${task}. ${'x'.repeat(50)}`);
  fs.writeFileSync(path.join(dir, arm, task, '1', 'result.json'), JSON.stringify({ finalText: `${arm === 'k' ? 'Orchestration: auto (default)\n' : ''}answer of ${task} ${'y'.repeat(2000)}` }));
}

function study(gaps) {
  const root = mkScratch('spot-');
  Object.entries(gaps).forEach(([task, gap]) => { put(root, task, 'vanilla', 1, 0.5); put(root, task, 'k', 1, 0.5 + gap / 100, gap > 0 ? 'pass' : 'fail'); });
  const s = summarizeStudy(readStudy(root), { classOf: (t) => CLASS[t] });
  return { root, s };
}

test('pickPairs takes the largest absolute gaps first, then fills so every class shows, and is the same for the same seed', () => {
  const { s } = study({ t1: 30, t2: 1, t3: 2, t4: -20 });
  const a = pickPairs(s.pairList, (t) => CLASS[t], { n: 3, top: 2, seed: 7 });
  assert.deepEqual(a.map((p) => p.task).sort(), ['t1', 't3', 't4']);
  assert.ok(a.slice(0, 2).every((p) => ['t1', 't4'].includes(p.task)), 'the two largest gaps lead');
  assert.deepEqual(pickPairs(s.pairList, (t) => CLASS[t], { n: 3, top: 2, seed: 7 }).map((p) => p.task), a.map((p) => p.task));
});

test('buildSpotCheck leaves out pairs where no point was graded for either answer, even when their gap is the largest', () => {
  const { root, s } = study({ t1: 10, t2: 5 });
  put(root, 't4', 'vanilla', 1, 0, 'pass', false);
  put(root, 't4', 'k', 1, 0.9, 'pass', false); // a big gap, but nothing graded
  const all = summarizeStudy(readStudy(root), { classOf: (t) => CLASS[t] });
  assert.equal(all.pairs, 3);
  const { key } = buildSpotCheck({ root, summary: all, classOf: (t) => CLASS[t], n: 3, top: 1, seed: 1 });
  assert.deepEqual(key.items.map((i) => i.task).sort(), ['t1', 't2']);
  assert.equal(s.pairs, 2);
});

test('parseSheet reads the ticks of the Better line only, not a checkbox inside an answer excerpt', () => {
  const sheet = '## Item 1\n\n> - [x] A done item\n> - [x] B done item\n\nBetter: [ ] A  [ ] B  [ ] about the same\n\nScore A (0-100): ____   Score B (0-100): ____\n\n## Item 2\n\nBetter: [ ] A  [x] B  [ ] about the same\n\nScore A (0-100): 40   Score B (0-100): 70\n';
  assert.deepEqual(parseSheet(sheet), [{ n: 1, better: null, scoreA: null, scoreB: null }, { n: 2, better: 'B', scoreA: 40, scoreB: 70 }]);
});

test('panelMark is the mark most judges gave, split when all differ', () => {
  assert.equal(panelMark({ a: 'pass', b: 'pass', c: 'fail' }), 'pass');
  assert.equal(panelMark({ a: 'pass', b: 'partial', c: 'fail' }), 'split');
});

test('buildSpotCheck hides the arm in the sheet, keeps A/B in the key, and the filled sheet scores against the judges', () => {
  const { root, s } = study({ t1: 30, t3: -20 });
  const { md, key } = buildSpotCheck({ root, summary: s, classOf: (t) => CLASS[t], n: 2, top: 2, seed: 3, excerpt: 40, requestChars: 30 });
  assert.equal(key.items.length, 2);
  assert.ok(!md.includes('vanilla'), 'no arm name in the sheet');
  assert.ok(!md.includes('Orchestration:'), 'the orchestrator banner line gives the arm away and is cut');
  assert.match(md, /## Item 1\b/);
  assert.match(md, /Better: \[ \] A  \[ \] B  \[ \] about the same/);
  assert.match(md, /answer of /);
  const k1 = key.items[0];
  assert.deepEqual([k1.A, k1.B].sort(), ['k', 'vanilla']);
  // The owner picks the konductor answer in item 1 and the plain one in item 2 (the panel's direction), with scores.
  let filled = md;
  const letterOf = (it, arm) => (it.A === arm ? 'A' : 'B');
  const panelArm = (it) => (it.task === 't1' ? 'k' : 'vanilla');
  key.items.forEach((it, i) => {
    const other = panelArm(it) === 'k' ? 'vanilla' : 'k';
    const chosen = letterOf(it, i === 0 ? panelArm(it) : other);
    filled = filled.replace(new RegExp(`(## Item ${i + 1}\\b[\\s\\S]*?Better: )\\[ \\] A  \\[ \\] B`), `$1[${chosen === 'A' ? 'x' : ' '}] A  [${chosen === 'B' ? 'x' : ' '}] B`);
    filled = filled.replace(new RegExp(`(## Item ${i + 1}\\b[\\s\\S]*?Score A \\(0-100\\): )_*`), '$160');
  });
  const ratings = parseSheet(filled);
  assert.equal(ratings.length, 2);
  assert.equal(ratings[0].better, letterOf(key.items[0], panelArm(key.items[0])));
  assert.equal(ratings[0].scoreA, 60);
  assert.equal(ratings[0].scoreB, null);
  const r = scoreSpotCheck(ratings, key);
  assert.equal(r.rated, 2);
  assert.equal(r.panel.agree, 1);
  assert.equal(r.byJudge['amazon-ergo'].agree, 1);
});
