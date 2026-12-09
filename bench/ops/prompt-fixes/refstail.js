#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Free helper of study T (bench/ops/workspace/run-study-t.sh, bench/docs/studies/references-tail.md). No model call; reads files only.
//   node refstail.js cells                 one "task arm rep" line per run, in run order
//   node refstail.js forecast              runs, mid and high credits, the worst case at the hard run limit, and the cap
//   node refstail.js limits | entry | base-hash | skill-of TASK | agent-of TASK   (agent-of: the task's owner, each run's entry agent)
// REFS_TAIL_RETEST=1 (run-study-t.sh --retest) reads the manifest's retest view: only its tasks, its cap and its per-run estimate.
//   node refstail.js gate REPORT           reads the report of study R (refs-report.json): prints "get|fs RARM" and exits 0 when T may start,
//                                          else the reason and exit 1
//   node refstail.js specs RR RARM         the two arm specs of T: the split arm is the tree study R built under RR for RARM, the baseline the frozen arm
//   node refstail.js prefixes DIR | prefix-of DIR TASK     the forced-load prefix files (one per skill) and the file of a task's skill
//   node refstail.js refused RUNS          one line per refused reference read under RUNS (exit 1 when there is one)
//   node refstail.js evaluate RUNS         the pass-bar reading of the finished runs (free)
// The frozen arm hash, the skills commit and the server commit are those of study R's manifest, which the arm owner keeps up to date; T pins none.
// A task with `baseline: 'hint'` is judged on the split arm alone; its single baseline run is printed as a hint.
// Study T's own arms are not built here: its split arm is a tree study R already built and checked.

const fs = require('node:fs');
const path = require('node:path');
const split = require('./refssplit.js');

const MANIFEST = process.env.REFS_TAIL_MANIFEST || path.join(__dirname, '..', '..', 'packs', 'konductor', 'suites', 'references-tail.manifest.json');
/**
 * The re-test view of the manifest (Fable, 2026-12-03): only the tasks of `retest`, in their cells, under its cap and per-run estimate.
 * Arms, reps, the gate and the run limit stay those of the manifest.
 */
function retestView(m) {
  const r = m.retest;
  const keep = (list) => list.filter((t) => r.tasks.includes(t));
  return {
    ...m, retestOf: r, tasks: Object.fromEntries(r.tasks.map((t) => [t, m.tasks[t]])),
    cells: { ...m.cells, reps: r.reps ?? m.cells.reps, tasks: Object.fromEntries(Object.entries(m.cells.tasks).map(([a, l]) => [a, keep(l)])) },
    limits: { ...m.limits, capCredits: r.capCredits }, creditEstimate: { ...m.creditEstimate, perRun: r.perRun },
  };
}
const loadManifest = (file = MANIFEST) => { const m = JSON.parse(fs.readFileSync(file, 'utf8')); return process.env.REFS_TAIL_RETEST === '1' ? retestView(m) : m; };
/** One line on what runs: the task count, the reps of each arm and the owner agents, from the manifest (or its re-test view). */
function describe(m = loadManifest()) {
  const owners = [...new Set(Object.values(m.tasks).map((t) => t.owner))];
  return `${Object.keys(m.tasks).length} tasks, ${m.cells.reps['refs-tail-split']} split and ${m.cells.reps['refs-tail-base']} baseline each, under ${owners.join(' and ')}`;
}
/** The entry agent of a task's runs: its owner, which lists the task's skill (the skills server filters get_skill by skillNames). */
const agentOf = (task, m = loadManifest()) => m.tasks[task]?.owner ?? m.entry;
const round1 = (x) => Math.round(x * 10) / 10;
const refsSource = () => split.loadManifest().source;
const baseHash = () => refsSource().baseArmHash;

/** The runs in order: per rep, per task, the split arm; the baseline right after the split run of its only rep. */
function cells(m = loadManifest()) {
  const out = [];
  const tasks = m.cells.tasks['refs-tail-split'];
  for (let rep = 1; rep <= Math.max(...Object.values(m.cells.reps)); rep++) {
    for (const task of tasks) {
      for (const arm of ['refs-tail-split', 'refs-tail-base']) if (rep <= (m.cells.reps[arm] || 0) && m.cells.tasks[arm].includes(task)) out.push({ task, arm, rep });
    }
  }
  return out;
}

