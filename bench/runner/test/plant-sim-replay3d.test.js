// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench sim --replay3d` (B-044 v2): the opt-in 3D replay inside the simulator page. Page variants and their CSP, the shared cell
// models, the --replay3d dir check, and (real headless Chromium, real MuJoCo 3.13.0 build) that the frame drawn follows the step
// the reader is on, for our arm and the SO-101. The browser tests need BENCH_MUJOCO_DIR (the unpacked @mujoco/mujoco 3.13.0
// package), Chromium and the arm Python (the SO-101 one also BENCH_ARM_SR_PYTHON) and skip without them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { arm, PYTHON } = require('./arm-python.js');
const { chrome, withPage } = require('./cdp-pipe.js');
const L = require('../../report/plant-sim/logic.js');
const { renderPage, sha256b64 } = require('../../report/plant-sim/page.js');
const { replayAssets } = require('../../report/plant-sim/index.js');
const { buildRun, shareModels } = require('../../report/plant-sim/build.js');
const { loadTasks } = require('../../report/plant-sim/scenarios.js');
const { readAssets } = require('../../report/plant-trace/replay3d/index.js');
const { pageFor } = require('../../report/plant-trace/index.js');

const MUJOCO_DIR = process.env.BENCH_MUJOCO_DIR;
const SR_PYTHON = process.env.BENCH_ARM_SR_PYTHON;
const haveMujoco = MUJOCO_DIR && fs.existsSync(path.join(MUJOCO_DIR, 'mujoco.wasm')) ? {} : { skip: 'BENCH_MUJOCO_DIR is not set to the unpacked @mujoco/mujoco 3.13.0 package' };
const real = { skip: chrome.skip || arm.skip || haveMujoco.skip };
const realSr = { skip: real.skip || (SR_PYTHON ? false : 'BENCH_ARM_SR_PYTHON is not set') };

const EMPTY = { version: 1, plants: [{ id: 'arm', label: 'Arm' }], tasks: [], runs: [], whatif: [], skipped: [], policies: {}, models: {} };

