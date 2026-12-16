// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-016: the --help text moves from one 80 KB string in bench.js into one module per command (runner/lib/usage/). This test pins
// the text byte for byte, so the move loses nothing, and pins what a person sees: `--help` prints it on stdout and a command's
// help is the same text. After a change to the usage on purpose, set PINNED to the new line count and hash the mismatch prints.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sha256 } = require('../lib/util.js');
const { USAGE } = require('../bench.js');

const BENCH = path.join(__dirname, '..', 'bench.js');
// 12-16: cap baseline-freeze takes --vote-file FILE (was --vote FILE, which the flag parser could not pass).
const PINNED = { lines: 568, sha256: '3023f902ff56f9db0a1a20ddd6cf9d7d2d1d618fe4250ca76c49fcf715184c29' };

test('the usage text is the pinned one (B-016: moving it must not change a byte)', () => {
  assert.equal(USAGE.split('\n').length, PINNED.lines);
  assert.equal(sha256(USAGE), PINNED.sha256, `usage changed: new sha256 ${sha256(USAGE)}, ${USAGE.split('\n').length} lines`);
});

test('--help prints exactly the usage text on stdout, and starts with "Usage:"', () => {
  const r = spawnSync(process.execPath, [BENCH, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `${USAGE}\n`);
  assert.match(r.stdout, /^Usage:\n {2}node bench\/runner\/bench\.js run /);
});

test('lib/usage holds one module per block of the table and nothing else; each block is its own text, opening with its command line', () => {
  const fs = require('node:fs');
  const dir = path.join(__dirname, '..', 'lib', 'usage');
  const { BLOCKS } = require('../lib/usage/index.js');
  const names = BLOCKS.map(([name]) => name);
  assert.equal(new Set(names).size, names.length, 'a block name is used twice');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f !== 'index.js').sort(), names.map((n) => `${n}.js`).sort());
  for (const [name, text] of BLOCKS) {
    assert.equal(typeof text, 'string', name);
    assert.match(text.split('\n')[0], /^ {2}node bench\/(runner\/)?bench\.js [a-z0-9-]+/, name);
    assert.ok(!text.endsWith('\n'), `${name} ends with a newline`);
  }
});

test('every command block opens with its own "node ... <command>" line, in the order of the pinned text', () => {
  const heads = [];
  for (const l of USAGE.split('\n')) {
    const m = l.match(/^ {2}node bench\/(?:runner\/)?bench\.js ([a-z0-9-]+)/);
    if (m && heads[heads.length - 1] !== m[1]) heads.push(m[1]);
  }
  assert.deepEqual(heads, [
    'run', 'judge', 'explain', 'trace', 'refs-report', 'probe-report', 'spec-probe-check', 'spec-probe-sign', 'measures-report',
    'canary-report', 'plant-trace', 'sim', 'plant-policy-test', 'plant-host-check', 'plant-report', 'rows', 'run-row', 'report', 'report-2x2', 'contrast',
    'pr-plan', 'recheck', 'gc', 'archive', 'backfill', 'compare', 'pack', 'skills', 'scenarios', 'cap', 'calibrate', 'plugins', 'quickstart', 'init-agent', 'list-arms',
  ]);
});
