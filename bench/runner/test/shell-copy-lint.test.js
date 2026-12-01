// SPDX-License-Identifier: Apache-2.0
'use strict';

// Shell copy lint (D-337): an ops workspace script that defines a helper another script already defines is a copy.
// Copies drift: spend math in six scripts read six ledgers their own way (D-302, D-336, D-216 found the same class).
// A name defined in more files than shell-copy-lint-baseline.json allows fails; the baseline only shrinks.
// Shared helpers go in a sourced lib (`ops/lib.sh`, `ops/workspace/debt-batch/lib.sh`) instead.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', 'ops', 'workspace');
// Every script has its own entry point and help text, and every debt-batch script its own batch_plan and batch_run (the
// hooks debt-batch/lib.sh calls); those names are not copies.
const OWN = new Set(['main', 'usage', 'batch_plan', 'batch_run']);

/**
 * Lists the function names a bash source defines at the start of a line (`name() {`).
 * @param {string} src - the script text
 * @returns {string[]} each name once
 */
function shellFunctions(src) {
  const names = new Set();
  for (const m of src.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)\(\)\s*\{/gm)) names.add(m[1]);
  return [...names];
}

/**
 * Lists the ops workspace scripts to check: every `.sh` under ROOT except the stub tests (`test-*.sh`), whose
 * fakes stand in for the real helpers on purpose.
 * @param {string} dir - the folder to walk
 * @returns {string[]} absolute paths
 */
function opsScripts(dir = ROOT) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...opsScripts(p));
    else if (e.name.endsWith('.sh') && !e.name.startsWith('test-')) out.push(p);
  }
  return out;
}

/**
 * Counts, for each helper name, how many scripts define it, keeping only names defined in two or more.
 * @param {string[]} files - script paths
 * @returns {Record<string, number>} name to file count
 */
function copies(files) {
  const n = {};
  for (const f of files) {
    for (const name of shellFunctions(fs.readFileSync(f, 'utf8'))) if (!OWN.has(name)) n[name] = (n[name] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(n).filter(([, c]) => c > 1).sort(([a], [b]) => a.localeCompare(b)));
}

test('shellFunctions: finds line-start definitions once, not calls or indented text', () => {
  const src = ['spent_of() {', '  echo "fake() { x; }"', '}', 'calc() { echo; }', 'calc() { echo 2; }', 'spent_of usd'].join('\n');
  assert.deepEqual(shellFunctions(src).sort(), ['calc', 'spent_of']);
});

test('shell copy lint: no ops helper defined in more scripts than the baseline, and the baseline only shrinks', () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'shell-copy-lint-baseline.json'), 'utf8')).names;
  const now = copies(opsScripts());
  const over = Object.entries(now).filter(([k, c]) => c > (baseline[k] || 1)).map(([k, c]) => `${k}: in ${c} scripts, baseline ${baseline[k] || 1}`);
  assert.deepEqual(over, [], 'source the helper from a shared lib instead of copying it');
  const stale = Object.entries(baseline).filter(([k, c]) => (now[k] || 1) < c).map(([k, c]) => `${k}: baseline ${c}, now ${now[k] || 1}`);
  assert.deepEqual(stale, [], 'lower these counts in shell-copy-lint-baseline.json');
});
