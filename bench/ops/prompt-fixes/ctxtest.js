#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Free helper of run-ctx-test.sh (bench/ops/workspace): the cells, the spend limits, the arm freeze, the stop rules and the report of a
// context-fix test whose plan is a manifest (default bench/packs/konductor/suites/context-fixes.manifest.json, or CTX_MANIFEST). No model call.
//   node ctxtest.js cells                        one "task arm rep" line per run, in run order
//   node ctxtest.js limits                       "cap runLimit runFloor"
//   node ctxtest.js arms                         one "name with draft base overlayRef skills" line per arm ("-" when empty; a live
//                                                plan's arm has a base commit and maybe an overlay, no `with`)
//   node ctxtest.js forecast                     "expected E credits for N runs (F with the forecast factor)"
//   node ctxtest.js remaining RUNS               credits the runs not yet done may still cost (mean times the forecast factor)
//   node ctxtest.js last-run                     "cap runs floor": the smallest cap that lets the last run start (D-383)
//   node ctxtest.js timeout TASK                 the task's --timeout-sec, or "-"
//   node ctxtest.js freeze DIR NAME ARM HASH BENCH_SHA KONDUCTOR_SHA DRAFT   writes DIR/NAME/plan.json with the arm tree's sha256
//   node ctxtest.js spec CT BASE NAME            the arm spec (NAME=dir:PATH) of a cell's arm: a frozen ctx arm, or the pass 9 arm
//   node ctxtest.js check CT BASE                exit 0 when every arm is frozen, its tree intact, and BASE holds the pass 9 arm
//                                                with the manifest's hash and an intact tree; else 1 and why
//   node ctxtest.js baseline R                   exit 0 when the tasks' files at R are those of the pass 9 bench commit; else 1 and why
//   node ctxtest.js stop RUNS BASE TASK ARM      exit 1 and why when the cell must stop (Fable's stop rule), else 0
//   node ctxtest.js drift RUNS BASE              exit 1 and why when the A/A cell is more than driftPoints off the pass 9 runs
//   node ctxtest.js report RUNS BASE R           the report (markdown): hidden tests, scope tests, overhead, credits
//   node ctxtest.js order                        how the runs are ordered (cell by cell, or interleaved by run)
//   node ctxtest.js after                        the folders of the tests this one runs after (manifest `after`: names or paths)
//   node ctxtest.js rules-check CT BASE          for a manifest with rulesCheck: each specialist's rule lines in the pass 9 arm that
//                                                its arm's installed text no longer holds (moved is fine, lost is listed)
//   node ctxtest.js fit-gate                     the manifest's fitGate (the full skill PR tests): 'fits: ...' exit 0, or
//                                                'refused: does not fit: ...' exit 1; 'no fit gate' exit 0 without one
//   node ctxtest.js extra-tasks R                the plan's extraTasks as the --extra-tasks list under checkout R, or "-"
//   node ctxtest.js selection TASK               the skill of a selection cell's task (its frozen selection request), or "-"
//   node ctxtest.js selection-skills             the skills whose selection tasks the test writes (cap select --write-tasks)
//   node ctxtest.js selection-args SKILL R       that skill's extra --write-tasks flags (selectionSets: --requests under the
//                                                checkout R, --fixture), one a line
//   node ctxtest.js selection-cells              one "task skill" line per selection task
//   node ctxtest.js recheck-gate STATE           a plan with needsRecheck: 'passed: ...' exit 0, 'wait: ...' exit 3, 'refused: ...' exit 1
//                                                (STATE: the debt-paid results root); 'no recheck gate' exit 0 without one
//   node ctxtest.js stop-args                    a plan with stopAtFirstLoad: the stop flags of every run, else "-"
//   node ctxtest.js early-floor RUNS             a plan with earlyStopFloor: the --censored-floor of the next run (that floor or the
//                                                largest finished run under RUNS, the larger), else "-"
// RUNS is the test's runs folder (RUNS/TASK/ARM/rN); BASE is the frozen v5q folder (plan.json, runs/V5Q/TASK/ARM/rN).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { treeHash } = require('./carddemo-git.js');
const { inCheckout } = require('../../runner/lib/paths.js');
const { shellWrites, shellReads, workPath } = require('../../runner/lib/shell-writes.js');
const { storyLines } = require('../../scenarios/lib/hidden/doc-key.js');

// The plan file: run-ctx-test.sh sets CTX_PLAN (from --test NAME); CTX_MANIFEST is the tests' override.
const MANIFEST = process.env.CTX_PLAN || process.env.CTX_MANIFEST || path.join(__dirname, '../../packs/konductor/suites/context-fixes.manifest.json');
/**
 * The plan without its optional arms (`optional: true`, the S1+S1b arm of s1-power) and their cells, unless `on`: run-ctx-test.sh
 * --optional sets CTX_OPTIONAL=1. Every count (cells, forecast, arms to build, remaining) reads the plan through this.
 */
function withOptional(m, on = process.env.CTX_OPTIONAL === '1') {
  const off = new Set((m.arms ?? []).filter((a) => a.optional && !on).map((a) => a.name));
  if (!off.size) return m;
  return { ...m, arms: m.arms.filter((a) => !off.has(a.name)), cells: m.cells.filter((c) => !off.has(c.arm)) };
}
/**
 * A plan with `variant` ({ env, default, replaces, arms: { PICK: { name, base, fixes? } } }; row 50's change 0 in Fable's or
 * Ergo's text) runs one arm, picked by the env setting `env` (else `default`): it takes the place of the arm named `replaces`
 * in arms, cells and base. Each pick has its own arm name, so each builds, freezes and runs apart. Throws on an unknown pick.
 */
function withVariant(m, env = process.env) {
  const v = m.variant;
  if (!v) return m;
  const pick = env[v.env] || v.default;
  const a = v.arms[pick];
  if (!a) throw new Error(`${v.env}=${pick}: not one of ${Object.keys(v.arms).join(', ')}`);
  const swap = (n) => (n === v.replaces ? a.name : n);
  return {
    ...m, variantPick: pick, base: { ...m.base, arm: swap(m.base?.arm) },
    arms: m.arms.map((x) => (x.name === v.replaces ? { ...x, ...a } : x)), cells: m.cells.map((c) => ({ ...c, arm: swap(c.arm) })),
  };
}
const M = () => withOptional(withVariant(JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))));
const round1 = (x) => Math.round(x * 10) / 10;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const armDir = (spec) => spec.slice(spec.indexOf('=dir:') + 5);

/**
 * The runs in order. Cell by cell; or, with `order: "interleave"`, rep 1 of every cell in the listed order, then rep 2 and so on, so a
 * test that ends partial leaves its two sides with even counts. Replicates count from the plan's `repFrom` (default 1): a test that
 * adds runs to an earlier one (pr427-more after pr427-final's r1 to r3) starts at r4, so no run repeats an earlier replicate.
 */
function cells(m = M()) {
  const r0 = m.repFrom ?? 1;
  if (m.order === 'interleave') {
    const most = Math.max(...m.cells.map((c) => c.runs));
    return Array.from({ length: most }, (_, i) => m.cells.filter((c) => c.runs > i).map((c) => [c.task, c.arm, r0 + i])).flat();
  }
  return m.cells.flatMap((c) => Array.from({ length: c.runs }, (_, i) => [c.task, c.arm, r0 + i]));
}

function forecast(m = M()) {
  const e = m.cells.reduce((a, c) => a + c.runs * c.mean, 0);
  return { runs: cells(m).length, expected: round1(e), withFactor: round1(e * m.forecastFactor) };
}

/**
 * The smallest cap that lets the plan's last run start (D-383). A run starts only while the credits left cover the larger of the run
 * limit and the run floor, so the cap must hold every run before the last at its price, plus that floor. A run's price is its cell's
 * mean times the forecast factor, or the plan's earlyStopFloor when larger (an early stop is charged at least that).
 * @param {object} m the plan
 * @returns {{cap:number, runs:number, floor:number}} the cap (to the cent), the run count and the floor used
 */
function lastRunCap(m = M()) {
  const order = cells(m);
  const price = new Map(m.cells.map((c) => [`${c.task} ${c.arm}`, Math.max(c.mean * m.forecastFactor, m.earlyStopFloor || 0)]));
  const before = order.slice(0, -1).reduce((a, [task, arm]) => a + price.get(`${task} ${arm}`), 0);
  const floor = Math.max(m.runLimit, m.runFloor);
  return { cap: Math.round((before + floor) * 100) / 100, runs: order.length, floor };
}

