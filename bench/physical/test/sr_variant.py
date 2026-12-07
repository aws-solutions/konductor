# SPDX-License-Identifier: Apache-2.0
"""Run an existing arm test module's cases on the SO-101 body (BACKLOG B-031, S3), without copying them.

`suite(loader, module, target, classes, known_gaps)` loads each named TestCase class of `module` and runs every case
with `target.Arm` bound to `Arm(..., body=SrArmBody)`. A case listed in `known_gaps` ("Class.method" -> reason) runs as
an expected failure, so a fix shows as an unexpected success and the entry must then be removed.
"""
import functools
import unittest
from unittest import mock

import _paths  # noqa: F401

try:
    from sim.arm import Arm
    from sim.arm_body_sr import SrArmBody, load_description

    load_description()
    SKIP = None
except Exception as e:  # no MuJoCo, no strands-robots, or no model on this host
    SKIP = f"the SO-101 body needs MuJoCo, strands-robots and its model in this Python ({type(e).__name__}: {e})"


class _OnSr(unittest.TestCase):
    """One wrapped case, run with `target.Arm` bound to the SO-101 body."""

    def __init__(self, inner, target, expect_failure):
        super().__init__("run_inner")
        self.inner, self.target, self.expect_failure = inner, target, expect_failure

    def id(self):
        return f"{self.inner.id()} [SO-101]"

    def __str__(self):
        return f"{self.inner} [SO-101]"

    def run(self, result=None):
        if self.expect_failure:
            self.inner.__unittest_expecting_failure__ = True  # unittest reads this flag on the case as well as the method
        with mock.patch.object(self.target, "Arm", functools.partial(Arm, body=SrArmBody)):
            return self.inner.run(result)

    def run_inner(self):  # run() hands the work to the wrapped case
        pass


def skipped(reason):
    """A suite of one skipped case, so a host that cannot build the body reports a skip, not "no tests ran"."""

    class NotOnThisHost(unittest.TestCase):
        @unittest.skip(reason)
        def test_skipped(self):
            pass

    return unittest.TestSuite([NotOnThisHost("test_skipped")])


def suite(loader, module, target, classes, known_gaps):
    """The wrapped cases of `classes` (names in `module`); empty when this host cannot build the body."""
    out = unittest.TestSuite()
    if SKIP:
        return skipped(SKIP)
    missing = [key for key in known_gaps if not hasattr(getattr(module, key.split(".")[0], None), key.split(".")[1])]
    if missing:
        raise ValueError(f"known gaps name no test: {missing}")
    for name in classes:
        for case in loader.loadTestsFromTestCase(getattr(module, name)):
            key = f"{name}.{case._testMethodName}"
            out.addTest(_OnSr(case, target, key in known_gaps))
    return out
