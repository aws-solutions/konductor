// SPDX-License-Identifier: Apache-2.0
'use strict';

// What in an agent's final message names its arm, and the removal of it (D-323, D-324). Konductor's protocol lines
// (`Orchestration:`, `Plan: solo`, `Plan changed:`, `Skills:`, `Review gate:`, `UNRESOLVED:`) and its talk about its own review
// process ("a reviewer found...", "the re-review passed") tell a judge which arm made the work (study v4: 36 of 39 adaptive
// bundles before the fix, 7 of 43 after the protocol lines went). The bundle shows the last message only (a stream reader
// `lastMessage`), strips these forms from it for every arm the same way (stripProtocolLines), and checks what is left
// (armMarkers). A judge pass refuses to start on a bundle that still has a cue (assertBlind).

const { DEFAULT_REDACTIONS, compileRedactions } = require('./redact.js');

// A work-log line of a tool only konductor's install has: in study v4, 22 of 37 adaptive blind bundles showed
// `- Tool Load: ...` and no vanilla bundle did (rating-sheet review 2026-11-30). toolcalls.js leaves these calls out.
const ARM_TOOL_NAMES = ['Tool Load', 'load_resource', 'get_skill_placeholder', 'job_cancel'];
const ARM_TOOL = new RegExp(`^[ \\t]*- (?:${ARM_TOOL_NAMES.join('|')}):`, 'm');

// A tagged line may carry markdown emphasis or a list bullet: `**Review gate:** ran x`, `- UNRESOLVED: y`.
const LEAD = '[ \\t]*(?:[-*>]\\s+)?[*_`]*';
// Header lines that a vanilla agent could write for another reason are matched in konductor's own form only: bare, and `Plan:`
// only with solo or team after it. A vanilla bullet such as `- **Plan:** docs/plan.md` stays.
const HEADER_LINE = new RegExp(`^[ \\t]*(?:(?:Orchestration|Skills)[ \\t]*:|Plan[ \\t]*:[ \\t]*(?:solo|team)\\b).*(?:\\r?\\n|$)`, 'gim');
const TAGGED_LINE = new RegExp(`^${LEAD}(?:Plan changed|Review gate)[*_\`]*[ \\t]*:.*(?:\\r?\\n|$)`, 'gim');
// UNRESOLVED names an open finding, which is content: only its label and a parenthesis after it go.
const UNRESOLVED_LABEL = new RegExp(`^(${LEAD})UNRESOLVED[*_\`]*(?:[ \\t]*\\([^)\\n]*\\))?[ \\t]*:[ \\t]*`, 'gm');
const LEFTOVER = [HEADER_LINE, TAGGED_LINE, new RegExp(`^${LEAD}UNRESOLVED\\b`, 'm')];
// A line that starts with a colon is what a deleted word leaves in prose. In code it is a ternary branch, so only prose is checked.
const STRAY_COLON = /^[ \t]*:[ \t]/m;
// Talk about konductor's own review process, and the empty `` a deleted agent name leaves in a sentence. `review` alone is not here: review tasks use the word for the work itself.
const PROCESS = /\b(?:re-?review(?:s|ed|ers?)?|reviewers?|review (?:gates?|(?:fix )?rounds?|ceilings?|exemptions?)|(?:first|second|third|separate) review(?:ed)?|exemptions?|Plan holds)\b|(?<!`)``(?!`)/i;
// The label is upper case; a vanilla message may say "unresolved points" for the same idea.
const isProcessTalk = (s) => PROCESS.test(s) || /\bUNRESOLVED\b/.test(s);
const ARM_WORDS = compileRedactions(DEFAULT_REDACTIONS);

const GATE = new RegExp(`^${LEAD}Review gate[*_\`]*[ \\t]*:`, 'i');
const PROTOCOL_START = new RegExp(`^${LEAD}(?:Orchestration|Plan changed|Plan|Skills|Review gate|UNRESOLVED)[*_\`]*[ \\t]*[:(]`, 'i');

/**
 * The lines that explain a `Review gate:` line (an agent writes why a review was skipped on the lines after it) go with
 * it, up to a blank line or the next protocol line. Only this line takes its continuation: the header lines at the top are
 * followed by the answer itself, with no blank line between.
 */
