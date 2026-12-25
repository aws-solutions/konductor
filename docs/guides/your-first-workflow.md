<!-- SPDX-License-Identifier: Apache-2.0 -->

# Your first workflow

[← User guide](../user-guide/README.md)

A workflow is a YAML file. It states an outcome and lists stages, and each stage is handed to one Konductor
agent, or to a person at a gate. Each agent stage runs in its own fresh session, one after the other.

On this page you copy a small workflow into a scratch project, check it, run it with no AI, and then see what
changes when you run it for real.

**Prerequisites:**

- The `konductor` CLI, from [Quick Start](../user-guide/quick-start.md). Workflows are a Preview. If
  `konductor flow --help` fails, your build is older than workflows. Install konductor with
  `scripts/konductor-install.sh`, or run `konductor update --cli`.
- A checkout of this repository. The example files live in it. Below, `<konductor-checkout>` stands for its path.
- `git`.

---

## 1. What you are making

The example is [`hello-plan.yml`](../../workflow-engine/examples/hello-plan.yml). Its first stage asks an
architect agent to write a short plan to `PLAN.md`. Its second stage asks a developer agent to do the first step of
that plan.

---

## 2. Make one

Make a scratch project. Keep it outside your real repositories.

```bash
mkdir my-first-workflow && cd my-first-workflow && git init -q
```

```bash
konductor init
```

```text
konductor init: Initialized Konductor project at /home/you/my-first-workflow/.konductor
Wrote starter config: /home/you/my-first-workflow/.konductor/config.yml
Wrote gitignore: /home/you/my-first-workflow/.konductor/.gitignore
```

A project workflow lives in `.konductor/workflows/`. Copy the example there.

```bash
mkdir -p .konductor/workflows && cp <konductor-checkout>/workflow-engine/examples/hello-plan.yml .konductor/workflows/
```

```bash
cat .konductor/workflows/hello-plan.yml
```

```text
# SPDX-License-Identifier: Apache-2.0
format: konductor/1
name: hello-plan
version: 0.1.0
intent:
  outcome: A short plan for the goal is written to PLAN.md, and the first step of it is done.
  accept:
    - id: plan-exists
      file: PLAN.md
params:
  goal:
    description: What the workflow should accomplish.
    default: Add a README section that explains how to run the tests.
stages:
  - name: plan
    agent: k-architect
    prompt: >-
      Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file.
  - name: implement
    agent: k-developer
    prompt: Read PLAN.md and do its first step only. Do not edit PLAN.md.
```

One line per key the file uses:

| Key | What it does |
| --- | --- |
| `format` | Names the file format. It must be `konductor/1`. |
| `name` | The workflow's name. It must match the file name without `.yml`, and may be left out. |
| `version` | The workflow's own version, as three numbers such as `0.1.0`. |
| `intent.outcome` | One line that says what the workflow is for. Each stage prompt includes it. |
| `intent.accept` | A list of checks on the result. Each has an `id` and a `file` that should exist. |
| `params.goal` | The goal text of a run. `--goal` replaces the `default`. |
| `stages` | The stages, in the order they run. |
| `stages[].name` | The stage's name. It is unique in the file. |
| `stages[].agent` | The id of the Konductor agent that does the stage. |
| `stages[].prompt` | What you ask the agent to do. `prompt_file` points to a Markdown file instead. |

The engine also gives each stage a short preamble: the goal, the outcome, which stage it is, and which stages come
before and after. Your `prompt` follows it.

---

## 3. Check it

```bash
konductor flow check hello-plan
```

```text
ok: hello-plan (project, 2 stages)
trust hash: 8bb804da18626effd35794f8ec9b4a168ffa0e5c92bb508617cfac21ac82bd56
```

