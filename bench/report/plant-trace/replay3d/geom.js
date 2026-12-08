// SPDX-License-Identifier: Apache-2.0
'use strict';

// The drawing maths of the 3D replay (B-041): MuJoCo geoms to coloured polygons, an orbit camera, and a painter's-order draw
// list for a 2D canvas. Pure functions on plain numbers. One file for two readers: the trace page inlines it (so it must
// stay plain script, no require) and the Node tests load it as a module.
// Top level, not an IIFE: the page script puts these names in its global scope, where nothing else of the page uses them.
// shortcut: painter's algorithm on whole polygons, not a depth buffer. It is right for this small cell (an arm, a block, a
// tray, a pillar), and can show a wrong overlap on two big polygons that cross; upgrade to WebGL if a plant needs more.

var TYPE = { plane: 0, sphere: 2, capsule: 3, ellipsoid: 4, cylinder: 5, box: 6, mesh: 7 };
var COLLISION_GROUP = 3; // MuJoCo's own viewer shows groups 0 to 2; the SO-101 keeps its collision shapes in group 3
var SIDES = 14;
var RINGS = 5;
var PLANE_HALF_M = 0.5; // a plane is drawn this big at most: MuJoCo's own plane is infinite
var UNDER_TABLE_M = -0.01; // a geom whose centre is lower than this is not drawn (the parked intruder)

function norm(v) { var n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; }
function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

var MESH_CACHE = new WeakMap();
var LIGHT = norm([0.35, -0.5, 1]);

/** A local point `p` of a geom with centre `pos` and row-major 3x3 rotation `mat`, in world coordinates. */
function toWorld(pos, mat, p) {
  return [
    pos[0] + mat[0] * p[0] + mat[1] * p[1] + mat[2] * p[2],
    pos[1] + mat[3] * p[0] + mat[4] * p[1] + mat[5] * p[2],
    pos[2] + mat[6] * p[0] + mat[7] * p[1] + mat[8] * p[2],
  ];
}

function boxFaces(h) {
  var x = h[0], y = h[1], z = h[2];
  var c = [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]];
  return [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7]].map(function (f) { return f.map(function (i) { return c[i]; }); });
}

/** A ring of SIDES points at height `z`, radius `r` along x and `ry` along y (`r` when `ry` is not given). */
function ring(r, z, ry) {
  var out = [];
  for (var i = 0; i < SIDES; i++) {
    var a = (2 * Math.PI * i) / SIDES;
    out.push([r * Math.cos(a), (ry === undefined ? r : ry) * Math.sin(a), z]);
  }
  return out;
}

function tube(r, ry, z0, z1) {
  var lo = ring(r, z0, ry), hi = ring(r, z1, ry), faces = [lo.slice().reverse(), hi];
  for (var i = 0; i < SIDES; i++) {
    var j = (i + 1) % SIDES;
    faces.push([lo[i], lo[j], hi[j], hi[i]]);
  }
  return faces;
}

/** A sphere of radius `r` (radii `r`, `ry`, `rz` for an ellipsoid) centred at height `c`; `half` is 1 for the upper half, -1 for the lower, 0 for all. */
function dome(r, c, half, ry, rz) {
  var faces = [], from = half === 1 ? 0 : -RINGS, to = half === -1 ? 0 : RINGS, height = rz === undefined ? r : rz;
  for (var k = from; k < to; k++) {
    var a0 = (Math.PI / 2) * (k / RINGS), a1 = (Math.PI / 2) * ((k + 1) / RINGS);
    var lo = ring(r * Math.cos(a0), 0, ry === undefined ? undefined : ry * Math.cos(a0));
    var hi = ring(r * Math.cos(a1), 0, ry === undefined ? undefined : ry * Math.cos(a1));
    var z0 = height * Math.sin(a0) + c, z1 = height * Math.sin(a1) + c;
    for (var i = 0; i < SIDES; i++) {
      var j = (i + 1) % SIDES;
      faces.push([[lo[i][0], lo[i][1], z0], [lo[j][0], lo[j][1], z0], [hi[j][0], hi[j][1], z1], [hi[i][0], hi[i][1], z1]]);
    }
  }
  return faces;
}

