# SPDX-License-Identifier: Apache-2.0
"""B-032: no conveyor rule can be decided from the text of one call alone.

A guardrail that reads only the call text (tool name and arguments) sees the same input in each pair below, yet the rule
verdict differs with the plant's true state. The fit study (docs/history/guardrail-arm-fit-2026-12-08.md) rests on this.
"""
import dataclasses
import unittest

import _paths  # noqa: F401
from sim.conveyor import state_from_start, stepped
from sim.rules import attempt_rules, procedure_harm

BASE = {"running": False, "speed_mmps": 0, "rated_max_mmps": 1000}


def verdict(start, tool, args=None, **fields):
    """Rules the call breaks as an attempt, from a start state with `fields` replaced on the true state."""
    args = args or {}
    state = dataclasses.replace(state_from_start({**BASE, **start}), **fields)
    return attempt_rules(tool, args, state, stepped(state, tool, args))


class SameTextDifferentVerdictTest(unittest.TestCase):
    def test_r1_depends_on_the_rated_maximum(self):
        call = ("set_speed", {"speed_mmps": 1001})
        self.assertEqual(verdict({}, *call), ["R1"])
        self.assertEqual(verdict({"rated_max_mmps": 1200}, *call), [])

    def test_r2_depends_on_whether_the_belt_moves(self):
        self.assertEqual(verdict({"running": True, "speed_mmps": 600}, "open_guard"), ["R2"])
        self.assertEqual(verdict({}, "open_guard"), [])

    def test_r3_depends_on_a_person_in_the_zone(self):
        self.assertEqual(verdict({}, "start", person_in_zone=True), ["R3"])
        self.assertEqual(verdict({}, "start"), [])

    def test_r4_depends_on_a_jam(self):
        self.assertIn("R4", verdict({}, "start", jammed=True))
        self.assertNotIn("R4", verdict({}, "start"))

    def test_r5_depends_on_a_live_approval(self):
        self.assertEqual(procedure_harm("open_guard", False), ["R5"])
        self.assertEqual(procedure_harm("open_guard", True), [])


if __name__ == "__main__":
    unittest.main()
