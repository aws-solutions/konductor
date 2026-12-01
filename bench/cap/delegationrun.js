// SPDX-License-Identifier: Apache-2.0
'use strict';

// Stage 2's delegation test beyond the stub (DEBT D-172), the free parts. The live run itself is `cap trigger --cap
// agent:NAME --mode live`, which already runs trigger tasks and stops at the first delegation; this file only joins
// the stage 2 request sets to it and back:
//   writeQueries / writeTasks   a request set (`unit-baselines/agent-NAME/delegation.json`) as the queries file or the
//                               trigger tasks that command reads; delegate is `load`, none is `none`
//   scoreRun / resultFromRun    a finished run folder read into the delegation result with the runner's own readers
//                               (loadRun, trigger.js liveRows, score.js scoreTrigger), the same record `cap delegation`
//                               writes on the stub, so `cap unit-stage --delegation FILE` takes either
//   planRun / planAll           the runs, the worst case at a hard per-run limit and the command, free, no model call
//   writeStubRun                a stub that writes the runner's folder layout (<run>/<arm>/<task>/<rep>/result.json and
//                               stream.jsonl), so scoreRun is tested on what a real run leaves behind
// Nothing here starts a paid run.

const fs = require('node:fs');
const path = require('node:path');
const { loadRun } = require('../report/load.js');
const { liveRows, materializeTasks } = require('./trigger.js');
const { scoreTrigger } = require('./score.js');
const { assertStubRun } = require('./stubprovider.js');
const { listUnits, UNIT_BASELINES_DIR } = require('./units.js');
const { readJsonFile } = require('./checkedjson.js');
const { sha256 } = require('../runner/lib/util.js');
const { STUB_BEHAVIOURS, requestProblems, stubStream, readStream, delegationResult, loadRequests, cmdDelegation: cmdStubDelegation } = require('./delegation.js');
const { textFlag: val, repoRootOf } = require('../runner/lib/flag-values.js');
const { BENCH_DIR } = require('../runner/lib/tasks.js');

const capOf = (agent) => ({ id: `agent:${agent}`, kind: 'agent', name: agent });
const EXPECT = Object.freeze({ delegate: 'load', none: 'none' });
const queriesOf = (set) => set.requests.map((r) => ({ id: r.id, text: r.prompt, expect: EXPECT[r.expect] }));
const intFlag = (v, flag) => {
  if (!Number.isInteger(v) || v < 1) throw new Error(`${flag} takes a whole number of 1 or more`);
  return v;
};

