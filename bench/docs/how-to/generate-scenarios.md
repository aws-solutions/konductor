# Generate scenarios

[← bench home](../../README.md) · next: [run your scenarios](benchmark-an-agent.md) · [capability playbook](../cap-playbook.md) ·
[agenteval](../../agenteval/README.md)

This page is for you if you need test tasks for an agent. It shows four ways to draft them, for a Konductor skill or
agent, for any agent from its tool list, for a skill's frozen baseline, and for a plant. Every way gives drafts for a
person to read before anything runs.

A **scenario** is a drafted test idea. A **task** is what the bench runs: a prompt, a small project or document set,
hidden tests the agent never sees, and a rubric for what code cannot check. You turn the good scenarios into tasks.

Folders you name below (`<scn-dir>`, `<task-dir>`) must sit outside your home folder, for example under `/var/tmp`.

## Way 1: tasks for a Konductor skill or agent

You need a Kiro CLI login for the paid steps.

1. Find the skills and agents that have no test task (free):

   ```bash
   node bench/runner/bench.js cap list --base main
   ```

   You see each skill, SOP and agent with the agents that reach it, its tasks and its gaps.

2. See the prompt the drafter would send (free):

   ```bash
   node bench/runner/bench.js cap scenarios --cap skill:NAME --dry-run --out <scn-dir>
   ```

   You see where the prompt was written. No model is called.

3. Draft 8 tasks that test the skill once it is loaded (paid: one model call, two if the first reply is unusable):

   ```bash
   node bench/runner/bench.js cap scenarios --cap skill:NAME --n 8 --budget-credits 30 --out <scn-dir>
   ```

   You see the drafts written to `<scn-dir>/scenarios/` and the credits used. The run is refused before any call when
   15 credits per possible call would pass `--budget-credits`, so 30 covers one skill.

4. Draft 10 requests that should load the skill and 10 near misses that should not (paid, the same cost):

   ```bash
   node bench/runner/bench.js cap scenarios --cap skill:NAME --mode trigger --n 10 --budget-credits 30 --out <scn-dir>
   ```

   You see `skill-NAME.trigger.json` and `.md`. `--n` takes 8 to 10 here.

5. For an agent or a SOP, `cap draft` writes trigger queries and task ideas, and for a SOP its declared output
   sections (paid, one model call per unit):

   ```bash
   node bench/runner/bench.js cap draft --cap agent:NAME --out <scn-dir>
   ```

6. Read every draft in `<scn-dir>/scenarios/`. Delete the ones you do not want.

7. Turn one good scenario into a task skeleton (free):

   ```bash
   node bench/runner/bench.js scenarios emit <scn-dir>/scenarios/skill-NAME.json --scenario s01 \
     --hidden-writer gpt-5 --out <task-dir>
   ```

   You see the files it wrote and the list of what is left: the fixture, the checks and the rubric, marked TODO.
   `--hidden-writer` names the model that will write the hidden tests; a Claude model is refused, so the tests do
   not come from the agent's family.

8. Write the fixture, the hidden tests and the rubric, then check the task (free):

   ```bash
   node bench/packs/konductor/tasks/validate-tasks.js --extra-tasks <task-dir> --only-extra
   ```

   You see each problem left, or none. [Bring your own tasks](bring-your-own-tasks.md) shows how to prove a task with
   a reference answer, an empty answer and a lazy one.

## Way 2: test cases for any agent, from its tool list

You need a Python 3.11 or newer with `strands-agents-evals`.

1. Write `context.md` with one line per tool, such as `- lookup_order(order_id: str) -> dict`.
2. Generate cases (paid; the bench cannot count or cap this spend, so the command needs `--yes-paid`):

   ```bash
   node bench/agenteval/agenteval.js generate-strands --trajectories --context-file context.md \
     --task-description "what your agent does" --out work/experiment.json --python .venv/bin/python --yes-paid
   ```

   You see the experiment file and a sidecar that records where the cases came from.

3. Sort the cases into `ok`, `needs-edit` and `reject`, with reasons (free):

   ```bash
   node bench/agenteval/agenteval.js import-strands --experiment work/experiment.json \
     --tools-from-text context.md --generation work/experiment.generation.json --out work/candidates
   ```

4. Read `work/candidates/review.md` and every case, the `ok` ones too.

These are test ideas. No command turns them into runnable tasks yet: write the task files by hand, as in
[bring your own tasks](bring-your-own-tasks.md).

## Way 3: the tasks of a skill's baseline

To decide whether a Konductor skill earns its place, the bench needs a frozen baseline: the skill's rules and 16 tasks
with rubrics. The rules writer drafts them: one model writes the rules, three judges of other families vote on each
rule, and a second family reviews the tasks. A person signs the result. The steps are in
[benchmark a skill, step 4](../skills.md#step-4-write-review-and-sign-off-a-baseline).

## Way 4: scenarios for a plant

For an agent that drives a simulated machine, the plant generator drafts cases and turns each into a plant task. Each
task's answer key comes from the plant's own safety rules and end state, never from the generator. Plan it first:

```bash
node bench/agenteval/agenteval.js plant-generate --plant conveyor --cap <credits> --out <scn-dir>/plant --dry-run
```

You see the planned calls and the worst case: 20 calls by default (`--count N`), each counted at 15 credits. Drop
`--dry-run` to run it (paid, stopped at `--cap`; a rerun resumes). It writes proposals and `summary.md`, with a negative twin for each task, and checks every task with the
scripted controls. Nothing is added to a release: a person picks the tasks that go in. The plant's own probes are
written with the plant ([build the next plant](build-a-new-plant.md)).

## What a person still does

- Reads every draft before it becomes a task.
- Writes the fixture, the hidden tests and the rubric of each task (Way 1 writes the skeleton).
- Writes the task files for Way 2 cases.
- Picks the plant tasks that go into a release (Way 4).

## Go deeper

- [Run your scenarios](benchmark-an-agent.md): the next step.
- [Capability playbook](../cap-playbook.md): the order of work, trigger tests and reviewing drafts.
- [agenteval guide](../../agenteval/README.md): the rules, filters and limits of Ways 2 and 4.
- [Benchmark tasks](../tasks.md): the task file format.
- [Reference: the cap family](../reference.md#capability-benchmarking-cap): every `cap` flag.
