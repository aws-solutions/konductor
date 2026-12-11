// SPDX-License-Identifier: Apache-2.0
// DEBT D-400: `--resume` alone keeps an errored cell and exits 0, so a launcher that resumes a stopped run with it
// would mark a run done that never finished. Every ops launcher that adds --resume must add --resume-errors too.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', 'ops', 'workspace');

/** Lines of a shell script that put the bare --resume flag on a bench argument list. */
function resumeLines(file) {
  return fs.readFileSync(path.join(DIR, file), 'utf8').split('\n')
    .map((text, i) => ({ text, n: i + 1 }))
    .filter((l) => /A\+=\(.*--resume\b/.test(l.text) && !l.text.trim().startsWith('#'));
}

test('every launcher that resumes a run also redoes its errored cells', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sh'));
  let seen = 0;
  for (const f of files) {
    for (const l of resumeLines(f)) {
      seen++;
      assert.match(l.text, /--resume --resume-errors/, `${f}:${l.n} resumes without --resume-errors`);
    }
  }
  assert.ok(seen >= 8, `expected the known resume sites, found ${seen}`);
});
