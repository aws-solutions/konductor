#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free half of the v4 re-judge (DEBT D-321; its run script retired 2026-12-02 after the run): the USD it spent, the probe's read summary and the pick of
// the two families that read. It calls no model and writes nothing.
//   node rejudge.js spent DIR SINCE              USD of the judge calls under DIR logged at or after SINCE (ISO time)
//   node rejudge.js max-call DIR SINCE J1,J2     the highest single call of judges J1,J2 since SINCE, in USD (0 if none)
//   node rejudge.js counted DIR SINCE J1=W1,...  USD with each live call of J1 counted at least W1 (see counted())
//   node rejudge.js probe DIR RUNS [MIN_SHARE]   per judge over the RUNS probe runs under DIR: runs read in full, tool
//                                                calls made, runs scored, USD; then "PICK a,b" (exit 0) or "STOP: why"
//                                                (exit 1). A judge qualifies when it read at least MIN_SHARE (0.9) of
//                                                RUNS; a run it has no record of counts as not read.
// Spend follows bench/runner/lib/credit-ledger.js: a USD line of unknown cost counts at the larger of UNKNOWN_USD_FLOOR
// and the highest USD cost seen. Copied ledgers keep the old pass's lines, so SINCE leaves them out.

const fs = require('node:fs');
const path = require('node:path');
const { ledgerDirs, LEDGER_FILE, UNKNOWN_USD_FLOOR } = require('../../runner/lib/credit-ledger.js');
const { familyOf } = require('../../judge/family.js');

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** The judge ledger lines under `dir` logged at or after `since`, unparsable lines skipped. */
function judgeLines(dir, since) {
  const t0 = Date.parse(since);
  if (!Number.isFinite(t0)) throw new Error(`not an ISO time: ${since}`);
  const out = [];
  for (const d of ledgerDirs(dir)) {
    for (const line of fs.readFileSync(path.join(d, LEDGER_FILE), 'utf8').split('\n')) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e && e.kind === 'judge' && Date.parse(e.at) >= t0) out.push(e);
    }
  }
  return out;
}

/** USD spent by judge calls under `dir` since `since`, rounded to 1/10000. */
function spent(dir, since) {
  let usd = 0; let max = 0;
  for (const e of judgeLines(dir, since)) {
    if (e.unit !== 'usd') continue;
    if (finite(e.usd)) { usd += e.usd; max = Math.max(max, e.usd); } else usd += Math.max(UNKNOWN_USD_FLOOR, max);
  }
  return Math.round(usd * 10000) / 10000;
}

/** The highest known single-call USD of `judges` under `dir` since `since`. */
function maxCall(dir, since, judges) {
  return judgeLines(dir, since).filter((e) => judges.includes(e.judge) && finite(e.usd)).reduce((m, e) => Math.max(m, e.usd), 0);
}

/**
 * Counted USD of the live judge calls under `dir` since `since`: each live call of a judge in `worst` ({ judge: usd })
 * counts at the larger of its real cost and that judge's worst case, so a call whose cost the backend reports as 0 or
 * not at all never counts as free; other judges' live calls count at their real cost (or `spent`'s floor). Cached calls
 * cost nothing. Rounded to 1/10000.
 */
function counted(dir, since, worst) {
  let usd = 0;
  for (const e of judgeLines(dir, since)) {
    if (e.unit !== 'usd' || e.cached) continue;
    const real = finite(e.usd) ? e.usd : UNKNOWN_USD_FLOOR;
    usd += e.judge in worst ? Math.max(real, worst[e.judge]) : real;
  }
  return Math.round(usd * 10000) / 10000;
}

/** Every judgments.json under `dir`. */
function judgmentFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== 'workspace' && e.name !== 'node_modules') walk(path.join(d, e.name));
      else if (e.name === 'judgments.json') out.push(path.join(d, e.name));
    }
  };
  walk(dir);
  return out;
}

const readError = (r) => typeof r.judgeError === 'string' && r.judgeError.startsWith('read view:');
const toolCallsOf = (r) => (r.calls || []).reduce((s, c) => s + ((c.viewRecord && c.viewRecord.toolCalls) || 0), 0);

/**
 * The probe summary: one row per judge ({ judge, family, records, read, toolCalls, scored, usd }) and the pick.
 *   runs      the number of probe runs (a missing record counts as not read)
 *   minShare  the share of runs a judge must read in full to qualify
 * The pick is two judges of two different families, neither gpt, each qualified, ranked by runs scored, then runs
 * read, then lower USD; `stop` says why when fewer than two qualify.
 */
function probeSummary(dir, runs, minShare = 0.9) {
  const rows = new Map();
  for (const f of judgmentFiles(dir)) {
    for (const r of JSON.parse(fs.readFileSync(f, 'utf8')).rubric || []) {
      const row = rows.get(r.judge) || { judge: r.judge, family: familyOf(r.judge), records: 0, read: 0, toolCalls: 0, scored: 0, usd: 0 };
      row.records++;
      if (!readError(r)) row.read++;
      if (r.score !== null && r.score !== undefined) row.scored++;
      row.toolCalls += toolCallsOf(r);
      row.usd += (r.calls || []).reduce((s, c) => s + (finite(c.usd) ? c.usd : 0), 0);
      rows.set(r.judge, row);
    }
  }
  const need = Math.ceil(minShare * runs - 1e-9);
  const table = [...rows.values()].map((r) => ({ ...r, usd: Math.round(r.usd * 10000) / 10000, qualifies: r.family !== 'gpt' && r.family !== null && r.read >= need }));
  const ranked = table.filter((r) => r.qualifies).sort((a, b) => b.scored - a.scored || b.read - a.read || a.usd - b.usd);
  const pick = [];
  for (const r of ranked) if (pick.length < 2 && !pick.some((p) => p.family === r.family)) pick.push(r);
  const stop = pick.length < 2
    ? `${pick.length} of the probe families read at least ${need} of ${runs} runs in full (${table.map((r) => `${r.judge} ${r.read}`).join(', ') || 'no records'}); the re-judge needs 2`
    : null;
  return { need, table, pick: pick.map((r) => r.judge), stop };
}

function main(argv) {
  const [cmd, a, b, c] = argv;
  if (cmd === 'spent' && a && b) { console.log(spent(a, b)); return 0; }
  if (cmd === 'max-call' && a && b && c) { console.log(maxCall(a, b, c.split(','))); return 0; }
  if (cmd === 'counted' && a && b && c) { console.log(counted(a, b, Object.fromEntries(c.split(',').map((p) => { const [j, w] = p.split('='); return [j, Number(w)]; })))); return 0; }
  if (cmd === 'probe' && a && b) {
    const s = probeSummary(a, Number(b), c === undefined ? 0.9 : Number(c));
    console.log('judge              family    read in full  tool calls  scored  USD');
    for (const r of s.table) {
      console.log([r.judge.padEnd(18), String(r.family).padEnd(9), `${r.read} of ${b}`.padStart(12), String(r.toolCalls).padStart(10), `${r.scored} of ${b}`.padStart(7), r.usd.toFixed(4).padStart(8), r.qualifies ? ' qualifies' : ''].join(' '));
    }
    if (s.stop) { console.log(`STOP: ${s.stop}`); return 1; }
    console.log(`PICK ${s.pick.join(',')}`);
    return 0;
  }
  console.error('usage: rejudge.js spent DIR SINCE | counted DIR SINCE J1=W1,J2=W2 | max-call DIR SINCE J1,J2 | probe DIR RUNS [MIN_SHARE]');
  return 64;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { spent, counted, maxCall, probeSummary };
