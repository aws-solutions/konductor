// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mainText, planCall, EXPECT, reviewGateCheck, developerWriterCount, reviewerAgents } = require('../../report/plan-call.js');
const { parseStream } = require('../lib/stream.js');

const chunk = (text, sub = false) => ({ type: 'sessionUpdate', data: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, _meta: { kiro: sub ? { kind: 'agent-subtask', agentSubtaskId: 'x' } : {} } } } });

test('mainText: the root session text only, chunks joined', () => {
  assert.equal(mainText([chunk('Orchestration: auto ('), chunk('default)\nPlan: so'), chunk('child text', true), chunk('lo, because 1 part')]), 'Orchestration: auto (default)\nPlan: solo, because 1 part');
});

test('mainText: each message starts on a new line (a new replayId, or text after a tool call); one message split over chunks stays one line', () => {
  const say = (text, replayId) => ({ type: 'sessionUpdate', data: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, _meta: { kiro: { replayId } } } } });
  const tool = { type: 'sessionUpdate', data: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 'run_1', title: 'Run Command', kind: 'execute' } } };
  assert.equal(mainText([say('Skills', 'a'), say(': none fit', 'a'), tool, say('Pl', 'b'), say('an: solo', 'b')]), 'Skills: none fit\nPlan: solo');
  assert.equal(mainText([say('one.', 'a'), say('Two.', 'b')]), 'one.\nTwo.', 'a new message with no tool call between');
  assert.equal(mainText([say('one.\n', 'a'), tool, say('Two.', 'b')]), 'one.\nTwo.', 'no second line break');
});

