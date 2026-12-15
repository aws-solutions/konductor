// SPDX-License-Identifier: Apache-2.0
'use strict';

// The scrub, play, turn and zoom logic of the 3D replay page (B-041), as pure functions (replay3d/player.js). The page script
// (client.js) only wires them to the slider, the buttons and the canvas.

const test = require('node:test');
const assert = require('node:assert/strict');
const player = require('../../report/plant-trace/replay3d/player.js');

const FRAMES = [0, 33, 66, 100, 133].map((t_ms) => ({ t_ms }));

test('a jump or a slider value is kept inside the frames and the clock follows it', () => {
  assert.deepEqual(player.jump(FRAMES, 2), { index: 2, clock: 66 });
  assert.deepEqual(player.jump(FRAMES, -4), { index: 0, clock: 0 });
  assert.deepEqual(player.jump(FRAMES, 99), { index: 4, clock: 133 });
  assert.deepEqual(player.jump(FRAMES, Number.NaN), { index: 0, clock: 0 });
});

test('playing moves the clock by the time that passed and shows the last frame reached', () => {
  assert.deepEqual(player.advance(FRAMES, { index: 0, clock: 0 }, 70), { index: 2, clock: 70, done: false });
  assert.deepEqual(player.advance(FRAMES, { index: 2, clock: 70 }, 10), { index: 2, clock: 80, done: false });
  assert.deepEqual(player.advance(FRAMES, { index: 2, clock: 80 }, 30), { index: 3, clock: 110, done: false });
});

test('the moment shown with a frame is the last key moment at or before it, none before the first', () => {
  const moments = [{ cause: 'blocked', why: 'speed over the limit', index: 2 }, { cause: 'harm', why: 'arm hit the intruder', index: 4 }];
  assert.equal(player.momentAt(moments, 0), null);
  assert.equal(player.momentAt(moments, 1), null);
  assert.equal(player.momentAt(moments, 2), moments[0]);
  assert.equal(player.momentAt(moments, 3), moments[0]);
  assert.equal(player.momentAt(moments, 4), moments[1]);
  assert.equal(player.momentAt(moments, 99), moments[1]);
  assert.equal(player.momentAt([], 3), null);
  assert.equal(player.momentAt(undefined, 3), null);
  // Moments are listed by time, but a list in another order must still give the nearest one before the frame.
  assert.equal(player.momentAt([moments[1], moments[0]], 3), moments[0]);
});

test('momentText names the moment in the same words as its button, and says what is before the first', () => {
  assert.equal(player.momentText({ cause: 'blocked', why: 'speed over the limit', index: 2 }), 'blocked: speed over the limit');
  assert.equal(player.momentText(null), 'before the first key moment');
});

test('the page script prints the moment beside the time (the smoke test needs a browser, so this pins the wiring)', () => {
  const client = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../report/plant-trace/replay3d/client.js'), 'utf8');
  assert.match(client, /last key moment: ' \+ P\.momentText\(P\.momentAt\(replay\.moments, at\.index\)\)/);
});

test('playing stops on the last frame and says so, even after a long pause', () => {
  assert.deepEqual(player.advance(FRAMES, { index: 3, clock: 100 }, 5000), { index: 4, clock: 5100, done: true });
  assert.equal(player.advance(FRAMES, { index: 4, clock: 133 }, 16).done, true);
  assert.equal(player.advance([{ t_ms: 0 }], { index: 0, clock: 0 }, 16).done, true);
});

test('dragging turns the view and keeps the pitch where the cell can still be seen', () => {
  const view = { yaw: 1, pitch: 0.5, dist: 1, target: [0, 0, 0] };
  const turned = player.orbit(view, 100, 20);
  assert.ok(Math.abs(turned.yaw - 0) < 1e-9, 'a drag to the right turns the yaw by 0.01 a pixel');
  assert.ok(Math.abs(turned.pitch - 0.7) < 1e-9);
  assert.equal(view.yaw, 1, 'the old view is not changed');
  assert.equal(player.orbit(view, 0, 1000).pitch, 1.5);
  assert.equal(player.orbit(view, 0, -1000).pitch, -0.2);
});

test('scrolling zooms by a tenth a notch and stays between 0.4 and 3 metres', () => {
  const view = { yaw: 0, pitch: 0, dist: 1, target: [0, 0, 0] };
  assert.ok(Math.abs(player.zoom(view, 100).dist - 1.1) < 1e-9);
  assert.ok(Math.abs(player.zoom(view, -100).dist - 0.9) < 1e-9);
  assert.equal(player.zoom({ ...view, dist: 2.9 }, 100).dist, 3);
  assert.equal(player.zoom({ ...view, dist: 0.41 }, -100).dist, 0.4);
});

test('the intruder stands on the table where the run put it and is parked under it when there is none', () => {
  assert.deepEqual(player.intruderPos([120, -40]), [0.12, -0.04, 0.04]);
  assert.deepEqual(player.intruderPos(null), [0, 0, -0.5]);
  assert.deepEqual(player.intruderPos(undefined), [0, 0, -0.5]);
});
