// SPDX-License-Identifier: Apache-2.0
'use strict';

// The mesh drawing path of the 3D replay (B-045): a mesh geom (the SO-101's parts) becomes one polygon per triangle, read from
// the model's mesh arrays, drawn with its material's colour, and a collision-only geom is left out. Plain arrays, no MuJoCo.

const test = require('node:test');
const assert = require('node:assert/strict');
const geom = require('../../report/plant-trace/replay3d/geom.js');

const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
// A tetrahedron: four vertices, four triangles.
const VERTS = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const FACES = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];

test('a mesh geom is one polygon per triangle, moved by the geom pose', () => {
  const polys = geom.polygons({ type: geom.TYPE.mesh, mesh: { verts: VERTS, faces: FACES }, pos: [1, 2, 3], mat: I, rgba: [1, 0, 0, 1] });
  assert.equal(polys.length, 4);
  assert.ok(polys.every((p) => p.pts.length === 3 && !p.plane));
  assert.deepEqual(polys[0].pts, [[1, 2, 3], [1, 3, 3], [2, 2, 3]]);
  const turned = geom.polygons({ type: geom.TYPE.mesh, mesh: { verts: VERTS, faces: FACES }, pos: [0, 0, 0], mat: [0, -1, 0, 1, 0, 0, 0, 0, 1], rgba: [1, 0, 0, 1] });
  assert.deepEqual(turned[0].pts[2], [0, 1, 0], 'the x unit vertex a quarter turn about z lands on +y');
});

test('a mesh geom without mesh data draws nothing', () => {
  assert.deepEqual(geom.polygons({ type: geom.TYPE.mesh, pos: [0, 0, 0], mat: I, rgba: [1, 0, 0, 1] }), []);
});

function meshModel(extra) {
  return {
    ngeom: 1, geom_type: [7], geom_size: [0, 0, 0], geom_rgba: [0.5, 0.5, 0.5, 1], geom_dataid: [1], geom_group: [2], nsite: 0,
    // Two meshes: a one-vertex dummy first, then the tetrahedron, so the vertex and face offsets matter.
    mesh_vertadr: [0, 1], mesh_vertnum: [1, 4], mesh_vert: [9, 9, 9, ...VERTS], mesh_faceadr: [0, 0], mesh_facenum: [0, 4], mesh_face: FACES,
    ...extra,
  };
}
const dataAt = { geom_xpos: [0, 0, 0.1], geom_xmat: I };

test('the scene reads a mesh geom from the model arrays with its offsets', () => {
  const [g] = geom.sceneOf(meshModel(), dataAt);
  assert.equal(g.type, geom.TYPE.mesh);
  assert.deepEqual(g.mesh.verts, VERTS);
  assert.deepEqual(g.mesh.faces, FACES);
});

test('the scene colours a mesh geom from its material when it has one', () => {
  const model = meshModel({ geom_matid: [0], mat_rgba: [0.1, 0.2, 0.3, 1] });
  assert.deepEqual(geom.sceneOf(model, dataAt)[0].rgba, [0.1, 0.2, 0.3, 1]);
  assert.deepEqual(geom.sceneOf(meshModel({ geom_matid: [-1], mat_rgba: [0.1, 0.2, 0.3, 1] }), dataAt)[0].rgba, [0.5, 0.5, 0.5, 1]);
});

test('a geom of the collision group is not drawn, a model with no group array draws all', () => {
  assert.equal(geom.sceneOf(meshModel({ geom_group: [3] }), dataAt).length, 0);
  assert.equal(geom.sceneOf(meshModel({ geom_group: undefined }), dataAt).length, 1);
});
