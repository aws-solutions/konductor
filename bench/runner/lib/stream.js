// SPDX-License-Identifier: Apache-2.0
'use strict';

// Parser and aggregator for `kiro-cli chat --output-format stream-json` output.

function parseStream(text) {
  const events = [];
  let badLines = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      badLines++;
    }
  }
  return { events, badLines };
}

const SUBAGENT_TOOL = 'subagent';
// Pseudo-tool a subagent uses to hand its result back; neither is work done on the task.
const OVERHEAD_TOOLS = new Set([SUBAGENT_TOOL, 'summary']);
const SKILLS_SERVER = 'konductor-skills';
const SKILL_TOOLS = new Set(['find_skills', 'get_skill']);

// Engine v3 sends no toolName, only a display title. These are the titles whose tool name the engine confirms in the
// turn summary's usedTools; any other title stays unknown.
const V3_TITLE_TOOLS = {
  'Read File': 'read_file',
  'List Directory': 'list_directory',
  'Write File': 'fs_write',
  'Replace in File': 'str_replace',
  'Run Command': 'execute_bash',
  'Grep Search': 'grep_search',
  'Append to File': 'fs_append',
  'Load Resource': 'load_resource',
  'Tool Call': 'tool_call',
  'get_skill': 'get_skill',
  '@konductor-skills/get_skill': 'get_skill',
};
const V3_SUBAGENT_TITLE = /^Sub-agent:/;

// Engine v2 puts the name in update._meta.kiro.toolName and it always wins. Engine v3 is read from the title.
function toolNameOf(update) {
  const named = update?._meta?.kiro?.toolName;
  if (named != null) return named;
  const title = update?.title;
  if (typeof title === 'string') {
    if (V3_SUBAGENT_TITLE.test(title)) return SUBAGENT_TOOL;
    if (Object.hasOwn(V3_TITLE_TOOLS, title)) return V3_TITLE_TOOLS[title];
  }
  // A shell command carries the model's own description as its title.
  return update?.kind === 'execute' ? V3_TITLE_TOOLS['Run Command'] : null;
}

// True for a call that came from engine v3, which names its sub-agent target in rawInput.name.
const isV3Call = (update) => update?._meta?.kiro?.toolName == null;

// Engine v3 titles a call to a loaded MCP tool "@<server>/<tool>". A call made before the tool was loaded is either
// wrapped ("Tool Call" with the tool id in rawInput.tool_id) or titled with the bare tool name; both come back failed.
const MCP_TITLE = /^@([^/\s]+)\/(\S+)$/;
const MCP_TOOL_ID = /^tool::([^:]+)::(\S+)$/;

// { server, tool } of a v3 call to an MCP tool, else null. v2 names the tool itself and is never read here.
function mcpCallOf(update) {
  if (!isV3Call(update) || typeof update?.title !== 'string') return null;
  const t = MCP_TITLE.exec(update.title);
  if (t) return { server: t[1], tool: t[2], deferred: false };
  const id = update.title === 'Tool Call' && typeof update.rawInput?.tool_id === 'string' ? MCP_TOOL_ID.exec(update.rawInput.tool_id) : null;
  return id ? { server: id[1], tool: id[2], deferred: true } : null;
}

const mcpToolNameOf = (update) => mcpCallOf(update)?.tool ?? null;

/**
 * A call to the skills server, from either engine: { tool: 'get_skill'|'find_skills', deferred }, else null.
 * v2 gives the tool and server in _meta.kiro. For v3, `deferred` marks a call made before the tool was loaded:
 * the engine refuses it, so it names a skill at most and never loads one.
 */
function skillsCallOf(update) {
  const kiro = update?._meta?.kiro;
  if (kiro?.toolName != null) return SKILL_TOOLS.has(kiro.toolName) && kiro.mcpServerName === SKILLS_SERVER ? { tool: kiro.toolName, deferred: false } : null;
  const mcp = mcpCallOf(update);
  if (mcp) return mcp.server === SKILLS_SERVER && SKILL_TOOLS.has(mcp.tool) ? { tool: mcp.tool, deferred: mcp.deferred } : null;
  return typeof update?.title === 'string' && SKILL_TOOLS.has(update.title) ? { tool: update.title, deferred: true } : null;
}

