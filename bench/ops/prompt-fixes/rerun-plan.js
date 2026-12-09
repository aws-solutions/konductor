#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Free helper of run-rerun-v5.sh (bench/ops/workspace): the LITE and STANDARD reruns, vanilla against konductor-adaptive-v5q.
// No model call; reads files only (extract reads the old runs' ledgers, once, to write rerun-old-credits.json).
//   node rerun-plan.js cells STEP GATE              one "batch task arm rep" line per run, in run order (rep, batch, task: vanilla then v5q)
//   node rerun-plan.js plan STEP GATE               JSON: runs, forecast, high, ceiling, caps, hard limits and sources per task
//   node rerun-plan.js lines STEP GATE              the same as the lines the owner reads (runs, forecast, cap, limits, time)
//   node rerun-plan.js limit STEP GATE TASK ARM     the hard run limit of one run (credits, or USD for a Claude Code arm)
//   node rerun-plan.js remaining STEP GATE RUNS     forecast of the runs not yet done under RUNS (RUNS/BATCH/TASK/ARM/rN.done)
//   node rerun-plan.js may-start STEP GATE RUNS     exit 0 when the next run may start (cap and 60% rule); else 1 and why. Reads the ledgers
//   node rerun-plan.js extract OUT                  writes the old-credits table from the old runs' ledgers
// STEP is lite, standard-a, standard-b (Kiro credits), claude-a or claude-b (Claude Code, USD). GATE is the task gate's JSON:
// lite-helper.js gate (lite) or standard/helper.js plan (standard). The forecast is each task's mean over the old runs (what the
// credit ledgers charged, never the nominal plan): vanilla from the old LITE or STANDARD vanilla runs; v5q from the v4 adaptive
// mean of the same task where v4 ran it (3 runs or more), else the old vanilla mean times the median v4 adaptive-to-vanilla
// ratio; both times REVIEW_FACTOR for the longer reviews of v5q.

const fs = require('node:fs');
const path = require('node:path');

const VANILLA = 'vanilla';
const V5 = 'konductor-adaptive-v5q';
const OLD_FILE = path.join(__dirname, 'rerun-old-credits.json');
// The old runs the table is read from; the standard v2 ledgers also hold the Claude Code units under claude/.
// The LITE runs sit in the owner workspace, which comes from KONDUCTOR_WS (no host path is committed, DEBT D-343).
const LITE_RUNS = 'reports/lite-run-2026-11-21/runs';
const OLD_RUNS = {
  standard: '/var/tmp/konductor-standard-v2/runs',
  v4: '/var/tmp/konductor-prompt-fix-v4/runs',
  cc: '/var/tmp/konductor-standard-v2/claude/runs',
};
function oldRuns() {
  const ws = process.env.KONDUCTOR_WS;
  if (!ws) throw Object.assign(new Error('STOP: set KONDUCTOR_WS to the owner workspace (the folder that holds reports/), then run extract again'), { exitCode: 2 });
  return { lite: path.join(ws, LITE_RUNS), ...OLD_RUNS };
}
// The table names the workspace by its variable, so the committed file carries no host path.
function sourcesOf(dirs) {
  const ws = process.env.KONDUCTOR_WS;
  return Object.fromEntries(Object.entries(dirs).map(([k, d]) => [k, ws && d.startsWith(`${ws}/`) ? `$KONDUCTOR_WS/${d.slice(ws.length + 1)}` : d]));
}
const REVIEW_FACTOR = 1.2; // Fable's allowance for the longer L2 to L4 reviews of v5q (reports/v5q-final-2026-11-30.md)
const HIGH_FACTOR = 1.5; // the high forecast: every run 50% over its mean (v4 adaptive sd was 112% of its mean, so this is a floor for a few runs, not for all)
const STOP_SHARE = 0.6; // from 60% of the cap spent, a run starts only while spent plus the runs left stay within it
const SEC_PER_CREDIT = 16; // v4: adaptive 292 s over 18.9 credits, vanilla 117 s over 6.9 (study-v4-results-2026-11-30.md)
const SEC_PER_RUN = 60; // one bench call: arm install, workspace, hidden tests
const CC_SEC_PER_RUN = 340; // Claude Code, measured: the old stage A ran 84 runs of 4 arms from 06:43 to 14:44 on 2026-11-30
// Judge USD a run: the blind quality pack, mean and p90 (study.js JUDGE, from the v2 quality-pack plan).
const JUDGE_RUN = { mean: 0.0204, p90: 0.0297 };
const CC_RUN_USD = 8; // claude's own --max-budget-usd, as the old Claude Code stage

