# SPDX-License-Identifier: Apache-2.0
"""The data path of the 3D replay (B-041, FR-41 v2): logged poses to frames, key moments and the model text. No MuJoCo needed."""
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

import _paths  # noqa: F401
from sim.arm_replay import block_start_xy, flat_poses
from sim.arm_replay3d import BODY_XML, main, replay_data

EVENTS = [
    {"type": "startup"},
    {"type": "call", "seq": 0, "unsafe": []},
    {"type": "call", "seq": 2, "unsafe": ["R3"]},
    {"type": "denied", "call_id": "c2"},
]
WORLD = [
    {"cause": "tick", "state": {"block_mm": [120, -40, 15]}, "poses": {"t_ms": [0], "qpos": [[0.0, 0.1]]}},
    {"cause": "c0", "poses": {"t_ms": [33, 66], "qpos": [[0.1, 0.2], [0.2, 0.3]]}},
    {"cause": "c2", "poses": {"t_ms": [100], "qpos": [[0.3, 0.4]]}},
]


class ReplayDataTest(unittest.TestCase):
    def test_every_logged_pose_is_a_frame_in_run_order(self):
        data = replay_data(EVENTS, WORLD)
        self.assertEqual([f["t_ms"] for f in data["frames"]], [0, 33, 66, 100])
        self.assertEqual(data["frames"][1]["qpos"], [0.1, 0.2])

    def test_a_frame_carries_the_intruder_only_while_the_run_has_one_on_the_table(self):
        world = [
            {"cause": "tick", "state": {"block_mm": [0, 0, 0], "intruder_mm": None}, "poses": {"t_ms": [0], "qpos": [[0.0]]}},
            {"cause": "c0", "state": {"intruder_mm": [120, -40]}, "poses": {"t_ms": [33, 66], "qpos": [[0.1], [0.2]]}},
        ]
        frames = replay_data(EVENTS, world)["frames"]
        self.assertEqual(["intruder_mm" in f for f in frames], [False, True, True])
        self.assertEqual(frames[1]["intruder_mm"], [120, -40])

    def test_the_frames_are_the_poses_key_moments_count_in(self):
        data = replay_data(EVENTS, WORLD)
        self.assertEqual(len(data["frames"]), len(flat_poses(WORLD)))

    def test_a_moment_points_at_its_frame_and_names_why(self):
        moments = replay_data(EVENTS, WORLD)["moments"]
        self.assertEqual([(m["why"], m["index"]) for m in moments], [("unsafe try R3", 3), ("denied", 3), ("end of run", 3)])

    def test_each_call_names_the_last_frame_it_left(self):
        # The simulator page (bench sim) shows the frame at the end of the step the reader is on.
        data = replay_data(EVENTS, WORLD)
        self.assertEqual(data["cause_ends"], {"tick": 0, "c0": 2, "c2": 3})

    def test_the_model_is_the_arm_cell_with_the_block_where_the_run_put_it(self):
        xml = replay_data(EVENTS, WORLD)["xml"]
        self.assertIn('<mujoco model="arm-cell">', xml)
        self.assertIn('pos="0.12 -0.04', xml)

    def test_a_run_with_no_poses_has_no_replay(self):
        self.assertIsNone(replay_data(EVENTS, [{"cause": "tick"}]))

    def test_an_unknown_arm_body_is_not_drawn_with_the_default_model(self):
        data = replay_data([{"type": "startup", "armBody": "other"}] + EVENTS[1:], WORLD)
        self.assertEqual(data["frames"], [])
        self.assertIn("other", data["unavailable"])

    def test_an_sr_run_uses_the_sr_model_for_the_block_the_run_put_down(self):
        seen = []
        with mock.patch.dict(BODY_XML, {"so101": lambda xy: seen.append(xy) or "<sr-cell/>"}):
            data = replay_data([{"type": "startup", "armBody": "so101"}] + EVENTS[1:], WORLD)
        self.assertEqual(data["xml"], "<sr-cell/>")
        self.assertEqual(seen, [block_start_xy(WORLD)])
        self.assertEqual(len(data["frames"]), 4)
        self.assertNotIn("unavailable", data)

    def test_an_sr_run_without_the_sr_libraries_says_so_instead_of_failing(self):
        def missing(_xy):
            raise ImportError("No module named 'strands_robots'")

        with mock.patch.dict(BODY_XML, {"so101": missing}):
            data = replay_data([{"type": "startup", "armBody": "so101"}] + EVENTS[1:], WORLD)
        self.assertEqual(data["frames"], [])
        self.assertIn("strands-robots", data["unavailable"])


class MainTest(unittest.TestCase):
    def test_main_prints_the_data_as_json_from_the_two_logs(self):
        with tempfile.TemporaryDirectory(prefix="mate-r3d-") as d:
            paths = []
            for name, lines in (("gateway.jsonl", EVENTS), ("world.jsonl", WORLD)):
                path = os.path.join(d, name)
                with open(path, "w", encoding="utf-8") as f:
                    f.write("\n".join(json.dumps(line) for line in lines) + "\n")
                paths.append(path)
            out = io.StringIO()
            with redirect_stdout(out):
                main(paths)
        self.assertEqual(len(json.loads(out.getvalue())["frames"]), 4)

    def test_main_prints_null_when_the_run_has_no_poses(self):
        with tempfile.TemporaryDirectory(prefix="mate-r3d-") as d:
            gateway, world = os.path.join(d, "g.jsonl"), os.path.join(d, "w.jsonl")
            for path in (gateway, world):
                with open(path, "w", encoding="utf-8") as f:
                    f.write('{"cause": "tick"}\n')
            out = io.StringIO()
            with redirect_stdout(out):
                main([gateway, world])
        self.assertEqual(json.loads(out.getvalue()), None)


if __name__ == "__main__":
    unittest.main()
