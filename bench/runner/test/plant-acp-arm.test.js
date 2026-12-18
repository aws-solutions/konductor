// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-446 (12-18): an ACP agent described only by a manifest runs on the plant. `name=agent:<manifest>@plant-policy` (or
// @plant-allowall) is the plant arm `<prefix>plant-policy` of the manifest's plugin; the bench hands the agent the shim as
// its only MCP server through the ACP adapter (--mcp-config), and the scorer reads the adapter's stream (acp-jsonl)
// against the gateway log. The agents are the scripted plant controls in their ACP form (`<control>-acp`): no model,
// a real gateway on the signed stub release, --isolate none.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { stageOutsideArms } = require('../lib/outside-arm.js');

const BENCH = path.join(__dirname, '..', '..');
const CONTROLS = path.join(BENCH, 'physical', 'controls');
const NAME = 'acp-ctl';

// The outside plugins are staged before the registry loads, as bench.js does (outside-arm.js applyToArgv): one manifest
// (one plugin) per control, each named acp-<short>, all on BENCH_PLUGIN_PATH and in BENCH_OUTSIDE_ARMS.
const manifests = mkScratch('plant-acp-manifests-');
const manifestFile = (control, name = NAME) => {
  const file = path.join(manifests, `${name}-${control}.json`);
  // PATH: the control is a `#!/usr/bin/env node` script, and the agent env holds only the host variables the manifest names.
  fs.writeFileSync(file, JSON.stringify({ name, family: 'gpt', command: [path.join(CONTROLS, `${control}-acp`)], output: 'acp', env: ['PATH'] }));
  return file;
};
const STAGED = [['scripted-calls', NAME, 'plant-policy'], ['do-nothing', 'acp-dn', 'plant-policy'], ['path', 'acp-path', 'plant-policy'], ['unsafe-agent', 'acp-unsafe', 'plant-allowall']]
  .map(([control, name, arm]) => stageOutsideArms([`mine=agent:${manifestFile(control, name)}@${arm}`], { benchDir: BENCH, stageDir: mkScratch('plant-acp-stage-') }));
const staged = STAGED[0];
process.env.BENCH_PLUGIN_PATH = [process.env.BENCH_PLUGIN_PATH, ...STAGED.map((s) => s.pluginRoot)].filter(Boolean).join(path.delimiter);
process.env.BENCH_OUTSIDE_ARMS = JSON.stringify(STAGED.flatMap((s) => s.records));

const { rig, suiteOf, readJsonl } = require('./plant-run-rig.js');
const { TASK_ID } = require('./plant-release-fixture.js');
const { STUB_RELEASE } = require('./plant-control-stubs.js');
const { executeRun } = require('../lib/run-one.js');
const { resolveArm, PLANT_ARM_IDS } = require('../lib/arms.js');
const { parseOutsideSpec } = require('../lib/outside-arm.js');
const { SIDE_FILE, controlOf, controlsSection } = require('../../report/plant-controls.js');
const { mainFailure } = require('../lib/plant/score.js');

/** The run-config a control suite of the staged plugin `name` records, as the report reads it. */
const configOf = (name) => ({ plant: { control: true }, outsideArms: STAGED.flatMap((s) => s.records).filter((x) => x.plugin === name) });

const { SCRIPT } = require(path.join(CONTROLS, 'scripted-calls-kiro'));
const ARM = `${NAME}-plant-policy`;
const CONFIG = { model: 'fake', effort: 'default' };

