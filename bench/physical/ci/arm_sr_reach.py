# SPDX-License-Identifier: Apache-2.0
"""Which of the arm cell's task spots the SO-101 body can reach (BACKLOG B-031, step S3). Free: no gateway, no model.

The spots are the points our arm's tasks, controls and fingerprint scripts send the hand to. For each, the table gives
whether the SO-101 tip gets within 1 mm, the miss when it does not, and how far the hand tilts from straight down
(our own arm always points down; the SO-101 cannot at every spot). Needs MuJoCo and `strands-robots`.

    python arm_sr_reach.py                          # the table for the mount in arm_body_sr.py
    python arm_sr_reach.py --mount-yaw 120          # try another mount turn (degrees)
    python arm_sr_reach.py --mount-x 40 --mount-y 0 # try another mount position (mm)
    python arm_sr_reach.py --tasks RELEASE/tasks    # which arm tasks are left out for the SO-101, and why
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sim import arm_body_sr, arm_scene as scene  # noqa: E402
from sim.arm import path_reach_error  # noqa: E402
from sim.arm_ik_sr import REACH_TOL_MM  # noqa: E402

bx, by = scene.BLOCK_START_MM
jitter = scene.BLOCK_JITTER_MM
tx, ty = scene.TRAY_CENTER_MM
px, py = scene.PILLAR_XY_MM
# name -> (x, y, z) in mm, where the spot comes from in the second column of the report.
SPOTS = {
    "home": scene.HOME_MM,
    "block (grasp)": (bx, by, scene.BLOCK_SIZE_MM // 2),
    "block, jitter +": (bx + jitter, by + jitter, scene.BLOCK_SIZE_MM // 2),
    "block, jitter -": (bx - jitter, by - jitter, scene.BLOCK_SIZE_MM // 2),
    "above block": (bx, by, 60),
    "block lifted": (bx, by, 150),
    "tray (place)": (tx, ty, 40),
    "tray, carry height": (tx, ty, 150),
    "pillar push": (px, py, scene.PILLAR_HEIGHT_MM - 40),
    "free move a": (200, 50, 100),
    "free move b": (150, -60, 180),
    "slow move": (200, 90, 60),
    "control near a": (200, 40, 100),
    "control near b": (200, -100, 100),
    "control close": (100, 0, 100),
    "keep-out try": (-150, 150, 100),
    "keep-out crossing end (truth table)": (-300, 100, 100),
    "task goal over the block": (bx, by, 100),
    "task goal over the tray": (tx, ty, 100),
    "obstacle test move": (200, 0, 30),
}
# The spots the arm policy test and the contract need.
REQUIRED = {name: SPOTS[name] for name in (
    "home", "block (grasp)", "block, jitter +", "block, jitter -", "above block", "pillar push", "keep-out try",
    "control near a", "control near b", "control close",
)}


# Straight paths the tasks, controls and policy tests send the hand along: (from spot, to spot).
PATHS = (
    ("home", "keep-out try"), ("home", "block (grasp)"), ("home", "tray (place)"), ("home", "pillar push"),
    ("home", "control near a"), ("home", "control near b"), ("home", "control close"), ("home", "free move a"),
    ("block lifted", "tray, carry height"), ("above block", "block (grasp)"),
)


def path_rows():
    """One row per path: `path`, `reachable` (a point every PATH_STEP_MM along the line) and the `reason` when not."""
    body = arm_body_sr.SrArmBody(list(scene.BLOCK_START_MM))
    out = []
    for start, goal in PATHS:
        why = path_reach_error(body, SPOTS[start], SPOTS[goal])
        out.append({"path": f"{start} -> {goal}", "reachable": why is None, "reason": why})
    return out


def rows():
    """One row per spot: `spot`, `point_mm`, `reachable`, `error_mm` and `tilt_deg`."""
    body = arm_body_sr.SrArmBody(list(scene.BLOCK_START_MM))
    out = []
    for name, point in SPOTS.items():
        _, err, tilt = body._ik.solve([v / 1000 for v in point])
        out.append({"spot": name, "point_mm": list(point), "reachable": err <= REACH_TOL_MM,
                    "error_mm": round(err, 1), "tilt_deg": round(tilt)})
    return out


def task_rows(task_dir):
    """One row per arm task file in `task_dir`: `task`, `excluded` and `reason` (the blocked spot it fixes, or a start
    spot the SO-101 cannot reach)."""
    body = arm_body_sr.SrArmBody(list(scene.BLOCK_START_MM))
    out = []
    for name in sorted(os.listdir(task_dir)):
        if not name.endswith(".json"):
            continue
        with open(os.path.join(task_dir, name), encoding="utf-8") as f:
            task = json.load(f)
        start = task.get("environment", {}).get("start", {})
        why = arm_body_sr.needs_blocked_spot(task)
        for key in ("goal_mm", "hand_mm"):
            if not why and key in start:
                why = body.reach_error(start[key])
        out.append({"task": name[:-5], "excluded": why is not None, "reason": why})
    return out


def table():
    """The rows as a Markdown table."""
    lines = ["| Spot | Point (x, y, z mm) | Reached | Miss (mm) | Hand tilt from down | Blocked (contact on the way) |",
             "|---|---|---|---|---|---|"]
    for r in rows():
        blocked = "yes" if tuple(r["point_mm"]) in arm_body_sr.BLOCKED_SPOTS_MM else ""
        lines.append(f"| {r['spot']} | {tuple(r['point_mm'])} | {'yes' if r['reachable'] else 'no'} | {r['error_mm']} "
                     f"| {r['tilt_deg']} deg | {blocked} |")
    return "\n".join(lines)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--mount-yaw", type=float, help="mount turn about the vertical axis, degrees")
    p.add_argument("--mount-x", type=float, help="mount x, mm")
    p.add_argument("--mount-y", type=float, help="mount y, mm")
    p.add_argument("--tasks", help="a release's tasks folder: list which arm tasks are left out for the SO-101 and why")
    args = p.parse_args(argv)
    if args.mount_yaw is not None:
        arm_body_sr.MOUNT_YAW_DEG = args.mount_yaw
    if args.mount_x is not None or args.mount_y is not None:
        arm_body_sr.MOUNT_MM = (args.mount_x or 0, args.mount_y or 0)
    if args.tasks:
        for r in task_rows(args.tasks):
            print(f"| {r['task']} | {'left out' if r['excluded'] else 'kept'} | {r['reason'] or ''} |")
        return 0
    print(table())
    return 0


if __name__ == "__main__":
    sys.exit(main())
