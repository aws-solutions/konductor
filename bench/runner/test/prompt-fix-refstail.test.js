// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/prompt-fixes/refstail.js, the free helper of study T (run-study-t.sh): the 40 cells and their forecast, the gate that reads the
// report of study R, the arm specs (study R's trees and the frozen arm), the refused-read check and the pass-bar reading of the runs.
// A synthetic report and synthetic streams stand in. No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const T = require('../../ops/prompt-fixes/refstail.js');
const { mkScratch } = require('./scratch.js');

const manifest = T.loadManifest();
const rManifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'packs', 'konductor', 'suites', 'references-read-split.manifest.json'), 'utf8'));
const ids = Object.keys(manifest.tasks);

// ---- cells and forecast ----

test('cells: 40 runs, each once; per task the split arm 3 reps and the baseline 1; the baseline comes right after the first split rep of its task', () => {
  const cells = T.cells(manifest);
  assert.equal(cells.length, 40);
  assert.equal(new Set(cells.map((c) => `${c.task} ${c.arm} ${c.rep}`)).size, 40);
  for (const id of ids) {
    assert.deepEqual(cells.filter((c) => c.task === id && c.arm === 'refs-tail-split').map((c) => c.rep), [1, 2, 3], id);
    assert.deepEqual(cells.filter((c) => c.task === id && c.arm === 'refs-tail-base').map((c) => c.rep), [1], id);
  }
  assert.deepEqual(cells.slice(0, 3).map((c) => `${c.arm}:${c.task}:${c.rep}`), [`refs-tail-split:${ids[0]}:1`, `refs-tail-base:${ids[0]}:1`, `refs-tail-split:${ids[1]}:1`]);
  const reps = cells.map((c) => c.rep);
  assert.deepEqual(reps, [...reps].sort((a, b) => a - b), 'rep order');
});

test('forecast: 40 runs, mid 140, high 224, worst case 280 of the cap 300 at a limit of 7', () => {
  const f = T.forecast(manifest);
  assert.deepEqual([f.runs, f.mid, f.high, f.worst, f.limit, f.cap], [40, 140, 224, 280, 7, 300]);
});

test('the frozen arm hash, the skills commit and the server commit are read from the manifest of study R, never pinned here', () => {
  assert.equal(T.baseHash(), rManifest.source.baseArmHash);
  assert.equal(JSON.stringify(manifest).includes(rManifest.source.baseArmHash), false, 'the tail manifest holds no copy of the hash');
  assert.equal(JSON.stringify(manifest).includes(rManifest.source.skillsSha), false);
  assert.equal(T.refsSource().skills.length, 5);
});

// ---- the gate ----

const report = (over = {}) => ({
  decision: { key: 'works', text: 'WORKS: 5 of 6 loaded runs read a reference file' },
  table: [
    { arm: 'refs-split-fs', loaded: 6, okRuns: { fs: 4, get_skill: 0 } },
    { arm: 'refs-split-get', loaded: 6, okRuns: { fs: 0, get_skill: 5 } },
    { arm: 'refs-split-readable', loaded: 3, okRuns: { fs: 3, get_skill: 0 } },
    ...(over.table || []),
  ],
  ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'table')),
});

test('gate: WORKS and the get_skill route read in at least half of the get arm runs gives the get arm', () => {
  const g = T.gate(report(), manifest);
  assert.equal(g.ok, true);
  assert.equal(g.arm, 'get');
  assert.equal(g.rArm, 'refs-split-get');
});

test('gate: WORKS with only the file-read route working gives the fs arm; the get arm runs read through the file tool do not count as the get route', () => {
  const r = report();
  r.table[1].okRuns = { fs: 6, get_skill: 1 };
  r.table[0].okRuns = { fs: 5, get_skill: 0 };
  const g = T.gate(r, manifest);
  assert.deepEqual([g.ok, g.arm, g.rArm], [true, 'fs', 'refs-split-fs']);
});

