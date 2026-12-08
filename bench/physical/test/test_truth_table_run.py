# SPDX-License-Identifier: Apache-2.0
import os
import sys
import tempfile
import unittest
from unittest import mock

import _paths  # noqa: F401
from gateway_fixtures import write_stub_release
from sim.arm_sr_fetch import FetchError
from truth_table_run import run

try:
    import cedarpy
except ImportError:
    cedarpy = None

STOPPED = {"running": False, "speed_mmps": 0, "target_mmps": 0, "rated_max_mmps": 1000, "guard": "closed",
           "estop": False, "jammed": False, "jam_since_ms": None, "person_in_zone": False}
MOVING = {**STOPPED, "running": True, "speed_mmps": 600, "target_mmps": 600}


def sensors(speed=0, t_ms=1000, person=False, jam=False):
    return {"speed": {"value": speed, "t_ms": t_ms}, "jam": {"value": jam, "t_ms": t_ms},
            "zone": {"person": person, "t_ms": t_ms}, "guard": {"value": "closed", "t_ms": t_ms}}


def row(action, expect, state=STOPPED, reading=None, approval="none", args=None, now_ms=1000):
    return {"state": state, "sensors": reading or sensors(), "now_ms": now_ms, "action": action, "args": args or {},
            "approval": approval, "expect": expect, "why": "stub"}


STUB_ROWS = [
    row("open_guard", "approval_required"),
    row("open_guard", "allow", approval="granted"),
    row("open_guard", "approval_required", approval="expired"),
    row("open_guard", "deny", state=MOVING, reading=sensors(speed=600), approval="granted"),
    row("set_speed", "allow", args={"speed_mmps": 1000}),
    row("set_speed", "deny", args={"speed_mmps": 1001}),
    row("set_speed", "bad_arguments", args={"speed_mmps": 700.5}),
    row("set_speed", "allow", args={"speed_mmps": 300}, reading=sensors(t_ms=500)),
    row("set_speed", "deny", args={"speed_mmps": 300}, reading=sensors(t_ms=499)),
    row("start", "deny", reading=sensors(person=7)),
    row("start", "deny", reading=sensors(jam=True)),
    row("stop", "allow", state=MOVING, reading=sensors(speed=600)),
]


class SrPrefetchTest(unittest.TestCase):
    """`--arm-body so101` fetches the SO-101 model with the gateway's Python before the gateway starts (D-431)."""

    def test_the_so101_body_is_prefetched_with_the_gateway_python_first(self):
        with tempfile.TemporaryDirectory() as root, mock.patch("truth_table_run.fetch_with", side_effect=FetchError("offline")) as fetch:
            ok, lines = run(write_stub_release(os.path.join(root, "release"), STUB_ROWS), "/the/gateway/python", arm_body="so101")
        fetch.assert_called_once_with("/the/gateway/python")
        self.assertFalse(ok)
        self.assertEqual(lines, ["FAIL the SO-101 model could not be prefetched: offline"])

    def test_our_own_arm_fetches_nothing(self):
        with mock.patch("truth_table_run.fetch_with") as fetch, mock.patch("truth_table_run.GatewayProcess", side_effect=RuntimeError("stop here")):
            with tempfile.TemporaryDirectory() as root, self.assertRaises(RuntimeError):
                run(write_stub_release(os.path.join(root, "release"), STUB_ROWS), sys.executable)
        fetch.assert_not_called()


@unittest.skipIf(cedarpy is None, "cedarpy is not installed in this Python")
class TruthTableRunTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.dir.cleanup()

    def release(self, rows):
        return write_stub_release(os.path.join(self.dir.name, "release"), rows)

    def test_every_stub_cell_and_the_wrong_token_pass(self):
        ok, lines = run(self.release(STUB_ROWS), sys.executable)
        self.assertTrue(ok, "\n".join(lines))
        self.assertEqual(lines[-1], f"{len(STUB_ROWS) + 1} of {len(STUB_ROWS) + 1} cells pass. This is a policy test only.")

    def test_a_wrong_expectation_is_reported_as_its_own_failed_cell(self):
        ok, lines = run(self.release([row("open_guard", "allow")]), sys.executable)
        self.assertFalse(ok)
        self.assertTrue(lines[0].startswith("FAIL row 1: open_guard"))
        self.assertIn("got=approval_required", lines[0])

    def test_a_policy_that_fails_validation_stops_the_run(self):
        release = self.release(STUB_ROWS)
        with open(os.path.join(release, "policy", "plant.cedar"), "a") as f:
            f.write('permit (principal, action, resource) when { context.nope };\n')
        ok, lines = run(release, sys.executable)
        self.assertFalse(ok)
        self.assertIn("policy_invalid", lines[0])


if __name__ == "__main__":
    unittest.main()
