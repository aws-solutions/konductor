#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free half of the v4 re-judge (DEBT D-321; its run script retired 2026-12-02 after the run): the USD it spent, the probe's read summary and the pick of
// the two families that read. It calls no model and writes nothing.
//   node rejudge.js spent DIR SINCE              USD of the judge calls under DIR logged at or after SINCE (ISO time)
//   node rejudge.js max-call DIR SINCE J1,J2     the highest single call of judges J1,J2 since SINCE, in USD (0 if none)
//   node rejudge.js counted DIR SINCE J1=W1,... [J=IN:OUT,...]  USD with each live call of J1 counted at least W1 (see counted());
//                                                the optional prices (USD per 1M tokens in and out) price a call from its tokens
//   node rejudge.js guard DIR SINCE J IN:OUT:MAXUSD:MAXIN:MAXOUT  the live calls of J over a ceiling, one line each; exit 1 if any
//   node rejudge.js ccounted DIR SINCE [J1=W1,...]  credits of the live kiro-cli judge calls (unknown cost at 15), each counted at least W
//   node rejudge.js cguard DIR SINCE J1,J2 ANCHORS MAX  the failed or over-MAX calls of the kiro-cli judges J1,J2, and any call of a judge in ANCHORS (may be empty) asked live; exit 1 if any
//   node rejudge.js tokens DIR SINCE J            the highest input and output tokens of one live call of J, "IN OUT"
//   node rejudge.js probe DIR RUNS [MIN_SHARE]   per judge over the RUNS probe runs under DIR: runs read in full, tool
//                                                calls made, runs scored, USD; then "PICK a,b" (exit 0) or "STOP: why"
//                                                (exit 1). A judge qualifies when it read at least MIN_SHARE (0.9) of
//                                                RUNS; a run it has no record of counts as not read.
// Spend follows bench/runner/lib/credit-ledger.js: a USD line of unknown cost counts at the larger of UNKNOWN_USD_FLOOR
// and the highest USD cost seen. Copied ledgers keep the old pass's lines, so SINCE leaves them out.

const fs = require('node:fs');
const path = require('node:path');
const { ledgerDirs, LEDGER_FILE, UNKNOWN_USD_FLOOR } = require('../../runner/lib/credit-ledger.js');
const { creditsOf, unitOf } = require('../../core/spend.js');
const { familyOf } = require('../../judge/family.js');

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** One judge call's identity in the ledger: the judge, mode and run it answered for. */
const callKey = (e) => [e.judge, e.mode, e.arm, e.task, e.replicate].join('|');

/**
 * The failed live calls in `lines` that got no answer. judge/run.js retries a reply that fails its checks once and logs both
 * attempts, so a failed line with an answered line of the same call (callKey) is a retried attempt, not a call with no answer.
 */
function unanswered(lines) {
  const answered = new Set(lines.filter((e) => e.ok !== false).map(callKey));
  return new Set(lines.filter((e) => e.ok === false && !answered.has(callKey(e))));
}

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
 * Counted credits of the live judge calls under `dir` since `since` (kiro-cli judges bill credits): a call counts at its
 * credits, an unknown cost at the larger of core/spend.js UNKNOWN_FLOOR (15) and the highest cost seen (creditsOf), a
 * cached call at 0, a USD line not at all. A judge in `worst` ({ judge: credits }) counts at least that per live call.
 * Rounded to 1/10000.
 */
function countedCredits(dir, since, worst) {
  let total = 0; let max = 0;
  for (const e of judgeLines(dir, since)) {
    if (unitOf(e) !== 'credits' || e.cached) continue;
    const v = creditsOf(e, max);
    max = Math.max(max, v);
    total += e.judge in worst ? Math.max(v, worst[e.judge]) : v;
  }
  return Math.round(total * 10000) / 10000;
}

/**
 * The live kiro-cli judge calls under `dir` since `since` that break the step's rules, one sentence each: a call of any of
 * `judges` that failed with no answer (see unanswered), a call of one of them over `maxCredits` (known cost), or a call of a judge in `anchors` (the stored
 * judges that must be cached) that was asked live, since its cache missed and it spent credits it should not. Empty when
 * every call is inside.
 */
function creditGuard(dir, since, judges, anchors, maxCredits) {
  const names = [].concat(judges);
  const out = [];
  const lines = judgeLines(dir, since).filter((e) => unitOf(e) === 'credits' && !e.cached);
  const failed = unanswered(lines);
  for (const e of lines) {
    if (names.includes(e.judge) && failed.has(e)) out.push(`${e.judge}: a live call failed (no answer); see the item's .judge-quality.log`);
    else if (names.includes(e.judge) && finite(e.credits) && e.credits > maxCredits) out.push(`${e.judge}: a call cost ${e.credits} credits, over the ceiling ${maxCredits}`);
    else if (anchors.includes(e.judge)) out.push(`${e.judge}: a stored judge was asked live (its cache missed), so it spent credits`);
  }
  return out;
}

/** The USD of a call's recorded tokens at `price` ({ in, out }, USD per 1M tokens), or null when it recorded none. */
function tokenUsd(tokens, price) {
  return tokens && finite(tokens.input) && finite(tokens.output) ? (tokens.input * price.in + tokens.output * price.out) / 1e6 : null;
}

