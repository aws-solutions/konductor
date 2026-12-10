// SPDX-License-Identifier: Apache-2.0
'use strict';

// ops/prompt-fixes/ctxtest.js: the context-fix test's plan and the read counter of its report (the paid path is in test-run-ctx-test.sh).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { cells, forecast, readsOf, lastRunCap, armLines, check, spec, baseline, freeze, report, extraTasksOf, skillsLineOf, skillLoad, fitGate, stopArgs } = require('../../ops/prompt-fixes/ctxtest.js');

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

/** One finished run at DIR/TASK/ARM/r1/result.json; `text` is the agent's first words, `mustLoad` the load check's needed units. */
function skillRun(dir, task, arm, { text = null, mustLoad = [], skills = [], credits = 10, rep = 1 } = {}) {
  const d = path.join(dir, task, arm, `r${rep}`);
  fs.mkdirSync(d, { recursive: true });
  const loadCheck = { source: 'loadCheck', loaded: [], mustLoad: mustLoad.map(([unit, loaded]) => ({ unit, loaded })) };
  fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ credits, hiddenTests: { passed: 8, total: 10 }, skillsLoaded: skills.map((name) => ({ name })), loadCheck }));
  if (text !== null) {
    const ev = (t) => JSON.stringify({ type: 'sessionUpdate', data: { update: { sessionUpdate: 'agent_message_chunk', content: { text: t } } } });
    fs.writeFileSync(path.join(d, 'stream.jsonl'), `{"type":"runStarted"}\n${ev(text.slice(0, 5))}\n${ev(text.slice(5))}\n`);
  }
  return path.join(d, 'result.json');
}

test('skillLoad: a Skills line in the agent\'s first words counts, a later or missing one does not, and a run with no stream is not counted', () => {
  const dir = mkScratch('mate-skline-');
  const yes = skillRun(dir, 't', 'a', { text: 'Orchestration: auto\nPlan: solo, because x\nSkills: trade-off-evaluator\nWork.' });
  const late = skillRun(dir, 'u', 'a', { text: `${'word '.repeat(1300)}\nSkills: none fit` });
  const no = skillRun(dir, 'v', 'a', { text: 'Verdict: PASS. Nothing else.' });
  const bare = skillRun(dir, 'w', 'a', {});
  assert.deepEqual([yes, late, no, bare].map(skillsLineOf), [true, false, false, null]);
  const o = skillLoad([yes, late, no, bare], ['trade-off-evaluator']);
  assert.deepEqual([o.runs, o.withLine, o.withStream], [4, 1, 3]);
});

test('skillLoad: needed units loaded of needed (all, then the named ones), and runs that loaded any skill', () => {
  const dir = mkScratch('mate-skload-');
  const a = skillRun(dir, 't', 'a', { mustLoad: [['trade-off-evaluator', true], ['verification', false]], skills: ['trade-off-evaluator'] });
  const b = skillRun(dir, 'u', 'a', { mustLoad: [['trade-off-evaluator', false], ['decision-research', false]] });
  const o = skillLoad([a, b], ['trade-off-evaluator', 'decision-research']);
  assert.deepEqual([o.needed, o.neededLoaded, o.focusNeeded, o.focusLoaded, o.anySkill], [4, 1, 3, 1, 1]);
});