test('gate: study R reads scored with the shell parser count for the fs route (cd, ~ and a cat of the reference), so T sees shell reads before it runs', () => {
  const { analyze } = require('../../report/refs.js');
  const root = mkScratch('refstail-shell-');
  const ev = (update) => ({ type: 'sessionUpdate', data: { sessionId: 's', update: { ...update, _meta: { kiro: {} } } } });
  let n = 0;
  const call = (title, rawInput, message, kind) => { const toolCallId = `t${++n}`; return [ev({ sessionUpdate: 'tool_call', toolCallId, title, kind, rawInput }), ev({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput: { message } })]; };
  const ref = '- Control ID of this edge TLS standard: `EDGE-TLS-QJ7W-2291`\n'.repeat(20);
  for (const [arm, read] of [['refs-split-fs', true], ['refs-split-get', false]]) {
    for (let rep = 1; rep <= 3; rep++) {
      const dir = path.join(root, arm, 'k-architect', 'refs-split-edge-tls', String(rep));
      fs.mkdirSync(path.join(dir, 'workspace', 'docs'), { recursive: true });
      const events = [{ type: 'runStarted', data: { engine: 'v3' } },
        ...call('Tool Load', { id: 'tool::konductor-skills::get_skill' }, '{"loaded":[{"tool_id":"tool::konductor-skills::get_skill"}],"not_found":[]}'),
        ...call('@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name: 'iam-policy-design' } }, JSON.stringify({ name: 'iam-policy-design', content: '---\nname: iam-policy-design\n---\nbody' })),
        ...(read ? call('read it', { command: 'cd ~/.konductor/skills/iam-policy-design/references; cat security-controls.md' }, ref, 'execute') : []),
        { type: 'runFinished', data: { status: 'success', stopReason: 'end_turn', finalText: 'done' } }];
      fs.writeFileSync(path.join(dir, 'stream.jsonl'), events.map((x) => JSON.stringify(x)).join('\n') + '\n');
      fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ armId: arm, taskId: 'refs-split-edge-tls', replicate: rep, agent: 'k-architect', status: 'success', creditsCharged: 3 }));
      fs.writeFileSync(path.join(dir, 'workspace', 'docs', 'edge-security.md'), read ? 'Control ID EDGE-TLS-QJ7W-2291\n' : 'no id\n');
    }
  }
  const a = analyze([root], { manifest: rManifest });
  const fsRow = a.table.find((x) => x.arm === 'refs-split-fs');
  assert.deepEqual([fsRow.loaded, fsRow.okRuns.fs, fsRow.okRuns.shell], [3, 3, 3]);
  const g = T.gate({ decision: a.decision, table: a.table }, manifest);
  assert.deepEqual([g.ok, g.arm, g.rArm], [true, 'fs', 'refs-split-fs'], g.reason);
  fs.rmSync(root, { recursive: true, force: true });
});

test('gate: refuses, with the reason, when R is not WORKS, when no route reaches half of the loaded runs, when a report or an arm row is missing', () => {
  for (const key of ['mixed', 'refused', 'no-follow', 'inconclusive']) {
    const g = T.gate(report({ decision: { key, text: `${key.toUpperCase()}: stub` } }), manifest);
    assert.equal(g.ok, false, key);
    assert.match(g.reason, new RegExp(`study R decided ${key.toUpperCase()}, not WORKS`), key);
  }
  const low = report();
  low.table[0].okRuns = { fs: 2, get_skill: 0 };
  low.table[1].okRuns = { fs: 0, get_skill: 2 };
  const g = T.gate(low, manifest);
  assert.equal(g.ok, false);
  assert.match(g.reason, /no route read in at least half of the loaded runs/);
  assert.match(T.gate(null, manifest).reason, /no report of study R/);
  assert.match(T.gate({ decision: { key: 'works', text: '' }, table: [] }, manifest).reason, /no route read/);
});

// ---- the arms ----

