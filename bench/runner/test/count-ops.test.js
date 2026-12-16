// SPDX-License-Identifier: Apache-2.0
'use strict';

// The one ops counting rule (bench/scripts/count-ops.js), shared by the ops growth lint and the nightly grade.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { shellScripts, shellLines, countOps } = require('../../scripts/count-ops.js');

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'count-ops.js');

test('shellScripts: counts *.sh at any depth and nothing else', () => {
  const root = mkScratch('countops-');
  fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
  for (const f of ['x.sh', 'a/y.sh', 'a/b/z.sh', 'a/b/notes.md', 'a/run.sh.bak', 'a/lib.js']) {
    fs.writeFileSync(path.join(root, f), '');
  }
  assert.equal(shellScripts(root), 3);
});

test('shellLines: adds up the lines of every *.sh at any depth and ignores other files', () => {
  const root = mkScratch('countops-lines-');
  fs.mkdirSync(path.join(root, 'a'), { recursive: true });
  fs.writeFileSync(path.join(root, 'x.sh'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(root, 'a', 'y.sh'), 'one\n');
  fs.writeFileSync(path.join(root, 'a', 'z.sh'), '');
  fs.writeFileSync(path.join(root, 'a', 'notes.md'), 'a\nb\nc\nd\n');
  assert.equal(shellLines(root), 4);
});

test('countOps: counts bench/ops only, so an ops folder elsewhere under bench (a scenario fixture) is left out', () => {
  const bench = mkScratch('countops-bench-');
  fs.mkdirSync(path.join(bench, 'ops', 'workspace'), { recursive: true });
  fs.mkdirSync(path.join(bench, 'packs', 't8', 'fixtures', 'ops', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(bench, 'ops', 'lib.sh'), 'a\nb\n');
  fs.writeFileSync(path.join(bench, 'ops', 'workspace', 'run.sh'), 'c\n');
  fs.writeFileSync(path.join(bench, 'packs', 't8', 'fixtures', 'ops', 'scripts', 'check.sh'), 'd\ne\n');
  fs.mkdirSync(path.join(bench, 'runner', 'test'), { recursive: true });
  fs.writeFileSync(path.join(bench, 'runner', 'test', 'ops-growth-baseline.json'), JSON.stringify({ limit: 2, lineLimit: 9 }));
  assert.deepEqual(countOps(bench), { scripts: 2, lines: 3, limit: 2, lineLimit: 9 });
});

test('count-ops.js prints the counts and the lint limits beside them', () => {
  const out = execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  const c = countOps();
  assert.match(out, new RegExp(`^ops scripts: ${c.scripts} \\(limit ${c.limit}\\)$`, 'm'));
  assert.match(out, new RegExp(`^ops lines: ${c.lines} \\(lineLimit ${c.lineLimit}\\)$`, 'm'));
});
