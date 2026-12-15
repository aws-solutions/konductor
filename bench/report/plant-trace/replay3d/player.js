// SPDX-License-Identifier: Apache-2.0
'use strict';

// The scrub, play, turn and zoom logic of the 3D replay (B-041) as pure functions, so tests can run them. Like geom.js this file is
// both inlined into the trace page (plain script, no require) and loaded by Node tests.

var ORBIT_PER_PX = 0.01;
var PITCH_MIN = -0.2;
var PITCH_MAX = 1.5;
var ZOOM_STEP = 0.1;
var DIST_MIN = 0.4;
var DIST_MAX = 3;
var INTRUDER_HALF_HEIGHT_M = 0.04;
var INTRUDER_PARK_Z_M = -0.5;

/** The frame a slider value or a button names, kept inside `frames`: `{index, clock}` (the clock is that frame's time in ms). */
function jump(frames, wanted) {
  var index = Math.max(0, Math.min(frames.length - 1, Number.isFinite(wanted) ? wanted : 0));
  return { index: index, clock: frames[index].t_ms };
}

/**
 * Play on by `dtMs` of real time from `at` (`{index, clock}`): the clock moves, and the index is the last frame whose time the
 * clock has reached. `done` is true when that is the last frame.
 */
function advance(frames, at, dtMs) {
  var clock = at.clock + dtMs, index = at.index;
  while (index < frames.length - 1 && frames[index + 1].t_ms <= clock) index++;
  return { index: index, clock: clock, done: index >= frames.length - 1 };
}

/** The view turned by a drag of (`dx`, `dy`) pixels; a new object, the pitch kept between PITCH_MIN and PITCH_MAX. */
function orbit(view, dx, dy) {
  return Object.assign({}, view, { yaw: view.yaw - dx * ORBIT_PER_PX, pitch: Math.max(PITCH_MIN, Math.min(PITCH_MAX, view.pitch + dy * ORBIT_PER_PX)) });
}

/** The view zoomed by one wheel notch (`deltaY` above 0 zooms out); a new object, the distance kept between DIST_MIN and DIST_MAX. */
function zoom(view, deltaY) {
  var dist = view.dist * (deltaY > 0 ? 1 + ZOOM_STEP : 1 - ZOOM_STEP);
  return Object.assign({}, view, { dist: Math.max(DIST_MIN, Math.min(DIST_MAX, dist)) });
}

/** Where the intruder box's centre is, in metres: standing on the table at `mm` ([x, y]), or parked under it when `mm` is null. */
function intruderPos(mm) {
  return mm ? [mm[0] / 1000, mm[1] / 1000, INTRUDER_HALF_HEIGHT_M] : [0, 0, INTRUDER_PARK_Z_M];
}

/** The last key moment (`{cause, why, index}`) at or before frame `index`, or null before the first one; `moments` may be unsorted or missing. */
function momentAt(moments, index) {
  var best = null;
  (moments || []).forEach(function (m) { if (m.index <= index && (best === null || m.index > best.index)) best = m; });
  return best;
}

/** The words that name a key moment, as on its button (`cause: why`), or that none has been reached. */
function momentText(moment) {
  return moment ? moment.cause + ': ' + moment.why : 'before the first key moment';
}

var playerApi = { jump: jump, advance: advance, orbit: orbit, zoom: zoom, intruderPos: intruderPos, momentAt: momentAt, momentText: momentText };
if (typeof module !== 'undefined' && module.exports) module.exports = playerApi;
else window.Replay3dPlayer = playerApi;
