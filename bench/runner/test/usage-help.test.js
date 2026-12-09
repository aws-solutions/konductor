// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-016: `bench <cmd> --help` prints that command's block of the usage text, not the whole text. The full `--help` stays as
// usage-golden.test.js pins it.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { COMMANDS } = require('../lib/cli-flags.js');
const { USAGE } = require('../bench.js');
const { commandUsage } = require('../lib/usage/index.js');
const { ARM_SYNTAX } = require('../lib/arms.js');

const BENCH = path.join(__dirname, '..', 'bench.js');
const HEAD = /^ {2}node bench\/(?:runner\/)?bench\.js ([a-z0-9-]+)/;
const help = (...argv) => spawnSync(process.execPath, [BENCH, ...argv], { encoding: 'utf8' });

test('commandUsage: the lines of one command from its first line to the next command or a blank line, and null for an unknown one', () => {
  const text = ['Usage:', '  node bench/runner/bench.js a --x', '       (about a)', '  node bench/runner/bench.js a --y', '  node bench/runner/bench.js b', '', 'tail'].join('\n');
  assert.equal(commandUsage(text, 'a'), '  node bench/runner/bench.js a --x\n       (about a)\n  node bench/runner/bench.js a --y');
  assert.equal(commandUsage(text, 'b'), '  node bench/runner/bench.js b');
  assert.equal(commandUsage(text, 'c'), null);
});

test('every command has a block in the usage text, and the blocks do not overlap', () => {
  const seen = new Set();
  for (const cmd of COMMANDS) {
    const block = commandUsage(USAGE, cmd);
    assert.ok(block, `no usage block for ${cmd}`);
    for (const l of block.split('\n')) {
      const m = l.match(HEAD);
      if (m) assert.equal(m[1], cmd, `${cmd}'s block holds a line of ${m[1]}`);
    }
    assert.ok(!seen.has(block), `${cmd} repeats another block`);
    seen.add(block);
  }
});

test('<cmd> --help and -h print "Usage:", that command\'s block and nothing of another command, for every command', () => {
  for (const cmd of COMMANDS) {
    for (const flag of ['--help', '-h']) {
      const r = help(cmd, flag);
      assert.equal(r.status, 0, `${cmd} ${flag}: ${r.stderr}`);
      assert.equal(r.stderr, '', `${cmd} ${flag}`);
      assert.ok(r.stdout.startsWith(`Usage:\n${commandUsage(USAGE, cmd)}`), `${cmd} ${flag} does not open with its block`);
      for (const l of r.stdout.split('\n')) {
        const m = l.match(HEAD);
        if (m) assert.equal(m[1], cmd, `${cmd} ${flag} prints a line of ${m[1]}`);
      }
      assert.ok(r.stdout.length < USAGE.length, `${cmd} ${flag} prints the whole text`);
    }
  }
});

test('the commands that take an arm list also print the arm syntax', () => {
  for (const cmd of ['run', 'list-arms', 'pr-plan']) assert.ok(help(cmd, '--help').stdout.includes(ARM_SYNTAX), cmd);
  assert.ok(!help('judge', '--help').stdout.includes(ARM_SYNTAX));
});

test('--help, -h and help with no command, and a flag after --help, still print the whole text', () => {
  for (const argv of [['--help'], ['-h'], ['help']]) assert.equal(help(...argv).stdout, `${USAGE}\n`, argv.join(' '));
  assert.equal(help('run', '--help', '--suite', 'lite').stdout.startsWith('Usage:\n  node bench/runner/bench.js run '), true);
});
