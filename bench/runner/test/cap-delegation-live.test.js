// SPDX-License-Identifier: Apache-2.0
'use strict';

// Stage 2's delegation test beyond the stub (DEBT D-172), the free parts: the request set written as trigger tasks for a
// live run, a finished run folder scored back into the delegation result with the runner's own readers, a stub that
// writes the runner's folder layout, and the plan (calls, worst case) of the paid run. Nothing here calls a model.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const { queriesFromDraft } = require('../../cap/trigger.js');
const { loadRun } = require('../../report/load.js');
const { delegationProblems } = require('../../cap/delegation.js');
const live = require('../../cap/delegationrun.js');

const AGENT = 'k-researcher';
const SET = {
  format_version: 1, agent: AGENT, writtenBy: 'a', reviewedBy: 'b',
  requests: [
    { id: 'd1', prompt: 'Which services read the PAYMENT_TIMEOUT key? Cite file and line.', expect: 'delegate' },
    { id: 'd2', prompt: 'Find where the retry policy for outbound calls is set, in code and IaC.', expect: 'delegate' },
    { id: 'd3', prompt: 'Trace every caller of the legacy date parser across the repo.', expect: 'delegate' },
    { id: 'n1', prompt: 'Rename the variable tmp to total in utils.js.', expect: 'none' },
    { id: 'n2', prompt: 'Write a unit test for add(a, b).', expect: 'none' },
    { id: 'n3', prompt: 'Fix the typo in the README title.', expect: 'none' },
  ],
};

/** A finished stub run folder for SET, loaded the way a real one is. */
function stubRun(dir, behaviour, reps = 3) {
  live.writeStubRun({ agent: AGENT, set: SET, runId: 'stub-live', dir, reps, behaviour });
  return loadRun(dir).runs.map((r) => r.result);
}

