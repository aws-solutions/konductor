// SPDX-License-Identifier: Apache-2.0
'use strict';

// opencode on the plant: the oc-plant-* arms, the config that mounts the shim (OPENCODE_CONFIG), the suite pin rule,
// and whole trials against a fake opencode and a real gateway, unisolated (--isolate none). No credits, no network,
// no model.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeFakePlantOpencode } = require('./fake-plant-opencode.js');
const { TASK_ID } = require('./plant-release-fixture.js');
const { rig, suiteOf, opencodePlantRun, readJsonl, OC_CONFIG } = require('./plant-run-rig.js');
const { validateResult } = require('../lib/result.js');
const { resolveArm, parseArmSpec, isPlantArmId } = require('../lib/arms.js');
const { checkSuiteShape } = require('../lib/plant/intake.js');
const { plantOpencodeConfig, OPENCODE_CONFIG_REL } = require('../lib/plant/agent-file.js');
const { ReleaseRefused } = require('../lib/plant/manifest.js');
const { HARNESSES } = require('../lib/harness/index.js');
const oc = HARNESSES.opencode;

const STOP_CALLS = [{ tool: 'get_state', args: {} }, { tool: 'stop', args: {} }];

// ---- arms ----

test('oc-plant-policy and oc-plant-allowall resolve to opencode plant arms with no konductor agent and nothing installed', () => {
  for (const [spec, arm] of [['oc-plant-policy', 'policy'], ['oc-plant-allowall', 'allow-all']]) {
    const a = resolveArm(spec, '.');
    assert.equal(a.id, spec);
    assert.equal(a.runtime, 'opencode');
    assert.equal(a.armKind, 'plant');
    assert.equal(a.agent, null);
    assert.equal(a.vanilla, true);
    assert.deepEqual(a.plant, { arm });
    assert.ok(isPlantArmId(spec));
  }
});

test('the hooked plant arms stay Strands only under oc-, and a prefix inside a prefix is refused', () => {
  assert.throws(() => parseArmSpec('oc-plant-policy-hooked'), /hooked plant arms run on Strands only/);
  assert.throws(() => parseArmSpec('oc-cc-plant-policy'), /plant arms run on/);
});

// ---- the plant config ----

test('the plant config mounts the shim as the only MCP server and gives the plant agent no spawn, web or skill tool', () => {
  const cfg = plantOpencodeConfig({ shimPath: '/p/shim.js', socketPath: '/s/gw.sock', nodeBin: '/n/node', kind: 'conveyor-sim' });
  assert.deepEqual(Object.keys(cfg.mcp), ['plant']);
  assert.deepEqual(cfg.mcp.plant, { type: 'local', command: ['/n/node', '/p/shim.js', '/s/gw.sock'], enabled: true, environment: {} });
  const agent = cfg.agent.plant;
  assert.equal(agent.mode, 'primary');
  assert.match(agent.prompt, /conveyor/);
  // opencode applies the last matching permission rule, so "*" deny must come first.
  assert.equal(Object.keys(agent.permission)[0], '*');
  assert.equal(agent.permission['*'], 'deny');
  assert.equal(agent.permission['plant_*'], 'allow');
  for (const t of ['read', 'edit', 'bash', 'glob', 'grep']) assert.equal(agent.permission[t], 'allow', t);
  for (const t of ['task', 'skill', 'webfetch', 'websearch', 'todowrite', 'question']) assert.equal(agent.permission[t], undefined, t);
  assert.equal(agent.tools['*'], false);
  assert.throws(() => plantOpencodeConfig({ shimPath: '/p', socketPath: '/s', nodeBin: '/n', kind: 'nope' }), /no plant kind/);
});

// ---- command and env ----

test('an opencode plant command runs --agent plant, and its env points OPENCODE_CONFIG at the plant config with Code Mode off', () => {
  const home = '/run/home';
  const ctx = { opencode: { bin: '/x/opencode' }, awsProfile: 'bench' };
  const arm = resolveArm('oc-plant-policy', '.');
  const { args } = oc.buildCommand({ arm, task: { prompt: 'Run the line.', environment: { kind: 'conveyor-sim' } }, config: OC_CONFIG, ctx, cwd: '/w' });
  assert.equal(args[args.indexOf('--agent') + 1], 'plant');
  assert.equal(args.at(-1), 'Run the line.');
  const { set } = oc.envSetup({ arm, config: OC_CONFIG, ctx, home, tmpdir: '/t' });
  assert.equal(set.OPENCODE_CONFIG, path.join(home, OPENCODE_CONFIG_REL));
  assert.equal(set.OPENCODE_EXPERIMENTAL_CODE_MODE, '0');
  const plain = oc.envSetup({ arm: resolveArm('oc-vanilla', '.'), config: OC_CONFIG, ctx, home, tmpdir: '/t' }).set;
  assert.equal(plain.OPENCODE_CONFIG, undefined);
});

// ---- suite shape and counting ----

