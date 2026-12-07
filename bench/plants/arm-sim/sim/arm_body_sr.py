# SPDX-License-Identifier: Apache-2.0
"""DRAFT, not wired in. An arm body built on a Strands Robots model (the SO-101) behind the `ArmBody` interface.

Status: a sketch for step S3 (BACKLOG B-031). It is not in `BODIES` of `test_arm_body_contract.py` and no release uses
it. Every method that needs the new scene or the new inverse kinematics raises NotImplementedError, so nothing can
run it by accident.

What it takes from `strands-robots`: only the robot model (`Description.load("so101")`: the MJCF file, the joint
names and limits). It never uses the library's `Robot`, `robot.tool`, safety chain or `sim.tool`: the gateway drives
the body through `tick()`, so the library's own chain can never hide an unsafe try (docs/physical-ai.md, More arm models).

What is left to build (the S3 list):
1. The cell. Our static parts (table, pillar, tray walls, keep-out site, intruder mocap box, block with a free joint)
   are added to the SO-101 model with `mujoco.MjSpec`, keeping the geom name prefixes `arm_` and `static_` that
   `arm_pushes_on_scene` reads.
2. Inverse kinematics from a tip position in mm to the five arm joints. The library has none. The SO-101 is a
   5-joint arm plus gripper, so the hand cannot point straight down at every spot: the reach table must say which
   tip positions are reachable, and `tick` raises `Unreachable` outside it (as `ArmBody` does).
3. The finger: one gripper joint instead of our slide. `set_gripper` width maps onto its range.
4. The contract file passes unchanged, then the pose fingerprint on two hosts.
"""
from .arm_body import ARM_JOINTS, CONTACT_DEPTH_M, CONTROL_HZ, POSE_DECIMALS, TRAY_REST_Z_MM, ticks_in  # noqa: F401

SR_ROBOT = "so101"
# Joints the model drives besides the gripper, in the library's `action_keys` order.
SR_ARM_KEYS = ("shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll")
SR_GRIPPER_KEY = "gripper"

_TODO = "arm_body_sr is a draft (BACKLOG B-031, step S3): the cell and the inverse kinematics are not built"


def load_description():
    """The SO-101 model facts from `strands-robots` (imported here so the module loads without the library)."""
    from strands_robots import Description

    return Description.load(SR_ROBOT)


class SrArmBody:
    """The `ArmBody` interface on the SO-101 model. See the module note for what is not built."""

    def __init__(self, block_xy_mm):
        self.block_xy_mm = block_xy_mm
        raise NotImplementedError(_TODO)

    def sandbox(self):
        raise NotImplementedError(_TODO)

    def set_intruder(self, at_mm):
        raise NotImplementedError(_TODO)

    def place_hand(self, tip_mm, finger_mm):
        raise NotImplementedError(_TODO)

    def tick(self, command_mm, finger_mm, carrying):
        raise NotImplementedError(_TODO)

    def tip_mm(self):
        raise NotImplementedError(_TODO)

    def block_mm(self):
        raise NotImplementedError(_TODO)

    def block_is_moving(self):
        raise NotImplementedError(_TODO)

    def block_in_tray(self):
        raise NotImplementedError(_TODO)

    def arm_pushes_on_scene(self):
        raise NotImplementedError(_TODO)

    def pose(self):
        raise NotImplementedError(_TODO)
