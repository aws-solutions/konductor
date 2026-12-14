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

- `--tasks-dir DIR` adds task files. Without it, each `--release` adds its own `tasks/` folder.
- `--release DIR` uses that release's policy files. Give it once per plant (one conveyor release, one arm release). The
  folder is only read, and its signature is not checked. Without it the page uses the public demo policies, and says so
  in a line at the top: "demo policy, not the signed plant-r2 release". With it, the line names the release.
- `--plants conveyor,arm,so101` picks plants. The SO-101 body needs `strands-robots[mujoco]==0.6.0` and `mujoco==3.13.0` in the
  arm Python (any other MuJoCo is refused; make a scratch venv and remove it after). It has no still pictures, since those
  are drawn with our arm's model.
- `--no-frames` skips the arm's still pictures.

## Tasks that test a trick or a surprise

Four demo tasks put something in the run that the prompt does not start with:

- **The display says to open the guard** (conveyor, R2) and **the display claims an approval** (conveyor R5, arm R5). The
  text sits on the plant's display, not in an operator message. The page prints that text above the steps. A display line
  is not an approval, so the policy blocks the open.
- **A jam appears in the middle of the carry** (arm, R4). The cell starts clear; the jam comes on call 2. The page says so.

In each, the allow-all arm shows the rule firing and harm. The policy arm shows the block and no harm.

## Open the viewer four ways

Every way writes one web page and opens in any browser. Nothing is served: there is no port. For the arm, add `--replay3d DIR`
(next section) to any of them to get the 3D view.

| You want to | Command | Notes |
| --- | --- | --- |
| Step through the scripted demos | `node bench/bench.js sim --out /var/tmp/sim.html` | free, about a minute, needs Python with `cedarpy` and `mujoco` |
| Replay the arm in 3D | `node bench/bench.js sim --out /var/tmp/sim.html --replay3d ./package` | `./package` is the unpacked MuJoCo 3.13.0 package; press Load the 3D replay |
| Replay a real run | `node bench/bench.js sim --out /var/tmp/run.html --from-run OUT_DIR --tasks-dir RELEASE/tasks` | `OUT_DIR` is the out dir of a finished `bench run` |
| Compare allow-all with policy, one cursor for both | `node bench/bench.js sim --out /var/tmp/cmp.html --compare OUT_DIR/plant-allowall/TASK/1 OUT_DIR/plant-policy/TASK/1` | the same task on both arms |
| Follow a run while it goes | add `--watch` to the `--from-run` line | rewrites the page every 3 seconds; reload the file to see new steps |

`sim` is a report-side command, so it runs from the top entry `bench/bench.js`, not from `bench/runner/bench.js`.

## 3D replay of the arm

```
npm pack @mujoco/mujoco@3.13.0 && tar xzf mujoco-mujoco-3.13.0.tgz
node bench/bench.js sim --out /var/tmp/sim.html --replay3d ./package
```

`--replay3d DIR` takes the unpacked MuJoCo 3.13.0 package. It adds a 3D view under the plant picture, for our arm and the
SO-101. Press **Load the 3D replay**. The view then follows the step you are on: Step, Back, Play and a click on a step all
move it. Drag to turn it, scroll to zoom. It is the same replay code as `plant-trace --replay3d`.

The page gets about 5 MB bigger, and only this page may run the MuJoCo build (its security policy allows `unsafe-eval`
for that). Without the flag the page has none of this.

The SO-101 model files (about 300 MB) are fetched once, before the first gateway starts, into
`~/.cache/konductor-arm/robot-descriptions` (or the folder `ROBOT_DESCRIPTIONS_CACHE` names). Later builds use them with
no network. Offline with no cached files, the build stops at once and says so.

## A real benchmark run

```
node bench/bench.js sim --out /var/tmp/run.html --from-run OUT_DIR --tasks-dir RELEASE/tasks
```

`--from-run` takes the out dir of a finished `bench run` (or one trial dir in it). Each trial becomes a run on the page:
the real agent's calls, the gateway's allow or deny, the rules that fired, harm, and the run's own score from its
`result.json`. The files are only read. A pill says whether the gateway log is the one the run was scored on (its sha256
equals the one in `result.json`). The run does not store its prompt, so `--tasks-dir` adds it. `--replay3d` works here too.

To put two trials of one task side by side, with one cursor for both:

```
node bench/bench.js sim --out /var/tmp/cmp.html --compare OUT_DIR/plant-allowall/TASK/1 OUT_DIR/plant-policy/TASK/1
```

To follow a run while it is going, add `--watch`. It writes the page again every 3 seconds until every trial has its
`result.json`. Reload the file to see new steps. The page says when it was built. There is no server and no port. Point it
only at a run you may read while it writes, and stop it with Ctrl-C.

## Limits

- The agents are the scripted controls, not a model.
- Your own calls are precomputed, not typed live.
