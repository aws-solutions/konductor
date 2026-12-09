// SPDX-License-Identifier: Apache-2.0
'use strict';

// ops/prompt-fixes/ctxtest.js: the context-fix test's plan and the read counter of its report (the paid path is in test-run-ctx-test.sh).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { cells, forecast, readsOf, lastRunCap, armLines, check, spec, baseline, freeze, report, extraTasksOf } = require('../../ops/prompt-fixes/ctxtest.js');

// D-383: the #433 retest's cap was 80 x 2.3 = 184, and it stopped 4 runs short, because a run starts only while the credits left
// cover the run floor (16.5). The cap that lets the last run start is the 79 runs before it at their price plus that floor.
test('lastRunCap: the runs before the last at their price (mean x factor, at least earlyStopFloor) plus the larger of limit and floor', () => {
  const r = lastRunCap(require('../../packs/konductor/suites/skillpr-433-retest.manifest.json'));
  assert.deepEqual(r, { cap: 198.2, runs: 80, floor: 16.5 });
  const m = { cap: 40, runLimit: 10, runFloor: 5, forecastFactor: 1.2, cells: [{ arm: 'a', task: 't', runs: 3, mean: 5 }, { arm: 'b', task: 't', runs: 1, mean: 1 }] };
  assert.deepEqual(lastRunCap(m), { cap: 28, runs: 4, floor: 10 });
  assert.deepEqual(lastRunCap({ ...m, earlyStopFloor: 2.3 }), { cap: 28, runs: 4, floor: 10 });
  assert.deepEqual(lastRunCap({ ...m, cells: [{ arm: 'b', task: 't', runs: 3, mean: 1 }], earlyStopFloor: 2.3 }), { cap: 14.6, runs: 3, floor: 10 });
});

test('the context-fixes manifest: 43 runs in Fable\'s order, about 1,410 credits at the v5q means, cap 1,600 and hard limit 80', () => {
  const m = require('../../packs/konductor/suites/context-fixes.manifest.json');
  const c = cells(m);
  assert.equal(c.length, 43);
  assert.deepEqual(c[0], ['t6-req-data-export', 'ctx-s1b', 1]);
  assert.deepEqual(c[8], ['t6-req-data-export', 'konductor-adaptive-v5q', 1]);
  assert.deepEqual(c[42], ['t12-parallel-backlog', 'ctx-s125', 6]);
  assert.equal(forecast(m).expected, 1409.4);
  assert.equal(m.cap, 1600);
  assert.equal(m.runLimit, 80);
  assert.ok(m.cap <= 1600, 'the owner approved 1,600 credits');
});

// S3 is out of this test (Fable, 2026-12-02): the pass 9 skills server cannot read a moved references/ file through get_skill, so no arm may
// carry one. Checked on each draft commit this clone has.
test('no arm of the context-fix test carries a references/ file (S3 is out until an arm uses a server that reads them)', () => {
  const m = require('../../packs/konductor/suites/context-fixes.manifest.json');
  const repo = path.resolve(__dirname, '../../..');
  assert.deepEqual(m.arms.map((a) => a.name), ['ctx-s1b', 'ctx-s125']);
  for (const a of m.arms) {
    assert.ok(!/S3/.test(a.fixes), a.name);
    const d = spawnSync('git', ['-C', repo, 'diff', '--name-only', 'cec646c56463d75c9125b723da6eb5a32a530a7c', a.draft, '--', 'skills'], { encoding: 'utf8' });
    if (d.status !== 0) continue;
    assert.ok(!d.stdout.includes('/references/'), `${a.name} changes ${d.stdout.trim()}`);
  }
});

test('readsOf: read_file paths and the files named after cat, sed -n, head, tail and wc -l, by base name', () => {
  assert.deepEqual(readsOf({ toolName: 'read_file', args: { path: '/w/docs/a.md', limit: 10 } }), ['a.md']);
  assert.deepEqual(readsOf({ toolName: 'execute_bash', args: { command: 'cd /w && cat README.md; head -40 docs/b.csv | x; wc -l data/c.csv; sed -n 1,20p docs/d.md' } }), ['README.md', 'b.csv', 'c.csv', 'd.md']);
  assert.deepEqual(readsOf({ toolName: 'execute_bash', args: { command: 'for f in docs/*.md; do cat $f; done' } }), [], 'a variable is not a file name');
  assert.deepEqual(readsOf({ toolName: 'fs_write', args: { path: '/w/x.md' } }), []);
});