// Engine v3's load_resource takes an id. Skills on the konductor server are not resources, so a call with a
// skill::<name> id is a misdirected attempt to load that skill. SOPs are real skill:: resources and load fine.
// A skill::<server>::<tool> id is a misnamed tool schema load, not a skill attempt.
const SKILL_RESOURCE_ID = /^skill::([^:\s]+)$/;

/** { name } of a v3 load_resource call whose id is skill::<name>, else null. v2 has no load_resource. */
function skillResourceCallOf(update) {
  if (!isV3Call(update) || toolNameOf(update) !== 'load_resource') return null;
  const id = typeof update?.rawInput?.id === 'string' ? SKILL_RESOURCE_ID.exec(update.rawInput.id) : null;
  return id ? { name: id[1] } : null;
}

// A v3 call that activates an SOP shows as "Load skill: sop-<name>" (the update that finishes it reads "Loaded skill:"),
// not as load_resource, and carries _meta.kiro.toolId = disclose_context. toolNameOf cannot name it, and it must not:
// tool counts of existing runs stay as they are.
const SOP_ACTIVATION_TITLE = /^Load(?:ed)? skill: (sop-\S+)$/;
const SOP_ACTIVATION_ID = /^skill::(sop-[^:\s]+)$/;

/** { name } of a v3 SOP activation call (event or update), else null. */
function skillActivationOf(update) {
  if (!isV3Call(update) || update?._meta?.kiro?.toolId !== 'disclose_context') return null;
  const t = typeof update.title === 'string' ? SOP_ACTIVATION_TITLE.exec(update.title) : null;
  const id = typeof update.rawInput?.id === 'string' ? SOP_ACTIVATION_ID.exec(update.rawInput.id) : null;
  const name = t?.[1] ?? id?.[1];
  return name ? { name } : null;
}