/** Credits: mid and high estimates, and the worst case where every run costs its hard limit. */
function forecast(m = loadManifest()) {
  const runs = cells(m).length;
  const e = m.creditEstimate;
  return { runs, mid: round1(runs * e.perRun), high: round1(runs * e.perRun * e.highFactor), worst: runs * m.limits.runLimitCredits, limit: m.limits.runLimitCredits, cap: m.limits.capCredits };
}

/**
 * The gate: may study T start, given the report of study R? Needs the decision WORKS and a route that read in at least `routeShare` of the
 * loaded runs of its arm. The get arm (both routes open) wins when its get_skill route read; else the fs arm; else a reason.
 */
function gate(report, m = loadManifest()) {
  const g = m.gate;
  if (!report || !report.decision) return { ok: false, reason: 'no report of study R (refs-report.json); study T starts only after study R has run' };
  if (report.decision.key !== g.decision) return { ok: false, reason: `study R decided ${String(report.decision.key).toUpperCase()}, not ${g.decision.toUpperCase()}: ${report.decision.text}. Models did not read a reference file reliably, so a tail-fact run would only measure a missing file` };
  const share = (arm, route) => { const row = (report.table || []).find((x) => x.arm === arm); return row && row.loaded ? row.okRuns[route] / row.loaded : 0; };
  if (share(g.getArm, 'get_skill') >= g.routeShare) return { ok: true, arm: 'get', rArm: g.getArm };
  if (share(g.fsArm, 'fs') >= g.routeShare) return { ok: true, arm: 'fs', rArm: g.fsArm };
  return { ok: false, reason: `study R decided WORKS but no route read in at least half of the loaded runs of its arm (get_skill route ${share(g.getArm, 'get_skill').toFixed(2)} in ${g.getArm}, file-read route ${share(g.fsArm, 'fs').toFixed(2)} in ${g.fsArm})` };
}

/** The two arm specs of T under the T arm names, from the arms T built under dir (study R's trees without its edits). */
function armSpecs(dir, rArm) {
  const file = path.join(dir, 'arms.json');
  if (!fs.existsSync(file)) throw new Error(`no arms record at ${file}; run-study-t.sh --prepare-only builds T's arms`);
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!rec.specs[rArm]) throw new Error(`no arm ${rArm} in ${file}`);
  return { 'refs-tail-split': `refs-tail-split=dir:${split.armDir(rec.specs[rArm])}`, 'refs-tail-base': `refs-tail-base=dir:${split.armDir(rec.frozenArm)}` };
}

/** Refused reference reads under a runs folder (study R's check, with this manifest). */
const refused = (runsDir, m = loadManifest()) => split.refused(runsDir, m);

/** The pass-bar reading of the finished runs. */
function evaluate(runsDir, m = loadManifest()) {
  const { analyze } = require('../../report/refs.js');
  const rows = fs.existsSync(runsDir) ? analyze([runsDir], { manifest: m }).rows.filter((r) => r.usable) : [];
  const need = m.cells.reps['refs-tail-split'];
  const out = Object.entries(m.tasks).map(([task, spec]) => {
    const mine = (arm) => rows.filter((r) => r.task === task && r.arm === arm);
    const s = mine('refs-tail-split');
    const b = mine('refs-tail-base');
    const split3 = s.filter((r) => r.usedReference).length;
    const base3 = b.filter((r) => r.usedReference).length;
    const complete = s.length >= need;
    const baselineHint = spec.baseline === 'hint';
    const rateOk = baselineHint || !b.length || split3 / (s.length || 1) >= base3 / b.length;
    // Not tested: no split run loaded the skill (Fable, 2026-12-03: the agent's skillNames lacked it, so get_skill was refused); no fact is judged.
    const notTested = complete && s.every((r) => !r.skill?.loaded);
    return { task, skill: spec.skill, kind: spec.kind, splitRuns: s.length, split: split3, baseRuns: b.length, base: base3, baselineHint, complete, notTested, pass: complete && !notTested && split3 === s.length && (spec.kind === 'core' || rateOk) };
  });
  const pending = out.filter((r) => !r.complete).length;
  const untested = out.filter((r) => r.notTested);
  const failed = out.filter((r) => r.complete && !r.notTested && !r.pass);
  const n = (k, w) => `${k} task${k === 1 ? '' : 's'}${w ? ` ${w}` : ''}`;
  const verdict = pending ? `INCOMPLETE: ${out.length - pending} of ${out.length} tasks read (${pending} without ${need} usable split runs)`
    : untested.length ? `${n(untested.length, 'not tested')}: the agent could not load the skill (${untested.map((r) => r.task).join(', ')}). ${failed.length ? `BELOW THE BAR: ${failed.map((r) => r.task).join(', ')}` : 'The others pass.'}`
      : failed.length ? `BELOW THE BAR: ${failed.map((r) => r.task).join(', ')}` : `PASS: all ${out.length} tasks carry their fact in ${need} of ${need} split runs`;
  return { rows: out, pending, verdict, need };
}

