// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench.js measures-report: the quality measures that need no model call, per run and per task and arm, beside the hidden
// tests the run already has. Columns: hidden tests (result.json), spec probes (report/spec-probes.js) and test strength
// (report/test-strength.js). Reads run folders, works on scratch copies and writes only --out.

const fs = require('node:fs');
const path = require('node:path');
const { listProbes, taskOf, findWorkspaces, probeRuns } = require('./spec-probes.js');
const { strengthOf, answersDirOf } = require('./test-strength.js');

const BENCH = path.resolve(__dirname, '..');
const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);
const cell = (v) => (v === null || v === undefined ? '-' : String(v));

/** One row per workspace under the run roots for the tasks that have a probe set or code answer sets (strength only). */
function buildMeasures(roots, { root = BENCH, taskIds = null } = {}) {
  const sets = new Map(listProbes(root).map((p) => [p.id, p]));
  const rows = [];
  for (const runRoot of roots) {
    const probes = new Map(probeRuns(runRoot, { root, taskIds }).map((r) => [r.rel, r]));
    for (const w of findWorkspaces(runRoot)) {
      if (taskIds && !taskIds.includes(w.taskId)) continue;
      const p = sets.get(w.taskId);
      const answers = p ? taskOf(p, root).answersDir : answersDirOf(w.taskId, root);
      if (!p && !answers) continue;
      const h = w.result.hiddenTests;
      const pr = probes.get(w.rel);
      const st = strengthOf(w.dir, answers || path.join(root, 'no-answers'));
      rows.push({
        taskId: w.taskId, armId: w.armId, replicate: w.replicate, run: path.join(runRoot, w.rel), status: w.result.status,
        hidden: h && h.total ? { passed: h.passed, total: h.total } : null,
        probes: pr ? { passed: pr.passed, total: pr.total, failed: pr.failed, signed: pr.signed, error: pr.error } : null,
        strength: st,
      });
    }
  }
  return rows;
}

/** Per task and arm: mean hidden %, mean probe %, wrong answers caught of those run, alt answers accepted. */
function summarize(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = `${r.taskId}|${r.armId}`;
    if (!by.has(k)) by.set(k, { taskId: r.taskId, armId: r.armId, runs: 0, hidden: [], probes: [], caught: 0, wrong: 0, altOk: 0, alt: 0, signed: r.probes ? true : null });
    const s = by.get(k);
    s.runs++;
    if (r.hidden) s.hidden.push(pct(r.hidden.passed, r.hidden.total));
    if (r.probes && !r.probes.error) s.probes.push(pct(r.probes.passed, r.probes.total));
    if (r.probes && !r.probes.signed) s.signed = false;
    for (const [name, v] of Object.entries(r.strength.sets)) {
      if (name === 'alt') { if (v.verdict !== 'no result') { s.alt++; if (v.verdict === 'accepts') s.altOk++; } } else if (v.verdict !== 'no result') { s.wrong++; if (v.verdict === 'caught') s.caught++; }
    }
  }
  const mean = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  return [...by.values()].map((s) => ({ ...s, hiddenPct: mean(s.hidden), probePct: mean(s.probes) }));
}

function toMarkdown(rows, summary) {
  const out = ['# Quality measures without a model call', '',
    'Hidden: the run\'s hidden tests. Probes: the task\'s spec probes (bench/packs/konductor/spec-probes), on a scratch copy; an UNSIGNED set is a pilot, not a measure.',
    'Strength: the arm\'s own tests against the bench\'s wrong answers (caught = some test fails) and its independent correct answer (accepts = all pass).', '',
    '## Per task and arm', '', '| task | arm | runs | hidden % | probes % | probe set | wrong answers caught | alt accepted |', '|---|---|---|---|---|---|---|---|'];
  for (const s of summary) out.push(`| ${s.taskId} | ${s.armId} | ${s.runs} | ${cell(s.hiddenPct)} | ${cell(s.probePct)} | ${s.signed === null ? 'none' : s.signed ? 'signed' : 'UNSIGNED'} | ${s.wrong ? `${s.caught} of ${s.wrong}` : '-'} | ${s.alt ? `${s.altOk} of ${s.alt}` : '-'} |`);
  out.push('', '## Per run', '', '| task | arm | rep | hidden | probes | failed probes | own tests | strength |', '|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const own = r.strength.own.error ? r.strength.own.error : `${r.strength.own.total - r.strength.own.failed}/${r.strength.own.total} pass`;
    const st = Object.entries(r.strength.sets).map(([n, v]) => `${n}: ${v.verdict}${v.error ? ` (${v.error})` : ` (${v.failed}/${v.total} fail)`}`).join('; ') || '-';
    out.push(`| ${r.taskId} | ${r.armId} | ${r.replicate} | ${r.hidden ? `${r.hidden.passed}/${r.hidden.total}` : '-'} | ${r.probes ? (r.probes.error ? r.probes.error : `${r.probes.passed}/${r.probes.total}`) : '-'} | ${r.probes?.failed?.join(', ') || ''} | ${own} | ${st} |`);
  }
  return `${out.join('\n')}\n`;
}

/** bench.js measures-report --run DIR[,DIR...] --out DIR [--task ID[,ID]]: writes measures.json and measures.md. */
function cmdMeasuresReport(opts) {
  const roots = String(opts.run && opts.run !== true ? opts.run : '').split(',').filter(Boolean).map((d) => path.resolve(d));
  if (!roots.length) throw new Error('measures-report needs --run DIR (several separated by commas)');
  if (!opts.out || opts.out === true) throw new Error('measures-report needs --out DIR');
  const out = path.resolve(opts.out);
  for (const r of roots) {
    if (!fs.existsSync(r)) throw new Error(`--run directory not found: ${r}`);
    if (out === r || out.startsWith(`${r}${path.sep}`)) throw new Error(`--out must not be inside a run folder (${r}); the measures never write into a run`);
  }
  const taskIds = opts.task && opts.task !== true ? String(opts.task).split(',') : null;
  const rows = buildMeasures(roots, { taskIds });
  if (!rows.length) throw new Error(`no workspace of a task with a probe set under ${roots.join(', ')}`);
  const summary = summarize(rows);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'measures.json'), `${JSON.stringify({ rows, summary }, null, 2)}\n`);
  fs.writeFileSync(path.join(out, 'measures.md'), toMarkdown(rows, summary));
  console.log(`wrote ${path.join(out, 'measures.md')} (${rows.length} runs, ${summary.length} task and arm cells)`);
}

module.exports = { buildMeasures, summarize, toMarkdown, cmdMeasuresReport };