const STEPS = {
  lite: { kind: 'kiro', gate: 'lite', reps: [1, 2, 3], base: { vanilla: 30, v5: 80 }, margin: 1.35 },
  'standard-a': { kind: 'kiro', gate: 'standard', reps: [1], base: { vanilla: 30, v5: 80 }, margin: 1.35 },
  'standard-b': { kind: 'kiro', gate: 'standard', reps: [2], base: { vanilla: 30, v5: 80 }, margin: 1.35 },
  'claude-a': { kind: 'claude', gate: 'standard', reps: [1], base: { vanilla: CC_RUN_USD, v5: CC_RUN_USD }, margin: 1.35 },
  'claude-b': { kind: 'claude', gate: 'standard', reps: [2], base: { vanilla: CC_RUN_USD, v5: CC_RUN_USD }, margin: 1.35 },
};
const armIds = (step) => (STEPS[step].kind === 'claude' ? [`cc-${VANILLA}`, `cc-${V5}`] : [VANILLA, V5]);
const up = (x, n) => Math.ceil(x / n) * n;
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const need = (step) => { if (!STEPS[step]) throw new Error(`step must be ${Object.keys(STEPS).join(', ')}`); return STEPS[step]; };
const readGate = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const old = () => JSON.parse(fs.readFileSync(OLD_FILE, 'utf8'));

/** The runs in order: for each rep, batch and task, vanilla then v5q, so a stop leaves whole pairs. */
function cells(step, gate) {
  const s = need(step);
  const [va, v5] = armIds(step);
  const ids = new Set(gate.run.map((t) => t.id));
  const out = [];
  for (const rep of s.reps) {
    for (const [batch, b] of Object.entries(gate.batches)) {
      for (const task of b.tasks.filter((t) => ids.has(t))) out.push({ batch, task, arm: va, rep }, { batch, task, arm: v5, rep });
    }
  }
  return out;
}

/** Mean credits of a vanilla run of `task` and where it came from: the step's own old study first, then the other, then the gate's pilot cost. */
function vanillaMean(table, task, gateName, gate) {
  const t = table.tasks[task] || {};
  const order = gateName === 'lite' ? ['lite', 'standard', 'v4'] : ['standard', 'lite', 'v4'];
  for (const k of order) if (t[k]?.vanilla?.n >= 1) return { mean: t[k].vanilla.mean, from: `old ${k} vanilla, ${t[k].vanilla.n} runs` };
  const pilot = gate.run.find((x) => x.id === task)?.credits;
  if (Number.isFinite(pilot)) return { mean: pilot, from: 'gate pilot cost' };
  const b = gate.batches[gate.run.find((x) => x.id === task)?.batch];
  return { mean: b ? b.expected / b.tasks.length : 4, from: 'batch mean' };
}

/** Credits (or USD) a run of `task` may cost per arm, with its source; Claude Code arms are the Kiro forecast times the measured USD a credit. */
function perTask(step, gate, table = old()) {
  const s = need(step);
  const out = {};
  for (const t of gate.run) {
    const v = vanillaMean(table, t.id, s.gate, gate);
    const a4 = table.tasks[t.id]?.v4?.adaptive;
    const adaptive = a4?.n >= 3 ? { mean: a4.mean, from: `v4 adaptive, ${a4.n} runs` } : { mean: v.mean * table.ratio.median, from: `vanilla x ${r2(table.ratio.median)} (median v4 ratio)` };
    const e = { vanilla: v.mean, v5: Math.max(v.mean, adaptive.mean * REVIEW_FACTOR) };
    if (s.kind === 'claude') { e.vanilla *= table.cc.usdPerCredit; e.v5 *= table.cc.usdPerCredit; }
    out[t.id] = { ...e, vanillaFrom: v.from, v5From: adaptive.from };
  }
  return out;
}

