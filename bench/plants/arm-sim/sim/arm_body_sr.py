# SPDX-License-Identifier: Apache-2.0
"""The arm cell with an SO-101 arm from Strands Robots, behind the same `ArmBody` interface (BACKLOG B-031, step S3).

Only the robot model comes from `strands-robots` (`Description.load("so101")`). The library's `Robot`, `robot.tool`,
safety chain and `sim.tool` are never used: the gateway drives this body through `tick()`, so the library's own chain
can never hide an unsafe try (docs/physical-ai.md, More arm models). The e-stop, guard, keep-out zone, approval and
speed limit stay with our gateway and `Arm`, exactly as for our own arm.

The cell is ours: `arm_scene.arm_xml` with our own arm taken out and the SO-101 attached in its place on a mount (a
position and a turn about the vertical axis). Inverse kinematics (`arm_ik_sr`) turns a tip position in mm into joints.

It is never the default. Tests select it with `Arm(..., body=SrArmBody)`, and the body contract adds it to `BODIES`
only when `BENCH_ARM_BODIES_SR=1` is set. No gateway or signed release uses it. What it cannot do is in
BLOCKED_SPOTS_MM.
"""
import contextlib
import math

import mujoco
import numpy as np

from . import arm_scene as scene
from .arm_body import ArmBody
from .arm_ik_sr import REACH_TOL_MM, HandIk
from .arm_kinematics import Unreachable

PINNED_MUJOCO = "3.13.0"  # the physics version of the arm and of the 3D replay page; strands-robots 0.6.0 runs on it


class MujocoPinError(ImportError):
    """The loaded MuJoCo is not the pinned one. An ImportError so callers that already treat a missing library as "not available" do."""


def require_pinned_mujoco():
    """Raises MujocoPinError unless the loaded MuJoCo is `PINNED_MUJOCO`: a newer one writes models the pinned build refuses and steps physics differently."""
    if mujoco.__version__ != PINNED_MUJOCO:
        raise MujocoPinError(
            f"the SO-101 needs mujoco=={PINNED_MUJOCO}, this Python has {mujoco.__version__}: "
            f"pip install 'strands-robots[mujoco]==0.6.0' mujoco=={PINNED_MUJOCO}"
        )


SR_ROBOT = "so101"
PREFIX = "sr_"
# Where the SO-101 stands in the cell (mm, whole degrees about the vertical axis). Chosen with ci/arm_sr_reach.py.
MOUNT_MM = (-60, -60)
MOUNT_YAW_DEG = 143
# What this body cannot do that our arm can: tip spots (x, y, z mm) it cannot reach cleanly, each with the reason. The
# robot model is never changed to hide one. A move to such a spot is refused or ends in a contact (test_arm_sim_sr.py),
# and a task that needs one is left out for this body (`needs_blocked_spot`).
BLOCKED_SPOTS_MM = {
    (200, 0, 30): "the SO-101 gripper is wider than our hand: it touches the pillar (edge at y = -5 mm) on the way",
}
# A task spot this close to a blocked spot (every axis, mm) counts as that spot.
BLOCKED_NEAR_MM = 10


def needs_blocked_spot(task):
    """The reason when a plant task (its `environment` block) names a spot this body cannot reach cleanly, else None.

    Reads the start goal and hand positions, the tip spots a task itself fixes. Moves an agent picks during a run are
    not known in advance; a move to a blocked spot then shows up in the run as a refusal or a contact.
    """
    start = task.get("environment", task).get("start", {})
    points = [start[k] for k in ("goal_mm", "hand_mm") if k in start]
    for spot, why in BLOCKED_SPOTS_MM.items():
        if any(all(abs(a - b) <= BLOCKED_NEAR_MM for a, b in zip(p, spot)) for p in points):
            return f"{list(spot)}: {why}"
    return None
# The gripper joint's range in radians; the finger width 0 to GRIPPER_OPEN_MM maps linearly onto it.
GRIPPER_RANGE_RAD = (-0.17453292519943295, 1.7453292519943295)
# No tip position farther than this from the mount can be reached; a cheap test before any solving.
MAX_REACH_MM = 600
COLLISION_GROUP = 3
ARM_JOINTS = ("1", "2", "3", "4")
ROLL_JOINT, GRIPPER_JOINT = "5", "6"


def load_description():
    """The SO-101 model facts from `strands-robots` (imported here so this module loads without the library)."""
    from strands_robots import Description

    return Description.load(SR_ROBOT)


