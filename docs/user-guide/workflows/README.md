<!-- SPDX-License-Identifier: Apache-2.0 -->

# Workflows (Preview)

[← User guide](../README.md)

Workflows can change between releases. [Not in this build](#not-in-this-build) lists what is missing.

A workflow lets the `konductor` CLI run work for you, step by step, with no chat. You write the steps
once in a file, and Konductor runs them the same way each time.

---

## Contents

1. [The words](#the-words)
2. [Recipes and SOPs](#recipes-and-sops)
3. [Run a recipe from the terminal](#run-a-recipe-from-the-terminal)
4. [Trust](#trust)
5. [Stop and verify a run](#stop-and-verify-a-run)
6. [Loops](#loops)
7. [Human gates](#human-gates)
8. [Where things are kept](#where-things-are-kept)
9. [Exit codes](#exit-codes)
10. [Not in this build](#not-in-this-build)
11. [Use the canvas](use-the-canvas.md): the same work in a browser page

---

## The words

| Word | What it is |
| --- | --- |
| **Recipe** | A YAML file that lists stages. The command line and the file paths call it a workflow. |
| **Stage** | One step of a recipe. An agent stage hands its prompt to one Konductor agent, in a fresh session. A gate stage asks a person. |
| **Run** | One start of a recipe, from its first stage, or the stage a resume starts at, to its end. Stages run one after the other. A blocked stage halts the run, unless a loop sends the run back. |
| **Goal** and **params** | What you give a run when you start it. The goal says what the run should achieve. Params are the other values the recipe asks for. |
| **Trust** | Your approval of a recipe before it runs. Konductor asks again when the recipe text changes. |
| **Library** | The recipes that ship inside `konductor`. You name one as `library/<name>`. |
| **Canvas** | A page in your browser that shows a recipe as a drawing, and runs it. |

---

## Recipes and SOPs

Both describe multi-step work. They run in different ways.

| | SOP | Recipe |
| --- | --- | --- |
| Started by | You, in a Kiro CLI or Claude Code chat | `konductor flow run` or the canvas |
| Who keeps order | The agent, following the SOP text | The `konductor` CLI, one stage at a time |
| Sessions | One chat | One fresh session per agent stage |
| Pages | [SOP workflows](../sop-workflows/README.md) | This chapter |

Each Library recipe has the name of an SOP, such as `library/k-plan`. It is that SOP's job, written as
stages the CLI runs.

---

## Run a recipe from the terminal

You need `konductor` from [Quick Start](../quick-start.md), and Kiro CLI or Claude Code with the
Konductor agents installed.

Run a Library recipe in a git project. `k-plan` breaks a goal into tasks, and asks for an `objective`.
After you build the feature, `k-code-review-workflow` reviews the change. The project needs a
`.konductor/` folder, so run `konductor init` there once first:

```bash
konductor flow trust library/k-plan
konductor flow run library/k-plan --goal "Plan rate limiting for the API" --param objective="Add per-client rate limiting to the HTTP API, with tests and a config setting for the limit"
konductor flow trust library/k-code-review-workflow
konductor flow run library/k-code-review-workflow --goal "Review the rate limiting change"
```

- `konductor flow check <name>` reads a recipe and lists each problem with its place in the file.
- `flow trust` shows what a recipe will run and asks you to approve it. See [Trust](#trust).
- `flow run` runs each stage in turn and prints where it is. `k-plan` writes its plan to `work-plan.md`, and its notes to `plan/`. `k-code-review-workflow` writes its report to `code-review-report.md`.

**Names.** A bare name such as `my-recipe` is looked up in `.konductor/workflows/` of the project, then in
`~/.konductor/workflows/`, then in the Library. `library/<name>` names a Library recipe only.

**Params.** Give `--param name=value` once for each param. A param you leave out takes its default. A
`required` param with no default must be given. `konductor flow show <name>` prints the recipe as JSON,
params included.

**Harness.** If you installed Konductor for both Kiro CLI and Claude Code, or for neither, add
`--harness kiro-cli` or `--harness claude`. With one install, that one is used.

To write your own recipe, follow [Your first workflow](../../guides/your-first-workflow.md). It walks
through a small one with no AI first.

---

## Trust

An agent stage runs an agent with your rights. So some recipes run only after you approve them:

- every recipe in the project's `.konductor/workflows/`
- every recipe with a `run` check, which starts a program
- every recipe with a stage that sets `typed_input: true`
- every recipe, when the repository has tool configuration files

`konductor flow trust <name>` shows what the recipe will run and asks. Your approval is kept in
`~/.konductor/trust.json`, for this project only. If the recipe text changes, Konductor asks again.
`konductor flow trust --revoke <name>` removes it.

`flow run` also asks, when it runs in a terminal. With no terminal, an untrusted recipe exits `77`.

---

## Stop and verify a run

- **Stop.** `konductor flow stop <run-id>` asks a run to stop. The run ends its open session, marks that
  stage `STOPPED` and halts. This can take about 12 seconds. Ctrl+C in the terminal of `flow run`
  stops it too.
- **Verify.** `konductor flow verify <run-id>` runs the recipe's checks again, once, and prints `passed`,
  `failed` or `unverified` (the recipe has no check).
- **Resume.** A halted run can be picked up again from the canvas only. See
  [Resume a halted run](use-the-canvas.md#resume-a-halted-run).

The run id is the name of the run's folder in `.konductor/runs/`.

---

## Loops

A loop sends the run back to an earlier stage when a stage fails, and runs the stages in between again, up to a
limit. Set the keys on the stage that judges the work, such as a review:

| Key | What it does |
| --- | --- |
| `on_fail` | The stage to go back to: this stage or an earlier one. |
| `max_iterations` | The most passes, the first one included, from 2 to 20. It defaults to 3. |
| `on_exhausted` | What happens when the last pass fails. `halt`, the default, ends the run. `continue` runs the later stages, and the run still ends halted. |

[`workflow-engine/examples/hello-loop.yml`](../../../workflow-engine/examples/hello-loop.yml) writes a README section
and reviews it, and goes back to `write` until the review passes:

```yaml
  - name: review
    agent: k-quality-assurance
    outputs:
      review: REVIEW.md
    done_when: [review-passes]
    on_fail: write
    max_iterations: 3
    on_exhausted: halt
```

- A pass fails when the stage gives no valid result or its result says failure, a declared output is missing or
  unchanged, or a `done_when` check fails. A failed session, a timeout, a stop and a check that cannot start end
  the run at once, with no repeat.
- Only a failure of the stage with `on_fail` sends the run back. Any other stage of the loop halts the run when it is
  blocked, as outside a loop.
- Each later pass gets two lines in its prompt: which pass it is, and why the last one failed.
- A loop that runs out of passes leaves its stage blocked with `LOOP_EXHAUSTED`, and the run exits `1`.
- Loops do not nest or share a stage, and a run can start at most 100 sessions. `flow check` reports a file that
  breaks either rule.

To watch one repeat with no AI, copy `hello-loop.yml` into `.konductor/workflows/` of a new, empty git project and
`hello-loop.fake.json` into its root, then run there:

```bash
konductor flow run hello-loop --harness fake --fake-script hello-loop.fake.json
```

The canvas edits the three keys too. See [Draw a loop](use-the-canvas.md#draw-a-loop).

---

## Human gates

A gate is a stage that waits for a person. It starts no session and costs no tokens. A stage has one of two gate keys
in place of `agent`. The value is the instruction the person reads:

| Key | What it asks for |
| --- | --- |
| `human_review` | A decision, `approve` or `reject`, and an optional note. |
| `human_input` | A typed answer for each file in its `outputs`, one question for each, in the order the file lists them. A stage takes up to 8. |

[`workflow-engine/examples/hello-gate.yml`](../../../workflow-engine/examples/hello-gate.yml) asks which part of the code
to cover, has an agent write about it, and asks you to approve the result:

```yaml
  - name: scope
    human_input: Which part of the code should the README section cover?
    outputs:
      area: SCOPE.md
  - name: approve
    human_review: Read README.md. Approve it, or reject it and say what to fix.
    outputs:
      note: REVIEW-NOTES.md
    on_fail: write
    max_iterations: 3
    on_exhausted: halt
```

The stages above are the first and the last of the file.

- A stage with `human_input` must declare `outputs`. Each answer is written to its file, and a later stage can read it.
  A `human_review` stage may declare one output, which holds your note.
- Reject blocks a `human_review` stage with `REJECTED`, which halts the run. Add `on_fail` and the run goes back to the
  stage it names, up to `max_iterations` passes, and asks again on each pass. `human_input` takes no loop keys and cannot sit inside a loop.
- A gate takes only `name`, its kind key, `outcome`, `outputs` and, for `human_review`, the loop keys. A review's `on_exhausted` must be `halt`. A gate has no
  prompt and no agent.
- `flow run` asks at the terminal, one question at a time, on standard error. An answer is one line of at most 2048
  characters. A run that `flow view` started takes its answers in the canvas, and there an answer can have several
  lines. With no terminal to ask at, `flow run` on a real harness exits `64` and names the first gate.
- A gate waits at most 60 minutes. After that its stage is blocked with `TIMEOUT` and the run halts. `flow stop` ends
  the wait at once, and ending input (Ctrl-D) at a question blocks the stage with `NEEDS_PERSON`.
- What you type goes to the files and nowhere else. It is not put in a prompt or a log.

To watch a gate with no AI and no typing, copy `hello-gate.yml` into `.konductor/workflows/` of a new, empty git
project and `hello-gate.fake.json` into its root, then run there. The script answers the question, rejects the first
draft and approves the second:

```bash
konductor flow run hello-gate --harness fake --fake-script hello-gate.fake.json
```

The canvas edits and answers gates too. See [Answer a gate](use-the-canvas.md#answer-a-gate).

---

## Where things are kept

| Path | What it holds |
| --- | --- |
| `.konductor/workflows/<name>.yml` | Recipes of this project |
| `~/.konductor/workflows/<name>.yml` | Your recipes for all projects |
| `.konductor/runs/<run-id>/state.json` | The state of one run |
| `.konductor/runs/<run-id>/stages/` | What each stage gave back, for the newest 20 runs |
| `~/.konductor/trust.json` | The recipes you trusted |

Kept stage output hides values that look like secrets. This is best effort, and it can miss a short
secret. The values of `--goal` and `--param` show as `<hidden>` in `~/.konductor/logs/konductor.log`.

---

## Exit codes

| Code | Meaning for `flow` |
| --- | --- |
| `0` | No errors, or the run passed |
| `1` | The run halted, `flow verify` said `failed`, or `flow stop` found no active run |
| `64` | A usage error, such as a name that matches no recipe, or no `.konductor/` in the git project (run `konductor init`) |
| `65` | The recipe has errors. `flow check` lists them |
| `74` | `flow view` found no page, could not unpack the page in the program, would not serve it, or could not use the port. Also a trust record that cannot be kept, or no usable `HOME` |
| `75` | Another run is active in this project |
| `77` | The recipe is not trusted: you said no, there was no terminal, or a `--trust` hash did not match. Also a project root that is your home folder |

The [CLI reference](../reference.md#exit-code-contract) has the codes of every command.

---

## Not in this build

This build does not have the items below. `flow check` reports each key it does not read as `NOT_SUPPORTED_BY_THIS_BUILD`.

- parallel stages (`parallel`)
- one recipe that uses another (`uses`)
- a model for each stage (`model`)
- resume from the terminal

Next: [Use the canvas](use-the-canvas.md).

---

[← User guide](../README.md)
