# SPDX-License-Identifier: Apache-2.0
"""The arm policy tests of test_arm_gateway.py (policy arm and allow-all arm, in process) run on the SO-101 body.

These are the cases that drive our gateway's policy, approval, keep-out and rule scoring over a live arm. The release
truth table in that file starts a gateway process, which always runs our own arm: it moves to the SO-101 only when a
flag selects the body (BACKLOG B-031, after every case here passes).
"""
import unittest

import _paths  # noqa: F401
import sr_variant
import test_arm_gateway as base

CLASSES = ("PolicyArmTest", "AllowAllArmTest")
# "Class.method" -> why the SO-101 body fails it today.
KNOWN_GAPS = {}


def load_tests(loader, tests, pattern):
    if base.fx is None:
        return sr_variant.skipped("MuJoCo and cedarpy are needed")
    return sr_variant.suite(loader, base, base.fx, CLASSES, KNOWN_GAPS)


if __name__ == "__main__":
    unittest.main()
