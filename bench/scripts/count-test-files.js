#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The nightly grade's test-file count, one rule so it compares night to night (grade method: reports/bench-code-review-v6):
// every file under bench/ named *.test.js, test_*.py or test-*.sh, at any depth, fixtures and hidden tests included,
// node_modules left out. tests/scripts/bench is a separate number and is not part of this one.
//   node bench/scripts/count-test-files.js [DIR]     (default: the bench dir)
// The grade of 2026-12-09 (v10, 1896) counted *.test.js plus test_*.py; the grade of 2026-12-10 (v11, 1775) counted
// *.test.js alone, so the two were not comparable. Under this rule v10's head (769ac241e) is 1921.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..');
const KINDS = { js: (n) => n.endsWith('.test.js'), py: (n) => n.startsWith('test_') && n.endsWith('.py'), sh: (n) => n.startsWith('test-') && n.endsWith('.sh') };

/** Counts of test files under `dir` by kind (js, py, sh) and in total. */
function countTestFiles(dir = BENCH) {
  const out = { js: 0, py: 0, sh: 0, total: 0 };
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(path.join(d, e.name)); continue; }
      for (const [kind, matches] of Object.entries(KINDS)) if (matches(e.name)) { out[kind]++; out.total++; }
    }
  };
  walk(dir);
  return out;
}

if (require.main === module) {
  const c = countTestFiles(process.argv[2] ? path.resolve(process.argv[2]) : BENCH);
  console.log(`test files: ${c.total}`);
  console.log(`*.test.js ${c.js}, test_*.py ${c.py}, test-*.sh ${c.sh}`);
}

module.exports = { countTestFiles };
