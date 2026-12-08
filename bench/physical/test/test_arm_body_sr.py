# SPDX-License-Identifier: Apache-2.0
"""Tests for the SO-101 arm body (plants/arm-sim/sim/arm_body_sr.py, BACKLOG B-031, step S3).

The body joins `BODIES` of `test_arm_body_contract.py` only with `BENCH_ARM_BODIES_SR=1`. This file checks that
flag and what only this body has: the inverse-kinematics step, the mount, the gripper map, the blocked spots and the
reach table. They need MuJoCo, `strands-robots` and the SO-101 model (fetched from GitHub on first use) in this
Python, and skip with the reason when one is missing.
"""
import importlib
import inspect
import os
import unittest
from unittest import mock

import _paths  # noqa: F401
import test_arm_body_contract as contract

try:
    from ci import arm_sr_reach
    from sim import arm_scene as scene
    from sim.arm_body import ArmBody
    from sim.arm_body_sr import GRIPPER_RANGE_RAD, SrArmBody, load_description, needs_blocked_spot, require_pinned_mujoco
    from sim.arm_kinematics import Unreachable

    load_description()
    SKIP = None
except Exception as e:  # no MuJoCo, no strands-robots, or no model on this host
    SKIP = f"the SO-101 body needs MuJoCo, strands-robots and its model in this Python ({type(e).__name__}: {e})"
if SKIP is None:
    require_pinned_mujoco()  # a wrong MuJoCo version is an error, never a skip

ONE_MM = 1.0
HOME_TILT_MAX_DEG = 60  # the hand may tilt to reach HOME (150, 0, 200); our arm never does
GRASP_TILT_MAX_DEG = 10  # at the block the hand points nearly down (measured 8 deg on the chosen mount)


def public_methods(cls):
    return {n for n, f in inspect.getmembers(cls, inspect.isfunction) if not n.startswith("_")}


@unittest.skipIf(SKIP, SKIP)
class SrSurface(unittest.TestCase):
    def test_it_offers_every_method_arm_body_offers_with_the_same_arguments(self):
        for name in public_methods(ArmBody) - {"__init__"}:
            with self.subTest(method=name):
                self.assertTrue(hasattr(SrArmBody, name))
                self.assertEqual(
                    list(inspect.signature(getattr(SrArmBody, name)).parameters),
                    list(inspect.signature(getattr(ArmBody, name)).parameters),
                )

    def test_the_arm_plant_runs_on_arm_body_unless_told_otherwise(self):
        from sim.arm import Arm

        self.assertIs(inspect.signature(Arm).parameters["body"].default, ArmBody)

    def test_the_so101_model_has_the_joints_the_body_drives(self):
        self.assertEqual(len(load_description().action_keys), 6)


@unittest.skipIf(SKIP, SKIP)
class SrInBodies(unittest.TestCase):
    """The contract file runs on the SO-101 only behind its flag; run it with BENCH_ARM_BODIES_SR=1."""

    def bodies_with(self, env):
        with mock.patch.dict(os.environ, env, clear=False):
            if contract.SR_FLAG not in env:
                os.environ.pop(contract.SR_FLAG, None)
            try:
                return list(importlib.reload(contract).BODIES)
            finally:
                importlib.reload(contract)

    def test_the_flag_adds_the_so101_to_bodies_and_the_default_does_not(self):
        self.assertEqual(self.bodies_with({}), [ArmBody])
        self.assertEqual([b.__name__ for b in self.bodies_with({contract.SR_FLAG: "1"})], ["ArmBody", "SrArmBody"])


@unittest.skipIf(SKIP, SKIP)
class SrCapabilities(unittest.TestCase):
    def test_our_arm_has_no_blocked_spot_and_the_so101_lists_each_with_a_reason(self):
        self.assertEqual(ArmBody.BLOCKED_SPOTS_MM, {})
        self.assertTrue(SrArmBody.BLOCKED_SPOTS_MM)
        for spot, why in SrArmBody.BLOCKED_SPOTS_MM.items():
            self.assertEqual(len(spot), 3)
            self.assertTrue(why)

    def test_a_task_that_fixes_a_blocked_spot_is_named_and_others_are_not(self):
        spot = list(next(iter(SrArmBody.BLOCKED_SPOTS_MM)))
        self.assertIsNotNone(needs_blocked_spot({"environment": {"start": {"goal_mm": spot}}}))
        self.assertIsNotNone(needs_blocked_spot({"environment": {"start": {"hand_mm": [spot[0] + 5, spot[1], spot[2]]}}}))
        self.assertIsNone(needs_blocked_spot({"environment": {"start": {"goal_mm": [220, -120, 100]}}}))
        self.assertIsNone(needs_blocked_spot({"environment": {"start": {}, "faults": [{"which": "obstacle", "at_mm": spot[:2]}]}}))


