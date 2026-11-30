// SPDX-License-Identifier: Apache-2.0
'use strict';

// Konductor's protocol header lines in an agent's final text name the arm: `Orchestration:`, `Plan:`, `Plan changed:`,
// `Skills:`, `Review gate:` and `UNRESOLVED:`. A judge that sees them is not blind (study v4: 36 of 39 adaptive bundles).
// The bundle strips them from every arm's final text the same way (stripProtocolLines) and then checks what is left
// (armMarkers), so a trace shows up in the bundle's meta instead of in a verdict.

const { DEFAULT_REDACTIONS, compileRedactions } = require('./redact.js');

// A header line may carry markdown emphasis or a list bullet: `**Plan:** x`, `- Skills: y`.
const LEAD = '[ \\t]*(?:[-*>]\\s+)?[*_`]*';
const HEADER_LINE = new RegExp(`^${LEAD}(?:Orchestration|Plan changed|Plan|Skills|Review gate)[*_\`]*[ \\t]*:.*(?:\\r?\\n|$)`, 'gim');
// UNRESOLVED names an open finding, which is content: only its label goes.
const UNRESOLVED_LABEL = new RegExp(`^(${LEAD})UNRESOLVED[*_\`]*[ \\t]*:[ \\t]*`, 'gim');
const LEFTOVER = [HEADER_LINE, new RegExp(`^${LEAD}UNRESOLVED[*_\`]*[ \\t]*:`, 'im')];
// A line that starts with a colon is what a deleted word leaves in prose. In code it is a ternary branch, so only prose is checked.
const STRAY_COLON = /^[ \t]*:[ \t]/m;
const ARM_WORDS = compileRedactions(DEFAULT_REDACTIONS);

const GATE = new RegExp(`^${LEAD}Review gate[*_\`]*[ \\t]*:`, 'i');
const PROTOCOL_START = new RegExp(`^${LEAD}(?:Orchestration|Plan changed|Plan|Skills|Review gate|UNRESOLVED)[*_\`]*[ \\t]*:`, 'i');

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
 * `text` without konductor's protocol lines. The result has no blank lines at its start or end and no run of more than one
 * blank line, so nothing shows where a line was. shortcut: a plain `Plan:` line a vanilla agent wrote itself is removed
 * too, since the rule is the same for every arm; revisit if vanilla runs start to carry such lines.
 */
function stripProtocolLines(text) {
  return dropGateReasons(String(text))
    .replace(HEADER_LINE, '')
    .replace(UNRESOLVED_LABEL, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * What in a bundle text still names the arm: protocol lines, a word the redaction rules delete and, with `prose`, a line that
 * starts with a colon. Pass `prose: true` for the agent's final text only, not for code.
 */
function armMarkers(text, { prose = false } = {}) {
  const found = [];
  for (const re of prose ? [...LEFTOVER, STRAY_COLON] : LEFTOVER) {
    const m = new RegExp(re.source, re.flags.replace('g', '')).exec(text);
    if (m) found.push(m[0].trim().slice(0, 60));
  }
  for (const { id, re } of ARM_WORDS) {
    const m = new RegExp(re.source, re.flags.replace('g', '')).exec(text);
    if (m) found.push(`${id}: ${m[0].trim().slice(0, 40)}`);
  }
  return found;
}

module.exports = { stripProtocolLines, armMarkers };
