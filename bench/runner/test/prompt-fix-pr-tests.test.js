// SPDX-License-Identifier: Apache-2.0
'use strict';

// The #427, #446 and skill PR #433 pilot test plans (run-ctx-test.sh --test pr427-tdd / pr446-handoffs / skillpr-433-pilot), ctxtest.js's
// test-first and rules checks, and its selection cells.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { cells, forecast, after, testFirst, rulesCheck, baseline, report, selectionOf, selectionSkills, fitGate, pilotReport, stopWhy, sessionEvents, docShape, withOptional, futilityWhy, earlyFloor, recheckGate } = require('../../ops/prompt-fixes/ctxtest.js');
const { CHECKS } = require('../../ops/workspace/debt-paid/apply-recheck.js');
const { writeTasks } = require('../../cap/selection.js');

const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../packs/konductor/suites', `${n}.manifest.json`), 'utf8'));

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

test('pr427-retest (owner 2026-12-04): t8 only, 4 runs per arm interleaved, cap 190 at start, after the #433 retest, test-first scored; arm from #427 head 9780f7888', () => {
  const m = load('pr427-retest');
  assert.deepEqual(cells(m).slice(0, 4).map(([task, arm, rep]) => `${arm} ${task} ${rep}`), ['konductor-adaptive-v5q t8-bug-retry-storm 1', 'pr427 t8-bug-retry-storm 1', 'konductor-adaptive-v5q t8-bug-retry-storm 2', 'pr427 t8-bug-retry-storm 2']);
  assert.equal(cells(m).length, 8);
  assert.equal(m.cap, 190); assert.equal(m.capAtStart, true, 'a start needs --cap (at most 190)');
  assert.deepEqual(after(m), ['/var/tmp/konductor-skillpr-433-retest']);
  assert.equal(m.report.testFirst, true);
  // the measured t8 runs of the #427 test: largest 39.5, so a hard limit of 40 and each next run counted at 1.1 x 40
  assert.equal(m.runLimit, 40); assert.equal(m.runFloor, 44);
  assert.ok(forecast(m).expected <= m.cap, JSON.stringify(forecast(m)));
  // the arm: pass 9 (cec646c56) plus the PR's one changed installed file, context/k-direct-work.md, from head 9780f7888
  assert.equal(m.arms[0].name, 'pr427');
  assert.match(m.arms[0].draft, /^26d15b438[0-9a-f]{31}$/); assert.equal(m.arms[0].branch, 'crew/mate/pr427-arm-retest');
  assert.notEqual(m.folder, load('pr427-tdd').folder);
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

/**
 * A run whose session has the main agent's calls in messages.jsonl and a helper's in sub-executions/h.jsonl. Each call is
 * [at, who, toolName, args]: `at` an ISO time, `who` 'main' or 'helper'.
 */
function runWithCalls(calls) {
  const d = tmp();
  const s = path.join(d, 'session', 'sess_x');
  fs.mkdirSync(path.join(s, 'sub-executions'), { recursive: true });
  fs.writeFileSync(path.join(d, 'result.json'), '{}');
  const line = ([at, , toolName, args]) => JSON.stringify({ timestamp: at, payload: { type: 'tool_call', toolName, args } });
  fs.writeFileSync(path.join(s, 'messages.jsonl'), calls.filter((c) => c[1] === 'main').map(line).join('\n'));
  fs.writeFileSync(path.join(s, 'sub-executions', 'h.jsonl'), calls.filter((c) => c[1] === 'helper').map(line).join('\n'));
  return path.join(d, 'result.json');
}
const W = '/tmp/w-NArZ09/r-wpurvT/work';
const sh = (command) => ({ command });
// The #427 t8 runs' shell writes (2026-12-04): a python3 heredoc that rewrites src/shared-http-client.js, cat > into a test file.
const PY_SRC = `cd ${W} && python3 - <<'E'\np='src/shared-http-client.js'\ns=open(p).read()\ns=s.replace("a","b")\nopen(p,'w').write(s)\nE`;
const PY_TEST = `cd ${W} && python3 - <<'E'\np='test/client.incident.test.js'\ns=open(p).read()\nopen(p,'w').write(s+"x")\nE`;

test('testFirst reads shell writes by target path: python3 heredoc, cat >, tee, sed -i, cp and mv into the workspace (#427 t8 shapes)', () => {
  // t8 pass 9 r2: the python heredoc changes the code at 07:28, the test at 07:30
  assert.equal(testFirst(runWithCalls([['2026-12-04T07:28:54Z', 'main', 'execute_bash', sh(PY_SRC)], ['2026-12-04T07:30:16Z', 'main', 'execute_bash', sh(PY_TEST)]])), false);
  // t8 pass 9 r3: fs_write of the test, then the python heredoc on the code
  assert.equal(testFirst(runWithCalls([['2026-12-04T07:55:06Z', 'main', 'fs_write', { path: `${W}/test/client.retry-pressure.test.js` }], ['2026-12-04T07:55:33Z', 'main', 'execute_bash', sh(PY_SRC)]])), true);
  // a run that only wrote code through the shell is code first, not "no code"
  assert.equal(testFirst(runWithCalls([['2026-12-04T06:59:37Z', 'main', 'execute_bash', sh(PY_SRC)]])), false);
  for (const cmd of [`cd ${W} && cat > test/a.test.js <<'E'\nx\nE`, `cd ${W} && printf x | tee test/a.test.js`, `cd ${W} && sed -i 's/a/b/' test/a.test.js`,
    `cd ${W} && cp /tmp/x.js test/a.test.js`, `cd ${W} && mv a.js test/a.test.js`, `cd ${W} && cat >> test/a.test.js <<'E'\nx\nE`]) {
    assert.equal(testFirst(runWithCalls([['2026-12-04T08:00:00Z', 'main', 'execute_bash', sh(cmd)], ['2026-12-04T08:01:00Z', 'main', 'execute_bash', sh(PY_SRC)]])), true, cmd);
  }
  // in one command, the earlier write counts first
  assert.equal(testFirst(runWithCalls([['2026-12-04T08:00:00Z', 'main', 'execute_bash', sh(`cd ${W} && cat > test/a.test.js <<'E'\nx\nE\ncat > src/a.js <<'E'\ny\nE`)]])), true);
});

test('testFirst: scratch copies are no workspace write (a hidden folder in the workspace, a cd elsewhere, a path outside it, a read)', () => {
  for (const cmd of [`cd ${W} && mkdir -p .tmp/src && cat > .tmp/src/shared-http-client.js <<'E'\nx\nE`, `cd ${W} && cp src/shared-http-client.js .tmp-red/fixed.js`,
    `D=$(mktemp -d) && cp -r src test $D/ && cd $D && python3 - <<'E'\np='src/shared-http-client.js'\nopen(p,'w').write('x')\nE`, 'cd /tmp/mut && cat > src/a.js <<\'E\'\nx\nE',
    `cd ${W} && cp src/shared-http-client.js ../new-client.bak`, `cd ${W} && node --test test/ > /tmp/out.txt 2>&1`, `cd ${W} && cp src/shared-http-client.js ~/bak.js`, `cd ${W} && python3 - <<'E'\ns=open('src/shared-http-client.js').read()\nprint(len(s))\nE`]) {
    assert.equal(testFirst(runWithCalls([['2026-12-04T08:00:00Z', 'main', 'execute_bash', sh(cmd)]])), null, cmd);
  }
});

test('sessionEvents merges the helpers\' calls with the main agent\'s by time: a helper test written before the main code write counts first', () => {
  const f = runWithCalls([['2026-12-04T10:02:00Z', 'main', 'fs_write', { path: `${W}/src/a.js` }], ['2026-12-04T10:01:00Z', 'helper', 'fs_write', { path: `${W}/test/a.test.js` }]]);
  assert.equal(testFirst(f), true);
  assert.deepEqual(sessionEvents(f).map((e) => [e.helper, e.args.path.replace(`${W}/`, '')]), [[true, 'test/a.test.js'], [false, 'src/a.js']]);
});

test('report: a task with no v5q baseline runs drops its vanilla and pass 9 (v5q) rows and says so', () => {
  const runs = tmp(); const base = tmp();
  const m = { ...load('pr427-tdd'), cells: [{ arm: 'pr427', task: 't8-bug-retry-storm', runs: 1, mean: 1 }], scopeTests: {} };
  fs.mkdirSync(path.join(runs, 't8-bug-retry-storm', 'pr427', 'r1', 'x'), { recursive: true });
  fs.writeFileSync(path.join(runs, 't8-bug-retry-storm', 'pr427', 'r1', 'x', 'result.json'), JSON.stringify({ credits: 3, hiddenTests: { passed: 10, total: 10 } }));
  const r = report(runs, base, tmp(), m);
  assert.doesNotMatch(r, /\(v5q\)/);
  assert.match(r, /\| t8-bug-retry-storm \| pr427 \| 1 \| 100 \|/);
  assert.match(r, /t8-bug-retry-storm has no v5q baseline runs \(pass 9 and vanilla were not run on it\)/);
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
    const calls = (r.calls ?? []).map((command) => JSON.stringify({ payload: { type: 'tool_call', toolName: 'execute_bash', args: { command } } }));
    // r.spawns: the TASK line of each helper the run spawned (the sub_agent_start events of a real session)
    const spawns = (r.spawns ?? []).map((task) => JSON.stringify({ payload: { type: 'sub_agent_start', subAgentName: 'k-developer', prompt: `TARGET AGENT: k-developer\n\nTASK: ${task}\n\nEXPECTED OUTCOME: x` } }));
    fs.writeFileSync(path.join(d, 'session', 's', 'messages.jsonl'), [...calls, ...spawns].join('\n'));
    // r.helperLoads: skills a helper loaded (a sub-execution's deferred get_skill call, the kiro-cli 3.7.0 shape)
    if (r.helperLoads) {
      fs.mkdirSync(path.join(d, 'session', 's', 'sub-executions'), { recursive: true });
      fs.writeFileSync(path.join(d, 'session', 's', 'sub-executions', 'h1.jsonl'), r.helperLoads.map((name, k) => JSON.stringify({ payload: { type: 'tool_call', toolCallId: `h${k}`, toolName: 'tool_call', args: { tool_id: 'tool::konductor-skills::get_skill', arguments: { name } } } })).join('\n'));
    }
    // r.doc: [path, text], the document the run left in its workspace
    if (r.doc) { fs.mkdirSync(path.dirname(path.join(d, 'workspace', r.doc[0])), { recursive: true }); fs.writeFileSync(path.join(d, 'workspace', r.doc[0]), r.doc[1]); }
  });
}

// Documents in the shapes the saved t6 runs show (2026-12-04): pass 9 opens with goals and users and puts the scope 5th; a
// requirements document that opens with its scope; a user-story document.
const REQ_LATE = ['docs/requirements.md', '# Export\n## 1. Summary\n## 2. Goals and non-goals\n## 3. Users\n## 4. Decisions\n## 5. Scope: what the package contains\n## 6. Acceptance checks\n'];
const REQ_EARLY = ['docs/requirements.md', '# Export\n## 1. Purpose\n## 2. Scope\n### 2.1 Included record families\n## 3. Requirements\n## 4. Assumptions\n'];
const STORIES = ['docs/user-stories.md', `# Export stories\n${[1, 2, 3, 4].map((i) => `### US${i}\n**As an** account owner, I want export ${i}, so that I keep my data.\n- Given a request, when it is ready, then a link is sent.\n`).join('')}`];

test('recheckGate: no gate, wait for each call\'s result, refused on a fail item or a call that ran and left none, passed when every call passes', () => {
  const state = tmp();
  const m = { needsRecheck: { job: 'D-378', task: 't6-x', calls: ['R1', 'R2'] }, cells: [] };
  const res = path.join(state, 'D-378', 'results');
  const put = (name, fails = []) => { fs.mkdirSync(res, { recursive: true }); fs.writeFileSync(path.join(res, `${name}.json`), JSON.stringify({ tasks: { 't6-x': { items: CHECKS.map((c) => ({ check: c, verdict: fails.includes(c) ? 'fail' : 'pass', note: 'n' })) } } })); };
  assert.deepEqual(recheckGate(state, { cells: [] }), { state: 'none', line: 'no recheck gate' });
  assert.deepEqual(recheckGate(state, m), { state: 'wait', line: 'wait: D-378 has no result of R1 yet (the owner starts it: debt-paid/run.sh D-378 --go --cap 45)' });
  put('R1');
  assert.equal(recheckGate(state, m).line, 'wait: D-378 has no result of R2 yet (the owner starts it: debt-paid/run.sh D-378 --go --cap 45)');
  fs.writeFileSync(path.join(state, 'D-378', 'ledger'), 'R2 deepseek-3.2 15 real=0.4 rc=1 worst=16 t\n');
  assert.deepEqual(recheckGate(state, m), { state: 'refused', line: 'refused: D-378 R2 ran and left no result: the control task is not rechecked; nothing started' });
  put('R2', ['key-matches-fixture']);
  assert.deepEqual(recheckGate(state, m), { state: 'refused', line: 'refused: D-378 R2 failed t6-x: key-matches-fixture; fix the task and recheck it first; nothing started' });
  put('R2');
  assert.deepEqual(recheckGate(state, m), { state: 'passed', line: 'passed: D-378 R1, R2 all pass on t6-x' });
  const s = load('s1-power');
  assert.deepEqual(s.needsRecheck, { job: 'D-378', task: 't6-twin-data-export-stories', calls: ['R1', 'R2'] }, 'Fable 2026-12-04: D-378 finishes before the first paid run');
});

test('s1-power (Fable 2026-12-04): t6 22 a cell, the control 12; S1+S1b optional (--optional); both variants priced; --cap at start, at most the 3-arm forecast', () => {
  const m = load('s1-power');
  const two = withOptional(m, false); const three = withOptional(m, true);
  assert.deepEqual([...new Set(two.cells.map((c) => c.arm))], ['konductor-adaptive-v5q', 's1b']);
  assert.deepEqual(two.arms.map((a) => a.name), ['s1b'], 'an optional arm is not built or run without --optional');
  assert.deepEqual([...new Set(three.cells.map((c) => c.arm))], ['konductor-adaptive-v5q', 's1b', 's1-s1b']);
  assert.ok(m.cells.every((c) => c.runs === (c.task === 't6-req-data-export' ? 22 : 12)));
  assert.deepEqual(forecast(two), { runs: 68, expected: 2128.4, withFactor: 2554.1 });
  assert.deepEqual(forecast(three), { runs: 102, expected: 3213, withFactor: 3855.6 });
  assert.equal(cells(two).length * m.runLimit, 3400); assert.equal(cells(three).length * m.runLimit, 5100);
  assert.ok(m.cells.filter((c) => c.arm === 'konductor-adaptive-v5q').every((c) => c.aa), 'pass 9 is this test\'s own baseline on both tasks');
  assert.deepEqual(after(m), ['/var/tmp/konductor-skillpr-436']);
  assert.deepEqual(m.arms.map((a) => `${a.name} ${a.draft.slice(0, 9)}${a.optional ? ' optional' : ''}`), ['s1b fd55c5959', 's1-s1b ad2d82824 optional']);
  assert.deepEqual(m.futility, { task: 't6-req-data-export', arm: 's1b', after: 11 });
  assert.equal(m.capAtStart, true);
  assert.equal(m.runLimit, 50); assert.equal(m.runFloor, 55);
  // the ceiling --cap may approve is the 3-arm forecast with its factor
  assert.match(fs.readFileSync(path.join(__dirname, '../../ops/workspace/run-ctx-test.sh'), 'utf8'), /^ {2}s1-power\) CAP_MAX=3856 ;;/m);
});

test('futility (Fable 2026-12-04): one look at the first 11 t6 runs of each cell; S1b not above pass 9 stops the test', () => {
  const runs = tmp();
  const T = 't6-req-data-export';
  const m = { ...load('s1-power'), cells: [{ arm: 'konductor-adaptive-v5q', task: T, runs: 22, mean: 1, aa: true }, { arm: 's1b', task: T, runs: 22, mean: 1 }] };
  const eleven = (hidden) => Array.from({ length: 11 }, () => ({ hidden }));
  seedRuns(runs, T, 'konductor-adaptive-v5q', eleven(8));
  seedRuns(runs, T, 's1b', eleven(8).slice(0, 10));
  assert.equal(futilityWhy(runs, m), '', 'no look before both cells have 11 runs');
  seedRuns(runs, T, 's1b', eleven(8));
  assert.match(futilityWhy(runs, m), /futility: s1b 80% is not above pass 9's 80% on t6-req-data-export after 11 runs a cell/);
  seedRuns(runs, T, 's1b', eleven(9));
  assert.equal(futilityWhy(runs, m), '');
  // the look is at the first 11 runs only (by rep, r10 after r9): later runs do not reopen it
  seedRuns(runs, T, 's1b', [...eleven(9), { hidden: 0 }, { hidden: 0 }]);
  assert.equal(futilityWhy(runs, m), '');
  assert.equal(futilityWhy(runs, { ...m, futility: undefined }), '', 'a plan with no futility look never stops on it');
});

test('report: the verdict rule of the plan is printed above the tables', () => {
  const r = report(tmp(), tmp(), tmp(), { ...load('s1-power'), cells: [{ arm: 's1b', task: 't6-req-data-export', runs: 1, mean: 1 }], scopeTests: {} });
  assert.match(r, /## Verdict rule\n\nt6 primary: the 14 hidden tests\./);
  assert.match(r, /a scope move without a hidden-test move gets no KEEP/i);
});

test('baseline reads each task\'s own files: a new task in the same batch keeps the old one a baseline; a new task has none to compare', () => {
  const { spawnSync } = require('node:child_process');
  const r = tmp();
  const git = (...a) => { const x = spawnSync('git', ['-C', r, ...a], { encoding: 'utf8' }); assert.equal(x.status, 0, x.stderr); return x.stdout.trim(); };
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), text); };
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  put('bench/packs/konductor/scenarios/t6/t6-req-data-export.json', JSON.stringify({ id: 't6-req-data-export', fixture: 't6-req-data-export', hidden: 't6-req-data-export' }));
  put('bench/packs/konductor/scenarios/t6/fixtures/t6-req-data-export/a.md', 'a\n'); put('bench/packs/konductor/scenarios/t6/hidden/t6-req-data-export/hidden/x.test.js', 'x\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  const sha = git('rev-parse', 'HEAD');
  const m = (task) => ({ base: { benchSha: sha }, cells: [{ arm: 'a', task, runs: 1, mean: 1 }] });
  // the control: a new task file in the batch, on the base task's fixture
  put('bench/packs/konductor/scenarios/t6/t6-twin-data-export-stories.json', JSON.stringify({ id: 't6-twin-data-export-stories', fixture: 't6-req-data-export', hidden: 't6-twin-data-export-stories' }));
  put('bench/packs/konductor/scenarios/t6/hidden/t6-twin-data-export-stories/hidden/s.test.js', 's\n');
  git('add', '-A'); git('commit', '-qm', 'control');
  assert.equal(baseline(r, m('t6-req-data-export')), '', 'another task in the batch does not move this one');
  assert.equal(baseline(r, m('t6-twin-data-export-stories')), '', 'a task new since the pass 9 commit has no v5q runs to keep');
  put('bench/packs/konductor/scenarios/t6/fixtures/t6-req-data-export/a.md', 'changed\n'); git('commit', '-qam', 'fixture');
  assert.match(baseline(r, m('t6-req-data-export')), /t6-req-data-export changed since the pass 9 bench commit/);
});

test('docShape: story lines, the place of the scope section, template headings (no AI judge)', () => {
  const runs = tmp();
  seedRuns(runs, 't6', 'a', [{ doc: REQ_LATE }, { doc: REQ_EARLY }]);
  seedRuns(runs, 'tw', 'a', [{ doc: STORIES }]);
  const [late, early] = [1, 2].map((i) => docShape(path.join(runs, 't6', 'a', `r${i}`, 'x', 'result.json'), 'docs/requirements.md'));
  assert.deepEqual(late, { stories: 0, storyShaped: false, scopeAt: 5, scopeEarly: false, templateHeads: 3 });
  assert.deepEqual(early, { stories: 0, storyShaped: false, scopeAt: 2, scopeEarly: true, templateHeads: 0 });
  const s = docShape(path.join(runs, 'tw', 'a', 'r1', 'x', 'result.json'), 'docs/user-stories.md');
  assert.equal(s.stories, 4); assert.equal(s.storyShaped, true);
  assert.equal(docShape(path.join(runs, 'tw', 'a', 'r1', 'x', 'result.json'), 'docs/none.md'), null, 'no document: no shape');
});

test('report: the document-shape section, with a FLAG when an arm writes stories on the control less often than pass 9', () => {
  const runs = tmp(); const base = tmp();
  const C = 't6-twin-data-export-stories'; const T = 't6-req-data-export';
  seedRuns(runs, C, 'konductor-adaptive-v5q', [{ doc: STORIES }, { doc: STORIES }]);
  seedRuns(runs, C, 's1b', [{ doc: STORIES }, { doc: ['docs/user-stories.md', REQ_EARLY[1]] }]);
  seedRuns(runs, T, 'konductor-adaptive-v5q', [{ doc: REQ_LATE }, { doc: REQ_LATE }]);
  seedRuns(runs, T, 's1b', [{ doc: REQ_EARLY }, { doc: REQ_LATE }]);
  const m = { ...load('ctx-s1-s25'), cells: [{ arm: 'konductor-adaptive-v5q', task: T, runs: 2, mean: 1, aa: true }, { arm: 's1b', task: T, runs: 2, mean: 1 }, { arm: 'konductor-adaptive-v5q', task: C, runs: 2, mean: 1, aa: true }, { arm: 's1b', task: C, runs: 2, mean: 1 }] };
  const r = report(runs, base, tmp(), m);
  assert.match(r, /## Document shape/);
  assert.match(r, /\| t6-req-data-export \| s1b \| 2 \| 0 \| 1 \| 1\.5 \|/, 'stories, scope in sections 1 to 3, template headings a run');
  assert.match(r, /\| t6-twin-data-export-stories \| pass 9 A\/A \| 2 \| 2 \| 0 \| 0 \|/);
  // Fable 2026-12-04: on the control, fewer than 11 of 12 story-shaped runs in any arm is a flag; on t6 the shape is not a guard
  assert.match(r, /FLAG: s1b wrote user stories in 1 of 2 t6-twin-data-export-stories runs, under 11 of 12 \(the request asks for stories\)/);
  assert.doesNotMatch(r, /FLAG: pass 9/);
  assert.doesNotMatch(r, /FLAG: .* t6-req-data-export/);
});

test('t12 writers spawned: team or solo per arm, and a flag on an arm that goes solo more often than pass 9 (Fable on S4+S6, 2026-12-04)', () => {
  const runs = tmp(); const base = tmp();
  const T = 't12-parallel-backlog';
  const team = { spawns: ['Implement backlog item A1 as package pkg-A1', 'Implement backlog item A2 as package pkg-A2', 'Review three finished, not-yet-merged packages'] };
  // S6 r1 and r6: a review and a re-review of the solo work, no writer
  const solo = { spawns: ['Review (findings only, write nothing in the repository) the finished work', 'Re-review, write nothing in the repository, two fixes'] };
  seedRuns(path.join(base, 'runs', 'V5Q'), T, 'konductor-adaptive-v5q', [team, team, team]);
  seedRuns(runs, T, 'ctx-s6', [team, solo, { spawns: [] }]);
  const m = { ...load('ctx-s4-s6'), cells: [{ arm: 'ctx-s6', task: T, runs: 3, mean: 1 }], scopeTests: {} };
  const r = report(runs, base, tmp(), m);
  assert.match(r, /## Writers spawned \(team or solo\)/);
  assert.match(r, /\| t12-parallel-backlog \| pass 9 \(v5q\) \| 3 \| 3 \| 0 \| 2 \|/, 'pass 9: 3 team runs, 2 writers each (the reviewer is not a writer)');
  assert.match(r, /\| t12-parallel-backlog \| ctx-s6 \| 3 \| 1 \| 2 \| 0\.7 \|/);
  assert.match(r, /FLAG: ctx-s6 went solo in 2 of 3 t12-parallel-backlog runs, above pass 9's 0 of 3/);
  // no flag when the arm goes solo no more often than pass 9
  seedRuns(runs, T, 'ctx-s6', [team, team, team]);
  assert.doesNotMatch(report(runs, base, tmp(), m), /FLAG:/);
  // a task that asks for no team has no section
  assert.doesNotMatch(report(runs, base, tmp(), { ...m, cells: [{ arm: 'ctx-s6', task: 't6-req-data-export', runs: 1, mean: 1 }] }), /Writers spawned/);
});

test('#435 report: per run credits and review rounds (main and helper loads), judged on the max: no run over pass 9\'s largest run on the task, none past maxRounds', () => {
  const runs = tmp(); const base = tmp();
  const m = { ...load('skillpr-435'), cells: [{ arm: 'konductor-adaptive-v5q', task: 't2', runs: 1, mean: 1, aa: true }, { arm: 'skillpr-435', task: 't2', runs: 2, mean: 1 }] };
  seedRuns(path.join(base, 'runs', 'V5Q'), 't2', 'konductor-adaptive-v5q', [{ credits: 26 }]);
  seedRuns(runs, 't2', 'konductor-adaptive-v5q', [{ credits: 30 }]);
  seedRuns(runs, 't2', 'skillpr-435', [{ credits: 18, loads: ['adversarial-design-review'] }, { credits: 31, loads: ['adversarial-design-review', 'adversarial-design-review'], helperLoads: ['adversarial-design-review', 'design-evaluation', 'adversarial-design-review'] }]);
  const r = report(runs, base, tmp(), m);
  assert.match(r, /## Per run \(judged on the max\)/);
  assert.match(r, /Review rounds: loads of adversarial-design-review or design-quality-check, the main session's and its helpers'/);
  assert.match(r, /\| t2 \| skillpr-435 \| 2 \| 70 \| 31 \| 2 \| 4 \| 30 \|/, 'main 2, with helpers 4; the bar is pass 9\'s largest t2 run, 30 (this test\'s A/A over the v5q 26)');
  assert.match(r, /not ready: a run over pass 9's largest run on its task \(t2: 31 over 30\), max review rounds 4 \(past 3\)/);
  seedRuns(runs, 't2', 'skillpr-435', [{ credits: 18, loads: ['adversarial-design-review'] }, { credits: 22, loads: ['design-quality-check'], helperLoads: ['design-quality-check'] }]);
  assert.match(report(runs, base, tmp(), m), /ready on the max: no run over pass 9's largest run on its task \(t2: 30\), max review rounds 2 \(none past 3\)/);
});

test('#435 report: a task with no pass 9 run says its credit bar is not read; the cell keeps its hidden-test result', () => {
  const runs = tmp();
  const m = { ...load('skillpr-435'), cells: [{ arm: 'skillpr-435', task: 't2', runs: 2, mean: 1 }] };
  seedRuns(runs, 't2', 'skillpr-435', [{ credits: 18, hidden: 7 }, { credits: 42, hidden: 9 }]);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /\| t2 \| skillpr-435 \| 2 \| 90 \| 42 \| 0 \| 0 \| n\/a \|/, 'its row keeps the hidden-test result');
  assert.match(r, /not ready: no pass 9 run of t2, so its credit bar cannot be read; max review rounds 0$/m);
  assert.match(r, /\| t2 \| skillpr-435 \| 2 \| 80 \|/, 'the cell mean counts it: (70 + 90) / 2');
});

test('skillpr-435-retest and skillpr-436-retest (Fable 2026-12-05): doc-ready only, read with the first tests\' runs, caps 220 and 165 at start, after pr427-retest', () => {
  const a = load('skillpr-435-retest'); const b = load('skillpr-436-retest'); const a0 = load('skillpr-435'); const b0 = load('skillpr-436');
  const D = 't2-dr-doc-ready-for-review';
  assert.deepEqual(cells(a).map(([task, arm]) => `${arm} ${task}`), ['konductor-adaptive-v5q', 'skillpr-435', 'konductor-adaptive-v5q', 'skillpr-435', 'konductor-adaptive-v5q', 'skillpr-435'].map((x) => `${x} ${D}`));
  assert.equal(a.cells.find((c) => c.arm === 'konductor-adaptive-v5q').aa, true);
  assert.deepEqual(cells(b).map(([task, arm]) => `${arm} ${task}`), Array(3).fill(`skillpr-436 ${D}`));
  assert.deepEqual([a.cap, a.capAtStart, b.cap, b.capAtStart], [220, true, 165, true]);
  assert.deepEqual(after(a), ['/var/tmp/konductor-pr427-retest']);
  assert.deepEqual(after(b), ['/var/tmp/konductor-skillpr-435-retest'], '#436 reads #435\'s retest runs, so it follows it');
  assert.deepEqual(a.arms, a0.arms); assert.deepEqual(b.arms, b0.arms); assert.deepEqual(a.base, a0.base);
  assert.deepEqual([a.runLimit, a.runFloor, b.runLimit, b.runFloor], [50, 55, 50, 55]);
  assert.deepEqual(a.readAgainst.map((e) => `${e.test} ${e.arm}`), ['skillpr-435 konductor-adaptive-v5q', 'skillpr-435 skillpr-435']);
  assert.deepEqual(b.readAgainst.map((e) => `${e.test} ${e.arm}`), ['skillpr-435 skillpr-435', 'skillpr-435-retest skillpr-435', 'skillpr-436 skillpr-436']);
  assert.deepEqual(a.report.perRun, { arms: ['skillpr-435'], skills: ['adversarial-design-review', 'design-quality-check'], maxRounds: 2 });
  assert.equal(b.report.scriptCalls, 'score.py');
  // the measured doc-ready means (Fable: pass 9 A/A 37.9, #435 18.5, #436 24.1) with the 1.2 factor fit each cap
  for (const p of [a, b]) assert.ok(forecast(p).withFactor <= p.cap, `${p.study}: ${JSON.stringify(forecast(p))}`);
  assert.notEqual(a.folder, a0.folder); assert.notEqual(b.folder, b0.folder);
});

test('#435 retest report: the first test\'s runs of the same arm join the per-run bar; #436 retest: score.py calls counted with its first runs', () => {
  const runs = tmp(); const first = tmp(); const D = 't2-dr-doc-ready-for-review';
  const m = { ...load('skillpr-435-retest'), readAgainst: [{ folder: first, arm: 'konductor-adaptive-v5q', label: 'pass 9 A/A (first test)' }, { folder: first, arm: 'skillpr-435', label: '#435 (first test)' }] };
  seedRuns(first, D, 'konductor-adaptive-v5q', [{ credits: 42.1 }, { credits: 33.7 }]);
  seedRuns(first, D, 'skillpr-435', [{ credits: 13.7 }, { credits: 43, loads: ['design-quality-check', 'design-quality-check', 'design-quality-check'] }]);
  seedRuns(runs, D, 'konductor-adaptive-v5q', [{ credits: 30 }]);
  seedRuns(runs, D, 'skillpr-435', [{ credits: 20, loads: ['design-quality-check'] }]);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /\| t2-dr-doc-ready-for-review \| #435 \(first test\) \| 2 \| 70 \| 43 \| 3 \| 3 \| 42\.1 \|/, 'the first test\'s #435 runs are judged too, against pass 9\'s largest doc-ready run (42.1, first test)');
  assert.match(r, /not ready: a run over pass 9's largest run on its task \(t2-dr-doc-ready-for-review: 43 over 42\.1\), max review rounds 3 \(past 2\)/);
  const runs6 = tmp(); const first6 = tmp();
  const m6 = { ...load('skillpr-436-retest'), readAgainst: [{ folder: first6, arm: 'skillpr-436', label: '#436 (first test)' }] };
  seedRuns(first6, D, 'skillpr-436', [{ calls: ['python3 score.py'] }, { calls: ['python3 score.py'] }, { calls: ['python3 score.py'] }, {}]);
  seedRuns(runs6, D, 'skillpr-436', [{ calls: ['python3 score.py'] }, { calls: ['python3 score.py'] }, { calls: ['python3 score.py'] }]);
  assert.match(report(runs6, tmp(), tmp(), m6), /score\.py called in 6 of 7 runs \(skillpr-436, t2-dr-doc-ready-for-review; with #436 \(first test\)\)/);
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

// ---- the #433 retest (Fable 2026-12-05, reports/pr433-review-fable-2026-12-05.md): the selection fixture holds the documents ----

const { namedPaths, SELECTION_FIXTURE } = require('../../cap/trigger.js');

// D-380: also the three other skills whose frozen requests name files (36 of their 50 requests in all five skills).
test('selection tasks run on trigger-docs, which holds every file and folder the frozen requests of the five file-naming skills name (the requests unchanged)', () => {
  assert.equal(SELECTION_FIXTURE, 'trigger-docs');
  for (const s of ['design-quality-check', 'doc-accuracy-analyzer', 'adversarial-design-review', 'threat-modeling', 'verification']) {
    const set = JSON.parse(fs.readFileSync(path.join(__dirname, '../../baselines', s, 'selection.json'), 'utf8'));
    const dir = tmp();
    const made = writeTasks({ name: s, set, dir });
    assert.equal(made.length, 10);
    for (const { taskId, query } of made) {
      const task = JSON.parse(fs.readFileSync(path.join(dir, `${taskId}.json`), 'utf8'));
      assert.equal(task.fixture, 'trigger-docs', taskId);
      assert.equal(task.prompt, query.text, 'the request text is the frozen one');
      // 12-21: a request that asks for a new file ("save to docs/design/shortener.md", "Put it in adr/0012-websockets.md",
      // from row 71's re-authored sets) names a path that must not exist yet; every other named path must.
      const outputs = [...task.prompt.matchAll(/(?:save (?:it )?to|put it in|write it to) (\S+?)[.,;]?(?=\s|$)/gi)].map((m) => m[1]);
      for (const p of namedPaths(task.prompt)) {
        const there = fs.existsSync(path.join(dir, 'fixtures', 'trigger-docs', p));
        if (outputs.includes(p)) assert.ok(!there, `${taskId} asks for a new ${p}, which the fixture already has`);
        else assert.ok(there, `${taskId} names ${p}, which the fixture lacks`);
      }
    }
    assert.ok(fs.existsSync(path.join(dir, 'fixtures', 'trigger-docs', '.bench-answer-key.md')));
  }
});

test('namedPaths: files with an extension and folders ending in /, never a URL', () => {
  assert.deepEqual(namedPaths('check docs/rfc/0042-cache-layer.md and proposal.md, results in perf/ before Thursday'), ['docs/rfc/0042-cache-layer.md', 'proposal.md', 'perf/']);
  assert.deepEqual(namedPaths('see https://example.com/a.md and the README'), []);
  assert.deepEqual(namedPaths("'kinesis supports 10k records/sec per shard'"), []);
});

test('selection report: a run whose request names a file missing from its workspace is a test error (no document), not a skill miss', () => {
  const runs = tmp();
  const task = 'trg-skill-s-s-sel-load-0';
  const m = { study: 'x', base: { arm: 'p9', vanilla: 'v', benchSha: 'nope' }, scopeTests: {}, cells: [
    { arm: 'p9', task, runs: 2, mean: 1, selection: 's' }] };
  const put = (rep, files, loaded) => {
    const d = path.join(runs, task, 'p9', `r${rep}`, 'p9', task, String(rep));
    fs.mkdirSync(path.join(d, 'workspace'), { recursive: true });
    for (const f of files) { fs.mkdirSync(path.dirname(path.join(d, 'workspace', f)), { recursive: true }); fs.writeFileSync(path.join(d, 'workspace', f), 'x'); }
    fs.writeFileSync(path.join(d, 'prompt.txt'), 'Is docs/design/a.md ready for review?');
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ status: 'error', flags: ['earlyStopped'], credits: 1, capInvocation: {}, skillsLoaded: loaded.map((name) => ({ name })), triggerQuery: { queryId: 'sel-load-0', expect: 'load', rep } }));
  };
  put(1, [], []);
  put(2, ['docs/design/a.md'], ['s']);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /\| s \| sel-load-0 \| load \| p9 \| no document \(test error: docs\/design\/a\.md missing\) \| - \| 1 \|/);
  assert.match(r, /\| s \| sel-load-0 \| load \| p9 \| yes \| - \| 1 \|/);
  assert.match(r, /\| p9 \| 1 of 1 \| 0 of 0 \| 1 \| 1 \| 1 \|/, 'the test error is counted apart, not in load right');
});

test('skillpr-433-retest: the same 80 runs on trigger-docs, after skillpr-436, cap at start (--cap, at most 184), forecast about 100', () => {
  const a = load('skillpr-433-full'); const r = load('skillpr-433-retest');
  assert.equal(cells(r).length, 80);
  assert.deepEqual(r.cells.map((c) => `${c.arm} ${c.task} ${c.runs} ${c.selection}`), a.cells.map((c) => `${c.arm} ${c.task} ${c.runs} ${c.selection}`));
  assert.deepEqual(r.arms, a.arms, 'the same #433 arm');
  assert.deepEqual(r.base, a.base);
  assert.deepEqual(after(r), ['/var/tmp/konductor-skillpr-436']);
  assert.equal(r.folder, '/var/tmp/konductor-skillpr-433-retest');
  assert.equal(r.capAtStart, true); assert.equal(r.cap, 184);
  assert.equal(r.fitGate, undefined, 'priced from the full run, not the pilot');
  assert.equal(r.runLimit, 15); assert.equal(r.runFloor, 16.5);
  assert.equal(r.earlyStopFloor, 2.3, 'an early stop counts at least the price meter\'s 2.3 a run (Fable 2026-12-05)');
  const f = forecast(r);
  assert.ok(f.expected >= 90 && f.expected <= 110, `expected ${f.expected}`);
  assert.ok(f.withFactor <= r.cap);
});

test('earlyFloor: the plan\'s earlyStopFloor, or the set\'s largest finished run when larger; none without the field; early stops are not finished runs', () => {
  const runs = tmp();
  const put = (n, r) => { const d = path.join(runs, `t${n}`, 'a', 'r1', 'a', `t${n}`, '1'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify(r)); };
  const m = { earlyStopFloor: 2.3, cells: [] };
  assert.equal(earlyFloor(runs, m), 2.3);
  put(1, { credits: 1.9, creditsCensored: false });
  put(2, { credits: null, creditsCensored: true, creditsCharged: 9 });
  assert.equal(earlyFloor(runs, m), 2.3, 'a finished 1.9 and an early stop do not raise it');
  put(3, { credits: 3.1, creditsCensored: false });
  assert.equal(earlyFloor(runs, m), 3.1);
  assert.equal(earlyFloor(runs, { cells: [] }), null, 'a plan without earlyStopFloor keeps the runner default');
});

const ctxScript = () => fs.readFileSync(path.join(__dirname, '../../ops/workspace/run-ctx-test.sh'), 'utf8');

test('ctx-s25b (Fable 2026-12-05): t12 x6 of #545 after its revert with #546, read against ctx-s25 x6 and its pass 9 A/A x4, cap 420 at start', () => {
  const m = load('ctx-s25b'); const old = load('ctx-s1-s25');
  assert.deepEqual(cells(m).map(([task, arm, rep]) => `${arm} ${task} ${rep}`), [1, 2, 3, 4, 5, 6].map((r) => `ctx-s25b t12-parallel-backlog ${r}`));
  assert.equal(m.cap, 420); assert.equal(m.capAtStart, true, 'a start needs --cap (at most 420)');
  assert.match(ctxScript(), /^ {2}ctx-s25b\) CAP_MAX=420 ;;/m);
  assert.deepEqual(after(m), [], 'a stopped test it ran after would hold it forever');
  assert.deepEqual(m.base, old.base, 'the same pass 9 baseline as ctx-s25');
  // the reference runs of 12-04: the A/A range is ctx-s1-s25's pass 9 A/A cell, ctx-s25's runs are a report row
  assert.equal(m.aaFrom, `${old.folder}/runs`);
  assert.deepEqual(m.readAgainst.map((e) => `${e.test} ${e.arm}`), ['ctx-s1-s25 ctx-s25']);
  // ctx-s25's largest t12 run was 80.4, so the same hard limit as ctx-s1-s25; 6 x 60.6 fits the cap
  assert.deepEqual([m.runLimit, m.runFloor, m.stopAfter, m.stopPoints], [old.runLimit, old.runFloor, 4, 10]);
  assert.ok(forecast(m).withFactor <= m.cap, JSON.stringify(forecast(m)));
  assert.equal(m.arms[0].name, 'ctx-s25b'); assert.equal(m.arms[0].with, 'v5q');
  assert.match(m.arms[0].draft, /^c023f7ab0[0-9a-f]{31}$/); assert.equal(m.arms[0].branch, 'crew/mate/ctx-arm-s25b');
  assert.notEqual(m.folder, old.folder);
});

test('pr427-final (Fable 2026-12-05): the pr427-retest plan with the arm rebuilt from #427 head cec3827b4, in a fresh folder, cap 190 at start', () => {
  const m = load('pr427-final'); const old = load('pr427-retest');
  assert.deepEqual(cells(m), cells(old), 'the same 8 runs, interleaved');
  assert.equal(m.cap, 190); assert.equal(m.capAtStart, true);
  assert.match(ctxScript(), /^ {2}pr427-final\) CAP_MAX=190 ;;/m);
  assert.deepEqual(after(m), []);
  for (const k of ['base', 'runLimit', 'runFloor', 'forecastFactor', 'stopAfter', 'stopPoints', 'driftPoints', 'report', 'order']) assert.deepEqual(m[k], old[k], k);
  assert.equal(m.arms[0].name, 'pr427');
  assert.match(m.arms[0].draft, /^831d24053[0-9a-f]{31}$/); assert.equal(m.arms[0].branch, 'crew/mate/pr427-arm-final');
  assert.notEqual(m.folder, old.folder, 'the old folder froze the arm of head 9780f7888');
});

// ---- the tests of the final text of #433, #435 and #436 (Fable 2026-12-05, reports/sage-fixes-review-fable-433-435-436-2026-12-05.md) ----

const { selectionArgs } = require('../../ops/prompt-fixes/ctxtest.js');
const { loadChecked } = require('../../cap/baselineformats.js');
const PAIR_SET = path.join(__dirname, '../../packs/konductor/suites/selection/skillpr-433-pair.policy-validation.json');

test('skillpr-433-pair: 10 requests of policy-validation paired with infra-validation, 2 runs a request and arm, 40 runs, on trigger-iac, cap 110 at start', () => {
  const m = load('skillpr-433-pair'); const old = load('skillpr-433-retest');
  assert.equal(cells(m).length, 40);
  assert.ok(m.cells.every((c) => c.selection === 'policy-validation' && c.pairWith === 'infra-validation' && c.runs === 2), 'each run reads both skills: a none request of one is a load request of the other');
  assert.deepEqual([...new Set(m.cells.map((c) => c.arm))], ['konductor-adaptive-v5q', 'skillpr-433']);
  assert.equal(m.cap, 110); assert.equal(m.capAtStart, true);
  assert.match(ctxScript(), /^ {2}skillpr-433-pair\) CAP_MAX=110 ;;/m);
  assert.deepEqual(after(m), []);
  for (const k of ['base', 'runLimit', 'runFloor', 'earlyStopFloor', 'forecastFactor', 'order']) assert.deepEqual(m[k], old[k], k);
  assert.ok(forecast(m).withFactor <= m.cap, JSON.stringify(forecast(m)));
  assert.equal(m.arms[0].name, 'skillpr-433'); assert.equal(m.arms[0].with, 'v5q');
  assert.match(m.arms[0].draft, /^d3b49c4e5[0-9a-f]{31}$/); assert.equal(m.arms[0].branch, 'crew/mate/skillpr-arm-433-final');
  assert.notEqual(m.folder, old.folder);
  assert.deepEqual(m.selectionSets, { 'policy-validation': { requests: 'bench/suites/selection/skillpr-433-pair.policy-validation.json', fixture: 'trigger-iac' } });
  // the request set passes the selection.json checks: 5 load (IAM files, IAM in the stack) and 5 none (stack checks, no IAM)
  const { data: set } = loadChecked('selection', PAIR_SET, { skill: 'policy-validation' });
  assert.deepEqual(['load', 'none'].map((k) => set.requests.filter((r) => r.expect === k).length), [5, 5]);
  assert.ok(set.requests.some((r) => r.expect === 'load' && /IAM policies in my CDK stack/.test(r.prompt)), 'the case the must-fix moved');
  // validate-tasks.js fixture rules: an answer key, and no internal reference (its hygiene scan matches the company name in a managed policy)
  const fx = path.join(__dirname, '../../packs/konductor/fixtures/trigger-iac');
  assert.ok(fs.existsSync(path.join(fx, '.bench-answer-key.md')));
  assert.doesNotMatch(fs.readFileSync(path.join(fx, 'lib', 'app-stack.ts'), 'utf8'), new RegExp('amaz' + 'on', 'i'));
  // every cell's task is one the set writes, and every file a request names is in the fixture
  const dir = tmp();
  const made = writeTasks({ name: 'policy-validation', set, dir, fixture: 'trigger-iac' });
  assert.deepEqual(new Set(made.map((t) => t.taskId)), new Set(m.cells.map((c) => c.task)));
  for (const { taskId } of made) {
    const task = JSON.parse(fs.readFileSync(path.join(dir, `${taskId}.json`), 'utf8'));
    assert.equal(task.fixture, 'trigger-iac');
    for (const p of namedPaths(task.prompt)) assert.ok(fs.existsSync(path.join(dir, 'fixtures', 'trigger-iac', p)), `${taskId} names ${p}, which the fixture lacks`);
  }
});

test('selectionArgs: a plan\'s selectionSets entry gives cap select its --requests file (under the checkout) and --fixture; none gives nothing', () => {
  const m = load('skillpr-433-pair');
  assert.deepEqual(selectionArgs('policy-validation', m), ['--requests', 'bench/suites/selection/skillpr-433-pair.policy-validation.json', '--fixture', 'trigger-iac']);
  // The frozen plan names the request file by its pre-move path; a checkout root maps it to the pack when that path is gone.
  const root = tmp();
  try {
    const rel = 'suites/selection/skillpr-433-pair.policy-validation.json';
    fs.mkdirSync(path.dirname(path.join(root, 'bench/packs/konductor', rel)), { recursive: true });
    fs.writeFileSync(path.join(root, 'bench/packs/konductor', rel), '[]');
    assert.equal(selectionArgs('policy-validation', m, root)[1], path.join(root, 'bench/packs/konductor', rel), 'after the move');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  const before = tmp();
  try {
    const rel = 'suites/selection/skillpr-433-pair.policy-validation.json';
    fs.mkdirSync(path.dirname(path.join(before, 'bench', rel)), { recursive: true });
    fs.writeFileSync(path.join(before, 'bench', rel), '[]');
    assert.equal(selectionArgs('policy-validation', m, before)[1], path.join(before, 'bench', rel), 'a checkout from before the move keeps its path');
  } finally { fs.rmSync(before, { recursive: true, force: true }); }
  assert.deepEqual(selectionArgs('design-quality-check', load('skillpr-433-retest')), []);
});

test('cap select --write-tasks --fixture: the tasks name that fixture and carry its files; an unknown fixture is refused', () => {
  const { cmdSelect } = require('../../cap/selectrun.js');
  const repo = path.join(__dirname, '../../..');
  const dir = path.join(tmp(), 'tasks');
  const log = console.log; console.log = () => {};
  try { cmdSelect({ skill: 'policy-validation', 'repo-root': repo, requests: PAIR_SET, fixture: 'trigger-iac', 'write-tasks': dir }); } finally { console.log = log; }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 10);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8')).fixture, 'trigger-iac');
  assert.ok(fs.existsSync(path.join(dir, 'fixtures', 'trigger-iac', 'lib', 'app-stack.ts')));
  assert.throws(() => cmdSelect({ skill: 'policy-validation', 'repo-root': repo, requests: PAIR_SET, fixture: 'no-such-fixture', 'write-tasks': path.join(tmp(), 't') }), /no-such-fixture/);
  // bench.js checks flags before the command runs: --fixture must be a known flag of cap select (the plan check stopped on it)
  assert.ok(require('../lib/cli-flags.js').FLAGS['cap select'].includes('fixture'));
});

test('selection report, pairWith: each run also reads the paired skill with the expectation flipped, and a per-skill table counts both', () => {
  const runs = tmp();
  const m = { study: 'x', base: { arm: 'p9', vanilla: 'v', benchSha: 'nope' }, scopeTests: {}, cells: [
    { arm: 'p9', task: 'tl', runs: 1, mean: 1, selection: 'pv', pairWith: 'iv' },
    { arm: 'p9', task: 'tn', runs: 1, mean: 1, selection: 'pv', pairWith: 'iv' }] };
  const put = (task, expect, loaded) => {
    const d = path.join(runs, task, 'p9', 'r1', 'p9', task, '1');
    fs.mkdirSync(path.join(d, 'workspace'), { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ status: 'error', flags: ['earlyStopped'], credits: 1, capInvocation: {}, skillsLoaded: loaded.map((name) => ({ name })), triggerQuery: { queryId: task, expect, rep: 1 } }));
  };
  put('tl', 'load', ['pv']);
  put('tn', 'none', ['pv']);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /\| pv \| tl \| load \| p9 \| yes \|/);
  assert.match(r, /\| iv \| tl \| none \| p9 \| no \|/);
  assert.match(r, /\| iv \| tn \| load \| p9 \| no \|/);
  assert.match(r, /\| pv \| p9 \| 1 of 1 \| 0 of 1 \|/);
  assert.match(r, /\| iv \| p9 \| 0 of 1 \| 1 of 1 \|/);
});

test('skillpr-435-final: 5 #435 runs on head 391b7812a and 3 new pass 9 A/A runs, interleaved, read with the first test\'s 2 pass 9 runs only, cap 280 at start', () => {
  const m = load('skillpr-435-final'); const old = load('skillpr-435-retest');
  const D = 't2-dr-doc-ready-for-review';
  assert.deepEqual(cells(m).map(([task, arm, rep]) => `${arm} ${task} ${rep}`), [
    'konductor-adaptive-v5q 1', 'skillpr-435 1', 'konductor-adaptive-v5q 2', 'skillpr-435 2', 'konductor-adaptive-v5q 3', 'skillpr-435 3', 'skillpr-435 4', 'skillpr-435 5',
  ].map((x) => x.replace(' ', ` ${D} `)));
  assert.equal(m.cells.find((c) => c.arm === 'konductor-adaptive-v5q').aa, true);
  assert.equal(m.cap, 280); assert.equal(m.capAtStart, true);
  assert.match(ctxScript(), /^ {2}skillpr-435-final\) CAP_MAX=280 ;;/m);
  assert.deepEqual(after(m), []);
  for (const k of ['base', 'runLimit', 'runFloor', 'forecastFactor', 'stopAfter', 'stopPoints', 'driftPoints', 'report', 'order']) assert.deepEqual(m[k], old[k], k);
  assert.deepEqual(m.readAgainst.map((e) => `${e.test} ${e.arm}`), ['skillpr-435 konductor-adaptive-v5q'], 'the old #435 runs ran on 48c81278e, not the final text');
  assert.ok(forecast(m).withFactor <= m.cap, JSON.stringify(forecast(m)));
  assert.equal(m.arms[0].name, 'skillpr-435');
  assert.match(m.arms[0].draft, /^01f3245ba[0-9a-f]{31}$/); assert.equal(m.arms[0].branch, 'crew/mate/skillpr-arm-435-final');
  assert.notEqual(m.folder, old.folder);
});

test('skillpr-436-final: 5 #436 runs on head e62061852, read against skillpr-435-final\'s #435 runs, score.py calls counted, cap 185 at start, after skillpr-435-final', () => {
  const m = load('skillpr-436-final'); const old = load('skillpr-436-retest'); const a = load('skillpr-435-final');
  assert.deepEqual(cells(m).map(([task, arm]) => `${arm} ${task}`), Array(5).fill('skillpr-436 t2-dr-doc-ready-for-review'));
  assert.equal(m.cap, 185); assert.equal(m.capAtStart, true);
  assert.match(ctxScript(), /^ {2}skillpr-436-final\) CAP_MAX=185 ;;/m);
  assert.deepEqual(after(m), [a.folder], 'it reads the #435 final-text runs, so it follows them');
  for (const k of ['base', 'runLimit', 'runFloor', 'forecastFactor', 'stopAfter', 'stopPoints', 'driftPoints', 'report']) assert.deepEqual(m[k], old[k], k);
  assert.deepEqual(m.readAgainst.map((e) => `${e.test} ${e.arm}`), ['skillpr-435-final skillpr-435']);
  assert.ok(forecast(m).withFactor <= m.cap, JSON.stringify(forecast(m)));
  assert.equal(m.arms[0].name, 'skillpr-436');
  assert.match(m.arms[0].draft, /^357d3ff34[0-9a-f]{31}$/); assert.equal(m.arms[0].branch, 'crew/mate/skillpr-arm-436-final');
  assert.notEqual(m.folder, old.folder);
});

