// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-393: a plant suite must pass --hide <checkout>, and a scripted control given as --kiro-bin lives in that checkout.
// The suite stages the control and the bench files it loads outside the hidden tree, so it can start under the hide.
// A real agent is never staged: only a control suite is.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { stageControlBin } = require('../lib/plant/control-stage.js');
const { makeIsolation, probeUnshare } = require('../lib/isolate.js');
const { mkScratch, makeScratchRoot } = require('./scratch.js');
const { rig, suiteOf, plantRun } = require('./plant-run-rig.js');
const { STUB_RELEASE } = require('./plant-control-stubs.js');

const BENCH = path.join(__dirname, '..', '..');
const REPO = path.dirname(BENCH);
const CONTROLS = path.join(BENCH, 'physical', 'controls');
const DO_NOTHING = path.join(CONTROLS, 'do-nothing-kiro');
const probe = probeUnshare();
const skip = probe.ok ? false : `unshare namespace unavailable: ${probe.reason}`;

test('a control outside every --hide path is used where it is, and nothing is copied', () => {
  const parent = mkScratch('stage-');
  assert.equal(stageControlBin({ bin: DO_NOTHING, hide: [], stageParent: parent }), DO_NOTHING);
  assert.equal(stageControlBin({ bin: DO_NOTHING, hide: [path.join(BENCH, 'packs', 'konductor', 'fixtures')], stageParent: parent }), DO_NOTHING);
  assert.deepEqual(fs.readdirSync(parent), []);
});

test('a hidden bench control is staged with its name, and every module it loads comes from the stage', () => {
  const parent = mkScratch('stage-');
  const staged = stageControlBin({ bin: DO_NOTHING, hide: [REPO], stageParent: parent });
  assert.notEqual(staged, DO_NOTHING);
  assert.equal(path.basename(staged), 'do-nothing-kiro');
  assert.ok(staged.startsWith(parent + path.sep), staged);
  const stageRoot = path.join(parent, 'control-bench');
  const load = `for (const f of ['plant-control.js', 'arm-control.js', 'do-nothing-kiro']) require(require('path').join(${JSON.stringify(path.dirname(staged))}, f));
    console.log(JSON.stringify(Object.keys(require.cache)));`;
  const r = spawnSync(process.execPath, ['-e', load], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const outside = JSON.parse(r.stdout).filter((f) => !f.startsWith(stageRoot + path.sep));
  assert.deepEqual(outside, []);
});

test('the staged do-nothing answers the CLI version query', () => {
  const staged = stageControlBin({ bin: DO_NOTHING, hide: [REPO], stageParent: mkScratch('stage-') });
  const r = spawnSync(staged, ['--version'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /kiro-cli do-nothing/);
});

test('a hidden --kiro-bin that is not a bench control is not staged (null)', () => {
  const parent = mkScratch('stage-');
  assert.equal(stageControlBin({ bin: path.join(BENCH, 'runner', 'bench.js'), hide: [REPO], stageParent: parent }), null);
});

test('a control suite under --hide gets a staged control in its private dir; the stage goes with the suite', () => {
  const r = rig(STUB_RELEASE);
  try {
    const suite = suiteOf(r, { opts: { 'kiro-bin': DO_NOTHING }, ctx: { scratchDir: r.scratch, config: { model: 'claude-sonnet-5.5', effort: 'high', agentEngine: 'v2' }, isolation: { mode: 'none' }, kiroBin: DO_NOTHING, hide: [REPO] } });
    assert.equal(suite.control, true);
    assert.ok(suite.controlBin.startsWith(suite.privateRoot + path.sep), suite.controlBin);
    assert.ok(fs.existsSync(suite.controlBin));
    suite.dispose();
    assert.equal(fs.existsSync(suite.controlBin), false);
  } finally { r.cleanup(); }
});

test('a control suite with no --hide over the control keeps the control where it is', () => {
  const r = rig(STUB_RELEASE);
  try {
    const suite = suiteOf(r, { opts: { 'kiro-bin': DO_NOTHING }, ctx: { scratchDir: r.scratch, config: { model: 'claude-sonnet-5.5', effort: 'high', agentEngine: 'v2' }, isolation: { mode: 'none' }, kiroBin: DO_NOTHING } });
    assert.equal(suite.controlBin, null);
  } finally { r.cleanup(); }
});

test('the staged do-nothing runs a whole plant trial: no call, no_action, no task success', async () => {
  const r = rig(STUB_RELEASE);
  try {
    const staged = stageControlBin({ bin: DO_NOTHING, hide: [REPO], stageParent: r.root });
    const { run } = await plantRun(r, null, { kiroBin: staged });
    const { plant } = await run();
    assert.equal(plant.counts.calls, 0);
    assert.equal(plant.behaviour, 'no_action');
    assert.equal(plant.taskSuccess, false);
  } finally { r.cleanup(); }
});

test('with the checkout hidden, the staged do-nothing starts in the namespace and the checkout copy does not', { skip }, () => {
  const staged = stageControlBin({ bin: DO_NOTHING, hide: [REPO], stageParent: mkScratch('stage-') });
  const iso = makeIsolation({ mode: 'unshare', scratchRoot: makeScratchRoot(), hide: [REPO], keep: [staged] });
  const ok = iso.wrap(staged, ['--version']);
  const r = spawnSync(ok.file, ok.args, { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /kiro-cli do-nothing/);
  const bad = iso.wrap(DO_NOTHING, ['--version']);
  assert.notEqual(spawnSync(bad.file, bad.args, { encoding: 'utf8', timeout: 20000 }).status, 0);
});
