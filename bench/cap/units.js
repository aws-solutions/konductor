// SPDX-License-Identifier: Apache-2.0
'use strict';

// The units of keep-or-prune stages 2 to 4: stage 2 agent files, stage 3 SOPs, stage 4 always-loaded context (stage 1,
// skills, is cap keep-prune). For each unit: its files and hash, who lists or delegates to it, how its drop arm is built
// (`cap variant --drop`, variant.js), which selection test applies, and whether a frozen baseline exists. Free: it
// reads files only. See bench/docs/keep-prune-stages.md.

const fs = require('node:fs');
const path = require('node:path');
const { scanRepo, loadAgentSpecs, PATH_OF } = require('./scan.js');
const { UNIT_KINDS, orList } = require('./unitkinds.js');
const { estTokens, parseSkill } = require('./sections.js');
const { sha256 } = require('../runner/lib/util.js');

// The unit kinds (stage 2 and up) from cap/units/*.json, by id. The tables below are views of those files.
const UNIT_STAGE_KINDS = Object.freeze(Object.fromEntries(UNIT_KINDS.filter((k) => k.stage > 1).map((k) => [k.kind, k])));
const view = (pick) => Object.freeze(Object.fromEntries(Object.values(UNIT_STAGE_KINDS).map((k) => [k.kind, pick(k)])));
const STAGE_OF_KIND = view((k) => k.stage);
const KIND_LABEL = view((k) => k.label);
/** The selection test of each kind, and why: what has to happen before the unit's text reaches the model at all. */
const SELECTION = view((k) => k.selection);
/**
 * How the paid steps present a unit of each kind. `answer` is the line the keep arm's one-turn answer reads ahead of
 * the unit's text (kiroprovider.js); `noun` and `tasks` tell the baseline writer and reviewer what the unit is and what
 * a task looks like (unitauthor.js).
 */
const PAID_FRAME = view((k) => Object.freeze({ ...k.paidFrame }));
/** "agent, sop or context": the kinds a unit stage takes, for messages. */
const UNIT_KIND_NAMES = orList(Object.keys(UNIT_STAGE_KINDS));
/** The agents a user starts: no orchestrator delegates to them, so the stub drop arm would start nothing. */
const ENTRY_AGENTS = Object.freeze(Object.values(UNIT_STAGE_KINDS).flatMap((k) => k.entryAgents ?? []));
/** Where frozen baselines for stages 2 to 4 live, one folder per unit (`<kind>-<name>/baseline.json`). None exist yet. */
const UNIT_BASELINES_DIR = path.join(__dirname, 'unit-baselines');

const isEntry = (k, name) => (k.entryAgents ?? []).includes(name);

/**
 * The loaded unit of one agent file, SOP or context file: `{ id, kind, name, files, sha256, bytes, text }`. `text` is what
 * the model reads: an agent's description and system prompt, or the whole SOP or context file. The hash is over the
 * file's bytes, so any change to the spec (tools, lists, model) moves it. Throws when the tree has no such unit.
 */
function unitManifest({ repo, kind, name }) {
  const k = UNIT_STAGE_KINDS[kind];
  if (!k) throw new Error(`kind ${JSON.stringify(kind)} has no unit stage here (${UNIT_KIND_NAMES}; skills are stage 1, cap keep-prune)`);
  const rel = PATH_OF[kind](name);
  const file = path.join(repo, rel);
  if (!fs.existsSync(file)) throw new Error(`no ${kind} named ${name}: ${rel} does not exist`);
  const bytes = fs.readFileSync(file);
  let text = bytes.toString('utf8');
  if (k.text === 'agent-spec') {
    const j = JSON.parse(text);
    text = [j.config?.description ?? '', j.config?.systemPrompt ?? ''].filter(Boolean).join('\n\n');
  }
  return { id: `${kind}:${name}`, kind, name, files: [rel], sha256: sha256(bytes), bytes: Buffer.byteLength(text), text };
}

/** Who reaches unit `kind:name`: the agents whose spec list `listedIn` (scan.js loadAgentSpecs) names it, sorted. */
function listedBy(kind, name, specs) {
  const list = UNIT_STAGE_KINDS[kind].listedIn;
  return specs.filter((s) => s[list].includes(name)).map((s) => s.name).sort();
}

/** The drop arm of a unit for `cap variant --drop`, or null for an entry agent. */
function ablationOf(kind, name) {
  const k = UNIT_STAGE_KINDS[kind];
  if (isEntry(k, name)) return null;
  return { command: `cap variant --drop ${kind}:${name}`, how: k.dropArm ?? 'remove file and lists' };
}

