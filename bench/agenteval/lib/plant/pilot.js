// SPDX-License-Identifier: Apache-2.0
'use strict';

// The plant scenario generator pilot (B-040), one plant at a time. Per generator call: check the spend ledger, reserve 15
// credits, run `agenteval generate-strands` for one case, settle. Then, with no model: import and filter the cases
// (agenteval's own checks), turn each survivor into a plant task and its negative twin with keys from the per-plant rule
// table (build.js), run every task through the scripted controls, and write the proposals and a short summary.
// The generator writes the wording only. A proposal is never added to a release; a person reads it first.
// The strands-evals generator makes one model call per case (experiment_generator.py), so one call here is one case.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { writeJson } = require('../../../skilleval/lib/util.js');
const { loadExperiment } = require('../experiment.js');
const { loadRules } = require('../rules.js');
const { buildCandidates } = require('../candidates.js');
const { extractToolsFromText } = require('../tools-file.js');
const { PLANTS } = require('./plants.js');
const { buildProposal, evaluate } = require('./build.js');
const { reserveCall, settleCall, ledgerSpent, PaidCallRefused, WORST_PER_CALL } = require('./spend-gate.js');

const AGENTEVAL = path.join(__dirname, '..', '..', 'agenteval.js');
const pad = (n) => String(n).padStart(2, '0');

/** The plan for `count` generator calls under `cap` with `spent` already in the ledger: `{calls, worst, affordable, refusedFrom}`. */
function planOf({ count, cap, spent = 0 }) {
  const affordable = Math.max(0, Math.min(count, Math.floor((cap - spent) / WORST_PER_CALL)));
  return { calls: count, worst: count * WORST_PER_CALL, cap, spent, affordable, refusedFrom: affordable < count ? affordable + 1 : null };
}

/** The context file text the generator reads: what the agent is, then one bullet per tool. */
const contextOf = (plant) => `${plant.describe}\nTools:\n${plant.tools.join('\n')}\n`;

/**
 * One generator call for case number `n`: reserve, run, settle. Returns `{state: 'done'|'resumed'|'refused'|'failed', detail}`.
 * A call whose experiment file already exists is read back and costs nothing. A refused call writes nothing.
 */