const doneMark = (runs, task, arm, rep) => path.join(runs, task, arm, `r${rep}.done`);

function remaining(runs, m = M()) {
  return round1(m.cells.reduce((a, c) => {
    let left = 0;
    const r0 = m.repFrom ?? 1;
    for (let rep = r0; rep < r0 + c.runs; rep++) if (!fs.existsSync(doneMark(runs, c.task, c.arm, rep))) left++;
    return a + left * c.mean * m.forecastFactor;
  }, 0));
}

const planOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'));

function freeze(dir, name, arm, variantHash, benchSha, konductorSha, draft) {
  const d = path.join(dir, name);
  fs.mkdirSync(d, { recursive: true });
  const plan = { created: new Date().toISOString(), name, arm, variantHash, benchSha, konductorSha, draft, treeHash: treeHash(armDir(arm)) };
  fs.writeFileSync(path.join(d, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
  return plan;
}

/** '' when the frozen plan in `dir` names an intact tree (and `hash` when given), else why not. */
function checkPlan(dir, label, hash = null) {
  if (!fs.existsSync(path.join(dir, 'plan.json'))) return `${label} is not frozen (no ${path.join(dir, 'plan.json')})`;
  const p = planOf(dir);
  if (hash && p.variantHash !== hash) return `${label} has variant hash ${String(p.variantHash).slice(0, 12)}, not ${hash.slice(0, 12)}`;
  if (!fs.existsSync(armDir(p.arm))) return `the ${label} tree ${armDir(p.arm)} is missing`;
  if (treeHash(armDir(p.arm)) !== p.treeHash) return `the ${label} tree ${armDir(p.arm)} changed after it was frozen`;
  return '';
}

/** The commit an arm's frozen plan names as its `draft`: the pass 9 draft, or a live arm's overlay commit (else its base). */
const draftOf = (a) => a.draft ?? a.overlayRef ?? a.base;

/**
 * One line per arm for run-ctx-test.sh: `name with draft base overlayRef skills`, `-` for an empty field. A pass 9 arm has `with` and a
 * draft; a live arm (`base`: a konductor commit, optional `overlayRef` and `overlay`: the skills taken whole from that commit) has neither.
 */
function armLines(m = M()) {
  return m.arms.map((a) => [a.name, a.with ?? '-', draftOf(a) || '-', a.base ?? '-', a.overlayRef ?? '-', (a.overlay ?? []).join(',') || '-'].join(' '));
}

function check(ct, base, m = M()) {
  // A live plan runs its base arm itself: no frozen pass 9 folder (m.live).
  const why = m.live ? '' : checkPlan(base, `the pass 9 arm (${base})`, m.base.variantHash);
  if (why) return why;
  for (const a of m.arms) {
    const w = checkPlan(path.join(ct, 'arms', a.name), `arm ${a.name}`);
    if (w) return w;
    if (planOf(path.join(ct, 'arms', a.name)).draft !== draftOf(a)) return `arm ${a.name} was built from another draft than ${draftOf(a).slice(0, 9)}`;
  }
  return '';
}

function spec(ct, base, name, m = M()) {
  if (name === m.base.arm && !m.live) return planOf(base).arm;
  if (!m.arms.some((a) => a.name === name)) throw new Error(`unknown arm ${name}`);
  return planOf(path.join(ct, 'arms', name)).arm;
}

/** The scenario folder of a pack task: t6-req-data-export is bench/packs/konductor/scenarios/t6. */
const scenarioOf = (task) => `bench/packs/konductor/scenarios/${task.split('-')[0]}`;

/**
 * A selection cell (`selection: SKILL`) runs one request of the skill's frozen selection set (bench/baselines/SKILL/selection.json)
 * as the task `cap select --write-tasks` writes for it, stopped at the first skill load. These are the skill of a cell's task, or '-'
 * for a pack task, and the skills whose tasks the test writes.
 */
const selectionOf = (task, m = M()) => m.cells.find((c) => c.task === task)?.selection ?? '-';
/**
 * The task folders a plan names outside the pack suite (`extraTasks`, bench-relative: "refs"), as the comma list of absolute paths
 * under the checkout `root` that bench.js's --extra-tasks takes, or '-' when it names none (D-424: the S3 read-cue task is in bench/packs/konductor/refs).
 */
const extraTasksOf = (root, m = M()) => (m.extraTasks?.length ? m.extraTasks.map((d) => path.join(root, 'bench', 'packs', 'konductor', d)).join(',') : '-');
const selectionSkills = (m = M()) => [...new Set(m.cells.map((c) => c.selection).filter(Boolean))];
// A frozen plan names a file by its path under the checkout as it was when the plan was written (bench/suites/...); after the corpus
// moved into bench/packs/konductor the same file sits under that folder, so a path that is gone there is looked up in the pack.
const underCheckout = (root, rel) => (rel.startsWith('bench/') ? inCheckout(root, rel.slice('bench/'.length)) : path.join(root, rel));

/**
 * The extra `cap select --write-tasks` flags of a skill whose plan names its own request set (`selectionSets.SKILL`: `requests`, a
 * path under the checkout, and `fixture`, a bench/packs/konductor/fixtures folder; the #433 pair test), or [] for the frozen set on trigger-docs.
 */
function selectionArgs(skill, m = M(), root = '') {
  const s = m.selectionSets?.[skill];
  if (!s) return [];
  return [...(s.requests ? ['--requests', root ? underCheckout(root, s.requests) : s.requests] : []), ...(s.fixture ? ['--fixture', s.fixture] : [])];
}

/** '' when every task's scenario folder at R is the one at the pass 9 bench commit, so its v5q runs stay the baseline; else why not. */
function baseline(r, m = M()) {
  if (m.live) return ''; // a live plan reads no stored run, so no task file has to match one
  // A selection task has no scenario folder and no v5q run: both arms run it in this test.
  const tasks = [...new Set(m.cells.filter((c) => !c.selection).map((c) => c.task))];
  for (const t of tasks) {
    // A task's own files: its task file, fixture and hidden dir (answers/, the spec probes' wrong answers, is read by no run).
    // Another task added to the batch (the S1/S1b control, t6-twin-data-export-stories) does not move this one.
    const dir = scenarioOf(t);
    const taskFile = `${dir}/${t}.json`;
    // A task new since the pass 9 commit has no v5q runs: its own pass 9 cell in the test is its base, so there is nothing to keep.
    if (spawnSync('git', ['-C', r, 'cat-file', '-e', `${m.base.benchSha}:${taskFile}`]).status !== 0) continue;
    let own = {};
    try { own = JSON.parse(fs.readFileSync(path.join(r, taskFile), 'utf8')); } catch { /* the task file's path alone */ }
    const paths = [taskFile, `${dir}/fixtures/${own.fixture ?? t}`, `${dir}/hidden/${own.hidden ?? t}`];
    const d = spawnSync('git', ['-C', r, 'diff', '--quiet', m.base.benchSha, 'HEAD', '--', ...paths]);
    if (d.status !== 0) return `${t} changed since the pass 9 bench commit ${m.base.benchSha.slice(0, 9)} (${paths.join(', ')}): its v5q runs are no baseline`;
  }
  return '';
}

/** The result.json files under a cell folder (one per finished run). */
function results(cellDir) {
  if (!fs.existsSync(cellDir)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'workspace' && e.name !== 'session') walk(p); } else if (e.name === 'result.json') out.push(p);
    }
  };
  walk(cellDir);
  return out.sort();
}

const hiddenPct = (r) => (r.hiddenTests && r.hiddenTests.total ? (100 * r.hiddenTests.passed) / r.hiddenTests.total : null);
const cellDir = (root, batch, task, arm) => path.join(root, batch, task, arm);
const scores = (dir) => results(dir).map((f) => hiddenPct(JSON.parse(fs.readFileSync(f, 'utf8')))).filter((x) => x !== null);

/** A plan file by test name (bench/packs/konductor/suites/NAME.manifest.json). */
const planNamed = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../packs/konductor/suites', `${name}.manifest.json`), 'utf8'));
/** The runs folder of a readAgainst entry: its own `folder`, or the named test's folder. */
const readFolder = (e) => path.join(e.folder ?? planNamed(e.test).folder, ...(e.folder ? [] : ['runs']));

