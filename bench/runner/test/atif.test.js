// SPDX-License-Identifier: Apache-2.0
'use strict';

// ATIF export (12-18, Harbor gap 2): a saved run's transcript also as Harbor's Agent Trajectory Interchange Format
// (trajectory.json beside stream.jsonl). Synthetic Kiro and Claude Code streams; the reader checks the ATIF rules, and the
// pinned Harbor's own pydantic model validates the file when that venv is on the host. No model call, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const { buildTrace } = require('../lib/trace.js');
const { toAtif, writeAtif, readAtif, atifProblems, ATIF_FILE, ATIF_VERSION } = require('../lib/atif.js');
const { HARBOR_BIN } = require('../lib/harbor-export.js');

const BENCH_JS = path.join(__dirname, '..', 'bench.js');
const HARBOR_PYTHON = path.join(path.dirname(HARBOR_BIN), 'python');
const jsonl = (events) => `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;

const upd = (u) => ({ type: 'sessionUpdate', data: { sessionId: 'sess_1', update: u } });
const chunk = (kind, text) => upd({ sessionUpdate: kind, content: { type: 'text', text }, _meta: { kiro: { executionId: 'e1', turnId: 'e1' } } });
const KIRO_STREAM = [
  { type: 'runStarted', data: { engine: 'v3' } },
  chunk('agent_thought_chunk', 'Thinking about the task.'),
  chunk('agent_message_chunk', 'I will read the spec first.'),
  upd({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read File', rawInput: { path: 'docs/spec.md' }, _meta: { kiro: { toolOrigin: 'default' } } }),
  upd({ sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Read File', status: 'completed', rawOutput: { message: 'the spec text' }, _meta: { kiro: {} } }),
  upd({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Write File', rawInput: { path: 'src/a.js', text: 'x' }, _meta: { kiro: { toolOrigin: 'default' } } }),
  upd({ sessionUpdate: 'tool_call_update', toolCallId: 't2', title: 'Write File', status: 'failed', rawOutput: { message: 'denied' }, _meta: { kiro: {} } }),
  chunk('agent_message_chunk', 'Done.'),
  upd({ sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'turn_completion', executionId: 'e1', turnId: 'e1', elapsedTime: 9000, promptTurnSummaries: [{ unit: 'credit', usage: 0.5 }] } } }),
  { type: 'runFinished', data: { sessionId: 'sess_1', status: 'success', stopReason: 'end_turn', finalText: 'Done.' } },
];
const CLAUDE_STREAM = [
  { type: 'system', subtype: 'init', model: 'claude-x', slash_commands: [] },
  { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Plan it.' }, { type: 'text', text: 'Reading.' }, { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.js' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'file text' }] } },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'All done.' }] } },
  { type: 'result', subtype: 'success', result: 'All done.', total_cost_usd: 0.12, duration_ms: 4000, num_turns: 2 },
];

function runDir(root, { stream, result }) {
  const dir = path.join(root, 'run', 'arm', 't1', '1');
  write(path.join(dir, 'stream.jsonl'), jsonl(stream));
  write(path.join(dir, 'result.json'), JSON.stringify({ armId: 'arm', taskId: 't1', replicate: 1, status: 'success', wallClockMs: 9000, model: 'm', ...result }));
  write(path.join(dir, 'prompt.txt'), 'Implement the spec.');
  return dir;
}

const kiroDir = (root) => runDir(root, { stream: KIRO_STREAM, result: { harness: 'kiro-cli', credits: 0.5, kiroCliVersion: '2.3.0', sessionId: 'sess_1' } });
const claudeDir = (root) => runDir(root, { stream: CLAUDE_STREAM, result: { harness: 'claude-code', costUsd: 0.12, harnessVersion: '2.1.0' } });

test('a Kiro run becomes the prompt as a user step, then agent steps with reasoning, messages and tool calls answered by observations', () => {
  const dir = kiroDir(tmp());
  const t = toAtif(buildTrace(dir), JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')));
  assert.equal(t.schema_version, ATIF_VERSION);
  assert.equal(t.session_id, 'sess_1');
  assert.deepEqual(t.agent, { name: 'kiro-cli', version: '2.3.0', model_name: 'm', extra: { arm: 'arm', task: 't1', replicate: 1 } });
  assert.deepEqual(t.steps.map((s) => s.step_id), t.steps.map((_, i) => i + 1));
  assert.deepEqual(t.steps[0], { step_id: 1, source: 'user', message: 'Implement the spec.' });
  assert.equal(t.steps[1].reasoning_content, 'Thinking about the task.');
  assert.equal(t.steps[2].message, 'I will read the spec first.');
  const read = t.steps.find((s) => s.tool_calls?.[0].tool_call_id === 't1');
  assert.deepEqual(read.tool_calls, [{ tool_call_id: 't1', function_name: 'read_file', arguments: { path: 'docs/spec.md' } }]);
  assert.deepEqual(read.observation, { results: [{ source_call_id: 't1', content: 'the spec text' }] });
  const failed = t.steps.find((s) => s.tool_calls?.[0].tool_call_id === 't2');
  assert.deepEqual(failed.extra, { status: 'failed' });
  assert.equal(t.steps.at(-1).message, 'Done.');
  assert.equal(t.final_metrics.total_steps, t.steps.length);
  assert.deepEqual(t.final_metrics.extra, { credits: 0.5, wallClockMs: 9000, status: 'success' });
  assert.deepEqual(atifProblems(t), []);
});

test('a Claude Code run maps the same way and keeps its cost', () => {
  const dir = claudeDir(tmp());
  const t = toAtif(buildTrace(dir), JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')));
  assert.equal(t.agent.name, 'claude-code');
  assert.equal(t.agent.version, '2.1.0');
  assert.equal(t.final_metrics.total_cost_usd, 0.12);
  assert.ok(t.steps.some((s) => s.reasoning_content === 'Plan it.'));
  assert.ok(t.steps.some((s) => s.observation?.results[0].content === 'file text'));
  assert.deepEqual(atifProblems(t), []);
});

test('writeAtif writes trajectory.json beside stream.jsonl and readAtif reads it back; a run without a stream gets none', () => {
  const root = tmp();
  const dir = kiroDir(root);
  assert.equal(writeAtif(dir), path.join(dir, ATIF_FILE));
  const back = readAtif(path.join(dir, ATIF_FILE));
  assert.equal(back.steps[0].message, 'Implement the spec.');
  const bare = path.join(root, 'bare');
  write(path.join(bare, 'result.json'), '{}');
  assert.equal(writeAtif(bare), null);
  assert.ok(!fs.existsSync(path.join(bare, ATIF_FILE)));
});

test('readAtif refuses a file that breaks the ATIF rules, naming the rule', () => {
  const root = tmp();
  const bad = (t) => { const f = path.join(root, `${Math.random()}.json`); fs.writeFileSync(f, JSON.stringify(t)); return () => readAtif(f); };
  const base = { schema_version: ATIF_VERSION, agent: { name: 'a', version: '1' }, steps: [{ step_id: 1, source: 'user', message: 'p' }] };
  assert.throws(bad({ ...base, steps: [{ step_id: 2, source: 'user', message: 'p' }] }), /step_id/);
  assert.throws(bad({ ...base, steps: [{ step_id: 1, source: 'user', message: 'p', reasoning_content: 'r' }] }), /only on agent steps/);
  assert.throws(bad({ ...base, steps: [{ step_id: 1, source: 'agent', message: '', observation: { results: [{ source_call_id: 'x', content: 'c' }] } }] }), /source_call_id x/);
  assert.throws(bad({ ...base, agent: { name: 'a' } }), /agent\.version/);
  assert.throws(bad({ ...base, schema_version: 'ATIF-v9' }), /schema_version/);
});

test('bench trace --format atif prints the same trajectory', () => {
  const dir = kiroDir(tmp());
  const r = spawnSync(process.execPath, [BENCH_JS, 'trace', '--run', path.join(dir, '..', '..', '..'), '--arm', 'arm', '--task', 't1', '--rep', '1', '--format', 'atif'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), toAtif(buildTrace(dir), JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'))));
});

test('the pinned Harbor Trajectory model accepts both files (skipped without the Harbor venv)', { skip: !fs.existsSync(HARBOR_PYTHON) && `no ${HARBOR_PYTHON}` }, () => {
  const root = tmp();
  for (const make of [kiroDir, claudeDir]) {
    const dir = make(path.join(root, make.name));
    const file = writeAtif(dir);
    const r = spawnSync(HARBOR_PYTHON, ['-c', 'import json,sys\nfrom harbor.models.trajectories import Trajectory\nt=Trajectory.model_validate(json.load(open(sys.argv[1])))\nprint(len(t.steps))', file], { encoding: 'utf8', env: { ...process.env, HARBOR_TELEMETRY: 'off' }, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(Number(r.stdout.trim()), readAtif(file).steps.length);
  }
});