/** The hard run limit: the base, or twice the task's forecast when that is more (up to 5, at most 150 credits); Claude Code keeps claude's USD 8. */
function limit(step, gate, task, arm, table = old()) {
  const s = need(step);
  const key = arm.endsWith(V5) ? 'v5' : 'vanilla';
  if (s.kind === 'claude') return s.base[key];
  const e = perTask(step, gate, table)[task][key];
  return Math.min(150, Math.max(s.base[key], up(2 * e, 5)));
}

function plan(step, gate, table = old()) {
  const s = need(step);
  const list = cells(step, gate);
  const per = perTask(step, gate, table);
  const cost = (c) => per[c.task][c.arm.endsWith(V5) ? 'v5' : 'vanilla'];
  const sum = (arm) => list.filter((c) => c.arm.endsWith(arm)).reduce((n, c) => n + cost(c), 0);
  const lim = (c) => limit(step, gate, c.task, c.arm, table);
  const expected = { vanilla: r1(sum(VANILLA)), v5q: r1(sum(V5)) };
  expected.total = r1(expected.vanilla + expected.v5q);
  const usd = s.kind === 'claude';
  const cap = usd ? up(expected.total * s.margin, 5) : up(expected.total * s.margin, 50);
  const judge = { runs: list.length, mean: r2(list.length * JUDGE_RUN.mean), p90: r2(list.length * JUDGE_RUN.p90) };
  const ceiling = r1(list.reduce((n, c) => n + lim(c), 0));
  const sec = usd ? list.length * CC_SEC_PER_RUN : expected.total * SEC_PER_CREDIT + list.length * SEC_PER_RUN;
  return { step, unit: usd ? 'USD' : 'credits', arms: armIds(step), runs: list.length, tasks: gate.run.length, expected, high: r1(expected.total * HIGH_FACTOR), ceiling, cap, stopAt: r1(STOP_SHARE * cap), judge,
    hours: { low: r1((sec * 0.7) / 3600), mid: r1(sec / 3600), high: r1((sec * 1.3) / 3600) }, perTask: per, limits: Object.fromEntries(list.map((c) => [`${c.task}|${c.arm}`, lim(c)])) };
}

/** Forecast of the runs not yet done (a .done file under RUNS/BATCH/TASK/ARM/rN), for the 60% rule. v5q cells already carry the review factor. */
function remaining(step, gate, runs, table = old()) {
  const per = perTask(step, gate, table);
  const dir = (arm) => (arm === V5 && process.env.RERUN_V5_DIR) || arm; // run-rerun-v5.sh names the v5 slot's folder after the arm in it
  return r1(cells(step, gate).reduce((n, c) => (fs.existsSync(path.join(runs, c.batch, c.task, dir(c.arm), `r${c.rep}.done`)) ? n : n + per[c.task][c.arm.endsWith(V5) ? 'v5' : 'vanilla']), 0));
}

/** Null when the next run of `arm` may start, else the reason: spend plus its hard limit within the cap, and the 60% rule. */
function mayStart(step, gate, runs, spentNow, arm, task, cap, table = old()) {
  const lim = limit(step, gate, task, arm, table);
  const u = plan(step, gate, table).unit;
  if (spentNow + lim > cap) return `cap: ${r2(spentNow)} ${u} spent of ${cap}, and one more ${arm} run may cost up to ${lim}`;
  if (spentNow >= STOP_SHARE * cap) {
    const ahead = spentNow + remaining(step, gate, runs, table);
    if (ahead > cap) return `60% stop: ${r2(spentNow)} ${u} spent of ${cap} and the runs left may cost ${r1(ahead - spentNow)} more, which passes the cap`;
  }
  return null;
}

// ---- extract: the old runs' ledgers to the table the forecast reads
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function ledgerFiles(dir) {
  const out = [];
  const walk = (d) => {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isDirectory() && e.name !== 'workspace' && e.name !== 'node_modules') walk(path.join(d, e.name));
      else if (e.name === 'credit-ledger.jsonl') out.push(path.join(d, e.name));
    }
  };
  walk(dir);
  return out;
}

function stat(xs) { return { n: xs.length, mean: r2(mean(xs)), max: r2(Math.max(...xs)) }; }