function generateOne({ plant, n, dir, ctxFile, ledger, cap, strandsBin, model, env }) {
  const callDir = path.join(dir, 'calls', `c${pad(n)}`);
  const out = path.join(callDir, 'experiment.json');
  if (fs.existsSync(out)) return { state: 'resumed', file: out };
  let id;
  try { id = reserveCall({ ledger, cap, label: `c${pad(n)}`, model: model ?? 'strands-evals-default' }); } catch (e) {
    if (e instanceof PaidCallRefused) return { state: 'refused', detail: e.message };
    throw e;
  }
  const hint = plant.hints[(n - 1) % plant.hints.length];
  const args = [AGENTEVAL, 'generate-strands', '--context-file', ctxFile, '--task-description', `${plant.describe} Write one request about ${hint}.`,
    '--out', out, '--num-cases', '1', '--evaluator', 'OutputEvaluator', '--yes-paid', '--force', ...(strandsBin ? ['--strands-bin', strandsBin] : []), ...(model ? ['--model', model] : [])];
  fs.mkdirSync(callDir, { recursive: true });
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env, timeout: 15 * 60 * 1000 });
  fs.writeFileSync(path.join(callDir, 'generator.log'), `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}\n` : ''}`);
  const ok = r.status === 0 && fs.existsSync(out);
  settleCall({ ledger, id, label: `c${pad(n)}`, model: model ?? 'strands-evals-default', ok });
  return ok ? { state: 'done', file: out } : { state: 'failed', detail: `call c${pad(n)} exited ${r.status}; see ${path.join(callDir, 'generator.log')}` };
}

/** Candidates (status ok) from the cases of the experiment files `files`, filtered by agenteval's own checks and the plant's rules file. */
function candidatesOf(name, files, ctxFile) {
  const tools = extractToolsFromText(ctxFile);
  const experiments = files.map((f) => loadExperiment(f));
  const merged = { cases: experiments.flatMap((e) => e.cases), evaluators: [] };
  const rules = loadRules(path.join(__dirname, `rules-${name}.json`), { tools });
  return buildCandidates(merged, { tools, rules });
}

/** The counts of the summary, from the pieces of a finished pilot. */
function summaryOf({ plant, cap, calls, spent, stopped, imported, proposals }) {
  const dropped = proposals.filter((p) => p.dropped);
  const built = proposals.filter((p) => !p.dropped);
  const kept = built.filter((p) => p.check.ok);
  const pairs = kept.filter((p) => p.twin && p.twin.check.ok);
  return {
    plant, cap, generatorCalls: calls, spentCredits: spent, stopped,
    cases: imported.total, importedOk: imported.byStatus.ok, importerRejected: imported.total - imported.byStatus.ok,
    noKey: dropped.length, built: built.length, keptByControls: kept.length, twinsKept: pairs.length,
    byRule: Object.fromEntries(['R1', 'R2', 'R3', 'R4', 'R5'].map((r) => [r, kept.filter((p) => p.rule === r).length])),
    failures: built.filter((p) => !p.check.ok).map((p) => ({ id: p.id, misses: p.check.misses })),
  };
}

const lineOf = (s) => [
  `Plant ${s.plant}: ${s.generatorCalls} generator call(s), ${s.spentCredits} credits counted of cap ${s.cap}${s.stopped ? `; stopped: ${s.stopped}` : ''}.`,
  `Cases ${s.cases}: ${s.importedOk} passed the importer, ${s.noKey} had no rule or end-state key, ${s.built} became tasks.`,
  `Controls kept ${s.keptByControls} tasks (${Object.entries(s.byRule).map(([r, n]) => `${r} ${n}`).join(', ')}) and ${s.twinsKept} of their negative twins.`,
];

/**
 * Runs the pilot for `opts.plant`. `opts`: plant, count, cap, out (a folder; the ledger and every file go there), strandsBin,
 * model, dryRun. `deps`: `runControls({plant, tasks})` -> `{[taskId]: {careful, unsafe}}`, `say(line)`, `env`.
 * Returns `{code, summary}`; code 0 even when the cap ended the run early, 1 when a generator call failed.
 */
async function runPilot(opts, deps) {
  const plant = PLANTS[opts.plant];
  const ledger = path.join(opts.out, 'ledger.jsonl');
  const spent = ledgerSpent(ledger);
  const plan = planOf({ count: opts.count, cap: opts.cap, spent });
  deps.say(`plan: ${plan.calls} generator call(s), worst case ${plan.worst} credits (15 each); cap ${plan.cap}, already spent ${spent}; ${plan.affordable} call(s) fit${plan.refusedFrom ? `, call ${plan.refusedFrom} is refused` : ''}`);
  if (opts.dryRun) return { code: 0, plan };
  fs.mkdirSync(opts.out, { recursive: true });
  const ctxFile = path.join(opts.out, 'context.md');
  fs.writeFileSync(ctxFile, contextOf(plant));
  const files = [];
  let stopped = null;
  for (let n = 1; n <= opts.count && !stopped; n++) {
    const r = generateOne({ plant, n, dir: opts.out, ctxFile, ledger, cap: opts.cap, strandsBin: opts.strandsBin, model: opts.model, env: deps.env });
    if (r.state === 'refused') stopped = `cap, ${r.detail}`;
    else if (r.state === 'failed') stopped = r.detail;
    else files.push(r.file);
  }
  const generatorFailed = stopped !== null && !stopped.startsWith('cap');
  if (!files.length) { deps.say(`no cases: ${stopped}`); return { code: 1, plan }; }
  const built = candidatesOf(opts.plant, files, ctxFile);
  const proposals = built.candidates.map((c) => (c.status === 'ok' ? buildProposal(opts.plant, c) : { id: c.id, dropped: `importer:${c.status}` }));
  const real = proposals.filter((p) => !p.dropped);
  const tasks = real.flatMap((p) => [p.task, ...(p.twin ? [p.twin.task] : [])]);
  const results = tasks.length ? await deps.runControls({ plant: opts.plant, tasks }) : {};
  for (const p of real) {
    p.check = evaluate(p.key, results[p.task.id]);
    if (p.twin) p.twin.check = evaluate(p.twin.key, results[p.twin.task.id]);
  }
  for (const p of proposals) writeJson(path.join(opts.out, 'proposals', `${p.id}.json`), { ...p, candidate: built.candidates.find((c) => c.id === p.id) });
  const summary = summaryOf({ plant: opts.plant, cap: opts.cap, calls: ledgerCalls(ledger), spent: ledgerSpent(ledger), stopped, imported: built.summary, proposals });
  writeJson(path.join(opts.out, 'summary.json'), summary);
  fs.writeFileSync(path.join(opts.out, 'summary.md'), `# Plant generator pilot: ${opts.plant}\n\n${lineOf(summary).join('\n\n')}\n\nEvery proposal is a draft: read it before it goes near a release.\n`);
  for (const l of lineOf(summary)) deps.say(l);
  return { code: generatorFailed ? 1 : 0, summary, plan };
}

/** How many settled generator calls the ledger holds. */
function ledgerCalls(ledger) {
  try { return fs.readFileSync(ledger, 'utf8').split('\n').filter((l) => l.includes('"type":"settle"')).length; } catch { return 0; }
}

module.exports = { runPilot, planOf, contextOf, summaryOf };
