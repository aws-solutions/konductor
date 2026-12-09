// SPDX-License-Identifier: Apache-2.0
// FW-22 (DEBT D-216): a ratchet on shell functions copied between the wave entry scripts. A function whose body is the
// same text (blank space squeezed) in two or more of them is one copy too many: it belongs in a shared lib the scripts
// source. The baseline lists the copies there are now; a new copy fails, and one that goes must leave the baseline, so
// the list only shrinks. D-216 is done when the baseline is empty. No model call, no script is run.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..', '..');
// The five entry scripts D-216 names, the kit's shared lib, and the standard kit that stays.
const SCRIPTS = [
  'scripts/pilot-wave.sh', 'scripts/plant-wave.sh', 'scripts/pilot-2x2.sh', 'scripts/run-real-pilot.sh',
  'kit/2x2/run-2x2.sh', 'kit/2x2/run-2x2-kiro.sh', 'kit/2x2/lib.sh', 'packs/konductor/scenarios/konductor/standard/run-standard.sh',
];
// "name: file, file" for each function body found in more than one script, sorted. Cut it when a copy goes.
// Same name is not a copy: run-2x2.sh and run-2x2-kiro.sh keep their own stage, judge and report bodies (D-46).
const BASELINE = [
  'say: scripts/pilot-wave.sh, scripts/plant-wave.sh',
  'stop: scripts/pilot-wave.sh, scripts/plant-wave.sh',
];

/**
 * The top-level functions of a shell script as { name, body }. A function starts at `name() {` at the start of a line;
 * a one-line one ends on that line, a longer one at the first later line that is a bare `}`.
 * shortcut: line-based, not a shell parser; enough for these scripts' style. Use a parser if a script nests functions.
 */
function functionsOf(text) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^([a-z_][a-z0-9_]*)\(\) \{(.*)$/.exec(lines[i]);
    if (!m) continue;
    let body = m[2];
    if (!/\}\s*$/.test(m[2])) {
      let j = i + 1;
      while (j < lines.length && lines[j] !== '}') j++;
      body = lines.slice(i + 1, j).join('\n');
      i = j;
    }
    out.push({ name: m[1], body: body.replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/** "name: file, file" for each body that appears in two or more of `files` (paths under BENCH), sorted. */
function copiesIn(files) {
  const seen = new Map();
  for (const f of files) {
    for (const { name, body } of functionsOf(fs.readFileSync(path.join(BENCH, f), 'utf8'))) {
      const key = `${name}\u0000${body}`;
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key).add(f);
    }
  }
  return [...seen].filter(([, fs_]) => fs_.size > 1)
    .map(([key, fs_]) => `${key.split('\u0000')[0]}: ${[...fs_].sort().join(', ')}`).sort();
}

test('functionsOf reads one-line and multi-line functions and squeezes blank space', () => {
  const fns = functionsOf('a() { echo 1; }\nb() {\n  echo   2\n}\nnot_a_fn\n');
  assert.deepEqual(fns, [{ name: 'a', body: 'echo 1; }' }, { name: 'b', body: 'echo 2' }]);
});

test('no new function is copied between the wave entry scripts, and the baseline only shrinks (D-216)', () => {
  for (const f of SCRIPTS) assert.ok(fs.existsSync(path.join(BENCH, f)), `${f} is gone: take it out of SCRIPTS`);
  const now = copiesIn(SCRIPTS);
  const added = now.filter((c) => !BASELINE.includes(c));
  const gone = BASELINE.filter((c) => !now.includes(c));
  assert.deepEqual(added, [], `new copies; move the function into a shared lib the scripts source: ${added.join('; ')}`);
  assert.deepEqual(gone, [], `copies that went; cut them from BASELINE: ${gone.join('; ')}`);
});
