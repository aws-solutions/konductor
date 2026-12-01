#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Free helper of the `skillprobe` step of run-v4-followups.sh: the cheap paid probe of reports/fable-skill-loading-root-cause-
// 2026-11-30.md section 5 for the skill-routing Changes 1 and 2 (SR1, SR2). No model call; reads run folders only.
//   node skillprobe.js cells           one "task arm rep" line per run, in run order
//   node skillprobe.js forecast        "v4 V, patched P, total T": credits at the v4 adaptive means
//   node skillprobe.js read RUNS       the table of every finished run under RUNS (RUNS/SP/TASK/ARM/rN) and the pass bar; after a
//                                      cap stop it says PARTIAL, lists the runs not run and marks half pairs UNPAIRED
// The bench has no stop at the first file write (--stop-on takes first-capability, first-load or end_turn, and load-check.js sees
// only write tools, while these tasks' runs write through the shell), and a run stopped there never reaches its reviewer brief. So
// every run goes to its end under a hard credit limit, and this reader finds the first write in the stream: a write tool call, or
// a shell command that writes a file (writeCommand). The pass bar (patched arm): `code-review` and `verification` loaded before
// the first write in at least 5 of the 6 hard runs (t1, t8, t9, reps 1 and 2), and `code-review` named in every reviewer brief. The
// SOP column (the probe runs read the `k-e2e-test-generation` body) is Change 3, which is not in the arm: it is printed apart and
// is expected to fail until that konductor PR lands. Change 2 is read on t1 reps 3 and 4 of the patched arm: both skills loaded
// by the end of a run that changed files.

const fs = require('node:fs');
const path = require('node:path');

const V4 = 'konductor-adaptive';
const PATCHED = 'konductor-adaptive-v5q';
const HARD = ['t1-bug-date-range', 't8-bug-retry-storm', 't9-impl-cart-summary'];
const PROBE = 'probe-e2e-explicit-yes';
const SOP = 'k-e2e-test-generation';
const UNITS = ['code-review', 'verification'];
const NEED = 5;
// The v4 konductor-adaptive mean credits of these tasks (prompt-fix v4 batch A, result.json credits; t8 without its run error).
const MEANS = { 't1-bug-date-range': 2.9, 't8-bug-retry-storm': 8.0, 't9-impl-cart-summary': 11.8, [PROBE]: 8.9 };
// The patched arm loads two more skills and names one in every brief; the forecast allows 20% on top (not a limit).
const PATCHED_FACTOR = 1.2;

/** The runs in order: per task and rep, v4 then patched (whole pairs on a stop), then t1 reps 3 and 4 on the patched arm. */
function cells() {
  const pairs = [...HARD, PROBE].flatMap((t) => [1, 2].flatMap((rep) => [[t, V4, rep], [t, PATCHED, rep]]));
  return [...pairs, [HARD[0], PATCHED, 3], [HARD[0], PATCHED, 4]];
}

const round1 = (x) => Math.round(x * 10) / 10;

/** Credits at the v4 means: the v4 arm, the patched arm with PATCHED_FACTOR, and the total. */
function forecast() {
  const sum = (arm) => round1(cells().filter((c) => c[1] === arm).reduce((a, [t]) => a + MEANS[t] * (arm === PATCHED ? PATCHED_FACTOR : 1), 0));
  const v4 = sum(V4);
  const patched = sum(PATCHED);
  return { v4, patched, total: round1(v4 + patched) };
}

