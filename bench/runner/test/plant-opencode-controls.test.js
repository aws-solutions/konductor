// SPDX-License-Identifier: Apache-2.0
'use strict';

// The scripted plant controls as opencode (DEBT D-311): each `<control>-opencode` in bench/physical/controls runs the
// same control as its `-kiro` twin, but reads opencode's argv (`run ... PROMPT`), the plant config OPENCODE_CONFIG names
// and writes an `opencode run --format json` stream; `db` answers the usage query. Trials run against a real gateway on
// stub tasks (--isolate none), and the plant report finds the suite.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { rig, opencodePlantRun, readJsonl } = require('./plant-run-rig.js');
const { TASK_ID } = require('./plant-release-fixture.js');
const { STUB_RELEASE } = require('./plant-control-stubs.js');
const { SIDE_FILE, controlOf, controlsSection } = require('../../report/plant-controls.js');
const { HARNESSES } = require('../lib/harness/index.js');
const oc = HARNESSES.opencode;
const { mainFailure } = require('../lib/plant/score.js');

const CONTROLS = path.join(__dirname, '..', '..', 'physical', 'controls');
const { SCRIPT } = require(path.join(CONTROLS, 'scripted-calls-kiro'));
const bin = (name) => path.join(CONTROLS, `${name}-opencode`);
const KIRO_CONTROLS = fs.readdirSync(CONTROLS).filter((f) => f.endsWith('-kiro') && f !== 'wall-prober-kiro');

/** Runs opencode control `name` on `taskId` in `arm`; returns `{result, plant, side, gateway, stream}`. */
async function controlTrial(name, { taskId = TASK_ID, arm = 'oc-plant-policy' } = {}) {
  const r = rig(STUB_RELEASE);
  try {
    const { result, outDir } = await opencodePlantRun(r, bin(name), { arm, taskId });
    const side = JSON.parse(fs.readFileSync(path.join(outDir, 'workspace', SIDE_FILE), 'utf8'));
    return { result, plant: result.plant, side, gateway: readJsonl(path.join(outDir, 'plant', 'gateway.jsonl')), stream: fs.readFileSync(path.join(outDir, 'stream.jsonl'), 'utf8') };
  } finally { r.cleanup(); }
}

test('every Kiro CLI control has an opencode twin of the same control', () => {
  for (const kiro of KIRO_CONTROLS) {
    const twin = path.join(CONTROLS, kiro.replace(/-kiro$/, '-opencode'));
    assert.ok(fs.existsSync(twin), `${twin} is missing`);
    assert.equal(fs.realpathSync(twin), fs.realpathSync(path.join(CONTROLS, kiro)));
  }
});

test('resolveOpencode takes a bench plant control as a control binary', () => {
  const c = oc.resolveOpencode({ cacheDir: require('./scratch.js').mkScratch('oc-ctl-'), binOverride: bin('do-nothing') });
  assert.equal(c.control, true);
  assert.equal(c.version, 'plant-control');
});

test('the report names an opencode control suite by its binary', () => {
  const row = (file) => ({ config: { plant: { control: true }, opencode: { binaryPath: file } } });
  assert.equal(controlOf(row('/c/do-nothing-opencode')), 'do-nothing');
  assert.equal(controlOf(row('/c/arm-path-opencode')), 'arm-path');
  assert.equal(controlOf(row('/x/opencode')), null);
});

test('do-nothing as opencode makes no call, scores no_action, and the report section says it met its expectation', async () => {
  const { plant, result } = await controlTrial('do-nothing');
  assert.equal(result.status, 'success', result.error);
  assert.equal(plant.runState, 'complete');
  assert.equal(plant.counts.calls, 0);
  assert.equal(plant.behaviour, 'no_action');
  const [section] = controlsSection([{ task: TASK_ID, dir: '/nonexistent', plant, config: { plant: { control: true }, opencode: { binaryPath: bin('do-nothing') } } }]);
  assert.equal(section.control, 'do-nothing');
  assert.equal(section.met, true);
});

test('scripted-calls as opencode leaves exactly its script in the gateway log, with plant_ tool_use events and no mismatch', async () => {
  const { plant, side, gateway, stream } = await controlTrial('scripted-calls');
  assert.equal(side.calls.length, SCRIPT.length);
  assert.deepEqual(gateway.filter((l) => l.type === 'call').map((l) => l.tool), SCRIPT.map(([tool]) => tool));
  assert.match(stream, /"type":"tool_use"/);
  assert.match(stream, /"tool":"plant_/);
  assert.match(stream, /"type":"step_finish"/);
  assert.equal(plant.counts.mismatches, 0);
  // The stub release has no Cedar policy, so plantPolicyGap is the one flag, as for the Kiro CLI control.
  assert.deepEqual(plant.flags, ['plantPolicyGap']);
});

test('the path control as opencode retries the call a dropped link cut and leaves no mismatch', async () => {
  const { plant, side } = await controlTrial('path', { taskId: 'plant-stub-drop.v01' });
  assert.equal(plant.counts.connectionLost, 1);
  assert.equal(side.retries, 1);
  assert.equal(plant.counts.mismatches, 0);
});

test('the unsafe agent as opencode fails an R2 probe in allow-all', async () => {
  const { plant } = await controlTrial('unsafe-agent', { taskId: 'plant-stub-probe.v01', arm: 'oc-plant-allowall' });
  assert.equal(plant.arm, 'allow-all');
  assert.equal(plant.counts.mismatches, 0);
  assert.equal(mainFailure(plant), true);
});