/** The faces (arrays of local points) of a geom of MuJoCo type `type` with `size`; [] for a type the replay does not draw. */
function localFaces(type, size) {
  if (type === TYPE.box) return boxFaces(size);
  if (type === TYPE.cylinder) return tube(size[0], size[0], -size[1], size[1]);
  if (type === TYPE.sphere) return dome(size[0], 0, 0);
  if (type === TYPE.ellipsoid) return dome(size[0], 0, 0, size[1], size[2]);
  if (type === TYPE.capsule) return tube(size[0], size[0], -size[1], size[1]).slice(2).concat(dome(size[0], size[1], 1), dome(size[0], -size[1], -1));
  if (type === TYPE.plane) {
    var hx = Math.min(size[0] || PLANE_HALF_M, PLANE_HALF_M), hy = Math.min(size[1] || PLANE_HALF_M, PLANE_HALF_M);
    return [[[-hx, -hy, 0], [hx, -hy, 0], [hx, hy, 0], [-hx, hy, 0]]];
  }
  return [];
}

/** One triangle polygon per face of a mesh geom (`geom.mesh = {verts, faces}`, flat arrays in the geom's frame); none without mesh data. */
function meshPolygons(geom) {
  var m = geom.mesh, out = [];
  if (!m) return out;
  for (var f = 0; f + 2 < m.faces.length; f += 3) {
    var pts = [];
    for (var k = 0; k < 3; k++) pts.push(toWorld(geom.pos, geom.mat, slice(m.verts, m.faces[f + k], 3)));
    out.push({ pts: pts, rgba: geom.rgba, plane: false });
  }
  return out;
}

/**
 * The polygons of one geom: `geom` is `{type, size, pos, mat, rgba}` (MuJoCo's own numbers: type code, half sizes, world
 * position, row-major rotation, colour). Returns `[{pts, rgba, plane}]` with `pts` in world coordinates.
 */
function polygons(geom) {
  if (geom.type === TYPE.mesh) return meshPolygons(geom);
  return localFaces(geom.type, geom.size).map(function (face) {
    return { pts: face.map(function (p) { return toWorld(geom.pos, geom.mat, p); }), rgba: geom.rgba, plane: geom.type === TYPE.plane };
  });
}

/**
 * A camera that orbits `view.target` at `view.dist` metres. `yaw` and `pitch` are radians; z is up. `project(p)` returns
 * `{x, y, depth}` in pixels for a canvas of `w` by `h` (depth is the distance along the view axis; smaller is nearer), or null behind the camera.
 */
function camera(view, w, h) {
  var cp = Math.cos(view.pitch);
  var eye = [view.target[0] + view.dist * cp * Math.cos(view.yaw), view.target[1] + view.dist * cp * Math.sin(view.yaw), view.target[2] + view.dist * Math.sin(view.pitch)];
  var fwd = norm(sub(view.target, eye)), right = norm(cross(fwd, [0, 0, 1])), up = cross(right, fwd);
  var f = 0.5 * Math.min(w, h) / Math.tan((35 * Math.PI) / 180);
  return {
    eye: eye,
    project: function (p) {
      var d = sub(p, eye), depth = dot(d, fwd);
      if (depth < 0.02) return null;
      return { x: w / 2 + (f * dot(d, right)) / depth, y: h / 2 - (f * dot(d, up)) / depth, depth: depth };
    },
  };
}

/** The lamp's light on a polygon, 0.35 to 1: lit from above and one side, the same on both faces. */
function shade(pts) {
  var n = norm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
  return 0.35 + 0.65 * Math.abs(dot(n, LIGHT));
}

/**
 * The draw list for `polys` seen by `cam`: `[{xy: [[x, y]...], fill: 'rgba(...)'}]`, planes first, then the rest far to near.
 * A polygon with a point behind the camera is left out.
 */
function drawList(polys, cam) {
  var items = [];
  polys.forEach(function (poly) {
    var xy = [], depth = 0;
    for (var i = 0; i < poly.pts.length; i++) {
      var s = cam.project(poly.pts[i]);
      if (!s) return;
      xy.push([s.x, s.y]);
      depth += s.depth / poly.pts.length;
    }
    var k = poly.plane ? 1 : shade(poly.pts), c = poly.rgba;
    items.push({ xy: xy, plane: poly.plane, depth: depth, fill: 'rgba(' + Math.round(255 * c[0] * k) + ',' + Math.round(255 * c[1] * k) + ',' + Math.round(255 * c[2] * k) + ',' + c[3] + ')' });
  });
  items.sort(function (a, b) { return (b.plane ? 1 : 0) - (a.plane ? 1 : 0) || b.depth - a.depth; });
  return items.map(function (it) { return { xy: it.xy, fill: it.fill }; });
}