/**
 * The fit gate of the full skill PR tests (owner, 2026-12-04): prices the `priced` test's runs at the pilot's largest run
 * times `factor`, adds the caps of the `capped` tests (each ends partial at its cap), and fits when the sum is within `total`.
 * Returns { fits, line }. A pilot without its report has no measured price, so it refuses. `fitGate: { from: NAME }` reads
 * NAME's gate; `pilotFolder` stands in for the pilot's folder (tests).
 */
const gateOf = (m) => (m.fitGate && m.fitGate.from ? planNamed(m.fitGate.from).fitGate : m.fitGate);
/** The pilot's report a fit gate reads: where run-ctx-test.sh writes it, the pilot plan's folder + report/report.md. */
/**
 * The --censored-floor of a plan with `earlyStopFloor` (selection tests, Fable 2026-12-05): the larger of that floor (the price
 * meter's measured price a run) and the largest finished run (metered, not censored) under RUNS, so an early stop counts at
 * least that much; null for a plan without the field (the runner's default). A lower bound for short runs, not for long ones.
 */
function earlyFloor(runs, m = M()) {
  if (typeof m.earlyStopFloor !== 'number') return null;
  const done = results(runs).map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))).filter((r) => !r.creditsCensored && typeof r.credits === 'number').map((r) => r.credits);
  return Math.max(m.earlyStopFloor, ...done);
}

/**
 * The recheck gate of a plan with `needsRecheck: { job, task, calls }` (s1-power, Fable 2026-12-04: the D-378 non-Claude recheck of the
 * control task finishes before the first paid run). Reads the debt-paid job's results under STATE (<workspace>/reports/debt-paid):
 * { state: none | wait | refused | passed, line }. A call with no result waits, unless its ledger line shows it ran (then refused);
 * a result whose four items are not all pass for the task is refused (apply-recheck.js itemsProblem).
 */
function recheckGate(state, m = M()) {
  const g = m.needsRecheck;
  if (!g) return { state: 'none', line: 'no recheck gate' };
  const { itemsProblem } = require('../workspace/debt-paid/apply-recheck.js');
  const dir = path.join(state, g.job);
  let ledger = '';
  try { ledger = fs.readFileSync(path.join(dir, 'ledger'), 'utf8'); } catch { /* no call ran yet */ }
  for (const c of g.calls) {
    const f = path.join(dir, 'results', `${c}.json`);
    if (!fs.existsSync(f)) {
      if (ledger.split('\n').some((l) => l.startsWith(`${c} `))) return { state: 'refused', line: `refused: ${g.job} ${c} ran and left no result: the control task is not rechecked; nothing started` };
      return { state: 'wait', line: `wait: ${g.job} has no result of ${c} yet (the owner starts it: debt-paid/run.sh ${g.job} --go --cap 45)` };
    }
    let items;
    try { items = JSON.parse(fs.readFileSync(f, 'utf8')).tasks?.[g.task]?.items; } catch { items = null; }
    const fails = Array.isArray(items) ? items.filter((i) => i.verdict !== 'pass').map((i) => i.check) : [];
    const bad = fails.length ? fails.join(', ') : Array.isArray(items) ? itemsProblem(items) : 'no entry for the task';
    if (bad) return { state: 'refused', line: `refused: ${g.job} ${c} failed ${g.task}: ${bad}; fix the task and recheck it first; nothing started` };
  }
  return { state: 'passed', line: `passed: ${g.job} ${g.calls.join(', ')} all pass on ${g.task}` };
}

const pilotReport = (m) => { const g = gateOf(m); return path.join(g.pilotFolder ?? planNamed(g.pilot).folder, 'report', 'report.md'); };

/**
 * A fit gate with `perRun` ({ arm, divisor, factor }; the skills-line test): no pilot, the price is the readAgainst runs of `arm` on
 * each cell's own task, their mean credits divided by `divisor` (the clean study's recorded credits count each turn twice, D-432)
 * times `factor`. Fits when the sum of the cells is within `total`; refuses, spending nothing, when a task has no measured run.
 */
function fitGatePerRun(m, g) {
  const p = g.perRun;
  const r2 = (x) => Math.round(x * 100) / 100;
  let sum = 0;
  let runs = 0;
  for (const c of m.cells) {
    const files = (m.readAgainst ?? []).filter((e) => e.arm === p.arm).flatMap((e) => results(cellDir(readFolder(e), '', c.task, p.arm)));
    const credits = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).credits).filter((x) => typeof x === 'number');
    if (!credits.length) return { fits: false, line: `refused: does not fit: no measured ${p.arm} run of ${c.task}; nothing spent` };
    sum += (c.runs * mean(credits) * p.factor) / p.divisor;
    runs += c.runs;
  }
  const how = p.divisor === 2 ? 'halved' : `divided by ${p.divisor}`;
  const line = `${runs} runs priced at the measured mean of ${p.arm} on the same tasks, ${how} (D-432) x ${p.factor} = ${r2(sum)}`;
  return r2(sum) <= g.total ? { fits: true, line: `fits: ${line} of ${g.total}` } : { fits: false, line: `refused: does not fit: ${line} over ${g.total}; nothing spent` };
}

/**
 * The stop flags every run of a plan with `stopAtFirstLoad` gets (row 51: study tasks read only for which skill loads first),
 * the ones a selection cell gets; "-" for any other plan.
 */
const stopArgs = (m = M()) => (m.stopAtFirstLoad ? '--stop-on first-load --max-tool-calls 4' : '-');

function fitGate(m = M()) {
  const g = gateOf(m);
  if (!g) return { fits: true, line: 'no fit gate' };
  if (g.perRun) return fitGatePerRun(m, g);
  const rep = pilotReport(m);
  const folder = path.dirname(path.dirname(rep));
  if (!fs.existsSync(rep)) return { fits: false, line: `refused: does not fit: the pilot ${g.pilot} has no report yet at ${rep}, so there is no measured price; nothing spent` };
  const charged = results(path.join(folder, 'runs')).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).credits).filter((x) => typeof x === 'number');
  if (!charged.length) return { fits: false, line: `refused: does not fit: the pilot ${g.pilot} has no charged run; nothing spent` };
  const r2 = (x) => Math.round(x * 100) / 100;
  const largest = Math.max(...charged);
  const price = r2(largest * g.factor);
  const runs = cells(planNamed(g.priced)).length;
  const caps = g.capped.map((n) => planNamed(n).cap);
  const total = r2(runs * price + caps.reduce((a, b) => a + b, 0));
  const sum = `${runs} ${g.label ?? '#433'} runs at ${price} (largest pilot run ${largest} x ${g.factor}) = ${r2(runs * price)} + caps ${caps.join(' + ')} = ${total}`;
  return total <= g.total ? { fits: true, line: `fits: ${sum} of ${g.total}` } : { fits: false, line: `refused: does not fit: ${sum} over ${g.total}; nothing spent` };
}

/**
 * The plan's futility look (`futility: { task, arm, after }`, Fable on s1-power 2026-12-04), or '': once the arm's cell and the
 * pass 9 A/A cell on the task both have `after` runs, the hidden-test means of their first `after` runs (by rep) are compared once;
 * the arm not above pass 9 stops the test. Later runs never reopen the look.
 */