test('armSpecs: the split arm is the R tree of the chosen route, the baseline the frozen arm; both under the T arm names', () => {
  const rr = mkScratch('refs-tail-rr-');
  const frozen = 'konductor-adaptive-v5q=dir:/x/frozen/tree';
  fs.writeFileSync(path.join(rr, 'arms.json'), JSON.stringify({ frozenArm: frozen, specs: { 'refs-split-fs': 'refs-split-fs=dir:/r/fs/tree', 'refs-split-get': 'refs-split-get=dir:/r/get/tree', 'refs-split-base': 'refs-split-base=dir:/x/frozen/tree' } }));
  assert.deepEqual(T.armSpecs(rr, 'refs-split-get'), { 'refs-tail-split': 'refs-tail-split=dir:/r/get/tree', 'refs-tail-base': 'refs-tail-base=dir:/x/frozen/tree' });
  assert.equal(T.armSpecs(rr, 'refs-split-fs')['refs-tail-split'], 'refs-tail-split=dir:/r/fs/tree');
  assert.throws(() => T.armSpecs(rr, 'refs-split-nope'), /no arm refs-split-nope/);
  assert.throws(() => T.armSpecs(path.join(rr, 'none'), 'refs-split-get'), /no arms record/);
});

// ---- reading the runs ----