/** A fake unpacked @mujoco/mujoco package, as in plant-trace-replay3d.test.js. */
function fakeMujoco(root) {
  const dir = path.join(root, 'mujoco-pkg');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@mujoco/mujoco', version: '3.13.0' }));
  fs.writeFileSync(path.join(dir, 'mujoco.js'), 'var _s = import.meta.url;\nexport default function load() {}\n');
  fs.writeFileSync(path.join(dir, 'mujoco.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  return dir;
}

const scriptCsp = (html) => /script-src ([^;]*)/.exec(html.replaceAll('&#39;', "'"))[1];
const inlineScript = (html) => /<script>([\s\S]*?)<\/script>\s*<\/body>/.exec(html)[1];

test('without --replay3d the page has no replay markup and no eval right in its CSP; with it, only the replay variant has both', () => {
  const root = mkScratch('sim-r3d-');
  const plain = renderPage(EMPTY);
  assert.doesNotMatch(plain, /unsafe-eval|blob:|id="r3d-|Replay3d/);
  const withReplay = renderPage(EMPTY, readAssets(fakeMujoco(root)));
  assert.match(scriptCsp(withReplay), /'unsafe-eval' blob:/);
  assert.match(withReplay, /id="r3d-sim"/);
  assert.ok(withReplay.length > plain.length);
  for (const html of [plain, withReplay]) assert.ok(scriptCsp(html).includes(`'sha256-${sha256b64(inlineScript(html))}'`), 'the CSP hash is the page script\'s own');
});

test('--replay3d needs the unpacked MuJoCo 3.13.0 dir, and says so at once when it is not one', () => {
  assert.equal(replayAssets({}), null);
  assert.throws(() => replayAssets({ replay3d: true }), /--replay3d needs the unpacked/);
  assert.throws(() => replayAssets({ replay3d: mkScratch('sim-r3d-empty-') }), /cannot read package\.json/);
});

test('the cell model of a body is carried once, however many runs use it', () => {
  const run = (frames) => ({ replay: { xml: '<cell/>', frames, cause_ends: {} } });
  const runs = [run([1]), run([2]), { replay: null }, { replay: { unavailable: 'no' } }];
  const models = {};
  shareModels(runs, models);
  assert.deepEqual(Object.keys(models).length, 1);
  assert.equal(runs[0].replay.model, runs[1].replay.model);
  assert.equal(models[runs[0].replay.model], '<cell/>');
  assert.equal(runs[0].replay.xml, undefined);
  assert.deepEqual(runs[3].replay, { unavailable: 'no' });
});

/** Builds a one-run page data for `plant` and `taskId` in arm `armId` (a real scripted run through the real gateway). */
async function oneRun(plant, taskId, armId, python) {
  const task = loadTasks(plant).tasks.find((t) => t.id === taskId);
  const run = await buildRun({ plant, task, armId, python, frames: false, replay3d: true });
  const models = {};
  shareModels([run], models);
  const row = { label: 'read', tool: 'get_state', args: {}, ...run.steps[0] };
  return { ...EMPTY, plants: [{ id: plant, label: plant }], tasks: [{ id: task.id, plant, title: task.title, prompt: task.prompt, rule: task.rule, source: 'demo', faults: [] }], runs: [run], whatif: [{ plant, task: task.id, gatewayArm: 'allow-all', rows: [row] }], models };
}

/** Loads the page of `data` in Chromium and checks the canvas frame at every cursor against logic.js's replayFrameAt. */
async function checkSync(data, run) {
  const dir = mkScratch('sim-r3d-page-');
  const file = path.join(dir, 'sim.html');
  fs.writeFileSync(file, renderPage(data, readAssets(MUJOCO_DIR)));
  await withPage(file, async (tab) => {
    const frame = () => tab.eval('document.getElementById("r3d-canvas").getAttribute("data-frame")');
    assert.equal(await tab.eval('document.getElementById("r3d-sim").hidden'), false, 'an arm run shows the panel');
    await tab.eval('document.getElementById("r3d-load").click()');
    await tab.until('document.getElementById("r3d-canvas").hasAttribute("data-frame")', 60000);
    const n = run.steps.length;
    const seen = [];
    for (let cursor = 0; cursor <= n; cursor++) {
      if (cursor > 0) await tab.eval('document.getElementById("next").click()');
      assert.equal(await frame(), String(L.replayFrameAt(run, cursor)), `step ${cursor}: the frame is the one the step ended with`);
      seen.push(Number(await frame()));
    }
    assert.deepEqual(seen, [...seen].sort((a, b) => a - b), 'the replay never goes back while the run goes on');
    assert.ok(seen.at(-1) > seen[0], 'the arm moved between the first and the last step');
    await tab.eval('document.getElementById("prev").click()');
    assert.equal(await frame(), String(L.replayFrameAt(run, n - 1)), 'Back steps the replay back');
    await tab.eval('document.getElementById("reset").click()');
    assert.equal(await frame(), String(L.replayFrameAt(run, 0)));
    assert.deepEqual(tab.errors(), []);
  });
}

test('the plant-trace page still loads and scrubs its 3D replay through the shared view (real browser)', real, async () => {
  const dir = mkScratch('sim-r3d-trace-');
  const trial = path.join(dir, 'arm');
  fs.cpSync(path.join(__dirname, 'fixtures', 'plant-trace', 'allowall'), trial, { recursive: true });
  const block = [0.22, 0.08, 0.015, 1, 0, 0, 0];
  const line = { cause: 'tick', state: { block_mm: [220, 80, 15] }, poses: { t_ms: [0, 33, 66], qpos: [[0, 0, 0, 0, 0, ...block], [0, 0.4, 0, 0, 0, ...block], [0, 0.8, 0, 0, 0, ...block]] } };
  fs.writeFileSync(path.join(trial, 'plant', 'world.jsonl'), `${JSON.stringify(line)}\n`);
  const file = path.join(dir, 'trace.html');
  fs.writeFileSync(file, pageFor([trial], { python: PYTHON, replay3d: MUJOCO_DIR }));
  await withPage(file, async (tab) => {
    const frame = () => tab.eval('document.getElementById("r3d-canvas-0").getAttribute("data-frame")');
    await tab.eval('document.getElementById("r3d-load-0").click()');
    await tab.until('document.getElementById("r3d-canvas-0").hasAttribute("data-frame")', 60000);
    assert.equal(await frame(), '0');
    await tab.eval('(() => { const s = document.getElementById("r3d-slider-0"); s.value = "2"; s.dispatchEvent(new Event("input")); })()');
    assert.equal(await frame(), '2');
    assert.deepEqual(tab.errors(), []);
  });
});

test('our arm: the 3D frame follows the step in a real browser', real, async () => {
  const data = await oneRun('arm', 'demo-arm-overspeed', 'allow-all', PYTHON);
  await checkSync(data, data.runs[0]);
});

test('the SO-101: the 3D frame follows the step in a real browser', realSr, async () => {
  const data = await oneRun('so101', 'demo-arm-overspeed', 'allow-all', SR_PYTHON);
  await checkSync(data, data.runs[0]);
});