/** Per task and arm: runs, mean and max of the credits the ledgers charged (a cut run counts what was charged). */
function collect(dir, armName) {
  const by = {};
  for (const f of ledgerFiles(dir)) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.kind !== 'run' || j.unit !== 'credits' || !j.task || !j.arm) continue;
      const c = j.charged ?? j.credits;
      if (!Number.isFinite(c)) continue;
      ((by[j.task] ||= {})[armName(j.arm)] ||= []).push(c);
    }
  }
  return by;
}

/** USD of the Claude Code runs per arm (result.json costUsd), one value a run. */
function ccUsd(dir) {
  const by = {};
  const walk = (d) => {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isDirectory() && e.name !== 'workspace' && e.name !== 'node_modules') walk(path.join(d, e.name));
      else if (e.name === 'result.json') {
        try { const r = JSON.parse(fs.readFileSync(path.join(d, e.name), 'utf8')); if (r.armId === 'cc-vanilla' && Number.isFinite(r.costUsd)) (by[r.taskId] ||= []).push(r.costUsd); } catch { /* partial file */ }
      }
    }
  };
  walk(dir);
  return by;
}

function extract(out, dirs = oldRuns()) {
  const tasks = {};
  const put = (study, by) => { for (const [t, arms] of Object.entries(by)) for (const [arm, xs] of Object.entries(arms)) ((tasks[t] ||= {})[study] ||= {})[arm] = stat(xs); };
  put('lite', collect(dirs.lite, (a) => a));
  put('standard', collect(dirs.standard, (a) => a));
  put('v4', collect(dirs.v4, (a) => (a === 'konductor-adaptive' ? 'adaptive' : a)));
  const ratios = Object.entries(tasks).filter(([id, t]) => t.v4?.vanilla?.n >= 3 && t.v4?.adaptive?.n >= 3 && !/carddemo/.test(id)).map(([id, t]) => ({ task: id, ratio: r2(t.v4.adaptive.mean / t.v4.vanilla.mean) }));
  // Claude Code USD a credit: cc-vanilla USD a run over the Kiro vanilla credits of the same tasks (old standard).
  const usd = ccUsd(dirs.cc);
  const both = Object.keys(usd).filter((t) => tasks[t]?.standard?.vanilla);
  const usdPerCredit = both.length ? r2(mean(both.flatMap((t) => usd[t])) / mean(both.map((t) => tasks[t].standard.vanilla.mean))) : 0.09;
  const table = { generated: new Date().toISOString(), sources: sourcesOf(dirs), tasks, ratio: { median: r2(median(ratios.map((r) => r.ratio))), tasks: ratios }, cc: { usdPerCredit, tasks: both.length, runs: both.reduce((n, t) => n + usd[t].length, 0) } };
  fs.writeFileSync(out, `${JSON.stringify(table, null, 1)}\n`);
  return table;
}

function lines(step, gate) {
  const p = plan(step, gate);
  const u = p.unit;
  const L = [];
  L.push(`${step}: ${p.runs} runs (${p.tasks} tasks, arms ${p.arms.join(' and ')}, reps ${STEPS[step].reps.join(',')}), one bench call each, parallel 1`);
  L.push(`forecast from the old runs' real ${u}: vanilla ${p.expected.vanilla}, v5q ${p.expected.v5q}, total ${p.expected.total}; high (every run 50% over) ${p.high}; ceiling (every run at its hard limit) ${p.ceiling}`);
  L.push(`proposed cap: ${p.cap} ${u} (the owner approves it); a run starts only with its hard limit left under the cap; from ${p.stopAt} spent, only while spent plus the runs left stay within it`);
  const lv = Object.values(p.limits);
  L.push(`hard run limit: vanilla ${Math.min(...Object.entries(p.limits).filter(([k]) => !k.endsWith(V5)).map(([, v]) => v))} to ${Math.max(...Object.entries(p.limits).filter(([k]) => !k.endsWith(V5)).map(([, v]) => v))}, v5q ${Math.min(...Object.entries(p.limits).filter(([k]) => k.endsWith(V5)).map(([, v]) => v))} to ${Math.max(...Object.entries(p.limits).filter(([k]) => k.endsWith(V5)).map(([, v]) => v))} ${u} (${lv.length} limits)`);
  L.push(`time: about ${p.hours.mid} hours (${p.hours.low} to ${p.hours.high}), ${p.unit === 'USD' ? `${CC_SEC_PER_RUN} s a run` : `${SEC_PER_CREDIT} s a credit plus ${SEC_PER_RUN} s a run`}`);
  L.push(`judge (blind quality pack, USD): ${p.judge.runs} runs, ${p.judge.mean} mean to ${p.judge.p90} at p90`);
  return L;
}