// D-371: most #427 t8 runs read their logs and code inside a python3 heredoc, or with grep.
test('readsOf: files a python3 or node program opens for reading, and grep and awk file arguments', () => {
  const sh = (command) => readsOf({ toolName: 'execute_bash', args: { command } });
  assert.deepEqual(sh("cd /r/work && python3 - <<'E'\nlog='logs/retry.log'\nprint(open(log).read())\nsrc=open('src/client.js','r').read()\nopen('out.txt','w').write(src)\nE"), ['retry.log', 'client.js']);
  assert.deepEqual(sh("python3 -c \"from pathlib import Path; print(Path('docs/a.md').read_text())\""), ['a.md']);
  assert.deepEqual(sh("node -e \"console.log(require('fs').readFileSync('src/b.js','utf8'))\""), ['b.js']);
  assert.deepEqual(sh("grep -n 'retry' src/client.js logs/x.log | head -5; grep -rn TODO src/"), ['client.js', 'x.log', 'src']);
  assert.deepEqual(sh("grep -e foo -n a.txt; awk -F, '{print $2}' data/c.csv"), ['a.txt', 'c.csv']);
  assert.deepEqual(sh('ls src | grep js'), [], 'grep on a pipe reads no file');
});

// A live plan (S3 against main): arms are built from a konductor commit (`base`) with skills overlaid from another (`overlayRef`), and the
// base arm A is run live, so no frozen pass 9 folder and no stored v5q run is read.
const liveArms = [
  { name: 'a', base: 'b'.repeat(40) },
  { name: 'b', base: 'b'.repeat(40), overlayRef: 'c'.repeat(40), overlay: ['code-review', 'user-story-writing'] },
];
const livePlan = { live: true, base: { arm: 'a' }, arms: liveArms, cells: [{ task: 't', arm: 'a', runs: 1, mean: 1 }] };

test('armLines: a pass 9 arm keeps its three fields, a live arm adds its base, overlay commit and skills', () => {
  const old = { arms: [{ name: 'ctx-s1b', with: 'v5q', draft: 'd'.repeat(40) }] };
  assert.deepEqual(armLines(old), [`ctx-s1b v5q ${'d'.repeat(40)} - - -`]);
  assert.deepEqual(armLines(livePlan), [`a - ${'b'.repeat(40)} ${'b'.repeat(40)} - -`, `b - ${'c'.repeat(40)} ${'b'.repeat(40)} ${'c'.repeat(40)} code-review,user-story-writing`]);
});

test('a live plan: spec, check and baseline read its own arms and never the pass 9 folder', () => {
  const ct = mkScratch('mate-ctx-live-');
  for (const a of liveArms) {
    const dir = path.join(ct, 'tree', a.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'f.txt'), a.name);
    freeze(path.join(ct, 'arms'), a.name, `${a.name}=dir:${dir}`, 'h', 'bench', a.base, a.overlayRef ?? a.base);
  }
  const none = path.join(ct, 'no-pass9');
  assert.equal(check(ct, none, livePlan), '');
  assert.equal(spec(ct, none, 'a', livePlan), `a=dir:${path.join(ct, 'tree', 'a')}`);
  assert.equal(baseline(ct, livePlan), '', 'no stored run to keep valid');
  fs.writeFileSync(path.join(ct, 'tree', 'b', 'f.txt'), 'changed');
  assert.match(check(ct, none, livePlan), /arm b .*changed after it was frozen/);
  assert.match(check(ct, none, { ...livePlan, arms: [{ ...liveArms[0] }, { ...liveArms[1], overlayRef: 'd'.repeat(40) }] }), /arm b .*(changed|built from)/);
});

test('the s3-skill-refs plan: base arm A runs live, B and its repeat share one overlay, 5 task cells, cap 1,675', () => {
  const m = require('../../packs/konductor/suites/s3-skill-refs.manifest.json');
  assert.equal(m.live, true);
  assert.ok(m.arms.some((a) => a.name === m.base.arm && !a.overlay));
  const b = m.arms.filter((a) => a.overlay);
  assert.equal(b.length, 2);
  assert.deepEqual(b[0].overlay, b[1].overlay);
  assert.equal(b[0].overlayRef, b[1].overlayRef);
  assert.deepEqual(b[0].overlay, ['code-review', 'delegation-protocol', 'user-story-writing']);
  const tasks = (arm) => m.cells.filter((c) => c.arm === arm).map((c) => c.task);
  assert.equal(new Set(tasks(m.base.arm)).size, 5);
  assert.deepEqual(tasks(b[0].name), tasks(m.base.arm), 'B on every task A runs');
  assert.ok(m.cells.every((c) => c.runs >= 3), 'the method needs 3 runs a cell');
  assert.ok(m.cap <= 1675);
});

