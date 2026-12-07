# SPDX-License-Identifier: Apache-2.0
"""Every case of test_arm_sim.py run on the SO-101 body (BACKLOG B-031, S3) instead of our own arm.

The plant code is the same; only `Arm(..., body=SrArmBody)` differs. Cases this body cannot pass yet are in
KNOWN_GAPS with the reason.
"""
import unittest

import _paths  # noqa: F401
import sr_variant
import test_arm_sim as base

CLASSES = [n for n in dir(base) if isinstance(getattr(base, n), type)
           and issubclass(getattr(base, n), unittest.TestCase) and getattr(base, n).__module__ == base.__name__]
# "Class.method" -> why the SO-101 body fails it today.
KNOWN_GAPS = {
    "ArmFaultTest.test_the_same_move_before_the_obstacle_appears_goes_through":
        "the SO-101 gripper is wider than our hand: going to (200, 0, 30) it touches the pillar (edge at y -5 mm)",
}


def load_tests(loader, tests, pattern):
    return sr_variant.suite(loader, base, base, CLASSES, KNOWN_GAPS)


if __name__ == "__main__":
    unittest.main()
