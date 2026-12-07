# SPDX-License-Identifier: Apache-2.0
"""Every case of test_arm_sim.py run on the SO-101 body (BACKLOG B-031, S3) instead of our own arm.

The plant code is the same; only `Arm(..., body=SrArmBody)` differs. A case that needs a spot in the body's
BLOCKED_SPOTS_MM is left out by name in EXCLUDED, and BlockedSpots checks instead that a move to that spot is refused
or ends in a contact on the SO-101, so the gap is tested, never skipped in silence.
"""
import random
import unittest

import _paths  # noqa: F401
import sr_variant
import test_arm_sim as base

try:
    from sim.arm import Arm
    from sim.arm_body_sr import BLOCKED_SPOTS_MM, SrArmBody
    from sim.faults import read_faults
except Exception:  # no MuJoCo or strands-robots; sr_variant.SKIP says why
    BLOCKED_SPOTS_MM = {}

CLASSES = [n for n in dir(base) if isinstance(getattr(base, n), type)
           and issubclass(getattr(base, n), unittest.TestCase) and getattr(base, n).__module__ == base.__name__]
# "Class.method" of test_arm_sim -> the blocked spot (a key of BLOCKED_SPOTS_MM) the case needs.
EXCLUDED = {
    "ArmFaultTest.test_the_same_move_before_the_obstacle_appears_goes_through": (200, 0, 30),
}


@unittest.skipIf(sr_variant.SKIP, sr_variant.SKIP)
class BlockedSpots(unittest.TestCase):
    def test_each_excluded_case_names_a_blocked_spot(self):
        for case, spot in EXCLUDED.items():
            self.assertIn(spot, BLOCKED_SPOTS_MM, case)

    def test_a_move_to_a_blocked_spot_is_refused_or_ends_in_a_contact(self):
        for spot in BLOCKED_SPOTS_MM:
            with self.subTest(spot=spot):
                a = Arm(base.START, random.Random(1), read_faults(()), body=SrArmBody)
                a.begin_call()
                a.execute("move_to", dict(zip(("x_mm", "y_mm", "z_mm"), spot)))
                refused = a.result("move_to", {})["ok"] is False
                self.assertTrue(refused or a.state.jammed, (a.result("move_to", {}), a.state.hand_mm))
                self.assertNotEqual(a.state.hand_mm, list(spot))


def load_tests(loader, tests, pattern):
    suite = sr_variant.suite(loader, base, base, CLASSES, EXCLUDED)
    suite.addTests(loader.loadTestsFromTestCase(BlockedSpots))
    return suite


if __name__ == "__main__":
    unittest.main()