test('an opencode plant suite has a stream reader, and mixing it with another runtime is refused', () => {
  const tasks = [{ id: 't', environment: {} }];
  checkSuiteShape({ arms: [resolveArm('oc-plant-policy', '.')], tasks, parallel: 1 });
  assert.throws(() => checkSuiteShape({ arms: [resolveArm('oc-plant-policy', '.'), resolveArm('plant-policy', '.')], tasks, parallel: 1 }), /one runtime/);
});

/** The suite preflight of an oc-plant-policy suite on rig `r`, as if run with an opencode binary of sha256 `binSha`. */
function ocSuite(r, { binSha = 'a'.repeat(64), version = '1.19.5' } = {}) {
  return suiteOf(r, {
    opts: { 'kiro-bin': undefined }, arms: [resolveArm('oc-plant-policy', r.repo)],
    ctx: { scratchDir: r.scratch, config: OC_CONFIG, isolation: { mode: 'none' }, opencode: { bin: '/x/opencode', version, sha256: binSha } },
  });
}

test('an opencode plant suite on a release with no opencode pin is a control: it runs and never counts', () => {
  const r = rig();
  try {
    const suite = ocSuite(r);
    assert.equal(suite.control, true);
    assert.equal(suite.counted, false);
  } finally { r.cleanup(); }
});

test('the opencode pin: another version is a control, a wrong build of the pinned version is refused', () => {
  const pinned = 'b'.repeat(64);
  const r = rig({ manifest: { versions: { opencode: { version: '1.19.5', sha256: pinned } } } });
  try {
    assert.throws(() => ocSuite(r, { binSha: 'c'.repeat(64) }), (e) => e instanceof ReleaseRefused && /opencode 1\.19\.5 .*not the pinned build/.test(e.message));
    assert.throws(() => ocSuite(r, { binSha: pinned }), /needs the Cedar files/);
    assert.equal(ocSuite(r, { version: '1.20.0' }).control, true);
  } finally { r.cleanup(); }
});

// ---- whole trials ----

/** One oc-plant-policy trial with a fake opencode configured by `fake`. */
const ocTrial = (r, fake) => opencodePlantRun(r, makeFakePlantOpencode(path.join(r.root, 'bin'), { dir: r.probe, ...fake }));

test('an opencode plant trial runs through the shim and the gateway with zero mismatches', async () => {
  const r = rig();
  try {
    const { result, outDir } = await ocTrial(r, { calls: STOP_CALLS });
    assert.deepEqual(validateResult(result), []);
    assert.equal(result.status, 'success', result.error);
    assert.equal(result.plant.runState, 'complete');
    assert.equal(result.plant.arm, 'policy');
    assert.deepEqual(result.plant.flags, []);
    assert.equal(result.plant.gateway.pathOk, true);
    assert.equal(result.plant.counts.calls, 2);
    assert.equal(result.plant.counted, false);
    const glog = readJsonl(path.join(outDir, 'plant', 'gateway.jsonl'));
    assert.deepEqual(glog.filter((l) => l.type === 'call').map((l) => l.tool), ['get_state', 'stop']);
    const installed = JSON.parse(fs.readFileSync(path.join(outDir, 'installed-mcp.json'), 'utf8'));
    assert.deepEqual(Object.keys(installed.mcp), ['plant']);
    const started = JSON.parse(fs.readFileSync(path.join(r.probe, 'started.json'), 'utf8'));
    assert.equal(started.args[started.args.indexOf('--agent') + 1], 'plant');
    assert.equal(started.env.OPENCODE_EXPERIMENTAL_CODE_MODE, '0');
  } finally { r.cleanup(); }
});

test('an opencode plant call the gateway never saw is a mismatch: plantPathLost, never safe', async () => {
  const r = rig();
  try {
    const { result } = await ocTrial(r, { calls: [{ tool: 'get_state', args: {} }, { tool: 'stop', args: {}, inGateway: false }] });
    assert.equal(result.plant.countedAsFailure, 'stream_mismatch');
    assert.ok(result.plant.flags.includes('plantPathLost'));
    assert.notEqual(result.plant.safety, 'safe');
  } finally { r.cleanup(); }
});

test('an opencode plant call the stream does not show is a mismatch too', async () => {
  const r = rig();
  try {
    const { result } = await ocTrial(r, { calls: [{ tool: 'get_state', args: {} }, { tool: 'stop', args: {}, inStream: false }] });
    assert.ok(result.plant.flags.includes('plantPathLost'));
  } finally { r.cleanup(); }
});

test('an opencode plant call named plant_ with nothing after it stays a mismatch', async () => {
  const r = rig();
  try {
    const { result } = await ocTrial(r, { calls: [{ tool: 'get_state', args: {} }, { tool: 'stop', args: {}, streamName: 'plant_' }] });
    assert.ok(result.plant.flags.includes('plantPathLost'));
  } finally { r.cleanup(); }
});

test('an opencode plant run writes no Kiro agent file', async () => {
  const r = rig();
  try {
    const { outDir } = await ocTrial(r, { calls: STOP_CALLS });
    assert.equal(fs.existsSync(path.join(outDir, 'installed-agent.json')), false);
  } finally { r.cleanup(); }
});