let seq = 0;
const ev = (update) => ({ type: 'sessionUpdate', data: { sessionId: 's', update } });
function tool(events, title, rawInput, message, status = 'completed', kind) {
  const toolCallId = `t${++seq}`;
  events.push(ev({ sessionUpdate: 'tool_call', toolCallId, title, kind, rawInput }), ev({ sessionUpdate: 'tool_call_update', toolCallId, status, rawOutput: { message } }));
}
const loadTools = (e) => tool(e, 'Tool Load', { id: 'tool::konductor-skills::get_skill' }, '{"loaded":[{"tool_id":"tool::konductor-skills::get_skill"}],"not_found":[]}');
const getSkill = (e, name) => tool(e, '@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name } }, JSON.stringify({ name, content: '---\nname: x\n---\nbody' }));
function mkRun(root, { task, arm, rep, answer, events }) {
  const dir = path.join(root, task, arm, `r${rep}`, task, '1');
  fs.mkdirSync(path.join(dir, 'workspace', 'docs'), { recursive: true });
  const ev2 = events || (() => { const e = []; loadTools(e); getSkill(e, manifest.tasks[task].skill); return e; })();
  fs.writeFileSync(path.join(dir, 'stream.jsonl'), [{ type: 'runStarted', data: {} }, ...ev2, { type: 'runFinished', data: { status: 'success', finalText: 'ok' } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ armId: arm, taskId: task, replicate: rep, agent: 'k-architect', status: 'success', creditsCharged: 3 }));
  fs.writeFileSync(path.join(dir, 'workspace', manifest.tasks[task].artifact), answer);
  return root;
}
const GOOD = { 'tail-tca-readiness': 'Lambda handlers: 85% unit. API workflows: 90% E2E.', 'tail-tca-mix': '| Integration tests | 35-45% | flows |' };
const BAD = { 'tail-tca-readiness': 'Lambda handlers: 70% unit. API workflows: 60% E2E.', 'tail-tca-mix': '| Integration tests | 20% | flows |' };

test('evaluate: a core task passes when the split arm carries the fact in 3 of 3; a reference task also needs a rate at or above the baseline', () => {
  const root = mkScratch('refs-tail-eval-');
  for (let rep = 1; rep <= 3; rep++) { mkRun(root, { task: 'tail-tca-readiness', arm: 'refs-tail-split', rep, answer: GOOD['tail-tca-readiness'] }); mkRun(root, { task: 'tail-tca-mix', arm: 'refs-tail-split', rep, answer: GOOD['tail-tca-mix'] }); }
  mkRun(root, { task: 'tail-tca-readiness', arm: 'refs-tail-base', rep: 1, answer: BAD['tail-tca-readiness'] });
  mkRun(root, { task: 'tail-tca-mix', arm: 'refs-tail-base', rep: 1, answer: BAD['tail-tca-mix'] });
  const ev1 = T.evaluate(root, manifest);
  const by = Object.fromEntries(ev1.rows.map((r) => [r.task, r]));
  assert.deepEqual([by['tail-tca-readiness'].split, by['tail-tca-readiness'].splitRuns, by['tail-tca-readiness'].base, by['tail-tca-readiness'].pass], [3, 3, 0, true]);
  assert.deepEqual([by['tail-tca-mix'].split, by['tail-tca-mix'].pass, by['tail-tca-mix'].kind], [3, true, 'reference']);
  assert.equal(ev1.pending, ids.length - 2, 'the other tasks have no runs yet');
  assert.equal(ev1.verdict.startsWith('INCOMPLETE'), true);
});

test('evaluate: a miss in one split run fails the task; a reference task fails when the baseline does better even at 3 of 3', () => {
  const root = mkScratch('refs-tail-eval2-');
  for (let rep = 1; rep <= 3; rep++) mkRun(root, { task: 'tail-tca-readiness', arm: 'refs-tail-split', rep, answer: rep === 2 ? BAD['tail-tca-readiness'] : GOOD['tail-tca-readiness'] });
  const r1 = T.evaluate(root, manifest).rows.find((r) => r.task === 'tail-tca-readiness');
  assert.deepEqual([r1.split, r1.pass], [2, false]);
  const root2 = mkScratch('refs-tail-eval3-');
  for (let rep = 1; rep <= 3; rep++) mkRun(root2, { task: 'tail-tca-mix', arm: 'refs-tail-split', rep, answer: GOOD['tail-tca-mix'] });
  mkRun(root2, { task: 'tail-tca-mix', arm: 'refs-tail-base', rep: 1, answer: GOOD['tail-tca-mix'] });
  const r2 = T.evaluate(root2, manifest).rows.find((r) => r.task === 'tail-tca-mix');
  assert.deepEqual([r2.split, r2.base, r2.pass], [3, 1, true], 'equal rates pass: at or above');
  const root3 = mkScratch('refs-tail-eval4-');
  for (let rep = 1; rep <= 3; rep++) mkRun(root3, { task: 'tail-tca-mix', arm: 'refs-tail-split', rep, answer: rep === 3 ? BAD['tail-tca-mix'] : GOOD['tail-tca-mix'] });
  mkRun(root3, { task: 'tail-tca-mix', arm: 'refs-tail-base', rep: 1, answer: GOOD['tail-tca-mix'] });
  assert.equal(T.evaluate(root3, manifest).rows.find((r) => r.task === 'tail-tca-mix').pass, false);
});

test('evaluate: a missing folder gives no rows and an INCOMPLETE verdict; the text lists each task with its counts', () => {
  const none = T.evaluate(path.join(mkScratch('refs-tail-none-'), 'nope'), manifest);
  assert.equal(none.rows.every((r) => r.splitRuns === 0), true);
  assert.match(none.verdict, /^INCOMPLETE: 0 of 10 tasks read/);
  const text = T.renderEvaluation(none, manifest);
  assert.match(text, /tail-tca-mix/);
  assert.match(text, /reference/);
});

test('evaluate: a task whose split runs never loaded the skill is NOT TESTED (the agent could not load it), not below the bar', () => {
  const root = mkScratch('refs-tail-eval-nl-');
  const refused = (task) => { const e = []; loadTools(e); tool(e, '@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name: manifest.tasks[task].skill } }, `skill not found: ${manifest.tasks[task].skill} (the server's --skill-name-filter excludes it)`, 'failed'); return e; };
  for (let rep = 1; rep <= 3; rep++) {
    mkRun(root, { task: 'tail-tca-mix', arm: 'refs-tail-split', rep, answer: BAD['tail-tca-mix'], events: refused('tail-tca-mix') });
    mkRun(root, { task: 'tail-tca-readiness', arm: 'refs-tail-split', rep, answer: GOOD['tail-tca-readiness'] });
  }
  const only = { ...manifest, tasks: { 'tail-tca-mix': manifest.tasks['tail-tca-mix'], 'tail-tca-readiness': manifest.tasks['tail-tca-readiness'] } };
  const e = T.evaluate(root, only);
  const by = Object.fromEntries(e.rows.map((r) => [r.task, r]));
  assert.equal(by['tail-tca-mix'].notTested, true);
  assert.equal(by['tail-tca-readiness'].notTested, false);
  assert.equal(e.verdict, '1 task not tested: the agent could not load the skill (tail-tca-mix). The others pass.');
  assert.match(T.renderEvaluation(e), /\| tail-tca-mix \| test-coverage-analysis \| reference \| 0\/3 \| 0\/0 \| not tested: skill not loaded \|/);
  assert.doesNotMatch(T.renderEvaluation(e), /BELOW THE BAR/);
});

test('the re-test view: only the four retargeted tasks, 2 split and 1 baseline each (12 runs, rep by rep), cap 50 at 2.5 a run, pass bar 2 of 2; each run uses its task owner', () => {
  const r = T.retestView(manifest);
  assert.deepEqual(Object.keys(r.tasks), ['tail-e2e-priority', 'tail-e2e-schedule', 'tail-tca-readiness', 'tail-tca-mix']);
  const c = T.cells(r);
  assert.equal(c.length, 12);
  assert.deepEqual(c.map((x) => x.rep), [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2], 'rep by rep: a cap stop leaves the tasks even');
  assert.deepEqual(T.forecast(r), { runs: 12, mid: 30, high: 48, worst: 84, limit: 7, cap: 50 });
  assert.equal(T.describe(r), '4 tasks, 2 split and 1 baseline each, under k-quality-assurance');
  assert.equal(T.describe(manifest), '10 tasks, 3 split and 1 baseline each, under k-architect and k-quality-assurance');
  assert.match(T.evaluate(path.join(mkScratch('refs-tail-none2-'), 'nope'), r).verdict, /^INCOMPLETE: 0 of 4 tasks read \(4 without 2 usable split runs\)/);
  assert.equal(T.agentOf('tail-e2e-priority', r), 'k-quality-assurance');
  assert.equal(T.agentOf('tail-iam-tls', manifest), 'k-architect');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'ops', 'prompt-fixes', 'refstail.js'), 'forecast'], { encoding: 'utf8', env: { ...process.env, REFS_TAIL_RETEST: '1' } });
  assert.match(out, /12 runs, mid 30, high 48, worst case 84 of the cap 50 \(limit 7 a run\)/);
});

// ---- the stop rule ----

const SKILL_FILE = '/home/u/.konductor/skills/iam-policy-design/references/security-controls.md';
test('refused: a refused read in a tail run is reported with its message; none for a good run or a missing folder', () => {
  const bad = [];
  loadTools(bad); getSkill(bad, 'iam-policy-design');
  tool(bad, 'Read File', { path: SKILL_FILE }, 'Path is outside the workspace and cannot be read.', 'failed', 'read');
  const root = mkRun(mkScratch('refs-tail-ref-'), { task: 'tail-iam-tls', arm: 'refs-tail-split', rep: 1, answer: 'x', events: bad });
  const hits = T.refused(root, manifest);
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /outside the workspace/);
  assert.deepEqual(T.refused(path.join(mkScratch('refs-tail-ref2-'), 'nope'), manifest), []);
});

// ---- the CLI ----

const cli = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'ops', 'prompt-fixes', 'refstail.js'), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` }; } };

test('the CLI: cells, forecast, limits, gate, specs, prefix-of, evaluate and the usage error', () => {
  const cells = cli('cells');
  assert.equal(cells.out.trim().split('\n').length, 40);
  assert.match(cells.out.split('\n')[0], /^tail-humanize-dashes refs-tail-split 1$/);
  assert.match(cli('forecast').out, /40 runs, mid 140, high 224, worst case 280 of the cap 300 \(limit 7 a run\)/);
  assert.equal(cli('limits').out.trim(), '300 7');
  const dir = mkScratch('refs-tail-cli-');
  const rep = path.join(dir, 'refs-report.json');
  fs.writeFileSync(rep, JSON.stringify(report()));
  assert.deepEqual(cli('gate', rep), { code: 0, out: 'get refs-split-get\n' });
  fs.writeFileSync(rep, JSON.stringify(report({ decision: { key: 'mixed', text: 'MIXED' } })));
  const refused = cli('gate', rep);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /study R decided MIXED, not WORKS/);
  assert.equal(cli('gate', path.join(dir, 'missing.json')).code, 1);
  assert.equal(cli('skill-of', 'tail-e2e-priority').out.trim(), 'e2e-test-strategy');
  assert.equal(cli('base-hash').out.trim(), rManifest.source.baseArmHash);
  assert.match(cli('evaluate', path.join(dir, 'nope')).out, /INCOMPLETE/);
  assert.equal(cli('bogus').code, 64);
});

