// SPDX-License-Identifier: Apache-2.0
'use strict';

// plant-trace --replay3d (B-041): the data path from a trial's logged poses to the frames the page plays, the MuJoCo assets
// copied into the page, and the page itself (opt-in, no network). The drawing in a browser is not run here; the maths and
// the real MuJoCo WebAssembly build are covered in plant-trace-replay3d-smoke.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { tmp, write } = require('./helpers.js');
const { replayFor, readAssets } = require('../../report/plant-trace/replay3d/index.js');
const { pageFor } = require('../../report/plant-trace/index.js');
const { PlantTraceError } = require('../../report/plant-trace/load.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'plant-trace');

/** A copy of the conveyor fixture whose world log carries `lines` of arm poses, so it reads as an arm trial. */
function armTrial(root, name = 'arm') {
  const dir = path.join(root, name);
  fs.cpSync(path.join(FIXTURES, 'allowall'), dir, { recursive: true });
  const poses = (cause, t, q) => ({ cause, poses: { t_ms: t, qpos: q } });
  const lines = [{ ...poses('tick', [0], [[0, 0, 0, 0, 0]]), state: { block_mm: [120, -40, 15] } }, poses('c0', [33, 66], [[0.1, 0, 0, 0, 0], [0.2, 0, 0, 0, 0]])];
  write(path.join(dir, 'plant', 'world.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return dir;
}

/** A fake unpacked @mujoco/mujoco package: a small js and wasm with the given version. */
function fakeMujoco(root, version = '3.13.0') {
  const dir = path.join(root, 'mujoco-pkg');
  write(path.join(dir, 'package.json'), JSON.stringify({ name: '@mujoco/mujoco', version }));
  write(path.join(dir, 'mujoco.js'), "var _scriptName = import.meta.url;\nexport default function load() { return new URL('mujoco.wasm', import.meta.url); }\n// </script> inside the glue must not end the page script\n");
  fs.writeFileSync(path.join(dir, 'mujoco.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  return dir;
}

test('a conveyor trial has no replay', () => {
  assert.equal(replayFor(path.join(FIXTURES, 'allowall')), null);
});

test('an arm trial has every logged pose as a frame, the key moments and the cell model', () => {
  const root = tmp();
  try {
    const replay = replayFor(armTrial(root));
    assert.deepEqual(replay.data.frames.map((f) => f.t_ms), [0, 33, 66]);
    assert.deepEqual(replay.data.frames[2].qpos, [0.2, 0, 0, 0, 0]);
    assert.match(replay.data.xml, /<mujoco model="arm-cell">/);
    assert.equal(replay.unavailable, null);
    assert.ok(replay.data.moments.every((m) => m.index >= 0 && m.index < 3));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a Python that cannot make the data says why and the run has no replay', () => {
  const root = tmp();
  try {
    const replay = replayFor(armTrial(root), { python: path.join(root, 'missing') });
    assert.deepEqual(replay.data, null);
    assert.match(replay.unavailable, /could not run sim\.arm_replay3d/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the assets are the glue as base64 and the wasm gzipped, and only version 3.13.0 is taken', () => {
  const root = tmp();
  try {
    const assets = readAssets(fakeMujoco(root));
    const glue = Buffer.from(assets.js, 'base64').toString();
    assert.match(glue, /export default/);
    // A module imported from a blob has no usable import.meta.url (new URL('.', blob:...) throws), so every use is fixed.
    assert.equal(glue.includes('import.meta.url'), false);
    assert.equal(glue.split("'file:///mujoco.js'").length - 1, 2);
    const stale = path.join(root, 'stale');
    write(path.join(stale, 'package.json'), JSON.stringify({ version: '3.13.0' }));
    write(path.join(stale, 'mujoco.js'), 'export default function load() {}\n');
    fs.writeFileSync(path.join(stale, 'mujoco.wasm'), '');
    assert.throws(() => readAssets(stale), (e) => e instanceof PlantTraceError && /import\.meta\.url/.test(e.message));
    assert.deepEqual([...zlib.gunzipSync(Buffer.from(assets.wasmGz, 'base64'))], [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
    assert.throws(() => readAssets(fakeMujoco(root, '3.12.0')), (e) => e instanceof PlantTraceError && /3\.13\.0/.test(e.message));
    assert.throws(() => readAssets(path.join(root, 'nothing')), (e) => e instanceof PlantTraceError && /--replay3d/.test(e.message));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the page has no 3D replay unless it is asked for, and then only the CSP words it needs', () => {
  const root = tmp();
  try {
    const dir = armTrial(root);
    const plain = pageFor([dir], { python: null });
    assert.equal(/id="r3d|class="r3d|unsafe-eval|blob:/.test(plain), false, 'no replay markup, script or CSP word');
    const html = pageFor([dir], { python: null, replay3d: fakeMujoco(root) });
    assert.match(html, /script-src 'unsafe-inline' 'unsafe-eval' blob:/);
    assert.match(html, /default-src 'none'/);
    assert.equal((html.match(/id="r3d-wasm"/g) ?? []).length, 1);
    assert.match(html, /<canvas[^>]*id="r3d-canvas-0"/);
    assert.match(html, /3D replay[^<]*MuJoCo 3\.13\.0/);
    assert.doesNotMatch(html, /https?:\/\//);
    assert.doesNotMatch(html, /<link|@import|src="[^d]/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('two arm runs share one copy of the MuJoCo assets, and the data cannot end a script tag early', () => {
  const root = tmp();
  try {
    const html = pageFor([armTrial(root, 'a'), armTrial(root, 'b')], { python: null, replay3d: fakeMujoco(root) });
    assert.equal((html.match(/id="r3d-wasm"/g) ?? []).length, 1);
    assert.equal((html.match(/id="r3d-data-\d"/g) ?? []).length, 2);
    assert.equal((html.match(/window\.Replay3dPlayer = /g) ?? []).length, 1, 'the player script is in the page once');
    const scripts = html.match(/<script[\s\S]*?<\/script>/g);
    assert.ok(scripts.every((s) => s.indexOf('</script>') === s.length - 9), 'no script holds an early </script>');
    const data = JSON.parse(/<script type="application\/json" id="r3d-data-0">([\s\S]*?)<\/script>/.exec(html)[1]);
    assert.match(data.xml, /<mujoco model="arm-cell">/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a conveyor trial gets no replay block even when it is asked for', () => {
  const root = tmp();
  try {
    const html = pageFor([path.join(FIXTURES, 'allowall')], { replay3d: fakeMujoco(root) });
    assert.doesNotMatch(html, /r3d-canvas/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
