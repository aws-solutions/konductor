#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free plan of one paid wave of the e2e test (waves.json), for ops/workspace/run-e2e.sh. No model call.
//   node bench/packs/konductor/e2e/waves/wave-plan.js check WAVE      exit 0 when the wave is runnable as planned, else one reason a line
//   node bench/packs/konductor/e2e/waves/wave-plan.js describe WAVE   the forecast: runs, expected and high credits, cap, and the start rule at the high case
//   node bench/packs/konductor/e2e/waves/wave-plan.js cells WAVE      "arm rep" per line, in run order
//   node bench/packs/konductor/e2e/waves/wave-plan.js limit ARM       the arm's hard credit limit a run
//   node bench/packs/konductor/e2e/waves/wave-plan.js cap WAVE        the wave's cap in credits
//   node bench/packs/konductor/e2e/waves/wave-plan.js folder WAVE     the wave's run folder
// The start rule is run-e2e.sh's: a run starts only while the credits left under the cap are at least its hard limit,
// or the largest charge a run of the same arm has had, when larger (engine v3 can charge a run past its limit, D-347). `check` replays the wave at every run's high case and refuses a plan
// whose last runs could not start, so the approved cap really buys every planned run.

const path = require('node:path');
const fs = require('node:fs');

const FILE = path.join(__dirname, 'waves.json');
const load = (file = FILE) => JSON.parse(fs.readFileSync(file, 'utf8'));

function wave(plan, n) {
  const w = plan.waves[String(n)];
  if (!w) throw new Error(`no wave ${n} in waves.json`);
  return w;
}

/** Replays the wave with each run costing its `field` figure: { total, started, refused: [cell] }. */
function replay(plan, w, field) {
  let spent = 0;
  const largest = {};
  const refused = [];
  for (const [arm, rep] of w.cells) {
    const a = plan.arms[arm];
    const need = Math.max(a.limit, largest[arm] ?? 0);
    if (w.capCredits - spent < need) { refused.push(`${arm} r${rep}`); continue; }
    spent += a[field];
    largest[arm] = Math.max(largest[arm] ?? 0, a[field]);
  }
  return { total: spent, started: w.cells.length - refused.length, refused };
}

/** Every reason the wave may not run as planned; [] when it may. */
function problems(plan, n) {
  const w = wave(plan, n);
  if (w.todo) return [`wave ${n} is not planned yet: ${w.what}`];
  const out = [];
  for (const [arm] of w.cells) if (!plan.arms[arm]) out.push(`cell arm ${arm} has no limits in waves.json`);
  if (out.length) return out;
  if (w.cells.some(([arm]) => /^cc-/.test(arm))) out.push('a Claude Code arm is in a credits-only wave');
  if ((w.judges || []).length) out.push(`wave ${n} names judges, but the judge key is not written yet (E2E-KEY)`);
  if (w.capUsd !== 0) out.push(`wave ${n} has a USD cap but no USD spender`);
  const keys = w.cells.map(([a, r]) => `${a}#${r}`);
  if (new Set(keys).size !== keys.length) out.push('a cell is listed twice');
  const high = replay(plan, w, 'high');
  if (high.refused.length) out.push(`at the high case ${high.refused.join(', ')} would not start under the ${w.capCredits} cap`);
  if (high.total > w.capCredits) out.push(`the high case ${high.total} is over the cap ${w.capCredits}`);
  return out;
}

function describe(plan, n) {
  const w = wave(plan, n);
  if (w.todo) return `wave ${n}: ${w.what}`;
  const exp = replay(plan, w, 'expected');
  const high = replay(plan, w, 'high');
  const limits = Object.entries(plan.arms).map(([a, x]) => `${a} ${x.limit}`).join(', ');
  return [
    `wave ${n}: ${w.what}`,
    `runs: ${w.cells.length} (${w.cells.map(([a, r]) => `${a} r${r}`).join(', ')}), model ${plan.model}, effort ${plan.effort}`,
    `forecast: expected ${exp.total} credits, high ${high.total}; cap ${w.capCredits} credits, USD ${w.capUsd}`,
    `hard limit a run: ${limits}; at the high case ${high.started} of ${w.cells.length} runs start`,
  ].join('\n');
}

function main(argv) {
  const [cmd, arg] = argv;
  const plan = load();
  if (cmd === 'check') { const p = problems(plan, arg); for (const l of p) console.log(l); return p.length ? 1 : 0; }
  if (cmd === 'describe') { console.log(describe(plan, arg)); return 0; }
  if (cmd === 'cells') { for (const [a, r] of wave(plan, arg).cells) console.log(`${a} ${r}`); return 0; }
  if (cmd === 'limit') { const a = plan.arms[arg]; if (!a) { console.error(`no arm ${arg}`); return 1; } console.log(a.limit); return 0; }
  if (cmd === 'kind') { const a = plan.arms[arg]; if (!a) { console.error(`no arm ${arg}`); return 1; } console.log(a.kind); return 0; }
  if (cmd === 'cap') { console.log(wave(plan, arg).capCredits); return 0; }
  if (cmd === 'folder') { console.log(wave(plan, arg).folder); return 0; }
  console.error('usage: wave-plan.js check|describe|cells|cap|folder WAVE | limit|kind ARM');
  return 64;
}

if (require.main === module) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; } }

module.exports = { load, wave, replay, problems, describe };
