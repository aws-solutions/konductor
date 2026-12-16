#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The one ops counting rule, used by the ops growth lint (bench/runner/test/ops-growth-lint.test.js, DEBT D-352) and the
// nightly grade (grade method: reports/bench-code-review-v6), so the two cannot disagree: every *.sh under bench/ops at
// any depth, like `find bench/ops -name '*.sh'`. An `ops` folder elsewhere under bench/ (a scenario fixture such as
// bench/packs/.../fixtures/.../ops/scripts) is not counted. The v16 grade (2026-12-15) counted those 4 fixture scripts
// and said 72 and 14,385 where this rule says 68 and 14,369.
//   node bench/scripts/count-ops.js     prints the counts and the lint limits from ops-growth-baseline.json
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..');

/**
 * Number of entries named *.sh under `dir`, at any depth, like `find dir -name '*.sh'`: symlinks count by name
 * and are not followed, folders are walked.
 */
function shellScripts(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += shellScripts(path.join(dir, e.name));
    else if (e.name.endsWith('.sh')) n += 1;
  }
  return n;
}

/**
 * Total lines in every *.sh under `dir`, at any depth, like `find dir -name '*.sh' | xargs cat | wc -l`: a line is a
 * newline, so a file without a final newline is one short, as `wc -l` counts.
 */
function shellLines(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += shellLines(path.join(dir, e.name));
    else if (e.name.endsWith('.sh')) n += (fs.readFileSync(path.join(dir, e.name), 'utf8').match(/\n/g) || []).length;
  }
  return n;
}

/** { scripts, lines } of `bench`/ops, and { limit, lineLimit } from the lint's ops-growth-baseline.json. */
function countOps(bench = BENCH) {
  const ops = path.join(bench, 'ops');
  const { limit, lineLimit } = JSON.parse(
    fs.readFileSync(path.join(bench, 'runner', 'test', 'ops-growth-baseline.json'), 'utf8'));
  return { scripts: shellScripts(ops), lines: shellLines(ops), limit, lineLimit };
}

if (require.main === module) {
  const c = countOps();
  console.log(`ops scripts: ${c.scripts} (limit ${c.limit})`);
  console.log(`ops lines: ${c.lines} (lineLimit ${c.lineLimit})`);
}

module.exports = { shellScripts, shellLines, countOps };
