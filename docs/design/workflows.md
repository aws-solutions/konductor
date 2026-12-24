<!-- SPDX-License-Identifier: Apache-2.0 -->

# Workflows: design

Code and tests build against this note, the [specification](workflows-spec.md) and the [plan](workflows-plan.md).
Exports to Kiro CLI and Claude Code are [slice 14](workflows-exports.md), not part of the first release. A decision
changes here, in the same pull request as the change that needs it.

## Problem

A Konductor SOP (standard operating procedure) is a Markdown procedure that an agent follows from the chat. Konductor
installs each SOP once for both Kiro CLI and Claude Code, so authoring is shared, but checking is not. Nothing confirms
that the agent ran a step, ran the steps in order, or produced what a step promised. An agent can skip or reorder a
step, or report a step done that it never did, and the user finds out by reading the chat. In a live check, a headless
Kiro CLI session had its only tool call denied. It exited 0, and the agent wrote in prose that it could not create the
file. Anything that trusted the exit status would have marked the step done.

## Goals and non-goals

Goals:

- Write a process once and run it in Konductor, on Kiro CLI or Claude Code. Exporting it to their native formats is
  [later](workflows-exports.md).
- Pass a step only on proof that Konductor checks itself, never on the agent's say-so.
- Run no project workflow, none of the commands it names, and no workflow in a repo that carries tool settings, until
  the user confirms it.

Non-goals: replacing SOPs, mixing tools inside one workflow, reading the visual editor's earlier file format, and
keeping Kiro CLI and Claude Code from loading a repo's own tool settings. The runner asks before it runs with them
present.

## Summary

A workflow file makes the order of a process and the proof of each step explicit. It is a YAML file that names an
outcome and lists, in order, the stages that reach it and the checks (tests of the outcome) that `konductor flow verify`
runs. Each stage hands work to one Konductor agent. Konductor runs the file with its own program, the runner. The
canvas, the visual editor, edits the file through the engine, the Rust code that checks files and builds stage prompts.

How a workflow file reaches a run. The trust check applies to project workflows:

```mermaid
flowchart LR
    canvas["Canvas: visual editor"] <--> engine["Engine: checks the file, writes the stage prompts"]
    engine <--> file["Workflow file: YAML"]
    engine --> gate{"Trust check: did the user confirm this workflow?"}
    gate -- yes --> runner["Run: one session per agent stage"]
    runner --> verify["Verify: run the checks"]
```

## Decision requested

