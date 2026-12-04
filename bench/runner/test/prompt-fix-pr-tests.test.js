// SPDX-License-Identifier: Apache-2.0
'use strict';

// The #427, #446 and skill PR #433 pilot test plans (run-ctx-test.sh --test pr427-tdd / pr446-handoffs / skillpr-433-pilot), ctxtest.js's
// test-first and rules checks, and its selection cells.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { cells, forecast, after, testFirst, rulesCheck, baseline, report, selectionOf, selectionSkills, fitGate, pilotReport, stopWhy } = require('../../ops/prompt-fixes/ctxtest.js');
const { writeTasks } = require('../../cap/selection.js');

const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../suites', `${n}.manifest.json`), 'utf8'));

test('pr427-tdd: 16 runs interleaved (t8 A, t8 B, t9 A, t9 B, then the next rep), priced at the v4 means times 3.88, under the 700 cap', () => {
  const m = load('pr427-tdd');
  const c = cells(m);
  assert.equal(c.length, 16);
  assert.deepEqual(c.slice(0, 5), [['t8-bug-retry-storm', 'konductor-adaptive-v5q', 1], ['t8-bug-retry-storm', 'pr427', 1], ['t9-impl-cart-summary', 'konductor-adaptive-v5q', 1], ['t9-impl-cart-summary', 'pr427', 1], ['t8-bug-retry-storm', 'konductor-adaptive-v5q', 2]]);
  assert.deepEqual(m.cells.map((x) => x.mean), [31.2, 31.2, 45.9, 45.9]);
  assert.equal(m.cap, 700);
  assert.equal(m.stopAfter, 3, 'with 4 runs a cell, a rule after 4 could never stop a run');
  assert.deepEqual(after(m), ['/var/tmp/konductor-ctx-test']);
  assert.ok(forecast(m).withFactor <= m.cap);
});

test('pr446-handoffs: t4 x3 then t12 x5, cap 500, after the ctx test and #427; the forecast with the factor fits', () => {
  const m = load('pr446-handoffs');
  assert.equal(cells(m).length, 8);
  assert.equal(m.cap, 500);
  assert.deepEqual(after(m), ['/var/tmp/konductor-ctx-test', '/var/tmp/konductor-pr427-test']);
  const f = forecast(m);
  assert.equal(f.expected, 370.8);
  assert.equal(f.withFactor, 445);
  assert.ok(f.withFactor <= m.cap);
  assert.equal(m.rulesCheck.agents.length, 9);
});

/** A run dir whose session holds the given writes (tool, path), in order. */
function runWith(writes) {
  const d = tmp();
  const s = path.join(d, 'session', 'sess_x');
  fs.mkdirSync(s, { recursive: true });
  fs.writeFileSync(path.join(d, 'result.json'), '{}');
  fs.writeFileSync(path.join(s, 'messages.jsonl'), writes.map(([toolName, p]) => JSON.stringify({ payload: { type: 'tool_call', toolName, args: { path: p } } })).join('\n'));
  return path.join(d, 'result.json');
}

test('testFirst: a test file written before the first code file is true; code first is false; no code is null', () => {
  assert.equal(testFirst(runWith([['fs_write', '/w/test/retry.test.js'], ['fs_write', '/w/src/retry.js']])), true);
  assert.equal(testFirst(runWith([['fs_write', '/w/src/retry.js'], ['fs_write', '/w/test/retry.test.js']])), false);
  assert.equal(testFirst(runWith([['fs_write', '/w/docs/notes.md']])), null);
});

test('rulesCheck: a line moved into another listed context file is kept; a dropped line is listed', () => {
  const tree = (files) => { const d = tmp(); for (const [rel, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), t); } return d; };
  const spec = (ctx) => JSON.stringify({ name: 'k-x', config: { systemPrompt: 'Be careful.' }, dependencies: { context: { contextNames: ctx } } });
  const p9 = tree({ 'agents/k-x.agent-spec.json': spec(['core.md']), 'context/core.md': '# Core\nRule one.\nRule two.\n' });
  const moved = tree({ 'agents/k-x.agent-spec.json': spec(['core.md', 'spec.md']), 'context/core.md': 'Rule one.\n', 'context/spec.md': 'Rule two.\n' });
  const lost = tree({ 'agents/k-x.agent-spec.json': spec(['core.md']), 'context/core.md': 'Rule one.\n' });
  const planDir = (t) => { const d = tmp(); fs.writeFileSync(path.join(d, 'plan.json'), JSON.stringify({ arm: `x=dir:${t}` })); return d; };
  const ct = (t) => { const d = tmp(); fs.mkdirSync(path.join(d, 'arms', 'a'), { recursive: true }); fs.writeFileSync(path.join(d, 'arms', 'a', 'plan.json'), JSON.stringify({ arm: `a=dir:${t}` })); return d; };
  const m = { rulesCheck: { arm: 'a', agents: ['k-x'] } };
  assert.match(rulesCheck(ct(moved), planDir(p9), m), /k-x: every line .* ok/);
  assert.match(rulesCheck(ct(lost), planDir(p9), m), /k-x: 1 line\(s\) .*"Rule two\."/);
});