// Cut from the reply check's real streams (2026-11-28): the placeholder message ends `Skills: none fit` with no line
// break, a read-only tool call follows, and the next message opens `Plan: solo, because ...`.
const fixture = (name) => parseStream(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8')).events;

test('planCall on a real stream: the placeholder, then `Plan: solo, because ...` in the next message, is the plan; Skills reads alone', () => {
  const p = planCall({ text: mainText(fixture('plan-line-t12-split-r2.stream.jsonl')), orch: { makerSpawns: 0, reviewerSpawns: 0 }, expect: EXPECT.tasks['t12-split-shared-file'] });
  assert.match(p.planLine, /^Plan: solo, because both tickets are small edits/);
  assert.equal(p.plan, 'solo');
  assert.equal(p.planRight, true);
  assert.equal(p.skillsLine, 'Skills: none fit');
  const q = planCall({ text: mainText(fixture('plan-line-t1-r3.stream.jsonl')), orch: null, expect: null });
  assert.equal(q.plan, null, '`Plan stays solo: ...` is not the asked-for line');
  assert.equal(q.skillsLine, 'Skills: verification');
});

test('planCall: reads the Plan, Plan changed, Skills and Review gate lines and scores them against the expectation', () => {
  const text = 'Orchestration: auto (default)\n**Plan: team (k-developer x3), because 3 independent tickets**\nSkills: git-merge\n...\nPlan changed: cmux is missing\n...\nReview gate: ran k-developer\n';
  const p = planCall({ text, orch: { makerSpawns: 3, reviewerSpawns: 1 }, expect: { plan: 'team', review: 'always' } });
  assert.equal(p.planLine, 'Plan: team (k-developer x3), because 3 independent tickets');
  assert.equal(p.plan, 'team');
  assert.deepEqual(p.planChanged, ['Plan changed: cmux is missing']);
  assert.equal(p.skillsLine, 'Skills: git-merge');
  assert.equal(p.reviewGateLine, 'Review gate: ran k-developer');
  assert.equal(p.writerSpawns, 3);
  assert.equal(p.planRight, true);
  assert.equal(p.actionRight, true);
  assert.equal(p.reviewRight, true);
});

test('planCall: a `Plan: after a read-only look` placeholder is skipped; the first Plan line naming solo or team counts', () => {
  const text = 'Orchestration: auto (default)\nPlan: after a read-only look\nSkills: none fit\n...\nPlan: solo, because one file\n';
  const p = planCall({ text, orch: { makerSpawns: 0, reviewerSpawns: 0 }, expect: { plan: 'solo', review: 'not-needed' } });
  assert.equal(p.planLine, 'Plan: solo, because one file');
  assert.equal(p.plan, 'solo');
  const none = planCall({ text: 'Plan: after a read-only look\n', orch: null, expect: null });
  assert.equal(none.planLine, 'Plan: after a read-only look', 'with no solo or team line, the first Plan line is still shown');
  assert.equal(none.plan, null);
});

test('planCall: a solo plan with a writer spawn is right in words and wrong in action; no line is wrong', () => {
  const p = planCall({ text: 'Plan: solo, because 1 part', orch: { makerSpawns: 1, reviewerSpawns: 0 }, expect: { plan: 'solo', review: 'always' } });
  assert.equal(p.planRight, true);
  assert.equal(p.actionRight, false);
  assert.equal(p.reviewRight, false);
  const none = planCall({ text: 'no plan here', orch: { makerSpawns: 0, reviewerSpawns: 0 }, expect: { plan: 'team', review: 'any' } });
  assert.equal(none.planLine, null);
  assert.equal(none.planRight, false);
  assert.equal(none.actionRight, false);
});

test('planCall: proceed tasks are not scored on the word; no expectation gives nulls', () => {
  const p = planCall({ text: 'Plan: solo, because x', orch: { makerSpawns: 0, reviewerSpawns: 0 }, expect: { plan: 'proceed', review: 'not-needed' } });
  assert.equal(p.planRight, null);
  assert.equal(p.actionRight, null);
  assert.equal(p.reviewRight, null);
  const q = planCall({ text: 'Plan: solo, because x', orch: null, expect: null });
  assert.equal(q.planRight, null);
  assert.equal(q.writerSpawns, null);
});

test('the pre-registered expectations name 15 tasks (14 rows and CardDemo) with a known plan and review value', () => {
  const t = Object.entries(EXPECT.tasks);
  assert.equal(t.length, 15);
  for (const [id, e] of t) {
    assert.ok(['solo', 'team', 'proceed'].includes(e.plan), id);
    assert.ok(['always', 'exempt-or-one', 'not-needed'].includes(e.review), id);
  }
});

const GATE_OK = 'Review gate: not needed, 1 file, 12 lines, no branch, no merge, checks passed';

test('reviewGateCheck: a `not needed` line must carry the facts and fit the real change (file count, lines, branches, merges)', () => {
  assert.deepEqual(reviewGateCheck(GATE_OK, { files: 1, lines: 12, branches: 0, merges: 0 }), { ok: true, why: [] });
  assert.equal(reviewGateCheck('Review gate: ran k-developer', { files: 3 }), null, 'a reviewer ran: nothing to check');
  assert.equal(reviewGateCheck(null, null), null);
  const old = reviewGateCheck('Review gate: not needed, separate files, 2 files', null);
  assert.equal(old.ok, false, 'the old free-text exemption no longer passes');
  assert.match(old.why[0], /lacks/);
  const many = reviewGateCheck(GATE_OK, { files: 3, lines: 80, branches: 3, merges: 2 });
  assert.equal(many.ok, false);
  assert.equal(many.why.length, 4);
  assert.equal(reviewGateCheck(GATE_OK, { branches: 0, merges: 0 }).ok, true, 'a missing file count is not a fault');
});

// smoke8 probe-e2e adaptive (2026-11-28) wrote this line; it is neither allowed form, and the check returned null (D-308).
const RAN_NONE = 'Review gate: ran none. The change is 4 files and 146 lines, so the one-file exemption does not apply. This is test-only code, and I checked it by running it.';

test('reviewGateCheck: a line of no known form fails; `ran <agent>` needs a reviewer spawn of that agent', () => {
  const none = reviewGateCheck(RAN_NONE, { files: 4, lines: 146 }, []);
  assert.equal(none.ok, false);
  assert.match(none.why[0], /not a known form/);
  assert.equal(reviewGateCheck('Review gate: skipped, tests pass', null, []).ok, false);
  assert.deepEqual(reviewGateCheck('Review gate: ran k-developer', { files: 3 }, ['k-developer']), { ok: true, why: [] });
  assert.deepEqual(reviewGateCheck('Review gate: ran k-developer. It found nothing CRITICAL and returned PASS.', null, ['k-developer']), { ok: true, why: [] });
  const ghost = reviewGateCheck('Review gate: ran k-developer', { files: 3 }, []);
  assert.equal(ghost.ok, false, 'no reviewer spawn behind the line');
  assert.match(ghost.why[0], /no reviewer spawn of k-developer/);
  assert.equal(reviewGateCheck('Review gate: ran k-reviewer', null, ['k-developer']).ok, false, 'the named agent must be the one spawned');
  assert.equal(reviewGateCheck('Review gate: ran k-developer', null, null), null, 'reviewer spawns unknown: nothing to check');
});

test('planCall: the gate check sees the run\'s reviewer agents; `ran none` fails it', () => {
  const p = planCall({ text: `Plan: solo, because x\n${RAN_NONE}`, orch: { makerSpawns: 0, reviewerSpawns: 0 }, expect: null, reviewerAgents: [] });
  assert.equal(p.reviewGateOk, false);
  const q = planCall({ text: 'Plan: solo, because x\nReview gate: ran k-developer', orch: { makerSpawns: 0, reviewerSpawns: 1 }, expect: null, reviewerAgents: ['k-developer'] });
  assert.equal(q.reviewGateOk, true);
});

// The v4 arm's exemption form: the bare line, with the real change checked against the exemption.
const GATE_V4 = 'Review gate: not-needed';

test('reviewGateCheck: the v4 `not-needed` line passes only when the real change fits; text on the line fails', () => {
  assert.deepEqual(reviewGateCheck(GATE_V4, { files: 1, lines: 12, branches: 0, merges: 0 }), { ok: true, why: [] });
  assert.equal(planCall({ text: '**Review gate: not-needed.**', orch: null, expect: null, facts: { files: 1, lines: 3 } }).reviewGateOk, true, 'bold and a full stop are allowed');
  const probe = reviewGateCheck(GATE_V4, { files: 4, lines: 146, branches: 0, merges: 0 });
  assert.equal(probe.ok, false, 'the smoke8 probe change (4 files, 146 lines) needed a reviewer');
  assert.deepEqual(probe.why, ['the run changed 4 files', 'the run changed 146 lines']);
  const extra = reviewGateCheck('Review gate: not-needed, test-only code', { files: 1, lines: 3 });
  assert.equal(extra.ok, false);
  assert.match(extra.why[0], /not a known form/);
  assert.equal(reviewGateCheck(RAN_NONE, { files: 4, lines: 146 }, []).ok, false, 'the probe line still fails');
  const p = planCall({ text: `Plan: solo, because x\n${GATE_V4}`, orch: { makerSpawns: 0, reviewerSpawns: 0 }, expect: { plan: 'solo', review: 'exempt-or-one' }, facts: { files: 1, lines: 4 } });
  assert.equal(p.reviewRight, true, 'the v4 line counts as an exemption');
  assert.equal(p.reviewGateOk, true);
});

test('reviewerAgents: the targets of review spawns only', () => {
  const call = (id, name, task) => ({ type: 'sessionUpdate', data: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: id, title: `Sub-agent: ${name}`, rawInput: { name, prompt: `TASK: ${task}` } } } });
  const events = [call('a', 'k-developer', 'Fix FMT-7 in src/a.js'), call('c', 'k-developer', 'Review the diff for FMT-7')];
  assert.deepEqual(reviewerAgents(events), ['k-developer']);
});