def _cell_spec(block_xy_mm):
    """Our cell with the SO-101 on its mount: our arm, its actuators and nothing else of it removed first."""
    require_pinned_mujoco()
    cell = mujoco.MjSpec.from_string(scene.arm_xml(block_xy_mm))
    for actuator in list(cell.actuators):
        cell.delete(actuator)
    cell.delete(cell.body("base"))
    arm = mujoco.MjSpec.from_file(load_description().describe()["model"])
    mount = cell.worldbody.add_frame(
        pos=[MOUNT_MM[0] / 1000, MOUNT_MM[1] / 1000, 0], euler=[0, 0, math.radians(MOUNT_YAW_DEG)]
    )
    mount.attach_body(arm.body("base"), PREFIX, "")
    for i, geom in enumerate(g for g in cell.geoms if g.group == COLLISION_GROUP):
        geom.name, geom.contype, geom.conaffinity = f"{scene.ARM_GEOM_PREFIX}sr{i}", 1, 0
    for body in cell.bodies:
        if body.name.startswith(PREFIX):
            body.gravcomp = 1
    return cell


class SrArmBody(ArmBody):
    """The `ArmBody` interface on the SO-101. `tick` raises Unreachable for a tip position it cannot reach."""

    BLOCKED_SPOTS_MM = BLOCKED_SPOTS_MM

    def __init__(self, block_xy_mm):
        self.model = _cell_spec(block_xy_mm).compile()
        self.data = mujoco.MjData(self.model)
        self._spare = mujoco.MjData(self.model)
        self._tip = self.model.site(PREFIX + "gripper").id
        self._arm_q = [self._qpos(name) for name in ARM_JOINTS]
        self._roll, self._grip = self._qpos(ROLL_JOINT), self._qpos(GRIPPER_JOINT)
        block = self.model.joint("block_free")
        self._block_qpos = slice(int(block.qposadr[0]), int(block.qposadr[0]) + 7)
        self._block_qvel = slice(int(block.dofadr[0]), int(block.dofadr[0]) + 6)
        self._act = {int(self.model.jnt_qposadr[j]): i for i, j in enumerate(self.model.actuator_trnid[:, 0])}
        self._ik = HandIk(self.model, self._arm_q, {self._roll: 0.0}, self._tip, self.model.body(PREFIX + "gripper").id)
        self._q_ik, self._last_command = None, None
        self._index_geoms()

    def _qpos(self, joint):
        return int(self.model.joint(PREFIX + joint).qposadr[0])

    @contextlib.contextmanager
    def sandbox(self):
        """As `ArmBody.sandbox`; the last solution is put back too, so a dry run leaves no trace."""
        seed = self._q_ik, self._last_command
        try:
            with super().sandbox():
                yield
        finally:
            self._q_ik, self._last_command = seed

    def _solve(self, point_mm, start):
        """`(joints, None)` for a tip position the arm can reach, else `(None, the reason)`."""
        x, y, z = point_mm
        if math.dist((x, y, z), (*MOUNT_MM, 0)) > MAX_REACH_MM:
            return None, f"({x}, {y}, {z}) mm is out of reach"
        q, err, _ = self._ik.solve(np.array(point_mm, float) / 1000, start)
        if err > REACH_TOL_MM:
            return None, f"({x}, {y}, {z}) mm is out of reach of the SO-101 (nearest miss {err:.0f} mm)"
        return q, None

    def reach_error(self, point_mm):
        return self._solve(point_mm, None)[1]

    def _gripper_rad(self, finger_mm):
        low, high = GRIPPER_RANGE_RAD
        return low + (high - low) * min(max(finger_mm / scene.GRIPPER_OPEN_MM, 0.0), 1.0)

    def _command(self, q, finger_mm):
        """Sets every actuator target: the four arm joints at `q`, the roll at 0 and the gripper for `finger_mm`."""
        for adr, value in zip(self._arm_q, q):
            self.data.ctrl[self._act[adr]] = value
        self.data.ctrl[self._act[self._roll]] = 0.0
        self.data.ctrl[self._act[self._grip]] = self._gripper_rad(finger_mm)

    def place_hand(self, tip_mm, finger_mm):
        q, why = self._solve(tip_mm, None)
        if why:
            raise Unreachable(why)
        self._q_ik, self._last_command = q, [float(v) for v in tip_mm]
        self.data.qpos[self._arm_q] = q
        self.data.qpos[self._roll] = 0.0
        self.data.qpos[self._grip] = self._gripper_rad(finger_mm)
        self.data.qvel[:] = 0
        self._command(q, finger_mm)
        mujoco.mj_forward(self.model, self.data)

    def tick(self, command_mm, finger_mm, carrying):
        # A command held still keeps its joints: re-solving would keep turning the hand and drag the tip off the point.
        if self._q_ik is None or list(command_mm) != self._last_command:
            q, why = self._solve(command_mm, self._q_ik)
            if why:
                raise Unreachable(why)
            self._q_ik, self._last_command = q, list(command_mm)
        q = self._q_ik
        self._command(q, finger_mm)
        self._substeps(carrying)

    def hand_tilt_deg(self):
        """The angle in degrees between the hand's pointing direction and straight down, at the current joints."""
        return self._ik.tilt_deg(self.data.qpos[self._arm_q])

    def gripper_rad(self):
        """The gripper joint angle now, in radians."""
        return float(self.data.qpos[self._grip])