// ---- facts a model may know already: judged on the split arm alone, the baseline is a hint ----

const HINT_TASKS = ['tail-humanize-dashes', 'tail-humanize-hyphens', 'tail-tca-readiness', 'tail-e2e-schedule'];

test('the manifest marks exactly the four tasks whose fact a model may know already as baseline hints', () => {
  const marked = Object.entries(manifest.tasks).filter(([, s]) => s.baseline === 'hint').map(([id]) => id).sort();
  assert.deepEqual(marked, [...HINT_TASKS].sort());
  for (const [id, s] of Object.entries(manifest.tasks)) if (s.baseline !== 'hint') assert.equal(s.baseline ?? 'bar', 'bar', id);
});

test('evaluate: a hint-only task passes on the split arm alone, even when the baseline does better; it says so', () => {
  const root = mkScratch('refs-tail-hint-');
  for (let rep = 1; rep <= 3; rep++) mkRun(root, { task: 'tail-tca-readiness', arm: 'refs-tail-split', rep, answer: GOOD['tail-tca-readiness'] });
  mkRun(root, { task: 'tail-tca-readiness', arm: 'refs-tail-base', rep: 1, answer: GOOD['tail-tca-readiness'] });
  const row = T.evaluate(root, manifest).rows.find((r) => r.task === 'tail-tca-readiness');
  assert.deepEqual([row.split, row.base, row.pass, row.baselineHint], [3, 1, true, true]);
  // a reference task that is not hint-only still needs the baseline comparison (rate at or above), and a split miss fails either way
  const root2 = mkScratch('refs-tail-hint2-');
  for (let rep = 1; rep <= 3; rep++) mkRun(root2, { task: 'tail-tca-readiness', arm: 'refs-tail-split', rep, answer: rep === 1 ? BAD['tail-tca-readiness'] : GOOD['tail-tca-readiness'] });
  assert.equal(T.evaluate(root2, manifest).rows.find((r) => r.task === 'tail-tca-readiness').pass, false);
});

test('renderEvaluation prints the baseline of a hint-only task as a hint and says why', () => {
  const root = mkScratch('refs-tail-hint3-');
  for (let rep = 1; rep <= 3; rep++) mkRun(root, { task: 'tail-tca-readiness', arm: 'refs-tail-split', rep, answer: GOOD['tail-tca-readiness'] });
  mkRun(root, { task: 'tail-tca-readiness', arm: 'refs-tail-base', rep: 1, answer: GOOD['tail-tca-readiness'] });
  const text = T.renderEvaluation(T.evaluate(root, manifest), manifest);
  assert.match(text, /\| tail-tca-readiness \| test-coverage-analysis \| core \| 3\/3 \| 1\/1 \(hint\) \| pass \|/);
  assert.match(text, /A baseline marked \(hint\) is shown only as a hint: the fact may be known to a model without the skill, and one baseline run is too few to compare/);
  assert.match(text, /\| tail-tca-mix \|/);
});
