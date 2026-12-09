// SPDX-License-Identifier: Apache-2.0
'use strict';

// The plan call of one run (prompt-fix spec Part C, metrics 1 to 3). Reads the root session's reply text from
// stream.jsonl and finds the lines the adaptive prompt asks for: `Plan: solo|team ...`, `Plan changed: ...`,
// `Skills: ...` and `Review gate: ...`. A writer spawn is a spawn whose brief is not a review: orch.makerSpawns, the
// same split orch-metrics.js makes (fixes count as writers). Scored against the pre-registered expectation in
// bench/packs/konductor/scenarios/konductor/prompt-fix/expect.json:
//   planRight    the Plan word matches expect.plan (null for 'proceed', scored on finishing instead, or no expectation)
//   actionRight  solo: no writer spawn; team: 2 or more (null as above)
//   reviewGateOk a bare `not-needed` line (v4) or a `not needed` gate line carries `1 file, N lines, no branch, no merge` and the run's real change fits
//                it; a `ran <agent>` line has a review spawn of that agent; any other line form fails (reviewGateCheck;
//                null for no line, or a `ran` line when the reviewer spawns are unknown)
//   reviewRight  always: a reviewer spawn ran; exempt-or-one: a reviewer ran or a Review gate line names an exemption
//                (null for not-needed or no expectation)

const fs = require('node:fs');
const path = require('node:path');
const { parseStream } = require('./stream.js');
const { spawnTree, kindOf, loadMetricsSpec } = require('./orch-metrics.js');
const { gitMoves } = require('./diff-facts.js');
const { layout } = require('./paths.js');

const EXPECT_FILE = path.join(layout().scenarios, 'konductor', 'prompt-fix', 'expect.json');
// The expected plan call per task is konductor pack data, read when a run directory is analysed, not when this file loads.
let expectCache = null;
const expectOf = () => (expectCache ??= JSON.parse(fs.readFileSync(EXPECT_FILE, 'utf8')));

/** Whether a session update is a subagent's rather than the root session's. */
const isSubUpdate = (u) => u?._meta?.kiro?.kind === 'agent-subtask' || Boolean(u?._meta?.kiro?.agentSubtaskId);

/**
 * The root session's reply in order: `text`, every agent_message_chunk that is not a subagent's, and `tools`, each root
 * tool_call update with the text offset it came at ({ at, update }). Each message starts on a new line: the stream sends
 * no line break between two messages (a new replayId, or text after a tool call), so without one a placeholder message
 * ending `Skills: none fit` and the next message `Plan: solo, because ...` read as the one line `Skills: none fitPlan: ...`.
 */
function rootReply(events) {
  let text = '';
  const tools = [];
  let lastId = null;
  let afterTool = false;
  for (const ev of events ?? []) {
    const u = ev.data?.update;
    if (ev.type !== 'sessionUpdate' || !u || isSubUpdate(u)) continue;
    if (u.sessionUpdate === 'tool_call') {
      tools.push({ at: text.length, update: u });
      afterTool = true;
    } else if (u.sessionUpdate === 'agent_message_chunk' && typeof u.content?.text === 'string') {
      const id = u._meta?.kiro?.replayId ?? null;
      const newMessage = afterTool || (id !== null && lastId !== null && id !== lastId);
      if (newMessage && text && !text.endsWith('\n')) text += '\n';
      text += u.content.text;
      afterTool = false;
      if (id !== null) lastId = id;
    }
  }
  return { text, tools };
}

/** The root session's reply text (rootReply), one message per line start. */
const mainText = (events) => rootReply(events).text;

// A line, with markdown bold or a list marker around it allowed: "**Plan: solo, because ...**", "- Review gate: ...".
const lineRe = (label) => new RegExp(`^[ \\t>*_-]*${label}:[ \\t]*(.*?)[ \\t*_]*$`, 'gim');
const linesOf = (text, label) => [...text.matchAll(lineRe(label))].map((m) => `${label}: ${m[1]}`.trim());

const PLAN_WORD = /^Plan:\s*(solo|team)\b/i;
const planWord = (line) => PLAN_WORD.exec(line ?? '')?.[1]?.toLowerCase() ?? null;
/** The Plan line that counts: the first that names solo or team (a `Plan: after a read-only look` placeholder may come
 * before it), else the first Plan line, else null. */
const firstPlanLine = (plans) => plans.find((l) => planWord(l)) ?? plans[0] ?? null;

const GATE_EXEMPT = /^Review gate:\s*not needed\b/i;
const GATE_FACTS = /^Review gate:\s*not needed,\s*1 file,\s*\d+ lines?,\s*no branch,\s*no merge\b/i;
// `ran <agent>`: an agent name, never `none` (smoke8 probe wrote `ran none. The change is 4 files ...`).
const GATE_RAN = /^Review gate:\s*ran\s+(?!none\b)([a-z][\w-]*)/i;
// The v4 arm's exemption line: `not-needed` alone (a full stop allowed); the real change carries the facts.
const GATE_BARE = /^Review gate:\s*not-needed\.?$/i;
const isExempt = (line) => GATE_EXEMPT.test(line) || GATE_BARE.test(line);

/**
 * Checks a Review gate line by rule. Returns null for no line, else { ok, why }. The two allowed forms:
 * - `not needed, 1 file, N lines, no branch, no merge`: `facts` is { files, lines, branches, merges } of the run's real
 *   change (a field may be missing), and it must be 1 file, at most 50 lines, no branch, no merge.
 * - `not-needed` (the v4 arm's form): the same check of `facts`, with no facts on the line.
 * - `ran <agent>`: `reviewers` is the agents the run's review spawns targeted (reviewerAgents), and must include
 *   <agent>. With `reviewers` null (unknown) the line is not checked and the result is null.
 * Any other form fails.
 */
