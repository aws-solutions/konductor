// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-039: `report --json` prints exactly one JSON object on stdout, valid against bench/docs/verdict-schema.json; the lines
// for people go to stderr. `run --json` is in plugin-template-run.test.js and `plant-report --json` in plant-report.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, makeBench, makeRun } = require('./helpers.js');
const { parseJsonOutput } = require('./schema-validate.js');

const BENCH = path.join(__dirname, '..', 'bench.js');
const cli = (args) => spawnSync('node', [BENCH, ...args], { encoding: 'utf8' });

/** A bench dir and one run dir with three replicates of vanilla and of arm k. */
function setup(t) {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bench = makeBench(path.join(root, 'bench'));
  const run = makeRun(path.join(root, 'run'), bench, ['vanilla', 'k'].flatMap((arm) => [1, 2, 3].map((rep) => ({ arm, rep, credits: 1 }))));
  return { bench, run };
}

test('report --json prints the report object alone on stdout; the text goes to stderr', (t) => {
  const s = setup(t);
  const r = cli(['report', '--run', s.run, '--bench-dir', s.bench, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = parseJsonOutput(r.stdout);
  assert.deepEqual(out, JSON.parse(fs.readFileSync(path.join(s.run, 'report.json'), 'utf8')), 'stdout is what report.json holds');
  assert.match(r.stderr, /wrote .*report\.json/);
  assert.match(r.stderr, /diligence rating:/);
  assert.doesNotMatch(r.stdout, /wrote /);
});

test('report --verdict platform --json prints the verdict object alone on stdout', (t) => {
  const s = setup(t);
  const r = cli(['report', '--run', s.run, '--bench-dir', s.bench, '--verdict', 'platform', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = parseJsonOutput(r.stdout);
  assert.equal(out.baseline, 'vanilla');
  assert.ok(Array.isArray(out.arms));
  assert.match(r.stderr, /Platform verdict against/);
});

test('report without --json still prints its text on stdout', (t) => {
  const s = setup(t);
  const r = cli(['report', '--run', s.run, '--bench-dir', s.bench]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /wrote .*report\.json/);
  assert.throws(() => JSON.parse(r.stdout));
});

test('a failed report --json prints nothing on stdout and exits non-zero', (t) => {
  const s = setup(t);
  const r = cli(['report', '--run', path.join(s.run, 'gone'), '--bench-dir', s.bench, '--json']);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
});
