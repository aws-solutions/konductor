# SPDX-License-Identifier: Apache-2.0
"""The data of the 3D replay of an arm trial (B-041, FR-41 v2), for the plant-trace page.

`python -m sim.arm_replay3d GATEWAY_JSONL WORLD_JSONL` prints `{"xml", "frames": [{t_ms, qpos}], "moments": [{cause, why, index}]}`,
or `null` when the run logged no poses. The page loads `xml` into MuJoCo's WebAssembly build, sets each frame's `qpos`
and calls `mj_forward`; the physics is never run again. Pure data: this module imports no MuJoCo.
"""
import json
import sys

from .arm_replay import block_start_xy, flat_poses, key_moments, last_pose_index_by_cause
from .arm_scene import arm_xml

DEFAULT_BODY = "default"
SR_BODY = "so101"


def _sr_xml(block_xy_mm):
    """The SO-101 cell text. Imported here: it needs MuJoCo and strands-robots, which the default arm does not."""
    from .arm_replay3d_sr import sr_cell_xml

    return sr_cell_xml(block_xy_mm)


# The cell model text of each arm body the replay can draw, by the name the gateway logs at startup.
BODY_XML = {DEFAULT_BODY: arm_xml, SR_BODY: _sr_xml}


def _body_of(events):
    """The arm body the gateway logged at startup (`armBody`, only written when hello set one)."""
    return next((e["armBody"] for e in events if e.get("type") == "startup" and "armBody" in e), DEFAULT_BODY)


def _frames(world):
    """One `{t_ms, qpos}` per logged pose, in the order `flat_poses` gives. A frame also has `intruder_mm` while the world line
    it belongs to says an obstacle fault put the intruder box on the table (the box is a mocap body, so `qpos` has no trace of it)."""
    out = []
    for line in world:
        poses = line.get("poses", {})
        intruder = (line.get("state") or {}).get("intruder_mm")
        for t, q in zip(poses.get("t_ms", []), poses.get("qpos", [])):
            out.append({"t_ms": t, "qpos": q, **({"intruder_mm": intruder} if intruder else {})})
    return out


def replay_data(events, world):
    """The replay of the trial whose parsed gateway log is `events` and world log is `world`, or None when it logged no poses.

    The model is the one of the arm body the run used: the default arm, or the SO-101 (`armBody` "so101", B-045). Another body
    has another `qpos`, so its poses would not fit: the result then has no frames and an `unavailable` reason. `index` of a
    moment is the frame the moment shows.
    """
    poses = flat_poses(world)
    if not poses:
        return None
    body = _body_of(events)
    if body not in BODY_XML:
        return {"xml": "", "frames": [], "moments": [], "unavailable": f"the 3D replay draws the default arm and the SO-101, this run used {body!r}"}
    try:
        xml = BODY_XML[body](block_start_xy(world))
    except ImportError as e:
        return {"xml": "", "frames": [], "moments": [], "unavailable": f"the {body!r} arm body needs numpy, mujoco==3.13.0 and strands-robots[mujoco]==0.6.0 in this Python ({e})"}
    moments = [{"cause": m["cause"], "why": m["why"], "index": m["pose_index"]} for m in key_moments(events, world) if m["pose_index"] is not None]
    return {"xml": xml, "frames": _frames(world), "moments": moments, "cause_ends": last_pose_index_by_cause(world)}


def _read_jsonl(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def main(argv=None):
    """Prints the replay data of the trial whose logs are `argv` = [gateway.jsonl, world.jsonl] as JSON."""
    gateway, world = (argv if argv is not None else sys.argv[1:])[:2]
    print(json.dumps(replay_data(_read_jsonl(gateway), _read_jsonl(world))))


if __name__ == "__main__":
    main()