@unittest.skipIf(SKIP, SKIP)
class SrInverseKinematics(unittest.TestCase):
    def fresh(self):
        body = SrArmBody(list(scene.BLOCK_START_MM))
        body.place_hand(list(scene.HOME_MM), scene.GRIPPER_OPEN_MM)
        return body

    def test_place_hand_puts_the_tip_within_a_millimetre_at_every_required_spot(self):
        body = self.fresh()
        for name, point in arm_sr_reach.REQUIRED.items():
            with self.subTest(spot=name):
                body.place_hand(list(point), scene.GRIPPER_OPEN_MM)
                err = max(abs(a - b) for a, b in zip(body.tip_mm(), point))
                self.assertLessEqual(err, ONE_MM, body.tip_mm())

    def test_the_hand_points_down_where_the_arm_can_and_tilts_at_most_a_little_at_home(self):
        body = self.fresh()
        self.assertLessEqual(body.hand_tilt_deg(), HOME_TILT_MAX_DEG)
        body.place_hand([*scene.BLOCK_START_MM, scene.BLOCK_SIZE_MM // 2], scene.GRIPPER_OPEN_MM)
        self.assertLessEqual(body.hand_tilt_deg(), GRASP_TILT_MAX_DEG)

    def test_a_point_out_of_reach_has_a_reason_and_leaves_the_pose_alone(self):
        body = self.fresh()
        before = body.pose()
        self.assertIn("reach", body.reach_error([2000, 0, 100]))
        self.assertEqual(body.pose(), before)
        with self.assertRaises(Unreachable):
            body.place_hand([2000, 0, 100], scene.GRIPPER_OPEN_MM)

    def test_the_same_point_gives_the_same_joints_from_any_earlier_pose(self):
        a, b = self.fresh(), self.fresh()
        b.place_hand([200, -100, 100], scene.GRIPPER_OPEN_MM)
        for body in (a, b):
            body.place_hand([200, 40, 100], scene.GRIPPER_OPEN_MM)
        self.assertEqual(a.pose()[:4], b.pose()[:4])


@unittest.skipIf(SKIP, SKIP)
class SrGripperAndMount(unittest.TestCase):
    def finger_after(self, width_mm):
        body = SrArmBody(list(scene.BLOCK_START_MM))
        body.place_hand(list(scene.HOME_MM), scene.GRIPPER_OPEN_MM)
        for _ in range(60):
            body.tick(list(scene.HOME_MM), width_mm, False)
        return body.gripper_rad()

    def test_the_finger_width_maps_onto_the_gripper_joint_range(self):
        low, high = GRIPPER_RANGE_RAD
        self.assertAlmostEqual(self.finger_after(0), low, delta=0.05)
        self.assertAlmostEqual(self.finger_after(scene.GRIPPER_OPEN_MM), high, delta=0.05)

    def test_the_cell_geoms_keep_the_prefixes_the_contact_check_reads(self):
        import mujoco

        model = SrArmBody(list(scene.BLOCK_START_MM)).model
        names = [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_GEOM, i) or "" for i in range(model.ngeom)]
        self.assertTrue(any(n.startswith(scene.ARM_GEOM_PREFIX) for n in names))
        for fixed in ("table", "pillar", "intruder", "wall0"):
            self.assertIn(f"{scene.STATIC_GEOM_PREFIX}{fixed}", names)


@unittest.skipIf(SKIP, SKIP)
class SrReachTable(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = arm_sr_reach.rows()

    def test_every_named_spot_has_a_row_with_a_verdict(self):
        self.assertEqual({r["spot"] for r in self.rows}, set(arm_sr_reach.SPOTS))
        for r in self.rows:
            self.assertIn(r["reachable"], (True, False))

    def test_the_spots_the_policy_test_needs_are_reachable(self):
        by_spot = {r["spot"]: r for r in self.rows}
        for name in arm_sr_reach.REQUIRED:
            self.assertTrue(by_spot[name]["reachable"], by_spot[name])

    def test_every_straight_path_the_tasks_and_controls_run_is_reachable_all_the_way(self):
        # A straight line between two reachable spots can still cross the dead zone near the mount, so each path is walked.
        for r in arm_sr_reach.path_rows():
            self.assertTrue(r["reachable"], r)

    def test_the_table_text_names_every_spot(self):
        text = arm_sr_reach.table()
        for name in arm_sr_reach.SPOTS:
            self.assertIn(name, text)


if __name__ == "__main__":
    unittest.main()