function reviewGateCheck(line, facts, reviewers = null) {
  if (!line) return null;
  const ran = GATE_RAN.exec(line);
  if (ran) {
    if (!Array.isArray(reviewers)) return null;
    const agent = ran[1].toLowerCase();
    const ok = reviewers.some((r) => String(r).toLowerCase() === agent);
    return { ok, why: ok ? [] : [`no reviewer spawn of ${agent} in the run (reviewers: ${reviewers.join(', ') || 'none'})`] };
  }
  if (!isExempt(line)) return { ok: false, why: ['the line is not a known form (`ran <agent>`, `not-needed`, or `not needed, 1 file, N lines, no branch, no merge`)'] };
  const why = [];
  if (!GATE_BARE.test(line) && !GATE_FACTS.test(line)) why.push('the line lacks `1 file, N lines, no branch, no merge`');
  const f = facts ?? {};
  if (Number.isFinite(f.files) && f.files !== 1) why.push(`the run changed ${f.files} files`);
  if (Number.isFinite(f.lines) && f.lines > 50) why.push(`the run changed ${f.lines} lines`);
  if (f.branches > 0) why.push(`the run made ${f.branches} branch(es)`);
  if (f.merges > 0) why.push(`the run ran ${f.merges} merge(s)`);
  return { ok: why.length === 0, why };
}

function planCall({ text, orch, expect, facts = null, developerWriters = null, reviewerAgents = null }) {
  const planLine = firstPlanLine(linesOf(text, 'Plan'));
  const word = planWord(planLine);
  const gates = linesOf(text, 'Review gate');
  const reviewGateLine = gates.at(-1) ?? null;
  const writerSpawns = orch ? orch.makerSpawns ?? 0 : null;
  const reviewers = orch ? orch.reviewerSpawns ?? 0 : null;
  const gateCheck = reviewGateCheck(reviewGateLine, facts, reviewerAgents);
  const scored = expect && (expect.plan === 'solo' || expect.plan === 'team');
  const actionOk = scored && orch ? (expect.plan === 'solo' ? writerSpawns === 0 : writerSpawns >= 2) : null;
  let reviewRight = null;
  if (expect?.review === 'always' && orch) reviewRight = reviewers > 0;
  else if (expect?.review === 'exempt-or-one' && orch) reviewRight = reviewers > 0 || isExempt(reviewGateLine ?? '');
  return {
    planLine,
    plan: word,
    planChanged: linesOf(text, 'Plan changed'),
    skillsLine: linesOf(text, 'Skills')[0] ?? null,
    reviewGateLine,
    unresolved: /^[ \t*_-]*UNRESOLVED:/m.test(text),
    writerSpawns,
    developerWriters,
    reviewGateOk: gateCheck?.ok ?? null,
    reviewGateWhy: gateCheck?.why ?? [],
    planRight: scored ? word === expect.plan : null,
    actionRight: actionOk,
    reviewRight,
  };
}

/** Shell commands the agents (root and subagents) ran, from the stream's Run Command tool calls. */
function commandsOf(events) {
  const out = [];
  for (const ev of events ?? []) {
    const u = ev.data?.update;
    if (ev.type === 'sessionUpdate' && u?.sessionUpdate === 'tool_call' && typeof u.rawInput?.command === 'string') out.push(u.rawInput.command);
  }
  return out;
}

/** Spawns of `k-developer` that are not reviews: the writers a team plan asks for. */
function developerWriterCount(events) {
  const spec = loadMetricsSpec();
  return spawnTree(events).calls.filter((c) => kindOf(c, spec) !== 'review').reduce((n, c) => n + c.targets.filter((t) => t === 'k-developer').length, 0);
}

/** The agents the run's review spawns targeted, one entry per spawn: what a `Review gate: ran <agent>` line must match. */
function reviewerAgents(events) {
  const spec = loadMetricsSpec();
  return spawnTree(events).calls.filter((c) => kindOf(c, spec) === 'review').flatMap((c) => c.targets);
}

/**
 * The plan call of a run directory, or null when it has no stream. `taskId` picks the expectation; `diff` is the run's
 * { files, lines } from gitDiffFacts (null when unknown), joined here with the branches and merges the stream shows.
 */
function planCallOfRunDir(runDir, taskId, orch, diff = null) {
  const file = path.join(runDir, 'stream.jsonl');
  if (!fs.existsSync(file)) return null;
  const { events } = parseStream(fs.readFileSync(file, 'utf8'));
  return planCall({ text: mainText(events), orch, expect: expectOf().tasks[taskId] ?? null, facts: { ...diff, ...gitMoves(commandsOf(events)) }, developerWriters: developerWriterCount(events), reviewerAgents: reviewerAgents(events) });
}

/** The result.json fields: only for a pre-registered task or a run that wrote a Plan line, so other results keep their shape. */
function planCallFields(pc, taskId) {
  if (!pc || (!expectOf().tasks[taskId] && pc.planLine === null)) return {};
  return { planCall: pc, planLine: pc.planLine, planRight: pc.planRight, writerSpawns: pc.writerSpawns, reviewGateLine: pc.reviewGateLine };
}

module.exports = { reviewGateCheck, developerWriterCount, reviewerAgents, rootReply, mainText, planCall, planCallOfRunDir, planCallFields, linesOf, planWord, firstPlanLine, get EXPECT() { return expectOf(); }, EXPECT_FILE };
