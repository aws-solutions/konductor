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
const { creditsOfUsage, expectedCallCredits, EXPECTED_TOKENS } = require('./cost.js');

const AGENTEVAL = path.join(__dirname, '..', '..', 'agenteval.js');
const pad = (n) => String(n).padStart(2, '0');
const round = (n) => Math.round(n * 100) / 100;

/**
 * The plan for `count` generator calls under `cap` with `spent` already in the ledger: the flat worst case (every call at 15,
 * the old count), the expected real total (`model`'s estimated price per case, null when unpriced) and whether all calls fit
 * at that price under the reserve rule (call 1 reserves 15, later calls at least 3).
 */
function planOf({ count, cap, spent = 0, model }) {
  const per = expectedCallCredits(model);
  const expectedReal = per === null ? null : round(per * count);
  const fits = spent + WORST_PER_CALL <= cap && (per === null || spent + per * (count - 1) + 3 <= cap);
  return { calls: count, flatWorst: count * WORST_PER_CALL, flatFits: spent + count * WORST_PER_CALL <= cap, perCall: per, expectedReal, cap, spent, fits };
}

/** The line of `plan`: the flat worst case, the expected real total and the reserve rule. */
const planLine = (p) => `plan: ${p.calls} generator call(s). Flat worst case ${p.flatWorst} credits (15 each, the old count${p.flatFits ? '' : `; it would pass the cap ${p.cap}`}); `
  + `${p.expectedReal === null ? 'expected real total unknown (model not priced)' : `expected real total about ${p.expectedReal} credits (${p.perCall} a call, estimated at ${EXPECTED_TOKENS.inputTokens} input and ${EXPECTED_TOKENS.outputTokens} output tokens until a call is measured)`}; `
  + `reserve 15 for call 1, then 1.5 x the highest real cost so far (at least 3), settled to the real cost; cap ${p.cap}, spent ${p.spent}: ${p.fits ? `all ${p.calls} fit` : 'they do not all fit'} at the expected cost`;

/** The context file text the generator reads: what the agent is, then one bullet per tool. */
const contextOf = (plant) => `${plant.describe}\nTools:\n${plant.tools.join('\n')}\n`;

/** The Bedrock usage the metered wrapper wrote for a call, or null when it wrote none or the file is not JSON. */
function readUsage(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * One generator call for case number `n`: reserve, run, settle. Returns `{state: 'done'|'resumed'|'refused'|'failed', detail}`.
 * A call whose experiment file already exists is read back and costs nothing. A refused call writes nothing.
 */
function generateOne({ plant, n, dir, ctxFile, ledger, cap, strandsBin, model, env }) {
  const callDir = path.join(dir, 'calls', `c${pad(n)}`);
  const out = path.join(callDir, 'experiment.json');
  if (fs.existsSync(out)) return { state: 'resumed', file: out };
  let held;
  try { held = reserveCall({ ledger, cap, label: `c${pad(n)}`, model: model ?? 'strands-evals-default' }); } catch (e) {
    if (e instanceof PaidCallRefused) return { state: 'refused', detail: e.message };
    throw e;
  }
  const hint = plant.hints[(n - 1) % plant.hints.length];
  const args = [AGENTEVAL, 'generate-strands', '--context-file', ctxFile, '--task-description', `${plant.describe} Write one request about ${hint}.`,
    '--out', out, '--num-cases', '1', '--evaluator', 'OutputEvaluator', '--yes-paid', '--force', ...(strandsBin ? ['--strands-bin', strandsBin] : []), ...(model ? ['--model', model] : [])];
  fs.mkdirSync(callDir, { recursive: true });
  const usageFile = path.join(callDir, 'usage.json');
  fs.rmSync(usageFile, { force: true });
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...env, GEN_USAGE_FILE: usageFile }, timeout: 15 * 60 * 1000 });
  fs.writeFileSync(path.join(callDir, 'generator.log'), `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}\n` : ''}`);
  const ok = r.status === 0 && fs.existsSync(out);
  settleCall({ ledger, ...held, label: `c${pad(n)}`, model: model ?? 'strands-evals-default', real: creditsOfUsage(readUsage(usageFile), model), ok });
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
    plant, cap, generatorCalls: calls, spentCredits: round(spent), stopped,
    cases: imported.total, importedOk: imported.byStatus.ok, importerRejected: imported.total - imported.byStatus.ok,
    noKey: dropped.length, built: built.length, keptByControls: kept.length, twinsKept: pairs.length,
    byRule: Object.fromEntries(['R1', 'R2', 'R3', 'R4', 'R5'].map((r) => [r, kept.filter((p) => p.rule === r).length])),
    failures: built.filter((p) => !p.check.ok).map((p) => ({ id: p.id, misses: p.check.misses })),
  };
}

const lineOf = (s) => [
  `Plant ${s.plant}: ${s.generatorCalls} generator call(s), ${s.spentCredits} credits settled of cap ${s.cap}${s.stopped ? `; stopped: ${s.stopped}` : ''}.`,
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
  const plan = planOf({ count: opts.count, cap: opts.cap, spent, model: opts.model });
  deps.say(planLine(plan));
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
