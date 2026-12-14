// SPDX-License-Identifier: Apache-2.0
'use strict';

// Ops growth lint (DEBT D-352): the number of shell scripts under bench/ops, counted the way the bench package
// review counts them (`find bench/ops -name '*.sh' | wc -l`), may not pass the limit in ops-growth-baseline.json.
// The limit only goes down: when scripts are merged or retired, lower it to the new count. Raise it only on purpose,
// with the reason in the baseline's _comment and the D-352 row.
// Total shell lines (`lineLimit`) are capped the same way, since the script limit has no slack and growth shows only in
// lines. shortcut: unlike the script limit, the line count may sit under lineLimit without failing; lower it by hand.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');

const OPS = path.join(__dirname, '..', '..', 'ops');
const BASELINE = path.join(__dirname, 'ops-growth-baseline.json');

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

test('shellScripts: counts *.sh at any depth and nothing else', () => {
  const root = mkScratch('opsgrowth-');
  fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
  for (const f of ['x.sh', 'a/y.sh', 'a/b/z.sh', 'a/b/notes.md', 'a/run.sh.bak', 'a/lib.js']) {
    fs.writeFileSync(path.join(root, f), '');
  }
  assert.equal(shellScripts(root), 3);
});

test('shellLines: adds up the lines of every *.sh at any depth and ignores other files', () => {
  const root = mkScratch('opsgrowth-lines-');
  fs.mkdirSync(path.join(root, 'a'), { recursive: true });
  fs.writeFileSync(path.join(root, 'x.sh'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(root, 'a', 'y.sh'), 'one\n');
  fs.writeFileSync(path.join(root, 'a', 'z.sh'), '');
  fs.writeFileSync(path.join(root, 'a', 'notes.md'), 'a\nb\nc\nd\n');
  assert.equal(shellLines(root), 4);
});

test('ops growth: bench/ops shell lines stay at or under lineLimit in ops-growth-baseline.json', () => {
  const { lineLimit } = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  assert.ok(Number.isInteger(lineLimit) && lineLimit > 0, 'ops-growth-baseline.json needs an integer lineLimit');
  const lines = shellLines(OPS);
  assert.ok(lines <= lineLimit, `bench/ops has ${lines} shell lines, over the line limit of ${lineLimit}. The script limit has `
    + 'no slack, so growth shows only in lines: shorten a script or fold one into a parameterized script. Raise lineLimit '
    + 'in ops-growth-baseline.json only on purpose, with the reason there and in DEBT D-352.');
});

test('ops growth: bench/ops holds no more shell scripts than ops-growth-baseline.json allows, and the limit is the count', () => {
  const { limit } = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  const count = shellScripts(OPS);
  assert.ok(count <= limit, `bench/ops has ${count} shell scripts, over the limit of ${limit}. Fold the new launcher into a `
    + 'parameterized script that already exists (pass the study or batch name), or retire a finished one-off script. Raise the '
    + 'limit in ops-growth-baseline.json only on purpose, with the reason there and in DEBT D-352.');
  assert.equal(count, limit, `bench/ops has ${count} shell scripts, under the limit of ${limit}: lower limit in `
    + 'ops-growth-baseline.json to ' + count + ' so it cannot grow back');
});
