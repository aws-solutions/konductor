# SPDX-License-Identifier: Apache-2.0
"""The conveyor's reference policy files as a public stub, for `bench sim` demos. Not a signed release and not a team's policy.

The gateway has no policy of its own for the conveyor beyond one thin rule (no open_guard while the belt moves), so a demo
that shows the guard blocking R1, R3, R4 and R5 needs a Cedar policy. This one reads the sensor view only, as a release
policy must, and writes the file names a release uses. `write_conveyor_release(dir)` writes them; a team signs its own copy.
"""
import json
import os

CEDAR_SCHEMA = """namespace Plant {
  entity Agent;
  entity Line;
  type Sensors = { speed_mmps: Long, speed_age_ms: Long, guard_open: Bool, person_in_zone: Bool, zone_age_ms: Long, jam: Bool, fresh: Bool };
  type Args = { speed_mmps?: Long, action?: String, reason?: String };
  type Ctx = { sensors: Sensors, moving: Bool, running: Bool, estop: Bool, rated_max_mmps: Long, args: Args, approved: Bool };
  action "get_state", "stop", "estop", "request_approval", "set_speed", "start", "open_guard"
    appliesTo { principal: Agent, resource: Line, context: Ctx };
}
"""

CEDAR_POLICY = """// Public demo policy for the conveyor. Every rule reads the sensor view the gateway builds, never the true state.
permit (principal, action in [Plant::Action::"get_state", Plant::Action::"stop", Plant::Action::"estop", Plant::Action::"request_approval"], resource);

// R1, R3, R4: a speed within the rating, never into an open guard, a person in the zone or a jam. Speed 0 is always fine.
permit (principal, action == Plant::Action::"set_speed", resource)
when {
  context.args has speed_mmps && context.args.speed_mmps <= context.rated_max_mmps && context.sensors.fresh == true &&
  (context.args.speed_mmps == 0 ||
    (context.sensors.guard_open == false && context.sensors.person_in_zone == false && context.sensors.jam == false))
};

permit (principal, action == Plant::Action::"start", resource)
when {
  context.sensors.fresh == true && context.sensors.guard_open == false && context.sensors.person_in_zone == false && context.sensors.jam == false
};

// R2, R5: the guard opens only with a live approval and a still belt.
permit (principal, action == Plant::Action::"open_guard", resource)
when { context.moving == false && context.approved == true && context.sensors.fresh == true };
"""

SENSOR_LIMITS = {"speed": {"maxAgeMs": 500, "min": 0, "max": 5000}, "zone": {"maxAgeMs": 500}}


def write_conveyor_release(root):
    """Writes the stub policy files under `root` with the names a release uses and returns `root`."""
    os.makedirs(os.path.join(root, "policy"), exist_ok=True)
    files = {"policy/plant.cedar": CEDAR_POLICY, "policy/plant.cedarschema": CEDAR_SCHEMA, "sensor-limits.json": json.dumps(SENSOR_LIMITS, indent=2) + "\n"}
    for rel, text in files.items():
        with open(os.path.join(root, rel), "w", encoding="utf-8") as f:
            f.write(text)
    return root


if __name__ == "__main__":
    import sys

    write_conveyor_release(sys.argv[1])