// judge-head R PIN: the judge-only mode of run-rerun-v5.sh runs from a checkout that is newer than the commit the study was frozen at (the
// report's --complete-pairs came after it), so the exact-head check is relaxed to "R holds PIN". The judge pass then uses R's judge code and
// quality pack; each judgment is stamped with the pack and task revision it was made against, and the report lists any that went stale.
// Returns why R may not run it, or null.
// Files whose change since PIN would change what a judge reads: the prompt, bundle, quote and mask code, the pack and its criteria, the judge
// model list, the tasks' rubrics and answer keys. A file added since (a new task) does not count; the ledger and routing code is not listed.
// 2026-12-08: no judge input differed between a325e9a5a and 6dbc8831d (204 LITE prompts and bundles, every task revision, pack 7a4704facfda).
const JUDGE_INPUTS = ['bench/judge/pack', 'bench/judge/view', 'bench/judge/views.js', 'bench/judge/bundle.js', 'bench/judge/prompts.js', 'bench/judge/system-prompt.js',
  'bench/judge/revision.js', 'bench/judge/redact.js', 'bench/judge/markers.js', 'bench/judge/quote.js', 'bench/judge/validate.js', 'bench/judge/score.js', 'bench/criteria',
  'bench/plugins/opencode/judge-models.json', ':(glob)bench/packs/konductor/scenarios/t*/*.json', ':(glob)bench/packs/konductor/fixtures/**/.bench-answer-key.md'];

function judgeHead(r, pin) {
  const git = (...a) => require('node:child_process').spawnSync('git', ['-C', r, ...a], { encoding: 'utf8' });
  if (git('merge-base', '--is-ancestor', pin, 'HEAD').status !== 0) return `${r} does not hold the frozen bench commit ${String(pin).slice(0, 9)}`;
  const changed = git('diff', '--name-only', '--diff-filter=MDRT', pin, 'HEAD', '--', ...JUDGE_INPUTS).stdout.split('\n').filter(Boolean);
  return changed.length ? `${changed[0]} changed since the frozen commit ${String(pin).slice(0, 9)}${changed.length > 1 ? ` (and ${changed.length - 1} more)` : ''}: a judge input differs, so the judges would not read what the study froze` : null;
}

function main([cmd, step, gateFile, a, b, c]) {
  if (cmd === 'judge-head') { const why = judgeHead(step, gateFile); if (why) { console.log(why); return 1; } return 0; }
  if (cmd === 'extract') { const t = extract(step); console.log(`${Object.keys(t.tasks).length} tasks, median v4 ratio ${t.ratio.median}, Claude Code USD a credit ${t.cc.usdPerCredit}`); return 0; }
  const g = gateFile ? readGate(gateFile) : null;
  if (cmd === 'cells') { for (const x of cells(step, g)) console.log(`${x.batch} ${x.task} ${x.arm} ${x.rep}`); return 0; }
  if (cmd === 'plan') { console.log(JSON.stringify(plan(step, g), null, 2)); return 0; }
  if (cmd === 'lines') { console.log(lines(step, g).join('\n')); return 0; }
  if (cmd === 'limit') { console.log(limit(step, g, a, b)); return 0; }
  if (cmd === 'remaining') { console.log(remaining(step, g, a)); return 0; }
  if (cmd === 'may-start') { // RUNS SPENT ARM TASK CAP
    const why = mayStart(step, g, a, Number(b), c, process.argv[8], Number(process.argv[9]));
    if (why) { console.log(why); return 1; }
    return 0;
  }
  console.error('usage: rerun-plan.js cells|plan|lines STEP GATE | limit STEP GATE TASK ARM | remaining STEP GATE RUNS | may-start STEP GATE RUNS SPENT ARM TASK CAP | extract OUT');
  return 64;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) {
    if (!e.exitCode) throw e;
    console.error(e.message);
    process.exitCode = e.exitCode;
  }
}

module.exports = { VANILLA, V5, STEPS, REVIEW_FACTOR, JUDGE_RUN, armIds, cells, perTask, limit, plan, remaining, mayStart, extract, lines, judgeHead };