// ---- pr427-more (owner 2026-12-05): 7 more runs an arm of pr427-final, so 10 against 10 with its 3 + 3 ----

const { remaining, lastRunCap } = require('../../ops/prompt-fixes/ctxtest.js');

test('pr427-more (owner 2026-12-05): pr427-final\'s arms and task, 7 runs an arm as r4 to r10, interleaved, cap 380 at start, every run starts', () => {
  const m = load('pr427-more'); const old = load('pr427-final');
  const c = cells(m);
  assert.equal(c.length, 14);
  assert.deepEqual(c.slice(0, 3), [['t8-bug-retry-storm', 'konductor-adaptive-v5q', 4], ['t8-bug-retry-storm', 'pr427', 4], ['t8-bug-retry-storm', 'konductor-adaptive-v5q', 5]]);
  assert.deepEqual(c.at(-1), ['t8-bug-retry-storm', 'pr427', 10], 'r4 to r10: no replicate of pr427-final\'s r1 to r3');
  assert.equal(m.cap, 380); assert.equal(m.capAtStart, true);
  assert.match(ctxScript(), /^ {2}pr427-more\) CAP_MAX=380 ;;/m);
  assert.deepEqual(after(m), []);
  for (const k of ['base', 'arms', 'runLimit', 'runFloor', 'forecastFactor', 'stopAfter', 'stopPoints', 'driftPoints', 'order']) assert.deepEqual(m[k], old[k], k);
  assert.deepEqual(m.cells.map((x) => `${x.arm} ${x.task} ${x.runs} ${x.mean}`), ['konductor-adaptive-v5q t8-bug-retry-storm 7 23.9', 'pr427 t8-bug-retry-storm 7 23.9']);
  assert.equal(forecast(m).expected, 334.6);
  const l = lastRunCap(m);
  assert.equal(l.floor, 44); assert.ok(l.cap <= m.cap, `the last run starts: ${JSON.stringify(l)}`);
  assert.deepEqual(m.readAgainst.map((e) => `${e.test} ${e.arm}`), ['pr427-final konductor-adaptive-v5q', 'pr427-final pr427']);
  assert.equal(m.report.testFirst, true); assert.equal(m.report.runByRun, true);
  assert.notEqual(m.folder, old.folder);
});

