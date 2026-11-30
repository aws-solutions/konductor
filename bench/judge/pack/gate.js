// SPDX-License-Identifier: Apache-2.0
'use strict';

// Which criteria apply to a run. The task declares the artifact types it asks for; the changed files say which were produced.
// A type the task did not ask for is never credited. A type it asked for and did not get scores fail without a model call.

const path = require('node:path');
const { changeStats } = require('./changes.js');
const { proseOf, addedCodeOf, testDiffOf, DETECTOR_SOURCE } = require('./detect.js');

const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.java', '.go', '.rs', '.rb', '.sh', '.c', '.cc', '.cpp', '.h', '.cs', '.kt', '.swift', '.php']);
// A missing README or missing comments is not a failure of the pack: the task's own checks cover a missing README.
const DOC_NOTHING_TYPES = new Set(['comments', 'readme']);

// What a derived type is called when a task does not ask for it, so the reason reads "does not ask for code", not "for change".
const REASON_LABEL = { change: 'code', delegation: 'assignments', concurrency: 'concurrent code', extension: 'an extension point', 'nfr-code': 'non-functional targets in code', 'pattern-key': 'a pattern from its answer key', 'enterprise-pattern': 'an enterprise pattern from its answer key', framing: 'a problem framing', spike: 'a spike', decision: 'a decision record', production: 'production readiness', 'code-review': 'a code review', 'design-review': 'a design review', 'review-audit': 'an audit of a review' };
// Declared-only types that read the changed product code: they share its files and its size floor.
const CODE_BACKED = new Set(['code', 'concurrency', 'extension', 'nfr-code', 'pattern-key', 'enterprise-pattern']);

const ext = (rel) => path.extname(rel).toLowerCase();
const isTestPath = (rel) => /(^|\/)(tests?|__tests__|spec|specs)\//i.test(rel) || /(^|\/)(test_[^/]*|[^/]*[._-](test|spec)\.[a-z]+)$/i.test(rel);
const isCode = (rel) => CODE_EXT.has(ext(rel));
const isReadme = (rel) => /^readme(\.[a-z]+)?$/i.test(path.basename(rel));
const isMarkdown = (rel) => ext(rel) === '.md';

const MENTIONS_TESTS = /\b(add|write|extend|update|include|create)\b[^.\n]{0,60}\btests?\b/i;
const FORBIDS_README = /\bdo not (?:change|edit|touch|modify)\b[^.\n]*\bREADME\b/i;

/** The artifact types a task asks for: the pack's declared list for the task id, else an inference from class and prompt. */
function declaredArtifacts(pack, task) {
  const own = pack.taskArtifacts?.[task.id];
  if (Array.isArray(own)) return [...own];
  const out = [];
  const prompt = String(task.prompt || '');
  if (task.class === 'review') out.push('review');
  // A design-class task asks for what its phase names (a design review, requirements, a plan); class alone said design (D-329).
  if (task.class === 'design') out.push(...(pack.designPhaseArtifacts?.[task.phase] ?? ['design']));
  if (['orchestration', 'hard', 'complex', 'real', 'autonomy'].includes(task.class)) out.push('code');
  if (task.class !== 'review' && task.class !== 'design' && MENTIONS_TESTS.test(prompt) && out.includes('code')) out.push('tests');
  if (/\bREADME\b/.test(prompt) && !FORBIDS_README.test(prompt) && out.includes('code')) out.push('readme');
  if (/threat[- ]model/i.test(prompt)) out.push('threat-model');
  return out;
}

/**
 * State of each artifact type for one run: present (the agent produced it and the pack can judge it), absent (the task asked
 * for it and nothing was produced), undeclared (the task did not ask), or unjudgeable with the reason (too small, no comments).
 * Nothing is credited for an undeclared type, whatever the agent wrote.
 */
function artifactStates(pack, task, files, { deleted = [] } = {}) {
  const declared = new Set(declaredArtifacts(pack, task));
  // Any task that asks for code also asks for a change that keeps to the task, whatever its size.
  if (declared.has('code')) declared.add('change');
  const stats = changeStats(files);
  const byRel = new Map(stats.map((s) => [s.rel, s]));
  const pick = (pred) => files.filter((f) => !f.binary && pred(f.rel));
  const codeFiles = pick((r) => isCode(r) && !isTestPath(r));
  const testFiles = pick((r) => isCode(r) && isTestPath(r));
  const readmeFiles = pick(isReadme);
  const mdFiles = pick((r) => isMarkdown(r) && !isReadme(r));
  const sum = (list, key) => list.reduce((n, f) => n + (byRel.get(f.rel)?.[key] ?? 0), 0);
  const addedCode = sum(codeFiles, 'addedCode');
  const addedComments = sum(codeFiles, 'addedComments');
  const min = pack.minAddedCodeLines ?? 0;
  const types = Object.keys(pack.artifactTypes);
  const changed = [...codeFiles, ...testFiles].filter((f) => (byRel.get(f.rel)?.added ?? 0) + (byRel.get(f.rel)?.removed ?? 0) > 0);
  const haveOf = { tests: testFiles, readme: readmeFiles, review: mdFiles, design: mdFiles, 'threat-model': mdFiles, guide: mdFiles, requirements: mdFiles, plan: mdFiles, delegation: mdFiles, change: changed };
  for (const t of CODE_BACKED) haveOf[t] = codeFiles;
  // A spike is throwaway code plus its write-up; production readiness is product code plus its runbook.
  haveOf.spike = [...codeFiles, ...testFiles, ...mdFiles];
  haveOf.production = [...codeFiles, ...mdFiles];
  haveOf.framing = mdFiles;
  haveOf.decision = mdFiles;
  for (const t of ['code-review', 'design-review', 'review-audit']) haveOf[t] = mdFiles;
  const state = {};
  for (const t of types) {
    if (t === 'comments') {
      if (!declared.has('code')) state[t] = { s: 'undeclared', reason: 'not asked for' };
      else if (!codeFiles.length) state[t] = { s: 'none', reason: 'no code was changed' };
      else state[t] = addedComments > 0 ? { s: 'present' } : { s: 'none', reason: 'no comments in the changed code' };
      continue;
    }
    if (!declared.has(t)) { state[t] = { s: 'undeclared', reason: 'not asked for', label: REASON_LABEL[t] ?? t }; continue; }
    const have = haveOf[t] ?? [];
    if (!have.length) state[t] = DOC_NOTHING_TYPES.has(t) ? { s: 'none', reason: `no ${t} change` } : { s: 'absent', reason: `the task asks for ${t} and none was produced` };
    else if (CODE_BACKED.has(t) && addedCode < min) state[t] = { s: 'none', reason: `the code change is too small to judge (${addedCode} added code line(s), minimum ${min})` };
    else state[t] = { s: 'present' };
  }
  return { declared: [...declared], state, stats, haveOf, deletedTests: deleted.filter(isTestPath) };
}