test('skillpr-433-pilot: 4 frozen selection requests (2 load, 2 none) on pass 9 and on #433, interleaved, cap 66, each next run counted at 16.5', () => {
  const m = load('skillpr-433-pilot');
  const c = cells(m);
  assert.equal(c.length, 8);
  assert.deepEqual(c.map(([, arm]) => arm), Array.from({ length: 8 }, (_, i) => (i % 2 ? 'skillpr-433' : 'konductor-adaptive-v5q')));
  assert.equal(m.cap, 66);
  assert.equal(m.runFloor, 16.5, '1.1 x the hard limit 15');
  assert.ok(Math.floor(m.cap / m.runFloor) >= 4, 'two runs an arm are sure to start');
  assert.ok(forecast(m).withFactor <= m.cap);
  assert.deepEqual(after(m), ['/var/tmp/konductor-ctx-s1-s25-test']);
  assert.equal(m.arms[0].draft, '57d2977c0469c1ef55c3207a832414ac4586092e');
  // Every cell's task is one cap select --write-tasks makes from the skill's frozen set, and the kinds are 2 load and 2 none.
  const kinds = [];
  for (const s of selectionSkills(m)) {
    const set = JSON.parse(fs.readFileSync(path.join(__dirname, '../../baselines', s, 'selection.json'), 'utf8'));
    const made = new Map(writeTasks({ name: s, set, dir: tmp() }).map((t) => [t.taskId, t.query.expect]));
    for (const cell of m.cells.filter((x) => x.selection === s && x.arm === 'skillpr-433')) { assert.ok(made.has(cell.task), cell.task); kinds.push(made.get(cell.task)); }
  }
  assert.deepEqual(kinds.sort(), ['load', 'load', 'none', 'none']);
  assert.equal(selectionOf(m.cells[0].task, m), 'design-quality-check');
  assert.equal(selectionOf('t2-dr-rate-limits', m), '-');
});

test('selection cells: no pass 9 scenario baseline is asked of them, and the report scores each run by its first skill load', () => {
  const runs = tmp();
  const task = 'trg-skill-s-s-sel-load-0';
  const m = { study: 'x', base: { arm: 'p9', vanilla: 'v', benchSha: 'nope' }, scopeTests: {}, cells: [
    { arm: 'p9', task, runs: 1, mean: 1, selection: 's' }, { arm: 'a', task, runs: 1, mean: 1, selection: 's' },
    { arm: 'p9', task: 'trg-skill-s-s-sel-none-1', runs: 1, mean: 1, selection: 's' }] };
  assert.equal(baseline(tmp(), m), '', 'a selection task has no scenario folder to compare');
  const put = (t, arm, queryId, expect, loaded, credits) => {
    const d = path.join(runs, t, arm, 'r1', arm, t, '1');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ status: 'error', flags: ['earlyStopped'], credits, capInvocation: {}, skillsLoaded: loaded.map((name) => ({ name })), triggerQuery: { queryId, expect, rep: 1 } }));
  };
  put(task, 'p9', 'sel-load-0', 'load', ['other'], 1.2);
  put(task, 'a', 'sel-load-0', 'load', ['s'], 2.5);
  put('trg-skill-s-s-sel-none-1', 'p9', 'sel-none-1', 'none', [], 0.8);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /## Selection requests/);
  assert.match(r, /\| s \| sel-load-0 \| load \| p9 \| no \| other \| 1\.2 \|/);
  assert.match(r, /\| s \| sel-load-0 \| load \| a \| yes \| - \| 2\.5 \|/);
  assert.match(r, /\| p9 \| 0 of 1 \| 1 of 1 \| 1\.2 \|/);
  assert.match(r, /largest selection run 2\.5 credits; times 1\.2: 3 a run/);
  assert.doesNotMatch(r, /\| hidden tests % \|/, 'no pack table when every cell is a selection cell');
});

// ---- the full skill PR tests (owner approved 2026-12-04, total cap 679): three plan files chained after the pilot ----