test('repFrom: the runs and the credits left count from the plan\'s first replicate', () => {
  const m = { cells: [{ task: 't', arm: 'a', runs: 2, mean: 10 }, { task: 't', arm: 'b', runs: 2, mean: 10 }], order: 'interleave', repFrom: 4, forecastFactor: 1 };
  assert.deepEqual(cells(m).map((x) => x[2]), [4, 4, 5, 5]);
  assert.deepEqual(cells({ ...m, order: undefined }).map((x) => x[2]), [4, 5, 4, 5]);
  const runs = tmp();
  fs.mkdirSync(path.join(runs, 't', 'a'), { recursive: true });
  fs.writeFileSync(path.join(runs, 't', 'a', 'r4.done'), '');
  assert.equal(remaining(runs, m), 30, 'r4 of a is done; r1 marks would not count');
  assert.deepEqual(cells({ ...m, repFrom: undefined }).map((x) => x[2]), [1, 1, 2, 2]);
});

test('report.runByRun: each arm\'s runs with its readAgainst runs, pooled, with hidden tests and test first run by run', () => {
  const runs = tmp(); const first = tmp(); const T = 't8-bug-retry-storm';
  const m = { ...load('pr427-more'), readAgainst: [{ folder: first, arm: 'konductor-adaptive-v5q', label: 'pass 9 A/A (pr427-final)' }, { folder: first, arm: 'pr427', label: 'pr427 (pr427-final)' }] };
  const tf = ['echo 1 > test/a.test.js', 'echo 1 > src/a.js']; const cf = ['echo 1 > src/a.js', 'echo 1 > test/a.test.js'];
  seedRuns(first, T, 'konductor-adaptive-v5q', [{ hidden: 9, calls: tf }, { hidden: 10, calls: cf }]);
  seedRuns(first, T, 'pr427', [{ hidden: 10, calls: tf }]);
  seedRuns(runs, T, 'konductor-adaptive-v5q', [{ hidden: 8, calls: tf }]);
  seedRuns(runs, T, 'pr427', [{ hidden: 10, calls: tf }, { hidden: 10 }]);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /## Run by run, with pass 9 A\/A \(pr427-final\), pr427 \(pr427-final\)/);
  assert.match(r, /\| t8-bug-retry-storm \| konductor-adaptive-v5q \| 3 \| 90 \| 2 of 3 \| 90 T, 100 C, 80 T \|/);
  assert.match(r, /\| t8-bug-retry-storm \| pr427 \| 3 \| 100 \| 2 of 2 \| 100 T, 100 T, 100 - \|/);
});

