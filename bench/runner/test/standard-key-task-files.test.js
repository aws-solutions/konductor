// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-256: every versioned key dir `hidden/<id>-vN` of the STANDARD key audit (rewrite-standard-keys.js) has its task file
// `<id>-vN.json` beside the base task, written by make-version.js: id and version N, `hidden` pointing at the fixed key, the
// hand edit logged, the old recheck version dropped. The base task is untouched. Free, no model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SCEN = path.join(__dirname, '..', '..', 'scenarios');
const VERSIONED = /^(.+)-v(\d+)$/;

/** `[{tier, vid, base, n}]` for every hidden dir named `<base>-v<N>` in a tier dir that has a scenario.config.js. */
function keyDirs() {
  const out = [];
  for (const tier of fs.readdirSync(SCEN)) {
    const dir = path.join(SCEN, tier);
    if (!fs.existsSync(path.join(dir, 'scenario.config.js')) || !fs.existsSync(path.join(dir, 'hidden'))) continue;
    for (const vid of fs.readdirSync(path.join(dir, 'hidden'))) {
      const m = VERSIONED.exec(vid);
      if (m) out.push({ tier, vid, base: m[1], n: Number(m[2]) });
    }
  }
  return out;
}

test('every versioned key dir has its task file, made by make-version.js from an existing base', () => {
  const dirs = keyDirs();
  assert.ok(dirs.length >= 20, 'the 20 key-only fixes of the STANDARD audit are there');
  const problems = [];
  for (const { tier, vid, base, n } of dirs) {
    const file = path.join(SCEN, tier, `${vid}.json`);
    if (!fs.existsSync(file)) { problems.push(`${vid}: no task file`); continue; }
    const t = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!t.handEdited) continue; // a base task whose own name ends in -vN (t2-pr-catalog-api-v2): its key dir is its own
    const baseFile = path.join(SCEN, tier, `${base}.json`);
    if (!fs.existsSync(baseFile)) { problems.push(`${vid}: base ${base}.json is missing`); continue; }
    const b = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
    if (t.id !== vid || t.version !== n || t.hidden !== vid) problems.push(`${vid}: id, version or hidden is not ${vid}/${n}/${vid}`);
    if (t.fixture !== (b.fixture ?? base)) problems.push(`${vid}: not on the base's fixture`);
    if (t.handEdited.family !== 'claude' || t.handEdited.version !== n) problems.push(`${vid}: handEdited not logged at version ${n}`);
  }
  assert.deepEqual(problems, []);
});
