// SPDX-License-Identifier: Apache-2.0
'use strict';

// The drawing maths of the 3D replay (B-041): geoms to polygons, the orbit camera, the draw order and the scene read.

const test = require('node:test');
const assert = require('node:assert/strict');
const geom = require('../../report/plant-trace/replay3d/geom.js');

const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const RED = [1, 0, 0, 1];
const box = (pos, size = [0.1, 0.2, 0.3], mat = I) => ({ type: geom.TYPE.box, size, pos, mat, rgba: RED });

test('a box is six faces whose corners sit at its position plus or minus its half sizes', () => {
  const polys = geom.polygons(box([1, 2, 3]));
  assert.equal(polys.length, 6);
  const xs = polys.flatMap((p) => p.pts.map((q) => q[0]));
  const zs = polys.flatMap((p) => p.pts.map((q) => q[2]));
  assert.deepEqual([Math.min(...xs), Math.max(...xs)].map((v) => +v.toFixed(6)), [0.9, 1.1]);
  assert.deepEqual([Math.min(...zs), Math.max(...zs)].map((v) => +v.toFixed(6)), [2.7, 3.3]);
});

test('the rotation is applied row by row: a quarter turn about z swaps the box x and y extents', () => {
  const quarter = [0, -1, 0, 1, 0, 0, 0, 0, 1];
  const pts = geom.polygons(box([0, 0, 0], [0.1, 0.2, 0.3], quarter)).flatMap((p) => p.pts);
  assert.equal(+Math.max(...pts.map((q) => q[0])).toFixed(6), 0.2);
  assert.equal(+Math.max(...pts.map((q) => q[1])).toFixed(6), 0.1);
});

test('a capsule reaches its half length plus its radius along z, a cylinder only its half length', () => {
  const top = (type) => Math.max(...geom.polygons({ type, size: [0.02, 0.1, 0], pos: [0, 0, 0], mat: I, rgba: RED }).flatMap((p) => p.pts.map((q) => q[2])));
  assert.equal(+top(geom.TYPE.capsule).toFixed(6), 0.12);
  assert.equal(+top(geom.TYPE.cylinder).toFixed(6), 0.1);
});

test('a plane is one quad, at most a metre wide, and a type the replay cannot draw is nothing', () => {
  const [quad, ...rest] = geom.polygons({ type: geom.TYPE.plane, size: [1, 1, 0.1], pos: [0, 0, 0], mat: I, rgba: RED });
  assert.equal(rest.length, 0);
  assert.equal(quad.plane, true);
  assert.equal(Math.max(...quad.pts.map((q) => q[0])), 0.5);
  assert.deepEqual(geom.polygons({ type: 7, size: [1, 1, 1], pos: [0, 0, 0], mat: I, rgba: RED }), []);
});

test('the camera puts its target in the middle of the canvas and returns null for a point behind it', () => {
  const cam = geom.camera({ yaw: 0.7, pitch: 0.5, dist: 1, target: [0.2, 0, 0.1] }, 400, 300);
  const mid = cam.project([0.2, 0, 0.1]);
  assert.deepEqual([Math.round(mid.x), Math.round(mid.y)], [200, 150]);
  assert.ok(Math.abs(mid.depth - 1) < 1e-9);
  assert.equal(cam.project([cam.eye[0] * 2, cam.eye[1] * 2, cam.eye[2] * 2]), null);
});

test('the box nearer the camera is drawn after the box behind it, and the orbit moves the picture', () => {
  const small = [0.05, 0.05, 0.05];
  const far = geom.polygons({ ...box([-0.3, 0, 0], small), rgba: [1, 0, 0, 1] });
  const near = geom.polygons({ ...box([0.3, 0, 0], small), rgba: [0, 1, 0, 1] });
  const front = geom.camera({ yaw: 0, pitch: 0.3, dist: 1, target: [0, 0, 0] }, 400, 400); // eye on the +x side
  const items = geom.drawList([...near, ...far], front);
  assert.equal(items.length, 12);
  assert.ok(items.slice(0, 6).every((it) => /^rgba\(\d+,0,0,1\)$/.test(it.fill)), 'the far, red box first');
  assert.ok(items.slice(6).every((it) => /^rgba\(0,\d+,0,1\)$/.test(it.fill)), 'the near, green box last');
  const back = geom.drawList([...near, ...far], geom.camera({ yaw: Math.PI, pitch: 0.3, dist: 1, target: [0, 0, 0] }, 400, 400));
  assert.match(back[0].fill, /^rgba\(0,\d+,0,1\)$/, 'seen from the other side the green box is the far one');
});