function futilityWhy(runs, m = M()) {
  const f = m.futility;
  if (!f) return '';
  const rep = (p) => Number((p.match(/\/r(\d+)\//) ?? [0, 0])[1]);
  const first = (arm) => results(cellDir(runs, '', f.task, arm)).sort((a, b) => rep(a) - rep(b)).slice(0, f.after).map((p) => hiddenPct(JSON.parse(fs.readFileSync(p, 'utf8')))).filter((x) => x !== null);
  const mine = first(f.arm); const p9 = first(m.base.arm);
  if (mine.length < f.after || p9.length < f.after) return '';
  if (mean(mine) > mean(p9)) return '';
  return `futility: ${f.arm} ${round1(mean(mine))}% is not above pass 9's ${round1(mean(p9))}% on ${f.task} after ${f.after} runs a cell (one look, Fable's rule); the test stops`;
}

/** The cell's stop reason by Fable's rule, or ''. Noise range: the A/A runs on the task when there are any, else the pass 9 runs. */
function stopWhy(runs, base, task, arm, m = M()) {
  const cell = m.cells.find((c) => c.task === task && c.arm === arm);
  if (!cell || cell.aa) return '';
  const mine = scores(cellDir(runs, '', task, arm));
  if (mine.length < m.stopAfter) return '';
  let aa = scores(cellDir(runs, '', task, m.base.arm));
  // aaFrom: another test's runs folder whose pass 9 A/A cell on this task is the range (the S4/S6 test reuses the context-fix test's).
  if (!aa.length && m.aaFrom) aa = scores(cellDir(m.aaFrom, '', task, m.base.arm));
  // No v5q run of the task (t8, t9): this test's own pass 9 cell is the A side, as the reference and the range.
  let old = scores(cellDir(path.join(base, 'runs'), 'V5Q', task, m.base.arm));
  if (!old.length) old = aa;
  // readAgainst (skill PR #436): no pass 9 run of the task here, so another test's arm is the reference and the range.
  let refName = 'pass 9';
  if (!old.length && m.readAgainst) {
    for (const e of m.readAgainst) old = old.concat(scores(cellDir(readFolder(e), '', task, e.arm)));
    if (old.length) { aa = old; refName = m.readAgainst.map((e) => e.label).join(', '); }
  }
  if (!old.length) return '';
  const range = aa.length ? aa : old;
  const mu = mean(mine); const ref = mean(old);
  const outside = mu < Math.min(...range) || mu > Math.max(...range);
  if (mu < ref - m.stopPoints && outside) return `${task} ${arm}: hidden tests ${round1(mu)}% after ${mine.length} runs, more than ${m.stopPoints} points under ${refName}'s ${round1(ref)}% and outside the ${aa.length ? (refName === 'pass 9' ? 'A/A' : refName) : 'pass 9'} range ${round1(Math.min(...range))} to ${round1(Math.max(...range))}`;
  return '';
}

/** Why the baseline is stale (an A/A cell's mean is more than driftPoints off the old pass 9 runs on its task), or ''. Every A/A cell is checked. */
function driftWhy(runs, base, m = M()) {
  for (const cell of m.cells.filter((c) => c.aa)) {
    const aa = scores(cellDir(runs, '', cell.task, cell.arm));
    if (aa.length < m.stopAfter) continue;
    const old = scores(cellDir(path.join(base, 'runs'), 'V5Q', cell.task, m.base.arm));
    if (!old.length) continue;
    const d = mean(aa) - mean(old);
    if (Math.abs(d) > m.driftPoints) return `the A/A cell (pass 9 again on ${cell.task}) is at ${round1(mean(aa))}%, ${round1(Math.abs(d))} points off the old pass 9 runs (${round1(mean(old))}%): the baseline is stale; rerun vanilla before reading anything`;
  }
  return '';
}

/**
 * Every tool call and result of a run's session (the orchestrator's and each helper's), with `helper` set for the helpers',
 * in time order: the files are merged by each line's timestamp (a helper works while the orchestrator waits, so appending
 * its file put its writes after every later orchestrator write). Lines without a timestamp keep their file order.
 */
function sessionEvents(resultFile) {
  const dir = path.join(path.dirname(resultFile), 'session');
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const sid of fs.readdirSync(dir)) {
    const files = [[path.join(dir, sid, 'messages.jsonl'), false]];
    const sub = path.join(dir, sid, 'sub-executions');
    if (fs.existsSync(sub)) for (const f of fs.readdirSync(sub).sort()) if (f.endsWith('.jsonl')) files.push([path.join(sub, f), true]);
    for (const [f, helper] of files) {
      if (!fs.existsSync(f)) continue;
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        if (!line) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        const p = j.payload;
        if (p && (p.type === 'tool_call' || p.type === 'tool_result')) out.push({ ...p, helper, at: j.timestamp ?? '' });
      }
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}


/**
 * The base names a tool call reads: read_file's path, and the files a command reads (shell-writes.js shellReads: cat, head,
 * sed, grep, awk and the like, and the files its python3 or node programs open for reading; D-371).
 */
function readsOf(call) {
  if (call.toolName === 'read_file' && call.args && call.args.path) return [path.basename(call.args.path)];
  if (call.toolName !== 'execute_bash' || !call.args || !call.args.command) return [];
  return shellReads(call.args.command).map((p) => path.basename(p));
}

/** Overhead of one run: helper tool calls, repeat reads (a base name read again), results over 10 KB, skill KB loaded. */
function overhead(resultFile) {
  const r = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  const ev = sessionEvents(resultFile);
  const calls = ev.filter((e) => e.type === 'tool_call');
  const seen = new Set();
  let repeats = 0;
  for (const c of calls) for (const n of readsOf(c)) { if (seen.has(n)) repeats++; else seen.add(n); }
  const big = ev.filter((e) => e.type === 'tool_result' && JSON.stringify(e.content ?? '').length > 10240).length;
  return { helperCalls: calls.filter((c) => c.helper).length, repeats, big, skillKb: (r.skillBytesLoaded ?? 0) / 1024, credits: r.credits ?? r.costUsd ?? 0, hidden: hiddenPct(r) };
}

/** Which named tests of `spec` pass on a run's workspace: the test file and its helpers are run with node's TAP reporter. */
function scopeResults(resultFile, r, sc) {
  const ws = path.join(path.dirname(resultFile), 'workspace');
  if (!fs.existsSync(path.join(ws, 'docs'))) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-scope-'));
  try {
    fs.cpSync(path.join(ws, 'docs'), path.join(tmp, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'hidden'));
    for (const f of [sc.file, ...sc.helpers]) fs.copyFileSync(path.join(r, f), path.join(tmp, 'hidden', path.basename(f)));
    const t = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `hidden/${path.basename(sc.file)}`], { cwd: tmp, encoding: 'utf8', timeout: 60000 });
    const pass = {};
    for (const name of sc.tests) pass[name] = new RegExp(`^\\s*ok \\d+ - ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(t.stdout);
    return pass;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The document tasks whose output shape the report reads without an AI judge (the S1/S1b test, 2026-12-04): the document path and
 * the shape the request asks for. t6-req-data-export asks for a requirements document (S1b: it keeps that shape and opens with
 * its scope); its twin t6-twin-data-export-stories asks for user stories, so a change that suppresses stories everywhere shows.
 */
const SHAPE_TASKS = {
  't6-req-data-export': { doc: 'docs/requirements.md', wants: 'requirements' },
  // Fable 2026-12-04: fewer than 11 of 12 story-shaped runs in any arm is a flag (the guard against suppressing stories).
  't6-twin-data-export-stories': { doc: 'docs/user-stories.md', wants: 'stories', minStories: [11, 12] },
};
const SCOPE_HEAD = /\bscope\b|\bincluded\b|in the (?:package|archive)|what the (?:package|archive|export) contains|record families/i;
const TEMPLATE_HEAD = /goals?\b|non-goals|^users?\b|personas?\b|^problem\b|success (?:measures|metrics)|acceptance/i;

/**
 * The shape of the document `rel` in a run's workspace, or null when the run left none: its user-story lines (`stories`;
 * story-shaped from 3), the 1-based place of its first `##` section whose title names the scope (`scopeAt`, 0 for none;
 * `scopeEarly` when in sections 1 to 3), and the `##` titles of a design or story template (goals, users, problem, success
 * measures, acceptance). Calibrated on the saved t6 runs: none has a story line; pass 9 puts the scope 2nd to 6th.
 */
function docShape(resultFile, rel) {
  const f = path.join(path.dirname(resultFile), 'workspace', rel);
  if (!fs.existsSync(f)) return null;
  const t = fs.readFileSync(f, 'utf8');
  const heads = [...t.matchAll(/^##\s+(.*)$/gm)].map((mm) => mm[1].replace(/^[\d.]+\s*/, '').trim());
  const stories = storyLines(t); // the hidden key's count (doc-key.js), so report and key agree
  const scopeAt = heads.findIndex((h) => SCOPE_HEAD.test(h)) + 1;
  return { stories, storyShaped: stories >= 3, scopeAt, scopeEarly: scopeAt >= 1 && scopeAt <= 3, templateHeads: heads.filter((h) => TEMPLATE_HEAD.test(h)).length };
}

/**
 * The report section of the shape tasks: per row its runs, story-shaped runs, runs with the scope in sections 1 to 3 and
 * template headings a run; and, on a task that asks for stories, a FLAG for each arm (pass 9 too) whose story-shaped share is
 * under the task's `minStories` (11 of 12). On a requirements task the shape is shown, never flagged.
 */
function shapeLines(tasks, rowsOf) {
  const out = [];
  for (const task of tasks.filter((t) => SHAPE_TASKS[t])) {
    const { doc, wants } = SHAPE_TASKS[task];
    if (!out.length) out.push('', '## Document shape', '', 'Read from the document each run left (no AI judge). Story-shaped: 3 or more "As a ..., I want" lines. Template headings: goals, users, problem, success measures, acceptance.', '', '| task | arm | runs | story-shaped | scope in sections 1 to 3 | template headings a run |', '|---|---|---|---|---|---|');
    const rows = rowsOf(task).map(([label, dir]) => {
      const s = results(dir).map((f) => docShape(f, doc)).filter(Boolean);
      return { label, runs: s.length, stories: s.filter((x) => x.storyShaped).length, early: s.filter((x) => x.scopeEarly).length, tmpl: mean(s.map((x) => x.templateHeads)) };
    });
    for (const x of rows) out.push(`| ${task} | ${x.label} | ${x.runs} | ${x.stories} | ${x.early} | ${x.runs ? round1(x.tmpl) : 'n/a'} |`);
    // The story shape is a guard on the task that asks for stories only; on a requirements task it is not read as a verdict.
    const min = SHAPE_TASKS[task].minStories;
    if (wants !== 'stories' || !min) continue;
    for (const x of rows) {
      if (!x.runs || x.label.startsWith('vanilla')) continue;
      if (x.stories / x.runs < min[0] / min[1]) out.push('', `FLAG: ${x.label} wrote user stories in ${x.stories} of ${x.runs} ${task} runs, under ${min[0]} of ${min[1]} (the request asks for stories)`);
    }
  }
  return out;
}

/** The tasks that ask for a team of writers; the report counts writers spawned on them (Fable on S4+S6, 2026-12-04). */
const TEAM_TASKS = ['t12-parallel-backlog'];

/**
 * The writers a run spawned: its sub_agent_start events whose TASK line (or, without one, the prompt's first line) does not
 * start with "Review" or "Re-review". A run with none went solo. Reads the orchestrator's session files; a helper does not spawn.
 */
function writersOf(resultFile) {
  const dir = path.join(path.dirname(resultFile), 'session');
  let n = 0;
  if (!fs.existsSync(dir)) return n;
  for (const sid of fs.readdirSync(dir)) {
    const f = path.join(dir, sid, 'messages.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.includes('sub_agent_start')) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.payload?.type !== 'sub_agent_start') continue;
      const prompt = String(j.payload.prompt ?? '');
      const task = (prompt.match(/^TASK:\s*(.*)$/m) ?? [null, prompt.trim().split('\n')[0]])[1];
      if (!/^(re-?)?review\b/i.test(task.trim())) n++;
    }
  }
  return n;
}

/**
 * The report section of the team tasks: per row its runs, team runs (one writer or more), solo runs and mean writers, and a
 * FLAG for each row whose solo rate is above pass 9's (the v5q row, else this test's pass 9 A/A cell). The hidden tests
 * check the records, not whether writers ran, so a trim that makes konductor go solo can keep its hidden score.
 */
function writersLines(tasks, rowsOf, live = null) {
  const out = [];
  for (const task of tasks.filter((t) => TEAM_TASKS.includes(t))) {
    if (!out.length) out.push('', '## Writers spawned (team or solo)', '', 'Writers: helpers spawned for anything but a review. Solo: no writer.', '', '| task | arm | runs | team | solo | writers a run |', '|---|---|---|---|---|---|');
    const rows = rowsOf(task).map(([label, dir]) => { const w = results(dir).map(writersOf); return { label, runs: w.length, solo: w.filter((x) => x === 0).length, mean: mean(w) }; });
    for (const x of rows) out.push(`| ${task} | ${x.label} | ${x.runs} | ${x.runs - x.solo} | ${x.solo} | ${x.runs ? round1(x.mean) : 'n/a'} |`);
    // A live plan (`live` is its base arm's name) has no pass 9 row: its base arm is the reference.
    const p9 = live ? rows.find((x) => x.label === live && x.runs)
      : rows.find((x) => x.label === 'pass 9 (v5q)' && x.runs) ?? rows.find((x) => x.label.startsWith('pass 9 A/A') && x.runs);
    if (!p9) { out.push('', `No ${live ?? 'pass 9'} runs of ${task} to set the solo guard against.`); continue; }
    for (const x of rows) {
      if (x === p9 || !x.runs || x.label.startsWith('pass 9') || x.label.startsWith('vanilla')) continue;
      if (x.solo / x.runs > p9.solo / p9.runs) out.push('', `FLAG: ${x.label} went solo in ${x.solo} of ${x.runs} ${task} runs, above ${live ?? 'pass 9'}'s ${p9.solo} of ${p9.runs}`);
    }
  }
  return out;
}

/**
 * The files a run wrote, in time order: a file tool's path (fs_write, str_replace, create), and the workspace files each shell
 * command writes (runner/lib/shell-writes.js: heredocs, cat >, tee, sed -i, cp, mv). A file tool's absolute path outside a
 * /work/ folder is kept as given; a scratch copy in the workspace (a hidden folder) is not a write.
 */
function writesOf(resultFile) {
  const out = [];
  for (const e of sessionEvents(resultFile)) {
    if (e.type !== 'tool_call') continue;
    if (e.toolName === 'execute_bash') out.push(...shellWrites(e.args?.command));
    else if (/^(fs_write|str_replace|create|write|edit)/.test(e.toolName ?? '') && e.args?.path) {
      const p = workPath(e.args.path, '');
      if (p) out.push(p); else if (path.isAbsolute(e.args.path) && !e.args.path.includes('/work/')) out.push(e.args.path);
    }
  }
  return out;
}

/**
 * Whether the run wrote a test before its first code write: the first write (writesOf) to a path that looks like a test (test/
 * or tests/ or *.test.* or test_*), against the first write to any other code file. null when the run wrote no code.
 */
function testFirst(resultFile) {
  const writes = writesOf(resultFile);
  const isTest = (p) => /(^|\/)(tests?|__tests__|hidden)\/|\.test\.|(^|\/)test_[^/]*$|_test\.[a-z]+$/.test(p);
  const isCode = (p) => /\.(js|mjs|cjs|ts|py|go|rs|java|rb)$/.test(p);
  const t = writes.findIndex(isTest);
  const c = writes.findIndex((p) => isCode(p) && !isTest(p));
  if (c < 0) return null;
  return t >= 0 && t < c;
}

/**
 * report.runByRun (pr427-more): per task and arm, this test's runs pooled with the readAgainst runs of the same arm (an earlier
 * test's runs first, then this one's, each by replicate), with the mean hidden tests, the test-first count of the runs that wrote
 * code, and each run's hidden tests and order (T test first, C code first, - no code).
 * @param {string} runs this test's runs folder
 * @param {string[]} tasks the plan's tasks
 * @param {object} m the plan
 * @returns {string[]} the report lines
 */
function runByRunLines(runs, tasks, m) {
  const rep = (p) => Number((p.match(/\/r(\d+)\//) ?? [0, 0])[1]);
  const byRep = (fs2) => fs2.sort((a, b) => rep(a) - rep(b));
  const out = ['', `## Run by run, with ${(m.readAgainst ?? []).map((e) => e.label).join(', ')}`, '',
    '| task | arm | runs | hidden tests % | test first (of runs with code) | each run: hidden tests %, order |', '|---|---|---|---|---|---|'];
  for (const task of tasks) {
    for (const arm of [...new Set(m.cells.filter((c) => c.task === task).map((c) => c.arm))]) {
      const dirs = [...(m.readAgainst ?? []).filter((e) => e.arm === arm).map((e) => cellDir(readFolder(e), '', task, arm)), cellDir(runs, '', task, arm)];
      const files = dirs.flatMap((d) => byRep(results(d)));
      const hidden = files.map((f) => hiddenPct(JSON.parse(fs.readFileSync(f, 'utf8'))));
      const order = files.map(testFirst);
      const each = files.map((_, i) => `${hidden[i] === null ? 'n/a' : round1(hidden[i])} ${order[i] === null ? '-' : order[i] ? 'T' : 'C'}`);
      const h = mean(hidden.filter((x) => x !== null));
      out.push(`| ${task} | ${arm} | ${files.length} | ${h === null ? 'n/a' : round1(h)} | ${order.filter((x) => x === true).length} of ${order.filter((x) => x !== null).length} | ${each.join(', ')} |`);
    }
  }
  return out;
}

const SKILLS_LINE_WINDOW = 6000;
/**
 * Whether the agent wrote a `Skills:` line in its first 6,000 characters of text (the run's stream.jsonl, agent_message_chunk
 * events); null when the run kept no stream. The same window as the clean-study skill-loading report.
 * @param {string} resultFile the run's result.json
 */
function skillsLineOf(resultFile) {
  const f = path.join(path.dirname(resultFile), 'stream.jsonl');
  if (!fs.existsSync(f)) return null;
  let text = '';
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (text.length >= SKILLS_LINE_WINDOW) break;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const u = j.data?.update;
    if (u?.sessionUpdate === 'agent_message_chunk') text += u.content?.text ?? '';
  }
  return /^\s*Skills:/m.test(text.slice(0, SKILLS_LINE_WINDOW));
}

/**
 * The skill-loading counts of a set of runs: runs that loaded any skill, needed units (the load check's mustLoad) and how many
 * loaded, the same for the `focus` units alone, and runs with a Skills line of those that kept a stream.
 * @param {string[]} files result.json paths
 * @param {string[]} focus unit names counted on their own
 */
function skillLoad(files, focus = [], m = {}) {
  const rs = files.map((f) => ({ ...JSON.parse(fs.readFileSync(f, 'utf8')), ...rescoredOf(f, m) }));
  const need = rs.flatMap((r) => r.loadCheck?.mustLoad ?? []);
  const named = need.filter((u) => focus.includes(u.unit));
  const lines = files.map(skillsLineOf);
  return {
    runs: files.length, anySkill: rs.filter((r) => (r.skillsLoaded ?? []).length > 0).length,
    needed: need.length, neededLoaded: need.filter((u) => u.loaded).length, focusNeeded: named.length, focusLoaded: named.filter((u) => u.loaded).length,
    withStream: lines.filter((x) => x !== null).length, withLine: lines.filter((x) => x === true).length,
  };
}

/**
 * `{ loadCheck }` from the rescore of a stored baseline run, or {} (use the stored one). A plan's `rescored` ({ runs, out }) names
 * a report/recheck-load.js output: a result.json under `runs` has its loadCheck.v2.json at the same relative path under `out`,
 * scored against today's needed list (load-fairness.json), so a baseline counts needed skills as this test's own runs do.
 */
function rescoredOf(file, m) {
  const r = m.rescored;
  if (!r || !file.startsWith(`${r.runs}/`)) return {};
  const v2 = path.join(r.out, path.relative(r.runs, path.dirname(file)), 'loadCheck.v2.json');
  return fs.existsSync(v2) ? { loadCheck: JSON.parse(fs.readFileSync(v2, 'utf8')) } : {};
}

/** The report section of a plan with `report.skillLine` (the focus units): this test's arms and each readAgainst label, on the plan's tasks only. */
function skillLineLines(runs, tasks, m) {
  const of = (dirs) => skillLoad(dirs.flatMap(results), m.report.skillLine, m);
  const labels = [...new Set((m.readAgainst ?? []).map((e) => e.label))];
  const groups = [
    ...[...new Set(m.cells.map((c) => c.arm))].map((arm) => [arm, tasks.map((t) => cellDir(runs, '', t, arm))]),
    ...labels.map((l) => [l, (m.readAgainst ?? []).filter((e) => e.label === l).flatMap((e) => tasks.map((t) => cellDir(readFolder(e), '', t, e.arm)))]),
  ];
  const frac = (n, d) => `${n} of ${d} (${d ? Math.round((100 * n) / d) : 0}%)`;
  const lines = ['', '## Skill loading', '',
    `Only the plan's tasks. "Named units" are ${m.report.skillLine.join(' and ')}. "Skills line" counts runs whose first 6,000 characters of agent text hold a Skills: line, of the runs that kept a stream.`, '',
    '| arm | runs | ran a skill | needed units loaded | named units loaded | Skills line |', '|---|---|---|---|---|---|'];
  for (const [label, dirs] of groups) {
    const o = of(dirs);
    if (o.runs) lines.push(`| ${label} | ${o.runs} | ${o.anySkill} (${Math.round((100 * o.anySkill) / o.runs)}%) | ${frac(o.neededLoaded, o.needed)} | ${frac(o.focusLoaded, o.focusNeeded)} | ${frac(o.withLine, o.withStream)} |`);
  }
  return lines;
}

/** The markdown report: per task, each arm's runs against the pass 9 and vanilla v5q runs. */
function report(runs, base, r, m = M()) {
  const tasks = [...new Set(m.cells.filter((c) => !c.selection).map((c) => c.task))];
  const lines = [`# Context-fix test (${m.study})`, ''];
  // The plan's own reading rule (s1-power: which metric decides, which only explains), printed before any table.
  if (m.report?.verdictRule) lines.push('## Verdict rule', '', m.report.verdictRule, '');
  if (tasks.length) {
    lines.push(m.live
      ? 'Hidden tests, credits and overhead per arm, means over finished runs. A live plan reads no stored baseline; an A/A row is named by its arm and repeats that arm in this test.'
      : 'Hidden tests, credits and overhead per arm, means over finished runs. The pass 9 and vanilla rows are the v5q runs (the baseline); the A/A row is pass 9 run again in this test.', '');
    lines.push('| task | arm | runs | hidden tests % | credits | helper tool calls | repeat reads | results > 10 KB | skill KB |', '|---|---|---|---|---|---|---|---|---|');
  }
  // The baseline rows read other tests' folders; one with no runs of the task (no v5q run of t8 or t9 exists) is dropped and
  // named under the table. This test's own cells always show.
  const baseRows = (task) => [
    ...(m.live ? [] : [
      ['vanilla (v5q)', cellDir(path.join(base, 'runs'), 'V5Q', task, m.base.vanilla)],
      ['pass 9 (v5q)', cellDir(path.join(base, 'runs'), 'V5Q', task, m.base.arm)],
    ]),
    ...(m.aaFrom && !m.cells.some((c) => c.task === task && c.aa) ? [['pass 9 A/A (reused)', cellDir(m.aaFrom, '', task, m.base.arm)]] : []),
    ...(m.readAgainst ?? []).map((e) => [e.label, cellDir(readFolder(e), '', task, e.arm)]),
  ];
  const rowsOf = (task) => [
    ...baseRows(task).filter(([, dir]) => results(dir).length),
    ...m.cells.filter((c) => c.task === task).map((c) => [c.aa && !m.live ? 'pass 9 A/A' : c.arm, cellDir(runs, '', task, c.arm)]),
  ];
  const noBase = tasks.filter((task) => !baseRows(task).slice(0, 2).some(([, dir]) => results(dir).length));
  const f1 = (x) => (x === null ? 'n/a' : String(round1(x)));
  for (const task of tasks) {
    for (const [label, dir] of rowsOf(task)) {
      const o = results(dir).map(overhead);
      const avg = (k) => mean(o.map((x) => x[k]).filter((x) => x !== null));
      lines.push(`| ${task} | ${label} | ${o.length} | ${f1(avg('hidden'))} | ${f1(avg('credits'))} | ${f1(avg('helperCalls'))} | ${f1(avg('repeats'))} | ${f1(avg('big'))} | ${f1(avg('skillKb'))} |`);
    }
  }
  if (noBase.length && !m.live) lines.push('', ...noBase.map((task) => `${task} has no v5q baseline runs (pass 9 and vanilla were not run on it): its rows are this test's cells only.`));
  if (m.report?.testFirst) {
    lines.push('', '## A test written before the code', '', '| task | arm | runs | test first | code first | no code |', '|---|---|---|---|---|---|');
    for (const task of tasks) {
      for (const [label, dir] of rowsOf(task)) {
        const t = results(dir).map(testFirst);
        lines.push(`| ${task} | ${label} | ${t.length} | ${t.filter((x) => x === true).length} | ${t.filter((x) => x === false).length} | ${t.filter((x) => x === null).length} |`);
      }
    }
  }
  if (m.report?.runByRun) lines.push(...runByRunLines(runs, tasks, m));
  if (m.report?.skillLine) lines.push(...skillLineLines(runs, tasks, m));
  // scopeTests is optional: ctx-s1-s25 has none (its report crashed here on 2026-12-04 and stopped the chain behind it).
  for (const [task, sc] of Object.entries(m.scopeTests ?? {})) {
    lines.push('', `## ${task}: the scope tests`, '', `| arm | runs | ${sc.tests.join(' | ')} |`, `|---|---|${sc.tests.map(() => '---').join('|')}|`);
    for (const [label, dir] of rowsOf(task)) {
      const res = results(dir).map((f) => scopeResults(f, r, sc)).filter(Boolean);
      lines.push(`| ${label} | ${res.length} | ${sc.tests.map((n) => `${res.filter((x) => x[n]).length} of ${res.length}`).join(' | ')} |`);
    }
  }
  lines.push(...writersLines(tasks, rowsOf, m.live ? m.base.arm : null));
  lines.push(...shapeLines(tasks, rowsOf));
  if (selectionSkills(m).length) lines.push(...selectionLines(runs, m));
  if (m.report?.perRun) lines.push(...perRunLines(runs, base, m));
  if (m.report?.scriptCalls) {
    const s = m.report.scriptCalls;
    for (const c of [...new Map(m.cells.map((x) => [`${x.task} ${x.arm}`, x])).values()]) {
      // A retest counts its first test's runs of the same arm too (readAgainst), so the bar reads the whole set.
      const same = (m.readAgainst ?? []).filter((e) => e.arm === c.arm);
      const fs2 = [cellDir(runs, '', c.task, c.arm), ...same.map((e) => cellDir(readFolder(e), '', c.task, e.arm))].flatMap(results);
      const n = fs2.filter((f) => sessionEvents(f).some((e) => e.type === 'tool_call' && JSON.stringify(e.args ?? {}).includes(s))).length;
      lines.push('', `${s} called in ${n} of ${fs2.length} runs (${c.arm}, ${c.task}${same.length ? `; with ${same.map((e) => e.label).join(', ')}` : ''})`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The skills a run's helpers loaded (get_skill in a sub-execution, direct or through a deferred tool_call), one entry per call. */
function helperLoads(resultFile) {
  const seen = new Set();
  const out = [];
  for (const e of sessionEvents(resultFile)) {
    if (!e.helper || e.type !== 'tool_call' || (e.toolCallId && seen.has(e.toolCallId))) continue;
    const name = /get_skill$/.test(e.toolName ?? '') ? e.args?.name : e.toolName === 'tool_call' && /::get_skill$/.test(e.args?.tool_id ?? '') ? e.args?.arguments?.name : null;
    if (!name) continue;
    if (e.toolCallId) seen.add(e.toolCallId);
    out.push(name);
  }
  return out;
}

/**
 * Skill PR #435's rule, judged on the max, not the mean: per run of the `perRun.arms` cells (and the readAgainst runs of those
 * arms, a retest's first test) its hidden tests, credits and review rounds: loads of the `perRun.skills` in the main session,
 * and with its helpers' loads, which the bar reads (the PR caps the loop as a whole). Ready only when no run is over pass 9's
 * largest run on its task (Fable 2026-12-05: the v5q runs, this test's pass 9 cells and readAgainst pass 9 runs) and none is
 * past `maxRounds`. A task with no pass 9 run cannot be read.
 */
function perRunLines(runs, base, m) {
  const p = m.report.perRun;
  const out = ['', '## Per run (judged on the max)', '', `Review rounds: loads of ${p.skills.join(' or ')}, the main session's and its helpers'; the bar reads the helpers' too. Credit bar: pass 9's largest run on the task.`, '',
    '| task | arm | run | hidden tests % | credits | main rounds | rounds with helpers | credit bar |', '|---|---|---|---|---|---|---|---|'];
  const credits = (dir) => results(dir).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).credits).filter((x) => typeof x === 'number');
  const passMax = (task) => {
    const dirs = [cellDir(path.join(base, 'runs'), 'V5Q', task, m.base.arm),
      ...m.cells.filter((c) => c.task === task && c.arm === m.base.arm).map((c) => cellDir(runs, '', task, c.arm)),
      ...(m.readAgainst ?? []).filter((e) => e.arm === m.base.arm).map((e) => cellDir(readFolder(e), '', task, e.arm))];
    const all = dirs.flatMap(credits);
    return all.length ? Math.max(...all) : null;
  };
  const rows = [...new Map(m.cells.filter((x) => p.arms.includes(x.arm)).map((c) => [`${c.task} ${c.arm}`, c])).values()].flatMap((c) => [
    ...(m.readAgainst ?? []).filter((e) => e.arm === c.arm).map((e) => [c.task, e.label, cellDir(readFolder(e), '', c.task, e.arm)]),
    [c.task, c.arm, cellDir(runs, '', c.task, c.arm)]]);
  let maxR = 0; const over = []; const unread = new Set(); const bars = new Map();
  for (const [task, label, dir] of rows) {
    const bar = passMax(task);
    bars.set(task, bar);
    results(dir).forEach((f, i) => {
      const r = JSON.parse(fs.readFileSync(f, 'utf8'));
      const main = (r.skillsLoaded ?? []).filter((s) => p.skills.includes(s.name)).length;
      const all = main + helperLoads(f).filter((n) => p.skills.includes(n)).length;
      maxR = Math.max(maxR, all);
      if (bar === null) unread.add(task);
      else if ((r.credits ?? 0) > bar) over.push(`${task}: ${round1(r.credits)} over ${round1(bar)}`);
      out.push(`| ${task} | ${label} | ${i + 1} | ${round1(hiddenPct(r) ?? 0)} | ${round1(r.credits ?? 0)} | ${main} | ${all} | ${bar === null ? 'n/a' : round1(bar)} |`);
    });
  }
  const roundsPart = `max review rounds ${maxR}${maxR > p.maxRounds ? ` (past ${p.maxRounds})` : ''}`;
  if (unread.size) out.push('', `not ready: ${[...unread].map((t) => `no pass 9 run of ${t}`).join(', ')}, so its credit bar cannot be read; ${roundsPart}`);
  else if (over.length || maxR > p.maxRounds) out.push('', `not ready: ${over.length ? `a run over pass 9's largest run on its task (${over.join(', ')}), ` : ''}${roundsPart}`);
  else out.push('', `ready on the max: no run over pass 9's largest run on its task (${[...bars].map(([t, b]) => `${t}: ${round1(b)}`).join(', ')}), max review rounds ${maxR} (none past ${p.maxRounds})`);
  return out;
}

/**
 * The report section of the selection cells: per run whether the skill loaded (read as `cap trigger` reads a live run, trigger.js
 * liveRows), per arm the load and none requests it got right, and the largest run's credits, which prices the full set (times 1.2).
 */
function selectionLines(runs, m) {
  const { liveRows, namedPaths } = require('../../cap/trigger.js');
  // The paths the run's request (prompt.txt) names that its workspace does not hold; none when the run kept no prompt.
  const missingNamed = (dir) => {
    const p = path.join(dir, 'prompt.txt');
    if (!fs.existsSync(p)) return [];
    return namedPaths(fs.readFileSync(p, 'utf8')).filter((n) => !fs.existsSync(path.join(dir, 'workspace', n)));
  };
  const f1 = (x) => (x === null || x === undefined ? 'n/a' : String(round1(x)));
  const out = ['', '## Selection requests', '', 'One run a request and arm, stopped at the first skill load. Right: the skill loaded on a load request, or did not on a none request.', '',
    '| skill | request | expect | arm | loaded it | others loaded | credits |', '|---|---|---|---|---|---|---|'];
  const per = new Map();
  const perSkill = new Map();
  const all = [];
  for (const c of m.cells.filter((x) => x.selection)) {
    for (const f of results(cellDir(runs, '', c.task, c.arm))) {
      const res = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (typeof res.credits === 'number') all.push(res.credits);
      const a = per.get(c.arm) ?? { load: [0, 0], none: [0, 0], credits: [], noDoc: 0 };
      per.set(c.arm, a);
      // Found-file guard (#433, Fable 2026-12-05): a request that names a file its run's workspace lacks never reached the skill
      // decision, so the run is a test error, not a load or a miss.
      const missing = missingNamed(path.dirname(f));
      if (missing.length) {
        a.noDoc++;
        out.push(`| ${c.selection} | ${res.triggerQuery?.queryId ?? c.task} | ${res.triggerQuery?.expect ?? '-'} | ${c.arm} | no document (test error: ${missing.join(', ')} missing) | - | ${f1(res.credits)} |`);
        continue;
      }
      const { rows, dropped } = liveRows([res], { kind: 'skill', name: c.selection });
      if (!rows.length) { out.push(`| ${c.selection} | ${c.task} | - | ${c.arm} | not read (${Object.keys(dropped).filter((k) => dropped[k]).join(', ')}) | - | ${f1(res.credits)} |`); continue; }
      const row = rows[0];
      a[row.expect][1]++;
      if (row.expect === 'load' ? row.hit : !row.hit) a[row.expect][0]++;
      if (typeof row.credits === 'number') a.credits.push(row.credits);
      out.push(`| ${c.selection} | ${row.queryId} | ${row.expect} | ${c.arm} | ${row.hit ? 'yes' : 'no'} | ${row.fired.join(', ') || '-'} | ${f1(row.credits)} |`);
      // pairWith (the #433 pair test): a load request of this skill is a none request of the paired one, and the other way round,
      // so the same run reads both; the per-skill table below counts each skill.
      const reads = [[c.selection, row.expect, row.hit]];
      if (c.pairWith) {
        const pair = liveRows([res], { kind: 'skill', name: c.pairWith }).rows[0];
        const expect = row.expect === 'load' ? 'none' : 'load';
        reads.push([c.pairWith, expect, pair.hit]);
        out.push(`| ${c.pairWith} | ${row.queryId} | ${expect} | ${c.arm} | ${pair.hit ? 'yes' : 'no'} | ${pair.fired.join(', ') || '-'} | ${f1(row.credits)} |`);
      }
      for (const [skill, expect, hit] of reads) {
        const k = `${skill} | ${c.arm}`;
        const s = perSkill.get(k) ?? { load: [0, 0], none: [0, 0] };
        perSkill.set(k, s);
        s[expect][1]++;
        if (expect === 'load' ? hit : !hit) s[expect][0]++;
      }
    }
  }
  out.push('', '| arm | load right | none right | credits max | credits mean | test errors (no document) |', '|---|---|---|---|---|---|');
  for (const [arm, a] of per) out.push(`| ${arm} | ${a.load[0]} of ${a.load[1]} | ${a.none[0]} of ${a.none[1]} | ${f1(a.credits.length ? Math.max(...a.credits) : null)} | ${f1(mean(a.credits))} | ${a.noDoc} |`);
  if (m.cells.some((x) => x.pairWith)) {
    out.push('', 'Per skill (each run of a paired request read for both skills):', '', '| skill | arm | load right | none right |', '|---|---|---|---|');
    for (const [k, s] of perSkill) out.push(`| ${k} | ${s.load[0]} of ${s.load[1]} | ${s.none[0]} of ${s.none[1]} |`);
  }
  if (all.length) out.push('', `Price: largest selection run ${f1(Math.max(...all))} credits; times 1.2: ${f1(Math.max(...all) * 1.2)} a run for the rest of the set.`);
  return out;
}

/** The folders of the tests this one runs after: a manifest name (its `folder`) or an absolute path. */
function after(m = M()) {
  return (m.after ?? []).map((e) => (e.startsWith('/') ? e : JSON.parse(fs.readFileSync(path.join(__dirname, '../../packs/konductor/suites', `${e}.manifest.json`), 'utf8')).folder));
}

/** The text an agent loads at start in an installed tree: its prompt and each context file it lists, as trimmed non-empty lines. */
function agentLines(tree, agent) {
  const spec = JSON.parse(fs.readFileSync(path.join(tree, 'agents', `${agent}.agent-spec.json`), 'utf8'));
  const ctx = spec.dependencies?.context?.contextNames ?? [];
  const text = [spec.config?.systemPrompt ?? '', ...ctx.map((f) => fs.readFileSync(path.join(tree, 'context', f), 'utf8'))].join('\n');
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !/^#+ /.test(l) && !/^[-|: ]+$/.test(l));
}

/** For m.rulesCheck { arm, agents }: per agent, the lines the pass 9 arm's text holds that the arm's does not (moved lines are kept). */
function rulesCheck(ct, base, m = M()) {
  if (!m.rulesCheck) return '';
  const p9 = armDir(planOf(base).arm);
  const arm = armDir(planOf(path.join(ct, 'arms', m.rulesCheck.arm)).arm);
  const out = [];
  for (const a of m.rulesCheck.agents) {
    const now = new Set(agentLines(arm, a));
    const lost = agentLines(p9, a).filter((l) => !now.has(l));
    out.push(lost.length ? `rules check ${a}: ${lost.length} line(s) of pass 9's installed text not in ${m.rulesCheck.arm}: ${lost.map((l) => JSON.stringify(l.slice(0, 120))).join('; ')}` : `rules check ${a}: every line of pass 9's installed text is in ${m.rulesCheck.arm}: ok`);
  }
  return out.join('\n');
}

function main(argv) {
  const [cmd, ...a] = argv;
  const m = M();
  const fail = (why) => { if (why) { console.log(why); return 1; } return 0; };
  if (cmd === 'cells') for (const c of cells(m)) console.log(c.join(' '));
  else if (cmd === 'limits') console.log(`${m.cap} ${m.runLimit} ${m.runFloor}`);
  else if (cmd === 'arms') for (const l of armLines(m)) console.log(l);
  else if (cmd === 'forecast') { const f = forecast(m); console.log(`expected ${f.expected} ${m.harness === 'claude' ? 'USD' : 'credits'} for ${f.runs} runs (${f.withFactor} with the forecast factor ${m.forecastFactor})`); }
  else if (cmd === 'remaining' && a.length === 1) console.log(remaining(a[0], m));
  else if (cmd === 'last-run' && a.length === 0) { const l = lastRunCap(m); console.log(`${l.cap} ${l.runs} ${l.floor}`); }
  else if (cmd === 'timeout' && a.length === 1) console.log(m.timeouts?.[a[0]] ?? '-');
  else if (cmd === 'freeze' && a.length === 7) freeze(...a);
  else if (cmd === 'spec' && a.length === 3) console.log(spec(a[0], a[1], a[2], m));
  else if (cmd === 'check' && a.length === 2) return fail(check(a[0], a[1], m));
  else if (cmd === 'baseline' && a.length === 1) return fail(baseline(a[0], m));
  else if (cmd === 'stop' && a.length === 4) return fail(stopWhy(a[0], a[1], a[2], a[3], m));
  else if (cmd === 'drift' && a.length === 2) return fail(driftWhy(a[0], a[1], m));
  else if (cmd === 'futility' && a.length === 1) return fail(futilityWhy(a[0], m));
  else if (cmd === 'report' && a.length === 3) process.stdout.write(report(a[0], a[1], a[2], m));
  else if (cmd === 'after' && a.length === 0) for (const f of after(m)) console.log(f);
  else if (cmd === 'order' && a.length === 0) console.log(m.order === 'interleave' ? 'interleaved by run (rep 1 of every cell, then rep 2, ...)' : 'cell by cell');
  else if (cmd === 'rules-check' && a.length === 2) { const x = rulesCheck(a[0], a[1], m); if (x) console.log(x); }
  else if (cmd === 'fit-gate' && a.length === 0) { const g = fitGate(m); console.log(g.line); return g.fits ? 0 : 1; }
  else if (cmd === 'selection' && a.length === 1) console.log(selectionOf(a[0], m));
  else if (cmd === 'extra-tasks' && a.length === 1) console.log(extraTasksOf(a[0], m));
  else if (cmd === 'early-floor' && a.length === 1) console.log(earlyFloor(a[0], m) ?? '-');
  else if (cmd === 'stop-args' && a.length === 0) console.log(stopArgs(m));
  else if (cmd === 'recheck-gate' && a.length === 1) { const g = recheckGate(a[0], m); console.log(g.line); return g.state === 'refused' ? 1 : g.state === 'wait' ? 3 : 0; }
  else if (cmd === 'selection-skills' && a.length === 0) for (const s of selectionSkills(m)) console.log(s);
  else if (cmd === 'selection-args' && a.length === 2) for (const x of selectionArgs(a[0], m, a[1])) console.log(x);
  else if (cmd === 'selection-cells' && a.length === 0) for (const t of new Set(m.cells.filter((c) => c.selection).map((c) => `${c.task} ${c.selection}`))) console.log(t);
  else { console.error('usage: ctxtest.js cells | limits | arms | forecast | remaining RUNS | last-run | timeout TASK | freeze DIR NAME ARM HASH BENCH KSHA DRAFT | spec CT BASE NAME | check CT BASE | baseline R | stop RUNS BASE TASK ARM | drift RUNS BASE | report RUNS BASE R | extra-tasks R | selection TASK | selection-skills | selection-args SKILL R | selection-cells'); return 64; }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { lastRunCap, recheckGate, earlyFloor, fitGate, stopArgs, withVariant, rescoredOf, pilotReport, sessionEvents, writesOf, writersOf, docShape, withOptional, armLines, futilityWhy, selectionOf, extraTasksOf, selectionSkills, selectionArgs, after, rulesCheck, agentLines, testFirst, cells, forecast, remaining, freeze, check, spec, baseline, stopWhy, driftWhy, readsOf, overhead, scopeResults, report, skillsLineOf, skillLoad };
