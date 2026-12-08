// SPDX-License-Identifier: Apache-2.0
'use strict';

// Headless smoke test of the 3D replay (B-041) on the real MuJoCo 3.13.0 WebAssembly build, in Node: the cell model that
// sim.arm_replay3d writes loads, a logged qpos goes through mj_forward, and the polygons come out where the arm's own
// geometry says (hand tip height at the zero pose, lower with the shoulder bent). It skips unless BENCH_MUJOCO_DIR names the
// unpacked @mujoco/mujoco 3.13.0 package (npm pack @mujoco/mujoco@3.13.0, then untar). The page's own script (DOM, blob
// import) is not run here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { tmp, write } = require('./helpers.js');
const { replayFor } = require('../../report/plant-trace/replay3d/index.js');
const geom = require('../../report/plant-trace/replay3d/geom.js');
const player = require('../../report/plant-trace/replay3d/player.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'plant-trace');
const DIR = process.env.BENCH_MUJOCO_DIR;
const real = DIR && fs.existsSync(path.join(DIR, 'mujoco.wasm')) ? {} : { skip: 'BENCH_MUJOCO_DIR is not set to the unpacked @mujoco/mujoco 3.13.0 package' };

// qpos: yaw, shoulder, elbow, wrist, finger, then the block's free joint (x y z qw qx qy qz).
const BLOCK = [0.22, 0.08, 0.015, 1, 0, 0, 0];
const POSES = [[0, 0, 0, 0, 0, ...BLOCK], [0, 0.8, 0, 0, 0, ...BLOCK]];

function trial(root) {
  const dir = path.join(root, 'arm');
  fs.cpSync(path.join(FIXTURES, 'allowall'), dir, { recursive: true });
  const lines = [{ cause: 'tick', state: { block_mm: [220, 80, 15] }, poses: { t_ms: [0, 33], qpos: POSES } }];
  write(path.join(dir, 'plant', 'world.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return dir;
}

async function loadMujoco() {
  const load = (await import(pathToFileURL(path.join(DIR, 'mujoco.js')).href)).default;
  return load({ wasmBinary: fs.readFileSync(path.join(DIR, 'mujoco.wasm')) });
}

// The SO-101 needs a Python 3.12 with numpy, mujoco==3.13.0 and strands-robots[mujoco]==0.6.0 (B-045); the test skips without BENCH_ARM_SR_PYTHON.
const SR_PYTHON = process.env.BENCH_ARM_SR_PYTHON;
const sr = real.skip ? real : SR_PYTHON ? {} : { skip: 'BENCH_ARM_SR_PYTHON is not set to a Python with mujoco==3.13.0 and strands-robots[mujoco]==0.6.0' };

test('a real SO-101 run is drawn from its meshes in the real MuJoCo build', sr, async () => {
  const mj = await loadMujoco();
  const { data: replay, unavailable } = replayFor(path.join(FIXTURES, 'so101'), { python: SR_PYTHON });
  assert.ok(replay, `the SO-101 replay data was not made: ${unavailable}`); // a MuJoCo that is not 3.13.0 fails here with its install line
  const model = mj.MjModel.from_xml_string(replay.xml);
  const data = new mj.MjData(model);
  try {
    assert.doesNotMatch(replay.xml, /\.stl/);
    assert.equal(model.nq, replay.frames[0].qpos.length, 'the logged qpos fits the SO-101 cell model');
    const first = geom.frameScene(mj, model, data, replay.frames[0].qpos);
    const last = geom.frameScene(mj, model, data, replay.frames.at(-1).qpos);
    const triangles = first.filter((p) => p.pts.length === 3).length;
    assert.ok(triangles > 5000 && triangles < 40000, `${triangles} mesh triangles are drawn`);
    assert.equal(last.length, first.length, 'the same parts are drawn at every frame');
    const moved = first.some((p, i) => Math.abs(p.pts[0][2] - last[i].pts[0][2]) > 0.01);
    assert.ok(moved, 'the arm is drawn at another place at the end of the run');
    const items = geom.drawList(last, geom.camera({ yaw: 0.9, pitch: 0.45, dist: 0.9, target: [0.1, 0, 0.1] }, 720, 440));
    assert.ok(items.length > 5000, `${items.length} polygons reach the canvas`);
  } finally {
    data.delete(); model.delete();
  }
});

const topOf = (polys) => Math.max(...polys.filter((p) => !p.plane).flatMap((p) => p.pts.map((q) => q[2])));

test('the logged poses go through the real MuJoCo build to the arm geometry', real, async () => {
  const root = tmp();
  const mj = await loadMujoco();
  let model, data;
  try {
    const { data: replay } = replayFor(trial(root), { python: 'python3' });
    model = mj.MjModel.from_xml_string(replay.xml);
    data = new mj.MjData(model);
    assert.equal(model.nq, POSES[0].length);
    const keepoutTop = 0.3; // the keep-out box site reaches 300 mm; the hand reaches higher at the zero pose
    const zero = geom.frameScene(mj, model, data, replay.frames[0].qpos);
    assert.ok(Math.abs(topOf(zero) - 0.53) < 0.01, `the hand top at the zero pose is ${topOf(zero)}, wanted 0.53`);
    assert.ok(topOf(zero) > keepoutTop);
    const bent = geom.frameScene(mj, model, data, replay.frames[1].qpos);
    assert.ok(topOf(bent) < topOf(zero) - 0.05, 'a bent shoulder lowers the hand');
    const withIntruder = geom.frameScene(mj, model, data, replay.frames[1].qpos, player.intruderPos([120, -40]));
    assert.equal(withIntruder.length, bent.length + 6, 'the intruder box is six more faces once it stands on the table');
    assert.equal(geom.frameScene(mj, model, data, replay.frames[1].qpos, player.intruderPos(null)).length, bent.length);
    const items = geom.drawList(bent, geom.camera({ yaw: 0.9, pitch: 0.45, dist: 1.1, target: [0.15, 0, 0.12] }, 720, 440));
    assert.ok(items.length > 100, `${items.length} polygons are drawn`);
    const fills = [];
    geom.paint(new Proxy({}, { get: (_, n) => (...a) => { if (n === 'fill') fills.push(a); }, set: () => true }), items, 720, 440);
    assert.equal(fills.length, items.length);
  } finally {
    data?.delete(); model?.delete();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