test('the s3-skill-refs-cc pilot: the same live arms on Claude Code, 6 runs priced in USD, cap USD 22, no run limit above 8', () => {
  const kiro = require('../../packs/konductor/suites/s3-skill-refs.manifest.json');
  const m = require('../../packs/konductor/suites/s3-skill-refs-cc.manifest.json');
  assert.equal(m.harness, 'claude');
  assert.equal(m.live, true);
  assert.deepEqual(m.arms, kiro.arms.slice(0, 2), 'the arms are the Kiro plan\'s A and B');
  assert.equal(cells(m).length, 6);
  assert.ok(m.cap <= 22 && m.runLimit <= 8);
  assert.ok(forecast(m).withFactor <= m.cap, 'the forecast fits the cap');
});

test('the s3-read-cue plan (D-424): the S3 live arms on refs-pr-review-pending, 3 runs a cell with an A/A, 9 runs priced at the highest similar measured run, cap 80', () => {
  const s3 = require('../../packs/konductor/suites/s3-skill-refs.manifest.json');
  const m = require('../../packs/konductor/suites/s3-read-cue.manifest.json');
  assert.equal(m.live, true);
  assert.equal(m.capAtStart, true);
  assert.deepEqual(m.arms, s3.arms, 'the same A, B and B repeat as the S3 test: main against #560 head');
  assert.deepEqual(m.extraTasks, ['refs'], 'the task lives in bench/packs/konductor/refs, which the pack suite does not name');
  assert.equal(cells(m).length, 9);
  assert.ok(m.cells.every((c) => c.task === 'refs-pr-review-pending' && c.runs >= 3), 'one task, the 3 runs a cell the method asks for');
  assert.ok(m.cells.some((c) => c.aa), 'an A/A cell measures the noise');
  assert.ok(m.cells.every((c) => c.mean >= 6.61), 'priced at the highest measured similar run (refs-split, 6.61 credits)');
  assert.ok(forecast(m).withFactor <= m.cap && lastRunCap(m).cap <= m.cap, 'the forecast and the last run fit the cap');
  assert.ok(m.cap <= 80);
});

test('extraTasksOf: the manifest\'s extra task folders as absolute paths under the checkout, or "-" when it names none', () => {
  assert.equal(extraTasksOf('/r', { }), '-');
  assert.equal(extraTasksOf('/r', { extraTasks: ['refs', 'refs-tail'] }), '/r/bench/packs/konductor/refs,/r/bench/packs/konductor/refs-tail');
});

/** A live plan with an A/A cell (b2 repeats b) and a run in each of its cells, so the report has rows to label. */
function liveReport(live) {
  const runs = mkScratch('mate-ctx-label-');
  for (const arm of ['a', 'b', 'b2']) {
    const d = path.join(runs, 't', arm, 'r1', 'x');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ credits: 10, hiddenTests: { passed: 9, total: 10 } }));
  }
  const m = { study: 's', live, base: { arm: 'a', vanilla: 'v' }, arms: liveArms, cells: [{ task: 't', arm: 'a', runs: 1, mean: 1 }, { task: 't', arm: 'b', runs: 1, mean: 1 }, { task: 't', arm: 'b2', runs: 1, mean: 1, aa: true }] };
  return report(runs, mkScratch('mate-ctx-label-base-'), mkScratch('mate-ctx-label-r-'), m);
}

test('report, live plan: an A/A cell is named by its arm, with no pass 9 or v5q wording', () => {
  const r = liveReport(true);
  assert.match(r, /\| t \| b2 \| 1 \|/);
  assert.doesNotMatch(r, /pass 9|v5q/);
});

test('report, pass 9 plan: the A/A cell keeps its "pass 9 A/A" label and the v5q baseline sentence', () => {
  const r = liveReport(false);
  assert.match(r, /\| t \| pass 9 A\/A \| 1 \|/);
  assert.match(r, /t has no v5q baseline runs/);
  assert.match(r, /the A\/A row is pass 9 run again/);
});
