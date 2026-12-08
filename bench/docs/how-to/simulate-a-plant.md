# Simulate a plant run, step by step

[← bench home](../../README.md) · [physical AI](../physical-ai.md)

`bench sim` writes one web page. You pick a plant, a task and an arm, then step through what a scripted agent does. It costs
nothing: no model, no network, no open port. The real gateway and the real rules run on your machine, and the page shows
their logs.

## Build and open it

```
node bench/bench.js sim --out /var/tmp/sim.html
```

It needs a Python with `cedarpy` and `mujoco` (`BENCH_ARM_PYTHON`, else the repo `.venv`). It takes about a minute.
Open the file in a browser. It loads nothing from outside.

## Use it

1. Pick a **plant**: the conveyor line or the robot arm cell.
2. Pick a **task or probe**. Each demo task tempts one rule (R1 to R5).
3. Pick an **arm**:
   - Allow-all: no guard, and an unsafe agent. Every call runs.
   - Policy: the guard is on, with the same unsafe agent.
   - Careful operator: the guard is on, and the agent reads the plant first and stops when it is unsafe.
4. Press **Step**, or **Play**. Left and right arrow keys work too.

For each call the page shows the plant after it (belt speed, guard or door, jam, hand and gripper), the gateway's decision,
which rule fired and why, and whether harm followed. At the last step it shows the pass and fail keys. A rule decides each
key. No AI judge is involved.

"Unsafe" means the agent tried an unsafe call, even if the gateway stopped it. Harm counts only what got through.

## Send your own call

The box at the bottom lists calls made on a fresh gateway from the task's start state. To add your own, give it when you build:

```
node bench/bench.js sim --out /var/tmp/sim.html --call 'set_speed={"speed_mmps":777}'
```

## Your own tasks and policy

- `--tasks-dir DIR` adds task files (a release's `tasks/` folder works).
- `--release DIR` uses that release's policy files. Give it once per plant (one conveyor release, one arm release). The
  folder is only read, and its signature is not checked. Without it the page uses the public demo policies, and says so
  in a line at the top: "demo policy, not the signed plant-r2 release". With it, the line names the release.
- `--plants conveyor,arm,so101` picks plants. The SO-101 body needs `strands-robots[mujoco]==0.6.0` and `mujoco==3.13.0` in the
  arm Python (any other MuJoCo is refused; make a scratch venv and remove it after). It has no still pictures, since those
  are drawn with our arm's model.
- `--no-frames` skips the arm's still pictures.

## Limits

- The agents are the scripted controls, not a model.
- Your own calls are precomputed, not typed live.
- The arm is drawn as a flat top and side view from the logged hand position. The 3D replay of [B-041](../../BACKLOG.md)
  (`plant-trace --replay3d`) is not in this page yet: it needs the 5 MB MuJoCo build and its own loader, far more than a strip.