const SKILL_MD = /(?:^|\/)([^/\s'"]+)\/SKILL\.md$/;
const SHELL_SKILL_READ = /\b(?:cat|head|tail|sed|less|more|bat|awk)\b[^|;&\n]*?([^/\s'"]+)\/SKILL\.md\b/;
// A Kiro CLI SOP is installed as `<name>.sop.md`; a forced SOP load is a read of that file (bench/cap/forced.js).
const SOP_MD = /(?:^|\/)([^/\s'"]+)\.sop\.md$/;
const SHELL_SOP_READ = /\b(?:cat|head|tail|sed|less|more|bat|awk)\b[^|;&\n]*?(?:^|[/\s'"])([^/\s'"]+)\.sop\.md\b/;
const READ_TOOLS = new Set(['read_file', 'fs_read']);
const SHELL_TOOLS = new Set(['execute_bash', 'execute_cmd']);

// ---- shell reads ----

const posix = require('node:path').posix;
// Commands that print a file they are given; ls lists one. For grep, rg, sed and awk the first operand is the pattern or script
// (unless -e or -f gives it). Options that take a value skip it.
const SHELL_READERS = new Set(['cat', 'head', 'tail', 'sed', 'less', 'more', 'bat', 'awk', 'grep', 'egrep', 'rg', 'nl', 'diff', 'wc', 'ls']);
const PATTERN_FIRST = new Set(['grep', 'egrep', 'rg', 'sed', 'awk']);
const VALUE_OPTS = { head: ['-n', '-c'], tail: ['-n', '-c'], grep: ['-A', '-B', '-C', '-m', '-e', '-f'], egrep: ['-A', '-B', '-C', '-m', '-e', '-f'], rg: ['-A', '-B', '-C', '-m', '-e', '-f', '-g', '-t'], sed: ['-e', '-f'], awk: ['-F', '-v', '-f'] };

// The words of one simple command, quotes removed. shortcut: no full shell grammar (no variables, brace expansion or
// here-documents), enough for the read commands agents write; upgrade to a real shell parser if a study needs more.
function shellWords(seg) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(seg))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

// The simple commands of a command line: split at ; | & && || and newlines outside quotes (not the & of a redirect like 2>&1).
function shellSegments(cmd) {
  const out = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      if (c === '\\' && q === '"' && i + 1 < cmd.length) { cur += c + cmd[++i]; continue; }
      if (c === q) q = null;
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && !/[<>]$/.test(cur) && cmd[i + 1] !== '>')) {
      out.push(cur);
      cur = '';
      if ((c === '|' || c === '&') && cmd[i + 1] === c) i++;
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out;
}

const joinPath = (cwd, p) => posix.normalize(p.startsWith('/') || p.startsWith('~') || !cwd ? p : `${cwd}/${p}`);

/** The paths one simple command reads (after its process substitutions, which `inner` holds), given the directory `cwd`. */
function wordsRead(w, cwd, out) {
  const prog = w[0].replace(/^.*\//, '');
  if (!SHELL_READERS.has(prog)) return;
  const values = VALUE_OPTS[prog] || [];
  let patternGiven = false;
  let recursive = false;
  const operands = [];
  for (let i = 1; i < w.length; i++) {
    const a = w[i];
    if (a === '--') { operands.push(...w.slice(i + 1)); break; }
    if (/^\d*[<>]/.test(a)) { if (/^\d*[<>]+&?$/.test(a)) i++; continue; }
    if (a.startsWith('-') && a.length > 1) {
      if (values.includes(a)) { if (a === '-e' || a === '-f') patternGiven = true; i++; }
      if (/^-[A-Za-z]*[rR]/.test(a) || a === '--recursive') recursive = true;
      continue;
    }
    operands.push(a);
  }
  if (PATTERN_FIRST.has(prog) && !patternGiven) operands.shift();
  for (const o of operands) {
    let p = joinPath(cwd, o);
    if (recursive && prog !== 'ls' && /(?:^|\/)skills\/[^/]+(?:\/references)?\/?$/.test(p)) p = `${p.replace(/\/references\/?$|\/$/, '')}/references/*`;
    out.push(prog === 'ls' ? { path: p, list: true } : { path: p });
  }
}

/**
 * The paths a shell command reads, in order: [{ path, list }], with `cd DIR` and `~` followed through the command (a `~` path
 * stays `~/...`). list marks an ls (it names files, it does not read them). A recursive grep or rg of a skill folder
 * (`.../skills/<skill>` or its references/) reads `<skill>/references/*`. A process substitution `<(cmd)` is read where it stands.
 */
function shellReadPaths(cmd) {
  const out = [];
  let cwd = null;
  const inner = [];
  const flat = String(cmd ?? '').replace(/<\(([^()]*)\)/g, (_, c) => { inner.push(c); return ` \u0000${inner.length - 1}\u0000 `; });
  for (const seg of shellSegments(flat)) {
    for (const [, k] of seg.matchAll(/\u0000(\d+)\u0000/g)) for (const s of shellSegments(inner[Number(k)])) { const w = shellWords(s.trim()); if (w.length) wordsRead(w, cwd, out); }
    const w = shellWords(seg.replace(/\u0000\d+\u0000/g, ' ').trim());
    if (!w.length) continue;
    if (w[0] === 'cd') { if (w[1] && w[1] !== '-') cwd = joinPath(cwd, w[1]); continue; }
    wordsRead(w, cwd, out);
  }
  return out;
}

// { name, via } of a kiro read_file/fs_read of a SKILL.md or an installed `<name>.sop.md`, or of a shell command that
// prints one; else null.
function skillFileReadOf(u) {
  const tool = toolNameOf(u);
  const raw = u?.rawInput && typeof u.rawInput === 'object' ? u.rawInput : {};
  if (READ_TOOLS.has(tool)) {
    const paths = [raw.path, ...(Array.isArray(raw.operations) ? raw.operations.map((o) => o?.path) : []), ...(u.locations ?? []).map((l) => l?.path)];
    for (const p of paths) {
      const s = String(p ?? '');
      const m = SKILL_MD.exec(s);
      if (m) return { name: m[1], via: 'read-skill-md' };
      const sop = SOP_MD.exec(s);
      if (sop) return { name: sop[1], via: 'read-sop-md' };
    }
  }
  if (SHELL_TOOLS.has(tool)) {
    const cmd = String(raw.command ?? '');
    const m = SHELL_SKILL_READ.exec(cmd);
    if (m) return { name: m[1], via: 'shell-read-skill-md' };
    const sop = SHELL_SOP_READ.exec(cmd);
    if (sop) return { name: sop[1], via: 'shell-read-sop-md' };
    // After a cd (cd ~/.konductor/skills/<skill> && cat SKILL.md): the path the command really reads.
    for (const r of shellReadPaths(cmd)) {
      const p = !r.list && SKILL_MD.exec(r.path);
      if (p) return { name: p[1], via: 'shell-read-skill-md' };
    }
  }
  return null;
}

// The arguments of an MCP tool call. v3 nests them under rawInput.arguments next to the tool id; v2 sends them flat.
function mcpInputOf(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || typeof rawInput.tool_id !== 'string') return rawInput;
  return rawInput.arguments && typeof rawInput.arguments === 'object' ? rawInput.arguments : {};
}

function mcpOutputIsError(update) {
  const items = update?.rawOutput?.items;
  return Array.isArray(items) && items.some((i) => i?.Json?.isError === true);
}

// The agents a subagent call hands work to: the role of each pipeline stage, else a single role/agent field.
// A call that names none is counted as (unnamed) so delegatedTo adds up to subagentCalls.
// nameIsAgent is for an engine v3 call, whose top-level `name` is the agent; in v2 a `name` is a stage label.
function subagentTargets(input, { nameIsAgent = false } = {}) {
  const names = [];
  const pick = (o) => [o?.role, o?.agent, o?.agent_name, o?.agentName].find((v) => typeof v === 'string' && v.trim());
  if (input && typeof input === 'object') {
    if (Array.isArray(input.stages)) for (const st of input.stages) { const n = pick(st); if (n) names.push(n.trim()); }
    if (!names.length) { const n = pick(input); if (n) names.push(n.trim()); }
    if (!names.length && nameIsAgent && typeof input.name === 'string' && input.name.trim()) names.push(input.name.trim());
  }
  return names.length ? names : ['(unnamed)'];
}

const APPROVAL_PHRASE = /\b(shall i|should i|would you like|do you want|want me to|please confirm|please let me know (which|whether|if)|before i proceed|awaiting your)\b/i;
// A lead-in such as "A few questions before I start:" makes the list under it an ask.
const ANNOUNCES_ASK = /\b(questions?|clarif\w+|need to know|need your input|please (confirm|tell me|let me know|specify|choose|pick))\b[^?]*:\s*$/i;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s+/;

// Code is not prose: a `?` in a ternary or an optional chain must not read as a question.
function stripCode(text) {
  return String(text || '').replace(/```[\s\S]*?(?:```|$)/g, '\n\n').replace(/`[^`\n]*`/g, ' ');
}

const paragraphsOf = (text) => text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

function asksIn(s) {
  const tail = String(s).trim().replace(/[\s*_`"')\]]+$/, '');
  return tail.endsWith('?') || APPROVAL_PHRASE.test(s);
}

// For a final paragraph that ends in a list: the text that introduces the list, and the last item.
function listParts(paras) {
  const last = paras.at(-1);
  const lines = last.split('\n');
  if (!LIST_ITEM.test(lines.at(-1)) && !/^\s+/.test(lines.at(-1))) return null;
  let start = lines.length;
  while (start > 0 && (LIST_ITEM.test(lines[start - 1]) || /^\s+\S/.test(lines[start - 1]))) start--;
  const lead = start > 0 ? lines.slice(0, start).join(' ') : paras.at(-2) ?? '';
  return { lead, item: lines.at(-1) };
}

// A sentence after a question that waits on the answer ("Once you pick one, I'll ..."). A plain "let me know
// if you need more" is not one, so a rhetorical question followed by a polite closer stays an answer.
const AWAITS_ANSWER = /\b(once|when|after|as soon as) you\b|\byou (pick|choose|confirm|decide|answer|reply|tell|say|prefer)\b|\byour (answer|choice|pick|reply|call|preference|confirmation|decision)\b|\btell me\b|\blet me know (which|what|whether|how)\b|\b(awaiting|waiting (for|on))\b/i;

// Quoted text, URLs and quote blocks hold no ask of ours.
function plainSentences(text) {
  const clean = String(text)
    .replace(/^>.*$/gm, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d/g, ' ');
  return clean.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
}

const endsAsking = (s) => s.replace(/[\s*_`"')\]]+$/, '').endsWith('?');

// A question that is not the last sentence: in the last paragraph with a closing sentence after it,
// or ending the paragraph before a short closing paragraph.
function questionBeforeClosing(paras) {
  const own = plainSentences(paras.at(-1));
  for (let i = Math.max(0, own.length - 3); i < own.length - 1; i++) {
    if (endsAsking(own[i]) && own.length - 1 - i <= 2 && AWAITS_ANSWER.test(own.slice(i + 1).join(' '))) return true;
  }
  if (paras.length < 2 || own.length > 2 || !AWAITS_ANSWER.test(own.join(' '))) return false;
  const before = plainSentences(paras.at(-2));
  return before.length > 0 && endsAsking(before.at(-1));
}

// True when the run ended waiting on the user: wrong stop reason, a trailing question,
// an approval request in the last paragraph, a list under a question, or a question followed by a closing sentence. Null when there is no final message to judge.
function detectAskedUser({ finalText, stopReason, runFinishedStatus }) {
  if (runFinishedStatus == null) return null;
  if (stopReason && stopReason !== 'end_turn') return true;
  const paras = paragraphsOf(stripCode(finalText));
  if (!paras.length) return false;
  const list = listParts(paras);
  if (list) return asksIn(list.item) || asksIn(list.lead) || ANNOUNCES_ASK.test(list.lead.trim());
  return asksIn(paras.at(-1)) || questionBeforeClosing(paras);
}

// The part of the final text that carries the ask, for matching an answer to it: from the first of the last
// four paragraphs that asks something to the end, code removed.
function extractQuestion({ finalText, stopReason }) {
  const paras = paragraphsOf(stripCode(finalText));
  if (!paras.length) return stopReason && stopReason !== 'end_turn' ? `(no final text; stop reason ${stopReason})` : '';
  const from = Math.max(0, paras.length - 4);
  let start = paras.length - 1;
  for (let i = from; i < paras.length; i++) {
    if (paras[i].includes('?') || APPROVAL_PHRASE.test(paras[i]) || ANNOUNCES_ASK.test(paras[i].split('\n')[0])) { start = i; break; }
  }
  return paras.slice(start).join('\n\n');
}

// Token counts kiro-cli puts on a turn when its backend sends them: the kiro-cli 3.5 TUI reads these names on a
// turn_completion (top level, or inside tokenUsage, usage or metrics) and on a v2 `metadata` event. A count absent
// everywhere stays null, so a run whose stream carries none keeps `tokens: null` instead of a false zero.
const TOKEN_FIELDS = {
  input: ['uncachedInputTokens', 'inputTokens'],
  output: ['outputTokens'],
  cacheRead: ['cacheReadInputTokens', 'cachedTokens'],
  cacheWrite: ['cacheWriteInputTokens'],
};
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** { input, output, cacheRead, cacheWrite } with null for a count the object does not report, or null when it reports none. */
function tokensOf(o) {
  if (!isObj(o)) return null;
  const sources = [o.tokenUsage, o.usage, o.metrics, o].filter(isObj);
  const pick = (names) => {
    for (const s of sources) for (const n of names) if (Number.isFinite(s[n]) && s[n] >= 0) return s[n];
    return null;
  };
  const t = Object.fromEntries(Object.entries(TOKEN_FIELDS).map(([k, names]) => [k, pick(names)]));
  return Object.values(t).some((v) => v !== null) ? t : null;
}

/** Adds counts into `acc` (null fields stay null until a count arrives) and returns it; `acc` null starts a new one. */
function addTokens(acc, t) {
  if (!t) return acc;
  const out = acc ?? { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: 0 };
  for (const k of Object.keys(TOKEN_FIELDS)) if (t[k] !== null && t[k] !== undefined) out[k] = (out[k] ?? 0) + t[k];
  out.total = Object.keys(TOKEN_FIELDS).reduce((n, k) => n + (out[k] ?? 0), 0);
  return out;
}

/** The aggregate of a stream with no events: every counter at zero, every reading null. */
function emptyAggregate() {
  return {
    tokens: null,
    sessionId: null,
    sessionIds: [],
    runFinishedStatus: null,
    stopReason: null,
    credits: 0,
    meteringEntries: 0,
    nonCreditUnits: [],
    turnDurationMs: null,
    contextUsagePercentage: null,
    toolCalls: 0,
    workToolCalls: 0,
    subagentCalls: 0,
    delegatedTo: {},
    toolNames: {},
    skillsMcp: { calls: 0, errors: 0 },
    skillsMcpOk: null,
    engine: null,
    configuredModel: null,
    finalText: null,
    finalTextTruncated: null,
    askedUser: null,
  };
}

/** Adds metering entries to `out`: credit entries sum their `valueKey` field into credits; other units are listed once in nonCreditUnits. */
function addMetering(out, entries, valueKey) {
  for (const m of entries || []) {
    if (m.unit !== 'credit') {
      if (!out.nonCreditUnits.includes(m.unit)) out.nonCreditUnits.push(m.unit);
      continue;
    }
    out.credits += Number(m[valueKey]) || 0;
    out.meteringEntries++;
  }
}

function aggregateStream(events) {
  const out = emptyAggregate();
  const seenToolCalls = new Set();
  const skillCallIds = new Set();
  const skillErrorIds = new Set();
  const countedTurns = new Set();
  const subagentInputs = new Map();
  const v3SubagentIds = new Set();
  const addInput = (id, input) => {
    if (id && subagentInputs.has(id) && input && typeof input === 'object') subagentInputs.set(id, { ...subagentInputs.get(id), ...input });
  };
  let lastTurnDurationMs = null;
  // Engine v2 metering from `metadata` events; used only when no turn_completion reported spend (else the turn counts twice).
  const metaOnly = { credits: 0, meteringEntries: 0, nonCreditUnits: out.nonCreditUnits };
  for (const ev of events) {
    const d = ev.data || {};
    if (d.sessionId && !out.sessionIds.includes(d.sessionId)) out.sessionIds.push(d.sessionId);
    switch (ev.type) {
      case 'runStarted':
        out.engine = d.engine ?? null;
        break;
      case 'metadata':
        if (typeof d.contextUsagePercentage === 'number') out.contextUsagePercentage = d.contextUsagePercentage;
        // Subagent turns nest inside the parent turn, so the last value (the parent's) is the whole turn.
        if (typeof d.turnDurationMs === 'number') lastTurnDurationMs = d.turnDurationMs;
        out.tokens = addTokens(out.tokens, tokensOf(d));
        // Held apart: kiro-cli 3.7 also reports the same turn's spend in turn_completion, which wins below.
        addMetering(metaOnly, d.meteringUsage, 'value');
        break;
      case 'sessionUpdate': {
        const u = d.update || {};
        if (u.sessionUpdate === 'session_info_update') {
          // Engine v3 reports spend once per turn here instead of in `metadata` events.
          const k = u._meta?.kiro;
          if (k?.kind !== 'turn_completion') break;
          const turnKey = k.executionId ?? k.turnId;
          if (turnKey && countedTurns.has(turnKey)) break;
          if (turnKey) countedTurns.add(turnKey);
          if (typeof k.elapsedTime === 'number') lastTurnDurationMs = k.elapsedTime;
          out.tokens = addTokens(out.tokens, tokensOf(k));
          addMetering(out, k.promptTurnSummaries, 'usage');
          break;
        }
        // Engine v3 reports the session's settings; the model option starts at "auto" and then holds the model the session runs on.
        if (u.sessionUpdate === 'config_option_update') {
          const model = (u.configOptions || []).find((o) => o?.id === 'model')?.currentValue;
          if (typeof model === 'string' && model && model !== 'auto') out.configuredModel = model;
          break;
        }
        if (u.sessionUpdate === 'tool_call_update') {
          addInput(u.toolCallId, u.rawInput);
          if (skillCallIds.has(u.toolCallId) && (u.status === 'failed' || mcpOutputIsError(u))) skillErrorIds.add(u.toolCallId);
          break;
        }
        if (u.sessionUpdate !== 'tool_call') break;
        if (u.toolCallId && seenToolCalls.has(u.toolCallId)) { addInput(u.toolCallId, u.rawInput); break; }
        if (u.toolCallId) seenToolCalls.add(u.toolCallId);
        const name = toolNameOf(u);
        out.toolCalls++;
        out.toolNames[name ?? 'unknown'] = (out.toolNames[name ?? 'unknown'] || 0) + 1;
        if (name === SUBAGENT_TOOL) {
          out.subagentCalls++;
          const callId = u.toolCallId ?? `anon-${out.subagentCalls}`;
          subagentInputs.set(callId, u.rawInput && typeof u.rawInput === 'object' ? { ...u.rawInput } : {});
          if (isV3Call(u)) v3SubagentIds.add(callId);
        }
        if (!OVERHEAD_TOOLS.has(name)) out.workToolCalls++;
        // kiro-cli 3.7.0 names the server in _meta.kiro.serverName; older builds in mcpServerName.
        if (SKILL_TOOLS.has(name) && (u._meta?.kiro?.mcpServerName ?? u._meta?.kiro?.serverName) === SKILLS_SERVER) {
          out.skillsMcp.calls++;
          if (u.toolCallId) skillCallIds.add(u.toolCallId);
        }
        break;
      }
      case 'runFinished':
        out.runFinishedStatus = d.status ?? null;
        out.stopReason = d.stopReason ?? null;
        out.finalText = d.finalText ?? null;
        out.finalTextTruncated = typeof d.finalTextTruncated === 'boolean' ? d.finalTextTruncated : null;
        break;
      default:
    }
  }
  out.sessionId = out.sessionIds[0] ?? null;
  out.turnDurationMs = out.runFinishedStatus === null ? null : lastTurnDurationMs;
  for (const [id, input] of subagentInputs) for (const n of subagentTargets(input, { nameIsAgent: v3SubagentIds.has(id) })) out.delegatedTo[n] = (out.delegatedTo[n] || 0) + 1;
  out.metadataCredits = metaOnly.credits;
  if (out.meteringEntries === 0) { out.credits = metaOnly.credits; out.meteringEntries = metaOnly.meteringEntries; }
  out.skillsMcp.errors = skillErrorIds.size;
  if (out.skillsMcp.calls > 0) out.skillsMcpOk = out.skillsMcp.errors < out.skillsMcp.calls;
  out.askedUser = detectAskedUser(out);
  return out;
}

const sumOf = (aggs, key) => aggs.reduce((n, a) => n + (a[key] || 0), 0);

// One aggregate over the turns of a resumed conversation. Spend and call counts are summed (a tool call id
// can repeat across turns, so the turns are never aggregated as one stream); what the run ended with comes from the last turn.
function mergeAggregates(aggs) {
  if (aggs.length === 1) return aggs[0];
  const last = aggs.at(-1);
  const toolNames = {};
  for (const a of aggs) for (const [k, v] of Object.entries(a.toolNames)) toolNames[k] = (toolNames[k] || 0) + v;
  const delegatedTo = {};
  for (const a of aggs) for (const [k, v] of Object.entries(a.delegatedTo || {})) delegatedTo[k] = (delegatedTo[k] || 0) + v;
  const sessionIds = [...new Set(aggs.flatMap((a) => a.sessionIds))];
  const durations = aggs.map((a) => a.turnDurationMs).filter((v) => typeof v === 'number');
  const skillsMcp = { calls: aggs.reduce((n, a) => n + a.skillsMcp.calls, 0), errors: aggs.reduce((n, a) => n + a.skillsMcp.errors, 0) };
  return {
    ...last,
    sessionId: sessionIds[0] ?? null,
    sessionIds,
    credits: sumOf(aggs, 'credits'),
    tokens: aggs.reduce((acc, a) => addTokens(acc, a.tokens ?? null), null),
    meteringEntries: sumOf(aggs, 'meteringEntries'),
    nonCreditUnits: [...new Set(aggs.flatMap((a) => a.nonCreditUnits))],
    turnDurationMs: last.runFinishedStatus === null || !durations.length ? null : durations.reduce((a, b) => a + b, 0),
    contextUsagePercentage: [...aggs].reverse().map((a) => a.contextUsagePercentage).find((v) => typeof v === 'number') ?? null,
    configuredModel: [...aggs].reverse().map((a) => a.configuredModel).find(Boolean) ?? null,
    toolCalls: sumOf(aggs, 'toolCalls'),
    workToolCalls: sumOf(aggs, 'workToolCalls'),
    subagentCalls: sumOf(aggs, 'subagentCalls'),
    delegatedTo,
    toolNames,
    skillsMcp,
    skillsMcpOk: skillsMcp.calls > 0 ? skillsMcp.errors < skillsMcp.calls : null,
    engine: aggs[0].engine,
  };
}

// Reads the per-turn metadata in a kiro-cli session .json (total_request_count, model, builtin_tool_uses).
function summarizeSessionJson(session) {
  const turns = session?.session_state?.conversation_metadata?.user_turn_metadatas || [];
  const sum = (key) => turns.reduce((s, t) => s + (Number(t[key]) || 0), 0);
  return {
    turns: turns.length,
    totalRequestCount: turns.length ? sum('total_request_count') : null,
    builtinToolUses: turns.length ? sum('builtin_tool_uses') : null,
    model: turns.length ? turns[turns.length - 1].model ?? null : null,
    meteringTotal: turns.reduce(
      (s, t) => s + (t.metering_usage || []).reduce((a, m) => a + (Number(m.value) || 0), 0),
      0,
    ),
  };
}

// The model of every user turn recorded in a kiro-cli session .json, oldest first.
function sessionModels(session) {
  return (session?.session_state?.conversation_metadata?.user_turn_metadatas || []).map((t) => t.model ?? null);
}

// The first `runError` event's message (Kiro CLI writes one when a turn fails, for example on a ClientThrottleError).
function runErrorOf(events) {
  const ev = events.find((e) => e?.type === 'runError');
  return ev ? String(ev.data?.message ?? 'run error') : null;
}

// The kiro-cli engine as a kill by pattern sees it: `pkill` matches the process name, `pkill -f` the whole command line
// (engine v3 runs as `node .../kiro-cli ...`), `killall` the exact name.
const ENGINE_BIN = require('./harness/descriptors.js').DESCRIPTORS.find((d) => d.streamFormat === 'kiro-acp').id;
const ENGINE_NAMES = ['node', ENGINE_BIN];
const ENGINE_CMDLINE = `node ${ENGINE_BIN} acp`;
const ENGINE_SHUTDOWN = /server shut down unexpectedly/i;

/** True when `pattern` (a pkill regex) matches `text`; a pattern that is not a valid regex matches nothing. */
function patternHits(pattern, text) {
  try { return new RegExp(pattern).test(text); } catch { return false; }
}

/** True when one simple command, as words, is a pkill or killall whose pattern also matches the kiro-cli engine. */
function killsEngine(w) {
  const prog = (w[0] ?? '').replace(/^.*\//, '');
  if (prog !== 'pkill' && prog !== 'killall') return false;
  const opts = w.slice(1).filter((x) => x.startsWith('-'));
  const pattern = w.slice(1).filter((x) => !x.startsWith('-')).pop();
  if (pattern == null) return false;
  if (prog === 'killall') return ENGINE_NAMES.includes(pattern);
  const full = opts.some((o) => o === '-f' || o === '--full' || (/^-[a-zA-Z0-9]+$/.test(o) && o.includes('f')));
  return full ? patternHits(pattern, ENGINE_CMDLINE) : ENGINE_NAMES.some((n) => patternHits(pattern, n));
}

/**
 * {command} when the run's agent killed its own kiro-cli engine (D-402): the stream ends in a runError saying the server shut
 * down, and the last shell call before it has a pkill or killall whose pattern matches the engine. Else null. shortcut: only
 * pkill and killall by pattern; `kill $(pgrep node)` and the like are not seen, add them if a run shows one.
 */
function engineKillOf(events) {
  const end = events.findIndex((e) => e?.type === 'runError');
  if (end < 0 || !ENGINE_SHUTDOWN.test(String(events[end].data?.message ?? ''))) return null;
  const command = events.slice(0, end).map((e) => e?.type === 'sessionUpdate' && e.data?.update).filter((u) => u?.sessionUpdate === 'tool_call' && typeof u.rawInput?.command === 'string').pop()?.rawInput.command;
  if (!command || !shellSegments(command).some((seg) => killsEngine(shellWords(seg.trim())))) return null;
  return { command };
}

/**
 * D-432: the credits a run really spent, given the figure its result.json recorded and its stream's events. A result written
 * before 9cfd9e55b added a kiro-cli 3.7 turn twice (turn_completion plus the metadata event); when the recorded figure is the sum
 * of both lines it is the turn_completion spend alone. Any other figure (right already, a charged limit, no stream data) is returned as is.
 */
function singleCountCredits(recorded, events) {
  if (typeof recorded !== 'number' || !(recorded > 0)) return recorded;
  const agg = aggregateStream(events);
  const both = agg.credits + agg.metadataCredits;
  const doubled = agg.credits > 0 && agg.metadataCredits > 0 && Math.abs(recorded - both) <= 1e-6 * Math.max(1, both);
  return doubled ? agg.credits : recorded;
}

module.exports = { singleCountCredits, runErrorOf, engineKillOf, toolNameOf, isV3Call, mcpCallOf, mcpToolNameOf, skillsCallOf, skillResourceCallOf, skillActivationOf, skillFileReadOf, shellReadPaths, mcpInputOf, subagentTargets, sessionModels, parseStream, aggregateStream, mergeAggregates, summarizeSessionJson, detectAskedUser, extractQuestion, SUBAGENT_TOOL, SKILLS_SERVER, SKILL_TOOLS };