test('the request set becomes the queries file cap trigger reads, delegate as load', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'queries.json');
    live.writeQueries({ agent: AGENT, set: SET, file });
    const queries = queriesFromDraft(file, `agent:${AGENT}`);
    assert.deepEqual(queries.map((q) => [q.id, q.expect]), [['d1', 'load'], ['d2', 'load'], ['d3', 'load'], ['n1', 'none'], ['n2', 'none'], ['n3', 'none']]);
    assert.equal(queries[0].text, SET.requests[0].prompt);
    assert.throws(() => queriesFromDraft(file, 'agent:k-developer'), /is for agent:k-researcher/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the request set becomes one trigger task per request for bench.js run --extra-tasks', () => {
  const dir = tmp();
  try {
    const made = live.writeTasks({ agent: AGENT, set: SET, dir });
    assert.equal(made.length, 6);
    const task = JSON.parse(fs.readFileSync(path.join(dir, `${made[0].taskId}.json`), 'utf8'));
    assert.deepEqual([task.class, task.prompt, task.triggerQuery.capId, task.triggerQuery.expect], ['trigger', SET.requests[0].prompt, `agent:${AGENT}`, 'load']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a stub run folder has the runner layout and scores like the stub test', () => {
  const dir = tmp();
  try {
    const score = (behaviour) => live.scoreRun(stubRun(path.join(dir, behaviour), behaviour), AGENT, SET);
    const ok = score('correct');
    assert.deepEqual([ok.score.precision.value, ok.score.recall.value, ok.runs], [1, 1, 18]);
    const always = score('always');
    assert.deepEqual([always.score.precision.value, always.score.recall.value], [0.5, 1]);
    const other = score('other');
    assert.equal(other.score.recall.value, 0);
    assert.deepEqual(other.wrongTargets, { 'k-developer': 9 });
    assert.throws(() => live.writeStubRun({ agent: AGENT, set: SET, runId: 'real', dir: path.join(dir, 'x') }), /stub/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a run that failed before delegating is dropped, and a request with no run left is named', () => {
  const dir = tmp();
  try {
    const results = stubRun(dir, 'correct', 1);
    const failed = results.map((r) => (r.triggerQuery.queryId === 'd1' ? { ...r, status: 'error', flags: [], capInvocation: { ...r.capInvocation, delegatedTo: [] } } : r));
    assert.throws(() => live.scoreRun(failed, AGENT, SET), /no readable run for d1/);
    const other = results.map((r) => (r.triggerQuery.queryId === 'd1' ? { ...r, triggerQuery: { ...r.triggerQuery, capId: 'agent:k-developer' } } : r));
    assert.throws(() => live.scoreRun(other, AGENT, SET), /no readable run for d1/);
    assert.throws(() => live.scoreRun([], AGENT, SET), /no run of agent:k-researcher/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a finished run folder is read into a valid delegation result that says whether the set was reviewed', () => {
  const dir = tmp();
  try {
    const runDir = path.join(dir, 'run');
    stubRun(runDir, 'correct');
    const file = path.join(dir, 'k-researcher.json');
    const { result } = live.resultFromRun({ agent: AGENT, set: SET, setSha256: 'a'.repeat(64), unitSha256: 'b'.repeat(64), fromRun: runDir, file });
    assert.deepEqual(delegationProblems(result), []);
    assert.deepEqual([result.precision, result.recall, result.runs, result.frozen, result.source], [1, 1, 18, true, 'run']);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), result);
    const draft = live.resultFromRun({ agent: AGENT, set: { ...SET, reviewedBy: null }, setSha256: 'a'.repeat(64), unitSha256: 'b'.repeat(64), fromRun: runDir, file }).result;
    assert.equal(draft.frozen, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the plan counts runs and the worst case at the hard per-run limit, and prints the run command', () => {
  const p = live.planRun({ agent: AGENT, set: SET, reps: 3, runCreditLimit: 15, queriesFile: 'q.json', out: 'out' });
  assert.deepEqual([p.requests, p.runs, p.worst], [6, 18, 270]);
  assert.match(p.command, /cap trigger --cap agent:k-researcher --mode live --queries q\.json --reps 3 /);
  assert.match(p.command, /--budget-credits 270 --run-credit-limit 15 --run-credit-limit-mode hard --stop-on first-load --max-tool-calls 4 --agent-engine v3/);
  assert.throws(() => live.planRun({ agent: AGENT, set: SET, reps: 0, runCreditLimit: 15 }), /--reps/);
  assert.throws(() => live.planRun({ agent: AGENT, set: SET, reps: 3, runCreditLimit: 0 }), /--run-credit-limit/);
});

test('the plan of all agents lists the reachable agents with their sets, the entry agents left out', () => {
  const root = tmp();
  try {
    const repo = path.join(root, 'repo');
    const spec = (name, subagents = []) => JSON.stringify({ name, config: { description: 'd', systemPrompt: `You are ${name}.` }, dependencies: { skills: { skillNames: [] }, agentSops: { agentSopNames: [] }, context: { contextNames: [] }, subagents: { agentNames: subagents } } });
    write(path.join(repo, 'agents', 'konductor.agent-spec.json'), spec('konductor', [AGENT]));
    write(path.join(repo, 'agents', `${AGENT}.agent-spec.json`), spec(AGENT));
    const baselines = path.join(root, 'unit-baselines');
    write(path.join(baselines, `agent-${AGENT}`, 'delegation.json'), JSON.stringify(SET));
    const all = live.planAll({ repo, baselinesDir: baselines, reps: 3, runCreditLimit: 15 });
    assert.deepEqual(all.plans.map((p) => p.agent), [AGENT]);
    assert.deepEqual([all.runs, all.worst], [18, 270]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

/** A one-agent tree and its baselines folder, for the command tests. */
function tree(root) {
  const repo = path.join(root, 'repo');
  const spec = (name, subagents = []) => JSON.stringify({ name, config: { description: 'd', systemPrompt: `You are ${name}.` }, dependencies: { skills: { skillNames: [] }, agentSops: { agentSopNames: [] }, context: { contextNames: [] }, subagents: { agentNames: subagents } } });
  write(path.join(repo, 'agents', 'konductor.agent-spec.json'), spec('konductor', [AGENT]));
  write(path.join(repo, 'agents', `${AGENT}.agent-spec.json`), spec(AGENT));
  return repo;
}

test('the delegation command writes queries, reads a finished run and prints a plan, all free', () => {
  const root = tmp();
  const lines = [];
  const real = console.log;
  try {
    const repo = tree(root);
    const requests = path.join(root, 'delegation.json');
    write(requests, JSON.stringify(SET));
    console.log = (m) => lines.push(String(m));
    const base = { 'repo-root': repo, agent: AGENT, requests };
    live.cmdDelegation({ ...base, 'write-queries': path.join(root, 'q.json') });
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'q.json'), 'utf8')).queries.length, 6);
    live.writeStubRun({ agent: AGENT, set: SET, runId: 'stub-cmd', dir: path.join(root, 'run-1'), behaviour: 'other' });
    live.cmdDelegation({ ...base, 'from-run': path.join(root, 'run-1'), out: path.join(root, 'out') });
    const written = JSON.parse(fs.readFileSync(path.join(root, 'out', 'run-1', 'delegation', `${AGENT}.json`), 'utf8'));
    assert.deepEqual([written.recall, written.wrongTargets], [0, { 'k-developer': 9 }]);
    live.cmdDelegation({ ...base, plan: true, reps: '2', 'run-credit-limit': '10' });
    assert.match(lines.join('\n'), /k-researcher\t6\t12\t120\t/);
    assert.match(lines.join('\n'), /total 12 runs, worst case 120 credits at a hard 10 per run/);
  } finally { console.log = real; fs.rmSync(root, { recursive: true, force: true }); }
});
