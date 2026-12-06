// SPDX-License-Identifier: Apache-2.0
'use strict';

// The two worked task packs in docs/bring-your-own-tasks.md load through the real task loader, fail on the untouched
// fixture and pass once solved, so the guide's examples cannot drift from the task format.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { loadTasks, BENCH_DIR } = require('../lib/tasks.js');
const { runChecks } = require('../lib/checks.js');

const PACKS = path.join(BENCH_DIR, 'docs', 'examples', 'task-packs');
const SOLVE = {
  'csv-total': (dir) => fs.writeFileSync(path.join(dir, 'total.txt'), '42\n'),
  'fix-range': (dir) => {
    const f = path.join(dir, 'range.js');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('i < n', 'i <= n'));
  },
};

/** Copies a task's fixture to a fresh temp dir, applies `change` to it, and returns how many checks passed of how many. */
function scoreCopy(task, change) {
  const dir = mkScratch(`bench-pack-${task.id}-`);
  try {
    fs.cpSync(task.fixtureDir, dir, { recursive: true });
    change(dir);
    const results = runChecks(dir, task.checks, { pristineDir: task.fixtureDir });
    return { passed: results.filter((r) => r.passed).length, total: results.length };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

for (const id of Object.keys(SOLVE)) {
  test(`example pack ${id} loads, fails untouched and passes solved`, () => {
    const tasks = loadTasks(BENCH_DIR, { extraDirs: [path.join(PACKS, id)] });
    const task = tasks.get(id);
    assert.ok(task, `${id} not loaded`);
    assert.equal(task.fixtureDir, path.join(PACKS, id, 'fixtures', id));
    const untouched = scoreCopy(task, () => {});
    assert.ok(untouched.passed < untouched.total, `${id}: every check passed on the untouched fixture`);
    const solved = scoreCopy(task, SOLVE[id]);
    assert.equal(solved.passed, solved.total, `${id}: a solved copy failed a check`);
  });
}