// shortcut: a pattern list, not a shell parser. A `>` inside a quoted program text can count as a write, which makes the first
// write earlier (a stricter bar, never a looser one). Upgrade to a parser if the table shows such a case.
const WRITE_PATTERNS = [
  /(?:^|[\s;|&(])\d?>>?\s*['"]?(?!\/dev\/null|&)[\w./~$-]/, // a redirect into a file
  /\bsed\s+(-\w*\s+)*-i/, /\bperl\s+-\w*i/, /\btee\b/, /(?:^|[;&|(]\s*)(cp|mv|patch)\s/, /\bgit\s+(apply|am)\b/,
  /\bopen\([^)]*,\s*['"][wa]/, /\.write_text\(/, /\bwriteFileSync\(|\bappendFileSync\(/,
];

/** True when the shell command `cmd` writes a file (WRITE_PATTERNS). */
const writeCommand = (cmd) => WRITE_PATTERNS.some((re) => re.test(String(cmd ?? '')));

const textOf = (u) => (u.content ?? []).map((c) => (c && typeof c === 'object' ? c.content?.text ?? c.text ?? '' : '')).join('');

/**
 * The facts of one finished run from its stream.jsonl: the event index of the first file write (null when none), each skill
 * load with its index, the reviewer briefs (does each name `code-review`), whether the SOP body was read, and whether the
 * run changed files.
 */
function readStream(file) {
  const loads = [];
  const briefs = [];
  const calls = new Map();
  let firstWrite = null;
  let sopRead = false;
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    let u;
    try { u = JSON.parse(line).data.update; } catch { return; }
    if (!u) return;
    const at = i + 1;
    if (u.sessionUpdate === 'tool_call') {
      const title = u.title ?? '';
      const input = u.rawInput ?? {};
      const writes = u.kind === 'edit' || (u.kind === 'execute' && writeCommand(input.command));
      if (writes && firstWrite === null) firstWrite = at;
      if (title.includes('get_skill') && input.name) loads.push({ name: input.name, at });
      if (title.startsWith('Sub-agent') && /review/i.test(String(input.prompt ?? ''))) briefs.push({ at, agent: input.name, namesCodeReview: String(input.prompt).includes('code-review') });
      if (JSON.stringify(input).includes(SOP)) calls.set(u.toolCallId, true);
    } else if (u.sessionUpdate === 'tool_call_update' && calls.has(u.toolCallId) && u.status === 'completed') {
      const out = textOf(u) || JSON.stringify(u.rawOutput ?? '');
      if (out.length > 1000 && !/not found|not available|no such/i.test(out.slice(0, 300))) sopRead = true;
    }
  });
  return { firstWrite, loads, briefs, sopRead, wrote: firstWrite !== null };
}

/** Each unit loaded before the first write (or at all, when the run wrote nothing), and by the end of the run. */
function unitsOf(f) {
  const before = (u) => f.loads.some((l) => l.name === u && (f.firstWrite === null || l.at < f.firstWrite));
  const atAll = (u) => f.loads.some((l) => l.name === u);
  return { beforeWrite: UNITS.every(before), byEnd: UNITS.every(atAll), each: Object.fromEntries(UNITS.map((u) => [u, before(u) ? 'before' : atAll(u) ? 'after' : 'no'])) };
}

/** The finished runs under `runs` (RUNS/SP/TASK/ARM/rN.done), each with its stream facts. */
function finished(runs) {
  return cells().flatMap(([task, arm, rep]) => {
    const u = path.join(runs, 'SP', task, arm, `r${rep}`);
    if (!fs.existsSync(`${u}.done`)) return [];
    const dir = path.join(u, arm, task);
    const n = fs.existsSync(dir) ? fs.readdirSync(dir).find((x) => /^\d+$/.test(x)) : null;
    const stream = n ? path.join(dir, n, 'stream.jsonl') : null;
    if (!stream || !fs.existsSync(stream)) return [];
    const facts = readStream(stream);
    return [{ task, arm, rep, ...facts, ...unitsOf(facts) }];
  });
}

/** The cells under `runs` with no done mark, as "task arm rN" strings in run order. */
function notRun(runs) {
  return cells().filter(([task, arm, rep]) => !fs.existsSync(path.join(runs, 'SP', task, arm, `r${rep}.done`))).map(([t, a, r]) => `${t} ${a} r${r}`);
}

/**
 * Whether row `r` is half of a whole pair: a v4 and a patched run of the same task and rep, both finished. t1 reps 3 and 4 run
 * on the patched arm only and have no pair (null).
 */
function pairedOf(rows, r) {
  if (r.task === HARD[0] && r.rep >= 3) return null;
  return rows.some((x) => x.task === r.task && x.rep === r.rep && x.arm === (r.arm === V4 ? PATCHED : V4));
}

/** The pass bar over the finished runs `rows` of `arm`: { a: [met, of], b: [named, briefs], c: [met, of], sop: [read, of] }. */
function bar(rows, arm) {
  const mine = rows.filter((r) => r.arm === arm);
  const hard = mine.filter((r) => HARD.includes(r.task) && r.rep <= 2);
  const briefs = mine.flatMap((r) => r.briefs);
  const full = mine.filter((r) => r.task === HARD[0] && r.rep >= 3);
  const probes = mine.filter((r) => r.task === PROBE);
  return {
    a: [hard.filter((r) => r.beforeWrite).length, hard.length],
    b: [briefs.filter((x) => x.namesCodeReview).length, briefs.length],
    c: [full.filter((r) => r.wrote && r.byEnd).length, full.length],
    sop: [probes.filter((r) => r.sopRead).length, probes.length],
  };
}

/**
 * The printout lines for `rows`, ending with the verdict line. `left` (the cells not run, from notRun) makes it say PARTIAL
 * plainly and list them. A run whose other arm did not finish is marked unpaired and is left out of the v4 comparison.
 */
function report(rows, left = []) {
  const out = [];
  if (left.length) out.push(`PARTIAL: ${rows.length} of ${cells().length} runs finished (the step stopped at its cap); not run: ${left.join(', ')}`, '');
  out.push('| task | arm | rep | pair | first write | code-review | verification | briefs naming code-review | SOP read |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    const briefs = r.briefs.length ? `${r.briefs.filter((b) => b.namesCodeReview).length} of ${r.briefs.length}` : 'no brief';
    const pair = pairedOf(rows, r);
    out.push(`| ${r.task} | ${r.arm === PATCHED ? 'patched' : 'v4'} | ${r.rep} | ${pair === null ? '-' : pair ? 'paired' : 'UNPAIRED'} | ${r.firstWrite === null ? 'none' : `L${r.firstWrite}`} | ${r.each['code-review']} | ${r.each.verification} | ${briefs} | ${r.task === PROBE ? (r.sopRead ? 'yes' : 'no') : '-'} |`);
  }
  const p = bar(rows, PATCHED);
  // The v4 comparison reads whole pairs only: a half pair is never counted as one.
  const v = bar(rows.filter((r) => pairedOf(rows, r) === true), V4);
  const unpaired = rows.filter((r) => pairedOf(rows, r) === false).map((r) => `${r.task} ${r.arm === PATCHED ? 'patched' : 'v4'} r${r.rep}`);
  const passA = p.a[1] === 6 && p.a[0] >= NEED;
  const passB = p.b[1] > 0 && p.b[0] === p.b[1];
  out.push('');
  if (unpaired.length) out.push(`unpaired (its other arm did not finish; not in the v4 comparison): ${unpaired.join(', ')}`);
  out.push(`A. patched: code-review and verification loaded before the first write in ${p.a[0]} of ${p.a[1]} hard runs (need ${NEED} of 6): ${p.a[1] < 6 ? 'INCOMPLETE' : passA ? 'PASS' : 'FAIL'} (v4 arm, whole pairs: ${v.a[0]} of ${v.a[1]})`);
  out.push(`B. patched: reviewer briefs naming code-review: ${p.b[0]} of ${p.b[1]}: ${p.b[1] === 0 ? 'NO BRIEF' : passB ? 'PASS' : 'FAIL'} (v4 arm, whole pairs: ${v.b[0]} of ${v.b[1]})`);
  out.push(`Change 2, t1 reps 3 and 4 patched: both skills loaded by the end of a run that changed files: ${p.c[0]} of ${p.c[1]}`);
  out.push(`SOP read (Change 3, not in the arm; expected to fail until its PR lands): patched ${p.sop[0]} of ${p.sop[1]}, v4 ${v.sop[0]} of ${v.sop[1]}`);
  out.push(`skillprobe: ${passA && passB ? 'PASS' : p.a[1] < 6 || p.b[1] === 0 ? 'INCOMPLETE' : 'FAIL'}${left.length ? ' (PARTIAL)' : ''} (A and B; the Change 2 and SOP lines are readings, not part of the bar)`);
  return out;
}

function main(argv) {
  const [cmd, ...a] = argv;
  if (cmd === 'cells' && a.length === 0) for (const c of cells()) console.log(c.join(' '));
  else if (cmd === 'forecast' && a.length === 0) { const f = forecast(); console.log(`v4 ${f.v4}, patched ${f.patched} (20% on top of the v4 means), total ${f.total}`); }
  else if (cmd === 'read' && a.length === 1) for (const l of report(finished(a[0]), notRun(a[0]))) console.log(l);
  else { console.error('usage: skillprobe.js cells | forecast | read RUNS'); return 64; }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { V4, PATCHED, cells, forecast, writeCommand, readStream, unitsOf, finished, notRun, pairedOf, bar, report };