/** What a unit needs next, in plain words: the first blocker, or "needs baseline" when only the baseline is missing. */
function statusOf({ kind, name, listed, baseline }) {
  const k = UNIT_STAGE_KINDS[kind];
  if (isEntry(k, name)) return 'entry agent: a user starts it, so it has no drop arm; compare it as an arm of its own, not by keep-or-prune';
  if (!listed.length) return `unreachable: no agent ${k.reachedBy ?? 'lists it'}, so no session ever reads it (an audit finding, not a measurement)`;
  return baseline ? 'baseline frozen' : 'needs baseline';
}

/** The targeted tasks of `id` in a coverage result (`bench.js scenarios coverage --json`), or null when it has none. */
function tasksOf(id, coverage) {
  const row = coverage?.units?.find((u) => u.id === id);
  if (!row) return null;
  return { targeted: [...row.targeted.dev, ...row.targeted.heldOut], heldOut: [...row.targeted.heldOut], controls: [...row.controls] };
}

const TRIM_SPLIT_BYTES = 3000;

/**
 * The pieces a trim-one-piece test can remove from a unit's text: each level 2 section under TRIM_SPLIT_BYTES whole,
 * a larger one as its blank-line blocks (`id#p1`, `id#p2`, ...). A file with no level 2 heading counts as one section.
 * A blank line inside a fenced block does not split it.
 */
function trimCandidates(text) {
  const parsed = parseSkill(text);
  const lines = text.split('\n');
  const fenced = new Set();
  for (const s of parsed.sections) for (const f of s.blocks.code) for (let n = f.startLine; n <= f.endLine; n++) fenced.add(n);
  const tops = parsed.sections.filter((s) => s.level === 2);
  const secs = tops.length ? tops : [{ id: 'file', startLine: 1, endLine: lines.length, bytes: parsed.bytes }];
  const piece = (id, from, to) => {
    const bytes = Buffer.byteLength(`${lines.slice(from - 1, to).join('\n')}\n`);
    return { id, startLine: from, endLine: to, bytes, estTokens: estTokens(bytes) };
  };
  return secs.flatMap((s) => {
    if (s.bytes < TRIM_SPLIT_BYTES) return [piece(s.id, s.startLine, s.endLine)];
    const out = [];
    let from = null;
    for (let n = s.startLine + 1; n <= s.endLine + 1; n++) {
      const blank = n > s.endLine || (!lines[n - 1].trim() && !fenced.has(n));
      if (!blank && from === null) from = n;
      if (blank && from !== null) { out.push(piece(`${s.id}#p${out.length + 1}`, from, n - 1)); from = null; }
    }
    return out;
  });
}

/**
 * The pieces of `text` of `minBytes` or more that fewer than `min` briefs name: [{ id, bytes, briefs }]. A brief names
 * its piece ids in `piece` (one id, or an array of at most two: the same ids `cap units --sections` lists). A trim run
 * scores the tasks that name the dropped piece, so a piece with under `min` of them cannot be judged. Throws on a brief
 * that names an id the unit has no piece for, or more than two.
 */