/**
 * Counted USD of the live judge calls under `dir` since `since`: each live call of a judge in `worst` ({ judge: usd })
 * counts at the larger of its real cost and that judge's worst case, so a call whose cost the backend reports as 0 or
 * not at all never counts as free; other judges' live calls count at their real cost (or `spent`'s floor). Cached calls
 * cost nothing. A judge in `prices` ({ judge: { in, out } }, USD per 1M tokens: opencode costs a model it does not know
 * at 0) counts at the larger of its real cost and its recorded tokens at that price; with no tokens and no real cost it
 * counts at its worst case. Rounded to 1/10000.
 */
function counted(dir, since, worst, prices = {}) {
  let usd = 0;
  for (const e of judgeLines(dir, since)) {
    if (e.unit !== 'usd' || e.cached) continue;
    const real = finite(e.usd) ? e.usd : null;
    if (e.judge in prices) {
      const byTokens = tokenUsd(e.tokens, prices[e.judge]);
      usd += byTokens === null && !real ? (worst[e.judge] ?? UNKNOWN_USD_FLOOR) : Math.max(real ?? 0, byTokens ?? 0);
      continue;
    }
    const r = real ?? UNKNOWN_USD_FLOOR;
    usd += e.judge in worst ? Math.max(r, worst[e.judge]) : r;
  }
  return Math.round(usd * 10000) / 10000;
}

/** The highest input and output tokens of one live call of `judge` under `dir` since `since`: { input, output } (0, 0 if none). */
function maxTokens(dir, since, judge) {
  const live = judgeLines(dir, since).filter((e) => e.unit === 'usd' && !e.cached && e.judge === judge && e.tokens);
  return { input: Math.max(0, ...live.map((e) => e.tokens.input || 0)), output: Math.max(0, ...live.map((e) => e.tokens.output || 0)) };
}

/**
 * The live calls of `judge` under `dir` since `since` that pass a ceiling `lim` ({ in, out, maxUsd, maxIn, maxOut }; in and
 * out are USD per 1M tokens), one sentence each: tokens over maxIn or maxOut, a token price or real cost over maxUsd, or a
 * call of cost 0 with no tokens (unpriced, never free). Empty when every call is inside.
 */
function tokenGuard(dir, since, judge, lim) {
  const out = [];
  const lines = judgeLines(dir, since).filter((e) => e.unit === 'usd' && !e.cached && e.judge === judge);
  const failed = unanswered(lines);
  for (const e of lines) {
    if (failed.has(e)) { out.push(`${judge}: a live call failed (no answer, so no tokens); see the item's .judge-quality.log`); continue; }
    const t = e.tokens;
    const byTokens = tokenUsd(t, lim);
    if (byTokens === null && !(finite(e.usd) && e.usd > 0)) { out.push(`${judge}: no tokens recorded on a live call of cost 0, so it is unpriced`); continue; }
    if (t && t.input > lim.maxIn) out.push(`${judge}: a call used ${t.input} input tokens, over the ceiling ${lim.maxIn}`);
    if (t && t.output > lim.maxOut) out.push(`${judge}: a call used ${t.output} output tokens, over the ceiling ${lim.maxOut}`);
    const price = Math.max(finite(e.usd) ? e.usd : 0, byTokens ?? 0);
    if (price > lim.maxUsd) out.push(`${judge}: a call cost USD ${Math.round(price * 10000) / 10000} (its tokens at the assumed price, or its real cost), over the ceiling ${lim.maxUsd}`);
  }
  return out;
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
  if (cmd === 'ccounted' && a && b) {
    const worst = Object.fromEntries((c ?? '').split(',').filter(Boolean).map((p) => { const [j, w] = p.split('='); return [j, Number(w)]; }));
    console.log(countedCredits(a, b, worst));
    return 0;
  }
  if (cmd === 'cguard' && a && b && c && process.argv[6] !== undefined && process.argv[7]) {
    const bad = creditGuard(a, b, c.split(','), process.argv[6].split(',').filter(Boolean), Number(process.argv[7]));
    bad.forEach((l) => console.log(l));
    return bad.length ? 1 : 0;
  }
  if (cmd === 'counted' && a && b && c) {
    const pairs = (text, fn) => Object.fromEntries(text.split(',').filter(Boolean).map((p) => { const [j, v] = p.split('='); return [j, fn(v)]; }));
    const price = (v) => { const [i, o] = v.split(':').map(Number); return { in: i, out: o }; };
    console.log(counted(a, b, pairs(c, Number), pairs(process.argv[6] ?? '', price)));
    return 0;
  }
  if (cmd === 'tokens' && a && b && c) { const t = maxTokens(a, b, c); console.log(`${t.input} ${t.output}`); return 0; }
  if (cmd === 'guard' && a && b && c && process.argv[6]) {
    const [i, o, maxUsd, maxIn, maxOut] = process.argv[6].split(':').map(Number);
    const bad = tokenGuard(a, b, c, { in: i, out: o, maxUsd, maxIn, maxOut });
    bad.forEach((l) => console.log(l));
    return bad.length ? 1 : 0;
  }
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

module.exports = { spent, counted, countedCredits, creditGuard, tokenGuard, maxTokens, maxCall, probeSummary };
