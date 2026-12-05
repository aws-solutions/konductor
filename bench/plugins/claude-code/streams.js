// SPDX-License-Identifier: Apache-2.0
'use strict';

// The Claude Code stream readers (harness/streams.js, FW-17). The stream is `claude -p --output-format stream-json`.
// Claude Code arms take no --stop-on, so there is no stopEvent. trace.js is required at call time.

const parse = require('./parse.js');

// File-writing tools; a Bash call that writes a workspace file counts too (shell-writes.js, D-372).
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const { shellWrites } = require('../../sdk').shellWrites;
const SKILL_FILE = /(?:^|\/)([^/]+)\/SKILL\.md$/;

/** One event for load-check.js loadOrderOf: the Skill tool, a SKILL.md read, a subagent tool, a file write, a failed result. */
function loadOrderEvent(ev, at, { add, fail, write }) {
  const blocks = Array.isArray(ev?.message?.content) ? ev.message.content : [];
  for (const b of blocks) {
    if (ev.type === 'assistant' && b?.type === 'tool_use') {
      if (b.name === 'Skill') add(b.id, b.input?.skill ?? b.input?.name, 'skill', at);
      else if (b.name === 'Read' && SKILL_FILE.test(String(b.input?.file_path ?? ''))) add(b.id, SKILL_FILE.exec(b.input.file_path)[1], 'skill', at);
      else if (parse.SUBAGENT_TOOLS.has(b.name)) add(b.id, b.input?.subagent_type, 'agent', at);
      else if (WRITE_TOOLS.has(b.name) || (b.name === 'Bash' && shellWrites(b.input?.command).length)) write(at);
    } else if (ev.type === 'user' && b?.type === 'tool_result' && b.is_error) fail(b.tool_use_id);
  }
}

/**
 * The CLAUDE_SKILL_FIELDS of a Claude Code run. skillsPreloaded lists the frontmatter skills of every sub-agent the run
 * spawned, with the number of spawns that had each in context; skillBytesPreloaded sums the bytes once per spawn.
 * Both are null when the arm's startup record is missing. Loads are split by the session that made them, and a Skill
 * call answered without its body message is counted in skillLoadsNoBody.
 */
function skillExtras(events, startup) {
  const calls = parse.skillCalls(events);
  const loaded = calls.filter((c) => c.status === 'ok' && c.input?.name);
  const byScope = { main: 0, child: 0 };
  for (const c of loaded) byScope[c.scope === 'child' ? 'child' : 'main']++;
  let skillsPreloaded = null;
  let skillBytesPreloaded = null;
  if (startup?.preloads) {
    const byName = new Map();
    skillBytesPreloaded = 0;
    for (const agent of parse.spawnedAgents(events)) {
      for (const s of startup.preloads[agent] ?? []) {
        const cur = byName.get(s.name) ?? { name: s.name, agents: [], spawns: 0, bytes: s.bytes };
        if (!cur.agents.includes(agent)) cur.agents.push(agent);
        cur.spawns++;
        skillBytesPreloaded += s.bytes ?? 0;
        byName.set(s.name, cur);
      }
    }
    skillsPreloaded = [...byName.values()];
  }
  return {
    skillsPreloaded, skillBytesPreloaded, skillLoadsByScope: byScope,
    skillLoadsNoBody: loaded.filter((c) => c.via === 'skill-tool' && !c.bodySeen).length,
    skillReferenceReads: parse.skillReferenceReads(events).filter((r) => r.ok).length,
  };
}

const blank = (t) => typeof t !== 'string' || !t.trim();

module.exports = {
  // The last result line's text, else (also when that text is blank) the last assistant text of the main session.
  finalText(events) {
    const a = parse.aggregateEvents(events);
    if (!blank(a.finalText)) return a.finalText;
    return blank(a.lastText) ? a.finalText ?? a.lastText : a.lastText;
  },
  timeline: (events) => require('../../sdk').trace.claudeTimeline(events, { subagentTools: parse.SUBAGENT_TOOLS }),
  // The tool names that start a sub-agent (trace, introspect scopes and the plant trace read them).
  subagentTools: parse.SUBAGENT_TOOLS,
  // The Skill tool calls, with their text answers (skills.js extractSkills, `skillAnswer: 'text'`).
  skillCalls: parse.skillCalls,
  skillAnswer: 'text',
  loadOrderEvent,
  // The Claude Code result fields (skills.js captureSkills), and no reachability filter: the Skill tool offers every
  // installed skill (skills.js targetOutcome).
  skillExtras,
  skillReachable: () => null,
  /** The first capability call of a run: the Skill tool or a subagent tool. { kind: 'skill'|'subagent'|'none', name }. */
  firstDecision(events) {
    for (const ev of events ?? []) {
      for (const b of ev?.type === 'assistant' && Array.isArray(ev.message?.content) ? ev.message.content : []) {
        if (b?.type !== 'tool_use') continue;
        if (b.name === 'Skill') return { kind: 'skill', name: b.input?.skill ?? b.input?.name ?? null };
        if (parse.SUBAGENT_TOOLS.has(b.name)) return { kind: 'subagent', name: b.input?.subagent_type ?? null };
      }
    }
    return { kind: 'none', name: null };
  },
};
