#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Free helper of the `v5q` step of run-v4-followups.sh (bench/ops/workspace). No model call; reads and writes files only.
//   node v5q-plan.js cells                  one "task arm rep" line per run, in run order: per task, vanilla then v5 for each rep
//   node v5q-plan.js tasks                  one "task reps" line per task
//   node v5q-plan.js forecast              "vanilla V, v5q A (B with the L2 to L4 reviews), total T (U)": credits at the v4 means
//   node v5q-plan.js timeout TASK          the task's --timeout-sec, or "-" when the task file's own limit stays
//   node v5q-plan.js remaining RUNS        credits the runs not yet done under RUNS (the V5Q/TASK/ARM/rN.done files) may still cost
//   node v5q-plan.js freeze DIR ARM HASH BENCH_SHA KONDUCTOR_SHA
//                                          writes DIR/plan.json for the built v5 arm (ARM is NAME=dir:PATH) with a sha256 of its tree
//   node v5q-plan.js check DIR              exit 0 when DIR/plan.json exists and the arm tree still has the frozen hash; else 1 and why
//   node v5q-plan.js get DIR FIELD          prints one plan.json field
// The tasks and reps are the owner's set of 2026-11-30 (reports/fable-konductor-quality-plan-v5-2026-11-30.md section 4, t9
// left out until its wording fix, t1 the no-regression control); t6 runs with 1200 s so reviews are not cut. probe-e2e-explicit-yes
// is the Fix 1 probe (Fable's whole-stack review, 2026-11-30): the only task where the SOP stop rules (Fix 1, S415.2 to S415.7) can
// show, scored by its own checks. The means come from reports/fable-konductor-improvements-v4-2026-11-30.md, section 3 (the probe's
// from its table: vanilla 2.1, adaptive 8.9).

const fs = require('node:fs');
const path = require('node:path');
const { treeHash } = require('./carddemo-git.js');

const VANILLA = 'vanilla';
const V5 = 'konductor-adaptive-v5q';
// L2 to L4 make the reviews longer; Fable allows 20% on top of the v4 adaptive mean (the forecast, not a limit).
const REVIEW_FACTOR = 1.2;
// Per task: reps, the v4 mean credits of a vanilla run and of a konductor-adaptive run (counted in full), and an optional timeout.
const TASKS = [
  { id: 't12-parallel-backlog', reps: 6, vanilla: 8.9, adaptive: 33.5 },
  { id: 't2-dr-rate-limits', reps: 5, vanilla: 12.0, adaptive: 39.3 },
  { id: 't6-req-data-export', reps: 5, vanilla: 7.5, adaptive: 34.3, timeoutSec: 1200 },
  { id: 't4-threat-model-webhooks', reps: 3, vanilla: 5.2, adaptive: 30.3 },
  { id: 't1-bug-date-range', reps: 3, vanilla: 1.7, adaptive: 2.9 },
  { id: 'probe-e2e-explicit-yes', reps: 3, vanilla: 2.1, adaptive: 8.9 },
];

/** The runs in order: for each task and rep, vanilla then v5, so a stop leaves whole pairs. */
function cells() {
  return TASKS.flatMap((t) => Array.from({ length: t.reps }, (_, i) => [[t.id, VANILLA, i + 1], [t.id, V5, i + 1]]).flat());
}

const round1 = (x) => Math.round(x * 10) / 10;

/** Credits at the v4 means: vanilla, v5q at the v4 adaptive mean and with the review factor, and the two totals (rounded to 0.1). */
function forecast() {
  const sum = (key) => round1(TASKS.reduce((a, t) => a + t.reps * t[key], 0));
  const vanilla = sum('vanilla');
  const v5q = sum('adaptive');
  const v5qReviews = round1(v5q * REVIEW_FACTOR);
  return { vanilla, v5q, v5qReviews, total: round1(vanilla + v5q), totalReviews: round1(vanilla + v5qReviews) };
}

/** Credits the runs of `runsDir` not yet done may still cost (v5q with the review factor), for the 60% stop rule. */
function remaining(runsDir) {
  const done = (t, arm, rep) => fs.existsSync(path.join(runsDir, 'V5Q', t.id, arm, `r${rep}.done`));
  return round1(cells().reduce((a, [id, arm, rep]) => {
    const t = TASKS.find((x) => x.id === id);
    if (done(t, arm, rep)) return a;
    return a + (arm === VANILLA ? t.vanilla : t.adaptive * REVIEW_FACTOR);
  }, 0));
}

const planFile = (dir) => path.join(dir, 'plan.json');
const armDir = (arm) => arm.slice(arm.indexOf('=dir:') + 5);

function freeze(dir, arm, variantHash, benchSha, konductorSha) {
  fs.mkdirSync(dir, { recursive: true });
  const plan = { created: new Date().toISOString(), arm, variantHash, benchSha, konductorSha, treeHash: treeHash(armDir(arm)) };
  fs.writeFileSync(planFile(dir), `${JSON.stringify(plan, null, 2)}\n`);
  return plan;
}

/** Returns '' when the frozen arm tree is intact, else the reason. */
function check(dir) {
  if (!fs.existsSync(planFile(dir))) return `no frozen v5 plan at ${planFile(dir)}`;
  const plan = JSON.parse(fs.readFileSync(planFile(dir), 'utf8'));
  if (!fs.existsSync(armDir(plan.arm))) return `the frozen v5 arm tree ${armDir(plan.arm)} is missing`;
  if (treeHash(armDir(plan.arm)) !== plan.treeHash) return `the v5 arm tree ${armDir(plan.arm)} changed after it was frozen`;
  return '';
}

function main(argv) {
  const [cmd, ...a] = argv;
  if (cmd === 'cells') for (const c of cells()) console.log(c.join(' '));
  else if (cmd === 'tasks') for (const t of TASKS) console.log(`${t.id} ${t.reps}`);
  else if (cmd === 'forecast') { const f = forecast(); console.log(`vanilla ${f.vanilla}, v5q ${f.v5q} (${f.v5qReviews} with 20% for the L2 to L4 reviews), total ${f.total} (${f.totalReviews})`); }
  else if (cmd === 'timeout' && a.length === 1) console.log(TASKS.find((t) => t.id === a[0])?.timeoutSec ?? '-');
  else if (cmd === 'remaining' && a.length === 1) console.log(remaining(a[0]));
  else if (cmd === 'freeze' && a.length === 5) freeze(...a);
  else if (cmd === 'check' && a.length === 1) { const why = check(a[0]); if (why) { console.log(why); return 1; } }
  else if (cmd === 'get' && a.length === 2) console.log(JSON.parse(fs.readFileSync(planFile(a[0]), 'utf8'))[a[1]]);
  else { console.error('usage: v5q-plan.js cells | tasks | forecast | timeout TASK | remaining RUNS | freeze DIR ARM HASH BENCH_SHA KONDUCTOR_SHA | check DIR | get DIR FIELD'); return 64; }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { VANILLA, V5, TASKS, cells, forecast, remaining, freeze, check };