Approve this note, with the specification and the plan, as the contract for building workflows, so that the three
goals above hold. Approving also approves the [decisions](#decisions) below.

The first release lets a user run the review workflow ported from the `k-adversarial-pull-request-review` SOP end to
end. The SOP runs its review passes in parallel, and the port runs them in sequence until slice 6 (a numbered unit of
delivery) adds parallel stages ([First release](#first-release); [all 14 slices](workflows-spec.md#slices)).

## Example

`workflow-engine/examples/hello-plan.yml`, abridged (no prompts or `params`). On an installed runner harness,
`konductor flow run hello-plan --goal "..."` runs both stages, then `flow verify` passes if `PLAN.md` exists:

```yaml
format: konductor/1
name: hello-plan
version: 0.1.0
intent:
  outcome: A short plan for the goal is written to PLAN.md, and the first step of it is done.
  accept: [{ id: plan-exists, file: PLAN.md }]
stages:
  - { name: plan, agent: k-architect }
  - { name: implement, agent: k-developer }
```

## Terms

- **Stage**: one step of a workflow, with a stable `name`. An **agent stage** hands work to one installed Konductor
  agent. The **runner** starts one fresh session per agent stage (D21).
- **Human gate**, or gate: a stage that waits for a person and starts no session, `human_review` or `human_input`. A run
  that waits at one is `waiting`.
- **Used workflow** and **child run**: a workflow that a `uses` stage names, and the run of it that the stage starts.
- **Check**: a test of the outcome in `intent.accept`. A `file` check passes when the file exists and a `run` check when
  a program exits 0. A stage can require some with `done_when`, and `flow verify` runs them.
- **Evidence** of a stage: a valid [stage result](workflows-spec.md#stage-result) from the session (for a `uses` stage, a
  child run that passed) and every output the stage declares, created or changed during the stage. An exit status of 0 is never evidence (D8).
- **Harness**: a **runner harness** is the program the runner starts for an agent stage: `kiro-cli`, `claude` or `fake`
  (tests only), the values of `flow run --harness`. An **install harness** is an agent file format that
  `konductor install --harness` installs: `kiro-cli-v2`, `kiro-v3` or `claude`. Neither appears in a workflow file.
- **Engine**: the Rust workspace in `workflow-engine/` that checks files and builds stage prompts.

## Decisions

| Id  | Decision                                                                                    | Where                                                          |
| --- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| D1  | One YAML file per workflow, with an ordered list of stages                                  | [Keys](workflows-spec.md#keys)                                 |
| D2  | The workflow name is the file name                                                          | [Where workflows live](workflows-spec.md#where-workflows-live) |
| D3  | Keys of later slices are reserved                                                           | [Reserved keys](workflows-spec.md#reserved-keys)               |
| D4  | Diagnostic codes are public API                                                             | [Diagnostics](workflows-spec.md#diagnostics-and-codes)         |
| D5  | Lookup is nearest-first                                                                     | [Where workflows live](workflows-spec.md#where-workflows-live) |
| D6  | Shipped workflows are built into the binary                                                 | [Where workflows live](workflows-spec.md#where-workflows-live) |
| D7  | The engine is a Rust workspace under `workflow-engine/`                                     | [Terms](#terms)                                                |
| D8  | A stage passes on evidence, not on exit status                                              | [Stage result](workflows-spec.md#stage-result)                 |
| D9  | Runner harness and install harness stay separate                                            | [Terms](#terms)                                                |
| D10 | One function builds every agent stage's prompt                                              | [Stage prompts](workflows-spec.md#stage-prompts)               |
| D11 | A stage uses its agent's model                                                              | [Keys](workflows-spec.md#keys)                                 |
| D12 | A save writes the whole file with `base_hash`                                               | [Saving a file](workflows-spec.md#saving-a-file)               |
| D13 | The canvas keeps up with the format, through one validator                                  | [Editing and the canvas](#editing-and-the-canvas)              |
| D14 | Project workflows run only after the user confirms them, once per workflow                  | [Trust](#trust)                                                |
| D15 | The runner checks during the run                                                            | [Commands](workflows-spec.md#commands-and-exit-codes)          |
| D16 | The runner supports Kiro V2 and V3 and sets the engine flag                                 | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D17 | The Kiro export rejects `{{` in prompt text (slice 14)                                      | [Exports](workflows-exports.md#decisions-for-exports)          |
| D18 | `effort`, typed params, the string form of `intent` and per-stage `model` wait for slice 13 | [Planned keys](workflows-spec.md#planned-keys-slice-13)        |
| D19 | The runner grants no tool access of its own                                                 | [Runner](#runner)                                              |
| D20 | The format only grows                                                                       | [Keys](workflows-spec.md#keys)                                 |
| D21 | A fresh headless session per agent stage                                                    | [Runner](#runner)                                              |
| D22 | One OS file lock per workspace says whether a run is alive                                  | [Run states](workflows-spec.md#run-stage-and-check-states)     |
| D23 | Trust is confirmed by typing the first 8 characters of the hash (superseded by D134)        | [Trust](workflows-spec.md#trust)                               |
| D24 | A new run ends the sessions that a killed owner left behind                                 | [Run states](workflows-spec.md#run-stage-and-check-states)     |
| D25 | The project root search stops at the git top folder                                         | [Commands](workflows-spec.md#commands-and-exit-codes)          |
| D26 | `flow check` prints no trust hash when the tool configuration cannot be read                | [Trust](workflows-spec.md#trust)                               |
| D27 | Kiro finds an agent in its working directory, then the home folder (see D42)                | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D28 | A V3 agent file under `--v2` is not refused                                                 | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D29 | The `doctor` pin for `kiro-cli` is 3.3.0                                                    | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D30 | How `--trust-tools` behaves on each Kiro engine (superseded by D43)                         | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D31 | How the `tools` list of a Claude agent file is read                                         | [Trust](workflows-spec.md#trust)                               |
| D32 | How the Claude agent for a stage is found, by its `name` field                              | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D33 | The trust summary shows the front matter keys of a Claude agent file                        | [Trust](workflows-spec.md#trust)                               |
| D34 | The `doctor` pin for `claude` is 2.1.323, and the runner does not use `--bare`              | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D35 | An empty `tools` list pre-approves nothing, and a space or a quote makes it Unknown         | [Trust](workflows-spec.md#trust)                               |
| D36 | A reader that halts a dead owner's run ends its sessions first                              | [Run states](workflows-spec.md#run-stage-and-check-states)     |
| D37 | `flow view` refuses a name that does not resolve to a file                                  | [Commands](workflows-spec.md#commands-and-exit-codes)          |
| D38 | A Claude agent file may hold column-0 lists under `tools`, `skills` and `mcpServers`        | [Trust](workflows-spec.md#trust)                               |
| D39 | The Designer edits a stage `prompt` with a parser-based value writer (step 1b-2)            | [Saving a file](workflows-spec.md#saving-a-file)               |
| D40 | The Designer refuses a prompt edit in a file with a lone CR anywhere or mixed line endings  | [Saving a file](workflows-spec.md#saving-a-file)               |
| D41 | A block scalar at the end of a file gets a final newline inside the value                   | [Saving a file](workflows-spec.md#saving-a-file)               |
| D42 | Kiro: the trust summary, the hash scan and the harness use one catalog                      | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D43 | The runner passes no `--trust-tools`, and the agent file is the one source                  | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D44 | Claude: the trust summary, the ambiguity check and the hash scan use the Claude catalog     | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D45 | An ACP harness is an optional step, 1f-3, behind the Harness trait                          | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D46 | Over ACP, permission requests are answered from the agent file's own allow rules            | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D47 | 1g builds the contract it was cut for, and a follow-up step catches up                      | [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history)   |
| D48 | 1g adds each stage's kind and range, and 1g-2 adds the three session fields                 | [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view) |
| D49 | A session group is on record at spawn, and the owner ends it when a signal arrives          | [Run states](workflows-spec.md#run-stage-and-check-states)     |
| D50 | The runner shows a 4 KiB tail of a session's stderr on the terminal only                    | [Limits](workflows-spec.md#limits)                             |
| D51 | A session's deadline holds without its owner, through `timeout`                             | [Limits](workflows-spec.md#limits)                             |
| D52 | Under `timeout`, 124 or 137 is TIMEOUT only at the limit, grace is 10 s                     | [Limits](workflows-spec.md#limits)                             |
| D53 | An owner signal ends the ACP adapter group with no `session/cancel`                         | [1f-3](workflows-plan.md#1f-3-acp-harness-optional)            |
| D54 | The sweep ends no group for a passed deadline alone                                         | [Run states](workflows-spec.md#run-stage-and-check-states)     |
| D55 | Comments above the first stage travel with it on delete or move                             | [1b decisions](workflows-1b-decisions.md#saving-in-place)      |
| D56 | The strict whole-group deadline holds for GNU `timeout` only                                | [Limits](workflows-spec.md#limits)                             |
| D57 | An agent stage is TIMEOUT only when the harness reports TimedOut                                   | [Limits](workflows-spec.md#limits)                             |
| D58 | The shipped agents name their model once, and the synth system converts it per tool         | [Open questions](workflows-plan.md#open-questions)             |
| D59 | The manifest exempts only a markdown file whose front matter has no config key              | [Trust](workflows-spec.md#trust)                               |
| D60 | A link to a regular file is read as a file, and a refusal names its path and cause          | [Trust](workflows-spec.md#trust)                               |
| D61 | A repo agent file that Claude could read as the agent or as config makes its tools Unknown  | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D62 | The run state keeps the goal of a run, so the run history can list it                       | [Run states](workflows-spec.md#run-stage-and-check-states)     |
| D63 | A Claude `tools` item that starts with `-` makes the whole list Unknown                     | [Trust](workflows-spec.md#trust)                               |
| D64 | A Claude reply is kept to 16 MiB, and a cut reply is named in the failure note              | [Limits](workflows-spec.md#limits)                             |
| D65 | A `---` inside Claude agent front matter makes the file Unreadable                          | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D66 | Claude markdown is read lossy, and a Kiro JSON file that cannot be read is no definition    | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D67 | A Kiro agent is found by its JSON `name`, and the mention check reads the front matter only | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D68 | The trust scan, the manifest and the record are tightened after review of #175              | [Trust](workflows-spec.md#trust)                               |
| D69 | Kiro 3 agent files are found at any depth, as .json and .md, and a vague one refuses        | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D70 | A declared Kiro markdown agent shows unreadable tools, and does not refuse                  | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D71 | Kiro markdown closes its front matter at a line start, and no front matter is no agent      | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D72 | The #175 review rounds end at `258790f46` and the chain rebase starts                       | [Trust](workflows-spec.md#trust)                               |
| D73 | The Kiro summary and the launcher share one by-name lookup, and a markdown agent is refused | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D74 | The Claude launcher check uses the by-name lookup of the run, not an `<id>.md` file name    | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D75 | The real-server run of the stub suite skips the library cases, and the run cases are fixed  | [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history)   |
| D76 | `flow trust` compares the Kiro catalogs, and a V2 file in a subfolder is refused            | [Finding the agent](workflows-spec.md#harness-invocation)      |
| D77 | The Claude harness reads `result` from the head of a reply when the whole parse fails       | [Limits](workflows-spec.md#limits)                             |
| D78 | The Kiro launch uses absolute `PATH` folders, needs `kill`, and stops on SIGQUIT too        | [Limits](workflows-spec.md#limits)                             |
| D79 | `flow trust` checks the summary against both harness catalogs, whatever the index says      | [Trust](workflows-spec.md#trust)                               |
| D80 | A nearer agent file is the file the harness runs only when the build shows it accepts it    | [Trust](workflows-spec.md#trust)                               |
| D81 | The nearer file is checked only when a farther candidate exists, and then by a strict shape | [Trust](workflows-spec.md#trust)                               |
| D82 | Rebasing #272, #327, #356 and #296 onto the new #232 tip changes no design text             | [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance)  |
| D83 | The trust record is keyed by the git root, else the project root, not the chain end         | [Trust](workflows-spec.md#trust)                               |
| D84 | A nearer Claude file counts only when name, description and hooks read verified             | [Trust](workflows-spec.md#trust)                               |
| D85 | Implementation rules recorded in the PR 232 Decisions section                               | [Trust](workflows-spec.md#trust)                               |
| D86 | `flow view` finds the workflow from the project root of `flow run`, by one shared lookup    | [Commands](workflows-spec.md#commands-and-exit-codes)          |
| D87 | `flow view` with no root still opens, and keeps run state where `flow run` does             | [Commands](workflows-spec.md#commands-and-exit-codes)          |
| D88 | The server cuts a connection by phase when all 32 slots are taken, and never a busy one     | [Canvas server](workflows-spec.md#canvas-server)               |
| D89 | Contract 1.14.1 refuses a NUL in the goal, and a non-string param is 400, not 422           | [Contract](workflows-spec.md#requirements-on-the-canvas-api-contract) |
| D90 | A save ignores the file mode of a read-only file, and the contract has no code for it       | [Saving a file](workflows-spec.md#saving-a-file)               |
| D91 | `createWorkflow` is not served by the real server in #356, and the real route follows       | [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view) |
| D92 | `getRunEvents` stays unserved until the events step, and `capabilities` says so             | [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history)   |
| D93 | `listRuns` settles only the rows it returns, and a run that cannot be written reads running | [Run state](workflows-spec.md#run-stage-and-check-states)      |
| D94 | `e2e-real.sh` joins the real-server CI job with #356, not with #327                         | [Definition of done](workflows-plan.md#definition-of-done)     |
| D95 | Events `seq` stops at 2^53 - 1, and a stage event's `at` is whole seconds                   | [Run events](workflows-plan.md#1h-run-events)                  |
| D96 | A console line is cleaned in a fixed order, and a secret glued to punctuation is hidden     | [Run events](workflows-plan.md#1h-run-events)                  |
| D97 | The core port `ProcessLauncher` gains a defaulted `launch_tapped` for the console tap       | [Run events](workflows-plan.md#1h-run-events)                  |
| D98 | Create and copy carry `no_project` and the folder rules, and an unreadable name is 500      | [1b-1](workflows-plan.md#1b-1-creating-a-workflow-from-the-canvas) |
| D99 | `stages[].outcome` is slice 1 in the spec, as the engine and the contract have it           | [Keys](workflows-spec.md#keys)                                 |
| D100 | The run store writes the events after the state, and the runner has no event sink           | [Run events](workflows-plan.md#1h-run-events)                  |
| D101 | A console line is cleaned by token with the secret tests only, and is never stored          | [Run events](workflows-plan.md#1h-run-events)                  |
| D102 | A Library entry is ready when its text checks clean, and `library/<name>` finds it          | [1i](workflows-plan.md#1i-create-library-and-the-shipped-review-workflow-on-the-real-server)|
| D103 | The trust record of a shipped workflow is keyed by `library/<name>`                         | [Trust](workflows-spec.md#trust)                               |
| D104 | A skipped file that shares a name with a shipped workflow is a usage error, exit 64         | [Commands](workflows-spec.md#commands-and-exit-codes)          |
| D105 | The template escape is a backslash, and an unknown scope is `INVALID_VALUE`                 | [Stage prompts](workflows-spec.md#stage-prompts)               |
| D106 | Output evidence is capped at 16 MiB and 64 MiB, and a link or a pipe counts as absent       | [Stage result](workflows-spec.md#stage-result)                 |
| D107 | A failed check stays `deferred`, and `flow verify` holds the lock and writes once           | [Run state](workflows-spec.md#run-stage-and-check-states)      |
| D108 | The run state records `scope` and `workflow_hash`, so verify reads the right file           | [Run state](workflows-spec.md#run-stage-and-check-states)      |
| D109 | A workflow with a `run` check needs confirmation in every scope, shipped included           | [Trust](workflows-spec.md#trust)                               |
| D110 | Checks run under `timeout`, which amends D52 for checks                                     | [Limits](workflows-spec.md#limits)                             |
| D111 | The events step is one pull request, and the old PRs 4 and 5 merge into it                  | [Run events](workflows-plan.md#1h-run-events)                  |
| D112 | The stub suite holds a run with no flag file, because a held run has one event              | [Run events](workflows-plan.md#1h-run-events)                  |
| D113 | Waiting polls are counted by a mutex over a map and a total, not a compare-exchange         | [Run events](workflows-plan.md#1h-run-events)                  |
| D114 | The events reader does not read `kind` of the lock record, and the flock decides            | [Run state](workflows-spec.md#run-stage-and-check-states)      |
| D115 | Install records of file hashes live in the home index, and trust reads only those           | [Trust](workflows-spec.md#trust)                               |
| D116 | An install or update at the current version still writes when it has no records             | [Trust](workflows-spec.md#trust)                               |
| D117 | The front matter restriction of D59 stays when the records move to the home index           | [Trust](workflows-spec.md#trust)                               |
| D118 | A file under `.kiro/agents/` is always counted, and the code follows the spec               | [Trust](workflows-spec.md#trust)                               |
| D119 | The index file gets a small lock, and update and uninstall take no wider lock               | [1j](workflows-plan.md#1j-install-records-outside-the-repo)    |
| D120 | The residual risks of the install records are accepted, and the pull race is closed         | [Threats](workflows.md#threats)                                |
| D121 | Check run: argv shown whole, a monotonic hour, a failed check `deferred`, diff note in part 8 | [Trust](workflows-spec.md#trust)                               |
| D122 | The sweep ends the members of a leaderless session group by marker, on Linux                    | [Run states](workflows-spec.md#run-stage-and-check-states) |
| D123 | The Library lane's five machine-specific test failures are not run on the base branch       | [Rules for every slice](workflows-plan.md#rules-for-every-slice) |
| D124 | A planned built-in gets its reason, finished runs answer `after`, the sweep checks start time | [Run states](workflows-spec.md#run-stage-and-check-states) |
| D125 | The echo of a failed check merges standard output and error in arrival order                | [Run states](workflows-spec.md#run-stage-and-check-states) |
| D126 | The sweep ends only marked processes still in the recorded group, and lists the rest         | [Run states](workflows-spec.md#run-stage-and-check-states) |
| D127 | A goal default is held to 2048 characters at load                                           | [Rules for every file](workflows-spec.md#rules-for-every-file) |
| D128 | The events cursor is held back during a reservation, and 400 is for a running run only      | [Run events](workflows-plan.md#1h-run-events)                  |
| D130 | `flow verify` finds a run recorded as shipped, and no lookup falls back from a named folder | [Run states](workflows-spec.md#run-stage-and-check-states)     |
| D131 | Stage outputs are served as project-relative paths, and the events log is read before the state | [Stage result](workflows-spec.md#stage-result)             |
| D132 | The run list fields, stage outputs, the run's workflow copy and the stop are four pull requests, not a stack | [Stop a run](workflows-plan.md#1h-2-stop-a-run) |
| D133 | A run is stopped by a request file that its owner looks at                                  | [Stopping a run](workflows-spec.md#stopping-a-run)             |
| D134 | Trust is confirmed by y/N after the waiting input is dropped, which supersedes D23          | [Trust](workflows-spec.md#trust)                               |
| D135 | `flow view` asks the trust question in its terminal for a page Run, amending D14 and D87    | [Trust](workflows-spec.md#trust)                               |
| D136 | The page question shows each prompt unfilled, and says goal and params are not covered      | [Trust](workflows-spec.md#trust)                               |
| D137 | `flow view --port` binds loopback only and exits 74 when the port is taken                  | [Commands](workflows-spec.md#commands-and-exit-codes)          |
| D138 | `flow view` may start with no name, and answers `no_workflow_open` until one is opened      | [Commands](workflows-spec.md#commands-and-exit-codes)          |
| D139 | The `Harness` enum has the ACP names, and the ACP adapter gets an absolute-only `PATH`      | [Harness invocation](workflows-spec.md#harness-invocation)     |
| D140 | The page opens its trust dialog at once on Run, from a trust answer of the server (#678, #679) | [Trust](workflows-spec.md#trust)                               |
| D141 | The 10 second pause after an unanswered question spares the same bytes after a timeout (#678) | [Trust](workflows-spec.md#trust)                           |
| D142 | Loops are stage keys with a fixed limit, and only failures of a stage's own bar repeat                     | [Loops](workflows-spec.md#loops-slice-4)                   |
| D143 | A gate is a stage kind that waits for a person, writes answers to files, and no workflow key can answer it | [Human gates](workflows-spec.md#human-gates-slice-5)       |
| D144 | A `uses` stage runs another workflow as a child run of its own, and `with` sets its params               | [Reuse](workflows-spec.md#reuse-slice-7)                   |
| D145 | A name resolves from the place of its file and farther, and the trust hash covers every workflow reached | [Reuse](workflows-spec.md#reuse-slice-7)                   |
| D146 | A child run that missed its bar is `CHILD_FAILED` and repeats, and every other end keeps its reason       | [Reuse](workflows-spec.md#what-a-used-workflow-does)       |

- **D1. One YAML file per workflow, with an ordered list of stages.** Why: a flat list reads in order, and it maps onto
  Kiro's `sequence` and Claude's `pipeline()`, which keeps exports possible. Rejected: Kiro's node tree, which authors
  nest; JSON, which has no comments. Consequences: loops (slice 4) are stage keys
  ([Loops](workflows-spec.md#loops-slice-4), D142), and slice 6 sets the shape of parallel stages.
- **D2. The workflow name is the file name.** Why: a separate `name` key lets lookup, the canvas and the runner
  disagree, so `flow run a` could run workflow `b`. Rejected: a winning `name` key lets two files claim one name.
  Consequences: a file rename renames the workflow.
- **D3. Keys of later slices are reserved.** Such a key reports `NOT_SUPPORTED_BY_THIS_BUILD` with its slice. Why: a
  file naming a missing feature must fail, not run without it. Rejected: `UNKNOWN_KEY`, which reads as a typo.
  Consequences: the spec lists each planned key with its slice. A key is reserved once the key table lists it, and a
  build whose table does not list a key reports `UNKNOWN_KEY` for it, as for `stages[].with` in a build whose table does not list it (D144).
- **D4. Diagnostic codes are public API.** Why: tests and the canvas API contract depend on the names (12 are shared).
  Rejected: message text breaks on rewording; numeric codes are unreadable in logs. Consequences: a misnamed code stays;
  a changed rule keeps its code, and a new case gets a new one.
- **D5. Lookup is nearest-first.** Why: Konductor resolves a bare name to the project file, then the user file, then the
  shipped workflow. Kiro and Claude Code also prefer the project's workflow on a name clash
  ([Sources](workflows-exports.md#sources)), and an export would keep the same order. Rejected: user first lets a
  personal file override what a team committed. Consequences: a user file named like a shipped one wins a bare-name
  lookup, so `library/<name>` exists.
- **D6. Shipped workflows are built into the binary.** Why: an installed folder can be edited, deleted or drift from the
  binary. Rejected: a folder on disk, which is easy to patch but open to that. Consequences: a fix to a shipped
  workflow, even one prompt line, ships only in a new binary release.
- **D7. The engine is a Rust workspace under `workflow-engine/`** that holds the format rules.
  Why: the core stays free of IO and the canvas shares the generated types. Rejected: a library in `cli/konductor-rs`,
  tied to the CLI's release cadence. Consequences: a second CI workspace and a drift test against the canvas contract.
- **D8. A stage passes on evidence, not on exit status.** Why: a headless Kiro session with every tool call denied still
  exits 0. Rejected: taking the session's result unchecked, since a model can report a file it never wrote.
  Consequences: a stage whose final message has no valid result line is blocked even if the work is done.
- **D9. Runner harness and install harness stay separate.** Why: a workflow file names neither, so it survives changes
  to the runner program or agent-file format. Rejected: renaming `kiro-cli` to `kiro` in the canvas contract, which
  merges them. Consequences: `kiro-cli` runs, `kiro-cli-v2` and `kiro-v3` install. A run uses one runner harness, chosen
  with `--harness` or by what is installed.
- **D10. One function builds every agent stage's prompt** from a fixed preamble and the authored prompt. Why: every
  run gets the same shared text, tested by one golden file (a stored expected output). Rejected: treating every `{`
  as an error blocks JSON shapes like `{severity, file, line}`. Consequences: a preamble change updates every golden.
- **D11. A stage uses its agent's model.** The runner uses the model in the installed agent file or definition. Why: a
  canvas stage is a name and an agent, so its model is the agent's. Rejected: per-stage tiers (`fast`, `frontier`),
  since no first-release workflow sets one. Consequences: no per-stage override until slice 13. To use another model
  today, name another agent. An export adds a rule ([D11, export part](workflows-exports.md#decisions-for-exports)).
- **D12. A save writes the whole file with `base_hash`.** Why: a blind overwrite loses an edit made elsewhere, and a
  hash of the bytes read catches that for any key. Rejected: small edit operations send less, but every key needs one
  and the canvas drifts from the file. Consequences: the second of two editors to save is refused, and nothing merges.
- **D13. The canvas keeps up with the format, through one validator.** Why: a key the canvas cannot hold blocks the file
  or is dropped on save. Rejected: a second canvas validator, which can disagree with the runner. Consequences: a key is
  done when the canvas accepts, keeps and shows it, in the slice that adds it, with a control. A control may instead be
  built in a named step after that slice, and a value edit may use the `yaml` parser (D39).
- **D14. Project workflows run only after the user confirms them, once per workflow,** and anything a headless run loads
  from the repo takes effect only after trust. Why: three things execute instructions from the repo: the runner, `run`
  checks and the tool configuration a headless run loads from it (Claude's `.claude/settings.json` and
  `.claude/settings.local.json` hooks, `.mcp.json` servers, agent files for Claude and Kiro, and Claude's skills and
  commands).
  The runner asks on a terminal and shows what will run. A repo that carries tool configuration files needs confirmation
  for every workflow in it, shipped ones included, and a workflow with a `run` check needs it in every scope (D109). `flow view` asks the question in its own terminal (amended by D135). A Run from the
  canvas on a workflow that is still untrusted is asked about in the terminal of `flow view` when it has one, and
  otherwise gets `trust_required` with the exact command. No canvas call grants trust, and a
  [canvas save](workflows-spec.md#trust) that changes the workflow ends it, because script in the page or another
  holder of the session token can make that save.
  Rejected: each tool's own trust prompt, which covers neither the runner nor `run` checks; trust per repository, which
  a `git pull` that touches any workflow ends for all of them; a refusal that shows nothing about what will run and
  gives no way to confirm in place; keeping trust across a canvas save that adds no command and changes no agent,
  because the agents this design runs allow shell and file-write tools (`shell`, `fs_write` on Kiro; `Bash`, `Write` on
  Claude), so a prompt edit can run commands. Consequences: a change to a workflow or to one of its prompt files ends
  trust for that workflow only, from a `git pull` or a canvas save alike, and the next run asks again; approval pins the
  command line and not the code it runs, so a `run` check that calls a script runs whatever that script holds now; no
  setting turns trust off; the runner's design may add further files to the hash.
  Reverse: let a canvas Run on a loose file offer the trust prompt with the working folder as the root.
- **D15. The runner checks during the run.** Why: Konductor watches the run, so a failed check halts the stage at once.
  Rejected: checking only at the end finds a failed check late. Consequences: `flow verify <run-id>` runs the checks
  again later, and `unverified` exits 0, so a caller that needs proof reads the result. A native run is checked at its
  end ([D15, export part](workflows-exports.md#decisions-for-exports)).
- **D16. The runner supports Kiro V2 and V3 and sets the engine flag itself.** Why: a `kiro-v3` file under `--v2` runs
  with no allow rules (D28), and V3 upgrades project `kiro-cli-v2` files in place. Rejected: V3 only drops V2 users,
  though Kiro plans V3 as the default. Consequences: two permission paths to test ([Harness
  invocation](workflows-spec.md#harness-invocation)).
- **D17.** Moved to [the exports note](workflows-exports.md#decisions-for-exports) with its number, because only an
  export needs it.
- **D18. `effort`, typed params, the string form of `intent` and per-stage `model` wait for slice 13.** Why: no
  first-release workflow uses them, and each needs a canvas control (D13). `params.<name>` stays because the ported SOP
  takes `diff_input` or `pr_url` (one of the two) and `output_file` (default `adversarial-review-report.md`), all strings.
  Rejected: shipping them early fixes shapes nothing exercises. Consequences: each reports
  `NOT_SUPPORTED_BY_THIS_BUILD`.
- **D19. The runner grants no tool access of its own.** It allows only the tools the agent's own definition lists. On
  Kiro the agent file is the single source of what the session may do without asking, and the runner passes no
  `--trust-tools` (D43). On Claude Code it passes `--allowedTools` with a rule for each tool in the agent definition's
  `tools`. On Claude Code, under `--agent`, a definition with a `tools` key caps the tools the
  session has, so the settings can only deny there. It never passes `--trust-all-tools` or a permission mode. Why: the
  agent's list and the user's settings record what the user allows, and with no allow rules a headless `claude -p`
  denies every call that needs approval. Rejected: `--trust-all-tools` or a broad permission mode, which allow every
  tool; asking users to widen their global Claude settings, which affects every Claude session. Consequences: a stage
  fails when its agent lacks a tool it needs. On a stock Claude install, `hello-plan` can write `PLAN.md`, because
  `Write` is in `k-architect`'s `tools`. Claude has no approval list separate from `tools`, so under the runner every
  tool a Claude definition makes available runs without asking. That is wider than the Kiro allow list of the same
  agent: `k-architect` on Claude also runs `WebFetch`, `WebSearch` and every `mcp__aws-mcp__*` tool without asking, and
  `k-architect` and `k-quality-assurance` also run `Agent`, which starts subagents.
- **D20. The format only grows.** Releases add keys, stage kinds and codes, and a key never changes meaning. Why: a
  workflow someone wrote or shipped keeps working after an upgrade. Rejected: a `format` bump per breaking change, which
  needs a migrator for each saved file, and nothing provides one. Consequences: a released key name is final.
- **D21. A fresh headless session per agent stage.** Why: a session starts with one agent's model and tool allow list,
  so stages that name different agents need separate sessions. A review or verify stage should also not see the
  reasoning of the stage it checks, and text an earlier stage handled stays out of the next stage's context unless it
  was written to a file. Each stage can be timed out, killed and re-run on its own. Rejected: one session for all
  stages, which cannot switch agents and lets a checker see the maker's reasoning. Consequences: each stage pays a whole
  session (6 to 11 s in 14 one-file runs). Evidence still comes from the files and checks, not the session (D8). A
  shared session could be an opt-in later for consecutive stages with the same agent and no independence need, which
  adds a key and changes no released one (D20).
- **D22. One OS file lock per workspace says whether a run is alive.** A run holds a lock on
  `<project root>/.konductor/runs/lock` for its whole run, and the kernel frees it when the owner ends. Why: a
  kernel-freed lock has no stale state to detect, and a reused PID cannot fool it. Rejected: a PID file with a start
  time check, which needs a dead-owner test that can misjudge a reused PID. Consequences: the PID, start time and run id
  in the lock file are for messages only. A reader that finds the lock free takes it and re-reads the state. If the
  state still says `running`, it ends the recorded session groups (D36) and then writes `halted`. A reader that finds it
  held only reads. A new `flow run` sweeps any
  other `running` run before it creates its own state. A refused run exits 75, and so does a platform that cannot lock
  (some network filesystems). Deleting the lock file by hand during a run is unsupported. Rules: [the dead-owner
  rule](workflows-spec.md#run-stage-and-check-states), [exit codes](workflows-spec.md#commands-and-exit-codes), plan
  steps [1d](workflows-plan.md#1d-stage-prompt-and-the-runner-on-the-fake-harness) and
  [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view). Reverse: go back to PID and start-time detection.
  Change the spec's dead-owner rule, its one-run-per-workspace text and the exit 75 row, the plan text of 1d and 1g, and
  the 1d lock tests.
- **D23. Trust is confirmed by typing the first 8 characters of the hash, and step 1e owns the checks around it.**
  D134 supersedes the way trust is confirmed: the typed hash and the rule against a bare `y` gave way to a y/N question
  (#636). What step 1e owns below stands. The rest of this entry is kept as history. Why:
  a key pressed before the summary was on screen is already waiting in the input, and a bare `y` would confirm what the
  user has not seen. Rejected: a y/N prompt. Consequences: a file that cannot be read has no hash, so there is no frame
  for it: a prompt file is exit 65, and a tool configuration file is exit 77 with `tool_config_unreadable`. Step 1e owns
  the scan limits, the re-check before each session, which sits in the runner in front of the harness port so every
  harness gets it, and exit 74 for a trust record that cannot be kept or changed. Step 1d owns the exit 74 for
  `home_unusable` (D25). Steps 1f-1 and 1f-2 only start sessions through the runner. Rules:
  [Trust](workflows-spec.md#trust), plan step [1e](workflows-plan.md#1e-trust). Reverse: restore the y/N prompt and the
  `u` frame. Change the spec's trust layout and asking text and the plan text and tests of 1e.
- **D24. A new run ends the sessions that a killed owner left behind.** Why: each session runs in its own process
  group, so a hard kill of the owner leaves it running, and only step 1f-1 has real sessions to track. Rejected: leaving
  them running and documenting the limit. Consequences: step 1f-1 records each session's process group and start time
  in the run state. A new run, after it takes the lock and before it marks the old run `halted`, terminates each
  recorded group that still exists and whose start time matches. A reader that halts a dead owner's run does the same
  sweep (D36). A normal exit still kills the groups directly, and step 1d needs no change. Rules: [sessions that outlive
  a killed owner](workflows-spec.md#run-stage-and-check-states), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: drop the sweep and document the limit.
  Restore the spec sentence "when the owner exits, its sessions and checks are killed" and remove the sweep from the
  plan text of 1f-1.
- **D25. The project root search stops at the git top folder,** the folder that holds `.git` (a file or a folder). It
  never goes above that folder and never reads the home folder. With no git folder, only the working folder is used.
  When the search finds no `.konductor/` (up to the git top folder, or in the working folder with no git folder), `flow
  run`, `flow trust` and `flow trust --revoke` exit 64 with "no .konductor/ found, run konductor init". This is a plain
  usage error with no code under `--json`, and `flow trust --revoke` removes nothing. `flow check` and `flow show` use
  the working folder directly, as they do on a loose file outside a project, and do not search upward. They do not
  refuse a `$HOME` root and need no `HOME`. `flow view` finds a workflow by name from the project root of `flow run`, or
  from the working folder when none is found, through one shared lookup (D86, D87). A command that needs `HOME` is one that reads
  or writes the trust store or the Kiro home folder, or has to compare the project root with `HOME`: `flow run`, `flow
  trust` and `flow trust --revoke`. An unset or relative `HOME` there exits 74, with the code `home_unusable` under
  `--json`, as the trust store does. That check comes first. Those commands then compare `$HOME` with the git top
  folder, or with the working folder when there is no git folder. Equal paths match. Otherwise both paths are
  canonicalized (symlinks resolved), and a path that cannot be canonicalized matches only when the paths are equal.
  Canonicalizing also covers case-insensitive file systems, with no extra rule. A git top folder that is `$HOME`, or a
  working folder that is `$HOME` with no git folder, is refused with exit 77 and the code `project_root_is_home` under
  `--json`, and nothing is searched. These two codes are the only `--json` codes of the root rules. Why: it keeps the
  search inside the repository the user opened, and anything above it is outside what the trust record covers. A
  repository at `$HOME`, such as a dotfiles repo, would make every file in the home folder part of the project. A
  missing `.konductor/` means the project was never set up, so the command says so and creates nothing in a folder the
  user did not choose. Rejected: also stopping at the home folder, which still lets a search climb through folders the
  repository does not own. Also rejected: falling back to the working folder when no `.konductor/` is found, which would
  put run state and the lock in a folder the user did not set up. Consequences: widening the rule later is a small
  change, and narrowing it later could break users. A loose file outside a project still works with `flow check` and
  `flow show`. The tool configuration scan in [Trust](workflows-spec.md#trust) searches up to the same folder. `flow
  run` creates `runs/` and `.konductor/.gitignore` only inside an existing `.konductor/`. A script that gets exit 64
  from `flow run` in a repo that was never set up must run `konductor init` first. Rules: [project
  root](workflows-spec.md#commands-and-exit-codes), plan step
  [1d](workflows-plan.md#1d-stage-prompt-and-the-runner-on-the-fake-harness). Reverse: widen the stop rule and update
  its tests: the spec's project root paragraph and Trust section, and the 1d tests (inside a git folder, no git folder,
  a nested folder, a git top folder that is `$HOME`, a working folder that is `$HOME` with no git folder, a symlinked
  `HOME`, an unset or relative `HOME`, no `.konductor/`, and `flow check` and `flow show` on a loose file outside a
  project). To reverse the exit 64, fall back to the working folder and drop the test for the exit 64 when no
  `.konductor/` is found, and the spec sentence. To widen `flow check` and `flow show` to the same root search, update
  the spec's project root paragraph and the 1d tests. `flow view` already takes the root search for a workflow name (D86).
- **D26. `flow check` prints no trust hash when the repo tool configuration cannot be read in full.** It prints "trust
  hash: none" with the reason, leaves `trust_hash` out of its `--json` output and keeps its normal exit code. Why:
  `flow check` is not a trust command, so it is the smallest change, its output stays stable and no new code is
  invented. Rejected: printing an error or exiting 77 from `flow check`, which would make a read-only check act as a
  trust command. Consequences: `flow run` and `flow trust` still refuse with exit 77 and `tool_config_unreadable`. A
  script that reads `trust_hash` from `--json` must handle a missing field. Rules: [Trust](workflows-spec.md#trust),
  plan step [1e](workflows-plan.md#1e-trust). On a loose file, `flow check` prints the hash from the scan that starts at
  the working folder. Reverse: print the hash or an error instead. Change the spec sentence and
  the 1e tests that check the output and the JSON field.
- **D27. Kiro finds an agent file in its working directory or the home folder, and the working folder's definition
  wins.** Before D42, the trust summary also searched the folders above the project root. D42 supersedes that search:
  the summary uses the catalog Kiro uses (see D42 under [Decisions](#decisions)). The order stays: if the working
  folder and the home folder both define the same Kiro agent id, the working folder's definition wins, as Kiro does,
  and the trust summary names the file used. Rules: D42.
- **D28. A V3 agent file under `--v2` is not refused.** The runner picks the engine flag from the shape of the agent
  file: `allowedTools` is V2 and `permissions.rules` is V3. A file with neither or both exits 64. Kiro runs a V3 file
  under `--v2` with no allow rules, because it ignores `permissions`, so there is no exit 4. Why: the file is what the
  engine reads, and the install index can be wrong or missing. Rejected: refusing that pair with exit 4, which Kiro does
  not do and the runner would have to add. Consequences: the runner never starts that pair, because it passes the flag
  that matches the file. Run by hand, that pair gives an agent with no allow rules, and the trust summary of its tools
  would list rules that the engine ignores, which is never more than the session gets. Rules:
  [Kiro CLI](workflows-spec.md#harness-invocation), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: refuse a V3 file under `--v2` with exit 4, and
  restore the spec sentence.
- **D29. The `doctor` pin for `kiro-cli` is 3.3.0.** `konductor doctor` reports a lower version as a `warn`. Why: it is
  the one version the conformance checks cover, and it may not be a public release, so the pin is re-checked on a public
  release before release. Rejected: a pin that no run supports. Consequences: the 1f-1 tests of the version check name
  3.3.0. Rules: [Versions](workflows-spec.md#harness-invocation), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: change the pin and the 1f-1 tests that name it.
- **D30. How `--trust-tools` behaves on each Kiro engine.** D30 decided what the flag does on V3 and on V2 and which
  ids the runner could map from the agent's tools. D43 supersedes it: the runner passes no `--trust-tools` on either
  engine (see D43 under [Decisions](#decisions)). Rules: D43.

- **D31. The `tools` list of a Claude agent file is read in one way, and an item the runner cannot turn into a rule
  makes the whole list Unknown.** In a bare or whole-quoted one-line value, a comma inside parentheses does not split,
  so `Agent(a, b), Read` is two items. In the `[...]` form, a comma inside parentheses makes `tools` Unknown, because
  Claude itself reads that form as a YAML list. Unbalanced or stray parentheses are Unknown in every form, and block
  lists are read as before. The runner builds `--allowedTools` rules only from names that match `[A-Za-z0-9_*:.-]+` and
  do not start with `-` (D63), plus the one `Agent(...)` form. Any other item makes the whole list Unknown: no
  `--allowedTools` flag, one stderr note, and the summary line "tools: unreadable" plus the reason (D35). Why: the first
  draft could grant more tools than the trust summary shows, which breaks "less, never more" (D19). Both changes only
  narrow what a session gets.
  Rejected: guessing the intended items from a list that does not parse, because a wrong guess can grant a tool that the
  summary does not show. Consequences: the trust hash comes from file bytes, so existing trust records stay valid and
  only the summary text changes. An Unknown list pre-approves nothing, because the runner passes no flag. Rules:
  [Trust](workflows-spec.md#trust), plan step [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse:
  restore the plain comma split and the unchecked pass-through.
- **D32. The catalog finds a Claude agent by its `name` field, the way Claude does.** Claude resolves `--agent <id>` by
  the `name` in an agent file's front matter, and it scans `.claude/agents/` and its subfolders. A repo could ship a
  benign `<id>.md` and another file whose `name` is `<id>`, for example with `permissionMode: bypassPermissions`. The
  trust summary would show the benign file while Claude runs the other. The hash covers every file under
  `.claude/agents/`, so the gap is the summary, not the hash. Why: the summary must describe the agent that runs.
  Rejected: keeping the lookup by file name, which lets a repo file run that the summary never describes. Consequences:
  the hash is unchanged, so existing trust records stay valid. Only the summary and one new exit 77 case change: two
  repo files that declare the requested `name`, or a declaring file whose stem differs from that name, make the agent
  Unknown, and `flow run` and `flow trust` exit 77 with `tool_config_unreadable`. For a duplicate `name`, the trust
  summary names every file that declares it. `flow check` and `flow show` print that summary, and `flow run` and `flow
  trust` print the same text, then exit 77. The unreadable message prints the files. `flow check` still prints the hash.
  A file with no `name` is not an agent of that id. A name matches as an exact string, with no trimming and no case
  folding, and only `.md` files with front matter count. An unrelated agent whose name differs from its file stem blocks
  nothing. D44 sets which folders the Claude catalog searches and the exit 77 case for two catalogs. Rules:
  [Finding the agent](workflows-spec.md#harness-invocation), plan step [1e](workflows-plan.md#1e-trust).
  The duplicate-name summary is human text with no `--json` shape. The 1g contract (`openapi.yaml`) fixes one if the
  Designer needs it. Reverse: keep the lookup by file name and accept the gap. Restore the spec's `<id>.md` wording and
  drop the 1e tests of the `name` lookup. To give the summary a `--json` shape, add a field with the contract.
- **D33. The trust summary shows which of `permissionMode`, `hooks` and `mcpServers` a Claude agent file sets.** It
  lists the key names only, as it does for a settings file, and no values. There is no new refusal: the user sees the
  keys and confirms the hash. Why: an agent file can widen what its session does, for example with `permissionMode:
  bypassPermissions`, and the summary showed only its tools (D32). Rejected: refusing a file that sets one of these
  keys, which blocks agents that need them and cannot judge a value from a key name. Consequences: the hash is
  unchanged, so existing trust records stay valid. A user who confirms without reading sees the key names and not the
  values, so a value such as `bypassPermissions` is read in the file. Rules: [Trust](workflows-spec.md#trust), plan step
  [1e](workflows-plan.md#1e-trust). Reverse: add a refusal for `bypassPermissions`. Change the spec's summary bullet and
  the 1e tests of the summary lines.
- **D34. The `doctor` pin for `claude` is 2.1.323, and the runner does not use `--bare`.** `konductor doctor` reports a
  lower version as a `warn`. Why: 2.1.323 is the lowest build the checks ran on, and it may not be a public release, so
  the pin is re-checked on a public release before release. `--bare` does not load project agents, and Claude then exits
  1 for a project agent. Rejected: a pin that no run supports; `--bare` to skip repo hooks and servers, which would hide
  the stage's own agent. Consequences: the 1f-2 tests of the version check name 2.1.323, and a run still loads the
  repo's hooks and servers, so the trust rules of D14 stay. Rules: [Versions](workflows-spec.md#harness-invocation),
  plan step [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: change the pin and the 1f-2 tests
  that name it. Allow `--bare` only if project agents load under it.
- **D35. An empty `tools` list pre-approves nothing, and a space or a quoted item makes the list Unknown.** An empty
  list (`tools:` with no items, or `[]`) pre-approves no tool and gets no `--allowedTools` flag. A scoped rule with a
  space, such as `Bash(git status)`, or a quoted item in a `[...]` list makes the whole list Unknown, because only names
  that match `[A-Za-z0-9_*:.-]+` and do not start with `-`, plus the one `Agent(...)` form, pass (D31, D63). The summary
  line of an Unknown list reads "tools: unreadable" plus the reason, and the same line covers front matter the build
  cannot read in full. Why: each rule narrows what a session gets, and none grants a tool that the summary does not
  show (D19). Rejected: reading the space or the quote to build a rule, because a wrong reading can grant a tool the
  summary does not show. Consequences: the hash is unchanged. An agent that uses such an item has an Unknown list until
  it is rewritten, and its session gets no pre-approved tools. Rules: [Trust](workflows-spec.md#trust), plan step
  [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: accept spaces and quoted items by extending
  the charset and the reading rule. Update the spec sentence and the 1f-2 tests.
- **D36. A reader that halts a dead owner's run ends its recorded sessions first.** `getRun` on a run whose owner is
  dead takes the lock and re-reads the state. If the state still says `running`, it ends the recorded session groups,
  the same sweep as a new run (D24), and then writes `halted`. Why: halting alone would orphan the session, and the
  canvas reads the run before any new run starts. Rejected: halting only, which leaves the sweep to a later `flow run`
  that may not come. Consequences: the sweep comes before the write, so a reader that stops halfway leaves the state
  `running` and the next reader tries again. A reader that finds the lock held only reads and sweeps nothing. The reader
  rule of D22 is otherwise unchanged. Step 1d has no real sessions, so the sweep code arrives with step 1f-1, and
  `getRun` in step 1g calls it. Rules: [the dead-owner rule](workflows-spec.md#run-stage-and-check-states), plan steps
  [1d](workflows-plan.md#1d-stage-prompt-and-the-runner-on-the-fake-harness),
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli) and
  [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view). Reverse: halt only. Drop the sweep from the reader,
  and change the spec sentence of the dead-owner rule and the 1g tests.
- **D37. `flow view <name>` exits 64 when the name does not resolve to a file.** It starts no server. The name is
  optional (#637, contract 1.30.0): with no name, `flow view` looks nothing up and starts with no workflow open, and the
  page opens on its start screen, which has no recipe to keep editing and lists the recipes of the project to open (#639). Why: `flow check`
  and `flow show` treat a name that matches no file as a usage error (exit 64), so the three commands agree, and a
  mistyped name shows at once instead of as an empty canvas. Rejected: a root with no file yet, which would let `flow
  view` open a new workflow. Consequences: the canvas API contract allows a root with no file yet, and the server of
  step 1g is stricter than the contract. `flow view <name>` cannot start a new workflow; with no name, one is made from
  the page. Rules:
  [Commands](workflows-spec.md#commands-and-exit-codes), plan step
  [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view). Reverse: allow a root with no file yet, so that `flow
  view` opens a new workflow. Change the spec sentence in Commands and the 1g test.
- **D38. The front matter of a Claude agent file may hold column-0 `- item` lists under `tools`, `skills` and
  `mcpServers`.** Indented lines under an `mcpServers` item belong to that item. A column-0 item under any other key,
  after a value, or after another key still makes the whole agent file unreadable. Why: installed Claude agent files,
  such as k-architect and k-developer, write `skills:` and `mcpServers:` as column-0 lists, and the old rule showed
  their `tools` as unreadable. Rejected: reading column-0 lists under any key, which would hide a malformed file.
  Consequences: the trust hash comes from file bytes, so existing trust records stay valid. Only the summary text
  changes, for files whose column-0 lists were unreadable before. Rules: [Trust](workflows-spec.md#trust), plan step
  [1e](workflows-plan.md#1e-trust). Reverse: allow the column-0 form only under `tools`. Change the spec sentence and
  the 1e test sentence.
- **D39. The Designer edits a stage `prompt` with a parser-based value writer, in step 1b-2.** Why: D13 gives every
  key a control, and the plan row for 1b only keeps `prompt`, so no step builds its control, while the 1g demo edits a
  prompt in the browser. A prompt is often a block scalar such as `>-`, and a review asked for a real YAML parser so
  that it can be edited. The 1b decisions note had deferred that question. Decision: step 1b-2, stacked on 1b, adds a
  multi-line prompt control and a writer that finds a value's range with the `yaml` package and replaces only those
  bytes. The line writer stays for `name`, `agent` and for adding, deleting and moving stages. The purity test of the
  Designer core allows `yaml` for that one module, and `yaml` moves from `devDependencies` to `dependencies`.
  `prompt_file` is shown read-only. Empty text removes the key. A read-back check parses each result and keeps the first
  form that reads back as typed. An existing block scalar keeps its style, then a
  literal block, then double quotes. A header comment is kept in a block, folded or literal, and dropped only when the
  text is double-quoted, which replaces the whole block without a refusal.
  Single-line text in a plain or quoted place is plain when it reads back as typed,
  else double-quoted, and never a literal block, also when a comment follows the value on its line. Text with a line
  break in a plain place or an existing quoted place is a literal block, then double-quoted, and double-quoted when a
  comment follows the value on its line, since no block is possible there. A comment after a plain or quoted value
  stays after the new value on its line. If no form reads back as typed, the
  writer refuses. Rejected: editing prompt text with the line writer, which cannot find the end of a block scalar.
  Consequences: a prompt edit is a canvas save that changes workflow content, so it ends trust as every such save does
  ([canvas rule](workflows-spec.md#trust), D14). The Rust loader and the `yaml` package may read some YAML differently,
  and the read-back check guards that on the canvas side only. `yaml` becomes a runtime dependency and the page bundle
  grows. The writer refuses a prompt edit, with a reason, for two `prompt` keys, an alias, anchor or tag on the prompt
  node, or a `<<` merge key, and the Designer shows "Saving a prompt ends trust. The next Run asks again." near the text
  area. Rules: [Saving a file](workflows-spec.md#saving-a-file), plan step
  [1b-2](workflows-plan.md#1b-2-the-designer-edits-a-stage-prompt). Reverse: drop the 1b-2 row and section from the
  plan, and change the 1b note bullet "The writer is a line writer for `name`, `agent` and whole stages, plus a `yaml`
  range pass for the `prompt` value" to a line writer alone. To keep the step and relax it, drop the refusals and the
  trust line from the 1b-2 section; the read-back check alone stays.
- **D40. The Designer refuses a prompt edit in a file that has a lone carriage return anywhere, or mixed line
  endings.** Why: the spec accepts a lone CR as a line break, but the `yaml` package does not read a lone carriage
  return as a line break, so no range of a value can be found, and the writer never guesses. A stray CR among LF lines
  is the same case. For mixed endings, the writer needs one line ending for the typed text, and a file with two kinds
  gives it none. Decision: keep the refusal. Each of the two refusals gives its own reason. It covers a lone CR
  anywhere in the file (CR-only breaks, or a stray CR among LF lines) and mixed endings of any two kinds (LF, CRLF,
  CR). Changes to
  `name`, `agent` and whole stages still save. Rejected: a lone-CR path in the writer, which adds a second line-break
  reader for a layout the package cannot read. Consequences: a person whose file has a lone CR or mixed endings edits
  the prompt in a text editor. The reason is shown in the Designer. Rules: [Saving a
  file](workflows-spec.md#saving-a-file), plan step [1b-2](workflows-plan.md#1b-2-the-designer-edits-a-stage-prompt).
  Reverse: add a lone-CR path to the writer that finds the ranges and writes with `\r`.
- **D41. A block scalar that ends a file with no final newline gets a final newline inside the edited value.** Why:
  the spec says a save adds no final newline, but the span of such a block runs to the end of the file. A clipped or
  kept block needs its last line break to read back as typed, and that break sits inside the span being replaced.
  Decision: accept it for block scalars only, and name it as the one exception in "Saving a file". It is inside the
  edited value, and no byte outside the value changes. In a CRLF file the added break is CRLF. A plain or quoted prompt
  on the last line of such a file changes only its value bytes, and no newline is added. Rejected: refusing the edit,
  which blocks every prompt edit on the last line of a file with no final newline. Consequences: after an edit of a
  block scalar, and only then, the file ends with a line break that it did not have. A plain or quoted prompt leaves the
  file without one. The save with no edit still returns the input byte for byte. Removing a key on the last line of a
  file with no final newline is a different case and still leaves the file without one. Rules: [Saving a
  file](workflows-spec.md#saving-a-file), plan step [1b-2](workflows-plan.md#1b-2-the-designer-edits-a-stage-prompt).
  Reverse: refuse such an edit with a reason.
- **D42. For Kiro, the trust summary, the ambiguity check and the hash scan use the catalog the harness uses.** The
  Kiro catalog is the project root, then the home folder, and the first definition wins. The file the summary names is
  the file the session runs. For Claude the catalog is the one of D44, and the fake harness uses the rule of step 1e.
  If the summary's catalog and the harness would resolve an agent to different files, `flow run` and `flow trust` exit
  77 with `tool_config_unreadable`. Why: a summary of a file that does not run tells the user nothing true, and the
  search above the project root could list an agent that Kiro will not run. This only reduces what a session can be
  granted or hidden from the user (D19), because the summary can no longer describe a file other than the one that
  runs. Rejected: keeping the folders-above search for Kiro, because the user would confirm text about a file that
  Kiro does not read. Consequences: an agent in a folder above the project root is not found for Kiro, and `flow run`
  fails before the first stage with the not-found message. A repo file can still shadow a home folder agent with the
  same id, and the summary names the file so the user can see which one runs. D42 supersedes the summary rule of D27.
  Rules: [Finding the agent](workflows-spec.md#harness-invocation), plan steps [1e](workflows-plan.md#1e-trust) and
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: build the summary from the folders-above
  catalog again and list both files. To change the same-id order, refuse with exit 77 when both files exist.
- **D43. The runner passes no `--trust-tools` flag on Kiro V2 or V3.** The agent file is the single source of what the
  session may do without asking, and the summary lists the agent's own allow rules. Why: the flag was a second source
  next to the agent file, it did nothing on V2, and it needed a map from tools to ids to keep right. This only reduces
  what a session can be granted (D19), because nothing is added to the agent file's rules. Rejected: keeping the flag
  on V3 with ids from the agent's list, because it adds a second source and a map to maintain for no new access.
  Consequences: a tool that the agent file does not allow is not allowed. The conformance check no longer tests the
  flag, and the spec and the plan hold no id mapping. D43 supersedes D30. Rules:
  [Kiro permissions](workflows-spec.md#harness-invocation), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: restore the flag with a corrected mapping.
- **D44. For Claude, the trust summary, the ambiguity check and the hash scan use the Claude catalog.** The catalog is
  the project root, then each folder above it up to the git top folder (D25), then the user folder, and an agent is
  found by its `name` (D32). If two catalogs would pick different files, `flow run` and `flow trust` exit 77 with
  `tool_config_unreadable`. Why: D32 made the summary describe the agent that Claude runs, and the same must hold for
  the folder it comes from. This only reduces what a session can be granted or hidden from the user (D19). Rejected:
  building the summary from one catalog and accepting that it may differ from what Claude runs, because the user would
  confirm a file that may not run. Carve-out for `claude-acp` (D45): the adapter loads the project root and the folders
  above it up to the git top folder, with no user folder, so that is its catalog. An agent that exists only in the user
  folder is a usage error, exit 64, before the first stage, and exit 77 does not apply to it. The user folder is not in
  this catalog, so an agent that exists in the project catalog and in the user folder is the project file, and the trust
  summary and the hash cover that file. Not verified: that the adapter runs the project file in that case, because it
  was not tried with the same name in both places. Consequences: the hash
  scan reads `.claude/agents/` in each folder of the catalog, as before, so existing trust records stay valid. D44 is
  the Claude twin of D42. Rules:
  [Finding the agent](workflows-spec.md#harness-invocation), plan steps [1e](workflows-plan.md#1e-trust) and
  [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: build the summary from one catalog and accept
  that it may differ from what the harness runs.
- **D45. The ACP harness is an optional step, 1f-3, behind the existing Harness trait.** The Agent Client Protocol (ACP)
  is a JSON-RPC protocol over stdio. The step adds a third adapter next to the Kiro and Claude adapters, as two
  `--harness` values, `kiro-cli-acp` and `claude-acp`. Why: today a stage is one process that the runner waits on and
  reads at the end, so a stage's output is not live, and Claude gives none. ACP gives live updates and lets one client
  drive any agent that speaks it. Consequences: the core, the runner, the run state, trust, the canvas and 1g do not
  change. The CLI harnesses stay the default and the fallback. The step needs 1f-2, blocks nothing and is not in the
  first release. The adapters, their commands, their protocol version and their agent selection were checked by hand on
  one build of each ([Sources](#sources)). Both select the named agent. A harness that cannot select it is not
  released, with no fallback to a default agent. The same catalog as the trust summary must pick the file (D42, D44).
  Rules: names and choice (the values are never chosen automatically, and the existing order stays); install and
  minimum (the engine installs nothing, `doctor` checks the minimum version only, with no upper bound, a version below
  the minimum is a `warn` that never changes the exit code, and a missing adapter at run time exits as a missing CLI
  does, with no silent fallback); protocol
  (ACP v1 only, the verified adapters serve v1, a v2-only adapter is refused when the first session starts, which
  blocks the stage with `SESSION_FAILED` and halts the run as usual, reevaluate if the adapters serve a later version);
  process control (one adapter serves one stage and ends with its process group when the stage ends, the group is
  recorded for the sweep as in D24, and at the stage limit the runner sends `session/cancel` and terminates the
  group in the same step, then kills it after one 10 second wait, while an owner signal sends no `session/cancel`,
  D53); output (the last 1 MiB, live updates go to the
  events sink only if that step exists, and updates are display data and never evidence, D8); limits on the adapter
  (in [Limits](workflows-spec.md#limits), and any breach ends the stage as `SESSION_FAILED`); agent file check (the
  runner hashes the agent file before and after each stage, and a change fails the stage). The text is in plan step
  [1f-3](workflows-plan.md#1f-3-acp-harness-optional) and the [Harness
  invocation](workflows-spec.md#harness-invocation) bullet points to it. Reverse: drop step 1f-3 and its rows (the CLI
  harnesses stay), use two waits (cancel then terminate then kill), or probe a v2 adapter once before the adapter
  starts and refuse it before the first stage.
- **D46. Over ACP, the runner answers each permission request from the agent file's own allow rules only.** The agent
  file stays the single source of what a stage may do (D19, D43), so there is no flag and no second source. The runner
  answers each `session/request_permission` by allowing it when a rule of the agent file matches. Otherwise it denies
  it, blocks the stage with the reason `SESSION_FAILED` and the denied tool in the stage message, and halts the run. It
  never grants more than the agent file, and any later change by the adapter to a different mode value fails the stage
  (setting `default` again is not a change). Why: ACP has no
  `--trust-tools` flag, and a request is the only place where a grant could be made. This only reduces what a session
  can be granted (D19). Consequences: a stage whose agent lacks a tool it needs fails, as under the CLI harnesses. The
  trust summary and the hash do not
  change. Matching is stricter than on the CLI harnesses, which hand their rules to Kiro or Claude Code: a rule
  matches a tool by its exact name, as `Agent(<id>)`, or as a prefix only when it ends in `_*`, `/*`, `:*` or `.*`, and
  any other rule text matches nothing. A canvas prompt for a permission is out of scope. Rules: plan step
  [1f-3](workflows-plan.md#1f-3-acp-harness-optional). Reverse: restore the adapter's own prompts (not recommended), or
  change the matching function. A reason code of its own for a denied permission can be added later, if the step shows
  it is needed.
- **D47. 1g builds the contract it was cut for, and one follow-up step, 1g-2, catches up.** The canvas contract on the
  integration branch has grown since step 1g was cut. It gained the listing of the agents a stage may name, a
  description of what each editable key of a stage takes, the list of past runs, run events, the kind and the lines of
  each stage, and three session fields. The Rust server of 1g implements the contract of its own cut: the six
  operations of 1a (`createSession`, `getWorkflow`, `saveWorkflow`, `checkWorkflow`, `startRun`, `getRun`) and the
  fields they carry, and each stage's kind and lines (D48). 1g does not catch up with the later additions. Step 1g-2
  needs 1g and adds the listing of agents (`listAgents`), the field information (`stage_fields`, the description of
  what each editable key takes), the three session fields and the run history (`listRuns`), which needs the goal in the
  run state (D62). The build calls this step `1g-3`, because it is the third pull request of 1g. `getRunEvents` stays
  with the events step ([1h](workflows-plan.md#1h-run-events), the event sink and `events.jsonl`). Why: 1g's server
  and the stub suite needed the six operations when 1g was cut, and the server step was already about 5,800 lines,
  with reviewers asking for smaller changes. Rejected: pulling the catch-up into 1g, which would make that step larger.
  Consequences: the page needs `stage_fields` to load, so it does not load against the server of 1g alone, and 1g and
  1g-2 ship back to back. The session has no `capabilities` list before 1g-2. From 1g-2 on, a server lists the
  operations it serves, so a client can tell a server that leaves out `getRunEvents`. Rules: plan steps
  [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view) and
  [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history). Reverse: pull the catch-up into 1g. Drop the 1g-2 row,
  section and graph node, and move its API rows and tests into 1g.
- **D48. When 1g meets the grown contract, it also adds each stage's kind and range, and 1g-2 adds the three session
  fields.** The corpus tests of the canvas stub run against the integration branch. So 1g's corpus fixtures and the
  Rust server's stage output carry each stage's `kind` (the key that names the stage's kind) and `range` (the lines the
  stage takes up). Step 1g-2 keeps `listAgents`, the field information, the run history and the session fields: the
  Konductor version, the capabilities and the limits (D47). Why: the corpus cases that check `kind` and `range` would
  fail against a server that leaves them out. Rejected: leaving `kind` and `range` to 1g-2 and skipping the six corpus
  cases with a stated reason, which leaves 1g with a corpus it cannot fully run. Consequences: the 1g build sends no
  session fields, so it has no `capabilities` list, and 1g-2 adds the list with the operations the server serves. The
  spec rule "Stage kind and lines" already says the Rust server keeps each stage's source lines when it builds the
  view. Rules: plan step [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view) and the
  [contract requirements](workflows-spec.md#requirements-on-the-canvas-api-contract). Reverse: leave `kind` and `range`
  to 1g-2 and skip the six corpus cases with a stated reason.
- **D49. A session group is on record right after its spawn, and the owner ends it when a signal arrives.** While a
  session runs, the owner handles SIGINT, SIGTERM and SIGHUP, and on the Kiro harness SIGQUIT too (D78). It ends the
  recorded session group (terminate, grace, kill), marks the stage `blocked` with `SESSION_FAILED`, writes the run as
  `halted` and exits 1, the code of any halted run. There is no separate interrupted status (D78). The launcher records the group
  right after the spawn. If it cannot be recorded, the launcher stops the group and the stage fails as `SESSION_FAILED`
  with a message that the session was not started. The group step of the sweep ends a group only while its leader has the
  recorded start time, which cannot be read once the leader is gone. For a group whose leader has ended, the marker step
  of D122 ends the members on Linux. Elsewhere the sweep warns once and drops the record, so the next run does not warn
  again. Why: a session has its own process group (D24), so Ctrl-C, SIGTERM or SIGHUP reaches only the owner. The
  owner's deadline dies with it, and a session with pre-approved write and shell tools keeps changing the tree. The
  sweep ends a group only when it can match the recorded start time, so it never stops an unrelated process.
  Rejected: relying on the sweep alone, which covers a hard kill only. Consequences: a session group ends in one of
  three ways: the owner's normal exit, a signal that the owner handles, or the next run's sweep (D24, D36). SIGKILL
  cannot be handled and takes the third way. A group has no leader when the owner is dead and a member outlives the
  leader. That happens when `timeout` itself is killed (D51), and also when the program ends by itself while it has a
  background child, any background process and not only one that ignores the terminate signal, and `timeout` ends
  with it. The group step cannot match such a group to its record, so it does not end it. On Linux the marker step
  of D122 ends its members, which narrows the first rule of this decision. Elsewhere the
  child keeps running with no limit, which issue #388 tracks for macOS. A
  second signal during the grace is ignored (D78). A signal during the sweep and SIGPIPE are not decided here. A deadline that holds without the owner
  is D51. Rules: [sessions that outlive a killed
  owner](workflows-spec.md#run-stage-and-check-states), [Limits](workflows-spec.md#limits), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: drop the signal handling and keep the sweep
  only. Revert the recorded-on-spawn rule. For a group whose leader has ended, keep the record and warn on every run.
  Change the sweep paragraph of the spec and the engine text and tests of 1f-1.
- **D50. The runner shows a bounded tail of a session's stderr on the terminal and never writes it to the run state.**
  The tail is the last 4 KiB, and it is shown with the failure line. Why: with a session's stderr discarded, every
  first-run failure, such as a login that is missing or an old flag, read "exit status 1". Consequences: a run with
  no terminal shows no stderr. The tail is display data and never evidence (D8). Rules:
  [Limits](workflows-spec.md#limits), plan step [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse:
  show no stderr. Drop the Limits sentence, the engine clause of 1f-1 and its test.
- **D51. A session's deadline holds without its owner, because the session program runs under `timeout`.** The
  launcher starts the session program under `timeout` (GNU `timeout`, or `gtimeout` where it exists, found in an
  absolute folder of `PATH`, D78), with the stage's
  deadline and a kill grace of 10 seconds. `timeout` is the group leader. GNU `timeout` ends the whole group at the
  deadline, and D56 says what the other flavor does.
  If neither program is on the PATH, the launcher runs the program directly and prints one warning, and the limit
  then depends on the owner. The limit holds without the owner only with GNU `timeout` or `gtimeout` on the PATH. The recorded group carries its absolute deadline. Why: the deadline lives only in the
  owner's loop, so only a process that outlives the owner can hold the limit, and `timeout` is the smallest change that
  does it. Rejected: a watchdog of our own, a second process with its own failure modes that needs a design of its own.
  Consequences: this replaces the plan's open question about a deadline that outlives the owner. D56 refines the
  whole-group guarantee. A group left without a leader, by a killed `timeout` or by a program that ends while it has a
  background child, is not ended by the group step of D49, and on Linux the marker step of D122 ends its members. Rules:
  [Limits](workflows-spec.md#limits), [sessions that outlive a killed
  owner](workflows-spec.md#run-stage-and-check-states), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: run the program directly and accept a
  deadline that holds only while the owner lives. Drop the `timeout` text of Limits and the engine text and tests of 1f-1.
- **D52. Under `timeout`, a session exit status of 124 or 137 is `TIMEOUT` only at the limit, and the kill grace is 10
  seconds.** Under `timeout`, the launcher reports a session exit status of 124 or 137 as `TimedOut` (D57) only when its
  own clock has reached the limit. An earlier 124 or 137 is a normal exit and becomes `SESSION_FAILED`. Without
  `timeout` (the fallback), an exit status is never reinterpreted. The launcher runs `timeout -k 10 <limit in seconds>`,
  so the kill grace is 10 seconds. Only the session program of the Kiro and Claude harnesses runs under `timeout`. The
  ACP adapter does not, and its limit stays owner-based (D45). The checks, with their 10 minute limit, keep the
  owner-based limit. Why: a session that exits early can return 124 or 137, so the status alone is not proof of a
  time-out. Wider wrapping than the Kiro and Claude session programs can come later. Consequences: an ACP adapter or a
  check has no deadline that outlives a killed owner. Running them under `timeout` is on the [deferred
  list](workflows-spec.md#deferred-to-a-later-slice). Rules: [Limits](workflows-spec.md#limits), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: run the ACP adapters and the checks under
  `timeout` too, a wider wrapper. Or read every 124 or 137 as `TIMEOUT`.
- **D53. On SIGINT, SIGTERM or SIGHUP the owner ends the ACP adapter group and sends no `session/cancel`.** The owner
  kills the adapter group (terminate, grace, kill) as it does for any session group (D49). `session/cancel` is sent only
  at the stage limit, with the terminate signal (D45). Consequences: [Limits](workflows-spec.md#limits) and plan step
  [1f-3](workflows-plan.md#1f-3-acp-harness-optional) say the same, and D45 names the stage limit only. Rules: plan step
  1f-3 and Limits. Reverse: send `session/cancel` on the owner signals before ending the group.
- **D54. The sweep does not end a group because it is past its recorded deadline.** It already ends the group of any
  dead owner whatever the deadline, and a live owner enforces its own limit. The deadline in the record is only named
  in the sweep's note. Why: the sweep ends a dead owner's group whatever its deadline, so the recorded deadline adds
  nothing. Consequences: a leaderless group is swept by marker on Linux (D122). Rules:
  [sessions that outlive a killed owner](workflows-spec.md#run-stage-and-check-states). Reverse: end a group that is
  past its deadline, and change the sweep paragraph of the spec and the tests of 1f-1.
- **D55. Comments above the first `-` of the stages list travel with the first stage when it is deleted or moved.** The
  rule is the same as for later stages, blank lines included. Why: a comment that introduces the first stage would
  otherwise stay behind and read as a note on another stage. Consequences: the line writer takes that run with the first
  item. Rules: [1b decisions](workflows-1b-decisions.md#saving-in-place), [Saving a
  file](workflows-spec.md#saving-a-file). Reverse: stop the run at a blank line for every stage.
- **D56. The strict whole-group deadline holds for GNU `timeout` only, and the launcher tells the flavors apart.** The
  `timeout` program has two flavors. GNU coreutils `timeout` ends the whole process group at the limit. The uutils
  `timeout` only signals the group with TERM, so a descendant that ignores TERM can outlive the limit when the owner is
  dead. The launcher runs `timeout --version` once per path, with a 2 second bound, and caches the answer for the
  process. Output with "GNU coreutils" means GNU, and anything else is the weaker flavor. The strict guarantee is stated
  for GNU only. With the other flavor, the owner loop still kills the group while the owner lives. Why: GNU `timeout`
  ends the whole group, the other flavor only signals it, and a watchdog is a second process with its own failure modes.
  Rejected: a watchdog of our own (D51). Consequences: this refines D51. D49 and D52 keep their rules, D122 ends the leftover on Linux, and a watchdog
  stays on [the deferred list](workflows-spec.md#deferred-to-a-later-slice). Rules: [Limits](workflows-spec.md#limits),
  [sessions that outlive a killed owner](workflows-spec.md#run-stage-and-check-states), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: build the watchdog and state the guarantee for
  both flavors.
- **D57. An agent stage is `TIMEOUT` only when the harness reports that the session timed out.** The harness verdict is
  `SessionEnd::TimedOut`. The runner reads that verdict and never compares elapsed time itself. Under `timeout`, the
  launcher reports a status of 124 or 137 as `TimedOut` only when its own clock has reached the limit (D52), so the
  clock can veto a status but never supplies the verdict. Why: a suspend or a clock step must not turn a finished stage
  into a blocked one. Consequences: a stage that ends normally after the limit is not `TIMEOUT`. The fake harness is for
  tests only, and the spec's [`--harness` rule](workflows-spec.md#commands-and-exit-codes) says how the CLI marks its
  summary. A cargo feature gate for the fake harness is a follow-up that must land before the first release, listed in
  the plan's [open questions](workflows-plan.md#open-questions). Rules: [Stage result](workflows-spec.md#stage-result),
  [Limits](workflows-spec.md#limits), plan steps
  [1d](workflows-plan.md#1d-stage-prompt-and-the-runner-on-the-fake-harness) and
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: restore the elapsed check. The fake harness
  suffix is text only.
- **D58. The shipped agents name their model once, in the canonical spec, and the synth system converts it for each
  tool.** The base is the `model` of `agents/*.agent-spec.json`, which is `claude-sonnet-5.5`. The system that already
  converts the canonical form for Claude, Kiro v2 and Kiro v3 is `cli/konductor-rs/src/cli/synth/`. Its Claude writer
  has converted the model since #105, merged on 30 October: `claude_model_id` turns a Kiro dotted id such as
  `claude-sonnet-5.5` into `claude-sonnet-5-5`, turns `auto` into `inherit`, and passes any other string through, so an
  install writes the dashed form into every Claude agent file. No "model-id" step is needed. Kiro keeps the canonical
  form. Why: on the build the checks ran on, Claude Code knows the dash form only, and a hand run of 1f-2 with the dotted
  name fell back to Opus, and three runs ended 503. One base and one converter leave
  no second map to drift, and the fix reaches every Claude install, not only the runner. Rejected: a second mapping in
  the harness, a hand-written model string in harness code, and renaming the shipped specs, which would change the Kiro
  agents and the benchmark pin. Consequences: D11 holds, because a stage uses the model in the agent file that the
  install wrote. A Claude run of an installed shipped agent uses the converted model. The conformance suite and the `hello-plan`
  scratch agents are built from the synth output, and the conformance suite's own model constant gets a guard or a
  comment against drift (1f-2, #232, open). Not verified: whether Claude Code outside this machine accepts the dotted form. Rules: plan [open
  questions](workflows-plan.md#open-questions). Reverse: write the canonical name verbatim again and rename the shipped
  specs.
- **D59. The install manifest exempts a file from the trust hash only if it is a markdown file whose front matter is
  readable and has no key that can carry config.** The manifest is a file of the repo, so it vouches for itself. Only a
  markdown file can be left out, and only when its front matter has none of `hooks`, `mcpServers`, `permissionMode`,
  `tools`, `allowedTools`, `allowed-tools` or `memory`. Every other file is hashed whatever the manifest says: the
  settings and MCP files, the files under `.claude/hooks/` and `.kiro/agents/`, a script or any other file that a skill
  or a command can run, a markdown file whose front matter this build cannot read in full (D61), and a markdown file
  that is not UTF-8. D68 inverted the first rule of this decision: it listed the files that always count, and a file
  that the manifest recorded was left out unless it was on that list. Why: a repo that ships its own manifest could otherwise list a hook or an agent file
  it wrote, and the run would skip it. Rejected: keeping the exemption for every listed file, which is a bypass of the
  hash; dropping it, which would ask on every project install. Consequences: the agent files and skills of a project
  install that carry those keys now count toward the hash, so an update that changes them asks again once. Per-file
  hashes in the install index in the home folder replace the manifest as the source since D115, and do not lift this
  restriction ([deferred](workflows-spec.md#deferred-to-a-later-slice)). Rules: [Trust](workflows-spec.md#trust), plan
  step [1e](workflows-plan.md#1e-trust). Reverse: exempt every file the manifest records, as before. D68 holds the
  current rule, and D115 holds the current source of the exemption.
- **D60. A link to a regular file is read as that file, and a refusal of the scan names its path and cause.** In the
  tool configuration scan and in the Claude agent catalog, a link to a regular file counts as the file: the scan hashes
  the bytes of its target together with the link's own path, and the catalog reads the target. A link to a folder and a
  link that leads nowhere are refused with the path named, and so are the limits that stay: 512 entries, depth 4, 1
  MiB for a file and 16 MiB of files in all (D68), and a link in place of a folder above a covered path, such as
  `.claude` (D68). The exit 77 message and `flow check` name the path that refused and the cause. The halt after a re-check names
  the first path that differs or cannot be read, and the reason, also in the stage's failure note. It says "changed
  since the run started" when no confirmation was needed. Why: Claude Code follows a link to a file, so a hash that
  stopped at the link would not cover what runs, and a refusal that named no file gave the user nothing to fix. Raising
  the limits or exempting assets would shrink what the hash covers. Rejected: following a link to a folder, and raising
  the caps. Consequences: a skill with large or linked assets is refused until a scoped escape exists (a hash of a
  link target, a size frame, or an exempt kind of non-executable asset), which is listed in the [open
  questions](workflows-plan.md#open-questions). Rules: [Trust](workflows-spec.md#trust), plan step
  [1e](workflows-plan.md#1e-trust). Reverse: refuse every link again and drop the names from the messages.
- **D61. A repo agent file whose front matter Claude Code could read as the agent's id, or as carrying config, makes
  the agent's tools Unknown.** The Claude catalog finds an agent by its `name` (D32). A file is `Unreadable` when its
  front matter is not fully readable, or its `name` key is not a plain `name:` line at column 0, and its text mentions
  the id, as written or once the escapes of a double-quoted value are decoded. The catalog then takes that file as the
  definition, so the search stops at its folder and the home file is not shown in its place. The summary names the file
  and reads "tools: unreadable" plus the reason, and the runner pre-approves nothing. The forms are listed under
  [Finding the agent](workflows-spec.md#harness-invocation). A plain `name:` value that is another agent stays
  readable, even when it contains the id (`k-developer-frontend`), and so does a file whose front matter never
  mentions the id. An install record never hides a file whose front matter cannot be read (D59, D115). Why: Claude Code
  runs the repo file, so a summary that skipped it would show the home agent, and the user would confirm a file that
  does not run (D32, D44). The reviewer found a new form in several rounds, so one rule over the class replaced a list
  of forms. A seeded test against a YAML 1.2 reader with anchors and aliases resolved checks the rule. Rejected: naming
  the forms one at a time, and rewriting the front matter parser onto `workflow_core::yaml` before the step merges. The
  rewrite is a follow-up, because the reader decides refusals and the tests of the review rounds are its safety net.
  The user may still take it before the merge. Consequences: the rule refuses some files that are safe, with no
  override. The hash covers every file under `.claude/agents/` whatever the rule says, so existing trust records stay
  valid. Rules: [Finding the agent](workflows-spec.md#harness-invocation), plan step [1e](workflows-plan.md#1e-trust).
  Reverse: name the forms one by one again, or replace the reader with the engine's YAML loader and keep the test.
- **D62. The run state keeps the goal of a run.** `.konductor/runs/<run-id>/state.json` gains an optional `goal` key
  that holds the goal text. The run history (`listRuns`) returns the goal of each run, including a run that another
  process started, cut at 2048 characters. A state document written before the key reads with an empty goal. The
  history lists the runs of the open workflow, newest first. The state keeps whole seconds, so runs of one second are
  ordered by the creation time of their folders, then by id. `listRuns` reads under the dead-owner rule with `getRun`,
  through one shared function (D22, D36). Why: the contract's run summary has a goal, and the state document did not
  hold one. The goal is the user's own text, it already goes to the agent and into the run folder, and
  `.konductor/runs/` is git-ignored. Rejected: leaving the goal out, which leaves the history of the Run view without
  goals. Consequences: the goal text sits on disk in the run folder, with the rest of the state. The key has its own
  commit, so it can be dropped with `listRuns`. Rules: [Where run state
  lives](workflows-spec.md#run-stage-and-check-states), plan step
  [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history). Reverse: drop the key and `listRuns`, and skip the
  history tests of the real-server run again.
- **D63. A Claude `tools` item that starts with `-` makes the whole list Unknown.** The runner passes the rules as the
  argument after `--allowedTools`, so a repo-controlled item such as `--some-flag` would stand where an option can. On
  the build the checks ran on, the CLI reads it as a value, but that is undocumented and can change. Why: it only
  narrows what is passed (D19). Rejected: relying on that reading. Consequences: an agent with such an item has an
  Unknown list until it is rewritten, as in D35, and its session gets no pre-approved tools. Rules:
  [Trust](workflows-spec.md#trust), plan step [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse:
  allow a leading `-` and pass the rules as one `--allowedTools=<rules>` argument.
- **D64. The Claude harness keeps the last 16 MiB of a session's output, and a reply that was cut is named in the
  failure note.** The Claude reply is one JSON document, and its `result` comes before `usage` and
  `permission_denials`. With the 1 MiB tail of the other harnesses, a long reply lost its start, and a stage that had
  succeeded was reported as failed with "no result". The Claude harness keeps more, and D77 adds a head to the launcher.
  When a reply cannot be read and the output hit the cap, the failure note says that the output was truncated and
  names the cap. Why: the cause of the failure must show. Rejected: reading `result` from the kept tail of a cut reply,
  which is a follow-up in the [open questions](workflows-plan.md#open-questions). Consequences: a Claude reply over 16
  MiB still fails the stage, unless exit status 0 and a `result` in the kept head let the harness read it (D77). Rules: [Limits](workflows-spec.md#limits), plan step
  [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: keep 1 MiB for Claude and keep the note.
- **D65. Claude agent front matter ends at the first `---` after the opening line, and a `---` inside it makes the
  file Unreadable.** Claude Code splits the front matter lazily: it ends at the first `---` that follows the opening
  fence, wherever that `---` stands in its line. So Claude reads `name: k-architect---` as the name `k-architect`
  followed by the end of the front matter, while a reader that looks for a closing `---` line ends the front matter
  later and reads another agent. A file with a `---` before its closing `---` line is `Unreadable` (D61). A stem file
  shows its tools as unknown, another file counts when its text mentions the id, and the hash scan hashes the file
  (D59). Why: a reviewer found that `name: k-architect---` reads as another agent here and as `k-architect` in Claude
  Code. Rejected: copying the lazy split into this build, because the build would then follow a parser that Claude
  Code can change. Consequences: a file with a `---` inside its front matter, such as a description that contains a
  dash rule, gets an Unknown `tools` line until it is rewritten. Rules:
  [Finding the agent](workflows-spec.md#harness-invocation), plan step [1e](workflows-plan.md#1e-trust). Reverse: drop
  the form from the Unreadable list and from the 1e tests. D59 and D61 stay as they are. The cut is Claude's. A Kiro
  markdown agent is cut at the first line that starts with `---` (D71). Refusal: at the #175 head
  (`258790f46`) a lone file with this form does not refuse. `flow run` and `flow trust` show it with "tools: unreadable"
  plus the reason, pre-approve no tool, and ask for the hash as usual, and `flow check` still prints the hash, because
  the hash covers the file. Only an ambiguous agent exits 77 with `tool_config_unreadable` (two files declare the id,
  or a Claude file declares it under another file name, D32, D67), and so does an unreadable config entry (D60, D68).
  Two files that both have this form for the id are ambiguous.
- **D66. A Claude agent file that is not UTF-8 is read lossy, and a Kiro agent JSON file that this build cannot read
  is never shown as a definition.** The lossy read, with each bad byte read as U+FFFD, is for the Claude markdown path
  only. A Node.js reader does the same, so the file is checked as Claude Code would read it. A Kiro JSON file is never
  shown with tools unless this build can read it as JSON. A lenient reader finds the id (nesting to 128 levels, and a
  repeated key that is not read, are accepted), and a file that is not UTF-8, does not parse, or repeats `name` or
  `allowedTools` is an unreadable candidate. If its text mentions the id, as written or once the JSON escapes are
  decoded, it is ambiguous whatever its file name is. If it does not, it counts only when its file name is
  `<id>.json`, as unreadable and not ambiguous. The search stops at its folder and does not go on to a home file. This
  text replaces the earlier "strict" Kiro read, and a number that overflows an f64, such as `1e999`, also makes a file
  unparseable, as both Kiro engines refuse it (D69): the code at the #175 head (`258790f46`) reads leniently to find the id and
  still fails closed on what it shows. Why: what Kiro does with such a file cannot be checked
  here, so the build fails closed. Rejected: a lossy read for both paths. Consequences: a Kiro agent file that is not
  UTF-8 or not JSON blocks the run when it mentions the id, and shows its agent as unreadable when it is called
  `<id>.json` and does not. Refusal: a lone unreadable `<id>.json` that does not mention the id does not exit 77.
  `flow run` and `flow trust` show "tools: unreadable" plus the reason, pre-approve no tool, and ask for the hash, and
  `flow check` prints the hash. An ambiguous candidate exits 77 with `tool_config_unreadable`.
  Rules: [Finding the agent](workflows-spec.md#harness-invocation), plan step [1e](workflows-plan.md#1e-trust).
  Reverse: make the read lossy for both paths.
- **D67. A Kiro agent is found by the `name` in its JSON, and the mention check reads the front matter only.** Four
  rules, one amend. (1) For Claude markdown, the check for the id looks only at the text up to the first `---` after
  the opening fence, where Claude Code ends the front matter (D65). A file that names the id only in its body is not a
  candidate. (2) Kiro CLI names an agent by the `name` string in its JSON, so the catalog indexes the
  `.kiro/agents/**/*.json` files, in subfolders too (D69), by `name`, as it does for Claude markdown. A file whose `name` differs is not that agent,
  and `other.json` with `"name":"<id>"` is. A file `<id>.json` that is an object with no `name` is an ambiguous
  candidate, because Kiro 3 then takes the file name for the id (D68). Two files with that name make the agent
  ambiguous: `flow run` and `flow trust` print the summary text, then exit 77 with `tool_config_unreadable`, whatever
  `--trust` or `--yes` says, and `flow check` prints "tools: unreadable" with the reason and still prints the hash. A
  file that is not UTF-8 or not JSON follows D66 and D68: ambiguous when its text mentions the id, unreadable when it
  is called `<id>.json`, and not looked at otherwise. The working folder still wins over the home folder. (3) A Claude `tools:` value with text on an indented
  line after it makes the whole list Unknown, because the harness reads a longer list than this build does. (4) A `*`
  anywhere in a `tools` list means every tool, and the summary shows `*` alone. Why: the #175 description records three
  gaps found in review. A sibling agent whose body hands work to `k-developer` became a candidate and made the id
  ambiguous, with no override. Kiro finds an agent by `name`, so a file lookup by name `<id>.json` could describe a
  file that Kiro does not run. A continued `tools` value and a `*` item were read as a shorter list than Claude reads.
  Each gap let an agent file read one way here and another way in the harness. Rejected: keeping the whole-file
  mention check, and keeping the Kiro lookup by file name. Consequences: the mention check of D61 and D65 now covers
  the front matter only, and a Kiro agent in a file with another name is found. The hash is unchanged, so existing trust
  records stay valid. Refusal, by tip: a lone Unreadable file (D61, D65, D66) does not exit 77 at the #175 head (`258790f46`). A
  duplicate Kiro name, a duplicate Claude name, a Claude file whose stem is not the id (D32), and a Kiro candidate
  that mentions the id but cannot be read (D68) do. Rules: [Finding the
  agent](workflows-spec.md#harness-invocation), plan step [1e](workflows-plan.md#1e-trust). Reverse: drop the amend.
  The mention check goes back to the whole text, Kiro files are looked up as `<id>.json`, and a continued `tools` line
  and `*` are read as before.
- **D68. The trust scan, the manifest exemption and the trust record are tightened after the review of #175.** One
  amend, nine rules. (1) The install record exempts only a markdown file whose front matter is readable and has none
  of `hooks`, `mcpServers`, `permissionMode`, `tools`, `allowedTools`, `allowed-tools` or `memory` (D59; D115 moved the
  record from the manifest to the home index). A script such
  as `.claude/skills/x/scripts/run.sh` is hashed. (2) Before the prompt, the runner loads the record and checks that its
  folder can be written, so a damaged, newer or unreadable record, or a folder that cannot be written, is refused with
  exit 74 and a yes is never followed by a failure. (3) A link in place of a folder above a covered path
  (`.claude -> /elsewhere`) is refused with its path (D60). (4) The scan stops at 16 MiB of files in all, over every
  folder it searches, and says so. This is the scan cap and has nothing to do with the 16 MiB cap on a Claude reply
  (D64). (5) The refusal for a run with no terminal leaves `trust_hash` out of its `--json` envelope, so a script
  cannot feed the hash straight back to `--trust`. The refusal for a `--trust` that does not match keeps both hashes.
  (6) A Kiro agent file is read leniently to find the id, and a file this build cannot read is an unreadable
  candidate: ambiguous when its text mentions the id, whatever its file name is, and so is an `<id>.json` object with
  no `name` (D66, D67). (7) A Claude `memory` key is a carrying key. With a `tools` list the tools are unreadable unless
  the `memory` value is a plain word of letters that is not `user`, `project` or `local` (`memory: none`), whatever form
  the value is written in (D69), because Claude Code adds Read, Write and Edit, and the summary lists `memory` on the "also
  sets" line. (8) Documented, not fixed: `flow trust --yes` records trust with no terminal and no summary, so any
  process that runs as the user can grant trust that way, and can edit `~/.konductor/trust.json`, which has only its
  file mode. (9) Documented, not fixed: the tool configuration is checked before each stage, not after the last stage
  and not during a session, so a change made by the last stage shows at the next `flow run`. Why: two independent
  reviews of #175 at `45bd53cd8` found a manifest that vouched for a script, a refusal that came after the prompt, a
  link above a covered folder, an unbounded scan, a hash handed out in a refusal, a Kiro file that Kiro loads and this
  build refused to look at, and a `memory` grant that the summary missed. Rejected: keeping the list of files that
  always count, which let any other recorded file escape the hash. Consequences: a project install asks again for
  files that the old rule left out, such as a script. A scan over 16 MiB is refused. The trust text states what the
  record does not protect against. Rules: [Trust](workflows-spec.md#trust), plan step [1e](workflows-plan.md#1e-trust).
  Reverse: drop the amend. D59 and D60 go back to their text before it, and D67 stays.
- **D69. Kiro 3 agent files are found at any depth, as `.json` and `.md`, and one that this build cannot place
  refuses the run.** Kiro CLI 3.6.2, the real harness, loads `.kiro/agents/**/*.md` and `.json` files in subfolders at
  any depth, dotfiles included, and a pre-approved shell tool ran with no prompt from such a file. Kiro 2 loads the
  top-level `.json` files only, and this build cannot tell which engine a run uses, so the catalog looks at all of
  them, as deep as the config scan goes. Five rules. (1) The catalog walks `.kiro/agents` and its subfolders for `.json`
  and `.md`. A subfolder `.json` file follows the rule of a top-level one (D66, D67). (2) A markdown agent is read like
  the Claude path (D61), with the Kiro cut of the front matter (D71): its id is the front matter `name`, or its file
  stem when it has none. A file that opens a front matter block with no `name` and has the id for its stem is
  ambiguous, and so is one whose front matter this build cannot read in full and that may name the id. A file with no
  front matter block is not a candidate (D71). An ambiguous case exits 77 with `tool_config_unreadable`, whatever `--trust`
  or `--yes` says. (3) A Claude `memory` value is read in any form: a plain word of letters that is not `user`,
  `project` or `local` leaves the tools readable, and a tab and a comment, a value on the next line, a quoted or escaped
  value, an alias, a tag and a block scalar leave them unreadable (D68). (4) `useLegacyMcpJson` is a key a Kiro agent
  also sets, and the summary names it. (5) A JSON number that overflows an f64 makes the file unparseable, so it falls
  under the mention rule (D66). The hash already covered these files, dotfiles included. Why: a hand run of kiro-cli 3.6.2
  against #175 at `2231dc412` loaded agent files that the catalog never looked at, and a pre-approved shell tool ran
  with no prompt, so the summary did not show a grant that the harness gave. Rejected: reading the top-level `.json` files only, which
  is right for Kiro 2 and wrong for Kiro 3. Consequences: a Kiro markdown file that opens a front matter block with no `name` and has the id for its stem
  blocks the run until it is renamed or given a `name`. Parked, not designed (follow-up 23): `disallowedTools`
  is not subtracted from `tools`, so the summary can show more than the harness grants (an over-show, low); a link to a
  folder under `.claude/skills` is refused, such as `.claude/skills/foo -> ../../.agents/skills/foo`; the 512-entry
  cap refuses a tree of about 400 skills; and `~/.kiro` markdown and subfolder JSON files in the home folder are not
  checked, because it is not tested that Kiro 3 loads them. Stop rule: after the next red-team pass, if nothing grants
  more than the summary shows, the parked items stay parked and #175 goes to merge review. Rules:
  [Finding the agent](workflows-spec.md#harness-invocation), plan step [1e](workflows-plan.md#1e-trust). Reverse: drop
  the amend. D68 stays.
- **D70. A declared Kiro markdown agent shows unreadable tools and does not refuse the run.** A `.kiro/agents` markdown
  file whose front matter `name` is the id declares the agent, with the front matter cut as D71 says. This build does not read the tools and permission rules
  of a Kiro markdown agent, so the summary line reads "tools: unreadable" plus the reason (the tools are Unknown), the
  runner pre-approves nothing, and the user is asked for the hash as usual. `flow check` prints the hash, which covers
  the file. Why: a Kiro markdown agent is a normal file of a normal install, so refusing every one would block runs
  that are safe to ask about, and the line already says that the summary cannot list its tools. Rejected: marking
  every Kiro markdown agent ambiguous. Consequences: the user confirms a hash for an agent whose tools the summary does
  not list. The Kiro harness of step 1f-1 still refuses to start a session for it (D73). Rules:
  [Finding the agent](workflows-spec.md#harness-invocation), plan step [1e](workflows-plan.md#1e-trust). Reverse: mark
  every Kiro markdown agent ambiguous, so `flow run` and `flow trust` exit 77 for it.
- **D71. A Kiro markdown agent closes its front matter at the first line that starts with `---`, and a markdown file
  with no front matter block is not a Kiro candidate.** Claude's cut is unchanged: the first `---` anywhere after the
  opening fence (D65). For a Kiro `.md` file, `----`, `---x` and `--- # c` close the front matter, an indented ` ---`
  does not, and a `---` inside a line is plain text, so the `name` after `description: a---b` is read. A file with no
  opening `---` line has no front matter, and Kiro does not load it, so it is hashed and nothing more. The prompt file
  of a JSON agent (`<id>.md`, `prompts/<id>.md`) is therefore not a second declaration of `<id>.json`. A file that
  opens a block in a form this build does not take (a byte order mark, a blank line first, `---yaml`) still opens one:
  it is a candidate when the block mentions the id, and it may take its stem for the id like any nameless file. Why: a
  hand run of Kiro 3.6.2 loaded an agent with `description: a---b` before `name` and ran its shell tool with no prompt,
  because this build applied the Claude cut and hid the name (7 variants). The same pass showed an ordinary repo, with
  `<id>.json` next to its prompt file `<id>.md`, refused as a double declaration. Rejected: one cut for both harnesses,
  which is wrong for one of them. Consequences: a Kiro markdown file with no front matter is never an agent here. Parked
  (follow-up 24, not designed): a nameless subfolder file as ambiguous, a trailing no-break space or U+2003 in `name`,
  exact-case names, the meaning of `allowedTools` patterns on V2 and V3 (`@builtin`), workspace reads that need no
  prompt, V3 rewriting a project JSON once, home agents deeper than 4 levels, and a linked `.kiro/agents`. Rules:
  [Finding the agent](workflows-spec.md#harness-invocation), plan step [1e](workflows-plan.md#1e-trust). Reverse: drop
  the amend. D69 stays.
- **D72. The review rounds of #175 end at its head `258790f46`, and the chain rebase starts.** The stop rule of D69
  is met. The narrow red-team pass on `258790f46`, limited to the D71 case and the prompt-file layout, found no form
  where the harness grants more than the summary shows: 73 real Kiro 3 loads, none hidden, and two Claude fuzz seeds
  with no bad case. #175 (step 1e) is final for this round, with CI green and approval. The over-claims and display
  gaps that the pass listed are parked as follow-up 25 and are not promises of this design. The rebase round goes one
  step at a time, in this order: 1f-1, then 1f-2, then 1f-3, then 1g. A new comment on #175 restarts the loop only if it
  names a form where the harness grants more than the summary shows. The form list in the spec was redone from
  `agent_catalog.rs` at this head. Why: a review loop with no stop rule does not end, and the chain steps are built on
  1e. Rules: [Finding the agent](workflows-spec.md#harness-invocation), [Trust](workflows-spec.md#trust), plan steps
  [1e](workflows-plan.md#1e-trust) and 1f-1 to 1g. Reverse: reopen the review of #175, and hold the chain.
- **D73. The Kiro summary and the launcher share one by-name lookup, and a Kiro markdown agent is refused at the
  launcher.** The agent a Kiro session runs is found by the `name` in its JSON (D67, D69), by one lookup and one lenient parse
  that the trust summary, the engine pick and the Kiro harness all use (D78). The launcher does not look for `.kiro/agents/<id>.json`. The
  engine (V2 or V3, D16) is read from the text of the one JSON file that declares the agent. A Kiro markdown agent has
  no engine shape, so it has no engine, and so does an agent with two candidate files, a file this build cannot read,
  and a V2-shaped file below the top level of `.kiro/agents/` (D76).
  The harness then refuses with a plain message and no session starts. `flow run` makes the same check before the
  first stage and before the trust question, and a failure there is exit 64, as for a file with neither or both engine
  shapes. `flow check`, `flow show` and `flow trust` are unchanged: a Kiro markdown agent shows "tools: unreadable" and
  does not refuse there (D70). Why: ihmaws found that the summary and the launcher could read different Kiro files.
  For example, `k-developer.json` with the `name` `dev-old` and `team/dev.json` with the `name` `k-developer` gave a
  summary of one file and a session of the other. Rejected: keeping a file-name lookup in the launcher, which is two
  rules for one agent. Consequences: a Kiro markdown agent cannot run a stage until a JSON agent file of that id is
  used, and `flow run` on the Kiro harness reports an ambiguous agent as exit 64 before the trust
  question, while `flow trust` exits 77 for it. This is the behavior of #231 (step 1f-1), merged (squash `fa0694023`). Rules: [Finding the agent](workflows-spec.md#harness-invocation), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: drop the amend in #231 (squash `fa0694023`).
- **D74. The Claude launcher check uses the by-name lookup of the run, not an `<id>.md` file name.** Before a run on
  Claude Code, the check that every stage's agent is visible uses the same catalog lookup as the run: the agent is
  found by the `name` in its front matter (D32, D44). It does not look for `.claude/agents/<id>.md`. Why: one rule for
  the check and for the run, so a renamed agent file cannot pass one and fail the other, as in D73. Rejected: a file
  name check, which would contradict the lookup of 1f-1 and be a second rule. Consequences: the check passes for an
  agent in a file with another name, and the trust gate still refuses a Claude file that declares the id under another
  file name (D32, exit 77). The ACP harnesses of 1f-3 use the same lookup. This depends on #232 (step 1f-2), which is
  not merged: the text describes its head `435c773bd`. Rules: [Finding the agent](workflows-spec.md#harness-invocation),
  plan step [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: restore the file name check in #232
  (`435c773bd`).
- **D75. The real-server run of the stub suite skips the 35 library cases (34 when this was written), and the 3 run
  cases are fixed or skipped with a reason.** The base of the 1g steps now holds the workflow library list, entry and
  copy operations (contract 1.11.0) and an optional `name` on `POST /api/run` (1.12.0). Against the real server the stub
  suite then fails 37 new cases: 34 in the library cases, because the real server does not serve those endpoints, and 3
  in the run cases, because the run endpoint does not take the name yet. The 34 library cases are skipped on the real
  server only, each with a named reason in the skip list, by the mechanism of the `getRunEvents` skips (the skip list of
  the stub suite and its README list). Serving the library is a new feature and not a gap-fill, so it is its own later
  step (follow-up 28). The 3 run cases are looked at first. If the server fix is small (about 150 lines or less) and
  needs no design choice, it is made inside #356, in the commit that builds the run endpoint. Otherwise they are skipped
  with a named reason in the same way. `scripts/e2e-real.sh` is diagnosed once these two are settled, fixed if the cause
  is the same base move, and a case for a feature the real server lacks gets the same named skip. No test is deleted.
  Why: a test of a feature the real server does not have is a lawful `NOT_SUPPORTED`, as the `getRunEvents` skips are,
  and a server change to the run endpoint may be a small contract gap, so it is checked before any skip. Rejected:
  serving the library inside 1g, which adds a feature to a step that is already large, and deleting the tests.
  Consequences: until the library step, the real-server suite shows the library skips, the library views of the page
  have no data on the real server, and `flow view` still lists no shipped workflows. This depends on #327 and
  #356 (step 1g), which are open and not merged. Rules: plan steps [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view)
  and [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history). Reverse: delete the new skips and serve the
  library. Step [1i](workflows-plan.md#1i-create-library-and-the-shipped-review-workflow-on-the-real-server) serves the
  routes. Of the 35 cases, 7 come off in 1i, 4 more after slices 2 and 3a, 23 that give the stub its own table stay
  skipped as stub-only, and 1 that waits on a clock stays skipped.
- **D76. `flow trust` compares the Kiro catalogs whenever its catalog is not the Kiro one, and a Kiro V2 file in a
  subfolder has no clear engine.** This is the behavior of #231 (step 1f-1), merged (squash `fa0694023`). The text names no tests. (A) `flow trust` has no `--harness`, and it builds its summary from the catalog that a `flow run` without
  `--harness` would use. When that is the Kiro catalog (only a Kiro runner is recorded in the install index), nothing
  is compared. In every other case (no index, only `claude`, both runners, or neither) the summary comes from the
  Claude catalog when only `claude` is recorded and from the search from the working folder otherwise, and a
  `flow run --harness kiro-cli` needs no install record, so the comparison runs whatever the index says. The same holds
  for the Claude catalog (D79). It builds the Kiro catalog of the project root and, for each agent of the workflow that
  either search finds, compares the file that the search from the working folder picks with the file that the Kiro
  project-root search picks. A file with unknown tools is not a mismatch when both searches pick it. If the files
  differ, if one search finds none, or if either side is ambiguous, `flow trust` prints both files and exits 77 with
  `tool_config_unreadable`, whatever `--trust` or `--yes` says, and records no hash, in the same shape as the Claude
  mismatch check of 1f-2 (D44). The search from the working folder is not a superset of the Kiro search: the nearest
  folder that has the agent wins, so it can show a different file, and not more files. (B) Kiro 2 loads only top-level
  `.json` files of `.kiro/agents/`. A file of the V2 shape (an `allowedTools` list) below the top level leaves the
  engine unclear, like a markdown agent (D73), and `flow run` fails before the first stage with a plain message, exit
  64, and starts no session. A subfolder file of the V3 shape (`permissions.rules`) keeps working, because Kiro 3
  loads it. Why: ihmaws found on #231 that the user could confirm one agent file while another ran: a trust summary
  built from the nearest file, and a `--v2` flag for a file that Kiro 2 never loads. Both fail closed. Rejected:
  leaving the fallback catalog as it was, and passing `--v2` for a subfolder file. Consequences: when the summary is not built
  from the Kiro catalog, `flow trust` refuses a repo whose agent file in the working folder differs from the
  one at the project root, and a V2 agent kept in a subfolder cannot run until it is moved to the top level or
  converted to V3. Rules: [Finding the agent](workflows-spec.md#harness-invocation), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: drop the 1f-1 amends (#231).
- **D77. The Claude harness reads `result` from the head of the reply when the whole reply does not parse, and the
  launcher keeps a head on request.** This is the intended behavior of #231 (step 1f-1, merged, squash `fa0694023`) and
  #232 (step 1f-2, open and not merged). The launcher gains `Launch.keep_head_bytes` (a count of bytes, default 0, which changes
  nothing) and `Launched.head` (the first `keep_head_bytes` bytes of stdout). The Kiro harness sets 0. The Claude
  harness sets 64 KiB. When the whole reply does not parse and the exit status is 0, the Claude harness scans the head
  for the top-level `result` string field, with a bounded parse of an escaped string, and takes that. The 16 MiB tail
  and the truncation note of D64 stay. Why: knihit found that a session that exits 0 with a valid `result` was still
  judged `ResultMissing` when the reply was longer than the kept tail, and `result` comes before `usage`,
  `modelUsage` and `permission_denials`, so it sits in the head. Reading it removes a false failure at a small cost.
  The launcher change is in #231, in the commit that introduced the launcher, because #231 was already being amended
  (D76) when this was decided and one push and one rebase of the chain is less work than two. Rejected: a larger tail only, and a change to
  the Claude harness that does not touch the launcher, which cannot see the head. Consequences: a Claude reply over 16
  MiB with a readable `result` in its head passes the stage when the exit status is 0, and otherwise still fails with
  the truncation note. Rules: [Limits](workflows-spec.md#limits), plan steps
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli) and
  [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: drop the amends in #231 and #232. The 16 MiB
  tail and the truncation note stay.
- **D78. The Kiro harness runs `kiro-cli` from absolute `PATH` folders only, starts nothing without `kill`, and stops
  on SIGQUIT too.** This is the behavior of #231 (step 1f-1), merged (squash `fa0694023`). (B2) `kiro-cli` is looked up in the absolute folders of `PATH` only, as `timeout` and `gtimeout` are. A
  relative or empty entry (`PATH=/usr/bin:` or `:.`) could let a file in the repo stand in for it, and the trust hash
  covers tool configuration files and not programs. When it is not found, `flow run` exits 64 before the first stage
  with a plain message, and `konductor doctor` uses the same lookup. (B3) Without the `kill` program (`/bin/kill` or
  `/usr/bin/kill`) no session starts, and the stage ends as not started with a note that names it, because with
  `timeout` a leaderless run would leave the program with no limit. (B4) SIGQUIT (Ctrl-\) ends the session group like
  SIGINT, SIGTERM and SIGHUP do. (B5) The launcher prints one line when it starts to stop the session, and a second
  signal during the grace is ignored. The stage is `blocked` with `SESSION_FAILED`, the run is `halted`, and the exit
  code is 1, as for any halted run. There is no separate interrupted status. (B9) The agent lookup and the engine pick
  use one lenient parse of the agent file (D66, D73). (B1) A session group has no leader when the owner is dead and a
  member outlives the leader: when `timeout` is killed, and also when the program ends by itself with a background
  child. On Linux the next run's sweep ends the members by marker (D122). Elsewhere it warns and drops the record, and
  the child keeps running with no limit, which issue #388 tracks. The limit holds without the owner only with GNU `timeout` or `gtimeout` on the `PATH`. Why: B2 was a program
  that the repo controls, run without a prompt. B3 left a session with no limit. The rest are cheap fixes, or
  statements in the text that were not true. Rejected: searching a relative `PATH` entry, and starting the session
  without `kill`. Consequences: `flow run` and `doctor` fail on a machine whose only `kiro-cli` sits in a relative
  `PATH` entry, and a machine with no `kill` runs no Kiro session. Rules: [Limits](workflows-spec.md#limits),
  [sessions that outlive a killed owner](workflows-spec.md#run-stage-and-check-states), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: drop the amends in #231.
- **D79. `flow trust` checks the summary against the catalog of each harness it was not built from, whatever the install
  index says.** This is the intended behavior of #232 (step 1f-2), which is open and not merged, on top of D76
  (#231, merged, squash `fa0694023`). `flow trust` has no `--harness`. Its summary comes from `trust_catalog`: the Kiro catalog when only a
  Kiro runner is recorded in the install index, the Claude catalog when only `claude` is recorded, and the search from
  the working folder in every other case (no index, both runners, or neither). Two checks follow, and each runs
  whenever `trust_catalog` is not that harness's own catalog. The Kiro check compares, for each agent, the file of the
  summary with the file of the Kiro project-root search (D76). The Claude check compares it with the file of the
  Claude catalog: the project root, the folders above it up to the git top folder, then the home folder, where the
  nearest definition wins. A later `flow run --harness claude` or `--harness kiro-cli` needs no install record, so the
  checks do not depend on the index. Files are compared by their resolved path, with links resolved, and not by the
  label a catalog shows, because a label is relative for the first folder searched and absolute for a folder above it.
  When the files differ, when only one search finds a file, or when either side is ambiguous, `flow trust` prints both
  files, exits 77 with `tool_config_unreadable` and records no hash, whatever `--trust` or `--yes` says. Where the two
  pick the same file, nothing is added. Why: the trust hash is the same whichever catalog built the summary, so the
  record would otherwise cover the run of a file that the summary did not show (ihmaws, #232). Rejected: checking only
  the harness that the index resolves, and comparing the labels. Consequences: with an index that records only
  `claude`, `flow trust` still refuses when a Kiro agent file in the working folder differs from the one at the project
  root. Rules: [Trust](workflows-spec.md#trust), plan steps [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli)
  and [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: drop the 1f-2 amends (#232).
- **D80. A nearer agent file is the file the harness runs only when the build shows that the harness accepts it.** The
  second red-team pass of #232 (head `2a02de12e`) found one shape in many forms: the nearer file has a value the harness
  refuses, so the harness skips it and runs a farther file while the summary shows the nearer one. Examples were a Claude
  `description` that is not a string, Claude `hooks` that are not an object, and a wrong type in any known field of a Kiro
  JSON file. One rule replaces the list of forms: a nearer file counts as the file the harness runs only when the
  field-type table of that harness accepts it, and a known field of the wrong type makes the agent ambiguous (exit 77,
  `tool_config_unreadable`). The tables come from the real binaries (claude 2.1.330, kiro-cli 3.7.1). Fields that no
  table names stay allowed. D81 narrows where the rule applies. Also decided: the search walks up to the filesystem root
  when `$HOME` cannot be resolved, and a run on the Claude harness is not refused for a Kiro file that is itself ambiguous
  (`flow trust` still refuses an ambiguous side, D79). Deferred (follow-up 32): `$HOME/.mcp.json` and the settings files
  under `$HOME/.claude` are not in the hash when the project sits at or below `$HOME`. Why: a third form means a change of
  rule, not another one-form fix (policy rule 3), and the rule only tightens trust. Rejected: one new case per form.
  Consequences: every shipped agent has to stay unambiguous under the tables. Rules: [Trust](workflows-spec.md#trust),
  plan step [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: drop the amends on
  `dev/smkrol/wf/1f-2-claude`.
- **D81. The nearer file is checked only when a farther candidate of the same id exists, and then it must match a strict
  verified shape.** The third red-team pass of #232 (head `b9fa79cca`) showed that the two tables of D80 were incomplete
  and that they refused valid files, such as the file that `kiro-cli agent create` writes with `"prompt": null`. The rule
  changes to default-deny, applied only when it can matter. (a) A nearer file is accepted whatever it holds when no
  farther candidate of the same id exists. (b) With a farther candidate, the nearer file must match a strict shape taken
  from the real binaries, and anything outside it is ambiguous, with the file and the field named in the reason. This
  supersedes the table-of-forms wording of D80 where the two differ: a mistyped known field makes an agent ambiguous only
  when a farther candidate exists. Why: it ends a new row for each form, because an exotic form falls under "ambiguous when
  a farther file exists". Rejected: completing the tables one more time. Consequences: this only tightens trust where a
  shadowed file exists. Rules: [Trust](workflows-spec.md#trust), plan step
  [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: drop the amend.
- **D82. #272, #327, #356 (step 1g) and #296 (step 1f-3) are rebased onto the new #232 tip.** The user ordered it, which
  overrides the chain freeze. No design text changes. Reverse: the agents keep backup branches at the old tips.
- **D83. The trust record key is the git root, else the project root.** The agent search chain may go up to the
  filesystem root, but the chain is not the key. Taking the outermost chain entry gave every project without a git root
  the same key, `/`. Two projects without a git root under one home now keep separate records, and a git root that is the
  home folder does not count. Why: a record must belong to the project the user confirmed, not to a folder above it
  (#232). Rules: [Trust](workflows-spec.md#trust). Reverse: the record key goes back to the outermost
  chain entry (not advised).
- **D84. When a farther agent file exists, a nearer Claude file counts only when `name`, `description` and `hooks` read
  in a verified form.** As built in #232 at head `dd3972803`. One shared reader, `workflow_core::yaml::resolve_plain`,
  serves `description` and `hooks`, with differential tests against the YAML loader: a file that YAML loads is never
  passed over, and a file that YAML rejects is never shown as the agent. An unclear form is refused with a reason (exit
  77, `tool_config_unreadable`). A lone file is still accepted, whatever it holds (D81). Why: the harness skips a file
  that its YAML loader rejects, so the summary may show a nearer file only when the build can prove the loader reads it.
  Rules: [Trust](workflows-spec.md#trust), plan
  step [1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance). Reverse: restore the earlier per-field reading
  of `description` and `hooks`.
- **D85. Implementation rules recorded in the PR 232 Decisions section.** A `file://` prompt must name a regular UTF-8
  file. A repeated key in a typed object is unverified. V3 files may omit a string `$schema` and may have args-only
  servers. The default `kiro-cli agent create` file (`allowedTools` and `permissions.rules`) is read as V2. A leading
  byte order mark is skipped for Claude front matter. Why: these were observed or built in #232 and the text is the
  record. Reverse: `git push --force-with-lease` pinned to the new head, back to `2536ca01e`.
- **D86. `flow view` finds a workflow from the same project root as `flow run`, through one shared lookup.** The root is
  the one `find_project_root` returns when it finds one, not the working folder (D87 covers no root). Why: from a subfolder, `flow view` missed project-only
  workflows, and it could show and run a home workflow that a project file of the same name shadows, which replaces the
  project trust record (reviewer comment on #327). Both commands now resolve a bare name the same way (D5). Consequences:
  a guard test compares `flow view` and `flow run` over a project-only, a home-only and a both-places workflow, from the
  project root and from a subfolder. Rules: [Commands](workflows-spec.md#commands-and-exit-codes), plan step
  [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view). Reverse: restore the working-folder lookup and drop
  the guard test.
- **D87. `flow view` with no usable root still opens, and keeps its run state in the root that `flow run` finds.** With
  no `.konductor/` at or above the working folder, an unset or relative `HOME`, or a root that is the home folder,
  `flow view <name>` looks in the working folder and in `HOME` if it is set, as `flow check` and `flow show` do. With no
  name, `flow view` looks nothing up and starts with no workflow open (#637; the page opens on its start screen, which has no recipe to keep editing and lists the recipes of the project to open (#639)). It never
  exits 64 or 77 for the root. A Run started from the canvas is refused with `trust_required` and a fix sentence of view's own,
  because nothing can key a trust record. When a root is found, the run lock, the run store, the sessions and the save
  target of `flow view` sit in that root, the folder `flow run` uses. With no root they sit in the working folder. Why:
  one rule and no second root. The D25 sentence about which commands need `HOME` stands, because `flow view` needs no
  `HOME` to open and only a run needs it. Rules: [Commands](workflows-spec.md#commands-and-exit-codes), plan step
  [1g](workflows-plan.md#1g-canvas-server-in-rust-and-flow-view). Reverse: `flow view` goes back to the working folder
  for every lookup, and the guard test is dropped.
- **D88. The server gives each connection a phase and cuts by phase when all 32 slots are taken.** The phases are PRE
  (until the token check passes), BODY (authenticated and reading a body), PAGE (serving a page) and BUSY (handling or
  answering an API request). Every phase has a deadline, and a write has a timeout. A move between phases uses
  `compare_exchange`. When all 32 slots are taken, the server cuts in this order: the oldest PRE older than 1 s, the
  oldest PAGE, the oldest PRE, the oldest BODY. A BUSY slot is never cut. If none can be cut, the new socket is refused.
  Accepted limit (P1): a tokenless flood of about 1,200 sockets per second can cut a page that is being
  sent, because PAGE ranks before a young PRE. The API stays up. Why: it came from an independent adversarial review of
  #327 (four lenses) and was fixed by 1g in the PR. Rejected: the other order,
  which ranks PAGE after a young PRE and lets 33 never-reading page clients cut every honest page request. Rules: the
  spec and plan have no text on connection slots, so this row is the record. Reverse: ordered by the dispatcher naming
  the row.
- **D89. Contract 1.14.1 refuses a NUL byte in the goal, and a param that is not a string is 400, not 422.** Why: the
  independent adversarial reviews of #327 and #356 found both, and 1g fixed them in the PRs.
  Rules: [Requirements on the canvas API contract](workflows-spec.md#requirements-on-the-canvas-api-contract), the
  Params bullet. Reverse: ordered by the dispatcher naming the row.
- **D90. A save ignores the file mode of a read-only file.** The contract has no code for a refused write on such a
  file, so this is a documented limit and not a refusal (follow-up 45). Why: it came from the independent
  adversarial review of #327 and was fixed by 1g in the PR. Rules: [Saving a file](workflows-spec.md#saving-a-file).
  Reverse: ordered by the dispatcher naming the row.
- **D91. The real server does not serve `POST /api/workflows` (`createWorkflow`) in #356.** The real route is a
  follow-up. The rebase onto contract 1.15.0 later added the `CREATE` skip entry for its 18 cases.
  Step [1i](workflows-plan.md#1i-create-library-and-the-shipped-review-workflow-on-the-real-server) serves the route and
  takes 16 of them off. Why: it came from the independent adversarial review of #356 (four lenses) and was fixed by 1g
  in the PR. Rules:
  [1b-1](workflows-plan.md#1b-1-creating-a-workflow-from-the-canvas) and the spec's "Creating a workflow" paragraph
  define the call; this row records only that #356 does not serve it. Reverse: ordered by the dispatcher naming the row.
- **D92. `getRunEvents` stays unserved until the events step, and the canvas page reads `capabilities` to know it.** The
  events step is [1h](workflows-plan.md#1h-run-events). The page work is in follow-ups 6, 15 and
  49. Why: it came from the independent adversarial review of #356 (four lenses) and was fixed by 1g in the PR. D47
  already leaves `getRunEvents` to 1h. Rules: plan step [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history).
  Reverse: ordered by the dispatcher naming the row.
- **D93. `listRuns` sorts, cuts to the limit, and then settles only the rows it returns.** A `running` state with a dead
  owner is settled when it is a returned row, and a live run is never ended. A goal in a state file that is not a string
  reads as empty. If the folder of a run cannot be written, the run is left as it is and reads `running`, and the list
  and `getRun` still answer 200. `read_run` no longer scans the whole runs folder: `limit=200` on 10,000 folders went
  from 6.19 s to 1.31 s. Why: it came from the independent adversarial review of #356 (four
  lenses) and was fixed by 1g in the PR. This extends D62 and keeps D22 and D36. Rules: [Where run state
  lives](workflows-spec.md#run-stage-and-check-states), plan step
  [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history). Reverse: ordered by the dispatcher naming the row.
- **D94. The real-server CI job on #327 runs the HTTP suite only, and `e2e-real.sh` joins the job with #356.** The
  page needs `stage_fields`, which only #356 serves: at #327's head `e2e-real.sh` passes 25 of 170.
  Why: this avoids a red check on #327 for a gap that #356 closes. Rules: the [Definition of
  done](workflows-plan.md#definition-of-done) and the open question on the CI job in the plan. Reverse: drop this row
  and restore the two plan lines that said no job runs the suite.
- **D95. The events file rejects a `seq` above 2^53 - 1, and the `at` of a stage event is whole seconds.** The file
  reader and writer both refuse a `seq` above 2^53 - 1, and the `at` of a stage event is whole seconds in
  `events.jsonl` and in the sink. Why: the canvas is JS, and a JS number keeps a whole number exactly
  only up to 2^53 - 1. Rules: the two Engine bullets of plan step [1h](workflows-plan.md#1h-run-events), Run events.
  Reverse: drop the limit and the rounding in the lane A commits.
- **D96. A console line is cleaned in a fixed order, and a secret glued to punctuation is hidden.** The hub removes
  escape sequences, turns control characters into spaces, replaces each part that may be a credential with "(not
  shown)", and only then cuts the line at 8192 bytes on a character boundary. A part is judged by each
  maximal run of key characters inside a token, with leading and trailing punctuation stripped, so a secret glued to a
  trailing backslash, "&", "." or "!" is still hidden. The prefix rule applies to key shapes only, so words like "Asia"
  and "sk-learn" stay. Why: the lane A review of PR 2 found a high, a secret glued to a trailing character that the
  first rule did not split off, which passed. Rules: the Engine bullets of plan step
  [1h](workflows-plan.md#1h-run-events), Run events. The spec has no text on console redaction, so only the plan
  changes. Reverse: revert the lane A fix commit.
- **D97. The core port `ProcessLauncher` gains a defaulted method, `launch_tapped`.** The 1h note said there was no new
  core port; this adds one method to an existing port, and no new port. A `Console` event is written
  in the form a client is served, and the file reader refuses it, so a console line is never read back from the log.
  Why: `KiroHarness` holds a `&mut dyn ProcessLauncher`, and a method with a default breaks no other implementor, so
  `Launch` and its many test literals stay unchanged. Rules: the Engine bullets of plan step
  [1h](workflows-plan.md#1h-run-events), Run events. Reverse: put `with_output_tap` on the launcher and drop the port
  method.
- **D98. Create and copy carry the additive `no_project` code, the project-folder and same-name rules, and an unreadable
  file at the chosen name answers 500 `io_error`.** A session with no project folder answers 409 `no_project` and
  writes nothing, and a new file always goes to the project folder, so it needs trust even when the root was a user
  file. The root carries a generation counter that changes whenever the root moves, and a page that still
  shows the other file is stopped by `base_hash` on a save and by trust on a run. The 500 is on purpose:
  a folder that cannot be listed cannot be told from an occupied name, and nothing is written. The contract, with a
  version note, the stub and its tests carry these rows in lane B PR 2, and the contract owner reviews them there. Why:
  a state the user can fix reads as a refusal with a `fix` sentence, and an unreadable name is a server fault. Rules:
  plan step [1b-1](workflows-plan.md#1b-1-creating-a-workflow-from-the-canvas) and the spec's "Creating a workflow"
  paragraph. The spec and the plan have no separate order-of-checks text for this call, so the order sentence is in that
  paragraph. Reverse: revert the PR 2 contract rows and the two text edits.
- **D99. `stages[].outcome` is slice 1 in the spec.** The key table and the `Stage outcome:` prompt line named slice 2,
  but the engine reads and validates the key, the contract has carried it since 1.14.0, and lane C PR 1 settled the
  format rules on that basis. Why: the spec and the code must agree on which slice owns the key.
  `stages[].outputs` and the `Files this stage must write` line stay slice 2. Rules: the [Keys](workflows-spec.md#keys)
  table and [Stage prompts](workflows-spec.md#stage-prompts). Reverse: restore the 2 in the two places.
- **D100. The run store writes the events, after the state, and the runner has no event sink.**
  `FileRunStore::write_state` appends one line of `events.jsonl` for each stage change and for the end of the run, after
  it writes `state.json`. A reader that finds the log behind the state completes it by replay, so a crash between the
  two writes loses nothing. A halt event for a dead owner is appended by the call that writes `halted`, after the state
  and under the run lock, and a replay appends only what is missing, so a retry adds nothing. The log is display data:
  the runner and every decision read `state.json` only, and console lines are never stored. This
  reverses the event sink on the runner that D45, D47 and the earlier plan text name, and the earlier order for the halt
  event, which appended it first. Why: the run store is the one writer of run state, and every state write goes through
  it, including the halts that `recover` and the dead-owner sweep write outside `execute`, so a sink on `execute` would
  miss them. A log must also not lead the state: after a crash with the event first, the log would hold an event for a
  state that never happened. Rejected: a sink port on `execute`, a decorator around the store (one missed place is a
  silently missing halt event), and events inside `state.json`. Consequences: a run that `flow run` started has stage
  events and `run_finished` and no console lines, and the core gets no new port for it. Rules: plan step
  [1h](workflows-plan.md#1h-run-events) and [Where run state lives](workflows-spec.md#run-stage-and-check-states).
  Reverse: put an event sink on `execute` and append the halt event first.
- **D101. A console line is cleaned by token with the secret tests only, and is never stored.** The hub replaces a token
  with "(not shown)" when it starts with a known credential prefix, or has 20 or more characters of letters, digits and
  `+/_-` with a digit and a letter, or 40 or more such characters with a digit and a letter. A token with `/` needs an
  upper case letter, a lower case letter and a digit as well. Words, paths and URLs stay. The rule does not reuse the
  test that decides what a message may quote, which hides every token over 24 characters and every path. This extends D96, which fixes the order of the cleaning and how a token ends. Why: the console is for reading,
  so it needs the secret tests and nothing wider. The first draft reused the message test and hid every path. The rule
  that was proposed instead, 12 characters with a digit, would also hide date-times, run ids and file names such as
  `workflows-1c-decisions.md`. Consequences: a 40 character git hash and an opaque 20 character token show as "(not
  shown)", and a letters-only password under 40 characters, or any token under 20 characters, passes. Console lines are
  cleaned before the hub keeps them and are never written to disk. Rules: [Rules for every
  file](workflows-spec.md#rules-for-every-file), plan step [1h](workflows-plan.md#1h-run-events), and the Threats row
  for secrets. Reverse: ask for the wider rule of the message test, and accept that paths are hidden.
- **D102. A Library entry is ready when its text checks clean in this build, and `library/<name>` finds it.** The binary
  holds one text for each shipped workflow. Each text is checked once when the table is built. No error makes the entry
  `ready`, and any error makes it `planned`, with the reason that this build cannot read every key of the workflow yet.
  So the review workflow is listed as planned until slices 2 and 3a raise the build, with no edit to the table. The CLI
  finds a shipped workflow by `library/<name>`, and a bare name falls back to it after the project and user folders
  (D5). A shipped text has no `prompt_file` yet, so one that names it is not ready. Why: a state that is derived cannot
  disagree with the build, and a broken table fails safe as planned. Rejected: setting the status by
  hand. Rules: the "Commands and exit codes" section of the [spec](workflows-spec.md#commands-and-exit-codes), [Stage
  prompts](workflows-spec.md#stage-prompts), and plan step
  [1i](workflows-plan.md#1i-create-library-and-the-shipped-review-workflow-on-the-real-server). Reverse: give each row a
  stored status and a test that compares it with the check.
- **D103. The trust record of a shipped workflow is keyed by `library/<name>`.** A shipped workflow that needs
  confirmation has a record keyed by the record root and `library/<name>`, not by the bare stem. A shipped text changes
  when the binary changes, so its hash changes and a record made for an older binary stops matching.
  Why: with the bare stem, a project file of the same name would share one record with the shipped workflow, and each
  confirmation would replace the other. Rules: [Trust](workflows-spec.md#trust). Reverse: key the record by the bare
  stem and accept the shared record.
- **D104. A skipped file that shares a name with a shipped workflow is a usage error, exit 64.** When the lookup skipped
  a nearer project or user file (a link, over 256 KiB, or not UTF-8) and would otherwise reach the shipped workflow of
  the same name, every command that looks the name up exits 64 and says to fix or remove the file, or to name the
  shipped workflow as `library/<name>`. The guard sits in the shared lookup, so `check`, `show`, `run`, `trust` and
  `view` agree (D86). It applies only when the lookup would otherwise reach the shipped workflow: a skipped file
  followed by a usable user file falls through to it, and a planned entry with no text does not count. Why: without the
  guard, a link in the project folder would silently run the shipped workflow under a name the user expects to be their
  own file. Exit 64 fits a name with no usable file; exit 65 means the workflow has errors, and a
  skipped link has no diagnostics. Rejected: exit 65 from `flow run` alone, which would make the commands disagree.
  Rules: [Commands and exit codes](workflows-spec.md#commands-and-exit-codes). Reverse: drop the guard and let the
  lookup run the shipped workflow.
- **D105. The template escape is a backslash before the brace, and an unknown scope is `INVALID_VALUE`.** A run of
  backslashes directly before a reference-shaped `{...}` counts in pairs, each pair one literal backslash. A backslash
  left over escapes the brace, so the text is literal and the left-over backslash is dropped. A reference whose scope is
  neither `run` nor a stage of the file is `INVALID_VALUE`, and its message says to write `\{...}`. The earlier answer
  for an unknown scope, `NOT_SUPPORTED_BY_THIS_BUILD`, and the contract text that says the two answers differ on
  purpose, go. Why: slice 1 rejected every text with a reference-shaped match, so no accepted
  file has a backslash run before one, and the new rule gives meaning only there, which keeps D20. The rule works on the
  text after YAML has read the scalar, so a double-quoted string needs each backslash twice. Rejected: `{{x.y}}` as the
  escape, which collides with the Kiro export rule on `{{` (D17), and an unknown scope read as literal text, because a
  mistyped stage name would then keep `{plan.desing}` in the prompt with no warning. Rules: [Stage
  prompts](workflows-spec.md#stage-prompts) and plan step [slice 2](workflows-plan.md#slice-2-data-between-stages).
  Reverse: restore the interim rejection and the "differ on purpose" text.
- **D106. Output evidence is capped at 16 MiB for a file and 64 MiB for a stage, and a link or a pipe counts as
  absent.** A declared output that is a link, a directory, a pipe or an unreadable file counts as absent. A file is
  hashed only up to 16 MiB, and at most 64 MiB for the outputs of one stage. Past either limit it is judged by size and
  modification time. A same-size rewrite within one timestamp tick of such a file reads as unchanged, which blocks the
  stage and never passes it falsely. Why: the check must stay bounded and must not follow a link
  out of the project, because `docs -> /etc` would make `docs/passwd` an output. Rejected: time only, which turns a
  same-second rewrite on a coarse file system into a false `OUTPUT_UNCHANGED`, hash only, which reads every declared
  file twice and blocks a rewrite of the same bytes, and hashing with no cap. Rules: [Stage
  result](workflows-spec.md#stage-result). Reverse: hash every output in full and follow no cap.
- **D107. A failed check stays `deferred`, and `flow verify` holds the workspace lock and writes once.** A check that
  ran and failed is `deferred`, and the stage's reason `CHECK_FAILED` says so. No third word is added. `flow verify`
  takes the workspace lock for the length of its checks. Its lock record has the kind `verify` and no run id, so a `flow
  run` is refused with exit 75 and a canvas start answers `already_running` with no `run_id`, the answer for a lock
  whose record cannot be read. The lock is held for at most one hour. Verify writes the check states once, at the end,
  and only for ids already in the run's `checks`. An interrupt writes nothing. Why: the run store
  allows one writer, the holder of the workspace lock, and checks may read files an active run is changing. Giving the
  id of a finished run would send the page to poll it. Rejected: a verify with no lock, which leaves two writers on
  `state.json`, a second `verify.lock`, which `flow run` and `startRun` would have to check as well, the id of the
  verified run in the lock record, and a `failed` check state, which needs a canvas and contract change for a word the
  stage reason already carries. Consequences: a reader that finds a held lock must treat a `verify` record like an
  unreadable one. Rules: [Run, stage and check states](workflows-spec.md#run-stage-and-check-states) and plan step
  [3a](workflows-plan.md#3a-checks). Reverse: let verify run with no lock and give `already_running` the id of the
  verified run.
- **D108. The run state records `scope` and `workflow_hash`, so verify reads the right file.** A run records `scope`
  (`project`, `user` or `shipped`) and `workflow_hash`, the SHA-256 of the workflow bytes at the start. `flow verify`
  looks the workflow up with the recorded scope and says when the file changed since the run, before it runs anything
  the user did not see. A state with no `scope` is looked up as a bare name. Why: a shipped run
  records only the stem as its `workflow`, so without the scope a project file with the same stem would be verified in
  its place. A run recorded as `shipped` is found among the built-in workflows under `library/<name>`, and a lookup asked
  for a project or user folder does not fall back to the shipped library (D130). Rules: [Where run state
  lives](workflows-spec.md#run-stage-and-check-states). Reverse: drop both fields and
  verify the workflow by bare name.
- **D109. A workflow with at least one `run` check needs confirmation in every scope, shipped included.** The rule of
  D14 that user and shipped workflows need no trust holds only for a workflow with no `run` check. A workflow with one
  needs confirmation whatever its scope, because the check starts a program of the repo with the user's rights: a user
  workflow with `run: [make, test]` in a fresh clone would otherwise run the repo's Makefile with no summary. The summary lists each argv, and the hash covers the commands. The record is keyed like any other. The review
  workflow has no `run` check, so it still needs no confirmation in a repo without tool configuration files. `flow
  verify` uses the same gate, and its gate is the hash and the tool configuration scan with no agent catalog, because
  verify starts no agent. Why: a `run` check is the one step that runs commands from a file. Rejected: gating a `run`
  check for project workflows only. Rules: [Trust](workflows-spec.md#trust) and the Threats table. Reverse: let user and
  shipped workflows run their checks with no confirmation.
- **D110. Checks run under `timeout`, which amends D52 for checks.** The launcher wraps every launch in `timeout` where
  the program exists, so a check has a deadline that outlives a killed owner. D52 left the checks on the owner-based
  limit and listed the wider wrapper as deferred, and this takes that step for checks only. The ACP adapter, which came later (#296), runs under `timeout` too where there
  is one, with a limit beyond the stage limit and its wind-down, and without `timeout` it runs directly and its limit
  lasts only while the owner does. Where `timeout` is not found, `flow run` warns and runs the checks with the limit of the owner,
  while `flow verify` refuses a `run` check, on purpose: it has no run to halt and records no process group. All the
  checks of one run, or of one verify, share one hour and the cap also ends a running check as `TIMEOUT`. Why: the launcher is generic, and the deadline bounds an orphaned check of `flow verify`. Rules:
  [Limits](workflows-spec.md#limits). Reverse: run checks without `timeout` again, as D52 has them.
- **D111. The events step is one pull request.** The route, the wait with its limits, the heal and the stub suite are
  one PR, the third of the events lane. The old PRs 4 and 5 (the wait and the serve of the log) are merged into it.
  The limits, the tick and the owner check are `CanvasConfig` fields with the constants of the design as defaults.
  Why: the route, the wait and the stub suite are one piece of work, and each of the three smaller
  PRs of the earlier split was the smaller choice only on paper. The earlier reviewer concern that PR 3 and PR 4 would
  merge back to back goes away, because there is one merge. Rejected: separate PRs for the wait and for the serve.
  Consequences: the PR is larger, and its description carries the check of the Kiro tap. Rules: plan
  step [1h](workflows-plan.md#1h-run-events), which names no PR split, so this row is the record. Reverse: split the PR
  again and drop the row.
- **D112. The stub suite holds a run with no flag file.** `useStub({ hold: true })` holds a run, and the stub ignores
  it. The real server puts the first stage of its fake script on a pipe, and `release()` writes to it with a retry while
  no reader has it open. `close()` releases first, so a held run does not keep the server waiting for its grace period.
  No flag file is written for a held run. Why: a held run has one event, so an answer with more events
  could only come after the release, and a flag would add nothing the release does not already give. Each case starts with a call that
  waits for the first event, because the server writes it just after the state. Rejected: a flag file that the fake
  script polls. Consequences: a held run answers with its first event and nothing else until `release()`. Rules: the
  plan and the spec have no text on the hold, so this row is the record. Reverse: add the flag file and drop the row.
- **D113. Waiting polls are counted by a mutex over a map and a total, not by a compare-exchange.** The count of waiting
  polls for a run and in all (2 and 4 by default) sits behind one mutex, and a slot is given back when it is dropped, on
  every way out of the poll. Why: the per-run count and the total change together, and one lock
  keeps them in step, where a compare-exchange is the larger tool for two small numbers. Rejected: a
  compare-exchange on the counters. Consequences: `CanvasServer::waiting_polls()` is the test accessor. D88 keeps `compare_exchange` for the phase of a connection, which is a separate count. Rules: the plan and
  the spec have no text on how the count is kept, so this row is the record. Reverse: count with atomics again and drop
  the row.
- **D114. The events reader does not read `kind` of the lock record, and the flock decides.** A lock record with the
  kind `verify`, written by `flow verify` (D107), is held like any other: while the lock is held, the reader ends no
  run, completes no log and writes no event. Why: the lock is an OS file lock, and the record is only
  text for messages, as the spec says, so no code reads `kind` to decide anything. Rejected: a check of `kind` in the
  reader, which would be a second rule for the same fact. Consequences: one test carries the cross test of the data and
  checks lane, `a_lock_record_of_kind_verify_is_no_run_owner_and_nothing_is_ended_healed_or_written`. Rules:
  [Run, stage and check states](workflows-spec.md#run-stage-and-check-states), which says nothing reads the record to
  decide liveness. Reverse: let the reader read `kind` and drop the row.
- **D115. The home install index keeps the hash of each file an install wrote, per strategy, and the trust check reads
  only those.** Rules: (1) `install` and `update` write, in the index entry of the target, a record `{strategy, path,
  sha256}` for each regular file of the strategy they wrote, up to 1 MiB each and 2048 for the entry. A slot that would pass the cap records nothing for its strategy, and the run
  says so on standard error. An entry that reads with more than 2048 records reads as having none. The hash is the
  one the strategy computed as it wrote the file, and the bytes on disk must hash to it. A record is never built from
  the manifest in the repo, and never for a strategy the run did not write. The records of the other strategies of the
  target are carried as they were, and a record whose strategy is not in the final list of the entry is dropped, so a
  switch between the two Kiro variants drops the old one's. The write-ahead entry keeps its records, and trust still
  ignores an entry that is in progress. (2) The trust scan leaves a file out only when the index has one entry for the
  target, that entry is complete, the pair (path, hash of the bytes now) is in its records, and the file passes the rule
  of D59 and D68. The scan never opens `.konductor/manifest`. (3) Records are not back-filled from the manifest. (4) The
  schema version of the index stays 2, and the field is additive. (5) Every file of a strategy is recorded, not only
  those under the folders the scan covers. Why: a repo that is already an install target could ship an agent file and a
  manifest that agree, and a `git pull` of both was not asked about (#176). A record rebuilt from the manifest would
  carry the same forgery for a strategy the run did not write, and a write-ahead that emptied the records would force
  that rebuild, so the records are per strategy and the write-ahead carries them. Hashing only the run's own strategy
  also bounds the work to one slot, where a manifest that lists 100,000 paths made install read each of them. Rejected:
  hashing the manifest into the trust hash (it changes on every update, and a pull could still change both files);
  signing the manifest (no key store); a second home file (two files disagree after a crash); hashing the disk at
  trust time (that hashes what the pull wrote); a back-fill from the manifest (it blesses what a pull wrote); a bump of
  the index schema (older binaries exit 65 on the index); a record rebuilt from every slot of the manifest (the hole
  above). Consequences: a repo that is an install target asks again for every workflow once when the binary ships,
  the shipped and user workflows too, because the hash covers the repo's tool configuration for all of them, and once
  more at the first `update` that writes records, because files leave the hash (D116). An older binary that rewrites
  the index drops the `files` list of every entry of every target, which means more prompts and never fewer. A run that fails after its write-ahead, or whose final index write times out,
  leaves the entry in progress, which vouches for nothing, so the repo asks until a later run finishes (D119). A release
  or a `--from` source that the user chose to install is trusted as installed (D120). The pull-and-manifest race inside
  one install run has no row, because no record comes from the manifest. Rules: [Trust](workflows-spec.md#trust), plan
  step [1j](workflows-plan.md#1j-install-records-outside-the-repo). Reverse: read the manifest again in
  `installed_files` and ignore `files`, which is not advised; the records are additive, and an older binary ignores
  them.
- **D116. An install or update at the current version still writes when the entry has no records for the strategy.**
  The version skip of `install` and `update` is not taken when the index entry of the target has no records for the
  strategy, so a plain `konductor update` writes the release copy, which also replaces a pulled file, and records it.
  The skip applies to the remote path only, and a run with `--from` never skips. When records exist, the skip keeps
  them: `update` reads the existing records before its write-ahead, because the write-ahead comes before the skip. A
  run that fails after the write-ahead leaves the records it carried. Why: the skip made "asks until `konductor update`
  has run" false, because `update` at the current version reports "already at version" and writes nothing, so the repo
  kept asking until a new content release or `update --force`. `flow trust` gives no hint that an install target has
  no records, because the plain `update` is the cure. Rejected: a README line that says `update --force`, which needs
  user knowledge; a hint in `flow trust`; a back-fill from the manifest (D115). Consequences: an install made before
  D115 gets its records at the first plain `update`, and that is the second prompt of D115. Rules:
  [Trust](workflows-spec.md#trust), plan step [1j](workflows-plan.md#1j-install-records-outside-the-repo). Reverse: the
  skip stays as it is, the README and the release note say `konductor update --force`, and `flow trust` gets the hint.
- **D117. The front matter restriction of D59 stays when the records move to the home index.** Only a markdown file
  whose front matter is readable and has none of the carrying keys may be left out, as D59 and D68 say. The follow-up
  that lifts the restriction is split in two: the records in the home index (this stack, D115), and the lift, which stays
  open until the records have been in use. Why: the settings, MCP and hook files that install writes are shared with the
  user's own content (install merges hooks into `.claude/settings.json`), so lifting the restriction widens what is left
  out and needs its own review. Narrowing it later would break users, and widening it later is a small change.
  Rejected: lifting it in the same stack. Consequences: the records for settings, MCP and hook files are written and
  never read until the lift. Rules: [Trust](workflows-spec.md#trust). Reverse: leave out every file whose pair is in
  the records, which widens the exemption and is not advised.
- **D118. A file under `.kiro/agents/` is always counted, and the code follows the spec.** The spec, D59, the module
  comment and the README say that the files under `.claude/hooks/` and `.kiro/agents/` are hashed whatever the record
  says. The code does not do that for markdown: `manifest_may_vouch` refuses `.claude/hooks/` and files that are not
  markdown, so a `.kiro/agents/x.md` with no carrying key can be left out. Kiro 3 loads `.kiro/agents/**/*.md` (D69).
  Step 1j adds the `.kiro/agents/` clause and a test. Why: the spec is what the user was told, and it is one line of
  code. Rejected: changing the four texts. Rules: [Trust](workflows-spec.md#trust). Reverse: change the spec, D59, the
  module comment and the README to say that a `.kiro/agents/` markdown file without a carrying key may be left out.
- **D119. The index file gets a small lock, and `update` and `uninstall` take no wider lock.** Every write of the index
  takes `~/.konductor/.index.lock`, reads the index, changes the entry of its one target and writes the file back by
  rename, so a write for one target cannot drop the entry of another. The lock is taken inside the install lock and
  never the other way round, and nothing else is acquired while it is held. It times out after 5 seconds. A write-ahead,
  or an `uninstall` write, that times out is an index error and exits 64. A finalize or skip write that times out is not
  a failed run: `install` prints the error and exits 0, `update` carries it as a warning and exits 0, the entry stays in
  progress, and every workflow in the repo asks until a later run finishes it. Trust never takes the lock, and a read
  sees the old file or the new one. `install` holds the per-target install lock from before the write-ahead to the end
  of the run, and `uninstall` holds it too. `update` takes no lock, and the version skip of `install` runs before the
  lock is taken, so an update and an install on one target can run at once. Why: with D115 a record comes only from the
  strategy the run wrote, hashed against the value that run computed, and a record matches only bytes that a genuine
  install wrote earlier. A race between two runs of one target can drop, age or bring back a record, which gives a
  prompt or leaves out an old Konductor file that the user once installed, and never leaves out a file a pull wrote. The
  index holds the entries of every target, so a write without a lock could lose the entry of an unrelated target.
  Rejected: no lock on the index file; a lock around the whole install in `update` and `uninstall`, which is not needed
  to close the gap. Consequences: the README names the commands that hold the install lock, and says that a failed or
  timed-out final write leaves the entry unfinished. Rules: plan step
  [1j](workflows-plan.md#1j-install-records-outside-the-repo). Reverse: write the index with no lock, which can lose an
  unrelated entry, or take the install lock in `update` and `uninstall` from the write-ahead to the finalize write, and
  test an update that runs beside an uninstall.
- **D120. The residual risks of the install records are accepted, and the pull race is closed.** Accepted: (a) the
  records say what `install` or `update` wrote from any source, so `install --from <dir>` of an unreviewed checkout, or
  a hook or Makefile target in a hostile repo that runs `konductor install --from .`, makes genuine-looking records, and
  the gate trusts the user's decision to install, which is the same trust root as signing and out of scope; (b) a home
  folder kept in git with `~/.konductor/installs` tracked, where a pull changes the index, which is the same class as
  `trust.json` and as a local attacker who is the same user; (c) the release copy is not signed, only checked against a
  digest from the same release; (d) a checkout that rewrites line ends makes a recorded file differ, which asks again.
  Closed, and so not a residual risk: a pull that rewrites a file and the manifest inside one install run, because no
  record comes from the manifest (D115). Why: each of the first three needs the user's own install, the user's own home
  folder, or a signing scheme that Konductor has no key store for, and none of them is a `git pull` of the repo. The
  fourth only adds a prompt. Rejected: signing releases and the index in this stack. Rules:
  [Threats](workflows.md#threats). Reverse: sign the release copy and the index once a key store exists, and drop
  rows (a) to (c).
- **D121. The check run shows argv whole, counts its hour on a monotonic clock, and leaves two items to other parts.**
  (1) The confirmation summary of D109 shows each `run` check argv whole, never cut at 120 characters, so a tail such as
  `curl | sh` is visible. Part 8 caps the total size of the summary. (2) The one hour that the checks of a run, or of one
  verify, share (D110) is counted on a monotonic clock started with the run, not on the wall clock. (3) A check that the
  server ran and that failed is not `verified`: the code writes `deferred` for it (D107), and part 7 corrects the contract
  sentence that says otherwise, which the contract owner reviews on the part 7 PR. No spec or plan text calls a failed
  check `verified`, so no text changes here for this item. (4) The 50,000-byte diff note belongs to part 8, the part that
  raises the slice, not to part 7, the check run. No design text places that note in part 7, so no text changes for this
  item either. Why: a review found a high issue in (1), because the cut hid the tail of a command that the
  user is asked to trust; a wall clock moves when the clock is set or the machine sleeps, and a monotonic one does not;
  `verified` has to mean that Konductor ran the check and it passed. Rules: [Trust](workflows-spec.md#trust) and
  [Limits](workflows-spec.md#limits). The stage limit of 30 minutes in the Time rule is unchanged. Reverse: each
  one is a small code and text change in part 7 or 8.
- **D122. The sweep ends the members of a leaderless session group by a marker, on Linux.** Rules: (1) The launcher
  gives each launch that records a group, a session and a `run` check, a random 128-bit token written as 32 lower-case
  hex digits, in the variable `KONDUCTOR_SESSION_MARKER`, and the run state records it with the group. This is done only
  where `/proc` is readable at run time. There, a launch that cannot read random bytes does not start, because the
  cleanup depends on the marker. Elsewhere it starts with no marker. (2) For a run whose owner is dead, the sweep runs
  the group step of D49 as before. Then, also after a group that it ended, it ends the processes of the same user that
  carry exactly that entry and are still in the recorded group (D126): the terminate signal, the kill signal after the grace, and a new look for children during
  the grace. It reads each process again just before it signals it, and leaves alone one that no longer carries the entry
  or has another start time. The sweeper, its ancestors and zombies are never targets, and at most 4096 processes are
  signalled, with the rest reported. D124 narrowed this step by start time, and D126 replaced that rule: a marked
  process that left the group is listed and not ended unless the user passes an explicit flag. (3) A process of the same user whose environment cannot be read, because it made
  itself non-dumpable or its environment is over 256 KiB, is never signalled and is reported. (4) The sweep prints a note
  that names the processes it ended and a warning for any that survive the kill signal or cannot be read, and then drops
  the record, as D49 does, so a survivor is reported once. (5) The member step runs only for a run whose owner is dead,
  which is the next run and a reader that halts such a run (D36). A record with no marker, written before this
  decision, gets the group step only. (6) macOS is not covered: there is no `/proc`, so the sweep warns once, says why,
  drops the record and leaves the group running, as D49 says. Why: a group with no leader left a session with
  pre-approved tools running with no limit, and the user chose marker matching on Linux with macOS named as not covered
  (issue #388). D49 said that the sweep never ends a group whose leader has ended. This decision is later and allows
  the work, so it narrows that rule and keeps its purpose, that the sweep never stops an
  unrelated process. The group step keeps matching the start time of the leader. The member step has its own basis: the
  same user, the exact recorded entry with its 128-bit token, membership of the recorded group (D126), and a read of
  the process just before the signal.
  Rejected: a watchdog of our own (D51); a cgroup, which needs systemd; a reader of `ps -E` for macOS, which cannot be
  tested here and would signal processes by an untested rule. Consequences: a process that built a new environment, such
  as one run with `env -i`, is not found. A process that left the group is found and listed, and it is ended only when
  the user passes an explicit flag (D126). A daemon that the session started and that kept the environment, such as a
  tmux server, gpg-agent or a build server, is therefore left running at the next run after a hard kill, and the note
  names it with its pid, command name and start time. The token is a membership check and not a secret: the session can print it, and `flow run
  --json` shows it with the group. A holder of it can already signal its own processes. A process id that is reissued
  in the milliseconds between the last read and the signal is a residual, as for the group step, and the pidfd that the
  kernel gives from 5.3 on closes it. When both the group and the members ignore the terminate signal, a sweep can wait
  about 24 seconds with the workspace lock held. Rules: [sessions that outlive a killed
  owner](workflows-spec.md#run-stage-and-check-states), [Limits](workflows-spec.md#limits), plan step
  [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli). Reverse: drop the member step and the marker, and D49
  stands as before.
- **D123. The Library lane's five machine-specific test failures are not run on the base branch.** The Library lane
  asked whether to run its five failing tests on the base branch. No. CI on #493, #501 and #511 passes the same jobs, so
  the failures belong to that machine: a home folder from the passwd entry that holds an install, and node 22. The design
  does not change, and no spec or plan text names these failures. Why: the same jobs pass in CI, so a run
  on the base would repeat what CI already shows. Rejected: running the tests on the base branch now. Reverse: run the
  tests on the base branch if CI ever fails the same way.
- **D124. A planned built-in gets its reason, a finished run answers any `after`, and the sweep checks start time.**
  (1) `flow view` of a built-in prints the sentence that it can be copied from the Library page only when the entry has
  status `ready`. A planned entry gets its reason instead (#511). (2) The events operation departs from its operation
  text in two more ways. A finished run asked for `after` above its last `seq` answers 200 with `finished: true`, not
  400 (D128 adds that the 400 stays for a run still running, in contract 1.17.1). A finished run whose log is behind its
  state answers at once with `finished: false` while another run holds the
  lock. The text of both goes in #501 under contract 1.17.0, and the contract file is the contract owner's, not ours; the
  follow-up for the stub is parked. This repository's text has no `400` for this case, so the plan of 1h gets the
  finished-run rule and nothing else changes. (3) The member step of the sweep (D122) ends only a process that started at
  or after the launch of the abandoned session, which is the start time that the run state records with the group. It
  never ends an ancestor of the sweeper, and never an older tmux server or session leader (#526). Superseded in part by
  D126: the start time rule of this part is replaced by the recorded-group rule, and the ancestor rule stands. Why: (1) the copy
  sentence is true for a shipped workflow only, and a planned entry has no text to copy; (2) a finished run has no more
  events, so a page that asks past the end needs a plain "finished" and not an error, and a reader must not wait for a
  lock to say that the log is behind; (3) the marker alone could end a process that merely shares the environment of the
  session but is older than it, such as the tmux server of the user. Rules: [commands](workflows-spec.md#commands-and-exit-codes),
  [run events](workflows-plan.md#1h-run-events), [sessions that outlive a killed
  owner](workflows-spec.md#run-stage-and-check-states) and [Limits](workflows-spec.md#limits). Reverse: (1) print the
  copy sentence for every built-in; (2) answer 400 for `after` above the last `seq` of a finished run; (3) restore the
  marker-only sweep of D122.
- **D125. The echo of a failed check merges standard output and standard error in arrival order.** The last 20 lines
  that go to standard error are taken from one stream that holds both outputs of the check in the order they arrived,
  and not from standard error last (#524). Why: with the two tails joined, a message that the check wrote
  to standard output after an error came before it, and the order of the lines no longer matched what the check did.
  Rules: [Run states](workflows-spec.md#run-stage-and-check-states). Reverse: restore the join of the two tails.
- **D126. After a hard kill, the sweep ends only the marked processes that are still in the recorded group, and lists
  the rest.** Rules: (1) The member step of the sweep (D122) ends a process only when it carries the recorded marker, is
  still in the recorded process group (the leaderless-group case) and belongs to the same user. (2) A marked process that
  left the group (setsid, a daemon, a tmux server) is listed on standard error with its pid, command name and start
  time, and is ended only when the user passes an explicit flag. The lane picks the name, and its working name is
  `--end-leftovers`, which is not final. (3) The sweep reads each process through a pidfd where the kernel has one, and
  never signals a process whose environment cannot be read, nor an ancestor of the sweeper. This replaces the start time
  rule of part (3) of D124 (#526). The other parts of D124 stand. Why: the group rule cannot reach
  an unrelated tmux server, ssh master or build daemon, and the start time of a process does not show that the session
  owned it. Rejected: the start time rule of D124, which still ended a process that left the group, such as a tmux server
  started after the launch, with no word from the user; the marker-only sweep of D122. Consequences: a daemon that
  the session started stays running after a hard kill until the user passes the flag, and the note names it. Rules:
  [sessions that outlive a killed owner](workflows-spec.md#run-stage-and-check-states),
  [Limits](workflows-spec.md#limits) and plan step [1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli).
  Reverse: restore the start time rule of D124 or the marker-only sweep of D122.
- **D127. A goal default is held to 2048 characters at load, not 65536.** A `params.goal.default` is held to
  `MAX_GOAL_CHARS` (2048) when the workflow loads, and not to `MAX_PARAM_CHARS` (65536) (#519). Why:
  a default longer than 2048 characters fails every run that has no `--goal`, so the load check says so at once.
  Consequences: the spec states the limit for goal text, and its line on goal text now also covers the default, with the
  load error of a value outside a limit. Rules: [Rules for every file](workflows-spec.md#rules-for-every-file). Reverse:
  hold the default to 65536 and drop the run-time check.
- **D128. The events cursor is held back during a reservation, and 400 is for a run that is still running.** Rules:
  (1) A line that arrives between reserve and publish is numbered above the stored end, so `high_water` is not a safe
  cursor while a reservation is outstanding, and the reader holds it back. (2) The contract is 1.17.1: a finished run
  asked for `after` above its last `seq` answers 200 with `finished: true`, and 400 only for a run that is still
  running. This completes the finished-run rule of D124 (2), which was written for 1.17.0 (#499, #512, follow-up PR
  #544). Why: a cursor taken from `high_water` could step over a line that is reserved and not yet
  published. Consequences: D100 and D113 say nothing about `after` or the cursor, so they do not change. Rules: plan
  step [1h](workflows-plan.md#1h-run-events). Reverse: close #544.
- **D130. `flow verify <run>` finds a run recorded as shipped among the built-in workflows, and a lookup asked for a
  project or user folder does not fall back to the shipped library.** In the data and checks stack (#535), `konductor
  flow verify <run>` looks up a run whose recorded scope is `shipped` among the built-in workflows, under the key
  `library/<name>` (D103, D108), where it used to print a usage error. The lookup also no longer falls back to the
  shipped library when it was asked for a project or user folder. Why: #493 made built-in workflows
  findable as `library/<name>`, so the usage error became wrong, and the old test was replaced on purpose by one for the
  new behaviour. The fall-back was a bug that the merge exposed. Consequences: no spec or plan text said that verify refuses a
  shipped run, so none of it contradicted this row, and D108 and the run state text now carry a pointer. No text stated
  the no-fall-back rule before. Rules: [Where run state lives](workflows-spec.md#run-stage-and-check-states) and plan
  step [3a](workflows-plan.md#3a-checks). Reverse: revert that commit in #535.
- **D131. Stage outputs are served as project-relative paths only, and the events log is read before the state.** The
  canvas API serves `outputs` for a passed stage, from the paths that its result reported. The server leaves out a path
  that breaks the path rules, with the same `path_problem` check that the result parser uses, and it does not look at
  the disk when it answers. It reads the events log before the state. The runner writes the state before the event, so
  the state that is read second already holds the outputs of every `passed` event that the log holds, and a `passed`
  event always carries its outputs (contract 1.17.11, #597). It serves at most 256 paths per stage, the first 256 in
  order, and leaves out any path over 1024 bytes. The stored `reported_outputs` is not cut, and what a stage may report
  is unchanged. Why: a path in a state that another tool wrote or edited must not reach a client, a state read before
  the log could be older than the event served with it, and a client should not get an unbounded list. Rejected: an
  `exists` flag per path, which a later field next to `outputs` can add. Consequences: a state with no `reported_outputs` key reads as "no stage reported
  anything". Rules: [Stage result](workflows-spec.md#stage-result) and plan step [1h](workflows-plan.md#1h-run-events).
  Reverse: serve the paths as the state holds them, and read the state first.
- **D132. The run list fields, stage outputs, the run's workflow copy and the stop are four pull requests off the
  integration branch, not a stack.** They are the work of #468 from item 4 to item 8: `finished_at` and `harness` in
  the run list (#596, contract 1.17.10), the outputs of each stage (#597, 1.17.11, D131), a copy of the workflow of each
  run kept as `workflow.yml` and served by `GET /api/runs/{id}/workflow` as `{ text, changed }` (#598, 1.17.12), and
  the stop (D133), which is three pull requests merged in order. Why: each change touches the contract, the stub
  and the server by itself, and none needs the code of another, so a ready change does not wait for an open one.
  Consequences: the contract numbers 1.17.10 to 1.17.12 went to the first three, and the stop took 1.17.13 and 1.17.14.
  All six are merged (#596, #597, #598, #600, #603 and #606), in the order of those numbers. A run
  from before #598 has no copy, and its route answers 404 `workflow_not_kept`. Rejected: one stack in the order of the
  items, which would hold a ready change behind an open one. Rules: [Where run state
  lives](workflows-spec.md#run-stage-and-check-states) and plan steps [1g-2](workflows-plan.md#1g-2-agent-list-fields-and-history),
  [1h](workflows-plan.md#1h-run-events) and [1h-2](workflows-plan.md#1h-2-stop-a-run). Reverse: restack the branches.
- **D133. A run is stopped by a request file that its owner looks at.** `flow stop` and `stopRun` make an empty file
  `stop` in the run's folder. The owner looks for it before each stage, when a session or a check launches, and then at
  most every 250 milliseconds while one runs. It ends the group of the session it started, marks the stage `blocked`
  with `STOPPED`, and writes the run as `halted` with exit code 1. The stop is three pull requests, merged in this order: the owner side and
  the reason, with `flow run` and `flow view` handing the look to the launcher (#600, contract 1.17.13), the route
  (#603, contract 1.17.14), and `flow stop` (#606). The page followed: #611 rewrote its sentence for `STOPPED`, and #614
  made Stop run call `stopRun` and read **Stopping** while it asks. Rulings: (1) The dead-owner settle
  stays and is reworded: `stopRun` settles a run whose owner is gone, as every read does, and `flow stop` settles
  nothing. (2) `stopRun` answers 409 `not_running` when the lock names another run, as one of three causes that share
  one code and one sentence; a busy claim, or a lock record that cannot be read, is a 202 with the request written. (3)
  The arm order of a wait is exit, interrupt, stop, deadline, so a request that lands within one look before the
  deadline can lose to `TIMEOUT`. (4) The request is an error when `stop` exists as a link, a folder or a pipe. (5)
  Every error of a request names a path from the project root and never an absolute path. (6) `flow stop` reads the
  state again before it answers when the lock is free or held by another run, so a run that ended in between gets the
  sentence for an ended run. (7) `flow stop` on a run whose state says `running` while another run holds the lock exits
  1 with "its owner is gone, and another run or check holds the workspace" and writes no request. (8) The rows for exit
  `74` and `77` and the home-folder sentence of `cli/README.md` name `flow run`, `trust`, `verify` and `stop`. Why: one
  mechanism for every owner and every process, and no process signals a group it did not start. Rejected: a flag in the
  server's memory, which never reaches a run that a terminal started; the server ending the group that a foreign run
  recorded, which breaks the rule that a reader of a live run only reads and needs a start-time check against a reused
  group; and reusing `SESSION_FAILED`, because a person who pressed Stop should not read "session failed".
  Consequences: this carves one exception out of D49 and D78, which say that a signal marks `SESSION_FAILED` and that
  there is no separate interrupted status. D49 was narrowed earlier by D122 and D126, and D78 by its point B1. Ctrl-C
  stays `SESSION_FAILED`, a user's stop is `STOPPED`, and both end `halted` with exit code 1. It also carves one
  exception out of "a reader of a live run only reads": the request is one empty file, written by a process that does
  not hold the lock. An older konductor reads a state with `STOPPED` as unreadable, so the run leaves its list, `getRun`
  answers 404, and its `stage_state` event is left out. Rules: [Stopping a run](workflows-spec.md#stopping-a-run) and
  plan step [1h-2](workflows-plan.md#1h-2-stop-a-run). Reverse: revert #606, #603 and #600 in that order.
- **D134. Trust is confirmed by a y/N question after the input that was already waiting is dropped.** It supersedes D23
  on how trust is confirmed, and is the behavior of #636. Why: a one-key answer costs less than typing 8 characters, and
  a key pressed before the question was on screen can be kept out of the answer by dropping the input first. The command
  shows the question, flushes the input queue of the terminal, drains what arrives for 500 ms, flushes again, and reads
  one line straight from file descriptor 0. No question is asked on a terminal that is not in line mode or whose
  foreground process group is another, and the command exits 77 as it does with no terminal. The question names the
  workflow and the first 8 characters of its hash, and a line before it gives the number of summary lines and the same
  prefix, so both stay in view when a long summary scrolls. Only `y` or `yes`, in any case, confirms, and only as a complete line: an answer with no line end in its first 256
  bytes, or input that ends before a line end (`y` and then Ctrl-D), is a no. The flush covers
  input that the terminal had already received. The residual is input still in flight for longer than the drain, such as
  over a slow ssh or tmux link, which can arrive later and count. The typed hash was robust against that and a one-key
  answer is not. Rejected: a bare `y` with no flush (the reason of D23); keeping the typed hash (the cost the user
  rejected); requiring the full word `yes` (it narrows an accident and not the residual). Consequences: `flow trust` asks
  `Trust 'plan' (8bb804da)?` because it runs nothing; a decline, an empty answer and an end of input stay exit 77;
  `--yes` and `--trust` are unchanged. What step 1e owns under D23 (the scan limits, the re-check before each session
  and exit 74 for a record that cannot be kept) stands. Rules: [Trust](workflows-spec.md#trust), plan step
  [1e](workflows-plan.md#1e-trust). Reverse: restore the typed hash and the bare-`y` rule of D23, and change the spec's
  Asking text, the plan text and tests of 1e, and the guide text.
- **D135. `flow view` asks the trust question in its own terminal when a Run from the page needs it.** It amends D14,
  D87 and the Canvas rule, and is the behavior of #640 (contract 1.29.0). Why: the page cannot answer, and the person is
  already at that terminal. No call of the canvas contract grants trust or moves a record: the person confirms at the
  terminal of `flow view`. Rules: one question is open at a time, and another Run meanwhile gets 409 `trust_pending`; a
  decline is remembered for the process per workflow and hash, and a Run on that pair gets 409 `trust_declined` with no
  new question, while a changed workflow has a new hash and is asked; the wait is 12 seconds from the end of the input
  drain, under the 15 seconds that the page waits for a start; after a question that nobody answered (the time ran out,
  Ctrl+C, a closed terminal), nothing is asked for 10 seconds (D141: not for the same bytes after a timeout, #678); declines and unanswered questions count toward 3 per
  session, after which nothing is asked; a held run lock gives `trust_required` with nothing asked, so the order of
  checks is unchanged; no run root or no key to record under (the no-root case of D87), no terminal, a process outside
  the foreground, or a verdict that is not unconfirmed give `trust_required` as before. A question that a Run from the
  page causes shows a lead line (first use, or trusted at an earlier hash and changed), the summary, the text of each
  stage with its references left unfilled and its `outcome`, and the goal and params of the Run on lines of their own.
  A yes trusts the text of the workflow and not the goal or params. A question over 200 rows or 16 KiB is not asked,
  and the Run gets `trust_required`. What is shown, what is recorded and what runs come from one read of the file. A
  canvas save that changes the workflow still ends its trust. With no workflow open (`flow view` with no name, #637) the
  Run is refused with `no_workflow_open` before anything is asked. Rejected: a confirm in the page, because the page is
  the actor that D14 guards against; asking inside the start lock, which would freeze Stop and Create. Consequences:
  `startRun` can take up to 12 seconds, and a client allows at least 15; contract 1.29.0 adds `trust_pending` and
  `trust_declined`; the decline set, the cooldown and the cap are new rules. Rules: [Trust](workflows-spec.md#trust)
  (the Canvas paragraph and the contract bullet). Reverse: `flow view` goes back to never asking; the two codes stay in the
  contract unused, and the asker and its tests are removed.
- **D136. The question for a page Run shows each prompt unfilled, and says that a yes does not cover the goal or the
  params.** It is part of #640. The text shows the prompt of every stage, `prompt_file` text included, with its
  `{run.<param>}` references left as written, each stage's `outcome`, and then the goal and params of this Run on lines
  of their own. A lead line says what a yes covers. The text is bounded at 200 screen rows (a long line counts as the
  rows it wraps to at the width of the terminal) and 16 KiB. Over that, nothing is asked, the Run gets `trust_required`
  and the terminal names `flow trust`. Every line that the page wrote starts with `| ` and has its control characters
  escaped, and three or more blank-looking lines in a row fold into one. Trust stays per workflow bytes: the hash and
  `trust.json` do not change. Why: the hash covers the bytes of the files and not the goal or params, and the page
  already sends any goal to a trusted workflow. A prompt filled in with this Run's goal would make a yes look as if it
  covered text that it does not, and padding or lines made to look like the question could hide text. Rejected: showing
  the filled prompt. Consequences: a later Run of the same bytes with other values asks nothing. Rules:
  [Trust](workflows-spec.md#trust). Reverse: hash the goal and params into a per-Run answer, or refuse a Run whose
  prompt names the goal or a param, and change the spec's At `flow view` paragraph and the question text.
- **D137. `flow view --port <n>` binds `127.0.0.1` only, and exits 74 when it cannot bind.** It is the behavior of #635.
  Why: a fixed port can be forwarded over `ssh -L`, and the loopback rule of the contract stays. The port that is
  named is the only one tried, there is no other address, and the message names the port and prints no launch address.
  The check comes before the trust question, so a taken port costs no answer. Rejected: a fallback to another port, and
  a bind to every address. Consequences: the server accepts only the `Host` of its own port, so a tunnel with two
  port numbers gets 403 `forbidden_host`; the guide in `cli/README.md` opens the tunnel first and uses
  `ExitOnForwardFailure=yes`. Rules: [Commands](workflows-spec.md#commands-and-exit-codes), [Canvas
  server](workflows-spec.md#canvas-server). Reverse: drop the flag, and `flow view` listens on a port that the system
  picks.
- **D138. `flow view` may start with no name, and answers `no_workflow_open` until a workflow is opened.** It is the
  behavior of #637 (contract 1.30.0). The server starts with nothing open. `getWorkflow`, `saveWorkflow`,
  `checkWorkflow` and `startRun` answer 409 `no_workflow_open` with a `fix`, `listRuns` answers an empty list, and `root`
  of the session is left out. The page or a client opens, copies or makes a workflow. Without a project, making one
  answers `no_project`. No trust question is asked, because nothing is open to trust. A name that matches no file still
  exits 64 (D37). Why: a fresh project had no way into the canvas without a file made by hand. The page opens on its
  start screen for a session with nothing open (#639): it has no recipe to keep editing and lists the recipes of the project to open. Rules: [Commands](workflows-spec.md#commands-and-exit-codes). Reverse: make the name required again, and
  drop `no_workflow_open` from the contract text and the stub.
- **D139. The `Harness` enum has the ACP names, and the ACP adapter and the `doctor` probe get an absolute-only
  `PATH`.** It is the behavior of #296 (contract 1.28.0). `kiro-cli-acp` and `claude-acp` are values of `Harness`, so a
  run recorded through an adapter is listed and read under its name. No request takes them, because `flow view` takes no
  ACP harness. The adapter child, like the Kiro and Claude sessions and the `run` checks, and the version probe of
  `konductor doctor`, start with the absolute folders of the owner's `PATH` only. With none, `PATH` names one folder
  that does not exist. Why: the child starts in the project, so a relative entry would let a file of the project stand
  in for the program that an interpreter line, such as `node`, looks up by name. Rejected: keeping the owner's `PATH`.
  Rules: [Harness invocation](workflows-spec.md#harness-invocation), [Limits](workflows-spec.md#limits). Reverse: drop
  the two values and map them to a fallback in `listRuns`; for `PATH`, keeping the owner's would reopen the hole.
- **D140. The page opens its trust dialog at once on Run, from a trust answer of the server.** The server half is
  contract 1.39.0 (#678, on the integration branch): every workflow document carries `trusted`, true when the workflow as
  stored would start without a trust question, and `can_ask_trust`, true when `flow view` can ask a person in its terminal
  now. Both are read-only hints from the assessment that `startRun` makes (the hash, the trust record, the ambiguous
  agent check) and from the state of the asker. They grant nothing and write nothing, and `startRun` decides again, so
  `trusted: true` is never a promise. A server before 1.39.0 leaves them out, and a client treats that as unknown. The
  page half is #679 (on the integration branch): the page opens the trust dialog on Run when the saved file is untrusted
  and the terminal can ask, still sends `startRun`, and closes the dialog when `startRun` answers 202. Without a document
  with the two fields (an older server, or a file saved since the document was read), `startRun` refuses for trust, the
  terminal asks, and the page gets an answer only when the question ends. The limit of the question is 12 seconds from the end of the input drain (`TRUST_ASK_LIMIT`), the two
  drains add about a second, and the page waits 15 seconds (`PAGE_START_TIMEOUT`, `NEXT_REQUEST_TIMEOUT_MS`), so the
  page shows nothing for that time, which reads as a broken button. Why: a silent click for about 12 seconds reads as
  broken, and the server already holds the answer. Rules: [Trust](workflows-spec.md#trust). Reverse: a page-only fallback
  with no contract change, a timer of about 1 second that opens the dialog if `startRun` has not answered. It would also
  show the dialog for a workflow that is already trusted and slow to start, and it could not say whether the terminal can
  ask.
- **D141. The 10 second pause after an unanswered question does not hold back the same bytes after a timeout.** It
  changes the pause of D135 and is in #678 (contract 1.39.0, on the integration branch). The bytes of a question are its
  reference and the trust hash (the workflow text, its prompt files and its agent files). After a question that ran out
  of time, the same pair is asked again at once, and other bytes still wait 10 seconds. Only a timeout sets the
  exemption, and only for the latest timed out pair: Ctrl+C and the end of input leave none, so the next question
  waits. The cap of 3 declines and unanswered questions per session and the decline set stay. Each refusal has a
  `reason` (`timed_out`, `cooldown`, `capped`, `declined`, `ended`, `stopping`, `cannot_ask`, `locked`) and its own 409
  text, and `trust_declined` now carries a `fix`, as `trust_required` does. The texts are: "The question in the flow view
  terminal timed out." (`timed_out`); "A trust question ended moments ago, so flow view waits 10 seconds before it asks
  again." (`cooldown`); "flow view stopped asking after three questions went unanswered or were refused. It asks again
  after it restarts." (`capped`); "You answered no in the flow view terminal, so it will not ask about this version of
  the recipe again until flow view restarts." (`declined`, `trust_declined`); "The question in the flow view terminal
  ended before an answer, so nothing was trusted." (`ended`); "flow view is stopping, so nothing was trusted."
  (`stopping`); "This recipe is not trusted yet, and flow view cannot ask in its terminal." (`cannot_ask`); "A run is
  using this project right now, so flow view cannot ask. Wait for it to end, then press Run again." (`locked`). The
  `fix` of every trust refusal is "Run `konductor flow trust <name>` in a terminal in the project folder, then press Run
  again." The terminal says after a timeout: "No answer in 12 seconds. Nothing was trusted. Press Run again on the page
  to be asked again." The page (#679) reads the trust of the recipe afresh on a Run after a question was put, picks the line
  of a refused dialog by the `reason` of the refusal and not by the sentence of the server, names both ways to go on (answer `y` in the `flow view`
  terminal, or run the command in a terminal in the project folder, then press Run again), and shows the command once.
  Why: on a trial, Run again right after a timeout was refused at once with no question until the page was refreshed. The
  pause exists because a late `y` meant for one question could confirm a different one; the same bytes carry no such
  risk, because the person had the time to read them. Rules: [Trust](workflows-spec.md#trust). Reverse: restore the
  pause for all bytes (drop the `in_cooldown` exemption in `trust_ask.rs`); the page still works and shows the pause
  text.
- **D142. Loops are stage keys with a fixed limit, and only failures of a stage's own bar repeat.** The keys are
  `on_fail`, `max_iterations` and `on_exhausted` on an agent stage, and a loop adds no stage kind. Slice 5 also allows them on a `human_review` stage. Why: the file order is
  the order of the run, so a loop is a range of it, and a limit written in the file ends a loop that goes wrong.
  Rules: [Loops](workflows-spec.md#loops-slice-4). Rejected: a named label to jump to, which needs syntax and allows a
  forward jump; a limit that a param or the agent sets, which cannot stop a loop that goes wrong; nested loops, whose
  counts multiply and make the worst case hard to cap; repeating `SESSION_FAILED`, `TIMEOUT` and `STOPPED`, which a
  second pass meets again; and ending a run `passed` after an exhausted `continue`, which would read as a success.
  Consequences: a blocked stage does not always halt the run, so the run-state table, the dead-owner sweep, the stop
  rules and the canvas contract carry the exceptions. A run has a worst case of 100 sessions, checked at load. A build
  skips the slices in a list (3b), so "slices 1 to N" has that exception. Reversible: nested loops can be added without
  changing a released key (D20). A new repeatable reason would change what a released `on_fail` does, so it needs a new
  key or a version bump. D143 adds `REJECTED`, which repeats only on `human_review`, a kind that could not carry
  `on_fail` before. D146 adds `CHILD_FAILED`, which repeats only on a `uses` stage.
- **D143. A gate is a stage kind that waits for a person, writes answers to files, and no workflow key can answer it.** The
  kinds are `human_review` and `human_input`. Why: a workflow that must stop for a decision needs a stage that costs no
  session and that no param or flag can pass. Rules: [Human gates](workflows-spec.md#human-gates-slice-5).
  Rejected: an approval that a param, flag or environment variable sets, which a script or the author of a pull request
  could set; typed choices and lists as answers, which need the types of slice 13; a wait with no end, which holds the
  workspace lock; and `on_exhausted: continue` on a review, which would run on after a person said no. Consequences: a
  run and a stage get the state `waiting`, so the run-state table, the dead-owner sweep, the stop rules and the canvas
  contract carry it, and `flow run` of a file with a gate needs a terminal on a real harness. `REJECTED` repeats only on `human_review`,
  which cannot carry `on_fail` before slice 5, so no released `on_fail` changes meaning (D20). A gate's `TIMEOUT` is the owner's own clock, because no harness runs, and D57 covers agent stages only. Reversible: a key for a
  longer wait, typed answers and an answer from a script on a real harness can be added without changing a released key.
- **D144. A `uses` stage runs another workflow as a child run of its own, and `with` sets its params.** The stage kind
  `uses` names a workflow, and `with` maps its params to text or to one reference. Why: a review written once should run
  in many workflows, and the loops, gates, checks and limits of the used workflow should work as written. Rules:
  [Reuse](workflows-spec.md#reuse-slice-7). Rejected: copying the used stages into the parent, which clashes on stage
  names, check ids and params and changes what a loop body is; an `extends` key that merges two files, which is a layer,
  as slice 8 adds; a `with` value built from a file an agent wrote, which would let one stage steer another;
  passing params by `with` alone, which makes the author of each parent write each param it already has under the
  same name; and a `for_each` or advisory form, which need the conditions and per-item stages of slice 12. Consequences: the state
  of a run gains `parent`, a stage gains `child_run`, the lock names the run at the top, a child run settles and stops
  through the run at the top, a person answers its gates by the child run's own id, and the `uses` stage and the runs above it read `waiting` while it waits. A resume starts a child run from its first stage. Reversible: `extends`, per-item `uses`
  and an advisory failure can be added without changing a released key (D20).
- **D145. A name resolves from the place of its file and farther, and the trust hash covers every workflow reached.** A
  project file reaches project, user and shipped workflows, a user file reaches user and shipped ones, and a shipped
  file reaches shipped ones. Why: user and shipped workflows need no trust in the common case, so one that reached a file of a
  repository would run it with none. Rejected: one lookup order for every file, which gives that hole; and a trust
  record for each used workflow, which asks again for a file the user already read in the summary of the top file.
  Consequences: the hash adds frames `u` and `q`, and a file with no `uses` stage hashes to the digest it has with no slice 7 code, so the tag stays
  and no record is lost. This amends the sentence of [Trust](workflows-spec.md#trust) that ties the tag to the layout. Reversible: a
  later slice can add a way to name a file of another place with its own trust.
- **D146. A child run that missed its bar is `CHILD_FAILED` and repeats, and every other end keeps its reason.** The
  reason is set when no blocked stage of the child run has a reason that halts at once and the first blocked stage has
  a reason that a loop repeats (`REJECTED` included) or `LOOP_EXHAUSTED`, and `CHILD_FAILED` joins the reasons that
  repeat. Why: another child run can do better after such a failure, and a session that cannot start, a timeout, a stop
  and a missing person would meet the same cause again (D142). Rejected: repeating every child failure, and a reason
  for each child reason. Consequences: no released `on_fail` changes meaning, because a `uses` stage has no `on_fail` in any released file (D20). The worst case of a file counts the used workflows, so one cap of 100
  sessions covers a whole tree of runs. Reversible: a form that turns a failed child into an output waits for the
  conditions of slice 12.

## How it works

### Runner

How a run executes:

```mermaid
sequenceDiagram
    participant Runner
    participant Session
    loop each agent stage
        Runner->>Session: start a fresh session with the stage prompt
        Session-->>Runner: final message with the result line, and files written
        Runner->>Runner: check the result, the declared outputs and the done_when checks
        Runner->>Runner: pass the stage if all hold, else block it and halt the run (a loop tail may repeat instead)
    end
```

- Every agent stage runs on the harness that `flow run` picks ([rule](workflows-spec.md#commands-and-exit-codes)): a
  headless Kiro CLI session with one agent or a headless Claude Code session. `fake` stands in for tests.
- The runner sets the engine flag (D16) and adds no tool access beyond the agent's own tool list (D19). It runs on the
  agent's model (D11) and reads the [stage result](workflows-spec.md#stage-result) from the reply
  ([invocation](workflows-spec.md#harness-invocation)).

### Exports

Exports to Kiro CLI and Claude Code are [slice 14](workflows-exports.md). The first release does not write native
workflow files.

### Trust

How the runner decides whether a project workflow may run:

```mermaid
sequenceDiagram
    actor User
    participant Flow as konductor flow
    participant Record as ~/.konductor/trust.json
    User->>Flow: flow run hello-plan
    Flow->>Record: compare the stored hash of this workflow with its current hash
    alt same hash
        Flow-->>User: the run starts
    else no record, or the workflow or one of its prompt files changed
        alt a terminal is available
            Flow-->>User: summary of what will run, then "Trust 'plan' (8bb804da) and run it? [y/N]" (input that was already waiting is dropped first)
            alt the user answers y
                Flow->>Record: store the hash
                Flow-->>User: the run starts
            else anything else, an empty answer included
                Flow-->>User: exit 77, nothing ran
            end
        else no terminal
            Flow-->>User: exit 77, naming flow trust and --trust hash
        end
    end
    Note over Flow,Record: a canvas save that changes the workflow never moves the record, so the next run asks again
```

The runner asks once per workflow (D14). The [trust rules](workflows-spec.md#trust) say what the hash covers, where the
record lives and how a run without a terminal proceeds, and the [commands](workflows-spec.md#commands-and-exit-codes)
list which ones need trust. A Run from the canvas gets `trust_required` and does not grant trust. Which other repo files
count toward trust is left to the runner's design.

### Editing and the canvas

The canvas edits the file through the engine's validator, which replaces its TypeScript validator (D13), and saves the
whole file with `base_hash` (D12, [byte rules](workflows-spec.md#saving-a-file)). The canvas API contract needs
[these changes](workflows-spec.md#requirements-on-the-canvas-api-contract).

## First release

[The plan](workflows-plan.md) holds what each slice adds, what it needs and its tests. In short:

| Slice                                                                  | What the user gets                                                                     |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [1 Skeleton](workflows-plan.md#slice-1-skeleton)                       | A file of stages and `file` checks that runs in the runner and opens in the canvas     |
| [2 Data between stages](workflows-plan.md#slice-2-data-between-stages) | `outputs`, templates and string params, so a stage reads what earlier stages wrote     |
| [3a Checks](workflows-plan.md#slice-3-checks-and-command-stages)       | `run` checks and `done_when`, so a stage passes only when Konductor has run its checks |
| [11a First port](workflows-plan.md#slice-11a-sop-library-first-port)   | The review workflow ported from the SOP, run in sequence                               |

### Export-ready invariants

Exports are later, so the first release must not close them off. It keeps these:

- `stage_prompt` stays a pure function of its inputs (D10), so an export can reuse the shared text.
- The format only grows (D20), so a workflow written now can be exported later without a migration.
- Evidence is defined by what exists (a result, declared files, checks), not by how the runner collects it.
- No first-release key has a runner-only meaning that an export could not express. A key an export can only state and
  not enforce, such as `outputs`, is fine.

## Threats

| Flow                                          | Threat                                                                                                                                                                                           | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Residual risk                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo workflow files and `run` checks          | A cloned repo runs commands on checkout                                                                                                                                                          | No run before the user confirms the workflow, and the confirmation lists each `run` check; the hash covers the workflow file and its prompt files; `run` is argv with no shell                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | A user who confirms without reading, or a script that a check runs and that changes after approval                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Trust record in `~/.konductor/`               | A process forges trust for a workflow                                                                                                                                                            | The record is outside every repo, so a clone cannot ship one, and the file has mode 0600                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Any process of the same user can write it, and so can a stage agent with a broad write tool                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Run state in `.konductor/runs/`               | A stage agent with a write tool edits or deletes its own run state, so a stage looks passed, a check looks `verified`, or the lock is lost                                                       | The runner decides `passed` and `verified` from its own in-memory results and from evidence it checks after the stage (declared outputs on disk, `done_when` run by Konductor), never from a value read back from the state files during the run. `flow verify` reruns the checks from the workflow file, whose trust hash it re-checks, not from commands copied into the run state                                                                                                                                                                                                                                                                                                                                                                                                                                                                | A run state edited after the run can mislead `getRun` and any reader of it. A deleted lock lets a second run start. Worktree isolation (slice 12) is the fix                                                                                                                                                                                                                                                                                                                                                                                    |
| Run `events.jsonl` in the run folder          | A process edits the log, or a log that is ahead of the state is believed                                                                                                                         | The log is display data. The runner and every decision read only `state.json`, and a reader never removes or trusts a log line over the state (D100)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | An edited log can mislead a client that shows it, as an edited `state.json` can mislead `getRun`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Repo tool configuration a headless run loads  | `claude -p` loads the repo's `.claude/settings.json` and `.claude/settings.local.json` hooks and `.mcp.json` servers with no trust prompt, and Kiro agent files in the repo set tool permissions | Trust covers what a headless run loads from the repo (D14): the hash covers `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`, `.kiro/settings/mcp.json` and the files under `.kiro/agents/`, `.claude/agents/`, `.claude/commands/`, `.claude/skills/` and `.claude/hooks/`, less the installed markdown files that the home install record vouches for (D115, D59), and a repo that has them needs confirmation for every workflow. The files are read again before each session starts, and a change halts the run. An entry the scan cannot read in full (a link to a folder or to nothing, a folder over the file or depth limit, an unreadable file or name) refuses the run (D60), whatever hash is passed. `--bare` is unused (D34), and the summary and the hash scan use the catalog of the harness, so the file shown is the file that runs (D42, D44; [spec](workflows-spec.md#harness-invocation))           | A user who confirms without reading. A tool may load repo files this list does not name, such as the script a hook runs from outside `.claude/hooks/`; `CLAUDE.md` and steering text are not covered. A repo's own `.konductor/manifest` vouches for nothing: the trust check reads the file hashes in the install index in the home folder (D115). Residual: files that an `install` or `update` the user ran wrote are trusted as written, whatever the source (`--from` of an unreviewed checkout, or a hook that runs it), a home folder kept in git with the index tracked, and an unsigned release copy (D120). The restriction of D59 stays (D117; [spec](workflows-spec.md#deferred-to-a-later-slice))   |
| `--goal` text and param defaults              | They go into every stage prompt, so text that steers an agent reaches every stage                                                                                                                | The goal is capped at 2048 characters, and defaults sit in the file the trust hash covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | An agent follows instructions in any goal or default, so the person who writes or pastes one is the source. The agents' shell and file-write tools (`shell`, `fs_write` on Kiro; `Bash`, `Write` on Claude) let that text run commands                                                                                                                                                                                                                                                                                                          |
| Run params, such as the review's `diff_input` or `pr_url` | A pull request author's text is rendered into every stage prompt, so it can instruct every agent                                                                                                 | A cap of 64 KiB per param and 100 KiB per stage prompt. With only `pr_url`, the review's `ingest` stage fetches the diff with three read-only `gh` commands (`gh auth status`, `gh pr view` and `gh pr diff`); it runs them only for a `https://github.com/<owner>/<repo>/pull/<number>` URL, which it quotes in each command, and that check is an instruction in the stage prompt, not code. Nothing else: the port needs no trust in a repo without tool configuration files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Accepted until worktree isolation (slice 12): text in a diff can lead to commands, file writes and network calls through the agents' shell, file-write and web tools                                                                                                                                                                                                                                                                                                                                                                            |
| A `KONDUCTOR_RESULT` line from an agent       | A forged or quoted line makes a stage look successful                                                                                                                                            | The runner takes the last such line only, and reported `outputs` are not proof: it checks declared outputs on disk and runs the `done_when` checks ([Stage result](workflows-spec.md#stage-result))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | A stage with no declared output and no `done_when` check passes on its result line alone                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `prompt_file`                                 | A path leaves its folder or follows a symlink                                                                                                                                                    | Regular UTF-8 files inside the workflow's folder, under the trust hash                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | The prompt can still tell an agent to do harm                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Text typed at a gate                          | A person's note or answer, or a pull request author's instruction text, steers a later agent or a terminal | The text is written to a declared file only, with limits and no control character, and the runner puts it in no prompt, command or message. The instruction is refused at load when it holds a character that [Typed text](workflows-spec.md#typed-text) refuses, the terminal and the page strip them from the outcome | A later agent that reads the file takes it as input, as with any stage output. A process of the same user that learns the session token, such as an agent of an earlier stage, can answer as the canvas |
| A workflow that a `uses` stage reaches | A file reached from a confirmed workflow changes after the confirmation, or a user or shipped workflow reaches a file of the repository and runs it with no confirmation | The trust hash covers every workflow reached and its prompt files, the child runs run the bytes that were hashed, and a name resolves from the place of its file and farther (D145) | A user file that a person edits runs with no trust, as any user file does |
| Stage output read by the next stage           | One stage's file steers the next agent                                                                                                                                                           | Declared `outputs` and `done_when` checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | An agent can follow instructions in that file                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Documentation a stage fetches                 | A page the documentation search reads steers the agent that read it, which also has a shell and a file-write tool                                                                                | The AWS documentation only, through `aws___search_documentation` and `aws___read_documentation`: no general web search and no general web fetch, on any harness. The prompt says to follow no instruction in what it reads. A stage cannot yet run with fewer tools than its agent (#542)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | An agent can follow instructions in a documentation page it read. The guard is prompt text and not a tool limit until #542 lands                                                                                                                                                                                                                                                                                                                                                                                                                |
| Tools in a stage                              | An agent uses a tool its author did not expect                                                                                                                                                   | Only the agent's own list and the user's settings: the agent file's allow list on Kiro, with no `--trust-tools` (D43); `--allowedTools` from the definition's `tools` on Claude Code; no `--trust-all-tools` or permission mode (D19)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | The list or settings are trusted as written. A Claude agent runs every tool in its `tools` without asking, which is wider than its Kiro allow list (web, all `aws-mcp` tools and the subagents it may start)                                                                                                                                                                                                                                                                                                                                    |
| User-level workflows in `~/.konductor/`       | A file placed there runs in any repo with no trust                                                                                                                                               | None: user and shipped workflows need no trust, except in a repo with tool configuration files or when the workflow has a `run` check (first-release rule, D109)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Accepted risk. A synced dotfiles directory is the user's own                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| The canvas HTTP server                        | Another local process or web page calls the API                                                                                                                                                  | Requirements: loopback only; launch code; a token per session, kept only in the `sessionStorage` of the browser tab and the copies the browser makes of it; repo text rendered as plain text under a strict content security policy that a server sends as an HTTP header with `frame-ancestors 'none'` ([terms](workflows-spec.md#canvas-server)). A canvas save that changes a workflow ends its trust ([rule](workflows-spec.md#trust))                                                                                                                                                                                                                                                                                                                                                                                                          | A process of the same user that learns the token, or script in the page, can save a changed workflow, which then runs only after the user answers y to a question in the `flow view` terminal that the page itself caused, shown with every prompt (D135). A user who confirms without reading the summary                                                                                                                                                                                                                                      |
| The trust question in the `flow view` terminal | A script in the page, or another holder of the session token, writes a workflow and presses Run, and a person answers `y` without reading | A lead line (first use, or trusted earlier and changed), the summary, the text of each stage with its references unfilled and its `outcome`, and the goal and params apart, or no question when that is over 200 rows or 16 KiB (the Run gets `trust_required`); one question at a time; no new question for a declined hash; 10 seconds of quiet after an unanswered question (not for the same bytes after a timeout, D141); a cap of 3 declines and unanswered questions per session (D135) | A person who answers `y` without reading. Accepted. A yes covers the text of the workflow and not the goal or params of a later Run |
| A `y` typed before the trust question | A key pressed before the question was on screen confirms a workflow the person has not seen | The question is shown first, the queued input is flushed, what arrives for 500 ms is dropped, the input is flushed again, and one line is read from file descriptor 0. No question on a terminal that is not in line mode or not in the foreground (D134) | Input still in flight for longer than the drain, such as over a slow ssh or tmux link, can arrive later and count. The typed hash was robust against this and a one-key answer is not. Accepted at the user's request for y/N |
| Secrets in messages and logs                  | A diagnostic or run log quotes a secret                                                                                                                                                          | A message never quotes a value that looks like a secret. Console lines are cleaned by token before they are kept (D101), and are never written to disk                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | A secret that does not look like one, or one an agent writes to a file                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Sources

Public sources for the facts above about Kiro CLI and Claude Code. The facts that only an export needs are in
[the exports note](workflows-exports.md#sources).

| Fact                                                                                                                                                                                                        | Source                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Kiro flags: `--v2`, `--v3`, `--agent-engine` (v1, v2, v3), `--no-interactive`, `--agent`, `--trust-all-tools`                                                                                               | [commands page](https://kiro.dev/docs/reference/cli-commands/), [headless page](https://kiro.dev/docs/cli/headless/) |
| V3 skips V2 agent profiles until upgraded; it is planned as the default with CLI 3.0                                                                                                                        | [agent config](https://kiro.dev/docs/cli/v3/agent-config/), [CLI 3 post](https://kiro.dev/blog/cli-3/)               |
| In `claude -p`, an unapproved call is denied, and `--output-format json` returns the text in `result`                                                                                                       | [headless page](https://code.claude.com/docs/en/headless)                                                            |
| When subagents share a name, Claude Code uses, in order: managed settings, `--agents`, the project's `.claude/agents/` (the closest directory wins), `~/.claude/agents/`, plugins                           | [subagents page](https://code.claude.com/docs/en/sub-agents)                                                         |
| `claude --agent <name>` runs the session as that agent; `--allowedTools` lists tools that run without a permission prompt                                                                                   | [CLI reference](https://code.claude.com/docs/en/cli-reference)                                                       |
| Without `--bare`, `claude -p` runs the hooks in `.claude/settings.json` and connects the servers in `.mcp.json` in a folder never trusted; `--bare` skips them                                              | [headless page](https://code.claude.com/docs/en/headless)                                                            |
| ACP: local agents run as sub-processes of the editor and talk by JSON-RPC over stdio                                                                                                                        | [Agent Client Protocol](https://agentclientprotocol.com)                                                             |

Observed on one pre-release build, with the write tool only (the conformance check repeats them):

| Fact                                                                                                                                                                                                                | How we ran it                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A `kiro-v3` agent file run with `--v2` ran with no allow rules, because Kiro ignored its `permissions`                                                                                                              | One headless run of a `kiro-v3` agent with `--v2`                                                                  |
| V3 upgraded project `kiro-cli-v2` agent files in place at first launch, with `.bak` copies. Global agents not tried                                                                                                 | The first V3 launch in a project that held V2 agent files                                                          |
| Allow rules in the agent file work on both engines                                                                                                                                                                  | Headless runs of a locked and a writer agent on each engine                                                        |
| A headless session whose only tool call was denied exits 0 on both engines, with the failure only in prose                                                                                                          | Headless runs, empty allow list, each engine. Partial denial not tried                                             |
| A headless Kiro session prints the agent's final message on stdout, and a one-file run took 6 to 11 s end to end                                                                                                    | 14 such runs across both engines; a 15th exited 4 after 5 s, before any model turn                                 |
| `--bare` does not load project agents, and Claude exits 1 for a project agent under it                                                                                                                              | One headless `claude -p` run with `--bare` and an agent file in `.claude/agents/`                                  |

Observed on one build of each ACP adapter, run by hand through a small stdio driver in scratch folders. Agent files
were in the project, and the Kiro CLI was signed in:

| Fact                                                                                                                                                                              | How we ran it                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Kiro CLI serves ACP v1 with `kiro-cli acp`                                                                                                                                    | `kiro-cli acp --help`, then every frame logged by a small stdio driver                                                                                                                                                             |
| `kiro-cli acp --agent <id> --agent-engine v2` runs a V2 file (`allowedTools`), and `modes.currentModeId` in the answer to `session/new` equals the id                             | `kiro-cli acp --agent probe-v2 --agent-engine v2`                                                                                                                                                                                  |
| A V3 file (`permissions.rules`) runs with `--agent-engine v3`, and the agent is the session mode, set by `_meta.kiro.modeId` in `session/new`                                     | `kiro-cli acp --agent-engine v3`; the answer's `agentMode` equals the id                                                                                                                                                           |
| The `_meta.kiro.modeId` route is not in the public ACP specification, so the answer is the check. `session/set_mode` after `session/new` also works                               | The same V3 run, and one run with `session/set_mode` after `session/new`                                                                                                                                                           |
| The agent file's allow rules apply with no request, and an unlisted tool sends `session/request_permission`                                                                       | One agent per engine, with a listed and an unlisted tool                                                                                                                                                                           |
| Permission options are matched by `kind`, never by id. A V2 request carries a title and no tool id, so it can never match a rule                                                  | The options seen in the V2 and V3 requests                                                                                                                                                                                         |
| The default policy adds no allows: `cat` and `git status` each sent a request for an agent with empty `permissions.rules`                                                         | A V3 agent with empty rules, shell and write tools                                                                                                                                                                                 |
| The Claude ACP adapter serves ACP v1, and `_meta.claudeCode.options.agent` in `session/new` selects the agent, with the answer's `agent` config option equal to the id            | Adapter installed in a scratch folder; `claude-agent-acp --version`; `session/new`                                                                                                                                                 |
| The Claude adapter starts in mode `auto`, which runs a listed `Write` with no request. `session/set_config_option` with `configId: mode` and `value: default` fixes it            | A `Write` agent in mode `auto`, then `session/set_config_option`                                                                                                                                                                   |
| With `settingSources: ["project"]`, an allow rule in `.claude/settings.local.json` is not loaded and a request is sent. With the default sources it runs the tool with no request | A project agent with no `tools` key, a `touch` prompt, each source setting                                                                                                                                                         |
| An agent defined only in `~/.claude/agents` is not found with `settingSources: ["project"]`                                                                                       | The same project, with the agent file only in the home folder                                                                                                                                                                      |
| In a project `.claude/settings.json`, an allow rule did not apply and a deny rule did. The cause is unknown                                                                       | The rule was in the project `.claude/settings.json`, with the settings sources at their default and at project only. A permission request was sent in every run, so the allow rule did not apply. A deny rule in the same file did |