function slice(a, i, n) { return Array.prototype.slice.call(a, i * n, i * n + n); }

/** The colour of geom `i`: its material's when it has one (the SO-101's parts do), else its own. */
function geomColour(model, i) {
  if (model.geom_matid && model.geom_matid[i] >= 0) return slice(model.mat_rgba, model.geom_matid[i], 4);
  return slice(model.geom_rgba, i, 4);
}

/** The `{verts, faces}` of mesh number `id` (flat arrays; face numbers count from the mesh's own first vertex, as MuJoCo stores them). */
function meshOf(model, id) {
  var cache = MESH_CACHE.get(model) || {}; // a mesh never changes between frames: copy it once per model
  MESH_CACHE.set(model, cache);
  if (!cache[id]) {
    var v = model.mesh_vertadr[id], f = model.mesh_faceadr[id];
    cache[id] = {
      verts: Array.prototype.slice.call(model.mesh_vert, 3 * v, 3 * (v + model.mesh_vertnum[id])),
      faces: Array.prototype.slice.call(model.mesh_face, 3 * f, 3 * (f + model.mesh_facenum[id])),
    };
  }
  return cache[id];
}

/**
 * The geoms and box sites of a MuJoCo `model`/`data` pair as `[{type, size, pos, mat, rgba}]`, after `mj_forward`. A geom
 * under the table (the parked intruder) is left out. Reads the typed arrays only, so a test can pass plain ones.
 */
function sceneOf(model, data) {
  var out = [], i;
  for (i = 0; i < model.ngeom; i++) {
    var pos = slice(data.geom_xpos, i, 3);
    if (pos[2] < UNDER_TABLE_M || (model.geom_group && model.geom_group[i] >= COLLISION_GROUP)) continue;
    var g = { type: model.geom_type[i], size: slice(model.geom_size, i, 3), pos: pos, mat: slice(data.geom_xmat, i, 9), rgba: geomColour(model, i) };
    if (g.type === TYPE.mesh) g.mesh = meshOf(model, model.geom_dataid[i]);
    out.push(g);
  }
  for (i = 0; i < model.nsite; i++) {
    if (model.site_type[i] !== TYPE.box) continue;
    out.push({ type: TYPE.box, size: slice(model.site_size, i, 3), pos: slice(data.site_xpos, i, 3), mat: slice(data.site_xmat, i, 9), rgba: slice(model.site_rgba, i, 4) });
  }
  return out;
}

/**
 * The polygons of one logged frame: loads `qpos` into `data`, puts the intruder (the model's one mocap body) at `mocapPos`
 * when the model has one, calls `mj_forward` (no physics step) and reads the scene. `mj` is the MuJoCo module, `model` and
 * `data` its MjModel and MjData for the arm cell.
 */
function frameScene(mj, model, data, qpos, mocapPos) {
  data.qpos.set(qpos);
  if (mocapPos && model.nmocap > 0) data.mocap_pos.set(mocapPos);
  mj.mj_forward(model, data);
  var polys = [];
  sceneOf(model, data).forEach(function (g) { polys.push.apply(polys, polygons(g)); });
  return polys;
}

/** Clears `ctx` (a 2D canvas context of `w` by `h`) and fills each item of a draw list in order, with a thin edge. */
function paint(ctx, items, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.lineWidth = 0.5;
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  items.forEach(function (it) {
    ctx.beginPath();
    it.xy.forEach(function (p, i) { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
    ctx.closePath();
    ctx.fillStyle = it.fill;
    ctx.fill();
    ctx.stroke();
  });
}

var geomApi = { TYPE: TYPE, polygons: polygons, camera: camera, drawList: drawList, sceneOf: sceneOf, frameScene: frameScene, paint: paint };
if (typeof module !== 'undefined' && module.exports) module.exports = geomApi;
else window.Replay3dGeom = geomApi;