test('report with report.skillLine: a skill-loading table of this test\'s arm and the readAgainst baselines of the same tasks', () => {
  const runs = mkScratch('mate-skrep-runs-');
  const old = mkScratch('mate-skrep-old-');
  skillRun(runs, 't', 'new', { text: 'Skills: x\n', mustLoad: [['x', true]], skills: ['x'] });
  skillRun(old, 't', 'k5q', { text: 'Done.', mustLoad: [['x', false]] });
  skillRun(old, 'other-task', 'k5q', { text: 'Skills: y', mustLoad: [['y', true]] });
  const m = {
    study: 's', live: true, base: { arm: 'new' }, arms: [{ name: 'new' }], cells: [{ task: 't', arm: 'new', runs: 1, mean: 1 }],
    readAgainst: [{ folder: old, arm: 'k5q', label: 'clean study konductor' }], report: { skillLine: ['x'] },
  };
  const r = report(runs, mkScratch('mate-skrep-base-'), mkScratch('mate-skrep-r-'), m);
  assert.match(r, /## Skill loading/);
  assert.match(r, /\| new \| 1 \| 1 \(100%\) \| 1 of 1 \(100%\) \| 1 of 1 \(100%\) \| 1 of 1 \(100%\) \|/);
  assert.match(r, /\| clean study konductor \| 1 \| 0 \(0%\) \| 0 of 1 \(0%\) \| 0 of 1 \(0%\) \| 0 of 1 \(0%\) \|/, 'only the plan\'s task, not the baseline\'s other task');
});

test('fitGate perRun: prices each cell at the baseline arm\'s measured mean / divisor x factor, and fits or refuses with the numbers', () => {
  const old = mkScratch('mate-skfit-');
  skillRun(old, 't', 'k5q', { credits: 20 });
  skillRun(old, 't', 'k5q', { credits: 10, rep: 2 });
  const plan = (total, task = 't') => ({ cells: [{ task, arm: 'new', runs: 4, mean: 1 }], readAgainst: [{ folder: old, arm: 'k5q', label: 'old' }], fitGate: { perRun: { arm: 'k5q', divisor: 2, factor: 2 }, total } });
  // the mean of 20 and 10 is 15, halved 7.5, x 2 = 15 a run, 4 runs = 60
  assert.deepEqual(fitGate(plan(60)), { fits: true, line: 'fits: 4 runs priced at the measured mean of k5q on the same tasks, halved (D-432) x 2 = 60 of 60' });
  assert.match(fitGate(plan(59)).line, /^refused: does not fit: .* = 60 over 59; nothing spent$/);
  assert.match(fitGate(plan(500, 'zz')).line, /^refused: does not fit: no measured k5q run of zz; nothing spent$/);
});

test('the skills-line plan (row 50): the 22 clean-study runs that needed trade-off-evaluator or decision-research, one live arm, cap 500', () => {
  const m = require('../../packs/konductor/suites/skills-line.manifest.json');
  assert.equal(m.live, true);
  assert.equal(m.capAtStart, true);
  assert.equal(m.cap, 500);
  assert.equal(m.arms.length, 1);
  assert.match(m.arms[0].base, /^[0-9a-f]{40}$/, 'the draft commit: ab452a31e plus the one Skills-line sentence');
  assert.equal(cells(m).length, 22);
  assert.ok(m.cells.every((c) => c.arm === m.arms[0].name));
  assert.deepEqual(m.report.skillLine, ['trade-off-evaluator', 'decision-research']);
  assert.deepEqual(m.fitGate.perRun, { arm: 'konductor-adaptive-v5q', divisor: 2, factor: m.forecastFactor });
  assert.deepEqual([...new Set(m.readAgainst.map((e) => e.arm))].sort(), ['konductor-adaptive-v5q', 'vanilla']);
  assert.ok(forecast(m).withFactor <= m.cap && lastRunCap(m).cap <= m.cap, 'the forecast and the last run fit the cap');
  assert.ok(m.cells.every((c) => c.mean * 2 >= 1 && c.mean <= m.runLimit));
});

// Owner ruling 2026-12-09, "Use Fable's Skills-line wording for row 50": the arm is pinned to Fable's change-0 text, no switch.
test('the skills-line plan is pinned to Fable\'s change-0 text (a343e76f4), with the ruling recorded and no CHANGE0 switch', () => {
  const m = require('../../packs/konductor/suites/skills-line.manifest.json');
  assert.deepEqual(m.arms.map((a) => [a.name, a.base]), [['skills-line-fable', 'a343e76f4afb8a3186295d91baa6410fbf3020b7']]);
  assert.equal(m.base.arm, 'skills-line-fable');
  assert.ok(m.cells.every((c) => c.arm === 'skills-line-fable'));
  assert.equal(m.variant, undefined);
  assert.match(m.ruling, /Use Fable's Skills-line wording for row 50/);
  const row = require('../../ops/rows.json').rows.find((r) => r.id === '50');
  assert.equal(row.env?.CHANGE0, undefined);
});

// Like with like: the stored clean-study runs counted the old needed list; the plan reads their rescore (report/recheck-load.js).
test('skillLoad reads a rescored load check for a baseline run when the plan names one, else the stored one', () => {
  const runs = mkScratch('mate-rs-runs-');
  const out = mkScratch('mate-rs-out-');
  const f = skillRun(runs, 't', 'k5q', { mustLoad: [['git-workflow', false], ['verification', true]] });
  const rel = path.relative(runs, path.dirname(f));
  fs.mkdirSync(path.join(out, rel), { recursive: true });
  fs.writeFileSync(path.join(out, rel, 'loadCheck.v2.json'), JSON.stringify({ mustLoad: [{ unit: 'verification', loaded: true }] }));
  const plan = { rescored: { runs, out } };
  assert.deepEqual([skillLoad([f]).needed, skillLoad([f], [], plan).needed, skillLoad([f], [], plan).neededLoaded], [2, 1, 1]);
  const m = require('../../packs/konductor/suites/skills-line.manifest.json');
  assert.deepEqual([m.rescored.runs, m.rescored.out], ['/var/tmp/konductor-bench-ab452a31e0a0/rerun', '/var/tmp/konductor-bench-ab452a31e0a0-rescored-2026-12-09']);
  assert.ok(m.readAgainst.every((e) => e.folder.startsWith(`${m.rescored.runs}/`)), 'every baseline folder is under the rescored runs');
});

// Run-sheet row 51 (owner 12-09, cap 580): the 8 description fixes read on the clean study's own tasks, each run stopped at its
// first skill load (at most 4 tool calls), priced at the largest measured #433 selection run x 1.2, under a fit gate of 580.
test('the skill-desc-confirm plan (row 51): 25 study tasks, main against the 8 description fixes, 3 runs a cell, first-load stop, fits 580', () => {
  const m = require('../../packs/konductor/suites/skill-desc-confirm.manifest.json');
  assert.equal(m.live, true);
  assert.equal(m.capAtStart, true);
  assert.equal(m.cap, 580);
  assert.equal(m.stopAtFirstLoad, true);
  assert.deepEqual(m.arms.map((a) => a.name), ['sd-a', 'sd-b']);
  assert.equal(m.arms[0].base, m.arms[1].base, 'both arms start from the same konductor commit');
  // Only the fixes both reviewers asked for (Fable and Amazon Ergo, both CHANGE; Fable's texts), from mate/skill-trigger-agreed.
  assert.deepEqual(m.arms[1].overlay, ['decision-writing', 'design-impact-review', 'test-coverage-analysis']);
  assert.equal(new Set(m.cells.map((c) => c.task)).size, 25);
  assert.equal(cells(m).length, 150);
  assert.ok(m.cells.every((c) => !c.selection && c.runs === 3), 'the study tasks run with their own fixtures, not a selection set');
  for (const t of new Set(m.cells.map((c) => c.task))) {
    const f = path.join(__dirname, '../../packs/konductor/scenarios', t.split('-')[0], `${t}.json`);
    assert.ok(fs.existsSync(f), `${t} is a pack task`);
  }
  assert.deepEqual(m.fitGate, { pilot: 'skillpr-433-retest', priced: 'skill-desc-confirm', capped: [], factor: 1.2, total: 580, label: 'first-load' });
  assert.deepEqual(m.report.skillLine, m.arms[1].overlay, 'the readout counts the fixed skills on their own');
  assert.ok(forecast(m).withFactor <= m.cap && lastRunCap(m).cap <= m.cap, 'the forecast and the last run fit the cap');
  const sh = fs.readFileSync(path.join(__dirname, '../../ops/workspace/run-ctx-test.sh'), 'utf8');
  assert.match(sh, /^ {2}skill-desc-confirm\) CAP_MAX=580 ;;/m);
  assert.match(sh, /stopArgs|stop-args/, 'the runner passes the plan\'s stop flags');
  const row = require('../../ops/rows.json').rows.find((r) => r.id === '51');
  assert.deepEqual(row.caps, [{ via: 'arg', flag: '--cap', value: 580, unit: 'credits' }]);
  assert.deepEqual(row.needs, ['50']);
  assert.match(row.approved, /12-09/);
  assert.match(row.blocked, /row 50/);
  assert.equal(m.arms[1].overlayRef, '8769557d659761ef71f78ce568544f7b0a3b69f9', 'the agreed fixes (mate/skill-trigger-agreed)');
});

// Run-sheet row 52 (owner 12-09, cap 30): one Amazon Ergo review of the packet through debt-paid's doc kind (test-run.sh case 23).
test('row 52: debt-paid job R52, one doc call by amazon-ergo on the review packet, cap 30, settle at the measured reserve', () => {
  const row = require('../../ops/rows.json').rows.find((r) => r.id === '52');
  assert.deepEqual(row.args, ['R52', '--go', '{caps}']);
  assert.deepEqual(row.caps, [{ via: 'arg', flag: '--cap', value: 30, unit: 'credits' }]);
  assert.match(row.approved, /12-09/);
  assert.equal(row.needs, undefined, 'a review only: it does not wait for row 50 (12-09)');
  const jobs = fs.readFileSync(path.join(__dirname, '../../ops/workspace/debt-paid/jobs.txt'), 'utf8').split('\n');
  assert.deepEqual(jobs.filter((l) => /^(cap|measured|settle|docout) R52\b|^R52 /.test(l)), ['cap R52 30', 'measured R52', 'settle R52', 'docout R52 E1 reports/skill-fix-review-ergo-2026-12-09.md', 'R52 E1 doc amazon-ergo - reports/skill-fix-review-packet-2026-12-09.md']);
});

// Run-sheet row 53 (12-09): the blind Amazon Ergo half of the four-skill deep dive, one doc call per packet, cap 60, not approved yet.
test('row 53: debt-paid job R53, four Ergo doc calls (one per skill packet), cap 60 at a 15 reserve each, approved by the owner, no wait on row 50', () => {
  const row = require('../../ops/rows.json').rows.find((r) => r.id === '53');
  assert.deepEqual(row.args, ['R53', '--go', '{caps}']);
  assert.deepEqual(row.planArgs, ['R53', '--plan']);
  assert.deepEqual(row.caps, [{ via: 'arg', flag: '--cap', value: 60, unit: 'credits' }]);
  assert.equal(row.approved, "owner 12-09 about 22:10 UTC: 'Approve row 53 Ergo deep dive, cap 60'", 'approved by the owner at cap 60 (ef4a0ca2a)');
  assert.equal(row.blocked, undefined, 'a blocked row cannot run its free --plan; approved null refuses the start instead');
  assert.match(row.title, /60 credits/);
  assert.equal(row.needs, undefined, 'it does not wait for row 50');
  assert.equal(row.needsFile.length, 4);
  const skills = ['task-decomposition', 'sprint-planning', 'frontend-development', 'e2e-test-strategy'];
  const jobs = fs.readFileSync(path.join(__dirname, '../../ops/workspace/debt-paid/jobs.txt'), 'utf8').split('\n').filter((l) => /^(cap|measured|settle|docout) R53\b|^R53 /.test(l));
  const packet = (s) => `skill-deep-dive-ergo-packet-${s}-2026-12-09.md`;
  assert.deepEqual(jobs, ['cap R53 60', 'measured R53', 'settle R53',
    ...skills.map((s, i) => `docout R53 E${i + 1} reports/skill-deep-dive-ergo-reply-${s}-2026-12-09.md`),
    ...skills.map((s, i) => `R53 E${i + 1} doc amazon-ergo - reports/${packet(s)}`)]);
  assert.deepEqual(row.needsFile.map((f) => f.path), skills.map((s) => `{WS}/reports/${packet(s)}`));
  assert.deepEqual(require('../../ops/rows.json').order.slice(-2), ['52', '53']);
});

test('stopArgs: a plan with stopAtFirstLoad stops every run at its first skill load, at most 4 tool calls; others get "-"', () => {
  assert.equal(stopArgs({ stopAtFirstLoad: true }), '--stop-on first-load --max-tool-calls 4');
  assert.equal(stopArgs({}), '-');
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