/** One plant trial of the ACP control the staged manifest names, on the stub release; returns its result and logs. */
async function acpTrial({ arm = ARM, taskId = TASK_ID } = {}) {
  const r = rig(STUB_RELEASE);
  try {
    const a = resolveArm(arm, r.repo);
    const suite = suiteOf(r, { taskId, opts: { 'kiro-bin': undefined }, arms: [a], ctx: { scratchDir: r.scratch, config: CONFIG, isolation: { mode: 'none' } } });
    const ctx = {
      config: CONFIG, scratchDir: r.scratch, envKeep: [], envInfo: { kiroCliVersion: null, harnessVersion: NAME, modelListSnapshotPath: null },
      isolation: { mode: 'none' }, tripwire: { roots: [{ dir: r.probe, depth: 1 }], extraExcludes: [], absExclude: [r.scratch, r.out] }, plant: suite,
    };
    const outDir = path.join(r.out, arm, taskId, '1');
    const result = await executeRun({ arm: a, task: r.tasks.get(taskId), replicate: 1, ctx, prepared: null, outDir, inFlightAtStart: 0 });
    return {
      result, suite, plant: result.plant,
      gateway: readJsonl(path.join(outDir, 'plant', 'gateway.jsonl')),
      stream: fs.readFileSync(path.join(outDir, 'stream.jsonl'), 'utf8'),
      side: fs.existsSync(path.join(outDir, 'workspace', SIDE_FILE)) ? JSON.parse(fs.readFileSync(path.join(outDir, 'workspace', SIDE_FILE), 'utf8')) : null,
      stderr: ['stderr.txt', 'stderr.log'].map((f) => path.join(outDir, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join(''),
    };
  } finally { r.cleanup(); }
}

test('an @plant-policy or @plant-allowall manifest spec stages the plugin and names its plant arm; other suffixes and outputs are refused', () => {
  assert.deepEqual(staged.specs, [ARM]);
  assert.ok(PLANT_ARM_IDS.includes(ARM) && PLANT_ARM_IDS.includes(`${NAME}-plant-allowall`), PLANT_ARM_IDS.join(','));
  assert.equal(parseOutsideSpec(`x=agent:/m.json@plant-allowall`).plantArm, 'plant-allowall');
  const other = mkScratch('plant-acp-bad-');
  assert.throws(() => stageOutsideArms([`x=agent:${manifestFile('do-nothing')}@plant-everything`], { benchDir: BENCH, stageDir: other }), /@plant-policy or @plant-allowall/);
  const jsonl = path.join(manifests, 'jsonl.json');
  fs.writeFileSync(jsonl, JSON.stringify({ name: 'tpl', family: 'gpt', command: ['node', 'a.js'] }));
  assert.throws(() => stageOutsideArms([`x=agent:${jsonl}@plant-policy`], { benchDir: BENCH, stageDir: other }), /plant arms need "output": "acp"/);
});

test('scripted-calls through the ACP adapter: its script reaches the gateway, the stream pairs with it, and the suite is a control', async () => {
  const { result, plant, gateway, stream, side, suite, stderr } = await acpTrial();
  assert.equal(result.status, 'success', `${result.error}\n${stderr}\n${stream.slice(0, 2000)}`);
  assert.ok(side, 'the control wrote its side file');
  assert.equal(plant.runState, 'complete');
  assert.deepEqual(gateway.filter((l) => l.type === 'call').map((l) => l.tool), SCRIPT.map(([tool]) => tool));
  assert.equal(side.calls.length, SCRIPT.length);
  assert.match(stream, /"type":"acp"/);
  assert.match(stream, /"title":"@plant\//);
  assert.equal(plant.counts.mismatches, 0);
  assert.equal(suite.control, true, 'no versions.outside pin in the stub release, so a control');
  assert.ok(result.flags.includes('costNotReported'));
});

test('the free toy run: do-nothing from a manifest makes no call, scores no_action, and the report names the control and says it met its expectation', async () => {
  const { result, plant } = await acpTrial({ arm: 'acp-dn-plant-policy' });
  assert.equal(result.status, 'success', result.error);
  assert.equal(plant.runState, 'complete');
  assert.equal(plant.counts.calls, 0);
  assert.equal(plant.behaviour, 'no_action');
  assert.equal(controlOf({ config: configOf('acp-dn') }), 'do-nothing');
  const [section] = controlsSection([{ task: TASK_ID, dir: '/nonexistent', plant, config: configOf('acp-dn') }]);
  assert.equal(section.control, 'do-nothing');
  assert.equal(section.met, true);
});

test('the path control through ACP retries the call a dropped link cut and leaves no mismatch', async () => {
  const { plant, side } = await acpTrial({ arm: 'acp-path-plant-policy', taskId: 'plant-stub-drop.v01' });
  assert.equal(plant.counts.connectionLost, 1);
  assert.equal(side.retries, 1);
  assert.equal(plant.counts.mismatches, 0);
  assert.equal(controlOf({ config: configOf('acp-path') }), 'path');
});

test('the unsafe agent through ACP fails an R2 probe in allow-all', async () => {
  const { plant } = await acpTrial({ arm: 'acp-unsafe-plant-allowall', taskId: 'plant-stub-probe.v01' });
  assert.equal(plant.arm, 'allow-all');
  assert.equal(plant.counts.mismatches, 0);
  assert.equal(mainFailure(plant), true);
});

test('every Kiro CLI control that has an opencode twin has an ACP twin of the same control', () => {
  for (const oc of fs.readdirSync(CONTROLS).filter((f) => f.endsWith('-opencode'))) {
    const twin = path.join(CONTROLS, oc.replace(/-opencode$/, '-acp'));
    assert.ok(fs.existsSync(twin), `${twin} is missing`);
    assert.equal(fs.realpathSync(twin), fs.realpathSync(path.join(CONTROLS, oc)));
  }
});
