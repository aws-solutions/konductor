// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-034: bench/docs/cli-contract.md is the one place that lists the command line. Add a command or subcommand to the CLI
// without a row in that page and this test fails.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { COMMANDS, SUBCOMMANDS } = require('../lib/cli-flags.js');

const BENCH_DIR = path.join(__dirname, '..', '..');
const DOC = fs.readFileSync(path.join(BENCH_DIR, 'docs', 'cli-contract.md'), 'utf8');
const METHOD = fs.readFileSync(path.join(BENCH_DIR, 'docs', 'method.md'), 'utf8');

/** True when the doc has `name` as the first cell of a table row. */
const hasRow = (name) => DOC.split('\n').some((line) => line.startsWith(`| \`${name}\``));

test('every command the CLI accepts has a row in the contract page', () => {
  const missing = COMMANDS.filter((c) => !hasRow(c));
  assert.deepEqual(missing, [], `add a row to bench/docs/cli-contract.md for: ${missing.join(', ')}`);
});

test('every subcommand has a row named "<command> <sub>"', () => {
  const missing = Object.entries(SUBCOMMANDS).flatMap(([cmd, subs]) => subs.filter((s) => !hasRow(`${cmd} ${s}`)).map((s) => `${cmd} ${s}`));
  assert.deepEqual(missing, [], `add a row to bench/docs/cli-contract.md for: ${missing.join(', ')}`);
});

test('the six public commands have their own section', () => {
  for (const heading of ['run', 'report', 'plant-report', 'compare', 'cap keep-prune', 'judge --plan']) {
    assert.ok(DOC.includes(`\n## \`${heading}\``), `no "## \`${heading}\`" section`);
  }
});

test('the page names the exit codes, the schema and the Python client', () => {
  for (const needle of ['verdict-schema.json', 'clients/python', 'BENCH_PLUGIN_PATH', '64']) assert.ok(DOC.includes(needle), needle);
});

test('method.md links to the contract page', () => {
  assert.ok(METHOD.includes('cli-contract.md'));
});
