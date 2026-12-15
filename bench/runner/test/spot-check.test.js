// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { readStudy, summarizeStudy } = require('../../report/quality-runs.js');
const { pickPairs, panelMark, buildSpotCheck, buildBlindSheet, parseSheet, scoreSpotCheck } = require('../../ops/rating-sheet/spot-check.js');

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

test('buildBlindSheet keeps the key\'s pairs and A/B, shows the point text and full answers, and no judge, mark or score', () => {
  const { root, s } = study({ t1: 30, t3: -20 });
  const { key } = buildSpotCheck({ root, summary: s, classOf: (t) => CLASS[t], n: 2, top: 2, seed: 3, excerpt: 40 });
  // A full answer's protocol line names the arm: the judges' blinding takes it out.
  const t3k = path.join(root, 'lite', 'b', 't3', 'k', 'r1', 'k', 't3', '1', 'result.json');
  fs.writeFileSync(t3k, JSON.stringify({ finalText: 'Done. Then `k-developer` reviewed the three files.\n\nReview gate: ran k-developer\n\nanswer of t3' }));
  const { md, key: blindKey } = buildBlindSheet({ root, summary: s, key, pointText: { p1: 'Does the answer name every changed file?' } });
  assert.ok(!md.includes('Review gate') && !md.includes('k-developer') && !md.includes('reviewed the three'), 'protocol line and review talk stripped');
  assert.match(md, /> Done\./);
  for (const j of J) assert.ok(!md.includes(j), `no judge name ${j}`);
  assert.ok(!/\| (pass|partial|fail|split) \|/.test(md), 'no per-point marks');
  assert.ok(!/Score [AB] \(0-100\)/.test(md) && !/\b\d+\.\d+\b/.test(md), 'no scores');
  assert.ok(!md.includes('vanilla') && !md.includes('Orchestration:'), 'no arm cue');
  assert.match(md, /Does the answer name every changed file\?/);
  const full = `answer of t1 ${'y'.repeat(2000)}`;
  assert.equal(md.split(full).length - 1, 2, 'both answers of the t1 item in full');
  assert.deepEqual(blindKey.items.map((i) => [i.n, i.task, i.A, i.B]), key.items.map((i) => [i.n, i.task, i.A, i.B]), 'same pairs, order and A/B as the key');
  assert.deepEqual(blindKey.items[0].points.p1.A, Object.fromEntries(J.map((j) => [j, key.items[0].A === 'k' ? (key.items[0].task === 't1' ? 'pass' : 'fail') : 'pass'])));
});

test('the command line takes --n, --top and --seed: a small random sample, the same for the same seed (row 63 spot-check)', () => {
  const { spawnSync } = require('node:child_process');
  const { root } = study({ t1: 30, t2: 1, t3: 2, t4: -20 });
  const out = mkScratch('spot-out-');
  const run = (name, ...flags) => spawnSync(process.execPath, [path.join(__dirname, '../../ops/rating-sheet/sheet.js'), '--spot-check', root, path.join(out, `${name}.md`), path.join(out, `${name}.json`), ...flags], { encoding: 'utf8' });
  const itemsOf = (name) => JSON.parse(fs.readFileSync(path.join(out, `${name}.json`), 'utf8')).items.map((i) => `${i.task}/${i.rep}`).sort();
  for (const name of ['a', 'b']) { const r = run(name, '--n', '3', '--top', '0', '--seed', '9'); assert.equal(r.status, 0, r.stderr); }
  assert.equal(itemsOf('a').length, 3);
  assert.deepEqual(itemsOf('a'), itemsOf('b'));
  assert.match(run('c', '--n', '3', '--bogus', '1').stderr, /unknown option --bogus/);
  assert.match(run('d', '--n', 'x').stderr, /--n needs a whole number of 1 or more/);
  assert.equal(fs.existsSync(path.join(out, 'c.md')) || fs.existsSync(path.join(out, 'd.md')), false);
});

test('a filled blind sheet scores overall, per judge and per point, and lists the items that disagree with the panel', () => {
  const { root, s } = study({ t1: 30, t3: -20 });
  const { key } = buildSpotCheck({ root, summary: s, classOf: (t) => CLASS[t], n: 2, top: 2, seed: 3 });
  const { md, key: blindKey } = buildBlindSheet({ root, summary: s, key, pointText: { p1: 'Point one' } });
  // Item 1: the reviewer picks the panel's better answer and marks p1 pass for both. Item 2: picks the other answer.
  let filled = md;
  blindKey.items.forEach((it, i) => {
    const panelArm = it.task === 't1' ? 'k' : 'vanilla';
    const pick = (i === 0) === (it.A === panelArm) ? 'A' : 'B';
    filled = filled.replace(new RegExp(`(## Item ${i + 1}\\b[\\s\\S]*?Better: )\\[ \\] A  \\[ \\] B`), `$1[${pick === 'A' ? 'x' : ' '}] A  [${pick === 'B' ? 'x' : ' '}] B`);
    filled = filled.replace(new RegExp(`(## Item ${i + 1}\\b[\\s\\S]*?Point p1 .*?A: )\\[ \\] pass(.*?B: )\\[ \\] pass`), '$1[x] pass$2[x] pass');
  });
  const ratings = parseSheet(filled);
  assert.deepEqual(ratings[0].points, { p1: { A: 'pass', B: 'pass' } });
  const r = scoreSpotCheck(ratings, blindKey);
  assert.equal(r.panel.agree, 1);
  assert.deepEqual(r.disagree, [2]);
  assert.equal(r.byJudge['grok-4.7'].agree, 1);
  // Each item has one point pass in the konductor answer only when konductor won (t1); vanilla always passes.
  assert.equal(r.points.panel.n, 4);
  assert.equal(r.points.panel.agree, 3);
  assert.equal(r.points.byJudge['amazon-ergo'].agree, 3);
  assert.deepEqual(r.points.byPoint.p1, { agree: 3, n: 4 });
});
