// SPDX-License-Identifier: Apache-2.0
'use strict';

// Review (maker-checker) cost: how much of a run's credits, time, tool calls and text went to review spawns.
// Fixture run directories only, no model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write, makeBench, makeRun } = require('./helpers.js');
const { loadRun } = require('../../report/load.js');
const rc = require('../../report/reviewcost.js');

const upd = (sid, u) => ({ type: 'sessionUpdate', data: { sessionId: sid, update: u } });
const kiro = (kind, subtask) => ({ kiro: { kind, ...(subtask ? { agentSubtaskId: subtask } : {}) } });
const spawn = (id, subtask, task) => upd('root', { sessionUpdate: 'tool_call', toolCallId: id, title: 'Sub-agent: k-developer', rawInput: { name: 'k-developer', prompt: `TASK: ${task}` }, _meta: kiro('agent-subtask', subtask) });
const said = (subtask, text) => upd('root', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, _meta: kiro('agent-message', subtask) });
const call = (id, subtask) => upd('root', { sessionUpdate: 'tool_call', toolCallId: id, rawInput: {}, _meta: kiro('tool', subtask) });
const done = (id, subtask, text) => upd('root', { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', rawOutput: text, _meta: kiro('agent-subtask', subtask) });
// The turn's spend appears twice in a kiro-cli 3.x stream: once as a metadata event, once as a turn_completion summary.
const spend = (usage, requests) => [
  { type: 'metadata', data: { sessionId: 'root', meteringUsage: [{ value: usage, unit: 'credit' }] } },
  upd('root', { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'turn_completion', executionId: 'e1', requestIds: requests, promptTurnSummaries: [{ unit: 'credit', usage }] } } }),
];

// One konductor run: a review child (10 s, 2 calls, 40 chars of text) and a maker child (30 s, 1 call, 120 chars), the root with 1 call and 40 chars.
function konductorRun() {
  return [
    said(null, 'x'.repeat(40)), call('r1', null),
    spawn('c1', 'sub-review', 'Review the fix'), said('sub-review', 'y'.repeat(40)), call('r2', 'sub-review'), call('r3', 'sub-review'),
    done('c1', 'sub-review', 'Verdict: PASS'),
    spawn('c2', 'sub-make', 'Write the fix'), said('sub-make', 'z'.repeat(120)), call('r4', 'sub-make'),
    done('c2', 'sub-make', 'written'),
    ...spend(10, ['a', 'b', 'c', 'd']),
  ];
}

const subFile = (dir, id, fromMs, toMs) => write(path.join(dir, 'session', 'sess_1', 'sub-executions', `${id}.jsonl`), [fromMs, toMs].map((t) => JSON.stringify({ timestamp: new Date(t).toISOString(), payload: { type: 'tool_call' } })).join('\n') + '\n');

function setup() {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  const runDir = makeRun(path.join(root, 'run'), bench, [
    { arm: 'plain', task: 't1', rep: 1, credits: 4, turnDurationMs: 50000, toolCalls: 3 },
    { arm: 'kon', task: 't1', rep: 1, credits: 20, turnDurationMs: 100000, toolCalls: 4, skillsLoaded: [{ name: 'verification', count: 1 }, { name: 'code-review', count: 2 }, { name: 'delegation-protocol', count: 1 }] },
  ]);
  const dir = path.join(runDir, 'kon', 't1', '1');
  write(path.join(dir, 'stream.jsonl'), konductorRun().map((e) => JSON.stringify(e)).join('\n') + '\n');
  subFile(dir, 'sub-review', 0, 10000);
  subFile(dir, 'sub-make', 10000, 40000);
  write(path.join(runDir, 'plain', 't1', '1', 'stream.jsonl'), [...[call('p1', null), call('p2', null), call('p3', null)], ...spend(2, ['a', 'b'])].map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { root, run: loadRun(runDir), done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('a run row splits time, calls and text between the review child and the rest, and notes the stream reports spend twice', () => {
  const s = setup();
  try {
    const e = s.run.runs.find((r) => r.armId === 'kon');
    const row = rc.runRow(e, { class: 'hard' });
    assert.equal(row.credits, 10, 'the stream spend, counted once, not the recorded 20');
    assert.equal(row.recordedCredits, 20);
    assert.equal(row.streamCredits, 10, 'the spend of the turn, counted once');
    assert.equal(row.requests, 4);
    assert.equal(row.reviewSpawns, 1);
    assert.equal(row.reviewRounds, 1);
    assert.equal(row.reviewMs, 10000);
    assert.equal(row.turnMs, 100000);
    assert.equal(row.reviewCalls, 2);
    assert.equal(row.allCalls, 4);
    assert.equal(row.reviewChars, 40);
    assert.equal(row.allChars, 200);
    assert.equal(row.reviewSkillLoads, 3, 'verification once and code-review twice; delegation-protocol is not a review skill');
    assert.equal(row.class, 'hard');
  } finally { s.done(); }
});

test('a run with no spawn has no review share and no tokens are claimed', () => {
  const s = setup();
  try {
    const row = rc.runRow(s.run.runs.find((r) => r.armId === 'plain'), { class: 'hard' });
    assert.equal(row.reviewSpawns, 0);
    assert.equal(row.reviewMs, 0);
    assert.equal(row.reviewCalls, 0);
    assert.equal(row.tokens, false);
  } finally { s.done(); }
});

test('the table per arm sums credits and estimates the review credits three ways', () => {
  const s = setup();
  try {
    const rows = s.run.runs.map((e) => rc.runRow(e, { class: 'hard' }));
    const t = rc.summarize(rows, (r) => r.class);
    const kon = t.arms.kon.hard;
    assert.equal(kon.runs, 1);
    assert.equal(kon.credits, 10);
    assert.equal(kon.byTime, 1, '10 credits x 10 s of 100 s');
    assert.equal(kon.byCalls, 5, '10 credits x 2 of 4 calls');
    assert.equal(kon.byText, 2, '10 credits x 40 of 200 characters');
    assert.equal(kon.reviewRoundsPerRun, 1);
    assert.equal(t.arms.plain.hard.byTime, 0);
    assert.equal(t.arms.plain.hard.credits, 2);
  } finally { s.done(); }
});

test('the markdown names the three estimates, the double count and what is not recorded', () => {
  const s = setup();
  try {
    const rows = s.run.runs.map((e) => rc.runRow(e, { class: 'hard' }));
    const md = rc.markdown({ overall: rc.summarize(rows, () => 'all'), byClass: rc.summarize(rows, (r) => r.class), rows });
    assert.match(md, /Review \(maker-checker\) cost/);
    assert.match(md, /\| kon \| all \| 1 \| 10\.0 \| 1\.0 \| 5\.0 \| 2\.0 \|/);
    assert.match(md, /Not recorded/);
    assert.match(md, /input and output tokens/i);
    assert.match(md, /twice/);
  } finally { s.done(); }
});

test('studyRows finds every run directory under a study root and labels step and batch from the path', () => {
  const s = setup();
  try {
    const study = path.join(s.root, 'study');
    const runDir = path.join(s.root, 'run');
    const target = path.join(study, 'rerun', 'lite', 't1', 't1-x', 'kon', 'r1');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(runDir, target);
    write(path.join(target, 'summary.json'), '{}');
    const rows = rc.studyRows(study, { loadRun, classOf: () => 'hard' });
    assert.deepEqual(rows.map((r) => [r.arm, r.step, r.batch, r.class]).sort(), [['kon', 'lite', 't1', 'hard'], ['plain', 'lite', 't1', 'hard']]);
  } finally { s.done(); }
});
