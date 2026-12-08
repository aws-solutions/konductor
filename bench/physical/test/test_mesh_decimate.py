# SPDX-License-Identifier: Apache-2.0
"""Vertex-clustering decimation of a mesh (sim/mesh_decimate.py, B-045). Needs numpy; skips without it."""
import unittest

import _paths  # noqa: F401

try:
    import numpy as np

    from sim.mesh_decimate import decimate

    SKIP = None
except ImportError as e:
    SKIP = f"numpy is not installed in this Python ({e})"


def grid_mesh(n):
    """A flat n by n quad grid on z = 0 as 2 n n triangles, all turned up."""
    verts = np.array([[x, y, 0.0] for y in range(n + 1) for x in range(n + 1)])
    faces = []
    for y in range(n):
        for x in range(n):
            a, b = y * (n + 1) + x, y * (n + 1) + x + 1
            c, d = a + n + 1, b + n + 1
            faces += [[a, b, d], [a, d, c]]
    return verts, np.array(faces)


@unittest.skipIf(SKIP, SKIP)
class DecimateTest(unittest.TestCase):
    def test_a_mesh_within_the_budget_is_unchanged(self):
        verts, faces = grid_mesh(4)
        out_verts, out_faces = decimate(verts, faces, 100)
        self.assertEqual(out_faces.tolist(), faces.tolist())
        self.assertEqual(out_verts.tolist(), verts.tolist())

    def test_a_big_mesh_fits_the_budget_and_keeps_its_extent(self):
        verts, faces = grid_mesh(40)
        out_verts, out_faces = decimate(verts, faces, 200)
        self.assertLessEqual(len(out_faces), 200)
        self.assertGreater(len(out_faces), 0)
        self.assertLessEqual(float(np.abs(out_verts.min(axis=0) - verts.min(axis=0)).max()), 40 / 3)
        self.assertLessEqual(float(np.abs(out_verts.max(axis=0) - verts.max(axis=0)).max()), 40 / 3)

    def test_every_face_index_points_at_a_kept_vertex_and_none_is_flat(self):
        out_verts, out_faces = decimate(*grid_mesh(30), 100)
        self.assertEqual(int(out_faces.max()), len(out_verts) - 1)
        self.assertTrue(all(len(set(f)) == 3 for f in out_faces.tolist()))

    def test_the_turn_of_the_faces_is_kept(self):
        out_verts, out_faces = decimate(*grid_mesh(30), 100)
        a, b, c = (out_verts[out_faces[:, i]] for i in range(3))
        normal_z = np.cross(b - a, c - a)[:, 2]
        self.assertTrue((normal_z > 0).all())


if __name__ == "__main__":
    unittest.main()