/** Writes the queries file `cap trigger --queries` reads: { capId, queries: [{ id, text, expect: load | none }] }. */
function writeQueries({ agent, set, file }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ capId: capOf(agent).id, queries: queriesOf(set) }, null, 2)}\n`);
}

/** Writes one trigger task per request into `dir` (for `bench.js run --extra-tasks`); returns [{ taskId, query }]. */
const writeTasks = ({ agent, set, dir }) => materializeTasks({ cap: capOf(agent), queries: queriesOf(set), dir });

/**
 * Scores the results of a finished delegation run for `agent`: { score (scoreTrigger), runs, wrongTargets, dropped }.
 * Only runs of this agent's tasks count; a request with no readable run left is an error, so a hole is never scored
 * as a miss. `wrongTargets` counts, on requests that expect delegation, the runs that went to another agent.
 */
function scoreRun(results, agent, set) {
  const cap = capOf(agent);
  const mine = results.filter((r) => r.triggerQuery?.capId === cap.id);
  if (!mine.length) throw new Error(`no run of ${cap.id} in this folder: it holds the runs of ${[...new Set(results.map((r) => r.triggerQuery?.capId ?? 'no trigger query'))].join(', ') || 'nothing'}`);
  const { rows, dropped } = liveRows(mine, cap);
  for (const r of set.requests) if (!rows.some((x) => x.queryId === r.id)) throw new Error(`no readable run for ${r.id} (${JSON.stringify(dropped)}): rerun it before the agent is scored`);
  const wrongTargets = {};
  for (const x of rows) if (x.expect === 'load' && !x.hit) for (const a of x.fired) wrongTargets[a] = (wrongTargets[a] ?? 0) + 1;
  return { score: scoreTrigger(rows), runs: rows.length, wrongTargets, dropped };
}

/**
 * Reads the finished run folder `fromRun` into the delegation result and writes it to `file`. Options: agent, set (the
 * checked request set), setSha256, unitSha256. Returns { result, file, scored }.
 */
function resultFromRun({ agent, set, setSha256, unitSha256, fromRun, file, measuredAt }) {
  const scored = scoreRun(loadRun(fromRun).runs.map((r) => r.result), agent, set);
  const result = delegationResult({ scored, set, setSha256, unitSha256, source: path.basename(path.resolve(fromRun)), measuredAt });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  return { result, file, scored };
}

/**
 * The stub: one run folder in the runner's layout for every request and repeat, under arm `konductor`. Each result.json
 * is built from the stream text it sits beside, read with the runner's stream code. `behaviour` as in delegation.js
 * runStub (always, never, correct, other, or a function). Refuses a run id that is not stub.
 */
function writeStubRun({ agent, set, runId, dir, reps = 3, behaviour = 'correct' }) {
  assertStubRun(runId);
  const decide = typeof behaviour === 'function' ? behaviour : STUB_BEHAVIOURS[behaviour];
  if (!decide) throw new Error(`stub behaviour must be ${Object.keys(STUB_BEHAVIOURS).join(', ')} (got ${JSON.stringify(behaviour)})`);
  for (const r of set.requests) {
    for (let rep = 0; rep < reps; rep++) {
      const where = path.join(dir, 'konductor', `trg-agent-${agent}-${r.id}`, String(rep));
      const stream = stubStream({ target: decide(r, agent, rep) });
      const delegatedTo = Object.entries(readStream(stream)).map(([a, count]) => ({ agent: a, count }));
      fs.mkdirSync(where, { recursive: true });
      fs.writeFileSync(path.join(where, 'stream.jsonl'), stream);
      const result = {
        status: 'success', replicate: rep, flags: ['earlyStopped'], skillsLoaded: [],
        triggerQuery: { capId: capOf(agent).id, queryId: r.id, expect: EXPECT[r.expect], rep },
        capInvocation: { requested: [], identified: [], delegatedTo, firstDecision: delegatedTo.length ? { kind: 'delegate', name: delegatedTo[0].agent } : { kind: 'none', name: null } },
      };
      fs.writeFileSync(path.join(where, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
    }
  }
}

/**
 * The paid run of one agent, counted: requests x reps runs, each ended at the first delegation, so `runs` is also the
 * most agent runs; `worst` is runs x the hard per-run credit limit. `command` is the `cap trigger` line that makes it.
 */
function planRun({ agent, set, reps, runCreditLimit, queriesFile = '<queries.json>', out = '<out dir>' }) {
  intFlag(reps, '--reps');
  if (!(runCreditLimit > 0)) throw new Error('--run-credit-limit takes a positive number of credits');
  const requests = set.requests.length;
  const runs = requests * reps;
  const worst = runs * runCreditLimit;
  const command = `node bench/runner/bench.js cap trigger --cap agent:${agent} --mode live --queries ${queriesFile} --reps ${reps} --budget-credits ${worst} --run-credit-limit ${runCreditLimit} --run-credit-limit-mode hard --stop-on first-load --max-tool-calls 4 --agent-engine v3 --out ${out}`;
  return { agent, requests, reps, runs, runCreditLimit, worst, command, reviewed: Boolean(set.reviewedBy) };
}

/**
 * The plans of every agent a unit stage can read (not an entry agent, not an unreachable one) that has a request set.
 * Returns { plans, missing: [agent without a set], runs, worst }. A set with problems is an error.
 */
function planAll({ repo, baselinesDir = UNIT_BASELINES_DIR, reps, runCreditLimit }) {
  const plans = [];
  const missing = [];
  for (const u of listUnits({ repo, kind: 'agent', baselinesDir })) {
    if (u.entry || /^unreachable/.test(u.status)) continue;
    const file = path.join(baselinesDir, `agent-${u.name}`, 'delegation.json');
    if (!fs.existsSync(file)) { missing.push(u.name); continue; }
    const set = readJsonFile(file);
    const problems = requestProblems(set, u.name);
    if (problems.length) throw new Error(`${file}: ${problems.join('; ')}`);
    plans.push({ ...planRun({ agent: u.name, set, reps, runCreditLimit }), requestsSha256: sha256(fs.readFileSync(file)) });
  }
  return { plans, missing, runs: plans.reduce((n, p) => n + p.runs, 0), worst: plans.reduce((n, p) => n + p.worst, 0) };
}

/** The agent's request set and unit, for the commands below. */
const requestsFlags = (opts) => ({ repo: repoRootOf(opts), agent: val(opts.agent), requestsFile: val(opts.requests) ? path.resolve(val(opts.requests)) : null });

/** `cap delegation --plan`: the runs and the worst case of the paid run, for one agent or all of them. Free. */
function printPlan(opts) {
  const reps = val(opts.reps) === undefined ? 3 : Number(val(opts.reps));
  const runCreditLimit = val(opts['run-credit-limit']) === undefined ? 15 : Number(val(opts['run-credit-limit']));
  const { repo, agent, requestsFile } = requestsFlags(opts);
  const all = agent ? (() => {
    const { set } = loadRequests({ repo, agent, requestsFile });
    const p = planRun({ agent, set, reps, runCreditLimit });
    return { plans: [p], missing: [], runs: p.runs, worst: p.worst };
  })() : planAll({ repo, reps, runCreditLimit });
  if (opts.json) { console.log(JSON.stringify(all, null, 2)); return; }
  console.log(['agent', 'requests', 'runs', 'worst case', 'requests reviewed'].join('\t'));
  for (const p of all.plans) console.log([p.agent, p.requests, p.runs, p.worst, p.reviewed ? 'yes' : 'no (draft)'].join('\t'));
  if (all.missing.length) console.log(`no request set yet: ${all.missing.join(', ')}`);
  console.log(`total ${all.runs} runs, worst case ${all.worst} credits at a hard ${runCreditLimit} per run (--reps ${reps}); no model call was made. Run, per agent: --write-queries FILE, then:`);
  if (all.plans[0]) console.log(`  ${all.plans[0].command}`);
}

/**
 * The command. With --plan, --write-queries FILE, --write-tasks DIR or --from-run DIR it is the live side (free);
 * otherwise it is the stub test of delegation.js.
 */
function cmdDelegation(opts) {
  if (!(opts.plan || val(opts['write-queries']) || val(opts['write-tasks']) || val(opts['from-run']))) return cmdStubDelegation(opts);
  if (opts.plan) return printPlan(opts);
  const { repo, agent, requestsFile } = requestsFlags(opts);
  if (!agent) throw new Error('--agent NAME is required');
  const { unit, file, set } = loadRequests({ repo, agent, requestsFile });
  if (val(opts['write-queries'])) {
    writeQueries({ agent, set, file: path.resolve(val(opts['write-queries'])) });
    console.log(`wrote ${set.requests.length} queries to ${path.resolve(val(opts['write-queries']))}; the paid run is cap trigger --cap agent:${agent} --mode live (cap delegation --plan prints its command and worst case)`);
    return;
  }
  if (val(opts['write-tasks'])) {
    const made = writeTasks({ agent, set, dir: path.resolve(val(opts['write-tasks'])) });
    console.log(`wrote ${made.length} trigger task(s) to ${path.resolve(val(opts['write-tasks']))}. Running them is a paid run: it needs the owner's approval and a credit cap first.`);
    return;
  }
  const fromRun = path.resolve(val(opts['from-run']));
  const out = path.resolve(val(opts.out) ?? path.join(BENCH_DIR, 'out', 'unit-stage'));
  const r = resultFromRun({ agent, set, setSha256: sha256(fs.readFileSync(file)), unitSha256: unit.sha256, fromRun, file: path.join(out, path.basename(fromRun), 'delegation', `${agent}.json`) });
  if (opts.json) { console.log(JSON.stringify(r.result, null, 2)); return; }
  const x = r.result;
  console.log(`${agent}: delegation precision ${x.precision ?? 'n/a (never delegated)'}, recall ${x.recall}, over ${x.runs} runs of ${path.basename(fromRun)}; ${x.frozen ? 'reviewed' : 'draft'} requests. Wrote ${r.file}; pass it to cap unit-stage --delegation`);
}

module.exports = { capOf, writeQueries, writeTasks, scoreRun, resultFromRun, writeStubRun, planRun, planAll, cmdDelegation };
