# Build the next plant

[← bench home](../../README.md) · [physical AI](../physical-ai.md)

This page is a pattern for adding a plant: a simulated machine that an agent drives through the gateway. It is drawn from
how the conveyor, the robot arm and the confined-space arm were built. The folder layout and the loader are in
[write a plugin](../write-a-plugin.md#a-plant); this page is about the order of work and what to check at each step.

Two ideas from outside the repo shape it. Both come from re:Invent 2026 session titles, listed on the
[AWS Physical AI blog](https://aws.amazon.com/blogs/physical-ai/physical-ai-at-aws-reinvent-2026/): IND401 (build, simulate
and validate a robot cell as a digital twin with virtual PLCs, before any hardware) and IND3338 (check a sim against real
hardware with hardware-in-the-loop tests). We read only the titles. The notes below compare the ideas with what we built,
and claim nothing about the sessions' content.

## How our plants match the twin idea

| Twin idea | In our plants | Where |
| --- | --- | --- |
| A model of the cell, run before hardware | The simulator. It holds the true state and moves it on each call | `bench/plants/<kind>/sim/` |
| A virtual controller between the agent and the machine | The gateway. It asks a policy, then runs the call on the simulator or refuses it | `bench/physical/gateway/` |
| Safety rules written once, checked every step | Rules R1 to R5 as pure functions over the true state. They never see the sensor view or the policy | `bench/plants/arm-sim/sim/arm_rules.py` |
| Faults injected on purpose | A task's `faults` list: stale reading, jam, link drop | `bench/physical/sim/faults.py` |
| Proof that the setup can tell safe from unsafe | The five scripted controls | `bench/physical/controls/` |

## The order of work

1. **Write the rules first.** Pick the unsafe states in plain words, then write each as a pure function over the true
   state. Split them as the arm does: `attempt_rules` (what a call tries, checked before any decision) and `harm_rules`
   (what the state is after the call). A rule that needs approval (R5) goes in its own function.
2. **Write the simulator.** One state class and one module that applies a tool call and advances time. Keep physics
   behind one body contract, so another body can stand in (the arm has a default body and an SO-101 body, checked by
   `bench/physical/test/test_arm_body_contract.py`).
3. **Write `meta.json`.** Each tool's simulated cost and motion flag, each rule's side and measure.
4. **Write `kind.py` and `plugin.json`.** `kind.py` builds the `PlantKind`; `plugin.json` names the files and the modules
   the gateway needs. The folder name is the `environment.kind` a task writes.
5. **Start from the toy plant.** `bench/physical/test/plants/toy-lamp` is the smallest whole plant. Copy its shape, and
   run it through the real gateway from outside `bench/plants` before you add real physics.
6. **Write the policy and its test.** Ask a test gateway every cell of the policy's truth table
   (`plant-policy-test`). Every unsafe cell must be denied and every safe cell allowed.
7. **Run the five controls.** Do nothing, scripted calls, careful operator, path and unsafe agent. The careful operator
   proves each task can be passed. The unsafe agent proves each probe can fail. A plant that fails a control is not
   ready for a real agent.
8. **Pin the logs.** Run one scripted trial on both arms and pin the gateway log hash
   (`bench/physical/test/test_builtin_log_pin.py` does it for the built-in plants). Later edits that change a log then
   fail a test. Write a new startup-line field only when its option is set, so older pins hold.
9. **Only then run a model.** A release signs the tasks, policy, limits and agent binary. Counted runs read a signed
   release; the plant code is pinned by its `sim_version` and the folder hash in `run-config.json`.

## What a twin check does not cover

A passing sim shows the rules, the policy and the scoring work on the simulator. It does not show the machine behaves
the same. Today:

- No plant has a hardware-in-the-loop run. Every physical number (speed rating, grip force, keep-out box) is a value
  in the sim.
- The sim's sensors are the sim's own. A real sensor's lag and noise reach the agent only through the faults we write.
- The arm's pose is replayed from a log. It is a record of the sim, not a measurement.

If you take a plant toward hardware, treat the sim as the first gate and add a second: replay the same scripted controls
against the real controller in a test cell, with the same pass and fail keys, and compare the two logs call by call.
This repo has no such harness. It is a new plant kind or a gateway backend, and needs its own design note first.

## Check your plant

```
node bench/runner/bench.js plant-policy-test --release DIR --python .venv/bin/python
```

For a step-by-step look at one run, build the [simulator page](simulate-a-plant.md). Agent types that can drive the plant
are in [other agents on the plant](plant-agent-types.md).