test('a plane is drawn before every other polygon whatever its depth', () => {
  const cam = geom.camera({ yaw: 0, pitch: 0.3, dist: 1, target: [0, 0, 0] }, 400, 400);
  const plane = geom.polygons({ type: geom.TYPE.plane, size: [1, 1, 0.1], pos: [0, 0, 0], mat: I, rgba: [0, 1, 0, 1] });
  const items = geom.drawList([...geom.polygons(box([-0.3, 0, 0.1])), ...plane], cam);
  assert.match(items[0].fill, /^rgba\(0,255,0,1\)$/);
});

test('a polygon with a point behind the camera is left out', () => {
  const cam = geom.camera({ yaw: 0, pitch: 0, dist: 1, target: [0, 0, 0] }, 400, 400);
  assert.deepEqual(geom.drawList(geom.polygons(box([2, 0, 0])), cam), []);
});

test('a frame loads its qpos, runs mj_forward once and returns the polygons of the scene', () => {
  const calls = [];
  const qpos = { set: (v) => calls.push(['set', v]) };
  const mj = { mj_forward: () => calls.push(['forward']) };
  const model = { ngeom: 1, geom_type: [6], geom_size: [0.1, 0.1, 0.1], geom_rgba: [1, 0, 0, 1], nsite: 0 };
  const data = { qpos, geom_xpos: [0, 0, 0.1], geom_xmat: I };
  const polys = geom.frameScene(mj, model, data, [1, 2]);
  assert.deepEqual(calls, [['set', [1, 2]], ['forward']]);
  assert.equal(polys.length, 6);
});

test('a frame with a mocap position moves the intruder before mj_forward, and a model without one is left alone', () => {
  const calls = [];
  const mj = { mj_forward: () => calls.push('forward') };
  const model = { ngeom: 0, nsite: 0, nmocap: 1 };
  const data = { qpos: { set: () => calls.push('qpos') }, mocap_pos: { set: (v) => calls.push(['mocap', v]) } };
  geom.frameScene(mj, model, data, [1], [0.12, -0.04, 0.04]);
  assert.deepEqual(calls, ['qpos', ['mocap', [0.12, -0.04, 0.04]], 'forward']);
  calls.length = 0;
  geom.frameScene(mj, { ...model, nmocap: 0 }, data, [1], [0, 0, 0]);
  assert.deepEqual(calls, ['qpos', 'forward']);
});

test('the intruder box is drawn where the mocap position puts it, and not when it is parked under the table', () => {
  const model = { ngeom: 1, geom_type: [6], geom_size: [0.02, 0.02, 0.04], geom_rgba: [1, 0, 0, 1], nsite: 0 };
  const at = (z) => ({ qpos: { set() {} }, geom_xpos: [0.1, 0, z], geom_xmat: I });
  assert.equal(geom.frameScene({ mj_forward() {} }, model, at(0.04), [1]).length, 6);
  assert.equal(geom.frameScene({ mj_forward() {} }, model, at(-0.5), [1]).length, 0);
});

test('paint clears the canvas and fills each polygon in the given order', () => {
  const log = [];
  const ctx = new Proxy({}, { get: (_, name) => (...args) => log.push([name, ...args]), set: (_, name, value) => { log.push([`set ${name}`, value]); return true; } });
  geom.paint(ctx, [{ xy: [[0, 0], [10, 0], [10, 10]], fill: 'rgba(1,2,3,1)' }], 100, 50);
  assert.deepEqual(log[0], ['clearRect', 0, 0, 100, 50]);
  assert.deepEqual(log.filter((l) => l[0] === 'moveTo' || l[0] === 'lineTo'), [['moveTo', 0, 0], ['lineTo', 10, 0], ['lineTo', 10, 10]]);
  assert.ok(log.some((l) => l[0] === 'set fillStyle' && l[1] === 'rgba(1,2,3,1)'));
  assert.ok(log.some((l) => l[0] === 'fill'));
});

test('the scene is every geom above the table plus the box sites, read from the typed arrays', () => {
  const model = {
    ngeom: 2, geom_type: [6, 6], geom_size: [0.1, 0.1, 0.1, 0.2, 0.2, 0.2], geom_rgba: [1, 0, 0, 1, 0, 1, 0, 1],
    nsite: 2, site_type: [6, 2], site_size: [0.3, 0.3, 0.3, 0.01, 0, 0], site_rgba: [1, 0, 0, 0.15, 1, 1, 1, 1],
  };
  const data = {
    geom_xpos: [0, 0, 0.1, 0, 0, -0.5], geom_xmat: [...I, ...I], site_xpos: [1, 1, 1, 2, 2, 2], site_xmat: [...I, ...I],
  };
  const scene = geom.sceneOf(model, data);
  assert.equal(scene.length, 2, 'the geom under the table is not drawn, the sphere site is not drawn');
  assert.deepEqual(scene[0].pos, [0, 0, 0.1]);
  assert.deepEqual(scene[1].size, [0.3, 0.3, 0.3]);
  assert.equal(scene[1].rgba[3], 0.15);
});