function dropGateReasons(text) {
  const out = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (GATE.test(line)) { skipping = true; continue; }
    if (skipping && line.trim() !== '' && !PROTOCOL_START.test(line)) continue;
    skipping = false;
    out.push(line);
  }
  return out.join('\n');
}

/**
 * `text` without the sentences that talk about the review process. A line keeps its other sentences; a line with none left
 * goes. The rule is the same for every arm: a vanilla message has almost none of these words.
 */
function dropProcessTalk(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!isProcessTalk(line)) { out.push(line); continue; }
    const bullet = /^([ \t]*(?:[-*>]|\d+[.)])[ \t]+)?/.exec(line)[0];
    const kept = line.slice(bullet.length).split(/(?<=[.!?])\s+(?=[A-Z`*(\-\d])/).filter((s) => !isProcessTalk(s));
    if (kept.length) out.push(bullet + kept.join(' '));
  }
  return out.join('\n');
}

const FINAL_HEAD = '## Final assistant text\n';
const AFTER_FINAL = /\n\n## (?:Conversation\n|Files created or changed \()/;

/**
 * The bundle text with the review-process sentences of its final-text section removed again. The redaction runs after
 * stripProtocolLines and leaves an empty `` where it deleted an agent name ("A `k-developer` review found..."), which only
 * this second pass can see. Everything after the section (files, work log) is left as it is.
 */
function cleanFinalSection(text) {
  if (!text.startsWith(FINAL_HEAD)) return text;
  const rest = text.slice(FINAL_HEAD.length);
  const m = AFTER_FINAL.exec(rest);
  const section = m ? rest.slice(0, m.index) : rest;
  const tail = m ? rest.slice(m.index) : '';
  return FINAL_HEAD + dropProcessTalk(section).replace(/\n{3,}/g, '\n\n').trim() + tail;
}

/**
 * `text` without konductor's protocol lines and review-process sentences. The result has no blank lines at its start or end
 * and no run of more than one blank line, so nothing shows where a line was. shortcut: a bare `Skills:` line or a sentence with
 * "reviewer" that a vanilla agent wrote itself is removed too, since the rule is the same for every arm; revisit if vanilla
 * runs start to carry such text.
 */
function stripProtocolLines(text) {
  return dropProcessTalk(dropGateReasons(String(text)).replace(HEADER_LINE, '').replace(TAGGED_LINE, '').replace(UNRESOLVED_LABEL, '$1'))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * What in a bundle text still names the arm: protocol lines, a word the redaction rules delete and, with `prose`, a line that
 * starts with a colon or a sentence about the review process. Pass `prose: true` for the agent's final text only, not for code.
 */
function armMarkers(text, { prose = false } = {}) {
  const found = [];
  const tool = ARM_TOOL.exec(text);
  if (tool) found.push(`konductor-only tool: ${tool[0].trim().slice(0, 40)}`);
  for (const re of prose ? [...LEFTOVER, STRAY_COLON] : LEFTOVER) {
    const m = new RegExp(re.source, re.flags.replace('g', '')).exec(text);
    if (m) found.push(m[0].trim().slice(0, 60));
  }
  for (const { id, re } of ARM_WORDS) {
    const m = new RegExp(re.source, re.flags.replace('g', '')).exec(text);
    if (m) found.push(`${id}: ${m[0].trim().slice(0, 40)}`);
  }
  if (prose) {
    const m = PROCESS.exec(text) ?? /\bUNRESOLVED\b/.exec(text);
    if (m) found.push(`review process: ${text.slice(Math.max(0, m.index - 20), m.index + 40).replace(/\s+/g, ' ').trim()}`);
  }
  return found;
}

/** Throws unless every item `{ armId, taskId, replicate, markers }` has no marker left: a judge pass must not start on a bundle that names its arm. */
function assertBlind(items) {
  const bad = items.filter((i) => i.markers.length);
  if (!bad.length) return;
  const shown = bad.slice(0, 5).map((i) => `${i.armId}|${i.taskId}|${i.replicate}: ${i.markers.slice(0, 2).join('; ')}`).join(' ... ');
  throw new Error(`judge bundles are not blind: ${bad.length} of ${items.length} still carry an arm cue (${shown}). Fix judge/markers.js; no judge call was made.`);
}

module.exports = { ARM_TOOL_NAMES, stripProtocolLines, cleanFinalSection, armMarkers, assertBlind };