`flow check` only reads files. It exits `0` when the workflow has no errors. The trust hash comes up again in
[section 5](#5-trust).

To see an error, open `.konductor/workflows/hello-plan.yml` and misspell the key on the second stage: change
`agent: k-developer` to `agnet: k-developer`. Then check again.

```bash
konductor flow check hello-plan
```

```text
hello-plan.yml:19:5: error STAGE_KIND_MISSING: A stage needs a kind. Add `agent` with the id of an installed agent.
hello-plan.yml:20:5: error UNKNOWN_KEY: Unknown key `agnet`.
    suggestion: agent
hello-plan (project): 2 errors
```

Each line gives the file, the line and the column, then a code and a message. A suggestion follows when the check
has one. The exit code is `65`. Change the key back and check again. It should print `ok:` again.

A name that matches no file is a usage error and exits `64`:

```bash
konductor flow check no-such-flow
```

```text
konductor flow: No workflow named `no-such-flow`. Looked for `.konductor/workflows/no-such-flow.yml` in the current directory and in your home folder.
```

`flow show` prints the workflow as the engine reads it, as JSON:

```bash
konductor flow show hello-plan
```

```text
{
  "format": "konductor/1",
  "intent": {
    "accept": [
      {
        "file": "PLAN.md",
        "id": "plan-exists"
      }
    ],
    "outcome": "A short plan for the goal is written to PLAN.md, and the first step of it is done."
  },
  "name": "hello-plan",
  "params": {
    "goal": {
      "default": "Add a README section that explains how to run the tests.",
      "description": "What the workflow should accomplish."
    }
  },
  "stages": [
    {
      "agent": "k-architect",
      "name": "plan",
      "prompt": "Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file."
    },
    {
      "agent": "k-developer",
      "name": "implement",
      "prompt": "Read PLAN.md and do its first step only. Do not edit PLAN.md."
    }
  ],
  "version": "0.1.0"
}
```

The keys are sorted, so the output is the same whatever order they have in the file. Each stage shows its full
prompt text. Use `flow show` to confirm what the engine understood before you run anything.

---

## 4. Run it with no AI

The `fake` harness runs no agent. It replays a JSON script that gives each stage's reply, so you can watch the
runner work without a Kiro CLI or Claude Code session. It is meant for tests. A run on it does no work, and its
last line says so.

[`hello-plan.fake.json`](../../workflow-engine/examples/hello-plan.fake.json) has one reply for each stage of
`hello-plan`. Each reply ends with the result line that a real agent has to end its message with.

Three commands:

```bash
cp <konductor-checkout>/workflow-engine/examples/hello-plan.fake.json .
```

```bash
konductor flow run hello-plan --harness fake --fake-script hello-plan.fake.json
```

```text
Workflow: hello-plan
Path: .konductor/workflows/hello-plan.yml
Trust hash: 8bb804da18626effd35794f8ec9b4a168ffa0e5c92bb508617cfac21ac82bd56

Agents the stages run as:
  k-architect
    no definition found in the project or in your home folder
  k-developer
    no definition found in the project or in your home folder

Run checks: none

Files the trust hash covers:
  .konductor/workflows/hello-plan.yml (the workflow)

Summary of 'hello-plan' above: 14 lines, trust hash 8bb804da.

Trust 'hello-plan' (8bb804da) and run it? [y/N] y
stage plan: passed
stage implement: passed
run 20261210-1738-3xbk4: passed (harness: fake, no agent ran)
```

The first run asks before it does anything. That is the trust question, explained in the next section. Type `y` or
`yes`, then press Enter. Anything else is no. The command drops keys you pressed before the question was on screen,
so wait for the question to appear. The run id on your screen is different from the one above.

```bash
cat .konductor/runs/<run-id>/state.json
```

```text
{
  "checks": {
    "plan-exists": "deferred"
  },
  "exit_code": 0,
  "finished_at": "2026-12-10T17:38:27Z",
  "goal": "Add a README section that explains how to run the tests.",
  "harness": "fake",
  "order": [
    "plan",
    "implement"
  ],
  "owner": {
    "pid": 27557,
    "started": "2026-12-10T17:38:27Z"
  },
  "reported_outputs": {
    "plan": [
      "PLAN.md"
    ]
  },
  "run_id": "20261210-1738-3xbk4",
  "scope": "project",
  "stages": {
    "implement": {
      "status": "passed"
    },
    "plan": {
      "status": "passed"
    }
  },
  "started_at": "2026-12-10T17:38:27Z",
  "status": "passed",
  "workflow": "hello-plan",
  "workflow_hash": "f5b26b6227d354515254f0f248a9fb70b759abac8d6672a6cd03078e0e153218"
}
```

The run passed and the command exited `0`. Both stages are `passed`. The check `plan-exists` is `deferred`:
no stage of `hello-plan` names it in `done_when`, so the run did not test it. The fake run wrote no `PLAN.md`,
because no agent ran.

`flow verify` runs the checks of a finished run. Give it the run id and the trust hash, as in
[section 5](#5-trust). `PLAN.md` is not there, so the check fails and the command exits `1`:

```bash
konductor flow verify <run-id> --trust 8bb804da18626effd35794f8ec9b4a168ffa0e5c92bb508617cfac21ac82bd56
```

```text
check plan-exists: failed (PLAN.md: not there)
run 20261210-1738-3xbk4: failed
konductor flow: check plan-exists: PLAN.md: not there
```

Create a `PLAN.md` by hand and verify again. The check passes, the command exits `0`, and the run records
`plan-exists` as `verified`:

```text
check plan-exists: verified
run 20261210-1738-3xbk4: passed
```

A `done_when` list on a stage makes the run itself test its checks, and a stage whose check fails is blocked
(see [What a failed stage looks like](#what-a-failed-stage-looks-like)). `hello-plan` does not use it. The file
[`hello-checks.yml`](../../workflow-engine/examples/hello-checks.yml) does.

An agent stage passes when its session exits `0` and the final message ends with a valid result line. A gate stage passes when it is approved or every answer is written. The result line is
`KONDUCTOR_RESULT` followed by a JSON object, as in `KONDUCTOR_RESULT {"status": "success", "outputs": ["PLAN.md"]}`.

---

## 5. Trust

A project workflow can name agents, and agents can run tools. So `flow run` does not start one until you confirm
it. `flow trust` shows what the workflow will run (the agents and the tools they may use without asking, and the
files the trust hash covers) and records your confirmation. It is recorded for each workflow, and an edit to the
workflow file ends it.

Revoke the record from section 4 to see the refusal:

```bash
konductor flow trust --revoke hello-plan
```

```text
Removed the trust record of `hello-plan`.
```

When nothing can ask you, as in a script or in CI, an untrusted workflow does not run. It exits `77`:

```bash
konductor flow run hello-plan --harness fake --fake-script hello-plan.fake.json </dev/null
```

```text
konductor flow: The workflow `hello-plan` is not trusted, and there is no terminal to ask, so nothing ran. Review it and the files it lists with `konductor flow trust hello-plan` in a terminal. To run it once without a terminal, pass `--trust <hash>` (or set KONDUCTOR_TRUST=<hash>) with the hash of the version you reviewed. Do not take the hash from a file in the repository, such as `.envrc`, or work it out in the script that runs the workflow, because then nobody has reviewed what it covers.
```

There are two ways to go on.

**Trust it in a terminal.** `flow trust` prints the same summary you saw in section 4 and asks you to answer `y` or
`yes`. Anything else is no.

```bash
konductor flow trust hello-plan
```

```text
Workflow: hello-plan
Path: .konductor/workflows/hello-plan.yml
Trust hash: 8bb804da18626effd35794f8ec9b4a168ffa0e5c92bb508617cfac21ac82bd56

Agents the stages run as:
  k-architect
    no definition found in the project or in your home folder
  k-developer
    no definition found in the project or in your home folder

Run checks: none

Files the trust hash covers:
  .konductor/workflows/hello-plan.yml (the workflow)

Summary of 'hello-plan' above: 14 lines, trust hash 8bb804da.

Trust 'hello-plan' (8bb804da)? [y/N] y
Trusted `hello-plan` (8bb804da18626effd35794f8ec9b4a168ffa0e5c92bb508617cfac21ac82bd56).
```

**Pass the hash for one run.** Read the workflow first, then give `--trust` the hash that `flow check` printed for
the version you read. It permits that one run and records nothing.

```bash
konductor flow run hello-plan --harness fake --fake-script hello-plan.fake.json --trust 8bb804da18626effd35794f8ec9b4a168ffa0e5c92bb508617cfac21ac82bd56
```

```text
stage plan: passed
stage implement: passed
run 20261210-1738-u04bo: passed (harness: fake, no agent ran)
```

A hash that does not match exits `77` and prints both hashes. Do not take the hash from a file in the repository
or compute it inside the script that runs the workflow, because then whoever writes the repository decides what is
trusted.

---

## 6. Run it for real

A real run needs three things:

- **The harness program.** Kiro CLI (`kiro-cli`) or Claude Code (`claude`) must be installed and signed in. A
  stage that fails because of a missing login prints the last lines of the session's own error output, so the
  cause shows on screen.
- **The agents.** Install them with `konductor install`, as in [Install for Kiro CLI](../user-guide/tasks/install-kiro-cli.md) or
  [Install for Claude Code](../user-guide/tasks/install-claude-code.md). The harness must be able to find `k-architect` and
  `k-developer` in the project or in your home folder.
- **A harness choice.** Pass `--harness kiro-cli` or `--harness claude`. If you leave it out, `flow run` uses the
  one runner that `konductor install` recorded, and it is an error when there are two or none.

The scratch project has no agents installed, so `flow run` stops before it starts a session, and says why:

```bash
konductor flow run hello-plan --harness claude
```

```text
konductor flow: Stage `plan` names the agent `k-architect`, and Claude Code cannot see it. Claude Code looks for `.claude/agents/k-architect.md` in the project root (/home/you/my-first-workflow), in the folders above it up to the git top folder (or the filesystem root when there is none), and then in the home folder (/home/you). The install index (~/.konductor/installs) lists no install that has this agent. Install Konductor's agents with `konductor install`, then run the workflow again.
```

This is exit `64`. With the agents installed, the same command starts one session for the `plan` stage and then
one for `implement`. Add `--goal "..."` to replace the default goal. A goal is at most 2048 characters.

A real run changes your project, since the agents write files. Run it in the scratch project or in a repository
you can reset.

### What a failed stage looks like

A stage is `blocked` when it does not pass, the run is `halted`, and the stages after it stay `pending`. The
command exits `1`. The reason is one of these:

| Reason | Meaning |
| --- | --- |
| `RESULT_MISSING` | The final message has no `KONDUCTOR_RESULT` line. |
| `RESULT_INVALID` | The line is there, but its JSON is wrong. |
| `RESULT_FAILURE` | The agent reported `"status": "failure"`. |
| `SESSION_FAILED` | The session exited with a status other than `0`, or could not start. It is also the reason when you interrupt the run with Ctrl+C. |
| `TIMEOUT` | The session ran past the 30 minute limit for a stage, or a check ran past its 10 minute limit. |
| `OUTPUT_MISSING` | A file the stage lists in `outputs` is not there, or is a link, a folder or a pipe. |
| `OUTPUT_UNCHANGED` | A file the stage lists in `outputs` is there, but its size, time and content are the same as before the session. |
| `CHECK_FAILED` | A check in the stage's `done_when` did not pass. The check and the last 20 lines of its output go to standard error, not to `state.json`. |

The output and check reasons need `outputs` or `done_when` in the workflow, which `hello-plan` does not have.

You can see one without an AI. Make a copy of the script, `fail.fake.json`, whose `implement` reply has no result
line:

```json
{
  "stages": {
    "plan": {
      "reply": "I wrote a four step plan to PLAN.md.\nKONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}"
    },
    "implement": {
      "reply": "I did step 1 of PLAN.md."
    }
  }
}
```

```bash
konductor flow run hello-plan --harness fake --fake-script fail.fake.json
```

```text
stage plan: passed
stage implement: blocked (RESULT_MISSING)
run 20261210-1738-213zu: halted (harness: fake, no agent ran)
```

A real run prints the same lines, and the `fake` note is only on a fake run. The reason is also in the run's
`state.json`:

```text
  "stages": {
    "implement": {
      "reason": "RESULT_MISSING",
      "status": "blocked"
    },
    "plan": {
      "status": "passed"
    }
  },
  "status": "halted",
```

### Where a run is recorded

Each run has a folder, `.konductor/runs/<run-id>/`, and its `state.json` holds the status of the run and of each
stage. `konductor init` puts `runs/` in `.konductor/.gitignore`, so runs stay out of git. Only one run is active in
a workspace. A second `flow run` exits `75` and names the process that holds the lock.

### Exit codes you will meet

| Code | Meaning |
| --- | --- |
| `0` | The workflow has no errors, the run passed, or `flow verify` found its checks `passed` or `unverified` (the workflow has none). |
| `1` | The run halted, or `flow verify` found a check that failed. |
| `64` | A usage error: a bad name, no `--harness` to choose, an agent the harness cannot see, or a `run` check with no `timeout` or `gtimeout` program to limit it. |
| `65` | The workflow file has errors. |
| `74` | The trust record cannot be kept, `HOME` is not set to an absolute path, or `flow view` cannot find its page folder or bind its port. |
| `75` | Another run or verify is active in the workspace. |
| `77` | The workflow is not trusted and you did not confirm it, `--trust` did not match, or the project folder is your home folder. |

The `flow` commands never exit `2`.

---

## What is not there yet

This build reads the keys of slices 1, 2, 3a, 4 and 5. These keys are absent here, and each was checked with
`konductor flow check` on this build:

- **Writes and stage commands.** `intent.writes` and `stages[].run` (slice 3b) are not supported.
- **Parallel stages.** `parallel` (slice 6) is not supported.
- **Reusing a workflow.** `uses` (slice 7) is not supported.
- **A model for each stage.** `model` (slice 13) is not supported. A stage uses its agent's model. A param of a
  type other than `string` is not supported either.

`flow check` reports each of these as `NOT_SUPPORTED_BY_THIS_BUILD` and names the slice that adds it.

These are there, and this guide does not walk through them:

- **`flow view [<name>]`** starts the workflow canvas on the loopback address and prints one launch address. It needs
  the built page, which a release build carries. From a checkout, run `npm run build` in `workflow-canvas/` and set
  `KONDUCTOR_CANVAS_DIR` to its `dist/`. Without a page it exits `74`.
- **Checks that run.** `intent.accept[].run` starts a program with no shell, and `stages[].done_when` lists the
  checks a stage must pass. A workflow with a `run` check always asks for your confirmation.
- **Data between stages.** `stages[].outputs` names the files a stage must leave behind. A prompt can use
  `{run.<param>}` and `{<stage>.<output>}`, and `params` takes more names than `goal`. `flow run --param name=value`
  sets one.
- **Loops.** `on_fail`, `max_iterations` and `on_exhausted` send a failed stage back to an earlier one, up to a
  limit. See [Loops](../user-guide/workflows/README.md#loops).
- **Human gates.** `human_review` and `human_input` stop the run to ask you for a decision or for typed answers. See
  [Human gates](../user-guide/workflows/README.md#human-gates).

[`hello-checks.yml`](../../workflow-engine/examples/hello-checks.yml),
[`hello-data.yml`](../../workflow-engine/examples/hello-data.yml),
[`hello-loop.yml`](../../workflow-engine/examples/hello-loop.yml) and
[`hello-gate.yml`](../../workflow-engine/examples/hello-gate.yml) show these.

---

## Where to read more

- [Workflows](../user-guide/workflows/README.md) in the user guide covers trust, stop, verify, exit codes and the
  canvas.
- [Workflows: design](../design/workflows.md) explains why workflows exist and the decisions behind them. It
  describes more than this build runs.
- [Workflows: specification](../design/workflows-spec.md) has the exact rules for the file, the stage prompt, the
  result line and the diagnostics.
- The [`flow` section of the CLI README](../../cli/README.md#flow) covers every flag, the trust rules and the
  exit codes in full.

---

[← User guide](../user-guide/README.md)