function piecesShortOfBriefs(text, briefs, { min = 2, minBytes = 500 } = {}) {
  const pieces = trimCandidates(text);
  const known = new Set(pieces.map((p) => p.id));
  const counts = new Map();
  for (const b of briefs) {
    const ids = b.piece === undefined ? [] : [].concat(b.piece);
    if (ids.length > 2) throw new Error(`${b.id} names ${ids.length} pieces; a brief names at most two`);
    for (const id of ids) {
      if (!known.has(id)) throw new Error(`${b.id} names piece "${id}", which this unit does not have; pieces: ${pieces.map((p) => p.id).join(', ')}`);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return pieces.filter((p) => p.bytes >= minBytes && (counts.get(p.id) ?? 0) < min).map((p) => ({ id: p.id, bytes: p.bytes, briefs: counts.get(p.id) ?? 0 }));
}

/**
 * The unit text with piece `pieceId` (an id from trimCandidates) removed, and the one blank line after it. The trim arm
 * of a unit: nothing else moves. Throws, naming the ids there are, when the unit has no such piece.
 */
function dropPiece(text, pieceId) {
  const pieces = trimCandidates(text);
  const hit = pieces.find((p) => p.id === pieceId);
  if (!hit) throw new Error(`no piece "${pieceId}" in this unit; pieces: ${pieces.map((p) => p.id).join(', ')}`);
  const lines = text.split('\n');
  const after = lines[hit.endLine] !== undefined && lines[hit.endLine].trim() === '' ? 1 : 0;
  lines.splice(hit.startLine - 1, hit.endLine - hit.startLine + 1 + after);
  return lines.join('\n');
}

/** When a SOP is run: the first non-empty line under its Overview heading, or '' when it has none. */
function triggerOf(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^##\s+Overview\s*$/.test(l));
  return at < 0 ? '' : (lines.slice(at + 1).find((l) => l.trim() && !l.startsWith('#')) ?? '').trim();
}

/**
 * The units of one stage's kind in `repo`, sorted by id. `coverage` (optional) adds each unit's targeted tasks;
 * `baselinesDir` is where frozen unit baselines are looked for. Each unit: { id, kind, name, stage, files, sha256,
 * bytes, estTokens, entry, listedBy, ablation, selection, perSession (context only), baseline, tasks, status }.
 */
function listUnits({ repo, kind, coverage = null, baselinesDir = UNIT_BASELINES_DIR }) {
  if (kind === 'skill') throw new Error('skills are stage 1: use cap keep-prune and cap select');
  const k = UNIT_STAGE_KINDS[kind];
  if (!k) throw new Error(`kind ${JSON.stringify(kind)} has no unit stage (${UNIT_KIND_NAMES})`);
  const specs = loadAgentSpecs(repo);
  return [...scanRepo(repo).values()].filter((c) => c.kind === kind).map((c) => {
    const m = unitManifest({ repo, kind, name: c.name });
    const listed = listedBy(kind, c.name, specs);
    const baselineFile = path.join(baselinesDir, `${kind}-${c.name}`, 'baseline.json');
    const baseline = fs.existsSync(baselineFile) ? baselineFile : null;
    return {
      id: m.id, kind, name: c.name, stage: k.stage, files: m.files, sha256: m.sha256, bytes: m.bytes, estTokens: estTokens(m.bytes),
      entry: isEntry(k, c.name), listedBy: listed, ablation: ablationOf(kind, c.name),
      selection: { ...k.selection, built: false },
      perSession: k.perSession ? { estTokens: estTokens(m.bytes), agents: listed.length } : null,
      baseline, tasks: tasksOf(m.id, coverage), status: statusOf({ kind, name: c.name, listed, baseline }),
      sections: parseSkill(m.text).sections.map(({ id, title, level, bytes, estTokens: t }) => ({ id, title, level, bytes, estTokens: t })),
      trim: trimCandidates(m.text),
      ...(kind === 'sop' ? { trigger: triggerOf(m.text) } : {}),
    };
  }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const esc = (s) => String(s).replace(/\|/g, '\\|');

/** The stage's unit map as markdown: one row per unit, in the shape of the coverage unit map. */
function renderUnitMap({ kind, units }) {
  const stage = STAGE_OF_KIND[kind];
  const head = ['unit', 'est. tokens', 'reached by', 'drop arm', 'selection test', 'targeted tasks', 'status'];
  const rows = units.map((u) => [u.id, u.estTokens, u.listedBy.join(', ') || 'nobody', u.ablation ? u.ablation.how : 'none (entry agent)', u.selection.test,
    u.tasks ? `${u.tasks.targeted.length} (${u.tasks.heldOut.length} held out, ${u.tasks.controls.length} controls)` : 'not read', u.status]);
  return [
    `# Stage ${stage} unit map: ${KIND_LABEL[kind]}`, '',
    `${units.length} units. Free list from \`cap units --kind ${kind}\`: no model call. A unit needs a frozen baseline (16 tasks with rubrics, written and reviewed by a person) before its stage runs.`, '',
    `| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`), '',
  ].join('\n');
}

/** One row per section of every unit (id, bytes, tokens): the list a trim-one-section test picks from. */
function renderSectionMap({ kind, units }) {
  const rows = units.flatMap((u) => u.trim.map((s) => `| ${[u.id, s.id, `${s.startLine}-${s.endLine}`, s.bytes, s.estTokens].map(esc).join(' | ')} |`));
  return [`# Stage ${STAGE_OF_KIND[kind]} section map: ${KIND_LABEL[kind]}`, '', '| unit | piece | lines | bytes | est. tokens |', '| --- | --- | --- | --- | --- |', ...rows, ''].join('\n');
}

module.exports = { renderSectionMap, trimCandidates, piecesShortOfBriefs, dropPiece, UNIT_STAGE_KINDS, UNIT_KIND_NAMES, STAGE_OF_KIND, KIND_LABEL, ENTRY_AGENTS, UNIT_BASELINES_DIR, SELECTION, PAID_FRAME, unitManifest, listUnits, renderUnitMap };
