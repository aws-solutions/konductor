# SPDX-License-Identifier: Apache-2.0
"""Stub tests for the draft `SrArmBody` (plants/arm-sim/sim/arm_body_sr.py, BACKLOG B-031, step S3).

They fix three things before the body is built: it offers exactly the methods `ArmBody` offers, the SO-101 model
has the joints the draft expects, and the draft cannot be built yet. When S3 lands, delete the third test, add
`SrArmBody` to `BODIES` in `test_arm_body_contract.py`, and that file's cases take over.
"""
import inspect
import unittest

import _paths  # noqa: F401

try:
    from sim.arm_body import ArmBody
    from sim.arm_body_sr import SR_ARM_KEYS, SR_GRIPPER_KEY, SrArmBody, load_description
except ImportError:  # no MuJoCo in this Python
    ArmBody = None

try:
    import strands_robots  # noqa: F401
except ImportError:
    strands_robots = None


def public_methods(cls):
    return {n for n, f in inspect.getmembers(cls, inspect.isfunction) if not n.startswith("_")}


@unittest.skipUnless(ArmBody, "MuJoCo is not installed in this Python")
class SrArmBodyDraft(unittest.TestCase):
    def test_it_offers_the_methods_arm_body_offers(self):
        self.assertEqual(public_methods(SrArmBody) - {"__init__"}, public_methods(ArmBody) - {"__init__"})

    def test_each_method_takes_the_same_arguments(self):
        for name in public_methods(ArmBody):
            with self.subTest(method=name):
                self.assertEqual(
                    list(inspect.signature(getattr(SrArmBody, name)).parameters),
                    list(inspect.signature(getattr(ArmBody, name)).parameters),
                )

    def test_the_draft_cannot_be_built_yet(self):
        with self.assertRaises(NotImplementedError):
            SrArmBody([220, 80])

    @unittest.skipUnless(strands_robots, "strands-robots is not installed in this Python")
    def test_the_so101_model_has_the_joints_the_draft_expects(self):
        # Needs the network on first use: the library fetches the model from GitHub into its cache.
        self.assertEqual(load_description().action_keys, (*SR_ARM_KEYS, SR_GRIPPER_KEY))


if __name__ == "__main__":
    unittest.main()