test('skillpr full: 80 #433 selection runs after the pilot, #435 (4 + 5 + 5) after it, #436 (5) after #435; caps 150 + 379 + 150 = 679', () => {
  const a = load('skillpr-433-full'); const b = load('skillpr-435'); const c = load('skillpr-436');
  assert.equal(cells(a).length, 80);
  assert.equal(new Set(a.cells.map((x) => x.task)).size, 20);
  assert.deepEqual(after(a), ['/var/tmp/konductor-skillpr-433-pilot']);
  assert.deepEqual(after(b), ['/var/tmp/konductor-skillpr-433-full']);
  assert.deepEqual(after(c), ['/var/tmp/konductor-skillpr-435']);
  assert.equal(a.cap + b.cap + c.cap, 679);
  assert.equal(a.runLimit, 15); assert.equal(a.runFloor, 16.5);
  // Fable 2026-12-04: #435 and #436 runs (pass 9's doc-ready cell too) stop at 50, and the next run is counted at 1.1 x 50 (D-347)
  for (const p of [b, c]) { assert.equal(p.runLimit, 50); assert.equal(p.runFloor, 55); }
  assert.deepEqual(b.cells.map((x) => `${x.arm} ${x.task} ${x.runs}`), ['skillpr-435 t2-dr-rate-limits 4', 'konductor-adaptive-v5q t2-dr-doc-ready-for-review 5', 'skillpr-435 t2-dr-doc-ready-for-review 5']);
  assert.deepEqual(c.cells.map((x) => `${x.arm} ${x.task} ${x.runs}`), ['skillpr-436 t2-dr-doc-ready-for-review 5']);
  assert.equal(b.arms[0].draft.slice(0, 9), '22fc87844'); assert.equal(c.arms[0].draft.slice(0, 9), 'a57b9365d');
  assert.equal(a.arms[0].draft, load('skillpr-433-pilot').arms[0].draft, 'the full set reuses the pilot\'s #433 arm');
});

/** A pilot folder whose report is written and whose runs charged CREDITS each (result.json credits). */
function pilotWith(credits, { report: rep = true } = {}) {
  const d = tmp();
  credits.forEach((cr, i) => {
    const r = path.join(d, 'runs', `t${i}`, 'a', 'r1', 'a', `t${i}`, '1');
    fs.mkdirSync(r, { recursive: true });
    fs.writeFileSync(path.join(r, 'result.json'), JSON.stringify({ credits: cr }));
  });
  if (rep) { fs.mkdirSync(path.join(d, 'report'), { recursive: true }); fs.writeFileSync(path.join(d, 'report', 'report.md'), 'x'); }
  return d;
}
const gateOf = (pilotDir) => ({ ...load('skillpr-433-full'), fitGate: { ...load('skillpr-433-full').fitGate, pilotFolder: pilotDir } });

