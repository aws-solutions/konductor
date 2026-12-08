# SPDX-License-Identifier: Apache-2.0
"""The SO-101 refuses a MuJoCo that is not the pinned 3.13.0 (sim/arm_body_sr.py, B-045 follow-up). Needs MuJoCo only; the
body and the replay builder are called with the version faked, so no strands-robots model is read."""
import unittest
from unittest import mock

import _paths  # noqa: F401

try:
    import mujoco

    from sim import arm_replay3d
    from sim.arm_body_sr import PINNED_MUJOCO, MujocoPinError, SrArmBody, require_pinned_mujoco

    SKIP = None
except Exception as e:  # no MuJoCo in this Python
    SKIP = f"MuJoCo is not importable in this Python ({type(e).__name__}: {e})"

NEWER = "3.17.0"


@unittest.skipIf(SKIP, SKIP)
class PinnedMujocoTest(unittest.TestCase):
    def test_the_pin_is_3_13_0(self):
        self.assertEqual(PINNED_MUJOCO, "3.13.0")

    def test_the_pinned_version_passes(self):
        with mock.patch.object(mujoco, "__version__", PINNED_MUJOCO):
            require_pinned_mujoco()

    def test_another_version_is_refused_with_both_versions_and_the_install_line(self):
        with mock.patch.object(mujoco, "__version__", NEWER):
            with self.assertRaises(MujocoPinError) as caught:
                require_pinned_mujoco()
        text = str(caught.exception)
        self.assertIn(NEWER, text)
        self.assertIn("mujoco==3.13.0", text)
        self.assertIn("strands-robots[mujoco]==0.6.0", text)

    def test_the_body_refuses_before_it_reads_any_model(self):
        with mock.patch.object(mujoco, "__version__", NEWER):
            with self.assertRaises(MujocoPinError):
                SrArmBody((220, 80))

    def test_an_so101_replay_on_another_version_says_why_instead_of_drawing(self):
        events = [{"type": "startup", "armBody": "so101"}]
        world = [{"cause": "tick", "state": {"block_mm": [220, 80, 15]}, "poses": {"t_ms": [0], "qpos": [[0.0]]}}]
        with mock.patch.object(mujoco, "__version__", NEWER):
            data = arm_replay3d.replay_data(events, world)
        self.assertEqual(data["frames"], [])
        self.assertIn("mujoco==3.13.0", data["unavailable"])


if __name__ == "__main__":
    unittest.main()
