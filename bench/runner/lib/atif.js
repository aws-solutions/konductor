// SPDX-License-Identifier: Apache-2.0
'use strict';

// A saved run's transcript in Harbor's Agent Trajectory Interchange Format (ATIF, docs.harborframework.com/agents/atif),
// written as trajectory.json beside the run's own stream.jsonl (12-18, Harbor gap 2). It is made from the trace timeline
// (trace.js), so every harness that supports `trace` gets one:
//   the prompt          a user step
//   thought             an agent step with reasoning_content
//   assistant           an agent step with the message
//   tool, skill, spawn  an agent step with one tool call and, when the call ended, its observation; a failed call has
//                       extra.status "failed"; a call made inside a sub-agent has extra.agent
// The final metrics carry the cost, and the credits, wall time and status in extra. Start, turn-end and delegate-return
// entries add nothing ATIF has a field for, so they are left out.
// shortcut: entries carry no time, so steps have no timestamp, and token counts are absent; add them when the timeline does.

const fs = require('node:fs');
const path = require('node:path');

const ATIF_VERSION = 'ATIF-v1.8';
const ATIF_FILE = 'trajectory.json';
const SOURCES = new Set(['system', 'user', 'agent']);
const AGENT_ONLY = ['model_name', 'reasoning_effort', 'reasoning_content', 'tool_calls', 'metrics'];

const objectOr = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** The function name ATIF records for a timeline call entry. */
function functionName(e) {
  if (e.kind === 'delegate') return `delegate:${e.target ?? 'unknown'}`;
  if (e.kind === 'skill-load') return 'get_skill';
  if (e.kind === 'skill-find') return 'find_skills';
  return e.tool ?? 'unknown';
}

/** The ATIF steps of trace entries, after the prompt step; step ids start at `first`. */
function stepsOf(entries, first) {
  const steps = [];
  const add = (step, e) => {
    const extra = { ...(step.extra ?? {}), ...(e.agent && e.agent !== 'root' ? { agent: e.agent } : {}) };
    steps.push({ step_id: first + steps.length, source: 'agent', ...step, ...(Object.keys(extra).length ? { extra } : {}) });
  };
  for (const e of entries) {
    if (e.kind === 'thought') add({ message: '', reasoning_content: String(e.text ?? '') }, e);
    else if (e.kind === 'assistant') add({ message: String(e.text ?? '') }, e);
    else if (['tool', 'skill-load', 'skill-find', 'delegate'].includes(e.kind)) {
      const id = String(e.id ?? `call-${first + steps.length}`);
      add({
        message: '',
        tool_calls: [{ tool_call_id: id, function_name: functionName(e), arguments: objectOr(e.input) }],
        ...(e.result != null ? { observation: { results: [{ source_call_id: id, content: String(e.result) }] } } : {}),
        ...(e.failed || e.status === 'failed' ? { extra: { status: 'failed' } } : {}),
      }, e);
    }
  }
  return steps;
}

/** The ATIF trajectory of `trace` (buildTrace) and the run's result.json `result`. */
function toAtif(trace, result = {}) {
  const r = objectOr(result);
  const prompt = trace.prompt == null ? [] : [{ step_id: 1, source: 'user', message: String(trace.prompt) }];
  const steps = [...prompt, ...stepsOf(trace.entries, prompt.length + 1)];
  const cost = trace.header.costUsd;
  return {
    schema_version: ATIF_VERSION,
    ...(r.sessionId ? { session_id: String(r.sessionId) } : {}),
    agent: {
      name: String(trace.run.harness ?? 'unknown'),
      version: String(r.harnessVersion ?? r.kiroCliVersion ?? 'unknown'),
      ...(trace.run.model ? { model_name: String(trace.run.model) } : {}),
      extra: { arm: trace.run.arm, task: trace.run.task, replicate: trace.run.replicate },
    },
    steps,
    final_metrics: {
      ...(typeof cost === 'number' ? { total_cost_usd: cost } : {}),
      total_steps: steps.length,
      extra: { credits: trace.header.credits, wallClockMs: trace.header.wallClockMs, status: trace.header.status },
    },
  };
}

/** The ATIF rules `t` breaks, as messages; [] when it follows them. The same rules as Harbor's Trajectory model checks. */
function atifProblems(t) {
  const out = [];
  if (!/^ATIF-v1\.[0-8]$/.test(t?.schema_version ?? '')) out.push(`schema_version ${t?.schema_version} is not ATIF-v1.0 to ATIF-v1.8`);
  if (typeof t?.agent?.name !== 'string') out.push('agent.name must be a string');
  if (typeof t?.agent?.version !== 'string') out.push('agent.version must be a string');
  if (!Array.isArray(t?.steps)) return [...out, 'steps must be a list'];
  t.steps.forEach((s, i) => {
    const at = `step ${i + 1}`;
    if (s.step_id !== i + 1) out.push(`${at}: step_id ${s.step_id}, expected ${i + 1} (sequential from 1)`);
    if (!SOURCES.has(s.source)) out.push(`${at}: source ${s.source} is not system, user or agent`);
    if (typeof s.message !== 'string' && !Array.isArray(s.message)) out.push(`${at}: message is required`);
    if (s.source !== 'agent') for (const f of AGENT_ONLY) if (s[f] != null) out.push(`${at}: ${f} is allowed only on agent steps`);
    const ids = new Set((s.tool_calls ?? []).map((c) => c.tool_call_id));
    for (const c of s.tool_calls ?? []) {
      if (typeof c.tool_call_id !== 'string' || typeof c.function_name !== 'string' || !c.arguments || typeof c.arguments !== 'object') out.push(`${at}: a tool call needs tool_call_id, function_name and arguments`);
    }
    for (const res of s.observation?.results ?? []) {
      if (res.source_call_id != null && !ids.has(res.source_call_id)) out.push(`${at}: source_call_id ${res.source_call_id} names no tool call of this step`);
    }
  });
  return out;
}

/** Reads an ATIF file; throws naming every broken rule. */
function readAtif(file) {
  const t = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = atifProblems(t);
  if (problems.length) throw new Error(`${file} is not valid ATIF:\n  ${problems.join('\n  ')}`);
  return t;
}

/** Writes <runDir>/trajectory.json from the run's stream; returns its path, or null when the run has no stream.jsonl. */
function writeAtif(runDir) {
  if (!fs.existsSync(path.join(runDir, 'stream.jsonl'))) return null;
  const { buildTrace } = require('./trace.js');
  const resultText = fs.existsSync(path.join(runDir, 'result.json')) ? fs.readFileSync(path.join(runDir, 'result.json'), 'utf8') : '{}';
  const file = path.join(runDir, ATIF_FILE);
  fs.writeFileSync(file, `${JSON.stringify(toAtif(buildTrace(runDir), JSON.parse(resultText)), null, 2)}\n`);
  return file;
}

module.exports = { toAtif, writeAtif, readAtif, atifProblems, ATIF_FILE, ATIF_VERSION };
