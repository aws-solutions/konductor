// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-037: report.json carries the judge family per judge, the agent's family, the A/A noise and the three-arm statistic
// with its verdict words, so a program reads them from the file instead of from report.md. All of them validate against
// bench/docs/verdict-schema.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, makeBench, makeRun } = require('./helpers.js');
const { SCHEMA, validate, parseJsonOutput } = require('./schema-validate.js');

const BENCH = path.join(__dirname, '..', 'bench.js');
const FAKE = `node ${path.join(__dirname, 'fake-judge.js')}`;
const SHA = 'a'.repeat(40);
const cli = (args) => spawnSync('node', [BENCH, ...args], { encoding: 'utf8' });

/** Runs of `arms` (three replicates each) judged by one fake judge; returns the parsed report.json. */
function reportFor(t, arms, over = () => ({})) {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bench = makeBench(path.join(root, 'bench'));
  const run = makeRun(path.join(root, 'run'), bench, arms.flatMap((arm) => [1, 2, 3].map((rep) => ({ arm, rep, credits: 1, ...over(arm) }))));
  const j = cli(['judge', '--run', run, '--bench-dir', bench, '--judges', 'gpt-test', '--allow-small-panel', '--judge-cmd', FAKE]);
  assert.equal(j.status, 0, j.stderr);
  const r = cli(['report', '--run', run, '--bench-dir', bench, '--json']);
  assert.equal(r.status, 0, r.stderr);
  return parseJsonOutput(r.stdout);
}

test('report.json names the family of each judge and of the agent', (t) => {
  const rep = reportFor(t, ['vanilla', 'k']);
  assert.deepEqual(rep.judgeFamilies, { 'gpt-test': 'gpt' });
  assert.equal(rep.agentFamily, 'claude');
  assert.deepEqual(validate(SCHEMA.$defs.report, rep), []);
});

test('report.json says when there is no A/A noise, and gives it when an A/A pair ran', (t) => {
  const none = reportFor(t, ['vanilla', 'k']);
  assert.equal(none.aaNoise.available, false);
  assert.equal(none.aaNoise.qualitySpread, null);
  assert.equal(none.aaNoise.floorPts, 5);
  const pair = reportFor(t, ['vanilla', 'k', 'k-b'], (arm) => (arm === 'vanilla' ? {} : { commitSha: SHA }));
  assert.equal(pair.aaNoise.available, true);
  assert.deepEqual(pair.aaNoise.pair, ['k', 'k-b']);
  assert.equal(typeof pair.aaNoise.qualitySpread, 'number');
  assert.deepEqual(validate(SCHEMA.$defs.report, pair), []);
});

test('verdict.json names the judge families and the agent family of each run directory', (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bench = makeBench(path.join(root, 'bench'));
  const run = makeRun(path.join(root, 'run'), bench, ['vanilla', 'k'].flatMap((arm) => [1, 2, 3].map((rep) => ({ arm, rep, credits: 1 }))));
  assert.equal(cli(['judge', '--run', run, '--bench-dir', bench, '--judges', 'gpt-test', '--allow-small-panel', '--judge-cmd', FAKE]).status, 0);
  const r = cli(['report', '--run', run, '--bench-dir', bench, '--verdict', 'platform', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const v = parseJsonOutput(r.stdout);
  assert.deepEqual(v.dirs[0].judgeFamilies, { 'gpt-test': 'gpt' });
  assert.equal(v.dirs[0].agentFamily, 'claude');
  assert.deepEqual(validate(SCHEMA.$defs.platformVerdict, v), []);
});

test('report.json carries the three-arm statistic with a verdict word per pair, null without the three arms', (t) => {
  assert.equal(reportFor(t, ['vanilla', 'k']).threeArm, null);
  const rep = reportFor(t, ['vanilla', 'konductor', 'konductor-noskills']);
  assert.ok(rep.threeArm.pairs.length >= 1);
  assert.deepEqual(rep.threeArm.arms, { vanilla: 'vanilla', konductor: 'konductor', noskills: 'konductor-noskills' });
  for (const p of rep.threeArm.pairs) {
    assert.ok(['beats by the margin', 'beats', 'loses by the margin', 'loses', 'ties', 'unsettled'].includes(p.heldOut.verdict), p.heldOut.verdict);
    assert.equal(typeof p.key, 'string');
  }
  assert.equal(rep.threeArm.margin, 5);
  assert.deepEqual(validate(SCHEMA.$defs.threeArmStatistic, rep.threeArm), []);
  assert.deepEqual(validate(SCHEMA.$defs.report, rep), []);
});
