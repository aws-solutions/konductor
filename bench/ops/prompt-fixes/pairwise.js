#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free half of the blind pairwise step of workspace/run-v4-followups.sh (method 5 of
// reports/fable-konductor-quality-plan-v5-2026-11-30.md). It calls no model.
//   node pairwise.js pairs OLD                 the task and rep cells where both vanilla and konductor-adaptive finished,
//                                              one "BATCH/TASK/rN" per line (not the cmux or probe task)
//   node pairwise.js build OLD OUT CELL        copies both arms of CELL into OUT/CELL as one run (<arm>/<task>/<n>), without
//                                              judgments, judge/raw or the judge cache, so bench judge can pair them
//   node pairwise.js summary OUT               per judge, per family and per task: wins, ties and losses of
//                                              konductor-adaptive against vanilla over POSITION-CONSISTENT pairs only
//                                              (both answer orders gave the same verdict); inconsistent pairs and errors
//                                              are counted apart and never scored. Prints markdown.
// The judge (bench/judge/run.js --mode pairwise) asks every pair twice with the answers swapped and records
// positionInconsistent; the bundles drop konductor's protocol lines (D-323) and keep the last message only (D-324).

const fs = require('node:fs');
const path = require('node:path');
const { familyOf } = require('../../judge/family.js');

const ARMS = ['vanilla', 'konductor-adaptive'];
const SKIP_TASKS = new Set(['t12-cmux-parallel-merge', 'probe-e2e-explicit-yes']);

/** Cells "BATCH/TASK/rN" under OLD (layout OLD/BATCH/TASK/ARM/rN with a rN.done marker) where both arms finished. */
function pairs(old) {
  const out = [];
  for (const batch of fs.readdirSync(old).filter((b) => /^[ABC]$/.test(b)).sort()) {
    for (const task of fs.readdirSync(path.join(old, batch)).sort()) {
      if (SKIP_TASKS.has(task)) continue;
      const reps = (arm) => {
        const d = path.join(old, batch, task, arm);
        return fs.existsSync(d) ? new Set(fs.readdirSync(d).filter((f) => /^r\d+\.done$/.test(f)).map((f) => f.slice(0, -5))) : new Set();
      };
      const [v, k] = ARMS.map(reps);
      for (const rep of [...v].filter((r) => k.has(r)).sort()) out.push(`${batch}/${task}/${rep}`);
    }
  }
  return out;
}

const SKIP = new Set(['judgments.json', 'judgments-quality.json', 'raw', 'cache']);

function copyRun(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyRun(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
    else if (e.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(s), d);
  }
}

/** OUT/CELL holds <arm>/<task>/<n> for both arms. A finished copy is kept (resume); a half copy (.part) is redone. */
function build(old, out, cell) {
  const [batch, task, rep] = cell.split('/');
  const dst = path.join(out, cell);
  if (fs.existsSync(dst)) return dst;
  const part = `${dst}.part`;
  fs.rmSync(part, { recursive: true, force: true });
  // The run-level files (run-config.json, env.json, the ledger) come from the vanilla rep; judge/ and old judgments stay behind.
  const top = path.join(old, batch, task, 'vanilla', rep);
  fs.mkdirSync(part, { recursive: true });
  for (const e of fs.readdirSync(top, { withFileTypes: true })) if (e.isFile() && !SKIP.has(e.name)) fs.copyFileSync(path.join(top, e.name), path.join(part, e.name));
  for (const arm of ARMS) {
    const src = path.join(old, batch, task, arm, rep, arm);
    if (!fs.existsSync(src)) throw new Error(`no ${arm} run at ${src}`);
    copyRun(src, path.join(part, arm));
  }
  fs.renameSync(part, dst);
  return dst;
}

/** Every judgments.json under `dir`. */
function judgmentFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory() && !['workspace', 'node_modules', 'session'].includes(e.name)) walk(path.join(d, e.name));
      else if (e.name === 'judgments.json') out.push(path.join(d, e.name));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

const blank = () => ({ win: 0, tie: 0, loss: 0, inconsistent: 0, errors: 0 });

/** Adds one pairwise record (verdict of the arm against the baseline) to a tally. Only consistent pairs score. */
function add(t, r) {
  if (r.judgeError || !r.verdict) t.errors++;
  else if (r.positionInconsistent) t.inconsistent++;
  else t[r.verdict]++;
}

/** { byJudge, byFamily, byTask, records } over the konductor-adaptive pairwise records under `dir`. */
function summarize(dir) {
  const byJudge = {}; const byFamily = {}; const byTask = {};
  let records = 0;
  for (const f of judgmentFiles(dir)) {
    for (const r of JSON.parse(fs.readFileSync(f, 'utf8')).pairwise || []) {
      if (r.armId !== 'konductor-adaptive' || r.baselineId !== 'vanilla') continue;
      records++;
      const fam = familyOf(r.judge);
      for (const [m, k] of [[byJudge, r.judge], [byFamily, fam], [byTask, r.taskId]]) add((m[k] ||= blank()), r);
    }
  }
  return { byJudge, byFamily, byTask, records };
}

/** Families whose consistent pairs favour the arm (wins above losses), out of the families with any consistent pair. */
function familiesFavouring(s) {
  const scored = Object.entries(s.byFamily).filter(([, t]) => t.win + t.tie + t.loss > 0);
  return { favour: scored.filter(([, t]) => t.win > t.loss).map(([f]) => f), scored: scored.map(([f]) => f) };
}

function toMarkdown(s) {
  const row = (k, t) => `| ${k} | ${t.win} | ${t.tie} | ${t.loss} | ${t.inconsistent} | ${t.errors} |`;
  const head = ['| | wins | ties | losses | position-inconsistent (not scored) | errors |', '|---|---|---|---|---|---|'];
  const { favour, scored } = familiesFavouring(s);
  return [
    '# Blind pairwise: konductor-adaptive against vanilla', '',
    `${s.records} pairwise records. Wins, ties and losses count position-consistent pairs only: both answer orders gave the same verdict.`,
    `Families whose consistent pairs favour konductor-adaptive: ${favour.length} of ${scored.length} (${favour.join(', ') || 'none'}).`, '',
    '## By judge family', '', ...head, ...Object.entries(s.byFamily).sort().map(([k, t]) => row(k, t)), '',
    '## By judge', '', ...head, ...Object.entries(s.byJudge).sort().map(([k, t]) => row(k, t)), '',
    '## By task (all judges)', '', ...head, ...Object.entries(s.byTask).sort().map(([k, t]) => row(k, t)), '',
  ].join('\n');
}

function main(argv) {
  const [cmd, ...a] = argv;
  if (cmd === 'pairs' && a.length === 1) { for (const c of pairs(a[0])) console.log(c); return 0; }
  if (cmd === 'build' && a.length === 3) { console.log(build(a[0], a[1], a[2])); return 0; }
  if (cmd === 'summary' && a.length === 1) { process.stdout.write(toMarkdown(summarize(a[0]))); return 0; }
  console.error('usage: node pairwise.js pairs OLD | build OLD OUT CELL | summary OUT');
  return 64;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { pairs, build, summarize, familiesFavouring, toMarkdown };