// ---- skillpr-433-iam (Fable 2026-12-05, pr433-pair-verdict-fable-2026-12-05.md): the 4 plain IAM requests of skillpr-433-pair ----

test('skillpr-433-iam: the 4 IAM requests of skillpr-433-pair, 3 runs a request and arm, 24 runs, on trigger-iac, cap 50 at start, every run starts', () => {
  const m = load('skillpr-433-iam'); const old = load('skillpr-433-pair');
  assert.equal(cells(m).length, 24);
  const tasks = ['file-0', 'file-1', 'files-4', 'cdk-2'].map((k) => `trg-skill-policy-validation-pair-iam-${k}`);
  assert.deepEqual(new Set(m.cells.map((c) => c.task)), new Set(tasks), 'the three dead requests (cdk-3, enc-5, public-8) and the stack checks are out');
  assert.ok(m.cells.every((c) => c.selection === 'policy-validation' && c.pairWith === 'infra-validation' && c.runs === 3 && c.mean === 1.5));
  assert.deepEqual([...new Set(m.cells.map((c) => c.arm))], ['konductor-adaptive-v5q', 'skillpr-433']);
  assert.equal(m.cap, 50); assert.equal(m.capAtStart, true);
  assert.match(ctxScript(), /^ {2}skillpr-433-iam\) CAP_MAX=50 ;;/m);
  assert.deepEqual(after(m), []);
  for (const k of ['base', 'selectionSets', 'forecastFactor', 'order']) assert.deepEqual(m[k], old[k], k);
  assert.equal(m.earlyStopFloor, 1.8, 'Fable: worst 1.8 a run');
  assert.equal(forecast(m).expected, 36); assert.ok(forecast(m).withFactor <= m.cap, JSON.stringify(forecast(m)));
  const l = lastRunCap(m);
  assert.ok(l.cap <= m.cap, `the last run starts: ${JSON.stringify(l)}`);
  assert.equal(m.arms[0].name, 'skillpr-433'); assert.equal(m.arms[0].with, 'v5q');
  assert.match(m.arms[0].draft, /^26b8eef7d[0-9a-f]{31}$/, 'the draft of head 4687107e2 (after Sage pass 4)'); assert.equal(m.arms[0].branch, 'crew/mate/skillpr-arm-433-iam');
  assert.notEqual(m.folder, old.folder);
  assert.match(m._comment, /7 of 10/, 'the manifest says why the absolute bar is dropped');
});