// A diagram: a fenced block in a diagram notation, or a fenced text block with 2 or more lines of boxes and arrows.
const NOTATION = /^(?:mermaid|plantuml|puml|dot|graphviz)\b/i;
const DIAGRAM_BODY = /^\s*(?:@startuml|digraph\b|graph\s+(?:TD|LR|TB|RL|BT)\b|sequenceDiagram|classDiagram|erDiagram|flowchart\b)/;
const ARROW_LINE = /(?:-{1,2}>|<-{1,2}|={1,2}>|\+-{3,}\+|[\u2500-\u257f])/;

/** Whether markdown `text` holds a diagram block. */
function hasDiagram(text) {
  const blocks = [...String(text).matchAll(/^\s*(```|~~~)([^\n]*)\n([\s\S]*?)^\s*\1\s*$/gm)];
  return blocks.some(([, , info, body]) => NOTATION.test(info.trim()) || DIAGRAM_BODY.test(body) || (!info.trim() || /^(?:text|txt|ascii)$/i.test(info.trim())) && body.split('\n').filter((l) => ARROW_LINE.test(l)).length >= 2);
}

/**
 * Per criterion: judged (some applicable artifact is present), absent (asked for and not produced: scored fail) or na with a reason.
 * `extra.answerKey` is the task's answer key text, null when it has none (undefined: not known, as before D-330). A criterion
 * marked needsAnswerKey is n/a without one, and one marked needsDiagram is n/a when no present document holds a diagram.
 */
function applicability(pack, task, files, extra = {}) {
  const art = artifactStates(pack, task, files, extra);
  const drawn = (c) => c.appliesTo.some((t) => art.state[t]?.s === 'present' && (art.haveOf[t] ?? []).some((f) => hasDiagram(f.text)));
  const decide = (c) => {
    const states = c.appliesTo.map((t) => art.state[t]);
    if (states.some((x) => x.s === 'present')) {
      if (c.needsAnswerKey && extra.answerKey === null) return { status: 'na', reason: 'the task has no answer key to grade against' };
      if (c.needsDiagram && !drawn(c)) return { status: 'na', reason: 'the document has no diagram' };
      return { status: c.auto ? 'auto' : 'judged' };
    }
    const gone = states.find((x) => x.s === 'absent');
    if (gone) return { status: 'absent', reason: gone.reason };
    const undeclared = [...new Set(c.appliesTo.filter((t) => art.state[t].s === 'undeclared').map((t) => art.state[t].label ?? t))];
    const other = [...new Set(c.appliesTo.filter((t) => art.state[t].s !== 'undeclared').map((t) => art.state[t].reason))];
    const list = undeclared.length > 2 ? `any of ${undeclared.join(', ')}` : undeclared.join(' or ');
    const asked = undeclared.length ? [`the task does not ask for ${list}`] : [];
    return { status: 'na', reason: [...asked, ...other].join('; ') };
  };
  return { ...art, criteria: pack.criteria.map((c) => ({ criterion: c, ...decide(c), ...(c.auto ? { text: autoTextFor(art, c) } : {}) })) };
}

// The text a counted criterion reads, built from the files of every artifact type it applies to that is present.
function autoTextFor(art, criterion) {
  const rels = new Set();
  for (const t of criterion.appliesTo) if (art.state[t]?.s === 'present') for (const f of art.haveOf[t] ?? []) rels.add(f.rel);
  const source = DETECTOR_SOURCE[criterion.auto.detector];
  if (source === 'added-code') return addedCodeOf(art.stats, [...rels]);
  if (source === 'test-diff') return testDiffOf(art.stats, [...rels].filter(isTestPath), art.deletedTests);
  return proseOf(art.stats, [...rels], { tables: source === 'prose-tables' });
}

module.exports = { isTestPath, isCode, isReadme, hasDiagram, declaredArtifacts, artifactStates, applicability };
