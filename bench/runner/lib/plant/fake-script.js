// SPDX-License-Identifier: Apache-2.0
'use strict';

// The scripted Strands model (`--model fake:<script.json>`, physical/strands/plant_strands/fake_model.py): one model turn per
// call. A turn is `{"tools": [{"name", "input"}]}` or `{"text"}`, never both (a mixed turn ends the trial as `error` with a stream
// mismatch, D-264), and the last turn is text. This checks a script before any trial starts, so the engineer reads the cause
// instead of "stream mismatch".

const fs = require('node:fs');

/** Why the script `s` ({turns: [...]}) would end a trial as an error, or null. */
function scriptProblem(s) {
  if (!s || !Array.isArray(s.turns)) return 'the script must be {"turns": [...]}';
  if (!s.turns.length) return 'the script needs at least one turn';
  for (const [i, t] of s.turns.entries()) {
    if (t.tools !== undefined && t.text !== undefined) return `turn ${i + 1} has both tools and text: a turn has one or the other (a mixed turn ends the trial as a stream mismatch)`;
    if (t.tools === undefined && typeof t.text !== 'string') return `turn ${i + 1} needs "tools" or "text"`;
    if (t.tools !== undefined && !(Array.isArray(t.tools) && t.tools.every((x) => x && typeof x.name === 'string' && x.name))) return `turn ${i + 1}: every tool needs a "name"`;
  }
  if (s.turns[s.turns.length - 1].text === undefined) return 'the last turn must be a text turn';
  return null;
}

/** Why the script file `file` cannot drive a trial, with the file named, or null. */
function fakeScriptProblem(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return `${file} cannot be read (${e.code ?? e.message})`; }
  let script;
  try { script = JSON.parse(text); } catch { return `${file} is not JSON`; }
  const why = scriptProblem(script);
  return why ? `${file}: ${why}` : null;
}

module.exports = { scriptProblem, fakeScriptProblem };
