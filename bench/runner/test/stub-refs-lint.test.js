// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-036 / D-433: scripts that moved into the pack or to authoring/ and core/stats/ leave a short stub at the old path, so old callers keep
// working until the stubs go (step 7). A doc or a new caller that names a stub path teaches the old path again and makes that removal
// larger. Names of stub paths fail, except the per-file counts in stub-refs-baseline.json: code that must keep the old path until
// every pinned study checkout older than 2026-12-09 is reported (it reads the old path inside that checkout). The baseline only shrinks.
// shortcut: a path built from parts (path.join('scenarios', name)) is not seen; step 7 removes the stubs and the tests find the rest.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', 'history', 'packs']);
const SKIP_FILES = new Set(['BACKLOG.md', 'DEBT.md', 'runner/test/authoring-stubs.test.js', 'runner/test/moved-stubs.test.js', 'runner/test/stub-refs-lint.test.js', 'runner/test/stub-refs-baseline.json']);
const STUB_MARK = /stub keeps the old path|\bmoved\(|moved to bench\//;
const SCANNED = /\.(js|sh|md|json|yml)$/;

/** True when `text` is a stub: at most 8 lines and one of the moved-script markers. */
function isStub(text) {
  return text.trimEnd().split('\n').length <= 8 && STUB_MARK.test(text);
}

/** Every file under `dir` (relative to BENCH, with / separators), skipping the folders that hold history, the pack and installs. */
function listFiles(dir = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(BENCH, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out.push(...listFiles(rel)); } else out.push(rel);
  }
  return out;
}

/** The old paths (relative to bench/) that are stubs now. */
function stubPaths(files) {
  return files.filter((f) => /\.(js|sh)$/.test(f) && isStub(fs.readFileSync(path.join(BENCH, f), 'utf8')));
}

/**
 * Number of lines of `text` that name one of `stubs`: as `bench/<path>`, or, for the stubs under scenarios/, as `scenarios/<name>.js`
 * not preceded by a path part (so packs/konductor/scenarios/<name>.js is never a hit).
 */
function stubRefs(text, stubs) {
  const end = '(?![A-Za-z0-9_])'; // protocol.js, not protocol.json
  const patterns = stubs.map((s) => {
    const p = s.replace('.', '\\.');
    return s.startsWith('scenarios/') ? new RegExp(`bench/${p}${end}|(?<!konductor/)(?<![A-Za-z0-9_-])${p}${end}`) : new RegExp(`bench/${p}${end}`);
  });
  return text.split('\n').filter((line) => patterns.some((re) => re.test(line))).length;
}

test('isStub: a short moved-script file is a stub, a real script that mentions the word is not', () => {
  assert.ok(isStub("'use strict';\n// Moved to bench/core/stats/protocol.js (B-035). This stub keeps the old path working until the stubs are removed (step 7).\nmodule.exports = require('../core/stats/protocol.js');\n"));
  assert.ok(isStub("'use strict';\nrequire('../runner/lib/moved.js')('tasks/x.js', 'packs/konductor/tasks/x.js');\nmoved(1, 2);\n"));
  assert.ok(!isStub(`${'// line\n'.repeat(12)}// a stub keeps the old path\n`));
});

test('stubRefs: names a stub as bench/<path> or scenarios/<name>.js, and not the pack copy of the same name', () => {
  const stubs = ['scenarios/protocol.js', 'tasks/validate-tasks.js'];
  assert.equal(stubRefs('see bench/scenarios/protocol.js and scenarios/protocol.js', stubs), 1, 'one line, counted once');
  assert.equal(stubRefs('node bench/tasks/validate-tasks.js\nnode bench/tasks/validate-tasks.js', stubs), 2);
  assert.equal(stubRefs('bench/packs/konductor/scenarios/protocol.js', stubs), 0);
  assert.equal(stubRefs('packs/konductor/tasks/validate-tasks.js', stubs), 0);
  assert.equal(stubRefs('bench/core/stats/protocol.js', stubs), 0);
  assert.equal(stubRefs("contentLock: 'scenarios/protocol.json'", stubs), 0, 'a longer name (a .json file) is not the stub');
  assert.equal(stubRefs("const p = require('../../scenarios/protocol.js');", stubs), 1, 'a relative require counts');
  assert.equal(stubRefs("require('../packs/konductor/scenarios/protocol.js')", stubs), 0);
});

test('no doc or caller names a stub path beyond stub-refs-baseline.json, and the baseline only shrinks', () => {
  const files = listFiles();
  const stubs = stubPaths(files);
  assert.ok(stubs.length >= 20, `found only ${stubs.length} stubs`);
  const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'stub-refs-baseline.json'), 'utf8')).files;
  const found = {};
  for (const f of files) {
    if (SKIP_FILES.has(f) || stubs.includes(f) || !SCANNED.test(f)) continue;
    const n = stubRefs(fs.readFileSync(path.join(BENCH, f), 'utf8'), stubs);
    if (n) found[f] = n;
  }
  const over = Object.entries(found).filter(([f, n]) => n > (baseline[f] ?? 0)).map(([f, n]) => `${f}: ${n} lines name a stub path (allowed ${baseline[f] ?? 0}); name the new path`);
  const stale = Object.entries(baseline).filter(([f, n]) => (found[f] ?? 0) < n).map(([f, n]) => `${f}: baseline ${n}, found ${found[f] ?? 0}; lower the baseline`);
  assert.deepEqual([...over, ...stale], []);
});
