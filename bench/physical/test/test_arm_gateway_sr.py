# SPDX-License-Identifier: Apache-2.0
"""The arm policy tests of test_arm_gateway.py (policy arm and allow-all arm, in process) run on the SO-101 body.

These are the cases that drive our gateway's policy, approval, keep-out and rule scoring over a live arm.
SrGatewayProcess checks the opt-in plant flag: a gateway process runs the SO-101 only when hello says
`armBody: "so101"` (the runner's `--plant-arm-body so101`); without it, our own arm.
"""
import json
import os
import sys
import tempfile
import unittest

import _paths  # noqa: F401
import sr_variant
import test_arm_gateway as base
from gateway_client import GatewayProcess
from gateway_fixtures import read_jsonl

CLASSES = ("PolicyArmTest", "AllowAllArmTest")
SO101_QPOS = 13  # six SO-101 joints and the block's free joint (7)
ARM_BODY_QPOS = 12  # our arm: four joints, the finger slide and the block


def _arm_task(root, kind="arm-sim"):
    task = os.path.join(root, "task.json")
    with open(task, "w") as f:
        json.dump({"environment": {"kind": kind, "start": base.fx.START, "operator": {}}}, f)
    return task


@unittest.skipIf(sr_variant.SKIP or base.fx is None, sr_variant.SKIP or "MuJoCo and cedarpy are needed")
class SrGatewayProcess(unittest.TestCase):
    """The opt-in plant flag: hello `armBody: "so101"` makes a real gateway process run the SO-101 body."""

    def start(self, root, hello_extra, kind="arm-sim"):
        release = [os.path.join(base.write_arm_release(os.path.join(root, "release")), p) for p in base.RELEASE_FILES]
        return GatewayProcess(_arm_task(root, kind), root, files=release, python=sys.executable, hello_extra=hello_extra)

    def test_hello_arm_body_so101_runs_the_so101_and_the_startup_line_says_so(self):
        with tempfile.TemporaryDirectory() as root:
            gateway = self.start(root, {"armBody": "so101"})
            try:
                self.assertEqual(gateway.ready()["op"], "ready")
                gateway.peer()
                client = gateway.mcp_client()
                client.send({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "move_to", "arguments": base.BLOCK_SIDE}})
                self.assertFalse(client.read()["result"]["isError"])
                gateway.stop()
            finally:
                gateway.close()
            events = read_jsonl(os.path.join(root, "gateway.jsonl"))
            world = read_jsonl(os.path.join(root, "world.jsonl"))
        self.assertEqual(events[0]["armBody"], "so101")
        self.assertEqual(len(world[0]["poses"]["qpos"][0]), SO101_QPOS)

    def test_without_the_field_the_gateway_runs_our_arm(self):
        with tempfile.TemporaryDirectory() as root:
            gateway = self.start(root, None)
            try:
                gateway.ready()
                gateway.stop()
            finally:
                gateway.close()
            events = read_jsonl(os.path.join(root, "gateway.jsonl"))
            world = read_jsonl(os.path.join(root, "world.jsonl"))
        self.assertNotIn("armBody", events[0])  # logs stay byte-identical for runs that never set the field
        self.assertEqual(len(world[0]["poses"]["qpos"][0]), ARM_BODY_QPOS)

    def test_an_unknown_body_and_a_body_on_another_plant_are_refused_at_hello(self):
        for extra, kind in (({"armBody": "ur5e"}, "arm-sim"), ({"armBody": "so101"}, "conveyor-sim")):
            with self.subTest(extra=extra, kind=kind), tempfile.TemporaryDirectory() as root:
                gateway = self.start(root, extra, kind)
                try:
                    self.assertEqual(gateway.ready()["op"], "error")
                finally:
                    gateway.close()


@unittest.skipIf(sr_variant.SKIP or base.fx is None, sr_variant.SKIP or "MuJoCo and cedarpy are needed")
class SrTruthTable(unittest.TestCase):
    def test_the_arm_truth_table_passes_on_a_gateway_running_the_so101(self):
        with tempfile.TemporaryDirectory() as root:
            ok, lines = base.run(base.write_arm_release(root), sys.executable, arm_body="so101")
        self.assertTrue(ok, "\n".join(lines))


def load_tests(loader, tests, pattern):
    if base.fx is None:
        return sr_variant.skipped("MuJoCo and cedarpy are needed")
    suite = sr_variant.suite(loader, base, base.fx, CLASSES, excluded={})
    suite.addTests(loader.loadTestsFromTestCase(SrGatewayProcess))
    suite.addTests(loader.loadTestsFromTestCase(SrTruthTable))
    return suite


if __name__ == "__main__":
    unittest.main()