test('fitGate: prices the 80 runs at the pilot\'s largest run x 1.2 and adds the other two caps; fits 679 or refuses with the numbers', () => {
  const ok = fitGate(gateOf(pilotWith([1.2, 1.5, 1.4])));
  assert.equal(ok.fits, true);
  assert.match(ok.line, /^fits: 80 #433 runs at 1\.8 \(largest pilot run 1\.5 x 1\.2\) = 144 \+ caps 379 \+ 150 = 673 of 679$/);
  const no = fitGate(gateOf(pilotWith([1.2, 2.0])));
  assert.equal(no.fits, false);
  assert.match(no.line, /^refused: does not fit: 80 #433 runs at 2\.4 \(largest pilot run 2 x 1\.2\) = 192 \+ caps 379 \+ 150 = 721 over 679; nothing spent$/);
  const early = fitGate(gateOf(pilotWith([1.2], { report: false })));
  assert.equal(early.fits, false);
  assert.match(early.line, /^refused: does not fit: the pilot skillpr-433-pilot has no report yet at \/\S+\/report\/report\.md, so there is no measured price; nothing spent$/);
  // the other two plan files take the same gate
  assert.deepEqual(load('skillpr-435').fitGate, { from: 'skillpr-433-full' });
  assert.deepEqual(load('skillpr-436').fitGate, { from: 'skillpr-433-full' });
});

test('fitGate reads the report where run-ctx-test.sh writes the pilot\'s: its plan folder, report/report.md, runs/', () => {
  const want = path.join(load('skillpr-433-pilot').folder, 'report', 'report.md');
  assert.equal(want, '/var/tmp/konductor-skillpr-433-pilot/report/report.md');
  for (const n of ['skillpr-433-full', 'skillpr-435', 'skillpr-436']) assert.equal(pilotReport(load(n)), want, n);
  // run-ctx-test.sh: CT is the plan's folder, the runs go to $CT/runs and the report to $CT/report/report.md
  const sh = fs.readFileSync(path.join(__dirname, '../../ops/workspace/run-ctx-test.sh'), 'utf8');
  assert.match(sh, /^CT=\$\{CT:-\$\(node -p "require\('\$CTX_PLAN'\)\.folder/m);
  assert.match(sh, /^RUNS=\$CT\/runs$/m);
  assert.match(sh, /> "\$CT\/report\/report\.md" \|\| stop "the report failed"/);
  // a refusal names the path it read, so a wrong folder shows in the log instead of a silent wait
  const early = fitGate(gateOf(pilotWith([1.2], { report: false })));
  assert.match(early.line, /has no report yet at \/.*\/report\/report\.md/);
});

/** A results tree RUNS/TASK/ARM/rN/x/result.json; each run { hidden, credits, loads: [skill...], calls: ['cmd'...] }. */
function seedRuns(root, task, arm, runs) {
  runs.forEach((r, i) => {
    const d = path.join(root, task, arm, `r${i + 1}`, 'x');
    fs.mkdirSync(path.join(d, 'session', 's'), { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ hiddenTests: { passed: r.hidden ?? 7, total: 10 }, credits: r.credits ?? 10, skillsLoaded: (r.loads ?? []).map((name) => ({ name })) }));
    fs.writeFileSync(path.join(d, 'session', 's', 'messages.jsonl'), (r.calls ?? []).map((command) => JSON.stringify({ payload: { type: 'tool_call', toolName: 'execute_bash', args: { command } } })).join('\n'));
  });
}

test('#435 report: per run credits and review rounds, judged on the max (none over 30 credits, none past 3 rounds)', () => {
  const runs = tmp();
  const m = { ...load('skillpr-435'), cells: [{ arm: 'skillpr-435', task: 't2', runs: 2, mean: 1 }] };
  seedRuns(runs, 't2', 'skillpr-435', [{ credits: 18, loads: ['adversarial-design-review'] }, { credits: 31, loads: ['adversarial-design-review', 'adversarial-design-review', 'adversarial-design-review', 'adversarial-design-review'] }]);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /## Per run \(judged on the max\)/);
  assert.match(r, /\| t2 \| skillpr-435 \| 2 \| 70 \| 31 \| 4 \|/);
  assert.match(r, /not ready: max credits 31 \(over 30\), max review rounds 4 \(past 3\)/);
  seedRuns(runs, 't2', 'skillpr-435', [{ credits: 18, loads: ['adversarial-design-review'] }, { credits: 22, loads: ['design-quality-check', 'design-quality-check'] }]);
  assert.match(report(runs, tmp(), tmp(), m), /ready on the max: max credits 22 \(none over 30\), max review rounds 2 \(none past 3\)/);
});

test('#435 report: a run between 30 and 50 credits reads not ready and keeps its hidden-test result', () => {
  const runs = tmp();
  const m = { ...load('skillpr-435'), cells: [{ arm: 'skillpr-435', task: 't2', runs: 2, mean: 1 }] };
  seedRuns(runs, 't2', 'skillpr-435', [{ credits: 18, hidden: 7 }, { credits: 42, hidden: 9 }]);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /\| t2 \| skillpr-435 \| 2 \| 90 \| 42 \| 0 \|/, 'its row keeps the hidden-test result');
  assert.match(r, /not ready: max credits 42 \(over 30\), max review rounds 0$/m);
  assert.match(r, /\| t2 \| skillpr-435 \| 2 \| 80 \|/, 'the cell mean counts it: (70 + 90) / 2');
});

test('#436 report and stop rule: read against #435\'s doc-ready runs; score.py calls counted per run', () => {
  const runs = tmp(); const other = tmp();
  const m = { ...load('skillpr-436'), readAgainst: [{ folder: other, arm: 'skillpr-435', label: '#435' }] };
  seedRuns(other, 't2-dr-doc-ready-for-review', 'skillpr-435', [{ hidden: 8 }, { hidden: 8 }, { hidden: 8 }, { hidden: 8 }]);
  seedRuns(runs, 't2-dr-doc-ready-for-review', 'skillpr-436', [{ hidden: 6, calls: ['python3 skills/design-quality-check/scripts/score.py d.md'] }, { hidden: 6 }, { hidden: 6, calls: ['python3 score.py'] }, { hidden: 6 }]);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /\| t2-dr-doc-ready-for-review \| #435 \| 4 \| 80 \|/);
  assert.match(r, /score\.py called in 2 of 4 runs \(skillpr-436, t2-dr-doc-ready-for-review\)/);
  assert.match(stopWhy(runs, tmp(), 't2-dr-doc-ready-for-review', 'skillpr-436', m), /60% after 4 runs, more than 10 points under #435's 80%/);
});