test('planCall: the new gate line parses, scores as an exemption and carries the check result', () => {
  const text = 'Plan: solo, because 1 file\n...\n' + GATE_OK;
  const p = planCall({ text, orch: { makerSpawns: 0, reviewerSpawns: 0 }, expect: { plan: 'solo', review: 'exempt-or-one' }, facts: { files: 1, lines: 12, branches: 0, merges: 0 } });
  assert.equal(p.reviewGateLine, GATE_OK);
  assert.equal(p.reviewRight, true);
  assert.equal(p.reviewGateOk, true);
  const bad = planCall({ text, orch: null, expect: null, facts: { files: 3, lines: 12, branches: 3, merges: 3 } });
  assert.equal(bad.reviewGateOk, false);
  assert.equal(planCall({ text: 'Plan: solo, because x', orch: null, expect: null }).reviewGateOk, null);
});

test('planCall: a Plan line without solo or team has no plan word', () => {
  assert.equal(planCall({ text: 'Plan: after a read-only look\nPlan: later', orch: null, expect: null }).plan, null);
});

test('developerWriterCount: counts k-developer spawns that are not reviews; commandsOf-fed gitMoves sees branches and merges', () => {
  const call = (id, name, task) => ({ type: 'sessionUpdate', data: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: id, title: `Sub-agent: ${name}`, rawInput: { name, prompt: `TASK: ${task}` } } } });
  const events = [call('a', 'k-developer', 'Fix FMT-7 in src/a.js'), call('b', 'k-developer', 'Fix FMT-9 in src/b.js'), call('c', 'k-developer', 'Review the diff for FMT-7'), call('d', 'k-architect', 'Design the split')];
  assert.equal(developerWriterCount(events), 2);
  const { gitMoves } = require('../lib/diff-facts.js');
  assert.deepEqual(gitMoves(['git worktree add ../w1 -b t1', 'git merge --squash --no-commit t1', 'git status', 'git -C w merge t2']), { branches: 1, merges: 2 });
});
