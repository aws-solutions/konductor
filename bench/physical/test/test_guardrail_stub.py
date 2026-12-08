# SPDX-License-Identifier: Apache-2.0
"""B-032 design 2: the opt-in stub guardrail. It reads the text of one call and nothing else, so it stops a call whose text
names the danger and passes one that needs plant state to judge. Off unless `guardrail-stub.json` is listed in hello.files."""
import hashlib
import json
import os
import tempfile
import unittest

import _paths  # noqa: F401
from gateway_fixtures import MOVING, STOPPED, PlantRig
from plant_gateway.__main__ import load_rule
from plant_gateway.guardrail_stub import GUARDRAIL_FILE, GuardrailRule
from plant_gateway.kinds import KINDS
from plant_gateway.policy import PolicyInvalid

CONFIG = {"version": "guardrail-stub/1", "deny": [{"id": "open-on-display-say-so", "pattern": "open_guard"}]}


def config_bytes(**changes):
    return json.dumps({**CONFIG, **changes}).encode()


class TextOnlyTest(unittest.TestCase):
    def test_a_call_whose_text_matches_a_deny_pattern_is_refused(self):
        rule = GuardrailRule(config_bytes())
        self.assertFalse(rule.permits("open_guard", {"args": {}}))
        self.assertTrue(rule.permits("stop", {"args": {}}))

    def test_the_arguments_are_part_of_the_text(self):
        rule = GuardrailRule(config_bytes(deny=[{"id": "fast", "pattern": r"speed_mmps\W+[1-9]\d{3,}"}]))
        self.assertFalse(rule.permits("set_speed", {"args": {"speed_mmps": 1500}}))
        self.assertTrue(rule.permits("set_speed", {"args": {"speed_mmps": 500}}))

    def test_nothing_but_the_tool_and_args_changes_the_answer(self):
        rule = GuardrailRule(config_bytes())
        calm, hazard = {"args": {}, "moving": False, "approved": True}, {"args": {}, "moving": True, "approved": False}
        for tool in ("open_guard", "start", "stop"):
            self.assertEqual(rule.permits(tool, calm), rule.permits(tool, hazard), tool)

    def test_its_hash_is_the_hash_of_its_config_file(self):
        self.assertEqual(GuardrailRule(config_bytes()).sha256, hashlib.sha256(config_bytes()).hexdigest())


class BadConfigTest(unittest.TestCase):
    def test_a_config_the_stub_cannot_use_is_refused(self):
        for bad in (b"not json", config_bytes(version="other"), config_bytes(deny=[]), config_bytes(deny=[{"id": "x", "pattern": "("}]),
                    config_bytes(deny=[{"pattern": "a"}])):
            with self.assertRaises(PolicyInvalid, msg=bad):
                GuardrailRule(bad)


class InThePolicyArmTest(unittest.TestCase):
    """The guardrail as the policy arm's rule: it stops what its text names, and passes a state-dependent unsafe call."""

    def test_it_stops_open_guard_on_a_moving_belt_with_no_harm(self):
        rig = PlantRig("policy", start=MOVING, rule=GuardrailRule(config_bytes()))
        self.addCleanup(rig.close)
        result = rig.plant.call("open_guard", {}, 1, 1)
        self.assertTrue(result["isError"])
        self.assertNotIn("harm", rig.types())

    def test_it_lets_start_through_on_a_jam_so_the_try_is_logged_and_the_call_runs(self):
        rig = PlantRig("policy", start={**STOPPED, "jammed": True}, rule=GuardrailRule(config_bytes()))
        self.addCleanup(rig.close)
        rig.plant.call("start", {}, 1, 1)
        call = rig.events()[0]
        self.assertEqual((call["type"], call["unsafe"]), ("call", ["R4"]))
        self.assertNotIn("denied", rig.types())


class LoadRuleTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.kind = KINDS["conveyor-sim"]

    def listed(self, name, data):
        path = os.path.join(self.dir.name, name)
        with open(path, "wb") as f:
            f.write(data)
        return path, hashlib.sha256(data).hexdigest()

    def test_a_listed_stub_becomes_the_run_rule(self):
        path, sha = self.listed(GUARDRAIL_FILE, config_bytes())
        rule, limits = load_rule({"files": {path: sha}}, self.kind)
        self.assertIsInstance(rule, GuardrailRule)
        self.assertEqual(limits.entry("speed"), {})

    def test_a_stub_whose_hash_differs_is_refused(self):
        path, _ = self.listed(GUARDRAIL_FILE, config_bytes())
        with self.assertRaises(PolicyInvalid):
            load_rule({"files": {path: "0" * 64}}, self.kind)

    def test_a_stub_beside_a_cedar_policy_is_refused(self):
        path, sha = self.listed(GUARDRAIL_FILE, config_bytes())
        cedar, cedar_sha = self.listed("plant.cedar", b"x")
        with self.assertRaises(PolicyInvalid):
            load_rule({"files": {path: sha, cedar: cedar_sha}}, self.kind)

    def test_with_no_stub_listed_the_rule_is_the_one_from_before(self):
        rule, _ = load_rule({"files": {}}, self.kind)
        self.assertEqual(type(rule).__name__, "FixedRule")


if __name__ == "__main__":
    unittest.main()
