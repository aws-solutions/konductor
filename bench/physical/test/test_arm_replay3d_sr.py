# SPDX-License-Identifier: Apache-2.0
"""The SO-101 cell text of the 3D replay (sim/arm_replay3d_sr.py, B-045). Needs MuJoCo, numpy and strands-robots in this
Python (3.12) with the SO-101 model; skips with the reason when one is missing."""
import unittest

import _paths  # noqa: F401

try:
    import mujoco
    import numpy as np

    from sim.arm_body_sr import SrArmBody, load_description, require_pinned_mujoco
    from sim.arm_replay3d_sr import sr_cell_xml

    load_description()
    SKIP = None
except Exception as e:  # no MuJoCo, no strands-robots, or no model on this host
    SKIP = f"the SO-101 replay model needs MuJoCo, numpy, strands-robots and its model in this Python ({type(e).__name__}: {e})"
if SKIP is None:
    require_pinned_mujoco()  # a wrong MuJoCo version is an error, never a skip

BLOCK_MM = (220, 80)
POSE = {"1": 0.4, "2": -0.6, "3": 0.9, "4": 0.5}
MAX_TIP_SHIFT_M = 0.002  # a thinned mesh moves no joint frame; the frames must match to the millimetre


def _reach(model, data, geom_id):
    """The highest world z of any vertex of mesh geom `geom_id`."""
    mesh = model.geom_dataid[geom_id]
    first = model.mesh_vertadr[mesh]
    verts = model.mesh_vert[first : first + model.mesh_vertnum[mesh]]
    world = verts @ data.geom_xmat[geom_id].reshape(3, 3).T + data.geom_xpos[geom_id]
    return float(world[:, 2].max())


@unittest.skipIf(SKIP, SKIP)
class SrCellXmlTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.xml = sr_cell_xml(BLOCK_MM)
        cls.model = mujoco.MjModel.from_xml_string(cls.xml)
        cls.body = SrArmBody(BLOCK_MM)

    def test_the_text_has_no_file_to_read_and_stays_a_few_megabytes(self):
        self.assertNotIn(".stl", self.xml)
        self.assertNotIn(' input="', self.xml)  # the page's MuJoCo 3.13.0 does not know it
        self.assertLess(len(self.xml), 8_000_000)

    def test_the_joints_are_the_ones_the_run_logs(self):
        self.assertEqual(self.model.nq, self.body.model.nq)
        self.assertEqual(self.model.ngeom, self.body.model.ngeom)

    def test_each_mesh_is_thinned_to_the_budget(self):
        self.assertTrue((self.model.mesh_facenum <= 1500).all())
        self.assertGreater(self.model.nmeshface, 1000)

    def test_a_pose_puts_every_body_and_the_mesh_surface_where_the_full_model_puts_them(self):
        qpos = self.body.data.qpos.copy()
        for joint, value in POSE.items():
            qpos[self.body.model.joint("sr_" + joint).qposadr[0]] = value
        full, thin = self.body.model, self.model
        data_full, data_thin = mujoco.MjData(full), mujoco.MjData(thin)
        data_full.qpos[:], data_thin.qpos[:] = qpos, qpos
        mujoco.mj_forward(full, data_full)
        mujoco.mj_forward(thin, data_thin)
        self.assertLess(float(np.abs(data_full.xpos - data_thin.xpos).max()), MAX_TIP_SHIFT_M)
        # A mesh geom's own frame moves a little with the thinned mesh (MuJoCo centres each mesh), so compare where the
        # surface is: the farthest world point of every mesh geom, in the full model and the thin one.
        for geom_id in np.flatnonzero(full.geom_type == mujoco.mjtGeom.mjGEOM_MESH):
            if full.geom_group[geom_id] != 2:
                continue
            self.assertLess(abs(_reach(full, data_full, geom_id) - _reach(thin, data_thin, geom_id)), MAX_TIP_SHIFT_M * 3)


if __name__ == "__main__":
    unittest.main()