function renderEvaluation(ev) {
  const L = ['# Study T: tail facts on the split skills', '', ev.verdict, '', '| task | skill | kind | split runs with the fact | baseline runs with the fact | bar |', '|---|---|---|---:|---:|---|'];
  for (const r of ev.rows) L.push(`| ${r.task} | ${r.skill} | ${r.kind} | ${r.split}/${r.splitRuns} | ${r.base}/${r.baseRuns}${r.baselineHint ? ' (hint)' : ''} | ${!r.complete ? 'not yet' : r.notTested ? 'not tested: skill not loaded' : r.pass ? 'pass' : 'below'} |`);
  L.push('', 'Bar: a core fact in every split run; a reference fact in every split run and at a rate at or above the baseline.', '', `A baseline marked (hint) is shown only as a hint: the fact may be known to a model without the skill, and one baseline run is too few to compare. Those tasks are judged on the split arm alone, ${ev.need ?? 3} of ${ev.need ?? 3}.`);
  return L.join('\n');
}

function main(argv) {
  const [cmd, ...a] = argv;
  const m = loadManifest();
  if (cmd === 'cells' && !a.length) for (const c of cells(m)) console.log(`${c.task} ${c.arm} ${c.rep}`);
  else if (cmd === 'forecast' && !a.length) { const f = forecast(m); console.log(`${f.runs} runs, mid ${f.mid}, high ${f.high}, worst case ${f.worst} of the cap ${f.cap} (limit ${f.limit} a run)`); }
  else if (cmd === 'limits' && !a.length) console.log(`${m.limits.capCredits} ${m.limits.runLimitCredits}`);
  else if (cmd === 'entry' && !a.length) console.log(m.entry);
  else if (cmd === 'agent-of' && a.length === 1) console.log(agentOf(a[0], m));
  else if (cmd === 'describe' && !a.length) console.log(describe(m));
  else if (cmd === 'pass-reps' && !a.length) console.log(m.cells.reps['refs-tail-split']);
  else if (cmd === 'base-hash' && !a.length) console.log(baseHash());
  else if (cmd === 'skill-of' && a.length === 1) console.log(m.tasks[a[0]]?.skill ?? '');
  else if (cmd === 'gate' && a.length === 1) {
    let report = null;
    try { report = JSON.parse(fs.readFileSync(a[0], 'utf8')); } catch { /* no report */ }
    const g = gate(report, m);
    if (!g.ok) { console.log(g.reason); return 1; }
    console.log(`${g.arm} ${g.rArm}`);
  } else if (cmd === 'specs' && a.length === 2) { try { for (const s of Object.values(armSpecs(a[0], a[1]))) console.log(s); } catch (e) { console.log(e.message); return 1; } }
  else if (cmd === 'prefixes' && a.length === 1) for (const f of Object.values(split.writePrefixes(a[0], m))) console.log(f);
  else if (cmd === 'prefix-of' && a.length === 2) console.log(path.join(a[0], 'prefix', `${m.tasks[a[1]]?.skill}.txt`));
  else if (cmd === 'refused' && a.length === 1) {
    const hits = refused(a[0], m);
    for (const h of hits) console.log(`${h.arm} ${h.task} r${h.rep}: ${h.path}: ${String(h.message).replace(/\s+/g, ' ')}`);
    if (hits.length) return 1;
  } else if (cmd === 'evaluate' && a.length === 1) console.log(renderEvaluation(evaluate(a[0], m)));
  else { console.error('usage: refstail.js cells | forecast | limits | entry | base-hash | skill-of TASK | agent-of TASK | describe | pass-reps | gate REPORT | specs RR RARM | prefixes DIR | prefix-of DIR TASK | refused RUNS | evaluate RUNS'); return 64; }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { loadManifest, refsSource, baseHash, cells, forecast, gate, armSpecs, refused, evaluate, renderEvaluation, retestView, agentOf, describe };
