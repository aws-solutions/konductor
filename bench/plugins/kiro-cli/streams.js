// SPDX-License-Identifier: Apache-2.0
'use strict';

// The kiro-cli stream readers (harness/streams.js, FW-17). The stream is kiro-cli's ACP updates (`sessionUpdate`
// events and a closing `runFinished`). trace.js is required at call time: it loads modules that load the harnesses.

const { aggregateStream, SUBAGENT_TOOL, toolNameOf, skillsCallOf, mcpInputOf, isV3Call, skillResourceCallOf, skillActivationOf, skillFileReadOf, subagentTargets } = require('../../sdk').stream;

const hasInput = (input) => input && typeof input === 'object' && Object.keys(input).length > 0;

/**
 * A capability call's kind for the stop watch: a subagent call is 'delegate', a skills-server get_skill 'load', any
 * other skills-server call 'search'. A skills call the v3 engine refused before the tool was loaded (deferred) is none.
 */
function capabilityOf(u) {
  if (toolNameOf(u) === SUBAGENT_TOOL) return { capability: 'delegate', detail: SUBAGENT_TOOL };
  const sc = skillsCallOf(u);
  if (!sc || sc.deferred) return { capability: null, detail: null };
  return { capability: sc.tool === 'get_skill' ? 'load' : 'search', detail: sc.tool };
}

/** One kiro-cli event as a stop-watch event (stop-watch.js): end, call, update, or null. */
function stopEvent(ev) {
  if (ev?.type === 'runFinished') return { kind: 'end' };
  const u = ev?.type === 'sessionUpdate' ? ev.data?.update : null;
  if (!u) return null;
  if (u.sessionUpdate === 'tool_call_update') {
    return { kind: 'update', id: u.toolCallId, input: hasInput(u.rawInput) ? mcpInputOf(u.rawInput) : null, done: u.rawOutput !== undefined || u.status === 'completed' || u.status === 'failed' };
  }
  if (u.sessionUpdate !== 'tool_call') return null;
  const { capability, detail } = capabilityOf(u);
  return {
    kind: 'call', id: u.toolCallId, capability, detail,
    input: u.rawInput && typeof u.rawInput === 'object' ? { ...mcpInputOf(u.rawInput) } : {},
    // A repeated tool_call carries more of the input; the watch merges it into the capability call.
    moreInput: hasInput(u.rawInput) ? mcpInputOf(u.rawInput) : null,
    done: capability === 'delegate',
  };
}

// File-writing tools (load-check.js); a shell call that writes a workspace file counts too (shell-writes.js, D-372).
const WRITE_TOOLS = new Set(['fs_write', 'str_replace', 'fs_append', 'write']);
const { shellWrites } = require('../../sdk').shellWrites;

/**
 * One event for load-check.js loadOrderOf: a skill file read, a v3 load_resource or SOP activation, a get_skill, a
 * subagent call, a file write, a failed update. v2 may name a get_skill target only in an update.
 */
function loadOrderEvent(ev, at, { add, fail, write, calls }) {
  const u = ev?.type === 'sessionUpdate' ? ev.data?.update : null;
  if (!u) return;
  if (u.sessionUpdate === 'tool_call_update') {
    if (u.status === 'failed') fail(u.toolCallId);
    const pending = (calls.get(u.toolCallId) ?? []).find((c) => c.name === '(get_skill)');
    const n = mcpInputOf(u.rawInput ?? {})?.name;
    if (pending && typeof n === 'string' && n.trim()) pending.name = n.trim();
    return;
  }
  if (u.sessionUpdate !== 'tool_call' || (u.toolCallId && calls.has(u.toolCallId))) return;
  const tool = toolNameOf(u);
  const named = skillFileReadOf(u) ?? skillResourceCallOf(u) ?? skillActivationOf(u);
  if (named) { add(u.toolCallId, named.name, /sop-md$/.test(named.via ?? '') ? 'sop' : 'skill', at); return; }
  const sc = skillsCallOf(u);
  if (sc?.tool === 'get_skill') { const n = mcpInputOf(u.rawInput ?? {})?.name; add(u.toolCallId, typeof n === 'string' && n.trim() ? n.trim() : '(get_skill)', 'skill', at); return; }
  if (tool === SUBAGENT_TOOL) { for (const t of subagentTargets(u.rawInput ?? {}, { nameIsAgent: isV3Call(u) })) if (t !== '(unnamed)') add(u.toolCallId, t, 'agent', at); return; }
  if (WRITE_TOOLS.has(tool) || (tool === 'execute_bash' && shellWrites(mcpInputOf(u.rawInput ?? {})?.command).length)) write(at);
}

// shortcut: the skills-server readers stay in runner/lib/skills.js (kiroCalls, kiroFirstDecision) because they share
// its helpers with the answer parsing; move them here with those helpers when skills.js is split.
const skills = () => require('../../sdk').skills;

/**
 * The agent's last message: the text chunks after its last tool event, from the session that wrote the last chunk (a
 * sub-agent's chunks, if the stream has them, are not the agent's). Null when the stream has no text chunk, so the caller
 * falls back to the final text; an empty string when the run ended on a tool call.
 */
function lastMessage(events) {
  const chunks = [];
  const owner = (ev) => ev.data?.sessionId ?? null;
  for (const ev of events) {
    const u = ev?.type === 'sessionUpdate' ? ev.data?.update : null;
    if (!u) continue;
    if (u.sessionUpdate === 'agent_message_chunk') chunks.push({ session: owner(ev), text: u.content?.text ?? '' });
    else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') chunks.push({ session: owner(ev), tool: true });
  }
  if (!chunks.some((c) => !c.tool)) return null;
  const lastText = [...chunks].reverse().find((c) => !c.tool);
  const mine = chunks.filter((c) => c.session === lastText.session);
  let from = mine.length;
  while (from > 0 && !mine[from - 1].tool) from--;
  const tail = mine.slice(from).map((c) => c.text).join('');
  return mine[mine.length - 1].tool ? '' : tail;
}

module.exports = {
  lastMessage,
  finalText: (events) => aggregateStream(events).finalText,
  timeline: (events) => require('../../sdk').trace.kiroTimeline(events),
  stopEvent,
  // Skills-server calls with their raw answers (skills.js extractSkills, `skillAnswer: 'server'`).
  skillCalls: (events) => skills().kiroCalls(events),
  skillAnswer: 'server',
  loadOrderEvent,
  firstDecision: (events) => skills().kiroFirstDecision(events),
};
