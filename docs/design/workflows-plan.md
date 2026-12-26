<!-- SPDX-License-Identifier: Apache-2.0 -->

# Workflows: implementation plan

This plan is the one place that says what each slice adds, what it needs and how it is tested. The design, the
[specification](workflows-spec.md) and [the exports note](workflows-exports.md) hold the rules and the decisions (D1
and up) that this plan cites.

The first release is slices 1, 2, 3a and 11a. In slice 1, the canvas track (1a, 1b, 1b-2) and the engine track (1c to
1f-2) can run in parallel and join at 1g, which needs both tracks, real harnesses included. The release runs the review
workflow ported from the `k-adversarial-pull-request-review` SOP, in sequence, from the CLI. It writes no Kiro or
Claude native files. Those exports are slice 14.

## Slices and steps at a glance

| #    | Adds                                                                               | You can now ...                                                                                         | Needs                                |
| ---- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 1a   | Contract and stub for the first-release format                                     | Check a first-release file against the stub and see later keys named                                    | none                                 |
| 1b   | Bring the Designer and Execution UI up to the new contract                         | Edit and save a first-release workflow in the browser without losing a key, and see why a stage blocked | 1a                                   |
| 1b-2 | The multi-line prompt control and a parser-based value writer                      | Edit the prompt of a `>-` stage in the browser and find every other byte unchanged                      | 1b                                   |
| 1c   | Format and checks in Rust                                                          | Run `flow check` and `flow show` on `hello-plan.yml`                                                    | none                                 |
| 1d   | Stage prompt and the runner on the fake harness                                    | Run a workflow with `--harness fake --fake-script <path>` and get a pass or a halted run                | 1c                                   |
| 1e   | Trust                                                                              | Confirm a workflow at a prompt, be asked again after it changes, and get exit 77 with no terminal       | 1d                                   |
| 1f-1 | Process launcher, Kiro CLI adapters, Kiro conformance and the `doctor` version pin | Run `hello-plan` on Kiro CLI                                                                            | 1d, 1e                               |
| 1f-2 | Claude adapter, the tool-to-rule map and Claude's conformance checks               | Run `hello-plan` on Claude Code                                                                         | 1f-1                                 |
| 1f-3 | An optional ACP harness                                                            | Run a workflow on Kiro CLI or Claude Code through ACP                                                   | 1f-2                                 |
| 1g   | Canvas server in Rust and `flow view`                                              | Open the canvas on a real file and run it for real                                                      | 1a, 1b, 1b-2, 1c, 1d, 1e, 1f-1, 1f-2 |
| 1g-2 | The agent list, the field information, the session fields and the run history      | Open the canvas on the real server, pick an agent from a list, and see past runs                        | 1g                                   |
| 1h   | Run events: `events.jsonl` in the run folder, and live console lines               | See a run's stage changes, with times, in the order they happened, as the canvas contract reads them    | 1g-2                                 |
| 1h-2 | Stop a run: a marker file, the reason `STOPPED`, `flow stop` and `stopRun`         | Stop a held run from a terminal and from the canvas, and see the stage blocked `STOPPED`                | 1h                                   |
| 1i   | Create, library and the review workflow on the real server                         | Create a workflow in the browser, copy a shipped one, and find the review workflow by name              | 1g-2                                 |
| 1j   | Install records outside the repo                                                   | Update Konductor and not be asked again about its own files, and be asked when a `git pull` changes one | 1e                                   |
| 2    | Data between stages                                                                | Pass a file from one stage to the next and set params                                                   | 1g                                   |
| 3a   | `run` checks and `done_when`, `flow verify <run-id>`                               | Make a stage pass only when Konductor has run its checks                                                | 1g                                   |
| 11a  | First port of the review SOP                                                       | Run the adversarial review as a workflow                                                                | 2, 3a                                |
| 3b   | `intent.writes` and command stages                                                 | Run a command as a stage, and be warned about stray changes                                             | 3a                                   |
| 4a   | The loop keys and their checks in Rust                                             | Run `flow check` on a looping file                                                                      | 3a                                   |
| 4b   | Repeat lines in the prompt, pass state and events                                  | Read two passes of a stage from a run state                                                             | 4a                                   |
| 4c   | The runner repeats a body                                                          | Run a loop on the fake harness and see it end or exhaust                                                | 4a, 4b                               |
| 4d   | Contract, stub and server for loops                                                | Read passes and repeat events from `flow view`                                                          | 4a, 4b, 4c                           |
| 4e   | Loop controls and pass views in the canvas                                         | Draw a loop, run it and read each pass                                                                  | 4d                                   |
| 4f   | The slice 4 release                                                                | Send a failed stage back to an earlier one, with a limit                                                | 4c, 4e                               |
| 5a   | The gate keys and their checks in Rust                                             | Run `flow check` on a file with a gate                                                                  | 4f                                   |
| 5b   | The gate rules in the stub validator                                               | See the stub and `flow check` agree on gate files                                                       | 5a                                   |
| 5c   | The waiting status, its events and the two reasons                                 | Read a waiting run from a run state                                                                     | 5a                                   |
| 5d   | The runner waits for an answer                                                     | Run a gate on the fake harness, with a timeout and a stop                                               | 5a, 5c                               |
| 5e   | Answer limits and the answer files                                                 | Find a typed answer in its file                                                                         | 5d                                   |
| 5f   | Gates in loops                                                                     | Send a rejected review back to an earlier stage                                                         | 4c, 5e                               |
| 5g   | The terminal prompts of `flow run`                                                 | Answer a gate at the terminal                                                                           | 5e, 5f                               |
| 5h   | Resume and verify with gates                                                       | Resume a run and be asked at the gate that did not pass                                                 | 5f                                   |
| 5i   | Contract and stub run model for gates                                              | Answer a waiting stage on the stub                                                                      | 5b, 5c                               |
| 5j   | The answer route and gate view on the real server                                              | Answer a waiting stage from `flow view`                                                                 | 5e, 5h, 5i                           |
| 5k   | Gate controls in the Designer                                                      | Edit a gate that a file has in the canvas                                                               | 5i, 5j                                |
| 5k2  | Creating gates in the Designer                                                     | Draw a gate in the canvas                                                                               | 5k                                    |
| 5l1  | The page reads a waiting run                                                       | See a run that waits for a person, and stop it                                                          | 5i                                   |
| 5l2  | The waiting form in the Execution tab                                              | Answer a waiting stage in the canvas                                                                    | 5l1                                  |
| 5l3  | What a gate says when it ends                                                      | Read why a gate stopped the run                                                                         | 5l2                                  |
| 5m   | End to end on the real server                                                      | Run a workflow with gates from the canvas                                                               | 5h, 5j, 5k2, 5l3                |
| 5n   | The slice 5 release                                                                | Pause for approval or an answer                                                                         | 5g, 5m                                   |
| 6    | Parallel stages                                                                    | Run review passes at the same time                                                                      | 1g                                   |
| 7a   | The `uses` stage kind and the `flow run` refusal                                   | Run `flow check` on a file with a `uses` stage, and read the `flow run` refusal                         | 5n                                   |
| 7a12 | The trust checks of a `uses` stage                                                 | Run `flow trust` on a file with an agent stage and a `uses` stage and read its one agent                | 7a                                   |
| 7a1  | The `with` values and the loop rules                                               | Run `flow check` on a file with a broken `with` value                                                   | 7a                                   |
| 7a2  | The resolver                                                                       | Resolve a project workflow from a project file in a test and read the place                             | 7a1                                  |
| 7a3  | Missing and broken targets                                                         | Run `flow check` on a file whose `uses` names a missing workflow                                        | 7a2                                  |
| 7a4  | Cycles                                                                             | Run `flow check` on a file that uses itself                                                             | 7a3                                  |
| 7a13 | Depth                                                                              | Run `flow check` on a chain of five workflows                                                           | 7a4                                  |
| 7a5  | The used workflow's `with` keys and params                                         | Run `flow check` on a file whose `with` names a key the child has no param for                          | 7a13                                 |
| 7a6  | The refusals on the real server                                                    | Read the 422 `not_available` of `startRun` on a file with a `uses` stage                                | 7a                                   |
| 7a7  | The worst case                                                                     | Run `flow check` on a file whose used workflows make the worst case 101                                 | 7a5, 7a13                            |
| 7a8  | The reach of gates                                                                 | Run `flow check` on a loop over a `uses` stage that reaches a `human_input` stage                       | 7a7, 7a13                            |
| 7b   | The stub build and the rest of the first contract version                          | Read the four `USES_` codes and the amended diagnostic rows in the contract                             | 7a8, 7a7, 7a5                        |
| 7b2  | The stub validator                                                                 | See the stub and the engine agree on the one-file cases of 7a and 7a1                                   | 7b, 7a1, 7a6                         |
| 7b4  | The stub resolver and its codes                                                    | See the stub and the engine agree on the folder cases of 7a3, 7a4 and 7a13                              | 7b2                                  |
| 7b3  | The stub reads the used workflow                                                   | See the stub corpus test and the engine agree on the cases of 7a5, 7a7 and 7a8                          | 7b4                                  |
| 7c   | Run state, events and the reason                                                   | Read a parent and its child run from run states                                                         | 7a                                   |
| 7c2  | The lock and the folders of a tree                                                 | Read a child run as live under its parent's lock                                                        | 7c                                   |
| 7d   | The trust hash of the reach                                                        | Read a `trust_hash` that changes when a used workflow is edited                                         | 7a13                                 |
| 7d2  | The trust summary and confirmation                                                 | Run `flow trust ship-feature` and read `review-code` and its agent                                      | 7d, 7a12                             |
| 7d3  | Refusals over the reach                                                            | Refuse a run at the start for a problem in a used workflow                                              | 7a5, 7d2, 7d                         |
| 7e   | The runner starts a child run                                                      | Read a parent and a passing child run from a test on the fake harness                                   | 7a8, 7c2, 7d3, 7a7                   |
| 7e2  | Params, output baseline and outcome of a child run                                 | Read a `with` value in a child's prompt on the fake harness                                             | 7e                                   |
| 7e3  | How a child run ends                                                               | Read why a child run halted on the parent's stage                                                       | 7e2                                  |
| 7e4  | A child run that cannot be made                                                    | Read `Child <name> could not be started` on a stage                                                     | 7e3                                  |
| 7e5  | Repeats                                                                            | Repeat a child run under a parent loop                                                                  | 7e4                                  |
| 7e6  | The time limits of a child run                                                     | Read `TIMEOUT` on a `uses` stage whose child session timed out                                          | 7e5, 7e3                             |
| 7e7  | Waiting                                                                            | Read a parent as waiting while its child's gate waits                                                   | 7e6, 7e5                             |
| 7e8  | Stop and the dead owner                                                            | Stop a parent from the id of its child run                                                              | 7e7                                  |
| 7f   | Resume and verify                                                                  | Resume a run and start the used workflow again                                                          | 7e8, 7d2                             |
| 7e9  | `flow run` of a workflow that uses another                                         | Run `ship-feature` from the terminal                                                                    | 7e8, 7f, 7d2                         |
| 7g   | The contract for the stage kind                                                    | Validate a `uses` stage against the contract                                                            | 7b3, 7b2                             |
| 7g2  | The contract for reuse documents                                                   | Validate a workflow document with a `uses` stage against the contract                                   | 7g                                   |
| 7g3  | The contract for child runs                                                        | Validate a fixture child run against the contract                                                       | 7g2, 7c                              |
| 7g4  | The stub serves reuse workflow documents                                           | Read the `used` map of a `uses` stage on the stub                                                       | 7g2, 7b3                             |
| 7g5  | The stub reads child runs                                                          | Read a fixture child run on the stub                                                                    | 7g3, 7g4                             |
| 7g6  | The stub runs and acts on child runs                                               | Answer a gate of a child run by its id on the stub                                                      | 7g5                                  |
| 7g7  | The `used` map in the check answer                                                 | Read the `used` map in `flow check --json ship-feature`                                                 | 7a8, 7g4                             |
| 7h   | The real server's workflow routes                                                  | Read the `used` view of a `uses` stage from `flow view`                                                 | 7a6, 7d, 7g4, 7g7                    |
| 7h2  | The real server reads child runs                                                   | Read a child run from `flow view`                                                                       | 7e9, 7f, 7g5, 7h                     |
| 7h3  | The real server starts and resumes reuse runs                                      | Start a run of a workflow that uses another from `flow view`                                            | 7h2, 7g6                             |
| 7h4  | The real server acts on child runs                                                 | Answer and stop a child run by its id from `flow view`                                                  | 7g6, 7h3                             |
| 7i   | The page reads reuse documents                                                     | Read a `uses` stage and its `used` entry in a unit test of the page                                     | 7g2                                  |
| 7i2  | The Workflow stage and its picker                                                  | Add a Workflow stage in the canvas                                                                      | 7g, 7h, 7i                           |
| 7i3  | The `with` rows                                                                    | Fill a `with` row in the canvas and read the YAML                                                       | 7i2                                   |
| 7i4  | Loop choices, the graph node and Open                                              | Draw a loop over a Workflow stage and open its used workflow                                            | 7i3, 7i2                             |
| 7j   | The child-run link                                                                 | Follow a stage into its child run in the canvas                                                         | 7g, 7h4, 7i2                          |
| 7j2  | What a `uses` stage says when it ends                                              | Read why a `uses` stage stopped the run                                                                 | 7j                                   |
| 7k   | The release build                                                                  | Run one workflow from a stage of another                                                                | 7e9, 7i4, 7j2, 7i3                   |
| 7k2  | The release guides                                                                 | Read reuse in the user guide and the canvas guide                                                       | 7k                                   |
| 8    | Layers and patches                                                                 | Change a shipped workflow without copying it                                                            | 7k                                   |
| 9    | Canvas patch editing                                                               | Edit a shipped workflow in the canvas                                                                   | 8                                    |
| 10   | Customization in chat                                                              | Ask the agent to adapt a workflow                                                                       | 8                                    |
| 11b  | Later SOP ports and `fallback_sop`                                                 | Run more SOPs as workflows                                                                              | 11a, 2 to 7k                         |
| 12   | Runner-only features                                                               | Use conditions, per-item stages, a budget and worktrees                                                 | 4f, 6                                |
| 13   | The [planned keys](workflows-spec.md#planned-keys-slice-13)                        | Set `effort`, per-stage `model` and typed params                                                        | 2                                    |
| 14   | Exports (14a Kiro, 14b Claude, 14c conformance)                                    | Write native Kiro and Claude files with `flow build`                                                    | 2, 3a                                |

## Order and dependencies

The table above is one valid order. These are the dependencies. A Why sentence that begins "Ordered after X" marks the edge to X as
order only, and every other edge is a code need: no step reaches code through an order-only edge, and a step reaches
the code it reads through code needs alone:

```mermaid
flowchart LR
    s1a["1a"] --> s1b["1b"]
    s1b --> s1b2["1b-2"]
    s1c["1c"] --> s1d["1d"]
    s1d --> s1e["1e"]
    s1d & s1e --> s1f1["1f-1"]
    s1f1 --> s1f2["1f-2"]
    s1f2 --> s1f3["1f-3"]
    s1a & s1b2 & s1c & s1e --> s1g["1g"]
    s1f2 --> s1g
    s1g --> s1g2["1g-2"]
    s1g2 --> s1h["1h"]
    s1h --> s1h2["1h-2"]
    s1g2 --> s1i["1i"]
    s1e --> s1j["1j"]
    s1g --> s2["2"]
    s1g --> s3a["3a"]
    s2 & s3a --> s11a["11a"]
    s3a --> s3b["3b"]
    s3a --> s4a["4a"]
    s4a --> s4b["4b"]
    s4a & s4b --> s4c["4c"]
    s4a & s4b & s4c --> s4d["4d"]
    s4d --> s4e["4e"]
    s4c & s4e --> s4f["4f"]
    s4f --> s5a["5a"]
    s5a --> s5b["5b"]
    s5a --> s5c["5c"]
    s5a & s5c --> s5d["5d"]
    s5d --> s5e["5e"]
    s4c & s5e --> s5f["5f"]
    s5e & s5f --> s5g["5g"]
    s5f --> s5h["5h"]
    s5b & s5c --> s5i["5i"]
    s5e & s5h & s5i --> s5j["5j"]
    s5i & s5j --> s5k["5k"]
    s5k --> s5k2["5k2"]
    s5i --> s5l1["5l1"]
    s5l1 --> s5l2["5l2"]
    s5l2 --> s5l3["5l3"]
    s5h & s5j & s5k2 & s5l3 --> s5m["5m"]
    s5g & s5m --> s5n["5n"]
    s1g --> s6["6"]
    s5n --> s7a["7a"]
    s7a --> s7a12["7a12"]
    s7a --> s7a1["7a1"]
    s7a1 --> s7a2["7a2"]
    s7a2 --> s7a3["7a3"]
    s7a3 --> s7a4["7a4"]
    s7a4 --> s7a13["7a13"]
    s7a13 --> s7a5["7a5"]
    s7a --> s7a6["7a6"]
    s7a5 & s7a13 --> s7a7["7a7"]
    s7a7 & s7a13 --> s7a8["7a8"]
    s7a8 & s7a7 & s7a5 --> s7b["7b"]
    s7b & s7a1 & s7a6 --> s7b2["7b2"]
    s7b2 --> s7b4["7b4"]
    s7b4 --> s7b3["7b3"]
    s7a --> s7c["7c"]
    s7c --> s7c2["7c2"]
    s7a13 --> s7d["7d"]
    s7d & s7a12 --> s7d2["7d2"]
    s7a5 & s7d2 & s7d --> s7d3["7d3"]
    s7a8 & s7c2 & s7d3 & s7a7 --> s7e["7e"]
    s7e --> s7e2["7e2"]
    s7e2 --> s7e3["7e3"]
    s7e3 --> s7e4["7e4"]
    s7e4 --> s7e5["7e5"]
    s7e5 & s7e3 --> s7e6["7e6"]
    s7e6 & s7e5 --> s7e7["7e7"]
    s7e7 --> s7e8["7e8"]
    s7e8 & s7d2 --> s7f["7f"]
    s7e8 & s7f & s7d2 --> s7e9["7e9"]
    s7b3 & s7b2 --> s7g["7g"]
    s7g --> s7g2["7g2"]
    s7g2 & s7c --> s7g3["7g3"]
    s7g2 & s7b3 --> s7g4["7g4"]
    s7g3 & s7g4 --> s7g5["7g5"]
    s7g5 --> s7g6["7g6"]
    s7a8 & s7g4 --> s7g7["7g7"]
    s7a6 & s7d & s7g4 & s7g7 --> s7h["7h"]
    s7e9 & s7f & s7g5 & s7h --> s7h2["7h2"]
    s7h2 & s7g6 --> s7h3["7h3"]
    s7g6 & s7h3 --> s7h4["7h4"]
    s7g2 --> s7i["7i"]
    s7g & s7h & s7i --> s7i2["7i2"]
    s7i2 --> s7i3["7i3"]
    s7i3 & s7i2 --> s7i4["7i4"]
    s7g & s7h4 & s7i2 --> s7j["7j"]
    s7j --> s7j2["7j2"]
    s7e9 & s7i4 & s7j2 & s7i3 --> s7k["7k"]
    s7k --> s7k2["7k2"]
    s7k --> s8["8"]
    s8 --> s9["9"]
    s8 --> s10["10"]
    s4f & s6 --> s12["12"]
    s2 --> s13["13"]
    s2 & s3a --> s14["14"]
```

| Step | Needs                                | Why                                                                                                                                                        |
| ---- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1a   | none                                 | It changes a contract file and a stub. Neither needs Rust.                                                                                                 |
| 1b   | 1a                                   | 1b changes the Designer and Execution tabs to the new contract, so it needs only 1a.                                                                       |
| 1b-2 | 1b                                   | 1b-2 adds the prompt control to the Designer tab that 1b brings up to the contract, so it needs 1b.                                                        |
| 1c   | none                                 | It needs the spec and `hello-plan.yml`, not the canvas.                                                                                                    |
| 1d   | 1c                                   | The runner reads a checked workflow.                                                                                                                       |
| 1e   | 1d                                   | `flow run`, which 1d adds, calls the trust gate. The hash covers the workflow file and its prompt files, which the format defines.                         |
| 1f-1 | 1d, 1e                               | A real harness needs the runner, and D14 forbids a run of an unconfirmed project workflow.                                                                 |
| 1f-2 | 1f-1                                 | The Claude adapter uses the launcher and the harness choice that 1f-1 adds.                                                                                |
| 1f-3 | 1f-2                                 | A third adapter behind the Harness trait. Nothing needs it. It gives Claude live output, which `claude -p` json does not.                                  |
| 1g   | 1a, 1b, 1b-2, 1c, 1d, 1e, 1f-1, 1f-2 | The server implements the six operations of the contract, checks files, starts runs on a real harness and answers `trust_required`.                        |
| 1g-2 | 1g                                   | It adds what 1g leaves out, and the page needs `stage_fields` to load. `getRunEvents` and its stub-suite skips come off in 1h.                             |
| 1h   | 1g-2                                 | The run store writes the log with each state write. The server reads it and adds live lines, and lists `getRunEvents` in `capabilities` (1g-2).            |
| 1h-2 | 1h                                   | The stop route and the tests that read the events need the log that 1h adds.                                                                               |
| 1i   | 1g-2                                 | The page can create and copy, and the real server answers 404 to all four calls. The review workflow must be reachable by name.                            |
| 1j   | 1e                                   | The trust check it changes is the one 1e adds. The install paths it writes through are already in the build.                                               |
| 2    | 1g                                   | A canvas control and an engine key ship together (D13), so the canvas must already run on the engine.                                                      |
| 3a   | 1g                                   | A check key is a canvas control and an engine key together (D13), so the canvas must already run on the engine.                                            |
| 4a   | 3a                                   | The loop keys are an engine key and a canvas control together (D13), so the canvas must already run on the engine.                                         |
| 4b   | 4a                                   | The prompt and the state it records belong to the keys that 4a loads.                                                                                      |
| 4c   | 4a, 4b                               | The runner reads the loaded keys and writes the state and events that 4b defines.                                                                          |
| 4d   | 4a, 4b, 4c                           | The contract and stub need 4a. The real server serves what 4b and 4c write.                                                                                |
| 4e   | 4d                                   | The page reads the contract and the server of 4d.                                                                                                          |
| 4f   | 4c, 4e                               | The constant moves once, when the engine and the canvas both honor the keys (D13).                                                                         |
| 5a   | 4f                                   | The keys are an engine key and a canvas control together (D13), and the build slice is 4 once 4f lands.                                                    |
| 5b   | 5a                                   | The stub reads the corpus that 5a adds.                                                                                                                    |
| 5c   | 5a                                   | The state records what the loaded keys can make wait.                                                                                                      |
| 5d   | 5a, 5c                               | The runner reads the loaded keys and writes the state of 5c.                                                                                               |
| 5e   | 5d                                   | The files are written by the wait that 5d adds.                                                                                                            |
| 5f   | 4c, 5e                               | A repeat is the runner of 4c, and the rejected review is the answer of 5e.                                                                                 |
| 5g   | 5e, 5f                              | The terminal gives the runner the answers that 5e checks, for the loops that 5f runs.                                                                       |
| 5h   | 5f                                   | A resume reads the passes and gates that 5f writes.                                                                                                         |
| 5i   | 5b, 5c                               | The contract and stub need the keys of 5b and the state of 5c.                                                                                             |
| 5j   | 5e, 5h, 5i                           | The real server serves the state of 5c, takes answers by the rules of 5e, resumes by the rule of 5h and serves the gate view.                                                    |
| 5k   | 5i, 5j                               | The Designer reads the contract of 5i and the gate view that 5j serves.                                                                                            |
| 5k2  | 5k                                   | Creating a gate writes the keys that 5k reads and edits.                                                                                                           |
| 5l1  | 5i                                   | The page reads the contract of 5i, on the stub.                                                                                                            |
| 5l2  | 5l1                                  | The form draws from the stage fields and the answer call that 5l1 reads.                                                                                   |
| 5l3  | 5l2                                  | The sentences replace the ones the form's stage shows when it ends.                                                                                        |
| 5m   | 5h, 5j, 5k2, 5l3                     | It runs the whole slice through the real server.                                                                               |
| 5n   | 5g, 5m                               | The constant moves once, when the engine, the terminal and the canvas all honor the keys (D13).                                                            |
| 7a   | 5n                                   | 7a reads the build slice that 5n sets, and the stage kind and the `flow run` refusal come first, as a gate's did in 5a.                                        |
| 7a12 | 7a                                   | The trust checks read the `uses` stage that 7a reads.                                                                                                                                                                                                                                                                                                     |
| 7a1  | 7a                                   | The `with` values and the loop rules read the `uses` stage that 7a reads.                                                                                      |
| 7a2  | 7a1                                  | Cross-file reading is a step of its own, after the rules of one file. A stage whose target 7a2 reads counts 1 for each pass, as an unread target does in 7a1. |
| 7a3  | 7a2                                  | The target codes read what the resolver of 7a2 finds, and their cases join the corpus of 7a.                                                                   |
| 7a4  | 7a3                                  | Cycles walk the workflows that 7a2 finds, in the folder-case form and target codes that 7a3 adds.                                                              |
| 7a13 | 7a4                                  | Depth counts the levels below each used workflow and is kept beside the cycles that 7a4 finds.                                                                    |
| 7a5  | 7a13                                 | The `with` keys and the child params read the used workflow that 7a2 finds, once 7a4 and 7a13 stop its cycles and depth.                                       |
| 7a6  | 7a                                   | The server refuses the `uses` files that 7a's rules read, as 5a's server refused gate files.                                                                   |
| 7a7  | 7a5, 7a13                            | Ordered after 7a5. The worst case counts the used workflows that 7a2 finds, once 7a4 and 7a13 stop cycles and depth.                                           |
| 7a8  | 7a7, 7a13                            | Ordered after 7a7. The reach of gates reads the used workflows that 7a2 finds, once 7a4 and 7a13 stop cycles and depth.                                        |
| 7b   | 7a8, 7a7, 7a5                        | The contract rows describe the engine: the `INVALID_VALUE` rows at `on_fail` and at `on_exhausted` for the reach of gates of 7a8, the `LOOP_TOO_LONG` row of the worst case of 7a7, at the `uses` value as in 7a1, and the `with` rows of 7a5. |
| 7b2  | 7b, 7a1, 7a6                         | The stub checks one file under the stub build and the codes of 7b, against the cases of 7a and the `with` and loop cases of 7a1, and holds the refusals of Run guards that name 7b2, which the real server makes from 7a6. |
| 7b4  | 7b2                                  | The stub resolver reads the `uses` kind of the stub validator that 7b2 adds, against the corpus cases that 7a3, 7a4 and 7a13 hold.                      |
| 7b3  | 7b4                                  | The stub reads the params and the worst case of the used workflow that the resolver of 7b4 finds.                                                              |
| 7c   | 7a                                   | The state fields read the stage kind that 7a adds.                                                                                                             |
| 7c2  | 7c                                   | The lock and the folders read the `parent` that 7c adds.                                                                                                       |
| 7d   | 7a13                                 | The reach of a file is what 7a2 finds, with the cycles and the depth that 7a4 and 7a13 stop.                                                                    |
| 7d2  | 7d, 7a12                             | The summary and the confirmation read the reach that 7d hashes, beside the line of a `uses` stage that 7a12 gives.                                              |
| 7d3  | 7a5, 7d2, 7d                         | Ordered after 7d2: both change the start of `run_workflow`. Start refusals read the reach of 7d and the child params that 7a5 computes.                        |
| 7e   | 7a8, 7c2, 7d3, 7a7                   | The runner needs the lock and folders of a tree, refusals made before any session, the reach of gates of 7a8, so a loop that the reach of gates refuses never runs, and the worst case of 7a7, which its tests assert.         |
| 7e2  | 7e                                   | Params, output baseline and outcome are read by the child run that 7e starts.                                                                                  |
| 7e3  | 7e2                                  | The outputs check after a child passes reads the output baseline that 7e2 records.                                                                             |
| 7e4  | 7e3                                  | The start failures block the `uses` stage as a child run that halts does in 7e3.                                                                               |
| 7e5  | 7e4                                  | Repeats test a reserve that fails on a second pass, which 7e4 adds.                                                                                            |
| 7e6  | 7e5, 7e3                             | Ordered after 7e5. The time limits hold for each session of a child run, and a child that halts blocks its `uses` stage as in 7e3.                             |
| 7e7  | 7e6, 7e5                             | Waiting reads the shared hour of 7e6, which a gate wait does not count in, in a child run that starts and repeats as in 7e5.                                   |
| 7e8  | 7e7                                  | Stop and the settle act on a tree whose runs can be waiting.                                                                                                   |
| 7f   | 7e8, 7d2                             | A resume starts a child run, and a stop can end it. `flow verify` asks the trust question with the summary of 7d2 over the reach.                              |
| 7e9  | 7e8, 7f, 7d2                         | The refusal on `flow run` lifts once a tree can run, wait and stop, with the refusal of 7f to resume a child run. `flow run` shows the trust summary and confirmation of 7d2 over the reach, with the trust checks of 7a12.     |
| 7g   | 7b3, 7b2                             | Ordered after 7b3: the contract's second version follows the stub's last check step. The stub entry joins the `uses` kind of `Stage.kind` that 7b2 adds, under the `STUB_BUILD` of 7b. |
| 7g2  | 7g                                   | The contract's workflow documents hold the `uses` stage of 7g, in the version that 7g opens, or the next one when a release is tagged between them.            |
| 7g3  | 7g2, 7c                              | The contract's runs hold a waiting `uses` stage, in the next minor version after the one that 7g2 writes.                                                      |
| 7g4  | 7g2, 7b3                             | The stub serves `scope` and the `used` map that 7g2 defines, and the stage kind of 7g, from the used workflow that the stub reads in 7b3 and 7b4.              |
| 7g5  | 7g3, 7g4                             | The stub serves the child runs that 7g3 defines, beside the documents of 7g4.                                                                                  |
| 7g6  | 7g5                                  | Runs and actions by a child run's id need the child runs that 7g5 reads.                                                                                       |
| 7g7  | 7a8, 7g4                             | 7g7 builds the `used` map from the reach of 7a8 and puts it in the check answer, with the stub of 7g4 to compare.                                                     |
| 7h   | 7a6, 7d, 7g4, 7g7                    | The workflow routes serve the `used` view that 7g7 builds and lift 7a6's refusal, as 7g4's stub cases show, with the trust hash of 7d behind the `trusted` flag of `getWorkflow`.|
| 7h2  | 7e9, 7f, 7g5, 7h                     | The server serves real child runs, which `flow run` starts from 7e9, and the runs that resume reads, with the stub cases of 7g5; the workflow of a child run is the workflow document that 7h serves. |
| 7h3  | 7h2, 7g6                             | Starting and resuming read the child runs that 7h2 serves, and run the stub cases of 7g6.                                                                      |
| 7h4  | 7g6, 7h3                             | Actions by a child run's id act on the child runs that `startRun` and `resumeRun` of 7h3 start, against the stub cases of 7g6.                                                              |
| 7i   | 7g2                                  | The parser reads the documents that the contract of 7g2 defines.                                                                                               |
| 7i2  | 7g, 7h, 7i                           | The Designer reads the stage kind of 7g and the documents that 7h serves and 7i parses.                                                                        |
| 7i3  | 7i2                                   | The rows read the Workflow stage that 7i2 adds and its `used` entry.                                                                                            |
| 7i4  | 7i3, 7i2                             | Ordered after 7i3: both change the Workflow stage's panel. The loop choices and the node read the stage that 7i2 adds.                                          |
| 7j   | 7g, 7h4, 7i2                          | The run view reads a child run from the real server and draws the node that 7i2 adds.                                                                           |
| 7j2  | 7j                                   | The sentences show on the stages that 7j links.                                                                                                                |
| 7k   | 7e9, 7i4, 7j2, 7i3                   | The constant moves once, when the engine and the canvas honor the keys (D13).                                                                                  |
| 7k2  | 7k                                   | The guides describe the build that 7k releases, and ship in the same tagged release.                                                                                  |
| 11a  | 2, 3a                                | The port uses params, outputs and checks.                                                                                                                  |
| 14   | 2, 3a                                | An export states outputs and param defaults (slice 2) and renders the checks (3a).                                                                         |

Where the order differs from the obvious one, and why:

- **The canvas starts before the engine.** 1a needs no Rust. The canvas track is 1a and then 1b, which brings the
  Designer and Execution UI up to the new contract, and then 1b-2, which adds the `prompt` control. 1g needs both
  tracks.
- **1c is the first Rust step, not the runner.** A runner without a checked file has nothing to run. The core crate and
  its no-IO test come first.
- **Trust (1e) comes before the real harnesses (1f-1, 1f-2).** A real harness runs commands from the repo, so D14 must
  hold before the first real run.
- **1g waits for the real harnesses.** The canvas server starts real runs, and its demo runs a real harness, so it needs
  1f-1 and 1f-2 as well as the runner.
- **1g waits for the prompt control.** Its demo edits a prompt in the browser, so it needs 1b-2 (D39).
- **1f-3 is optional.** It needs 1f-2, nothing needs it, and it is not in the first release. It is off the critical
  path: slices 2, 3a and 11a, and 1g, do not wait for it.
- **1g-2 follows 1g and ships back to back with it.** 1g builds the contract of its own cut, and 1g-2 adds the later
  operations and fields (D47). The page needs `stage_fields` to load, so the first release needs both. `getRunEvents`
  and the stub-suite skips for it are [1h](#1h-run-events)'s.
- **1h follows 1g-2.** The `capabilities` list that 1g-2 adds is where 1h lists `getRunEvents`.
- **1i follows 1g-2.** It serves the create and library operations, and 1h and 1i add to the same `capabilities` list.
  The two do not wait for each other.
- **1j follows 1e.** It changes the trust check that 1e adds, so it needs 1e and nothing else. Nothing waits for it, but
  it ships before the first release (D115).
- **Slice 2 waits for 1g.** Otherwise a key would reach the engine before the canvas could show it (D13).
- **3a does not need slice 2.** The two can be built in parallel. The table lists 2 first.
- **11a comes before 3b.** The first port needs checks, not command stages.
- **Slice 14 needs 2 and 3a, not 11a.** An export states outputs and param defaults (slice 2) and renders the checks
  (3a). It does not need the port.

## How a slice is cut

A slice is one feature with one demo line. It is cut into lettered steps (1a, 1b, 1c) when it cannot be built,
tested and released as one unit, or when parts of it can be built in parallel or released earlier. Each step has its own
tests, demo line and release. Numbers stay stable: a decision, a code or a spec table that cites slice 6 keeps citing
it. A key belongs to a lettered step when the slice's keys arrive in more than one release, so `done_when` is 3a and
`intent.writes` is 3b.

A step that is cut again takes a number after its letter, so 1f is 1f-1, 1f-2 and 1f-3. In slice 7 a step split from
another takes the next number above the highest its letter has given, so no number is given twice and the ids of
open pull requests stay stable: the next split under 7a is 7a14, and under 7b it is 7b5. A letter with no numbered
step, as 7f, starts at 2. 7a9, 7a10 and 7a11 belong to no step and are not given again.

Slice 1 is cut into nine steps, an optional tenth, 1f-3, that the first release does not need, a second part of 1g,
1g-2, that adds the later contract operations and fields (D47) and that the first release needs, 1h, the run
events, 1i, the create and library operations and the review workflow on the real server, and 1j, the install records
outside the repo. The cuts are there because the canvas and engine tracks run in parallel, and because trust and the real harnesses are separate releases. The prompt
control is its own step, 1b-2, because it needs a YAML parser that the other Designer edits do not (D39). The step stays
"1b-2" beside "1b", and "1g" stays "1g" beside "1g-2". The harnesses are two steps: 1f-1 (the launcher and Kiro CLI)
ships before 1f-2 (Claude Code). The optional 1f-3 adds a third adapter. Slices 3 and 11 are cut in two because their
later parts are not in the first release. Slice 14 is cut into 14a Kiro, 14b Claude and 14c conformance. Slices 11b and
12 bundle several features, and are cut into lettered steps when they are scheduled.

## Rules for every slice

- **The engine is Rust (D7).** It lives in a Cargo workspace under `workflow-engine/`. The assumed layout is a `core`
  crate and an `adapters` crate, with the `flow` commands wired into `cli/konductor-rs`. The workspace gets its own CI
  job.
- **The core crate does no IO.** A test fails the build if the crate imports file, network, process, environment, clock
  or random code, or depends on a crate outside an allow list. The test is written before the crate has any other code.
  `workflow-canvas/stub-api/core/purity.test.ts` does the same for the stub's core, and is the model.
- **Ports and adapters.** The core talks to the world through ports (traits). Each step adds only the ports it
  needs, and the adapters that implement them live in the `adapters` crate.
- **No sleeps in tests.** Time comes from a clock port, and tests use a fake clock. The stub's `Clock` and
  `fake-clock.ts` are the model. A test's own watchdog, as the ten-second bound of 7a13, is not time the code reads.
- **The canvas shows only what the engine honors.** A control ships in the same step as the engine feature behind it
  (D13). Until then the canvas reports the key as the spec's [Keys](workflows-spec.md#keys) rule says.
- **The subset rule.** A build at slice N validates the keys of slices 1 to N, except a slice in the list of skipped
  slices (3b from 4a, and 6 from 7a in the `preview-slice-7` build and from 7k in the release build, until slice 6
  ships). A key of a later slice reports as the spec's
  [Keys](workflows-spec.md#keys) rule says (D3). The build slice is one constant. A test lists every
  key in the wire types with exactly one slice tag, and fails when a key has none, two, or a tag that no slice has.
- **Tests per step.** Unit tests for the core, functional tests with the fake harness through the real adapters,
  and Playwright tests for any change to what the canvas page draws.
- **A release is a merge to main** that passes CI. A tagged release is a Konductor version with a git tag (`vX.Y.Z`). A
  merge of a step to main is a release but not a tagged one. A change of the contract version does not tag a
  release. The first step that adds a command a user can run (1c) adds a
  `CHANGELOG.md` entry. Docs and an example file ship in the same change as the feature, except the guides, example files and
  `cli/README.md` overview of slice 7, which 7k2 holds.

## How slice 1 ships

Slice 1 has two tracks. Track A, the canvas on the stub, is 1a, 1b and 1b-2. Track B, the Rust engine, is 1c to 1f-2.
They build against the same OpenAPI contract (`workflow-canvas/api/openapi.yaml`) and join at 1g, where the Rust server
replaces the stub and the 1b and 1b-2 tests run against it, from 1g-2 on. The canvas track needs no engine: 1a and 1b
only make the Designer and Execution tabs match the contract, and 1b-2 adds one control. A shared contract with a drift
test (`stub-api/core/contract-drift.test.ts`) keeps the two sides honest.

Each step is its own reviewable change on a branch named `<step>-<slug>`, such as `1a-contract`, `1b-2-prompt` or
`1c-core`. A change that touches `workflow-canvas/` runs the canvas CI. A change from the engine track runs the new
workspace job.

### What the first release shows in the canvas

These facts are read from the canvas on the integration branch (at `704bce753d4dfb722cef4893b1e58d85b0b94543`). A
canvas step that changes one of them changes this list.

- **The page has three views: Design, Run and Library.** The Designer and Execution tabs, and the `?ui=next` and
  `?ui=classic` queries, are gone. An address that still carries one of them opens the page like any other.
- **The Design view edits three keys and cannot rearrange.** It edits a stage's `name`, `agent` and `prompt`, adds a
  stage at the end and deletes one (off for the last stage, because a workflow keeps one). A save keeps every other
  byte of the file. A stage with a `prompt_file`, with both keys, or with a prompt that is an alias, an anchor or a tag
  keeps its prompt read-only, and a note says that saving a prompt ends trust. The YAML pane takes the whole text:
  typing over it freezes Add and every stage field until that text is saved or typed back, and Save writes it as
  shown. There is no way to drag a node, link two nodes or reorder the stages, which run in the order of the file.
- **The Run view starts a run and follows it.** It has a Goal box and a Run button, and a box for each other param the
  workflow declares, in the order of the file, with the declared default filled in and its description. Run stays off,
  with a reason, while a required param has no value and no default. A progress line and a bar show how far the run has
  got. Each stage is a button that shows its detail: where it is, its console lines and, for a blocked stage, the reason
  code and one sentence. The console lines are live only, as the server drops them a minute after the run ends. A
  Checks panel lists the checks the workflow declares with the state the run reports for each, `deferred` until a run
  reports one and then `verified` or the state the run gives, and each stage carries the states of the checks its
  `done_when` waits for. A list of the past runs, with their goals, sits below. While the Design view has unsaved
  changes, a note says that a run uses the saved file.
- **A `trust_required` answer opens the trust dialog over the Run view.** It shows the sentence of the server and, when
  the `fix` holds `konductor flow trust` and the name of the open workflow in backticks, the command with Copy and Run
  again. Any other
  `fix` shows the sentence alone. The page never grants trust. Closing the dialog leaves the error in an alert under the
  Goal box and the Run button, as every other start error is shown.
- **The Library view lists the shipped workflows.** It calls `GET /api/library` and shows each entry as Ready or
  Planned, with the reason for a planned one. A planned entry sits last, in the group **Upcoming** (#630). Preview and Start from work against a server that serves the Library
  operations: the stub always, and the Rust server from
  [1i](#1i-create-library-and-the-shipped-review-workflow-on-the-real-server). A planned entry has both off, with its
  reason. The contract and the stub already define the entry and copy operations.
- **The history list, the stage detail, the progress strip and the console pane are part of the Run view.** The console
  has lines to show only when the server serves events, which a real server does after [1h](#1h-run-events), and then
  only for Kiro, because the `claude -p` json output has no live lines.
- **Keys the page reads, and keys it does not use.** The contract is at 1.42.0. Version 1.28.0 (#296) added `kiro-cli-acp` and `claude-acp` to
  `Harness`, 1.29.0 (#640) the wait of `startRun` while `flow view` asks a person for trust and the codes `trust_pending`
  and `trust_declined`, 1.30.0 (#637) the code `no_workflow_open` and a session with no `root`, 1.31.0 (#656) a `detail` on a blocked stage
  and on the `stage_state` event that blocks it, 1.32.0 (#658) `params` on a run read through `getRun`, 1.33.0 (#663) a `startRun` of the `library/<name>` of a ready
  Library entry, run as it ships, with the session capability `startLibraryRun`, 1.34.0 (#665) `resumeRun`, 1.36.0 and 1.37.0 (#643) the stage key
  `typed_input` and `sendStageInput`, 1.38.0 (#650) `getStageOutput` and `output_bytes`, 1.38.1 (#681) description changes only, and 1.39.0
  (#678) `trusted` and `can_ask_trust` on every workflow document, an optional `reason` on `trust_required` and `trust_declined`, a `fix`
  on `trust_declined`, and no 10 second pause for the same bytes after a question that timed out, 1.40.0 the loops of
  slice 4, and 1.41.0 the human gates of slice 5, with 1.41.1 changing descriptions only (see the spec's Later versions). The page reads `trusted` and `can_ask_trust` so that its trust dialog can open on Run without waiting for
  the answer of `startRun` (D140). Both sides are on the integration branch: the server (#678) and the page (#679). Since 1.11.0 it has the library list,
  entry and copy operations, and since 1.12.0 an optional `name` on `POST /api/run`, so a stale page can show the
  workflow it names before anything starts. It reads `outputs`, typed params, `done_when` and `intent.accept[].run`
  (1.9.0 and 1.10.0). The page uses the params, the checks, their `done_when` ids and their states. A stage's `outputs`
  and the references in a prompt are read by the contract and the stub, and no view draws them yet.
- **Listing and opening your own workflows is outside this plan.** Contract 1.18.0 (#622, #623) added `project_root` to
  the session, `listWorkflows` (`GET /api/workflows`) and `openWorkflow` (`POST /api/workflow/open`), and the page uses
  them for the start screen with its four ways to start and the project folder in the top bar. No step here builds
  them. `openWorkflow` takes a bare name, so a shipped workflow is not found by it and a Library copy opens it, as
  `flow view library/<name>` already says.
- **Live output for Claude needs the events step.** The ACP harness
  ([1f-3](#1f-3-acp-harness-optional)) gives live updates for Claude too, and they reach the canvas through the console
  tap of 1h.
- **The page loads only against a server that has 1g-2.** It needs `stage_fields`, which 1g-2 serves (D47).

## Slice 1: Skeleton

A file of stages and `file` checks that runs in the runner and opens in the canvas. Slice 1 adds the keys `format`,
`name`, `version`, `intent`, `intent.outcome`, `intent.accept` with `id` and `file`, `params.goal`, `stages` with
`name`, `agent`, `prompt` and `prompt_file`. Its nine steps follow, with the optional 1f-3 after 1f-2, and 1g-2, 1h
and 1i after 1g, and 1j after 1e.

### 1a: Contract and stub

- **Why now:** every later step builds against the contract.
- **YAML keys:** all slice 1 keys. Keys of later slices report `NOT_SUPPORTED_BY_THIS_BUILD` with their slice.
- **Canvas:** none.
- **API rows:** the operations in the contract (`createSession`, `getWorkflow`, `saveWorkflow`, `checkWorkflow`,
  `startRun`, `getRun`), changed as [the spec](workflows-spec.md#requirements-on-the-canvas-api-contract) lists.
- **Engine:** none. The stub's validator, fixtures and examples change with the contract, including a workflow whose Run
  answers `trust_required`, the order of the `startRun` 409s, `reason` on `RunStage` and a workspace-wide
  `already_running`. After a save that changes a workflow's bytes, the stub answers that workflow's next Run with
  `trust_required`, as the [canvas rule](workflows-spec.md#trust) says.
- **Tests:** unit: `api/openapi.test.ts`, `stub-api/core/validator.test.ts` and `contract-drift.test.ts` follow the new
  contract. Functional: the stub's HTTP tests in `stub-api/http/`. Playwright: `stub-api.spec.ts` still passes.
- **Demo:** you can post a first-release workflow to the stub, and a file with `stages[].parallel` is refused with the
  slice named.

### 1b: The canvas UI on the new contract

- **Why now:** the Designer and Execution tabs must keep every key of the new format on save (D13) and show what the
  new contract adds.
- **YAML keys:** the slice 1 keys, edited through form controls (D13). 1b edits `name` and `agent`, and 1b-2 edits
  `prompt`.
- **Canvas:** the editor keeps a stage's other keys (`prompt`, `prompt_file`, and the later `outputs` and `done_when`)
  when it rewrites that stage, and no save drops `format`, `version`, `params` or a comment outside the stage block. 1b
  keeps `prompt` and leaves editing it to 1b-2. A file the editor cannot edit in place is not rewritten whole, and the
  editor says why. The Execution tab shows a blocked stage's `reason`. The page keeps the session token in the
  `sessionStorage` of its tab, so a reload resumes the session. A 401 drops the token and tells the user to start
  `flow view` again. A `trust_required` answer opens a dialog that shows the `fix` command with a copy button and a Run
  again button. The harness values include `claude` and `fake`. Both tabs show only slice 1 keys.
- **API rows:** all six.
- **Engine:** none. The page talks to the stub.
- **Tests:** unit: the editor's writer for each stage layout, with first-release stages that carry `prompt` and
  `prompt_file`, and the test fixtures in the new format. Functional: the page against the stub. Playwright: open, edit,
  save, a refused stale save, a Run that answers `trust_required` after a save, and a run of an unsaved trusted fixture.
- **Demo:** you can edit `hello-plan` in the browser, change a stage's agent, save, and find every other key in the file
  unchanged, see the next Run answer `trust_required` with the `fix` command, and watch a fake run of an unedited
  workflow pass.

### 1b-1: Creating a workflow from the canvas

- **Why now:** the page opens the workflow it was launched on, or a copy of a Library entry, so nothing in it starts a
  second workflow, and no call of the contract writes one.
- **YAML keys:** none new. A created file holds the slice 1 keys, with `stages[].outputs`, `stages[].done_when` and
  `intent.accept` where the starter it was made from uses them.
- **Canvas:** a **New recipe** button in the Library header opens a two-step wizard. Step 1 takes the name, the outcome
  and a starter; step 2 shows the file name, the text it will write and the trust command, and creates it. The new file
  opens in Design. The starters belong to the page, not to the server.
- **API rows:** `createWorkflow` (`POST /api/workflows`): the name and the text to write, both required, held to the
  rules of a save. The new file becomes the session root and starts untrusted, as a library copy does. The file always
  goes to the project folder, and a session with no project folder answers 409 `no_project`, the one code the call
  adds. An unreadable file at the chosen name answers 500 `io_error`.
- **Engine:** none for the stub. The real server serves the same call in
  [1i](#1i-create-library-and-the-shipped-review-workflow-on-the-real-server).
- **Tests:** unit: the text each starter writes, against the validator, for an outcome that needs quoting and one at
  the character limit; the create call of the client, including the read-back when its reply is lost. Functional: the
  stub's HTTP tests for the call. Playwright: create, edit, save, reload and run on the stub; a name that already
  exists; the button while a run is active; axe on both steps in both themes.
- **Demo:** you can make a new workflow in the browser, from a session that already has one (`flow view` needs a file
  to open, D37), with two or three stages already in it, and run it.
- **Already in the PoC:** nothing. The page had no way to create a workflow (verified).

### 1b-2: The Designer edits a stage `prompt`

- **Why now:** D13 gives every key a control, and no step built the one for `prompt`. The 1g demo edits a prompt in the
  browser (D39).
- **YAML keys:** `prompt` is edited. `prompt_file` is shown read-only.
- **Canvas:** a multi-line prompt control. A new writer finds the range of the value with the `yaml` package and
  replaces only those bytes. The range of a block scalar starts at its `|` or `>` and takes the final line break, so the
  header line is inside it. Empty text removes the key. The line writer stays for names, agents and whole stages.
  `yaml` moves from `devDependencies` to `dependencies` in `workflow-canvas/package.json`.
- **Order of forms:** the writer tries forms in order, parses each result, compares it with what was typed, and keeps
  the first that reads back as typed. If none does, it refuses, and the editor says why. The order depends on where
  the value sits:
  - In an existing block scalar, the writer keeps its style (`|` or `>`), any explicit indentation indicator and any
    comment after the header, with chomping set from the new text. This holds for single-line text too, so it can stay a
    block. If that does not read back, it tries a literal `|` block, then double quotes. An existing `|` makes the first
    two the same try. A folded `>` can read back differently, since it joins single newlines. A header comment is kept
    in a block, folded or literal, and dropped only when the text is double-quoted. Double quotes replace the whole
    block, header line included, and the edit is not refused.
  - Single-line text in a plain or quoted place is plain when it reads back as typed, and double-quoted otherwise. It
    never becomes a literal block. This holds when a comment follows the value on its line.
  - Text with a line break in a plain place or an existing quoted place becomes a literal block, then double-quoted.
    If a comment follows the value on its line, no block is possible and the text is double-quoted.
  - A plain or quoted value is replaced alone, so a comment after it stays after the new value on that line, even for
    a multi-line quoted value that becomes double-quoted. A comment on the line before a block stays too.

  A literal block that reads back differently falls to double quotes, then to a refusal. The writer adds an indentation
  indicator when the first line starts with a space, and does not refuse for that alone.
- **Characters a block cannot hold:** text with a control character (C0 or C1, except tab), U+2028, U+2029, the byte
  order mark, U+FFFE, U+FFFF or a lone surrogate cannot sit in a block, so it is double-quoted with `\u` escapes. In
  an existing block scalar it goes straight to double quotes, which drop the header comment. If that does not read
  back, the writer refuses.
- **Refusals:** the writer refuses a prompt edit, and says why, when a stage has two `prompt` keys, when the prompt
  node is an alias or has an anchor or a tag, or when the file uses a `<<` merge key. The parsers can read these
  differently (see Open questions). Changes to `name` and `agent` still save, even in a file where a prompt edit is
  refused. A save still passes the stub validator, so what the engine refuses stays refused.
- **Line endings:** in a CRLF file the typed text is written with CRLF and compared after the breaks are normalized.
  The editor does not edit a prompt in a file that has a lone carriage return anywhere, in CR-only breaks or among LF
  lines. It also refuses a prompt edit in a file with mixed line endings, any two of LF, CRLF and CR (D40). Each of
  the two refusals gives its own reason.
- **Final newline:** the line break added to a block at the end of a file is CRLF in a CRLF file. A plain or quoted
  prompt on the last line of a file with no final newline changes only its value bytes, and no newline is added (D41
  covers block scalars only). Removing a last-line key in a file with no final newline leaves the file without one.
- **Trust line:** the Designer shows one line near the text area: "Saving a prompt ends trust. The next Run asks
  again." D14 does not change.
- **API rows:** none new. The edit goes through the existing `saveWorkflow`.
- **Engine:** none. The page talks to the stub.
- **Tests:** unit: the writer on block scalars `>`, `>-`, `|` and `|-`, on quoted and plain values, a comment next to
  the value, CRLF line ends, a value at the end of the file with no final newline, the read-back refusal, empty text
  that removes the key, a lone carriage return anywhere in the file (CR-only breaks, and a stray CR among LF lines:
  the editor refuses to edit the prompt, with its own reason), mixed line endings of any two kinds (LF, CRLF, CR: the
  prompt edit is refused, with its own reason), `name`, `agent` and whole-stage edits that still save in such files, a
  block scalar that ends a file with no final newline (the new block ends with a line break inside the value, CRLF in
  a CRLF file, and no byte outside it changes), a plain or quoted prompt on the last line of a file with no final
  newline (only the value bytes change and no newline is added), and `prompt_file` shown read-only. One test per
  refusal (two `prompt` keys, an alias, an anchor or a tag on the prompt node, a `<<` merge key), and one test that a
  save the validator rejects is not written. Header cases: `|` and `>` kept, an explicit indentation indicator kept,
  a comment after the header kept, also on a fall from `>` to a literal block, a block that falls to double quotes
  losing the header comment without a refusal, chomping set from the new text, and an indentation indicator added for
  a first line that starts with a space. Order cases: an existing `>` that would read back differently goes to a
  literal block, then double quotes, then a refusal. An existing `|` goes to double quotes after its own try.
  Single-line text in an
  existing block scalar stays a block, and falls to a literal block, double quotes, then a refusal if it does not read
  back. Single-line text in a plain or quoted place is never written as a literal block. Cases that read back as typed
  stay plain and cases that do not are double-quoted, each with and without a comment after the value, and the comment
  stays on its line after a plain or quoted value. The characters
  that decide this live in `workflow-canvas/src/designer/core/scalar-text.ts` and its tests. Text with a line break in a
  plain place or an existing quoted place is a literal block, then double-quoted, and double-quoted when a comment
  follows the value on its line. A literal block that reads back differently falls to double quotes, then a refusal. One
  case each for a control
  character (C0 and C1, except tab), U+2028, U+2029, the byte order mark, U+FFFE, U+FFFF and a lone surrogate: the text
  is double-quoted with `\u` escapes, and in an existing block scalar it goes straight to double quotes, then a refusal
  if that does not read back. CRLF cases: the typed text written with CRLF, and removing the last-line key in a file
  with no final newline. A test that the trust line is shown. The purity test of the Designer core
  (`workflow-canvas/test-support/designer-purity.test.ts`) allows `yaml` for that one module.
  Functional: the page against the stub. Playwright: edit the prompt of a `>-` stage, save, and compare every other
  byte.
- **Demo:** you can edit the prompt of a `>-` stage in the browser, save, and find every other byte in the file
  unchanged.

### 1c: Format and checks in Rust

- **Why now:** it is the base of every other engine step, and it needs no canvas.
- **YAML keys:** all slice 1 keys, with the [rules for every file](workflows-spec.md#rules-for-every-file).
- **Canvas:** none.
- **API rows:** none. 1g serves `checkWorkflow` from this code.
- **Engine:** the `core` crate: a YAML loader for the supported subset, the key table with slice tags, the checks and
  diagnostic codes, limits and path rules, and `NOT_SUPPORTED_BY_THIS_BUILD`. The `adapters` crate: a file source.
  Ports: `WorkflowSource`. Commands: `flow check`, `flow show` with `--json`. The YAML nesting limit.
  The loader uses the event parser of the `saphyr-parser` crate (MIT or Apache-2.0) with a thin tree builder of our own,
  because the parser gives a start and end position for each scalar. The builder rejects anchors, aliases, tags, extra
  documents and the `<<` key, detects duplicate keys, enforces the nesting limit over the events, converts character
  positions to bytes, and finds the end of a quoted value itself.
- **Tests:** unit: the no-IO test first, then a case per code, YAML nested past the limit, a byte order mark, non-ASCII
  text, CRLF line ends, a quoted value followed by a comment, a block scalar, a file near the size limit, the
  one-slice-per-key test, and byte-identical `--json` whatever the key order. Functional: `flow check` on
  `hello-plan.yml` and on broken files, and `flow check library/x` and `flow show library/x` for a name that is not built
  in exit 64 with "No built-in workflow named `library/x`." ([rule](workflows-spec.md#commands-and-exit-codes)).
  `konductor install`, `update` and `uninstall` leave `.konductor/workflows/` alone. Playwright: none.
- **Demo:** you can run `flow check hello-plan` and `flow show hello-plan --json`.

### 1d: Stage prompt and the runner on the fake harness

- **Why now:** it proves the run model (D8, D21) before any real tool is involved.
- **YAML keys:** none new.
- **Canvas:** none.
- **API rows:** none. 1g serves `startRun` and `getRun` from this code.
- **Engine:** `stage_prompt` as a pure function (D10) with golden files; the [stage
  result](workflows-spec.md#stage-result) parser; run, stage and check states; `flow run --harness fake`. Ports:
  `Harness`, `Clock`, `RunStore` and `RunLock`. `RunLock` is the OS file lock on `.konductor/runs/lock` that the
  [dead-owner rule](workflows-spec.md#run-stage-and-check-states) describes (D22). The kernel frees it when the owner
  ends, it is close-on-exec, and whether an owner is alive means whether the lock is held, never its PID. The lock file
  holds the PID, start time and run id for messages only. A reader that finds the lock free takes it, reads the state
  again. If the state still says `running`, it ends the recorded session groups (a no-op until step 1f-1, D36) and then
  writes `halted`. A reader that finds it held only reads, apart from a stop request (D133). A new `flow
  run` takes the lock after the trust confirmation that 1e adds, sweeps any other `running` run, then creates its own
  state. The owner record and the run state are written atomically. `flow run` exits 75 when another run holds the lock,
  when the lock is held and its record cannot be read, or when the platform cannot lock
  ([rule](workflows-spec.md#commands-and-exit-codes)). `flow run` takes `--json`. The `fake` harness replays scripted
  replies from the file named by `--fake-script <path>` or `KONDUCTOR_FAKE_SCRIPT`, and is for tests only. The way a
  test server accepts `--harness fake` is a decision recorded by this step
  ([deferred](workflows-spec.md#deferred-to-a-later-slice)) and implemented by the stub and the 1g server. Run state is
  written to `.konductor/runs/<run-id>/` in the project, git-ignored through `.konductor/.gitignore`
  ([rule](workflows-spec.md#run-stage-and-check-states)): `konductor init` writes it, and `flow run` creates it with the
  pattern `runs/` if it is missing, and `runs/` itself, only inside an existing `.konductor/`. This step wires the
  `doctor` gitignore check, which is dormant until run state exists. The `getRun` of 1g and the `flow verify` of 3a read
  the same location. `flow run`, `flow trust` and `flow trust --revoke` find the project root by the [rule in the
  spec](workflows-spec.md#commands-and-exit-codes), which stops at the git top folder (D25). Step 1d owns the `$HOME`
  refusal (exit 77, `project_root_is_home`), the exit 74 (`home_unusable`) for an unset or relative `HOME` in those
  three commands, and the exit 64 for no `.konductor/` in them. One shared function does the root search for all three.
  `flow check` and `flow show` keep using the working folder and do not search upward. The
  [limits](workflows-spec.md#limits): the stage time limit decided against the clock port, and the output byte caps.
  `cli/README.md` gets the `74`, `75` and `77` rows and the widened `1` row
  ([rule](workflows-spec.md#commands-and-exit-codes)).
- **Tests:** unit: golden prompts, a case per way a result line is invalid, state transitions with a fake clock, a stage
  whose harness reports `TimedOut` (`TIMEOUT`), a stage that ends normally after its limit (not `TIMEOUT`, D57),
  a run whose owner is gone reads `halted`, or `passed` if every stage had
  passed, a param or prompt over its cap. Lock tests: two concurrent starts (one gets 75), a held lock with an
  unreadable record (75, `lock_unreadable`), a lock file left by an ended process (does not block a new run), a reader
  that races an owner that finishes (it must not overwrite `passed`), and a real process killed mid-run (the next run
  reads it as `halted`). Functional: a run through the real run store on the fake harness, including a missing result
  line (blocked) and a run that was `running` when the process stopped (`halted`). Root search (D25): inside a git
  folder (the search stops at the folder that holds `.git`, a file in a git worktree, and never reads above it), with no
  git folder (the working folder only), from a nested folder (a subfolder of the project finds the root above it), and
  with a git top folder that is `$HOME` (exit 77, nothing searched), with a working folder that is `$HOME` and no git
  folder (exit 77, `project_root_is_home`), with a symlinked `HOME` (a git top folder that is the real folder behind the
  link exits 77, nothing searched), with an unset or relative `HOME` (exit 74, `home_unusable` under `--json`, from
  `flow run`, `flow trust` and `flow trust --revoke`), and with no `.konductor/` (exit 64, "no .konductor/ found, run
  konductor init", with no code under `--json`, from `flow run`, `flow trust` and `flow trust --revoke`, which removes
  nothing), `flow run library/x` and `flow trust library/x` with no `.konductor/` (exit 64 with the root message) and
  with a `$HOME` root (exit 77), `flow run library/x` and `flow trust library/x` for a name that is not built in, with a
  root found (exit 64 with the "No built-in workflow named" message), `flow trust --revoke library/x` with a root found
  (exit 0, nothing removed, because it looks no name up), and
  `flow check` and `flow show` on a loose file outside a project (they work, with no root search and no
  `HOME` needed). Playwright: none.
- **Demo:** you can run `hello-plan` with `--harness fake --fake-script <path>` and get `passed`, and a bad reply halts
  the run with exit 1.

### 1e: Trust

- **Why now:** D14 must hold before any real harness runs.
- **YAML keys:** none.
- **Canvas:** none.
- **API rows:** none. 1g adds `trust_required` to `startRun`.
- **Engine:** the [trust rules](workflows-spec.md#trust): the summary and prompt in `flow run`, `flow trust <name>` with
  `--yes` and `--revoke <name>`, `--trust` and `KONDUCTOR_TRUST`, the `trust_hash` of `flow check`, the per-workflow
  hash and the record. The user confirms by answering `y` or `N` to a question that names the workflow and the first 8 characters of the
  hash, after the input that was already waiting is dropped (D134). This step also owns three
  behaviors of the trust rules: the scan limits of the repo tool configuration files, with the refusal
  `tool_config_unreadable` (exit 77); the re-check of those files before each session, which sits in the runner in front
  of the `Harness` port, so every harness gets it; and exit 74 for a record that cannot be kept or changed.
  Step 1d adds the `74` and `77` rows to `cli/README.md` ([rule](workflows-spec.md#commands-and-exit-codes)), and this
  step keeps them. The summary lists, for each agent, the tools the runner lets it run without asking, and the repo tool
  configuration files, which the hash covers; a repo that has them needs confirmation for shipped and user workflows
  too. The record is written to a temporary file and renamed under a lock, and an unreadable record means nothing is
  trusted. Ports: `TrustStore`, `Terminal` and `AgentCatalog` (finds an agent as the
  [spec](workflows-spec.md#harness-invocation) says and reads its tools). For a Claude agent with no `tools` key, the
  summary says that every tool is available and none is pre-approved, because the runner then passes no
  `--allowedTools`. The step checks whether the install manifest records a hash for each installed file, and leaves a
  recorded file out of the hash only when it is a markdown file whose front matter is readable and has no key that can
  carry config (D59, D68). From step [1j](#1j-install-records-outside-the-repo) on the record is the one in the home
  install index (D115), and the manifest is not read. The hash layout is fixed here, with no frame for
  an unreadable file ([spec](workflows-spec.md#trust)). A link to a regular file is read as that file, and a refusal
  names the path and the cause (D60). Step 1e owns the summary rules of D32, D33, D35, D61, D65, D66, D67, D68, D69, D70 and D71: the
  Claude agent lookup by `name`, the Kiro lookup by the JSON `name`, the keys the summary shows by name, the Unknown
  `tools` list, the Unreadable agent file, the end of the front matter at the first `---`, the mention check on the
  front matter only, and the lossy read of Claude markdown against the lenient Kiro JSON read that fails closed on what
  it shows (D66, D68). Only an ambiguous agent, or an unreadable config entry, exits 77. An agent is ambiguous when two
  files declare it, when a Claude file declares it under another file name, when a Kiro file that cannot be read
  mentions the id, or when an `<id>.json` object has no `name`, or when a Kiro markdown file opens a front matter block with no `name` and has the id for its stem, or has
  front matter that cannot be read in full (D69, D71). A Kiro markdown file with no front matter block is not a
  candidate (D71). A declared Kiro markdown agent is shown as "tools: unreadable" and
  does not refuse (D70). A lone Unreadable agent file is shown with "tools:
  unreadable" and does not refuse, and `flow check` still prints the hash. D68 adds to this step: the 16 MiB cap of the
  scan, the refusal of a link in place of a folder above a covered path, the record check before the prompt (exit 74),
  no `trust_hash` in the refusal for a run with no terminal, the `memory` key, and the documented limits of the guard
  (`--yes`, the last stage, a session in progress). D69 adds the walk of `.kiro/agents` at any depth for `.json` and
  `.md`, the `memory` spellings, `useLegacyMcpJson` and the f64 overflow. The summary, the ambiguity check and the hash scan use the catalog of the harness, so the summary names the
  file each agent was read from and that file is the one the harness runs (D42, D44). The Kiro catalog is the project
  root, then the home folder, the Claude catalog is the one of D32 and D44, and the fake harness uses the Kiro rule. If
  the catalogs would resolve an agent to different files, `flow run` and `flow trust` exit 77 with
  `tool_config_unreadable`.
- **Tests:** unit: the hash is stable, and changes with the workflow's bytes or a `prompt_file`'s bytes but not with
  another workflow; the loader hashes the bytes it parses. Functional: a `y` after the question records
  trust, an input that was waiting before the question does not confirm, an empty answer or any other text exits 77 and runs nothing, no terminal exits 77 naming both ways,
  `--trust` matches or mismatches, a changed file asks again, revoke removes the record, and the record file has mode
  0600, the summary lists the tools each agent runs without asking, the summary of a Claude agent with no `tools` key
  says every tool is available and none is pre-approved, a repo with a `.claude/settings.json` asks for a shipped
  workflow, two writers do not lose an update, an unreadable record trusts nothing, and `flow trust` on a user or
  shipped workflow exits 0 and writes no record. Scan limits: a link to a folder, a link that leads nowhere, a folder
  past the depth or entry limit, a file over 1 MiB, an unreadable file and a name that is not UTF-8 each exit 77 with
  `tool_config_unreadable` and name the path and the cause, even with `--trust`. A link to a regular file is read as
  that file, and its target bytes change the hash (D60). Re-check, on the fake harness: a tool configuration file
  changed between two stages halts the run before the second session starts (exit 1, `SESSION_FAILED`), and the message
  names the first file that differs and why (D60). Claude agent lookup by `name` (D32): a duplicate `name`, a name
  that differs from the file stem, a file with no `name`, a nested `.claude/agents/` subfolder, a name that differs in
  case or has a space, a non-markdown file, and an unrelated mismatched file that does not block a run. For a duplicate
  `name`, `flow check` and `flow show` print the summary with every declaring file named, and `flow run` and `flow
  trust` print the same text and exit 77 with `tool_config_unreadable`. Summary lines: a Claude agent that sets
  `permissionMode`, `hooks` or `mcpServers` shows each set key by name and no value (D33), and an Unknown `tools` list
  reads "tools: unreadable" plus the reason (D35). Agent file front matter (D38): a column-0 list under `skills` and
  `mcpServers` is read, indented lines under an `mcpServers` item belong to the item, and a column-0 item under any
  other key, after a value, or after another key makes the file unreadable. Unreadable agent files (D61): each form
  of the [spec list](workflows-spec.md#harness-invocation) gives an agent with an Unknown `tools` line that names the
  file, and the search does not go on to a home file. A `name:` of another agent that contains the id
  (`k-developer-frontend`) stays readable, and so does a file that never mentions the id. A `---` inside the front
  matter (`name: k-architect---`, D65) gives the same Unknown line when the file stem is the id, counts as a definition
  when another file mentions the id, and is hashed. A Claude agent file that is not UTF-8 is read lossy and checked
  like any other, and a Kiro agent JSON file that is not UTF-8 is Unknown, shows as unreadable when its stem is the id,
  and does not fall through to the home file (D66). A lone file of either form does not exit 77: `flow run` and `flow
  trust` show the summary and ask for the hash, and `flow check` prints the hash. Kiro lookup by the JSON `name` (D67,
  D68): a file with another `name` is not the agent, `other.json` with `"name":"<id>"` is, and two files with that
  name make the agent ambiguous (`flow run` and `flow trust` exit 77 with `tool_config_unreadable`, `flow check` does
  not). A Kiro file with a trailing comma, comments, a repeated key that is not read or nesting to 128 levels is read.
  A file that is not UTF-8, does not parse, or repeats `name` or `allowedTools` is never shown as a definition: it is
  ambiguous when its text mentions the id, as written or once the escapes are decoded, whatever its file name is, and
  unreadable and not ambiguous when it is called `<id>.json` and does not. An `<id>.json` object with no `name` is
  ambiguous. Kiro 3 files (D69, D70): a `.json` file in a subfolder is found by its `name`, and a dotfile too; a markdown agent
  at any depth whose `name` is the id shows "tools: unreadable" with the file named and does not refuse, and `flow
  check` prints the hash; a markdown file that opens a front matter block with no `name` and has the id for its stem, and one whose front
  matter cannot be read and may name the id, exit 77 with `tool_config_unreadable` under `flow run` and `flow trust`; two files that
  declare one id are ambiguous; `1e999` in a JSON file makes it unparseable. Kiro cut (D71): a markdown agent with
  `description: a---b` before `name` is read as that name, `----`, `---x` and `--- # c` close the front matter and an
  indented ` ---` does not, and the same text read with the Claude cut still hides the name. A prompt file `<id>.md` or
  `prompts/<id>.md` with no front matter next to `<id>.json` is hashed and is not a second declaration. Claude `memory` in each spelling (quoted,
  escaped, alias, tag, block scalar, tab and comment, next line) with a `tools` list gives unreadable tools, and
  `memory: none` does not. `useLegacyMcpJson` is named on the "also sets" line. A sibling that names the id only in its body is not a candidate, a `tools:`
  value continued on an indented line is Unknown, and a `*` in a `tools` list is shown as `*` alone (D67). A Claude
  file with `memory: project` and a `tools` list shows its tools as unreadable and lists `memory`, and a manifest line
  does not exempt it (D68). Scan and record (D68): a link in place of `.claude` is refused with its path, files over
  16 MiB in all are refused, a vouched script is hashed, a damaged or newer record is refused with exit 74 before the
  prompt and the terminal is not asked, and the no-terminal refusal under `--json` has no `trust_hash` while the
  mismatch refusal keeps both hashes. A seeded
  test checks the rule
  against a YAML 1.2 reader with anchors and aliases resolved. Install manifest (D59): a manifest line does not exempt a
  settings, MCP or hook file, a Kiro agent JSON file, or a markdown file whose front matter has a carrying key or
  cannot be read, and it does exempt a markdown file that has none of those keys. A manifest line also does not exempt a script under
  `.claude/skills/` or any other file that is not markdown, nor a markdown file with `memory` (D68). From step 1j on the same cases read the home record, and a manifest line alone
  exempts nothing (D115). A Kiro agent id defined in both the
  working folder and the home folder: the summary names the working folder's file (D42). The summary names the file the
  harness catalog runs, tested with a catalog double: for Kiro, an agent in a folder above the project root is not found
  (D42), and for Claude, a repo file in a folder above the project root is named when Claude's lookup would pick it
  (D44). Two catalogs that pick different files, for Kiro and for Claude, exit 77 with `tool_config_unreadable` under
  `flow run` and `flow trust`, even with `--trust`. Exit 74, on the trust record side: a
  record that is not valid JSON, one from a newer Konductor and a home folder that is not absolute (the
  `home_unusable` exit of the three commands is tested in 1d). Playwright: none.
- **Demo:** you can run an untrusted workflow, confirm at the prompt, edit the file and be asked again, and in a run
  with no terminal get exit 77 with `--trust` named.

### 1f-1: Process launcher and Kiro CLI

- **Why now:** until a real tool runs a stage, no part of the run model is tested against reality. Kiro CLI goes first;
  Claude Code follows in 1f-2.
- **YAML keys:** none.
- **Canvas:** none.
- **API rows:** none.
- **Engine:** the `ProcessLauncher` port and its adapter: a session in its own process group, the stage time limit and
  the kill after the grace period ([limits](workflows-spec.md#limits)). The launcher starts the session program under
  `timeout -k 10 <limit in seconds>`, or `gtimeout` where it exists, so the deadline is enforced without the owner and
  the kill grace is 10 seconds. The launcher runs `timeout --version` once per path, with a 2 second bound, caches the
  answer, and treats output with "GNU coreutils" as GNU and anything else as the weaker flavor (D56). Under `timeout`,
  the launcher reports a status of 124 or 137 as `TimedOut` only when its own clock has reached the limit (D52), and a
  stage is `TIMEOUT` only on `TimedOut` (D57). A launch may also ask the launcher to keep the first bytes of stdout
  (`keep_head_bytes`, default 0), and the launcher then returns them as `head`. The Kiro harness asks for none, and the
  Claude harness of 1f-2 asks for 64 KiB (D77; #231 is merged, squash `fa0694023`, and #232 is open).
  With neither on the PATH it starts the program directly and prints one warning. `timeout`, `gtimeout` and `kiro-cli`
  are looked up in the absolute folders of `PATH` only, and `kiro-cli` not found exits 64, in `doctor` too. A session
  of every harness and each `run` check start with a `PATH` made of those folders only, so a file of the project cannot
  stand in for a program that an interpreter line looks up by name (#296). With no
  `/bin/kill` or `/usr/bin/kill`, no session starts (D78; #231 is merged, squash `fa0694023`). The
  recorded group carries its absolute deadline (D51). Adapters for `kiro-cli` (V2 with `--v2`, V3 with
  `--v3`, and no `--trust-tools` flag on either; D16, D19, D43). Harness choice by installed install harness
  ([rule](workflows-spec.md#commands-and-exit-codes)). A stage whose agent the harness cannot see fails before the first
  stage, with the message the spec describes. The harness finds a Kiro agent by its JSON `name` with the lookup and
  parse of the trust summary, so the two never read different files, and a Kiro markdown agent, two candidate files or
  a file this build cannot read has no engine, and a V2-shaped file below the top level of `.kiro/agents/` has none
  either, because Kiro 2 loads top-level files only: the check fails before the first stage with exit 64 and no
  session starts (D73, D76). Whenever the catalog of `flow trust` is not the Kiro catalog (no install index, only `claude`, both runners, or
  neither), whatever the index says, `flow trust` also compares, for each agent, the file of the search from the
  working folder with the file of the Kiro project-root search, and exits 77 with `tool_config_unreadable` naming both
  files and recording no hash when they differ, when only one search finds a file, or when either is ambiguous (D76;
  the behavior of #231, merged with squash `fa0694023`). Every session starts through the runner, which carries the trust re-check
  of step 1e (D23), so this step adds no trust rule beyond the catalog comparison of D76. Each session records its process group and start time in the run
  state, and a new run ends the groups of a killed owner before it marks that run `halted` (D24). A reader that halts a
  dead owner's run calls the same sweep first (D36). The launcher records the group right after the spawn. If it cannot
  be recorded, the launcher stops the group and the stage fails as `SESSION_FAILED` with a message that the session was
  not started (D49). While a session runs, the owner handles SIGINT, SIGTERM and SIGHUP, and SIGQUIT on `kiro-cli`: it ends the
  recorded group (terminate, grace, kill), marks the stage `blocked` with `SESSION_FAILED`, writes the run as `halted`
  and exits 1, with no separate interrupted status (D49, D78). The
  sweep ends a group by its number only while its leader matches (D49). On Linux it also ends the members of a group
  whose leader has ended, by the marker that the launcher records with the group, and only the marked processes that
  are still in the recorded group (D122, D126). A marked process that left the group is listed on standard error with
  its pid, command name and start time, and is ended only when the user passes an explicit flag (the lane's working
  name is `--end-leftovers`, not final) (D126). The
  runner shows the last 4 KiB of a session's stderr, with the failure line, on the terminal only (D50).
  The `doctor` check for a minimum tool version, set for Kiro CLI. A version below the minimum is `warn` and does not
  change `doctor`'s exit code. The conformance checks of Kiro CLI (real
  runs on both engines, and the working folder's definition winning over the home folder's) pin the minimum (D29), and
  they run before this step merges. `--harness claude`, or an install with only `claude`, exits 64 with a message that
  the Claude adapter arrives in step 1f-2.
- **Tests:** unit: argument building for Kiro V2 and V3, where the arguments never hold `--trust-tools` or
  `--trust-all-tools` (D43), the `doctor` version check, and the exit 64 for `claude` before 1f-2. Functional: a Kiro agent in a
  file with another name than its id, such as `k-developer.json` named `dev-old` beside `team/dev.json` named
  `k-developer`, runs the file that the summary names, and a Kiro markdown agent, and a V2-shaped file in a subfolder, exit 64 before the first stage and start no session
  (D73, D76). With no index, only `claude`, both runners, or neither, `flow trust` exits 77 and records no hash when the nearest
  file and the Kiro project-root file differ or either is ambiguous, and it compares nothing when only a Kiro runner
  is recorded (D76). The adapters against a fake executable that prints a scripted reply, a process group killed after its grace period, and
  the orphan sweep: a session's process group, left running by an owner killed with SIGKILL, is ended by the next run
  before the old run reads `halted`, and a group whose start time differs is left alone. The same group is ended by a
  reader that halts the run (D36). A signal to the owner, SIGQUIT included, ends the session group and halts the run with exit 1 (D49, D78). A group that cannot be recorded is stopped, and the stage fails as `SESSION_FAILED` with a message that
  the session was not started (D49). A group whose leader has ended is swept by marker on Linux: the members that carry the recorded
  marker and are still in the recorded group are ended, one that ignores the terminate signal included, and a process
  that does not carry it is not touched (D122). A process that carries the marker but left the group, such as a daemon,
  a tmux server or an ssh master, is listed on standard error with its pid, command name and start time, and is not
  signalled unless the explicit flag is passed. An ancestor of the sweeper is never touched (D126). A program that ends by itself with a background child after the owner was killed leaves such a group too. A
  member whose environment cannot be read is not signalled and is reported, and where there is no `/proc` the sweep
  warns once and drops the record, and a second run does not warn (D49). The launch carries the marker for a session and
  for a `run` check, and the record keeps it. `kiro-cli` in a relative `PATH` entry is not found, and a missing `kill` starts
  no session (D78). The stderr tail is bounded at 4 KiB and is not in the run state (D50).
  With GNU `timeout`, the whole group is gone after the deadline with the owner killed. A fake `timeout` on the PATH
  stands in where a test cannot run a real one, and the flavor probe has a case for each output (D56). With the other
  flavor, the owner loop ends the group while the owner lives, and no test needs the strict guarantee.
  The fallback prints one warning and the limit then depends on the owner. The record carries the deadline (D51). A
  status of 124 or 137 before the limit is `SESSION_FAILED` and one at the limit is `TIMEOUT`, and without `timeout` a
  status is never reinterpreted (D52). The sweep ends no group for a passed deadline alone (D54).
  Conformance, on headless Kiro CLI sessions: a locked and a writer agent on each engine, with only the agent file's
  allow rules and no flag (D43), and the working folder's definition winning over the
  home folder's. Playwright: none. By hand: one run on Kiro V2, one on Kiro V3, and one with an install made to a
  `--target` that is neither the project root nor `$HOME`. The conformance check confirms that the working folder's
  definition wins when the working folder and the home folder define the same agent id (D42). Also check the host's
  command-line argument limit against the prompt cap.
- **Demo:** you can run `hello-plan` on Kiro CLI and read `PLAN.md`.
- **Release:** it merges on its own. Kiro CLI users can run workflows before the Claude adapter lands.

### 1f-2: Claude adapter and conformance

- **Why now:** the second runner harness, and the first test of the stage-result and permission rules against Claude
  Code.
- **YAML keys:** none.
- **Canvas:** none.
- **API rows:** none.
- **Engine:** the adapter for `claude -p "<prompt>" --output-format json` with `--agent <agent-id>` and `--allowedTools`
  rules from the definition's `tools` ([invocation](workflows-spec.md#harness-invocation), D19). This step owns the map
  from Claude tools to rules: `Agent(a, b)` becomes `Agent(a),Agent(b)`, and a name that matches `[A-Za-z0-9_*:.-]+` and
  does not start with `-` (D63), such as `mcp__x__*`, becomes a rule as it is. How the list is read is in the [Trust
  section](workflows-spec.md#trust) (D31, D35, D38). The Claude value of the `doctor` minimum-version check is 2.1.323
  (D34). The adapter passes no `--bare` (D34). The agent it names is the one the Claude catalog of step 1e found (D44). Whenever the catalog that `flow trust` builds
  its summary from is not the Claude catalog, whatever the install index says, `flow trust` also compares, for each
  agent, the resolved path of the summary's file with that of the Claude catalog, and exits 77 with
  `tool_config_unreadable` naming both files and recording no hash when they differ, when only one finds a file, or
  when either is ambiguous (D79; #232 is open). The check that the agent is visible uses
  that lookup by front matter `name`, not an `<id>.md` file name (D74). A nearer agent file is accepted on its own
  whatever it holds. When a farther candidate of the same id exists, the nearer file must match a strict shape that
  was checked against the real binaries (claude 2.1.330, kiro-cli 3.7.1), and a known field of the wrong type, or any
  form outside that shape, makes the agent ambiguous, with the file and the field named (D80, D81). For a Claude file
  the shape holds only when `name`, `description` and `hooks` read in a form this build can verify, through one shared
  reader (`workflow_core::yaml::resolve_plain`) for `description` and `hooks` that has differential tests against the
  YAML loader, and an unclear form is refused with a reason (D84). Fields that no table names stay allowed. The search walks up to the filesystem root when `$HOME` cannot be resolved, and a run on
  the Claude harness is not refused for a Kiro file that is itself ambiguous (D80).
  It uses the launcher of 1f-1, and keeps the last 16 MiB of the reply instead of the 1 MiB of the other harnesses. It also keeps the first 64 KiB, and when the whole reply does not parse and the exit status is 0 it reads the
  top-level `result` string from that head (D77; #232 is open, and the launcher change is in #231, merged with squash `fa0694023`).
  When a reply cannot be read and the output hit the cap, the failure note says it was truncated and names the cap
  (D64).
- **Tests:** unit: argument building for Claude and the tool-to-rule mapping, where `Agent(a, b), Read` is two items, a
  `[...]` list with a comma in parentheses is Unknown, unbalanced parentheses are Unknown, and an item outside the
  charset makes the list Unknown with no flag and one stderr note (D31), such as `Bash(git status)` or a quoted item in
  a `[...]` list, and so does an item that starts with `-`, such as `--some-flag` (D63), while an empty list (`tools:`
  with no items, or `[]`) gets no flag (D35). The `doctor` check names 2.1.323, and the arguments never hold `--bare`
  (D34). Functional: with no install index, only `kiro-cli`, both runners, or neither, `flow trust` exits 77 and records
  no hash when the summary's file and the Claude catalog's file differ by resolved path or either is ambiguous, and a
  link and a relative label for the same file are not a mismatch (D79). A guard test for the shadowing rule: a lone
  nearer file with a mistyped, empty or non-JSON content is accepted, and the same file with a farther candidate of
  the same id is ambiguous unless it matches the strict shape, for each field of each table and for every shipped
  agent, which must stay unambiguous (D81). The adapter against a fake executable that prints a scripted reply, a reply over 1 MiB that still
  reads, and a reply over 16 MiB that fails the stage with a note that names the cap (D64). A reply that is cut but has
  `result` in its first 64 KiB, with exit status 0, passes the stage, and one with a non-zero exit status or no
  `result` in the head still fails (D77). Conformance, on a headless
  `claude -p` session: `--agent` runs the named agent's prompt, model and `tools`; a listed tool runs with no settings
  rule; an unlisted tool is not available; on an agent with no `tools` key, a call that needs approval is denied when
  the user's settings hold no allow rule for it; a settings allow rule for a tool outside `tools` does not make it
  available; a settings deny rule for a listed tool wins over `--allowedTools`; the prompt is not consumed as an
  `--allowedTools` rule; `--agent` runs the file that the Claude catalog of step 1e names, including a repo file in a
  folder above the working directory (D44); and `--bare` does not load a project agent, so Claude exits 1 for it (D34).
  Playwright: none. By hand: one run on Claude, and one with an install made to a `--target` that is neither the project
  root nor `$HOME`.
- **Demo:** you can run `hello-plan` on Claude Code and read `PLAN.md`.
- **Release:** it merges after 1f-1. The conformance checks run before it merges. The conformance and hand runs used
  the agents with the model name `claude-sonnet-5-5`. The shipped agent specs name `claude-sonnet-5.5`, and an install
  writes `claude-sonnet-5-5` into each Claude agent file, converted by `claude_model_id` in `synth/` (#105, D58).

### 1f-3: ACP harness (optional)

- **Why now:** it is not needed for the first release, and it blocks nothing. It gives live stage output, which the
  CLI harnesses cannot give (see [1h](#1h-run-events); the `claude -p` json output has no live lines), and one client
  can drive any agent that speaks ACP. The Agent Client Protocol (ACP) is a JSON-RPC protocol
  over stdio. The client starts an agent program and drives it with `initialize`, `session/new` and `session/prompt`.
  The agent sends `session/update` notifications while it works and `session/request_permission` when it asks. The
  client can send `session/cancel`. The adapter commands and what was checked about agent selection are in
  [Sources](workflows.md#sources). The two CLI harnesses stay the default and the fallback. The core, the runner, the
  run state, trust, the canvas and 1g do not change.
- **YAML keys:** none new.
- **Canvas:** none.
- **API rows:** none.
- **Agent selection (checked on one build of each adapter).** Each harness selects the agent that the catalog of step
  1e names (D42, D44), and the agent runs with that file's prompt, model and tools. There is no fallback to a default
  agent. The answer to `session/new` confirms the agent, and a stage whose answer does not name it fails before the
  prompt is sent.
  - **Kiro.** `kiro-cli acp --agent <id> --agent-engine v2` runs a V2 file. A V3 file runs with `--agent-engine v3`, and
    the agent is the session mode, set through `session/new` `_meta.kiro.modeId`. That route is not in the public ACP
    specification, so the answer is the check.
  - **Claude.** `session/new` `_meta.claudeCode.options.agent` selects the agent, and the `agent` config option of the
    answer must equal the id. The catalog is the project root and the folders above it up to the git top folder, with
    no user folder (D44). An agent defined only in the user folder is not found by the adapter, so that is a usage
    error (exit 64) before the first stage, and not exit 77. The user folder is not in this catalog, so an agent that
    exists in the project catalog (the root or a folder above it) and in the user folder is the project file, and the
    trust summary and hash cover that file. What stays not verified is the adapter itself: it was not tried with the
    same name in both places.
- **Cases (not in the verified runs).**
  - A project `.claude/agents` file that is a link to a regular file: the catalog and the scan read it as that file
    (D60). A link to a folder, or one that leads nowhere, is refused with exit 77 and `tool_config_unreadable`, as for
    any such link in the scan.
- **Engine:** a third adapter behind the `Harness` trait, next to the Kiro and Claude adapters, using the launcher of
  1f-1. It speaks ACP over the adapter's stdio, with the standard library only unless the step shows that it cannot.
  Rules (D45):
  - **Names and choice.** `kiro-cli-acp` and `claude-acp` are separate `--harness` values. They are never chosen
    automatically, and the order of the [harness choice rule](workflows-spec.md#commands-and-exit-codes) does not
    change. `flow run` takes them. `flow view` does not, because the canvas lists no ACP harness (out of scope below).
  - **Install and minimum.** The engine installs nothing. `konductor doctor` checks that the adapter's version is at
    least the minimum of [Versions](workflows-spec.md#harness-invocation), with no upper bound, as for the Kiro and
    Claude minimums (D29, D34). It checks the version only. A version below the minimum is a `warn` and does not
    change the exit code of `doctor`. A missing adapter ends a run with the same exit as a missing CLI, and the run
    does not fall back to the CLI harness.
  - **Protocol.** ACP v1 only, and the verified adapters serve v1. An adapter that serves only v2 is refused when the
    first session starts: the stage is blocked with `SESSION_FAILED` and a message that names the version, and the run
    halts as usual (exit 1). Reevaluate if the adapters serve a later version.
  - **Process control.** One adapter serves one stage, and it ends with its process group when the stage ends. The
    adapter starts in its own process group, and the runner records the group and its start time in the run state, so
    the sweep of a killed owner, and a signal that the owner handles, end it like any other session (D24, D36, D49). It
    starts with a `PATH` of absolute folders only, as every session does, and a stop request ends its group like a
    deadline does (step [1h-2](#1h-2-stop-a-run)). At
    the stage limit the runner sends `session/cancel` and terminates the group in the same step, then kills it after
    the one 10 second wait of [Limits](workflows-spec.md#limits). On SIGINT, SIGTERM or SIGHUP the owner kills the
    adapter group (terminate, grace, kill) and sends no `session/cancel` (D53).
  - **Output.** The runner keeps the last 1 MiB of the agent's message text, which it builds from the updates, as it
    keeps the last 1 MiB of stdout for the CLI harnesses. The stage result is read from that text as before. Live
    updates go to the console tap of [1h](#1h-run-events) when the run has one, and are dropped when it has none.
    Updates are display data and never evidence (D8).
  - **Agent file check.** The runner hashes the agent file before and after each stage, and a change fails the stage.
  - **Permissions (D46).** No `--trust-tools` flag exists over ACP (D43). The runner answers each
    `session/request_permission` from the agent's own allow rules only: Kiro's `allowedTools` or `permissions.rules`,
    and the rules that step 1f-2 derives from a Claude definition's `tools`. It allows when a rule matches. Otherwise it
    denies, blocks the stage with the reason `SESSION_FAILED` and the denied tool in the stage message, and halts the
    run. It never grants more than the agent file, and the trust summary and hash do not change. A rule matches by an
    exact tool name, `Agent(<id>)`, or a prefix only for rules ending in `_*`, `/*`, `:*` or `.*`. Other rule text
    matches nothing, so the matching is stricter than on the CLI harnesses. The answer is the one-time option, chosen
    by its `kind` and never by its id. On Kiro the allow rules of the agent file apply with no request, an unlisted
    tool sends one, and the default policy adds no allows. The Claude adapter starts in mode `auto`, which runs a
    listed `Write` with no request, so the runner sets mode `default` with `session/set_config_option` and fails the
    stage if it cannot confirm it. Any later change by the adapter to a different mode value also fails the stage.
    Setting `default` again is not a change.
    `settingSources: ["project"]` turns off the allow rules of local settings. In the verified runs, an allow rule in a
    project `.claude/settings.json` did not apply and a deny rule in it did, and the cause is unknown. The agent file
    stays the only source of allows. The trust summary and hash cover that file.
- **Known limit.** On the verified build, Kiro rewrites a writable agent file at session start, so every
  `kiro-cli-acp` stage fails the agent file check unless the agent file and its folder are read-only. This is accepted,
  and the step is optional.
- **Not verified:** Kiro with non-empty persistent permission stores (a rule in one could allow a tool that the agent
  file does not list). Conformance against the real adapters: not verified, not a gate; the step is optional.
- **Open questions:**
  - How the adapter is located (on the PATH, or a Node entry point versus a standalone binary): not verified.
- **Out of scope:** changing the CLI harnesses, an ACP crate decision beyond "standard library only unless the step
  shows it cannot", ACP in the canvas, a permission prompt in the canvas, and ACP v2.
- **Tests:** unit: the frames for `initialize`, `session/new`, `session/prompt` and `session/cancel`, a v2-only
  adapter refused when the first session starts, the answer to a permission request (allow on a matching rule, deny and
  block with no match, and no grant beyond the agent file), a later change to a different mode value that fails the
  stage, the `doctor` check of the minimum version, the missing-adapter exit with no fallback, and for `claude-acp` an
  agent only in the user folder, which is exit 64 before the first stage. Each limit of
  [Limits](workflows-spec.md#limits) for the adapter has a test, and so has the agent file check. Functional: the
  adapter against a fake ACP agent that speaks scripted frames over stdio, a timeout that sends `session/cancel` and the
  terminate in one step and kills after 10 seconds, a signal to the owner that ends the group with no
  `session/cancel`, the sweep of an adapter group left by a killed owner (D24), updates dropped when the run has no
  console tap, and the 1 MiB cap on message text. Conformance on the real adapters is not verified. Playwright: none. By
  hand: one run through each adapter.
- **Demo:** you can run `hello-plan` with `--harness kiro-cli-acp` and with `--harness claude-acp`, and read `PLAN.md`.
- **Release:** it merges after 1f-2, on its own. A harness that cannot select the named agent is not released.

### 1g: Canvas server in Rust and `flow view`

- **Why now:** this joins the tracks. The stub stops being the server.
- **YAML keys:** none new.
- **Canvas:** none. The page talks to the contract. `WC_API_TARGET` points it at the Rust server.
- **API rows:** all six, from the engine. `startRun` answers `trust_required` with a `fix` that names the exact command
  and says to run it in a terminal in the project folder, then press Run again, for example `konductor flow trust hello-plan`, and `harness_unavailable` covers `claude`. `startRun` answers
  `already_running` while a run holds the lock (D22), and the wording of that rule in `openapi.yaml` changes in this
  step. The canvas cannot grant trust.
- **Engine:** an HTTP adapter on loopback with the launch code and session token, `getRun` reading the run state that 1d
  writes and applying the same [dead-owner rule](workflows-spec.md#run-stage-and-check-states) (a reader that finds the
  lock free takes it, re-reads the state and, for a run that still says `running`, ends the recorded session groups
  and then writes `halted`, and a reader that finds it held only reads, apart from a stop request (D133); D22, D36), `flow view` (which asks the trust
  question in its own terminal, D135, and takes `--port <n>` for use through an ssh tunnel, #635), saves with `base_hash` that follow the [canvas rule](workflows-spec.md#trust) and never move a trust
  record. Ports: an HTTP adapter only, with no new core port. `flow view` finds a workflow by name from the project
  root of `flow run`, found by `find_project_root` and read through one shared lookup, not from the working folder
  unless no root is found (D86, D87). A name that does not resolve to a
  file exits 64 and starts no server (D37). The server implements the six operations of 1a and the fields they carry,
  and also returns each stage's `kind` and `range` (D47, D48). It sends no `stage_fields` and no session fields, which
  1g-2 adds, so the page does not load against it until 1g-2 is in.
- **Tests:** unit: request guards. Functional: the stub's own HTTP test suite pointed at the Rust server, plus the drift
  test. The corpus fixtures carry each stage's `kind` and `range`, because the corpus tests of the stub run against the
  integration branch (D48). The cases for `listAgents`, the field information, the session fields and `listRuns` are
  in [1g-2](#1g-2-agent-list-fields-and-history), and the real-server run of the stub's suite skips them, each with its
  reason, until 1g-2 (and for `getRunEvents`, [1h](#1h-run-events)). The page tests that need `stage_fields` are not
  skipped. They fail until 1g-2 is in, and 1g and 1g-2 merge back to back. The real server does not serve the library list,
  entry and copy operations of the contract (1.11.0), so the 35 library cases of the stub suite are skipped on it until
  step 1i, each with its reason, and the 3 run cases that need the `name` of `POST /api/run` (1.12.0) are fixed inside
  the 1g run-endpoint commit when the fix is small and needs no design choice, and skipped with a reason otherwise (D75;
  #327 and #356 are open). `flow view library/<name>` exits 64 and starts no server, with the "No built-in workflow
  named" message for a name that is not built in and the sentence that a built-in workflow cannot be the root of a
  canvas session for one that is, and so does `flow view <name>` for a name that matches no file (D37). The name is
  optional (#637, contract 1.30.0): `flow view` with no name looks nothing up and starts with no workflow open, and the
  page opens on its start screen, which has no recipe to keep editing and lists the recipes of the project to open (#639). A guard test
  runs `flow view` and `flow run` over a project-only, a home-only and a both-places workflow, from the project root
  and from a subfolder, and checks that both resolve the same file (D86). `getRun` on a run whose owner was killed
  ends the recorded session groups before it reads `halted`
  (D36). The server sends the Content-Security-Policy header with `frame-ancestors 'none'` on the response that serves
  the page. Playwright: the 1b and 1b-2 tests run with `WC_API_TARGET` on the Rust server, with 1g-2 in. A save that
  changes the workflow, a prompt-only edit included, leaves the record, and the next Run answers `trust_required`. A
  test that runs after a save first confirms the workflow with `konductor flow trust <name> --yes`.
- **Demo:** you can run `flow view hello-plan`, edit a prompt in the browser and save, confirm the changed workflow with
  the command the `trust_required` dialog shows, and run it on a real harness. The page loads only with 1g-2 (D47).

### 1g-2: Agent list, fields and history

- **Why now:** the canvas contract has grown since 1g was cut. 1g builds the contract of its own cut, and this step adds
  what 1g leaves out, so the page loads on the real server, the canvas can offer the agents a stage may name, show what
  each editable key takes and list past runs (D47). The build calls this step `1g-3`, because its pull request is the
  third of 1g, after the contract view and the server. It needs 1g and nothing else, and it merges back to back with
  1g, because the page does not load against 1g alone.
- **YAML keys:** none new.
- **Canvas:** the page loads, because it needs `stage_fields`. It offers the agents of `listAgents` for a stage's
  `agent`, and a stage may still name an id that is not on the list, which the page keeps as it is. It reads the field
  information to show what each editable key takes. The contract gives the data and does not fix the controls.
- **API rows:**
  - `listAgents`: the specialist agents in the order of their ids, each with a short line. An orchestrator is not
    listed, and the server does not look up whether a named agent exists. The list is a fixed table in the server,
    because the agent catalog of step 1e finds one agent by its id and cannot list, and a test compares the table with
    the contract's example.
  - The field information: `stage_fields` in the answer of `getWorkflow`. For each kind of stage it names the editable
    keys and what each takes. It is built from the limits the checker enforces, so a form and the check cannot differ,
    and it is the same for every text.
  - The session fields: `konductor_version`, `capabilities` and `limits` in the answer of `createSession`. The limits
    are the checker's constants.
  - `listRuns`: the runs of the open workflow, newest first, at most `limit` of them (1 to 200, default 50), each with
    its goal cut at 2048 characters (D62), and its `finished_at` (`null` while the run is `running`) and `harness`, with
    the values that `getRun` gives for the same run (contract 1.17.10, #596), so a client needs no `getRun` call per row.
  - `getRunEvents` is not in this step. 1h serves it.
- **Engine:** the operations on the HTTP adapter of 1g, with no new core port. The run state gains the `goal` key, and a
  state document with no goal, or a goal that is not a string, reads as empty (D62, D93). `getRun` and `listRuns` share
  one function for the [dead-owner rule](workflows-spec.md#run-stage-and-check-states), so a run whose owner is gone
  reads `halted` in both. `listRuns` sorts the runs, cuts the list to `limit`, and settles only the rows it returns, so
  `read_run` no longer scans the whole runs folder (6.19 s to 1.31 s for `limit=200` on 10,000 folders). A `running`
  state with a dead owner is settled when it is a returned row, and a live run is never ended. If the folder of a run
  cannot be written, the run is left as it is and reads `running`, and `getRun` and `listRuns` still answer 200 (D93).
  `flow view` passes the version of the program to the server for the session. `capabilities` lists the operations the
  server serves, as the contract says a client reads it. The server leaves `getRunEvents` out of `capabilities` until
  [1h](#1h-run-events), so a client can tell, and the canvas page reads `capabilities` to know this (D92). A server
  lists the operations it serves, in `capabilities`. The owner of
  the canvas API may reword the contract line that says a server lists every operation of the document.
- **Tests:** unit: the agent list against the contract's example, the field information against the contract, a state
  document with no goal, and the order of runs that start in one second (by the creation time of their folders, then
  by id). Functional: the stub's cases for these operations, pointed at the Rust server, with the skips of the
  real-server run taken off, and the drift test. A test calls each operation in `capabilities` on its path and checks
  that an operation that is not listed is not answered. The `getRunEvents` cases and their skips come off in 1h. The
  skips that remain name their reason, among them the library cases (D75). Playwright: the 1b and 1b-2 tests pass on the Rust server, and a test picks an
  agent from the list and saves.
- **Demo:** you can open `flow view hello-plan`, see the page load, pick an agent for a stage from a list, and see what
  each editable key takes.
- **Release:** it merges after 1g, back to back with it, and before 1h. The merge order of the two is chosen at merge
  time, and the pair must not stay half merged.

### 1h: Run events

- **Why now:** the canvas wants to show a run as it goes, and `state.json` holds only the current state. Owner: the
  user. Status: not started. The brief is `handoff/workflows-build/events-step-brief.md` in the build handoff folder
  (not in the repo). It follows 1g-2.
- **YAML keys:** none new.
- **Canvas:** none. The page talks to the contract.
- **API rows:** `getRunEvents` is served by the real server, and `capabilities` lists it. The route is
  `GET /api/runs/{id}/events` with the query `after` and `wait`, and it answers `events`, `next` and `finished`. The
  event types are `stage_state`, `console` and `run_finished`. `getRunEvents` answers early with no events when the
  server already holds waits for the run, and a client waits at least 1 second before the next call. A paged answer
  says `finished: false` until it reaches `run_finished`. A finished run asked for `after` above its last `seq` answers
  200 with `finished: true`, and 400 only for a run that is still running (contract 1.17.1, D124, D128). A line that
  arrives between reserve and publish is numbered above the stored end, so `high_water` is not a safe cursor while a
  reservation is outstanding, and the reader holds it back (D128). A `passed` `stage_state` event carries the stage's
  `outputs`, as each stage of `getRun` does, and no other stage event has the field (contract 1.17.11, #597, D131).
- **Engine:**
  - The `outputs` that the server serves are the paths a stage reported, for a passed stage only, as project-relative
    paths. A path that breaks the path rules is left out, with the same `path_problem` check that the result parser
    uses. The server reads the events log before the state, because the runner writes the state before the event, so a
    `passed` event always carries its outputs. A state with no `reported_outputs` key reads as "no stage reported
    anything". At most 256 paths of 1024 bytes each are served: the first 256 are kept, and a longer path is left out
    (contract 1.17.11). The stored list is not cut, and what a stage may report is unchanged (D131).
  - The run store (`FileRunStore::write_state`) appends one line of `events.jsonl` for each stage change and for the end
    of the run, after it writes `state.json`. A reader that finds the log behind the state completes it by replay
    (`missing(log, state)`), so a crash between the two writes loses nothing. There is no sink on the runner (D100).
  - An append-only `events.jsonl` next to `state.json`, one line per kept event, each with `seq`, `at` and `type`. The
    run id is the folder name, and the server adds it when it serves the event. `state.json` keeps only the current
    state.
  - The file reader and writer reject a `seq` above 2^53 - 1, the largest whole number a JS canvas keeps exactly.
  - The `at` of a stage event is whole seconds, in `events.jsonl` and in the sink.
  - A console tap, handed to the harness through `build_harness`, gives each line of a session's output to a bounded
    in-memory hub, which keeps the last 1000 lines for each run. The hub cleans a line in this order: escape sequences
    are removed, control characters become spaces, each part that may be a credential becomes "(not shown)", and the
    line is cut at 8192 bytes of UTF-8 at a character boundary. A part is judged by each maximal run of key characters
    inside a token, with leading and trailing punctuation stripped, so a secret glued to a trailing backslash, "&", "."
    or "!" is still hidden. The prefix rule applies to key shapes only, so words like "Asia" and "sk-learn" stay. The
    tests that judge a token are the secret tests of D101 only, so words, paths and URLs stay. The cleaning happens in
    the hub, not in the runner (D96).
  - Console lines are live only. They are never stored, and a run that ended more than 60 seconds ago has none.
  - The 1g server reads the file and adds the live lines of the runs it started. The core port `ProcessLauncher` gains
    one method with a default, `launch_tapped`, which hands the tap the lines of the child's output. `Launch` and the other implementors are unchanged, and no
    other core port is new (D97).
  - A `Console` event is written in the form a client is served, and the file reader refuses it, so a console line is
    never read back from the log.
  - The README and the changelog describe the new file.
- **Tests:** unit: the sink, the no-op default, redaction, the cap, the order of `seq` and its upper limit. Functional:
  the stub's `getRunEvents` cases pointed at the Rust server, and the drift test. The real-server run of the stub's
  suite stops skipping them. The fake harness emits console lines, so the tests have lines to read.
- **Demo:** you can run `hello-plan`, ask for its events with `getRunEvents`, and read the stage changes in order.
- **Release:** it merges after 1g-2, on its own.
- **Open points for the write-up:** see [the open question on events](#open-questions).

### 1h-2: Stop a run

- **Why now:** the canvas had a Stop button with nothing to call, and a terminal user could only press Ctrl-C in the
  owner's terminal. Owner: the user. Status: merged. The engine and the reason (#600), the route (#603) and the command
  (#606) are on the integration branch (D133). The rules are in [Stopping a run](workflows-spec.md#stopping-a-run).
- **YAML keys:** none.
- **Canvas:** none in these three pull requests. Two page changes followed them: #611 rewrote the sentence for
  `STOPPED` in the page's table of stage reasons, and #614 made Stop run call `POST /api/runs/{id}/stop` and read
  **Stopping** while it asks.
- **API rows:** `stopRun` (`POST /api/runs/{id}/stop`, contract 1.17.14), the error code `not_running` (409), the reason
  `STOPPED` (contract 1.17.13), and `capabilities` lists `stopRun`.
- **Engine:**
  - #600: the request file and its look every 250 milliseconds (the launcher, the fake harness, and the top of each
    stage), the new end value `Stopped` in the three end enums of the launcher and the harnesses, the reason `STOPPED`
    in the runner, and the arm order of the wait: exit, interrupt, stop, deadline. `flow run` and `flow view` hand the
    look to the launcher. `StopMarker::request` is an error when `stop` is a link, a folder or a pipe, and its messages
    name paths from the project root. An ACP harness (step 1f-3, #296) takes the same stop check: its wait looks at it, ends the
    adapter's group like the other harnesses, and reports `SessionEnd::Stopped`, so the stage is `blocked` with
    `STOPPED`. A stop between stages still applies.
  - #603: the route. It checks in the order body, run id, state, the starts lock, the dead-owner settle, a second read
    of the state, and the holder of the workspace lock. It never signals a process.
  - #606: `flow stop`, with the root rules of `flow verify`, one read of the state, one look at the lock only for a
    state that says `running`, and a second read of the state when the lock is free or held by another run. It settles
    nothing and waits for nothing. `cli/README.md` gains its command, rows and sentences.
- **Tests:** unit: the arm order over all sixteen combinations, the request over a link, a folder and a pipe, the
  messages without an absolute path, the decision of `flow stop` over every holder and status, and the second read.
  Functional: a run with a held first stage is stopped by a request file, by `stopRun` and by `flow stop`, and each
  gives `blocked` with `STOPPED`, `halted` and exit code 1 with the later stages `pending`; a stop between stages starts
  no session; a stop after the last session leaves the run `passed`; a request in a finished run's folder changes
  nothing; a busy claim answers 202 and writes the request, and a lock that names another run answers 409 and writes
  none. The real-server run of the stub's suite skips one case, a run blocked for `STOPPED`, with its reason.
- **Demo:** `flow run` with the fake harness and a held first stage in one terminal, `flow stop <run-id>` in another, and
  the first prints `stage plan: blocked (STOPPED)` and exits 1.
- **Release:** the engine pull request first, then the route and the command, each on its own. All three are merged.
- **Open points for the write-up:** none. A request that the owner has not yet read leaves no sign on the run, so the
  page keeps its own "Stopping" state.

### 1i: Create, library and the shipped review workflow on the real server

- **Why now:** the page can create a workflow and copy a Library entry, and the real server answers 404 to all four
  calls (D91, D75). The review workflow must also be reachable by name from the CLI.
- **YAML keys:** none.
- **Canvas:** none. The page talks to the contract.
- **API rows:** `createWorkflow`, `listLibrary`, `getLibraryWorkflow` and `copyLibraryWorkflow`, and the additive error
  code `no_project` (D98). The contract rows for them, with a version note, travel with the pull request that needs
  them, and the contract owner reviews them there.
- **Engine:** the review workflow built into the binary, and a lookup by `library/<name>` and by bare name (D102). The
  commands that take it are `flow check`, `flow show`, `flow run`, `flow trust` and `flow trust --revoke`, and `flow
  view` refuses it. Its trust record is keyed by `library/<name>` (D103), and a skipped file that shares its name is a
  usage error (D104). The session root is mutable and carries a generation counter, and create and copy go through one
  write path (D98).
- **Tests:** unit and functional tests for the shipped table, the lookup, the create path and the three library
  routes. The stub suite's create and library cases run against the real server: 23 of the 53 cases that are skipped
  today come off in this step, and 4 more come off after slices 2 and 3a. The 23 that give the stub its own table stay
  skipped as stub-only, and one that waits on a clock does too.
- **Demo:** you can press New recipe, name it and run it after `flow trust`, and see the review workflow listed as
  planned until slices 2 and 3a.
- **Split:** the shipped table and the CLI lookup (PR 1), the create path with the contract rows it needs and the
  mutable root (PR 2), and the library routes with their contract rows (PR 3). A fourth change turns the four library
  cases on once slices 2 and 3a land.
- **Release:** it merges after 1g-2, on its own, and ships in one release with slices 2 and 3a, because until they land
  `flow check` and `flow run` of the port exit 65 with the diagnostics of the keys the build cannot read.

### 1j: Install records outside the repo

- **Why now:** issue #176. A repo that is an install target and ships its own manifest is not asked when a pull changes
  an installed file and the manifest together (D59, D115). It is follow-up 2a and blocks the first release. Lifting the
  front matter restriction is follow-up 2b (D117) and stays open.
- **YAML keys:** none.
- **Canvas:** none.
- **API rows:** none. The contract and the stub do not change.
- **Engine:** the home index entry gets a `files` list of `{strategy, path, sha256}` (D115), built with
  `IndexEntry::new`, which takes the four existing fields and leaves `files` empty. `install` and `update` write records
  for the strategy they wrote, from the hash the strategy computed as it wrote the file (taken from the slot the strategy hands to the manifest, in
  memory, and never read from the manifest file), and carry the records of the
  other strategies. A record whose strategy is not in the final list of the entry is dropped, which covers a switch
  between the two Kiro variants. The write-ahead entry keeps its records, and `update` reads them before its
  write-ahead. The version skip is not taken when the entry has no records for the strategy (D116), and `uninstall`
  drops the records of the strategy it removes, or the whole entry with the last one. `installed_files` reads the
  records only, and returns none when the index has more than one entry for the target. The scan always counts a file
  under `.kiro/agents/` (D118). The front matter rule of D59 and D68 stays (D117). Every index write takes a small lock on
  the index file and changes only the entry of its target, merged into the fresh entry (D119). `install` and
  `uninstall` hold the install lock and `update` does not, and no wider lock is added (D119).
- **Tests:** an install of one strategy does not record another strategy's changed file, at unit level and through the
  binary with two strategies, a changed file and manifest, and `flow run` exits 77. A failed run keeps the records of the
  other strategies. A switch between the Kiro variants drops the old one's records. An update and an install at the
  current version write when the entry has no records, and keep the records when it has them, through the real order of
  `update`. An entry that is in progress vouches for nothing, with records present. A complete entry with no records
  leaves nothing out, even when the manifest matches. Two entries for one target leave nothing out. Two index writes for different targets both survive, and a final write
  that fails or times out leaves the entry in progress. Records round trip,
  an index without `files` reads empty, and bad records and more than 2048 are dropped on read. A symlink, a file that
  is not regular and a file over 1 MiB are not recorded. A `.kiro/agents/` markdown file is counted whatever the record
  says. The test of `flow.rs` that pins "the set is taken once" is rewritten to add the record to the home index
  mid-run, because the manifest is no longer read. Every test that touches the index uses a scratch home.
- **Demo:** install, trust a workflow, run `update`: no new prompt. Change an installed agent file and the manifest, run
  again: exit 77.
- **Split:** the index shape, its checks on read, its lock and `IndexEntry::new` (PR 1, nothing observable changes), the writers,
  the skip rule and `uninstall` (PR 2, records are written and nothing reads them), and the reader, the `.kiro/agents/`
  rule, the `cli/README.md` Trust paragraph and the `flow.rs` doc comments (PR 3). No code PR edits `docs/design`.
  PR 3 edits `installed_files` and tests in `flow.rs` and the README, so it merges after the library lane's changes to
  the same files, or takes a mechanical rebase.
- **Release:** before the first release. Existing installs ask again once when the binary ships, and once more at the
  first plain `update` that writes records (D116).

## Slice 2: Data between stages

- **Why now:** the port needs params and a way to pass work between stages, and slice 1 gives stages no declared way to
  pass data, so they can only share files they happen to write.
- **YAML keys:** `stages[].outputs` as a map of output name to path, `params.<name>` with `type: string`,
  `description`, `default` and `required`, and template references `{run.param}` and `{stage.output}` in prompts, where
  `{stage.output}` renders as the output's path. The escape for literal reference text is defined here
  ([spec](workflows-spec.md#stage-prompts), D105). `stages[].outcome` is a slice 1 key.
- **Canvas:** a params panel, an outputs editor on each stage with a row per name and path, and a diagnostic on a bad
  reference.
- **API rows:** `getWorkflow`, `saveWorkflow` and `checkWorkflow` carry the new keys. `startRun` takes the declared
  params, so the contract's `params` object widens beyond `goal`.
- **Engine:** add a template parser that runs once at load (no regex substitution), param resolution, `flow run
  --param name=value`, the `Files this stage must write` line in `stage_prompt`, a load-time check that each
  `{stage.output}` names a declared output, and a runner check that each declared output is new or changed during the
  stage.
- **Tests:** unit: hostile-input tests for templates, a reference to an undeclared output, a reference to a later
  stage's output (`INVALID_VALUE`), references to the same stage's and an earlier stage's outputs (accepted), `{1.5}`
  left literal, output and param names that break their patterns (`INVALID_NAME`), a reference that renders the path and
  not the content, golden prompts with and without `outputs`. Functional: on the fake
  harness, a stage that does not write its output is blocked, a stage whose output existed before and is unchanged is
  blocked, and a stage that creates or modifies it passes. Playwright: add a param, add an output name and path, run.
- **Demo:** you can have a `plan` stage declare `design: DESIGN.md` and an `implement` stage told to read
  `{plan.design}`, which renders as `DESIGN.md`, with the run blocked if the file is missing.
- **Already in the PoC:** stage outcome validation, transport through the contract, stub and client, and read-only
  display in Properties. The engine reads `stages[].outcome` and writes its prompt line as a slice 1 key. Outcome
  editing and the planned params and outputs work are not built yet.

## Slice 3: Checks and command stages

Slice 3 ships in two steps. 3a is in the first release. 3b is not.

### 3a: Checks

- **Why now:** a stage should pass on evidence Konductor gathers itself (D8), and the port needs it.
- **YAML keys:** `intent.accept[].run` and `stages[].done_when`.
- **Canvas:** a check editor for `file` and `run` kinds, and a `done_when` picker.
- **API rows:** `getWorkflow`, `saveWorkflow`, `checkWorkflow`. `getRun` has to report check states, and how it reports
  them is an [open question](#open-questions).
- **Engine:** run a `run` check as argv with no shell in the project root, `done_when` gating a stage, check states
  (`verified`, `deferred`), `flow verify <run-id>` (which asks for trust as `flow run` does, and reads the run state
  that 1d writes) with its three results and exit codes. A workflow with a `run` check needs confirmation in every
  scope (D109), a check runs under `timeout` (D110), and `flow verify` takes the workspace lock and writes the check
  states back to the run state once, at the end (D107). `flow verify` finds a run recorded as shipped among the
  built-in workflows, and its lookup does not fall back to the shipped library when a project or user folder was asked
  for (D130). A `flow` command finds the project root by the
  [rule in the spec](workflows-spec.md#commands-and-exit-codes).
- **Tests:** unit: quoting and argv tests, the result table. Functional: on the fake harness, a failing command fails
  the stage, a check past its time limit blocks it, and `flow verify` repeats it. Playwright: add a check, attach it to
  a stage, see it fail.
- **Demo:** you can attach a `run` check to a stage and see the stage block when the command exits non-zero.

### 3b: Command stages and `intent.writes`

Not in the first release. See [the stubs](#slices-not-in-the-first-release).

## Slice 4: Loops

A failed stage can send the run back to an earlier stage, with a limit. The rules are in the
[spec](workflows-spec.md#loops-slice-4). The slice has six steps, each its own pull request. Steps 4a to 4e leave
`BUILD_SLICE` at 3a, so a loop key reports `NOT_SUPPORTED_BY_THIS_BUILD` in a build until 4f raises the constant in the
engine (`workflow-engine/core/src/keys.rs`) and in the stub (`workflow-canvas/stub-api/core/keys.ts`) together. The
engine key and the canvas control reach a user in the same tagged release (D13). 4a adds a cargo feature, `preview-slice-4`, to
the core crate. The adapters crate and the CLI crate forward it. With the feature on, the build slice is 4 and 3b stays
skipped. The stub takes the same setting from the environment variable `KONDUCTOR_BUILD_SLICE` (until 4f, as
[Slice 7: Reuse](#slice-7-reuse) notes), which only the test harnesses set: the stub suite, and from 4e the stub that Playwright starts. Tests, demos and CI jobs of 4a to 4e build
with the feature, and no release build enables it. A test on the release binary, run in CI before 4f, asserts that its
build slice is 3a. 4a rewrites the doc comment of `check_text` that says no later slice can be checked.

Both files order slice 3b before 4, so raising the constant to 4 would also honor the 3b keys, which no engine or canvas
control serves. 4a adds a list of slices that a build skips, holding 3b, to both files. A key is honored when its slice
is at or below `BUILD_SLICE` and not in the list. Slices 5 to 7 use the same list if they ship out of order.

- **Why:** a review stage that finds problems needs a way to send the work back, and a limit that ends the loop.
- **YAML keys:** `stages[].on_fail`, `stages[].max_iterations` and `stages[].on_exhausted`.
- **Canvas:** a picker for `on_fail`, a number field for `max_iterations`, a `halt` or `continue` choice for
  `on_exhausted`, a back edge in the graph, a pass counter and pass list in the Execution tab, and a pass choice in the
  output view.
- **API rows:** `getWorkflow`, `saveWorkflow` and `checkWorkflow` carry the keys and the three diagnostics. `getRun`
  carries `iteration` and `passes`. `getRunEvents` carries `loop_repeat`. `getStageOutput` takes `iteration`. The
  contract (`workflow-canvas/api/openapi.yaml`) takes version 1.40.0.
- **Tests:** per step below. The loop cases of the shared conformance files sit in their own folder, which both loaders
  check with the `preview-slice-4` feature on. They hold one file for each diagnostic and one valid loop file.

### 4a: Format and checks in Rust

- **Adds:** the `preview-slice-4` feature and the stub's build parameter, and the list of skipped slices, used by every predicate
  that compares a slice with the build: `keys::status`, `keys::honored_names`, the key tests in `core/tests/keys.rs` and
  the stub's `isBuiltIn`. Also the line about `BUILD_SLICE` in `workflow-engine/README.md` and the module comment in
  `keys.rs`, the three keys in the core crate (types, `flow check` and `flow show` output), the codes
  `LOOP_TARGET_INVALID`, `LOOP_OVERLAP` and `LOOP_TOO_LONG`, the `MISSING_KEY` rule for `max_iterations` and
  `on_exhausted`, and the worst case count. The cases that use a loop key as an unsupported key move to a key that stays
  unsupported, such as `parallel`: `workflow-engine/core/tests/codes.rs`, `workflow-engine/core/tests/keys.rs`,
  `workflow-canvas/stub-api/core/validator.test.ts` (its suggestion case) and `cli/konductor-rs/tests/flow_e2e.rs`. The comments that call
  `on_fail` a later slice in `workflow-engine/library/k-adversarial-pull-request-review.yml` and
  `workflow-canvas/stub-api/core/library-review.ts`, and the comment in
  `workflow-engine/library/k-context-gathering.yml` that says the format has no loop, are corrected.
- **Needs:** 3a.
- **Tests:** unit: each key's type and range, a target that is later or unknown, an entry that is its own tail, two
  bodies that touch, the position of each diagnostic, a worst case of exactly 100 and of 101, and a build at slice 4
  that still reports `intent.writes` and `stages[].run` as unsupported.
- **Demo:** in a build with `preview-slice-4`, `flow check` on a looping file says ok, and on each broken file prints
  its code.

### 4b: Prompt, state and events

- **Adds:** the repeat context and its two prompt lines in the shared prompt text (the path with references and the path
  without), the prompt size margin, `iteration` and `passes` in the run state for a stage of a body, `iteration` on its
  `stage_state` events, the `loop_repeat` event with the catch-up per stage and pass in `events::missing_with_loops` and
  `Progress::replay`, and the stage record names `stages/<index>-<stage>.<k>.jsonl`, with the matching line in
  `workflow-engine/README.md`.
- **Needs:** 4a.
- **Tests:** golden tests for a first pass, a later pass with failed checks, a later pass with none, a stage that is its
  own entry and a stage whose prompt has a param reference, and a test that a stage outside a body gets a byte for byte
  identical preamble. A replay test where the log lags the state by one repeat, and one where the state was written at
  step 2 with no `loop_repeat` logged. Unit: a state document and a log with no `iteration` read as pass 1 with no
  passes.
- **Demo:** you can read both passes of a stage from a fixture run state.

### 4c: The runner repeats

- **Adds:** the run rules: a failed tail with passes left resets its body and starts the entry, `LOOP_EXHAUSTED` with
  `halt` and with `continue`, two state writes for a repeat, a per-pass prompt built at run time, an output baseline
  before every pass, every `done_when` check of the tail run once the result and outputs pass, the reason precedence for
  mixed check ends, the change to the dead-owner sweep in `end_abandoned` (with no stage running, the next `pending`
  stage is blocked unless a stage is `blocked` with a reason other than `LOOP_EXHAUSTED`; a test covers an exhausted `continue` loop followed by a
  later loop), the tail gate that runs every check (`gate_tail` beside `gate_stage` in `core/src/checks.rs`, which
  returns the failed check ids and whether a check could not start), the reason `LoopExhausted` with the code `LOOP_EXHAUSTED` in
  `core/src/result.rs`, a check that ran and failed set back to `deferred`, the loop spans passed to `missing_with_loops` by
  `append_missing` and the canvas events look, read from the kept workflow copy as `Workflow::loop_bodies` reads them, and fake harness scripts where a stage entry
  may be a list of replies, used in pass order with the last one repeating, while a plain entry keeps working. Stop,
  `resumeRun` and `flow verify` follow the spec.
- **Needs:** 4a, 4b.
- **Tests:** functional, on the fake harness: a loop that passes on its second pass; a loop that is exhausted with
  `halt` and with `continue`; `SESSION_FAILED`, `TIMEOUT` and `STOPPED` that never repeat; a stop between a failed tail
  and the entry; a tail with one check that fails and one that cannot start; a run whose owner is killed on each side of
  the state write; a resume from inside a body, with the kept pass recorded in `passes` when the body repeats; unchanged
  outputs on a repeat; and the one hour of checks across passes. Every functional test asserts that the session count is
  at most the worst case of the file.
- **Demo:** in a build with `preview-slice-4`, `flow run` on a write and review recipe with a fake script whose review
  stage replies `fail`, then `pass`, shows two passes of both stages.

### 4d: Contract, stub and server

- **Adds:** the contract version (with every amended passage listed in the spec's Loop canvas section), the stub
  validator with the three codes, the reason list of the contract, the stub run model with `iteration`, `passes`,
  `loop_repeat`, the reason `LOOP_EXHAUSTED` and the `getStageOutput` parameter with its 400 for a bad `iteration` and the `stageOutputIteration` capability, and
  the same on the real server, whose served events take the `detail` and the outputs of their own pass (by stage and
  `iteration`), not those of the stage's latest pass. The `diagnostics` example in `openapi.yaml` that uses `on_fail` moves to a key that stays
  unsupported. The stub suite sets `KONDUCTOR_BUILD_SLICE` for the stub, and its tests check the loop corpus
  folder, which the Rust loader checks from 4a. The stub renders no stage prompt, so only the real server refuses a
  prompt over 94208 bytes in a body.
- **Needs:** 4a for the contract and the stub, and 4b and 4c for the real server.
- **Tests:** `npm run api:lint`, the drift test, the stub suite against the stub and against the real server, and the
  shared conformance files against both loaders.
- **Demo:** in the same build, `curl` on a run served by `flow view` shows `iteration`, `passes` and the repeat event.

### 4e: The canvas page

- **Adds:** the controls, the back edge, the pass counter and list, and the pass choice for stage output (shown only with the `stageOutputIteration` capability), and one plain
  sentence for `LOOP_EXHAUSTED` with a Playwright case. The Designer keeps every other byte of the file when it writes
  the three keys, and writes no key for a control the user leaves alone.
- **Needs:** 4d.
- **Tests:** Playwright: set the three keys and see them in the saved file, clear `on_fail` and see the other two keys
  go, see a back edge, a run with two blocked stages, run a looping fake run and read both passes, pick the first pass's
  output. Real screenshots of the Designer and the Execution tab, light and dark, go in the pull request. The canvas
  guide gets its screenshots in 4f.
- **Demo:** you can draw a loop in the canvas, run it and read each pass.

### 4f: Release

- **Adds:** `BUILD_SLICE` moves to 4 in the engine and the stub. The user guide takes loops out of "Not in this build"
  and has a section and an example file, in the Markdown guide and in `tools/build-user-guide/html_workflow_edits.py`.
  It updates the `flow run` paragraph of `cli/README.md` (the blocked-stage rule and the reason list). It adds the
  canvas guide screenshots. It removes the three loop rows from the later-slice table of
  `workflow-canvas/stub-api/core/validator.test.ts`. It removes the `preview-slice-4` feature and the stub setting (with its line in
  `workflow-canvas/stub-api/web-servers.ts`), takes the loop titles out of the skip list of
  `workflow-canvas/scripts/e2e-real.sh`, and the release-binary test
  then asserts slice 4. The `[Unreleased]` line of `CHANGELOG.md` moves under `### Added` and says loops are supported.
- **Library rows:** the planned rows in `workflow-engine/adapters/src/shipped.rs` are re-checked. Slice 4 covers the
  maker-checker and capped revise loops that `k-design-doc-creation` and `kiro-spec-workflow` wait for, and the fix
  loops of `k-full-sdlc`. Each row's `waits` text keeps only what is still missing, such as the human gates of slice 5.
  A row turns ready only when its text checks clean.
- **Needs:** 4c, 4e.
- **Checks:** the one-slice-per-key test passes. A run by hand on each real harness shows a repeat.
- **Demo:** you can send a failed stage back to an earlier one, with a limit.

## Slice 5: Human gates

A run can stop at a stage for a person's decision or typed answers. The rules are in the
[spec](workflows-spec.md#human-gates-slice-5). The slice has fifteen steps, each its own pull request. Steps
5a to 5m leave `BUILD_SLICE` at 4, the value 4f sets, so a gate key reports `NOT_SUPPORTED_BY_THIS_BUILD` in a build until 5n raises the
constant in the engine and the stub together. The engine key and the canvas control reach a user in the same tagged
release (D13). 5a adds a cargo feature, `preview-slice-5`, to the core crate, and the adapters and CLI crates forward it. With
the feature on, the build slice is 5 and 3b stays skipped. The stub's tests pass slice 5 to its check, and from 5i
`STUB_BUILD=5` (until 5n, as [Slice 7: Reuse](#slice-7-reuse) notes) sets it for a stub server that a test or a demo starts. Tests, demos and CI jobs of 5a to 5m build with the feature, and
the release-binary test asserts slice 4 until 5n.

- **Why:** a workflow needs to stop for an approval or an answer that only a person can give, and no workflow key may give it.
- **YAML keys:** `stages[].human_review` and `stages[].human_input`, with `outputs` on both and the loop keys on
  `human_review`.
- **Canvas:** a stage kind choice, the gate fields, the gate mark in the graph, a form for the waiting stage and its
  countdown.
- **API rows:** `getWorkflow`, `saveWorkflow` and `checkWorkflow` carry the keys. `listRuns` carries the `waiting` status. `getRun` and `getRunEvents` carry the `waiting` status, `wait_ends_at` and the two reasons. `getRun` also carries
  `kind` on every run stage, and `answer_open`, `instruction`, `outcome`, the question names and paths and the note path of a waiting stage. `answerStage` is added. The contract takes the next
  minor version.
- **Not doing:** typed choices, lists and yes or no questions as answers (slice 13 types); answering from a param, flag,
  environment variable or script on a real harness; a limit other than 60 minutes; showing earlier stage output inside the gate; a gate
  that starts a session; identity of the person; a total cap on the time a run waits (a resume starts a new wait); a gate inside a parallel stage (slice 6 decides).
- **Tests:** per step below. The gate cases of the shared conformance files sit in their own folder, which both loaders
  check with the `preview-slice-5` feature on, the stub loader from 5b.

### 5a: Format and checks in Rust

- **Adds:** the `preview-slice-5` feature, the two stage-kind keys and the `outputs` and loop-key rules for a gate in
  the core crate (types, `flow check` and `flow show` output), the gate cases in the shared corpus, and the loop rule
  changes: a `human_review` in a body, `human_input` refused in a body, `on_fail` on `human_review`, `on_exhausted: continue` refused there, and a gate that counts
  0 in the worst case. The CI job builds and tests with
  `preview-slice-5`. `flow run` of a file with a gate exits 64 (from 5g the fake harness is exempt, and until then the tests call the runner), and `startRun` answers 422 `not_available`
  (a code it already has for a planned Library entry, a preview-only answer outside the contract, checked after
  `invalid_workflow`), and the real server's workflow routes refuse a gate file the same way, with "this build does not run
  gates here". This refusal is the only one: 5g lifts it on `flow run` and 5j on `startRun` and the workflow routes, and the tests of 5d to 5f and 5h
  call the runner below it. The golden tests of `stage_prompt` gain a gate in `<earlier>` and `<later>`. The cases that use
  a gate key as an unsupported key (`workflow-engine/core/tests/codes.rs`) drop the gate entries, which `uses` already covers, and `workflow-engine/core/tests/keys.rs`
  gets a value for each gate key and asserts slice 5 with the feature on.
- **Needs:** 4f.
- **Tests:** unit: a gate output path under `.git`, `.konductor` or a tool configuration path or equal to another stage's output, in any letter case, or with a bidirectional control character, the exit 64 of `flow run` and the 422 of `startRun`, each diagnostic of the Gate keys list with its position, a `STAGE_KIND_AMBIGUOUS` case with `agent`,
  and a worst case with gates in a body.
- **Demo:** `flow check` says ok on the example file and prints a code on each broken file.

### 5b: The stub validator

- **Adds:** the same rules in `workflow-canvas/stub-api/core`, the corpus check against the stub loader, the stub's build
  parameter (read only by its test harness) and dropping the gate rows of `validator.test.ts`, which `uses` already covers.
- **Needs:** 5a.
- **Tests:** the stub validator suite and the shared conformance files against both loaders.
- **Demo:** the stub refuses and accepts the same files as `flow check`.

### 5c: Run state, events and reasons

- **Adds:** the `waiting` status of a run and a stage, `wait_ends_at`, the reasons `REJECTED` and
  `NEEDS_PERSON`, the replay of a `waiting` event, the run-state table, and the dead-owner sweep, `flow stop` and
  `flow verify` reading `waiting` as `running`. No wait in the runner.
- **Needs:** 5a.
- **Tests:** a state with a waiting stage reads back; a replay that lags by one event; the sweep on a waiting run.
- **Demo:** a test reads a fixture waiting run with a live lock as `waiting`, and the same fixture with no owner as
  `halted` with the gate `SESSION_FAILED`.

### 5d: The wait in the runner

- **Adds:** a port for the answer, with the 60 minute wait on the clock port, the stop look every 250 milliseconds,
  and the shared check hour pausing while a gate waits, fake scripts that carry answers (until 5g, or 5j for a run that `flow view` started, a gate that would wait for a person is blocked with `NEEDS_PERSON`, and until 5e so is a
  `human_input` gate or a review with a note path); tests hold the wait with a test answer port that answers late or never. A script has one entry for each gate,
  the stage name with the fields of the route body or `defer: true`. Approve and reject without a loop.
- **Needs:** 5a, 5c.
- **Tests:** functional, on the fake harness and the fake clock: approve; reject with a halted run; a timeout; a stop
  during the wait; an owner killed while waiting; a gate that waits most of an hour, then a check that still has the
  whole shared hour. Each asserts that no session started for the gate.
- **Demo:** a functional test with a fake script that approves passes a review stage.

### 5e: Answers and files

- **Adds:** the answer limits, 5a's control character rule applied to answers, the start check of each declared path before `waiting`, the writes of the answer and note files under the path
  rules, the first-answer-wins rule, the hash of each written file when the gate passes, and `human_input` passing when every
  file is written.
- **Needs:** 5d.
- **Tests:** a text over 2048 characters, a control character, an empty answer, a link at the path, a note on approve and
  on reject, an approve or a reject with no note that empties a file already at the path, a note refused when no path is declared, the order of several questions, a canary answer that appears only in the declared file and not in the state, the events, the stage records or the next prompt, and no file written when the answer port closes after
  the first of two answers, and a script entry that the rules refuse blocking the stage with `NEEDS_PERSON`, and an answer path that is a directory or has
  an unwritable parent folder.
- **Demo:** a functional test of a file whose only gate is the example's `scope` stage leaves `SCOPE.md` with the answer.

### 5f: Gates in loops

- **Adds:** a script entry that is a list of bodies used in pass order with the last one repeating, `REJECTED` as a repeatable reason, a gate asked again each pass, the repeat lines for `REJECTED`, and
  `LOOP_EXHAUSTED` after a last rejection.
- **Needs:** 4c, 5e.
- **Tests:** a review rejected once and then approved; a review rejected at the limit; a gate in the middle of a body, which halts the run when rejected;
  `TIMEOUT` and `STOPPED` that never repeat; the session count against the worst case.
- **Demo:** a functional test of the example file on the fake harness runs two passes of `write` and `approve`.

### 5g: The terminal

- **Adds:** the prompts of `flow run`, the lift of 5a's refusal on `flow run` with the exit 64 for a gate with no terminal to ask at, `NEEDS_PERSON` on end of
  input, and the matching lines of `cli/README.md` and `workflow-engine/README.md`. The terminal rules are those of the spec's terminal paragraph.
- **Needs:** 5e, 5f.
- **Tests:** pseudo-terminal tests for each gate kind, the terminal details, end of input after the first of two answers, a run
  with no terminal, a `flow stop` that ends the wait within 1 second while a prompt is open, `TIMEOUT` at an open prompt on a fake clock, and a terminate signal at a
  prompt.
- **Demo:** a pseudo-terminal test: `flow run` asks, and the answer is in the file.

### 5h: Resume and verify

- **Adds:** the resume rule (a gate before the start is kept, a gate that did not pass is asked again).
- **Needs:** 5f.
- **Tests:** a resume with a kept gate and with a gate that was waiting when the run halted, `flow verify` with a gate
  in the file, and a trust record that is unchanged.
- **Demo:** a test calls the engine's resume entry on the fake harness and sees the kept gate
  skipped.

### 5i: Contract and stub run model

- **Adds:** contract version 1.41.0 with the amended passages listed in the spec's Gate canvas section, the route and its
  codes, the `answerStage` capability, `answer_open`, the two `kind` values and the `stage_fields` entries of both kinds, and the stub run model with a waiting stage, an answer, `listRuns` serving `waiting`, a rejected looping review that repeats with `loop_repeat` and a pass list, a 404 `no_output` for `getStageOutput` of a gate, a time out of a waiting stage, and `stopRun` and `resumeRun`
  that read `waiting` as `running`.
- **Needs:** 5b, 5c.
- **Tests:** `npm run api:lint`, the drift test and the stub suite. The new gate cases are skipped against the real server,
  each skip naming the step that serves it (5j), and that step
  removes it.
- **Demo:** `curl` on the stub answers a waiting stage.

### 5j: The real server

- **Adds:** the route on the real server, the lift of 5a's refusal on `startRun` and the workflow routes, the core view of a
  gate stage (`kind`, the instruction, `outputs`) with the `stage_fields` entries of both kinds, served by `getWorkflow`,
  `saveWorkflow` and `checkWorkflow`, a gate that waits for the route in any run that `flow view` started (a deferred fake gate is the test aid, and the
  hand check of 5n covers a real harness), with its codes, the existing `not_this_server`, `answer_open`, a 404 `no_output` for
  `getStageOutput` of a gate, and the capability. Per operation:
  - `stopRun` and `resumeRun` read a `waiting` run as `running`.
  - `getRun` serves the `waiting` status, `kind` on every run stage, and the fields of a waiting stage (`instruction`,
    `outcome`, questions, note path).
  - `getRunEvents` and `listRuns` serve the `waiting` status.
- **Needs:** 5e, 5h, 5i.
- **Tests:** the stub suite against the real server, with `kind` added to `RunStage.required` in the contract (the schema leaves it optional until the real server sends it) and the `AGENT_KIND` allowance removed from the test harness, and `build` taken out of `STUB_ONLY` so that the gate cases run against the real server, with one skip that stays (the case that moves the stub clock by an hour to reach the `TIMEOUT` of the wait, which the real server times on its own clock and `gate_run.rs` covers), and a test that the route takes an answer only from the server
  that started the run, and a stop that lands while an answer is in flight answers 409 `not_waiting` and leaves no file.
- **Demo:** `curl` on a run served by `flow view` shows the waiting stage and takes an answer.

### 5k: Designer controls

5k is split in two. 5k shows and edits the gates that a file already has, and 5k2 adds creating them, so both land before 5n and the control and the key still ship in slice 5.

- **Adds:** a stub-suite case that saves and reads back a gate, the instruction field, the question list of an input, the note path of a review, the loop controls for a review (`on_exhausted` offers `halt` alone) and none for an input, and
  the gate mark in the graph, with no data link into a gate. The Designer keeps every other byte of the file when it writes the keys.
- **Needs:** 5i, 5j.
- **Tests:** Playwright: open a file with a review and an input, see the gate mark, edit the instruction, the note path and the questions (at most eight), set the loop controls on a review, see no loop control and no `done_when` on an
  input, save, and read the file back with every other byte as it was. Real screenshots of the Designer, light and dark, go in the pull request.
- **Demo:** you can edit a gate that a file has in the canvas and save the file.

### 5k2: Creating gates

- **Adds:** the stage kind choice of the Designer (Agent, Human review, Human input), which asks first and then clears `outputs`, an `on_exhausted: continue` and the keys the new kind does not take (an Agent stage needs its agent picked before save; after a change the kind the file has is not offered again, and the way back is Undo), Human input starting with the suggested `answer: <stage name>.md`, the tray entries that add a gate, no Human input offered for a stage in a loop body or a stage that has a loop (the choice says to take out its `on_fail` first), no `on_fail` target offered whose body holds a Human input stage, and the writer for the keys of a new gate.
- **Needs:** 5k.
- **Tests:** Playwright: change a stage's kind and see the keys it does not take go, see no Human input offered in a loop body and no `on_fail` target offered whose body holds a Human input stage, and add each gate, edit its fields and save. Real screenshots go in the pull request.
- **Demo:** you can draw a gate in the canvas and save the file.

### 5l1: Reading a waiting run

5l is split in three. 5l1 makes the page read a run that waits for a person, 5l2 draws the form that answers it, and 5l3 words how a gate ends, so all three land before 5m and the form and its words still ship in slice 5.

- **Adds:** the page reading `waiting` as `running` (parsing the run, its stages, its events and the runs list, so the header, the graph and Stop run read a live run), the stage fields of a gate that `GET /api/runs/{id}` gives (`kind`, `wait_ends_at`, `answer_open`, `instruction`, `outcome`, the questions and the note path), the runs list row of a waiting run, and the `answerStage` call with its capability.
- **Needs:** 5i.
- **Tests:** Playwright: a run that waits reads as running with Stop run offered, and the runs list says the run waits for a person and offers no Resume. Real screenshots of the runs list, light and dark, go in the pull request.
- **Demo:** you can see in the canvas that a run waits for a person, and stop it.

### 5l2: The waiting form

- **Adds:** the waiting-for-you mark and form in the Execution tab for each kind (Approve and Reject with a note, one field for each question), its answer call, a read of the run while a stage waits on the event stream (the events carry only `wait_ends_at`, so the form's fields come from that read), the time left of the 60 minutes, and a line that says where to answer when `answer_open` is false. A waiting gate reads as `running`, so the typed-message box and the output read are not offered for a gate. The panel of a gate shows no agent or harness line.
- **Needs:** 5l1.
- **Tests:** Playwright on the stub: after an answer the Execution tab shows the gate `passed` and the next stage `running`, approve, reject with a note, fill and send an input, a refused answer shown, and a stage that times out. Real screenshots of the Execution tab, light and dark, go in the pull request.
- **Demo:** you can answer a waiting stage in the canvas.

### 5l3: How a gate ends

- **Adds:** a gate blocked with `SESSION_FAILED` showing its `detail`, or one plain gate sentence, in place of the `SESSION_FAILED` sentence, a rejected earlier pass in the pass list, and one plain sentence each for `REJECTED` and `NEEDS_PERSON`. The card of a gate in the drawing takes the person icon and shows no agent or harness.
- **Needs:** 5l2.
- **Tests:** Playwright on the stub: a rejected review shows its sentence and its pass, a gate that needs a person shows its sentence, and a failed gate shows its detail. Real screenshots go in the pull request.
- **Demo:** you can read why a gate stopped the run.

### 5m: End to end on the real server

5m is split in two. 5m1 is the server fix and what the page does with it, and 5m2 is the cases against the real server and the README text, which stack on 5m1.

- **5m1 adds:** a server fix. A run read whose kept workflow copy cannot be used sent every stage as `agent`, so a waiting stage had no gate fields and the page refused the read. The server reads the gate fields from the saved workflow of the run's place when the bytes it reads there hash to the `workflow_hash` of the run, and from nothing else. `answerStage` takes an answer only for a gate that the kept copy or such a file gives, and else answers 409 `gate_unverified`. A waiting stage that neither gives reads as the kind `unknown` with `answer_open` false, and the page says the form is not available and goes on following. Rust tests cover a match, a mismatch, a link, a pipe, a folder, a missing file, a state with no hash, no place or a place of a later build, a name that is not a workflow name, and a gate on a later pass of a loop. A 409 `gate_unverified` for an answer turns the form into the same note.
- **5m2 adds:** Playwright cases against the real server and the fake harness, and the canvas README text.
- **Needs:** 5h, 5j, 5k2, 5l3.
- **Tests:** approve; reject and repeat; answer an input and read the file; stop while waiting.
- **Demo:** the example file runs from the canvas with a person at each gate.

### 5n: Release

- **Adds:** `BUILD_SLICE` moves to 5 in the engine and the stub. The user guide takes human gates out of "Not in this
  build" and has a section and an example file, in the Markdown guide and in
  `tools/build-user-guide/html_workflow_edits.py`, and `docs/guides/your-first-workflow.md`. It updates `cli/README.md`, adds the canvas guide screenshots, and removes the
  `preview-slice-5` feature and the stub setting, so the release-binary test asserts slice 5. It adds an `### Added` line to `CHANGELOG.md` that says gates are supported, and removes the design-docs line if it is
  still under `[Unreleased]`.
- **Library rows:** the planned rows in `workflow-engine/adapters/src/shipped.rs`, `workflow-canvas/api/library.json` and
  the stub's `library.ts` are re-checked, and each row's `waits`
  text keeps only what is still missing. A row turns ready only when its text checks clean.
- **Needs:** 5g, 5m.
- **Checks:** the one-slice-per-key test passes. A run by hand on each real harness stops at a gate.
- **Demo:** you can pause a run for an approval or an answer in the canvas.

## Slice 7: Reuse

A stage can run another workflow as a child run. The rules are in the [spec](workflows-spec.md#reuse-slice-7). The
slice has forty-nine steps, each its own pull request. The steps before 7k leave `BUILD_SLICE` at the value the last released slice set (5 from 5n, or 6 once slice 6 has shipped), so `uses`
and `with` report as the spec's [Keys](workflows-spec.md#keys) rule says until 7k raises the constant in the engine
(`workflow-engine/core/src/keys.rs`) and in the stub (`workflow-canvas/stub-api/core/keys.ts`) together. The engine key
and the canvas control reach a user in the same tagged release (D13). 7a adds a cargo feature, `preview-slice-7`, to the core
crate, and the adapters and CLI crates forward it. With the feature on, the build slice is 7 and the skipped slices are
3b and 6, because no engine code or canvas control serves the keys of slice 6. If slice 6 ships first, the list holds 3b
only, and 7a leaves it so. If slice 6 ships while the steps before 7k are open, its release step drops 6 from the skip lists
of `preview-slice-7` and `STUB_BUILD` 7 and from the tests that assert them. Before 7b the stub has no build setting: the settings of slices 4 and 5 (`KONDUCTOR_BUILD_SLICE` and `STUB_BUILD=5`) live
only during that slice's steps, and its release step (4f, 5n) removes them, so main after 4f and 5n holds neither, and its build is the
constant `BUILD_SLICE` in
`workflow-canvas/stub-api/core/keys.ts`. 7b adds the setting `STUB_BUILD`, which the stub's test harness, `stub-api/main.ts` and `stub-api/web-servers.ts`
read, for the stub demos, Playwright and the screenshots. Tests, demos and CI jobs of the steps before 7k
build with the feature, and the release-binary test asserts the released slice (5, or 6 once slice 6 has shipped) until 7k.

**Step size.** Each step changes the behavior of one layer: the engine (the core crate, the adapters crate outside `src/canvas/` and `tests/canvas/`, and
the `flow` commands), the server (`workflow-engine/adapters/src/canvas/` and `workflow-engine/adapters/tests/canvas/`), the stub and the contract, the canvas page, or the docs. A CI file belongs to the layer whose build it runs, and a
test-support or e2e file to the layer it tests. The Layer column of the rule-group table writes `stub`,
`contract` or `stub, contract`; all three name the one stub-and-contract layer. Each step adds the behavior that its row of the rule-group table
names, inside its one rule group (size rule 3), with the tests that name it. It is one pull
request a reviewer can read in one sitting. A line in another layer is allowed only when it is one of the kinds
below and serves that step's own behavior. Each is in a file that its Adds names, except a mechanical line and a
corpus case. Any other kind of line in another layer splits the step (size rule 6).

- **Wire:** connects the step's behavior to another layer, or states it there, with no logic of its own. For example,
  the lines that pass the resolver at the callers that Resolver callers names, the CI lines that build with the step's
  feature, the doc lines of the step's behavior, and the contract rows, examples and version of the step's keys and
  codes.
- **Serve:** answers with the step's own entry, and a condition that only chooses whether to serve it (a build check
  or a presence check) is serving, not a branch. The lift of a Run guards refusal whose route then answers with that
  entry is also serving. For example, a served entry and the test filters in front of it, the stub constants and setting a
  test compares, and 7g7's lift of the stub's refusal on `checkWorkflow` and `saveWorkflow`.
- **Skip:** leaves out a case of the step's own behavior that another layer serves only from its own step. For example, the
  real-server skip entries for the step's own stub cases, and their removal by the server step that serves them.
- **Test:** tests the step's own behavior in another layer's tests. For example, a moved test case that the step
  would break.
- **Guard:** refuses the step's behavior in another layer until that layer's own step lands.
- **Mechanical:** a mechanical line of size rule 2.
- **Corpus case:** a corpus case of size rule 5.

The release step, 7k, raises the build slice in the engine and the stub together (D13) and is the one step that
changes the behavior of more than one layer. 7k2 holds its guides, example files and `cli/README.md` overview. They ship in the same
[tagged release](#rules-for-every-slice) but not the same change, the one exception to the rule in Rules for every
slice that docs and an example file ship in the same change as the feature.

**CHANGELOG.** Slice 7 has one `CHANGELOG.md` line, which the release step 7k adds; no other step of the slice changes
`CHANGELOG.md`, as in slices 4 and 5.

**Size rules.** These rules size and split every step of this slice; the rest of the plan names them by number.

1. **Lines.** A size counts changed lines, added plus removed. A changed mechanical line counts once, not as an add and
   a remove.
2. **Columns.** The rule-group table below gives, for each step, the files touched and three counts of lines. A line is not
   code when it is a test line or a mechanical line; code is every other changed line, CI, Cargo, CHANGELOG and doc
   lines included. Tests are the
   lines of test files (under `tests/`, `*.test.ts` and `*.test.tsx`, `test-support/` and `e2e/`), of a test module in
   a source file, and of fixtures, golden files and corpus cases. Mechanical lines are one-line additions or changes
   that a changed type or signature forces, with no logic beyond the forced change, in code or test files alike,
   such as a field set to its default in each struct literal or an argument passed at each call of a function. A call
   or literal that the formatter rewraps because of that change counts as one mechanical line. A
   mechanical line is not also counted as a test line.
3. **Rule group.** A step holds one rule group.
   - **Definition.** Except for a stub step that holds the rules of named steps (below), a step's rule group is the
     text before the colon in its row of the rule-group table, or the whole cell when it has no colon. A stub step
     that holds the rules of named steps holds each of their rule groups, so it holds one only when those steps share
     one.
   - **Spec rules.** A rule of a [Reuse](workflows-spec.md#reuse-slice-7) subsection belongs to the group that names
     that subsection; a rule that more than one subsection states belongs to the group of the step whose rule-group
     cell names it. The run-time parts of Reuse keys belong to What a used workflow does: the `outcome` not passed to
     the child, the passing of the child's params and `with` values into the child run, and the outputs and `done_when`
     checks after the child passes. 7a5 computes the child params, and 7e2 only writes them into the child run. [Why reuse takes this
     shape](workflows-spec.md#why-reuse-takes-this-shape) gives reasons and holds no rule of any group. The three
     groups of Reuse keys split its bullets so:

     | Group                         | Bullets of Reuse keys                                                                |
     | ----------------------------- | ------------------------------------------------------------------------------------ |
     | Reuse keys, one file          | Stage kind; Keys a `uses` stage takes, but not its run-time parts; `with`, with the name pattern of its Key rule but not its declared-param part; the loop keys and a `uses` stage in a body (Loops); the count of a stage whose target the check does not read or whose `uses` value is not a valid name, and the `LOOP_TOO_LONG` position at the `uses` value of such a stage |
     | Reuse keys, reach             | Where a name resolves; Which file a name finds; A used workflow checks clean; One `USES_` code for a stage: the order of the codes, the `with` rules checked beside a code, and a target the check does not read, which is not missing; Cycles and depth |
     | Reuse keys, the used workflow | the declared-param part of the Key rule of `with` (a param of the used workflow, not `goal`, and no such code for a key that breaks the name pattern); The child's params; A run has a worst case; the reach of gates (Loops); the rules not checked beside a `USES_` code, beside a `uses` value that is not a valid name, or beside a target the check does not read; the count of a stage with a `USES_` code (One `USES_` code) |

   - **Splits.** A step holds more than one rule group when it adds a rule that belongs to a group other than its own;
     a later step's test of an earlier rule does not count.
   - **Owners.** Each of these rules gives a rule to a step, and the rule takes that step's group:
     - A reason's `repeats()` value belongs to the step that adds the reason.
     - The `stage_state` events of a change and their replay belong to the step that makes the change.
     - A stub step whose group is Reuse canvas holds the run rules that its routes serve, under that one group.
     - A field of a run or stage state, with its read and its replay, belongs to the step that adds it, and a later
       step whose behavior writes it holds only the write.
     - The loaded bytes that a child run reads belong to the step that loads them.
     - A code of [Reuse codes](workflows-spec.md#reuse-codes) belongs to the step that adds it, with its row.
     - A rule the spec states outside Reuse, and a refusal that 7a or Run guards gives a step, takes the group of the
       step whose rule-group cell names it.
     - A row that is not a stub step of named steps and whose group names no Reuse subsection (7b, 7k and 7k2) holds
       only what its cell names.
4. **Limits.** A step has at most 400 lines of code, and at most 1000 lines of code, tests and mechanical lines
   together.
5. **Cases and their size.** The corpus cases of a rule go in the step of the rule, or in the first step after it that makes
   them checkable, as the Holds cell of Corpus cases says. A step counts the cases it holds in its own sizes; a step
   that runs cases another step added counts only its reader and skip lines. A row of Corpus cases is one case. A case
   is about 45 lines and 2 files, near a mean of about 43 lines over the 154 case pairs of
   `workflow-canvas/api/corpus/` at `74e2e051`, by `wc -l` on each case's `.yml` and its `.json`, not the `.rust.json` files, and a folder case adds about 15 lines and 1 file for
   each target file in its Targets cell. A step's test estimate counts its Holds rows at that rate.
6. **Other splits.** A step that holds more than one rule group, changes the behavior of more than one layer (Step size)
   apart from the release step 7k, or is over a limit of rule 4, is split into steps that each add part of its rules, with their own tests.
7. **Estimates and findings.** Sizes exist only to decide splits, so they are coarse. Each estimate in the
   rule-group table is a guess written before the code exists, its code lines rounded to the nearest 50 and its test
   lines being the corpus part at the rate of rule 5 plus the other test lines, rounded to the nearest 50; mechanical lines are counted at the call sites and literals they change.
   The step's own pull request measures its real size before its review, and a measured size that breaks rule 4, or a
   measured step that holds more than one rule group (rule 3), splits the step then, by rule 6. A size finding that
   would not move the step across a limit of rule 4 (400 lines of code, 1000 in all) is closed with a note that cites
   this rule. One that would is a should-fix, and the step is split by rule 6. The measured size of a step lives in
   its own pull request body, from `git diff --numstat <base>...<branch>` against its base, with each changed mechanical line counted once
   (rule 1) and the lines sorted into the columns of rule 2, not in the plan; when it
   breaks a limit, the step is split and the plan's rows are updated.

**Resolver callers.** This section is the one place that says who passes a resolver to `check_text`; the steps name
it and do not restate it. From 7a2 the resolver is an `Option` argument of `check_text`, and a caller that passes none
gets the check of 7a1, which does not read the target. The table lists the callers outside tests of `check_text` and of
the stub's `checkWorkflowText`, each by its function, and the step from which it passes one.

| Caller                  | File                                              | Serves                                                        | Passes one from |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------- | --------------- |
| `run`                   | `cli/konductor-rs/src/cli/flow.rs`                | `flow check`, `flow show`                                     | 7a2             |
| `run_workflow`          | `cli/konductor-rs/src/cli/flow.rs`                | `flow run`                                                    | 7d              |
| `trust_workflow`        | `cli/konductor-rs/src/cli/flow.rs`                | `flow trust`                                                  | 7d              |
| `verify`                | `cli/konductor-rs/src/cli/flow/verify.rs`         | `flow verify`                                                 | 7f              |
| `named_root`            | `cli/konductor-rs/src/cli/flow/view.rs`           | the root of `flow view`                                       | 7h              |
| `check`                 | `workflow-engine/adapters/src/canvas/api.rs`      | `getWorkflow`, `checkWorkflow`, `saveWorkflow`                | 7h              |
| `get_library_workflow`  | `workflow-engine/adapters/src/canvas/library.rs`  | the Library get route                                         | 7h              |
| `copy_library_workflow` | `workflow-engine/adapters/src/canvas/library.rs`  | the Library copy route                                        | 7h              |
| `open_workflow_with`    | `workflow-engine/adapters/src/canvas/local.rs`    | `openWorkflow`                                                | 7h              |
| `create_workflow`       | `workflow-engine/adapters/src/canvas/new_file.rs` | `createWorkflow`                                              | 7h              |
| `start_run_with`        | `workflow-engine/adapters/src/canvas/api.rs`      | `startRun`                                                    | 7h3             |
| `resume_run`            | `workflow-engine/adapters/src/canvas/api.rs`      | `resumeRun`                                                   | 7h3             |
| `from_rows`             | `workflow-engine/adapters/src/shipped.rs`         | the shipped-store probe                                       | 7k              |
| `text_problem`          | `workflow-engine/adapters/src/shipped.rs`         | the shipped-store probe                                       | 7k              |
| `check`                 | `workflow-canvas/stub-api/core/workflow-api.ts`   | open, get, Library get, Library copy, `startRun`, `resumeRun`, the other program's run of a busy workspace | 7g4             |
| `checkText`             | `workflow-canvas/stub-api/core/workflow-api.ts`   | check, save, create                                           | 7g4             |
| `invalidReady`          | `workflow-canvas/stub-api/core/library.ts`        | the Library ready probe                                       | none            |

- Until 7k the engine's shipped-store probes pass none. From 7k they pass a resolver over an empty Library, which
  finds nothing, because the probes run while the Library is built and no shipped text holds a `uses` stage in slice 7.
- Each caller that passes one resolves from the place of the text it checks, in the engine and the stub: the shipped place for the
  Library get route, a Library run of `startRun` and the engine's shipped-store probes, the destination for Library copy and
  `createWorkflow` (the stub's Library copy checks only the shipped text, from the shipped place), the run's recorded `scope` for `resumeRun` and `flow verify`, which check a run's kept copy, and the root's place (the place rule of `checkWorkflow`) for the rest. `startRun` and `resumeRun` go through the stub's
  `check`, so 7g4 wires them; their refusals are in Run guards.
- A test passes one when it tests the reach. Until 7k, the corpus loaders of both the engine and the stub pass none
  for a one-file case and one over the case's place folders for a folder case, so a one-file case keeps the answer it
  was written with.
- 7k makes the resolver of `check_text` a required argument, and every Rust caller passes one. A test that does not test the reach, and the engine's
  corpus loader for a one-file case, pass the reads-nothing resolver, which marks every target as not read rather than
  missing. The stub keeps the resolver optional.
- The reads-nothing resolver implements the resolver port and reads nothing. It is defined only in test code, so no code
  outside tests reaches it, with no Cargo change. 7a2 adds its copy in a `#[cfg(test)]` module of the core crate, which
  the reads-nothing rows of 7a2 and 7a3 use. 7k adds the copies in the core crate's `tests/common/`, in the adapters
  crate's `tests/common/` and a `#[cfg(test)]` module, and in a `#[cfg(test)]` module of the CLI.
- The resolver port of 7a2 is a public trait of the core crate, as `WorkflowSource` is, so a crate outside the core
  can implement it, as `workflow-engine/adapters/tests/corpus.rs` implements `WorkflowSource` for its `NoFiles`.
- A check that passes no resolver, or the reads-nothing resolver, is the check of one file alone of the
  [`used` map](workflows-spec.md#reuse-canvas).

**Run guards.** This table is the one place that says which step refuses a route that answers for a `uses` file or
starts, continues or stops a `uses` run, and which step lifts the refusal, on the real server and in the stub; the
steps name it and do not restate it.

- **The columns.** A refusal is 422 `not_available` with the message of 7a. A `uses` run is a run whose kept workflow
  copy holds a `uses` stage. `Stub reaches it` is the first step at which the stub can be asked the route for a `uses`
  file or a `uses` run: it reads a `uses` file from 7b2, and from 7g5 it holds fixture runs, child runs and `uses` runs among them. `Stub in full` and `Server in
  full` are the first steps at which each answers the route with every field the contract gives it on each answer it
  does not refuse; for a route that side refuses, it is the lift step. `none` means the route is not refused.
- **The served-fields rule.** The contract adds a field first and each side serves it from its
  own step, and in between the contract tests compare only the served fields, through the `servedFields` filter that
  7g adds and the filter it adds to `contract_stage_fields` for `stage_fields` and through examples that gain a field
  only at the step that serves it on both sides (7h for the `used` map and `scope`), as in slice 5. A field added this
  way is optional in the schema, and a shared test that compares a whole document adds `scope` to its expectation when the
  server under test serves it (the stub from 7g4, the real server from 7h), through `servedFields`, which 7g4 widens
  to `scope`. A route that no step refuses
  answers without the field until its in-full step. Each field that the stub serves before the real server, and how
  the shared tests meet it in between (the view of a `uses` stage is a preview-only shape outside the contract on the
  real server from 7a and in the stub from 7b2, which no shared test reads before 7g4):

  | Field                                                         | Stub | Real server | In between                     |
  | ------------------------------------------------------------- | ---- | ----------- | ------------------------------ |
  | the stage kind `uses` and `with` in a view, in the contract's shape | 7g4 | 7h      | skips of 7g4 naming 7h         |
  | the `USES_` codes in a workflow document                      | 7g4  | 7h          | skips of 7g4 naming 7h         |
  | the `USES_` codes in the answer of `checkWorkflow` and `saveWorkflow` | 7g7 | 7h  | skips of 7g7 naming 7h         |
  | the `stage_fields` entry of `uses`                            | 7g4  | 7h          | `servedFields` of 7g           |
  | the `used` map                                                | 7g4, and 7g7 in the check answer | 7h | skips of 7g4 and 7g7 naming 7h |
  | `scope` on a workflow document                                | 7g4  | 7h          | `servedFields` of 7g4          |
  | `parent` and `child_run`                                      | 7g5  | 7h2         | skips of 7g5 naming 7h2        |
  | the 404 `no_output` of a `uses` stage                         | 7g5  | 7h2         | skips of 7g5 naming 7h2        |
  | `listRuns` without child runs                                 | 7g5  | 7h2         | skips of 7g5 naming 7h2        |
  | `getRunWorkflow` of a child run                               | 7g5  | 7h2         | skips of 7g5 naming 7h2        |
  | the reason `CHILD_FAILED` on a scripted stage                 | 7g3  | 7h2         | the lasting skip of 7g3        |
  | `CHILD_FAILED` with its `detail` on a `uses` stage            | 7g6  | 7h2         | the lasting skip of 7g3        |
  | the `cannot_resume` reason `child_run`                        | 7g6  | 7h3         | skips of 7g6 naming 7h3        |
  | `answer_open` false and `wait_ends_at` of a waiting `uses` stage | 7g6 | 7h4      | skips of 7g6 naming 7h4        |

- **The stub first.** The stub serves a route before the real server, because its steps come first, and it refuses
  the route from the step that reaches it until the step that serves it, so the stub answers a route for a `uses` run
  only from the step at which it can run one. `getWorkflow` is the exception: no step refuses it. A row whose In between
  cell is a lasting skip needs no such order, because no shared case runs it on the real server: the stub step of
  `CHILD_FAILED` with its `detail`, 7g6, is not ordered before 7h2.
- **A child run's id.** A child run's id is never resumed. The engine refuses a resume of a child run's id in
  `plan_resume` from 7f, which 7e9 needs, so no user can start a child run before that refusal exists. The route
  `resumeRun` by a child run's id is refused from 7e9 on the real server and from 7g5 in the stub, as its row says,
  with 422 `not_available` until the lift, then 409 `cannot_resume` with reason `child_run`, from 7h3 on the real
  server and 7g6 in the stub.
- **Reads.** `getRun` of a child run only reads it, and `listRuns` leaves child runs out from 7g5 in the stub and 7h2
  on the real server.

| Route                                | Server refuses | Server lifts          | Stub reaches it | Stub refuses | Stub lifts            | Stub in full | Server in full |
| ------------------------------------ | -------------- | --------------------- | --------------- | ------------ | --------------------- | ------------ | -------------- |
| `getWorkflow` of a `uses` file       | none           | none                  | 7b2             | none         | none                  | 7g4 (served-fields rule) | 7h (served-fields rule) |
| `openWorkflow` of a `uses` file      | 7a6            | 7h                    | 7b2             | 7b2          | 7g4                   | 7g4          | 7h             |
| `createWorkflow` of a `uses` file    | 7a6            | 7h                    | 7b2             | 7b2          | 7g4                   | 7g4          | 7h             |
| `checkWorkflow` of a `uses` file     | 7a6            | 7h                    | 7b2             | 7b2          | 7g7                   | 7g7          | 7h             |
| `saveWorkflow` of a `uses` file      | 7a6            | 7h                    | 7b2             | 7b2          | 7g7                   | 7g7          | 7h             |
| `startRun` of a `uses` file          | 7a6            | 7h3                   | 7b2             | 7b2          | 7g6                   | 7g6          | 7h3            |
| `resumeRun` of a `uses` run          | 7a6            | 7h3                   | 7g5             | 7g5          | 7g6                   | 7g6          | 7h3            |
| `resumeRun` by a child run's id      | 7e9            | 7h3 (409 `child_run`) | 7g5             | 7g5          | 7g6 (409 `child_run`) | 7g6          | 7h3            |
| `answerStage` by a child run's id    | 7e9            | 7h4                   | 7g5             | 7g5          | 7g6                   | 7g6          | 7h4            |
| `sendStageInput` by a child run's id | 7e9            | 7h4                   | 7g5             | 7g5          | 7g6                   | 7g6          | 7h4            |
| `stopRun` by a child run's id        | 7e9            | 7h4                   | 7g5             | 7g5          | 7g6                   | 7g6          | 7h4            |

**Stub corpus.** This table is the one place that says which `corpus-uses` cases the stub corpus test runs at each stub
step; the steps name it and do not restate it. A skipped case names the step that runs it.

| Stub step | Holds 7a or 7a1       | Holds 7a3, 7a4 or 7a13     | Holds 7a5, 7a7 or 7a8     |
| --------- | ------------------- | ------------------------- | ------------------------- |
| 7b2       | run                 | skipped (7b4)             | skipped (7b3)             |
| 7b4       | run                 | run                       | skipped (7b3)             |
| 7b3       | run                 | run                       | run                       |

A folder case of 7a3, 7a4 and 7a13 has no `with` entry, loop key or gate stage in any of its files, and its used workflows
declare no `required` param without a default, so the rules of 7a5, 7a7 and 7a8 leave its answer unchanged.

**Corpus cases.** This table is the one place that lists the check outcomes of each rule of the spec's
[Reuse keys](workflows-spec.md#reuse-keys) and the corpus case each gets; the steps name it and do not restate it. A
rule's Spec bullet is the bullet of Reuse keys that states it; a Loops row's is the Loops bullet of Reuse keys, and the two rows on other
kinds also extend the Other stage kinds bullet of [Loop keys](workflows-spec.md#loop-keys). One-file and folder cases sit in
`workflow-canvas/api/corpus-uses/` in the forms of 7a and 7a3. The other subsections of
[Reuse](workflows-spec.md#reuse-slice-7) state rules of a run and have no corpus cases of their own, except the `used`
map of Reuse canvas, which 7g7 adds to the folder cases. `Adds` is the step that adds the rule, and `Holds` is the step
that adds its corpus case (size rule 5). For a folder case, `Targets` is its number of target files, and in a chain A is the checked file, `root.yml`. `Outcome` is a check code with its position, or `clean` with the code it pins. A `clean` Outcome means the answer
holds no code, and the pinned code is the one the check would give if the rule were missing. Any other Outcome means
the answer holds exactly the codes it names. A step's rows are the rows whose `Adds` is that step: its Tests check each, at the
position its Outcome gives, or as its Rule and case cell says when it has no Outcome, and its corpus suite runs the cases whose `Holds` is that step. A row whose `Holds` is its `Adds` step is checked by its corpus case; a unit-only row, and a row whose `Holds` is a
later step, gets a test of its own in its `Adds` step. A row whose Outcome needs a code that a later step adds is
checked at that Outcome from its `Holds` step.

| Spec bullet                               | Rule and case                                                                                                                                                                                                                                                                                            | Group                         | Adds | Case      | Holds | Targets | Outcome                                                                                                                                   | Reason for unit test only                                                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---- | --------- | ----- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Stage kind                                | `uses` beside `agent`                                                                                                                                                                                                                                                                                    | Reuse keys, one file          | 7a   | one-file  | 7a    |         | `STAGE_KIND_AMBIGUOUS` only at the stage                                                                                                  |                                                                                                                                     |
| Stage kind                                | a `uses` value that is a number                                                                                                                                                                                                                                                                          | Reuse keys, one file          | 7a   | one-file  | 7a    |         | `WRONG_TYPE` at the `uses` value                                                                                                          |                                                                                                                                     |
| Stage kind                                | a `uses` value `a/b`, `Library/x` or a name with `.yml`                                                                                                                                                                                                                                                  | Reuse keys, one file          | 7a   | one-file  | 7a    |         | `INVALID_NAME` at the `uses` value                                                                                                        |                                                                                                                                     |
| Stage kind                                | a `uses` value `library/x` or a bare name                                                                                                                                                                                                                                                                | Reuse keys, one file          | 7a   | one-file  | 7a    |         | clean, pins `INVALID_NAME`                                                                                                                |                                                                                                                                     |
| Keys a `uses` stage takes                 | `prompt`, `prompt_file` and `typed_input` on a `uses` stage                                                                                                                                                                                                                                              | Reuse keys, one file          | 7a   | one-file  | 7a    |         | `INVALID_VALUE` at the key's value                                                                                                        |                                                                                                                                     |
| Keys a `uses` stage takes                 | `parallel` on a `uses` stage, once slice 6 has shipped                                                                                                                                                                                                                                                   | Reuse keys, one file          | 7a   | unit only |       |         | `INVALID_VALUE` at the key's value once slice 6 has shipped; before, `NOT_SUPPORTED_BY_THIS_BUILD`, which 7a tests                        | its answer depends on whether slice 6 has shipped: 7a tests the answer of its build, and when slice 6 ships after 7a, the release step of slice 6 tests this one |
| Keys a `uses` stage takes                 | `outcome`, `outputs` and `done_when` on a `uses` stage                                                                                                                                                                                                                                                   | Reuse keys, one file          | 7a   | one-file  | 7a    |         | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| Keys a `uses` stage takes                 | `with` on an agent, a `human_review` or a `human_input` stage                                                                                                                                                                                                                                            | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `INVALID_VALUE` at the `with` value                                                                                                       |                                                                                                                                     |
| `with`                                    | `with` as a list, or an entry with a number value                                                                                                                                                                                                                                                        | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `WRONG_TYPE` at the value                                                                                                                 |                                                                                                                                     |
| `with`                                    | `with: { Bad: 5 }`, which fails the shape and the key rules                                                                                                                                                                                                                                              | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `WRONG_TYPE` only at the value                                                                                                            |                                                                                                                                     |
| `with`                                    | a key that breaks the param name pattern                                                                                                                                                                                                                                                                 | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `INVALID_NAME` at the key                                                                                                                 |                                                                                                                                     |
| `with`                                    | a value of 4097 characters, with a line feed or with a zero-width space                                                                                                                                                                                                                                  | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `INVALID_VALUE` at the value                                                                                                              |                                                                                                                                     |
| `with`                                    | a value of 4096 characters                                                                                                                                                                                                                                                                               | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| `with`                                    | a value with a line feed and an unknown reference                                                                                                                                                                                                                                                        | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | one `INVALID_VALUE` at the value, none at the reference                                                                                   |                                                                                                                                     |
| `with`                                    | a value with text around a reference                                                                                                                                                                                                                                                                     | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `INVALID_VALUE` at the value                                                                                                              |                                                                                                                                     |
| `with`                                    | an unknown reference, or a reference to a later stage's output or to this stage's own                                                                                                                                                                                                                    | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `INVALID_VALUE` at the reference                                                                                                          |                                                                                                                                     |
| `with`                                    | a lone reference, and a `\{` escape                                                                                                                                                                                                                                                                      | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| Loops                                     | the three loop keys on a `uses` stage, and a `uses` stage as a tail and in a body                                                                                                                                                                                                                        | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| Loops                                     | a loop key on a stage of a kind other than agent, `human_review` and `uses`                                                                                                                                                                                                                              | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `INVALID_VALUE` at the loop key's value                                                                                                   |                                                                                                                                     |
| Loops                                     | a body stage of a kind other than agent, `human_review` and `uses`                                                                                                                                                                                                                                       | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `INVALID_VALUE` at the `on_fail` value                                                                                                    |                                                                                                                                     |
| One `USES_` code for a stage              | two `uses` stages in a body of 3 passes, one with a valid name and then one with `uses: a/b`, with the rest of the worst case at 95, so the second takes the total to 101                                                                                                                                | Reuse keys, one file          | 7a1  | one-file  | 7a1   |         | `INVALID_NAME` at the `uses` value of the `a/b` stage, and `LOOP_TOO_LONG` at the same value                                                           |                                                                                                                                     |
| Where a name resolves                     | a project file reaches a project, a user and a shipped workflow                                                                                                                                                                                                                                          | Reuse keys, reach             | 7a2  | folder    | 7a3   | 3       | clean, pins `USES_TARGET_MISSING`                                                                                                         |                                                                                                                                     |
| Where a name resolves                     | `library/x` from a project file beside a project and a user `x` that do not check clean                                                                                                                                                                                                                  | Reuse keys, reach             | 7a2  | folder    | 7a3   | 3       | clean, pins `USES_TARGET_INVALID`                                                                                                         |                                                                                                                                     |
| Where a name resolves                     | a user file reaches a user and a shipped workflow (found) and no project one; a shipped file reaches `library/<name>` (found) and no bare value; a file found from the working folder outside a project resolves as a project file                                                                       | Reuse keys, reach             | 7a2  | unit only |       |         |                                                                                                                                           | a folder case checks `root.yml` as a project file                                                                                   |
| Where a name resolves                     | a lookup with no project, as in a canvas session, reaches user and shipped workflows only                                                                                                                                                                                                                | Reuse keys, reach             | 7a2  | unit only |       |         |                                                                                                                                           | a folder case checks `root.yml` as a project file                                                                                   |
| Which file a name finds                   | a skipped project file with a usable user file of that name (found), and a project file that is a link beside a shipped workflow of that name (nothing found)                                                                                                                                            | Reuse keys, reach             | 7a2  | unit only |       |         |                                                                                                                                           | the stub's store holds no files to skip                                                                                             |
| Which file a name finds                   | a name that matches no workflow, and a planned Library row (nothing found)                                                                                                                                                                                                                               | Reuse keys, reach             | 7a2  | unit only |       |         |                                                                                                                                           | the resolver's answer is no check answer; 7a3 gives its code                                                                        |
| One `USES_` code for a stage              | a resolver that reads nothing gives the answer of no resolver                                                                                                                                                                                                                                            | Reuse keys, reach             | 7a2  | unit only |       |         |                                                                                                                                           | a folder case's resolver reads every target                                                                                         |
| Which file a name finds                   | a name that matches no workflow                                                                                                                                                                                                                                                                          | Reuse keys, reach             | 7a3  | folder    | 7a3   | 0       | `USES_TARGET_MISSING` at the `uses` value                                                                                                 |                                                                                                                                     |
| Which file a name finds                   | a planned Library row                                                                                                                                                                                                                                                                                    | Reuse keys, reach             | 7a3  | unit only |       |         | `USES_TARGET_MISSING` at the `uses` value                                                                                                 | a folder case's `library/` folder holds files and no planned row                                                                    |
| Which file a name finds                   | a skipped file in front of a shipped one                                                                                                                                                                                                                                                                 | Reuse keys, reach             | 7a3  | unit only |       |         | `USES_TARGET_MISSING` at the `uses` value, naming `library/<name>`                                                                        | the stub's store holds no files to skip                                                                                             |
| Where a name resolves                     | a bare `uses` value in a shipped workflow, and a project target from a user file                                                                                                                                                                                                                         | Reuse keys, reach             | 7a3  | unit only |       |         | `USES_TARGET_MISSING` at the `uses` value                                                                                                 | a folder case checks `root.yml` as a project file                                                                                   |
| One `USES_` code for a stage              | a target that a resolver that reads nothing does not read                                                                                                                                                                                                                                                | Reuse keys, reach             | 7a3  | unit only |       |         | clean, pins `USES_TARGET_MISSING`                                                                                                         | a folder case's resolver reads every target                                                                                         |
| A used workflow checks clean              | a used workflow with an error                                                                                                                                                                                                                                                                            | Reuse keys, reach             | 7a3  | folder    | 7a3   | 1       | `USES_TARGET_INVALID` at the `uses` value                                                                                                 |                                                                                                                                     |
| A used workflow checks clean              | a used workflow reached twice is read and checked once                                                                                                                                                                                                                                                   | Reuse keys, reach             | 7a3  | unit only |       |         |                                                                                                                                           | no check answer shows how often a file is read                                                                                      |
| Cycles and depth                          | a self use (A to S to S), a two-file cycle (A to T to U to T), a three-file cycle (A to V to W to X to V), a cycle back to `root.yml` (A to R to A), a chain that enters a cycle without being on it (A to B to C to B), and a cycle through a used workflow with an error (A to Y to Z to Y, with an error in Z) | Reuse keys, reach             | 7a4  | folder    | 7a4   | 11      | `USES_CYCLE` only at the `uses` value of the stage in the checked file that enters it                                                     |                                                                                                                                     |
| Cycles and depth                          | a cycle below the used workflow (A to B to C to D to C)                                                                                                                                                                                                                                                  | Reuse keys, reach             | 7a4  | folder    | 7a4   | 3       | `USES_CYCLE` only at the `uses` value of A's stage                                                                                        |                                                                                                                                     |
| Cycles and depth                          | a chain of 40 workflows, each using the next by two stages, checked on a resolver that panics past 200 lookups, which it stays under because each `uses` stage of the reach is walked once                                                                                                               | Reuse keys, reach             | 7a4  | unit only |       |         |                                                                                                                                           | no check answer shows how often a stage is walked                                                                                   |
| Cycles and depth                          | the chain of 40 workflows of 7a4, checked on a thread that the test fails if the check has not returned within ten seconds, which holds because the depth below each used workflow is found once                                                                                                         | Reuse keys, reach             | 7a13 | unit only |       |         |                                                                                                                                           | no check answer shows how often a depth is found                                                                                    |
| Cycles and depth                          | a cycle whose chain is also too deep (A to B to C to D to E to B)                                                                                                                                                                                                                                        | Reuse keys, reach             | 7a13 | folder    | 7a13  | 4       | `USES_CYCLE` only at the `uses` value of A's stage                                                                                        |                                                                                                                                     |
| Cycles and depth                          | the same name in two places                                                                                                                                                                                                                                                                              | Reuse keys, reach             | 7a4  | folder    | 7a4   | 2       | clean, pins `USES_CYCLE`                                                                                                                  |                                                                                                                                     |
| Cycles and depth                          | A to B to C to D to E                                                                                                                                                                                                                                                                                    | Reuse keys, reach             | 7a13 | folder    | 7a13  | 4       | `USES_TOO_DEEP` at the `uses` value of A's stage                                                                                          |                                                                                                                                     |
| Cycles and depth                          | A to B to C to D                                                                                                                                                                                                                                                                                         | Reuse keys, reach             | 7a13 | folder    | 7a13  | 3       | clean, pins `USES_TOO_DEEP`                                                                                                               |                                                                                                                                     |
| Cycles and depth                          | A to B to C to D to a missing E                                                                                                                                                                                                                                                                          | Reuse keys, reach             | 7a13 | folder    | 7a13  | 3       | `USES_TARGET_INVALID` only at the `uses` value of A's stage                                                                               |                                                                                                                                     |
| Cycles and depth                          | one workflow reached at two depths (A to X, and A to B to C to X to Y), whose depth below X is the same by either chain                                                                                                                                                                                              | Reuse keys, reach             | 7a13 | folder    | 7a13  | 4       | `USES_TOO_DEEP` only at the `uses` value of A's stage that uses B                                                                         |                                                                                                                                     |
| One `USES_` code for a stage              | a stage whose used workflow is too deep and has an error                                                                                                                                                                                                                                                 | Reuse keys, reach             | 7a13 | folder    | 7a13  | 4       | `USES_TOO_DEEP` only at the `uses` value                                                                                                  |                                                                                                                                     |
| One `USES_` code for a stage              | a cycle in a stage that also has a broken `with` value                                                                                                                                                                                                                                                   | Reuse keys, reach             | 7a4  | unit only |       |         | `INVALID_VALUE` at the value, beside `USES_CYCLE`                                                                                         | a folder case of 7a3, 7a4 and 7a13 has no `with` entry                                                                              |
| One `USES_` code for a stage              | a cycle in a stage that also has a `with` key that breaks the param name pattern                                                                                                                                                                                                                         | Reuse keys, reach             | 7a4  | unit only |       |         | `INVALID_NAME` at the key, beside `USES_CYCLE`                                                                                            | a folder case of 7a3, 7a4 and 7a13 has no `with` entry                                                                              |
| `with`                                    | the key `goal`, and a key that is not a declared param                                                                                                                                                                                                                                                   | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | `INVALID_VALUE` at the key                                                                                                                |                                                                                                                                     |
| `with`                                    | an undeclared key whose value holds a line feed                                                                                                                                                                                                                                                          | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | one `INVALID_VALUE` at the key                                                                                                            |                                                                                                                                     |
| `with`                                    | a key that breaks the param name pattern, on a stage whose target is read                                                                                                                                                                                                                                | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | `INVALID_NAME` only at the key                                                                                                            |                                                                                                                                     |
| The child's params                        | a same-name parent param with no `with` entry passes its value                                                                                                                                                                                                                                           | Reuse keys, the used workflow | 7a5  | unit only |       |         |                                                                                                                                           | no check answer shows a param's value                                                                                               |
| The child's params                        | an unset optional parent param leaves the child's default in force                                                                                                                                                                                                                                       | Reuse keys, the used workflow | 7a5  | unit only |       |         |                                                                                                                                           | no check answer shows a param's value                                                                                               |
| The child's params                        | a `with` entry wins over a same-name parent param                                                                                                                                                                                                                                                        | Reuse keys, the used workflow | 7a5  | unit only |       |         |                                                                                                                                           | no check answer shows a param's value                                                                                               |
| The child's params                        | a required child param met by a `with` entry, also by a reference that renders empty                                                                                                                                                                                                                     | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| The child's params                        | a required child param with no source                                                                                                                                                                                                                                                                    | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | `INVALID_VALUE` at the `uses` value                                                                                                       |                                                                                                                                     |
| The child's params                        | a required child param with a default, with a required parent param of that name, or with a parent param of that name that has a default                                                                                                                                                                 | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| The child's params                        | a required child param whose parent param of that name is optional with no default                                                                                                                                                                                                                       | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | `INVALID_VALUE` at the `uses` value                                                                                                       |                                                                                                                                     |
| The child's params                        | a required child param whose parent param of that name has an error                                                                                                                                                                                                                                      | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | `WRONG_TYPE` only at the param's `required` value                                                                                         |                                                                                                                                     |
| One `USES_` code for a stage              | `uses: a/b` with `with: { x: y }`                                                                                                                                                                                                                                                                        | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 0       | `INVALID_NAME` only at the `uses` value                                                                                                   |                                                                                                                                     |
| One `USES_` code for a stage              | a stage with `USES_TARGET_INVALID` whose target has an error and declares no param `x` and a `required` param `p` with no default, with `with: { x: y }`                                                                                                                                                                  | Reuse keys, the used workflow | 7a5  | folder    | 7a5   | 1       | `USES_TARGET_INVALID` only at the `uses` value                                                                                            |                                                                                                                                     |
| One `USES_` code for a stage              | `with: { x: y }` on a stage whose target the check does not read                                                                                                                                                                                                                                         | Reuse keys, the used workflow | 7a5  | one-file  | 7a5   |         | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| A run has a worst case, with its children | a `uses` stage outside a body, in a body of 3 passes and as a tail, and a used workflow that has a loop and one that has a `uses` stage, each counted with its child, at a total of exactly 100                                                                                                                                          | Reuse keys, the used workflow | 7a7  | folder    | 7a7   | 3       | clean, pins `LOOP_TOO_LONG`                                                                                                               |                                                                                                                                     |
| A run has a worst case, with its children | the same at a total of 101                                                                                                                                                                                                                                                                               | Reuse keys, the used workflow | 7a7  | folder    | 7a7   | 3       | `LOOP_TOO_LONG` at the `uses` value                                                                                                       |                                                                                                                                     |
| A run has a worst case, with its children | a `uses` stage outside a body whose used workflow has a worst case of 100, then an agent stage, with no loop in the file, at a total of 101                                                                                                                                                              | Reuse keys, the used workflow | 7a7  | folder    | 7a7   | 1       | `LOOP_TOO_LONG` at the `uses` value of that stage                                                                                         |                                                                                                                                     |
| A run has a worst case, with its children | a `uses` stage whose used workflow has a worst case of 99, then a `uses` stage whose used workflow counts 1, then an agent stage, with no loop in the file, at a total of 101                                                                                                                            | Reuse keys, the used workflow | 7a7  | folder    | 7a7   | 2       | `LOOP_TOO_LONG` at the `uses` value of the first `uses` stage                                                                             |                                                                                                                                     |
| A run has a worst case, with its children | a loop of 2 stages and 2 passes, then a `uses` stage whose used workflow has a worst case of 96, then an agent stage, at a total of 101                                                                                                                                                                  | Reuse keys, the used workflow | 7a7  | folder    | 7a7   | 1       | `LOOP_TOO_LONG` at the `uses` value, later in the file than the loop                                                                      |                                                                                                                                     |
| A run has a worst case, with its children | a `uses` stage whose used workflow has a worst case of 96, then a loop of 2 stages and 2 passes, then an agent stage, at a total of 101                                                                                                                                                                  | Reuse keys, the used workflow | 7a7  | folder    | 7a7   | 1       | `LOOP_TOO_LONG` at the `on_fail` of the loop, later in the file than the `uses` stage                                                     |                                                                                                                                     |
| One `USES_` code for a stage              | a stage with a `USES_` code, whose target has two agent stages, in a body of 3 passes, with the rest of the worst case at 98, so its 1 for each pass takes the total to 101                                                                                                                              | Reuse keys, the used workflow | 7a7  | folder    | 7a7   | 1       | `USES_TARGET_INVALID` at the `uses` value, and `LOOP_TOO_LONG` at the `uses` value                                                        |                                                                                                                                     |
| One `USES_` code for a stage              | the same with the rest of the worst case at 97, so its 1 for each pass takes the total to 100 and counting the target's two stages would take it over                                                                                                                                                    | Reuse keys, the used workflow | 7a7  | folder    | 7a7   | 1       | `USES_TARGET_INVALID` only at the `uses` value                                                                                            |                                                                                                                                     |
| Loops                                     | a `uses` stage that reaches a `human_input` stage at depth 1 and at depth 3, in a body and as a tail                                                                                                                                                                                                     | Reuse keys, the used workflow | 7a8  | folder    | 7a8   | 4       | `INVALID_VALUE` at the `on_fail` value                                                                                                    |                                                                                                                                     |
| Loops                                     | a `uses` stage in a body that reaches only a `human_review` stage                                                                                                                                                                                                                                        | Reuse keys, the used workflow | 7a8  | folder    | 7a8   | 1       | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| Loops                                     | `on_exhausted: continue` on a `uses` stage that reaches a `human_review` stage at depth 1 and at depth 3                                                                                                                                                                                                 | Reuse keys, the used workflow | 7a8  | folder    | 7a8   | 4       | `INVALID_VALUE` at the `on_exhausted` value                                                                                               |                                                                                                                                     |
| Loops                                     | `on_exhausted: halt` on a `uses` stage that reaches a `human_review` stage                                                                                                                                                                                                                               | Reuse keys, the used workflow | 7a8  | folder    | 7a8   | 1       | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |
| Loops                                     | `on_exhausted: continue` there with no `on_fail`                                                                                                                                                                                                                                                         | Reuse keys, the used workflow | 7a8  | folder    | 7a8   | 1       | `MISSING_KEY` only at the stage                                                                                                           |                                                                                                                                     |
| One `USES_` code for a stage              | a `uses` stage in a body whose target, with `USES_TARGET_INVALID`, reaches a `human_input` stage, and one with `on_exhausted: continue` whose target, with `USES_TARGET_INVALID`, reaches a `human_review` stage                                                                                         | Reuse keys, the used workflow | 7a8  | folder    | 7a8   | 2       | `USES_TARGET_INVALID` only at the `uses` value                                                                                            |                                                                                                                                     |
| One `USES_` code for a stage              | a `uses` stage in a body whose target the check does not read                                                                                                                                                                                                                                            | Reuse keys, the used workflow | 7a8  | one-file  | 7a8   |         | clean, pins `INVALID_VALUE`                                                                                                               |                                                                                                                                     |

The rule-group table gives the rule group of each step, in the subsections of
[Reuse](workflows-spec.md#reuse-slice-7), and its estimated size:

| Step | Layer          | Rule group                                                                                    | Size: files / code / tests / mechanical |
| ---- | -------------- | --------------------------------------------------------------------------------------------- | -------------------------- |
| 7a   | engine         | Reuse keys, one file: the kind and the keys of a `uses` stage; the preview build, the prompt listing, `flow show`, the view, the `flow run` refusal and the runner guard                              | 55 / 200 / 600 / 24        |
| 7a12 | engine         | Reuse keys, one file: the ambiguity check of a `uses` stage, its share of the trust hash (no agent, no file), and its trust summary and question                                                      | 4 / 50 / 100 / 0           |
| 7a1  | engine         | Reuse keys, one file: `with` and the loop keys                                                                                   | 62 / 150 / 800 / 24        |
| 7a2  | engine         | Reuse keys, reach: where a name resolves, which file it finds                                 | 35 / 200 / 200 / 70        |
| 7a3  | engine         | Reuse keys, reach: a missing or broken target                                                 | 21 / 100 / 400 / 0         |
| 7a4  | engine         | Reuse keys, reach: cycles                                                                     | 25 / 50 / 450 / 0          |
| 7a13 | engine         | Reuse keys, reach: depth                                                                      | 37 / 50 / 650 / 0          |
| 7a5  | engine         | Reuse keys, the used workflow: the `with` keys and the child params                              | 30 / 50 / 600 / 0          |
| 7a6  | server         | Reuse keys, one file: the real server's refusals of a `uses` file                                | 4 / 50 / 100 / 0           |
| 7a7  | engine         | Reuse keys, the used workflow: the worst case                                                    | 14 / 50 / 300 / 0          |
| 7a8  | engine         | Reuse keys, the used workflow: the reach of gates                                                | 30 / 50 / 550 / 0          |
| 7b   | stub, contract | The stub build and the rows of the first contract version                                                    | 6 / 100 / 100 / 0          |
| 7b2  | stub           | The rules of 7a, 7a1 and 7a6, in the stub                                                                    | 6 / 200 / 100 / 0          |
| 7b4  | stub           | The rules of 7a2, 7a3, 7a4 and 7a13, in the stub                                                             | 4 / 200 / 100 / 0          |
| 7b3  | stub           | The rules of 7a5, 7a7 and 7a8, in the stub                                                       | 3 / 100 / 100 / 0          |
| 7c   | engine         | State of a child run: the state of a run and of a `uses` stage, `child_run` on events         | 25 / 100 / 100 / 70        |
| 7c2  | engine         | State of a child run: the lock, the folders kept                                              | 4 / 100 / 100 / 0          |
| 7d   | engine         | Resume, verify and trust with reuse: the reach and the trust hash                             | 4 / 100 / 200 / 0          |
| 7d2  | engine         | Resume, verify and trust with reuse: the summary and confirmation                             | 4 / 150 / 250 / 0          |
| 7d3  | engine         | What a used workflow does: refusals at the start                                              | 3 / 100 / 100 / 0          |
| 7e   | engine         | What a used workflow does: starting a child run                                               | 5 / 200 / 200 / 0          |
| 7e2  | engine         | What a used workflow does: params, output baseline and outcome                                | 3 / 100 / 150 / 0          |
| 7e3  | engine         | What a used workflow does: how a child run ends                                               | 3 / 100 / 200 / 0          |
| 7e4  | engine         | What a used workflow does: a child run that cannot be made                                    | 3 / 50 / 100 / 0           |
| 7e5  | engine         | What a used workflow does: repeats                                                            | 3 / 50 / 150 / 0           |
| 7e6  | engine         | What a used workflow does: the time limits                                                    | 3 / 50 / 100 / 0           |
| 7e7  | engine         | What a used workflow does: waiting, and its `stage_state` events                              | 3 / 100 / 100 / 0          |
| 7e8  | engine         | State of a child run: stop, a dead owner                                                      | 3 / 100 / 150 / 0          |
| 7f   | engine         | Resume, verify and trust with reuse: resume, verify                                           | 4 / 100 / 250 / 0          |
| 7e9  | engine         | What a used workflow does: console, the terminal and the exit 64 of a reached gate, and the refusals of Run guards that name 7e9 | 8 / 100 / 150 / 0          |
| 7g   | contract       | Reuse canvas: the contract list, the stage kind                                               | 12 / 150 / 150 / 0         |
| 7g2  | contract       | Reuse canvas: the contract list, workflow documents                                           | 2 / 100 / 50 / 0           |
| 7g3  | contract       | Reuse canvas: the contract list, runs and actions                                             | 4 / 100 / 100 / 0          |
| 7g4  | stub           | Reuse canvas: the contract list, workflow documents, served by the stub                       | 4 / 100 / 100 / 0          |
| 7g5  | stub           | Reuse canvas: the contract list, child runs read, served by the stub, and the refusals of Run guards that name 7g5 | 3 / 100 / 100 / 0          |
| 7g6  | stub           | Reuse canvas: the contract list, runs and actions by a child run's id, served by the stub     | 3 / 150 / 250 / 0          |
| 7g7  | engine         | Reuse canvas: the `used` map, built and in the check answer                                   | 40 / 150 / 650 / 0         |
| 7h   | server         | Reuse canvas: the contract list, the workflow routes and the `trusted` flag, served by the real server | 13 / 100 / 200 / 0         |
| 7h2  | server         | Reuse canvas: the contract list, the read side of child runs, served by the real server          | 3 / 100 / 100 / 0          |
| 7h3  | server         | Reuse canvas: the contract list, `startRun` and `resumeRun`, real server                      | 2 / 50 / 150 / 0           |
| 7h4  | server         | Reuse canvas: the contract list, actions by a child run's id and the server that started a child run, real server | 3 / 100 / 150 / 0          |
| 7i   | canvas         | Reuse canvas: the page reads a `uses` view, the `used` map and `scope`                        | 3 / 150 / 150 / 0          |
| 7i2  | canvas         | Reuse canvas: the Workflow stage, its picker, the kind change and the graph node              | 6 / 200 / 200 / 0          |
| 7i3  | canvas         | Reuse canvas: the `with` rows and the picker's details of the picked workflow                 | 3 / 100 / 150 / 0          |
| 7i4  | canvas         | Reuse canvas: the loop choices, the graph node and Open                                       | 4 / 150 / 200 / 0          |
| 7j   | canvas         | Reuse canvas: the Execution tab, the link, the parent line, the waiting text and no Resume    | 9 / 200 / 300 / 0          |
| 7j2  | canvas         | Reuse canvas: the Execution tab, the end sentences                                            | 3 / 50 / 200 / 0           |
| 7k   | every layer    | The release: the build slice, the spec's Stage kind bullet, the resolver at every Rust caller, the feature and the filters removed, the contract patch, the Library rows and the CHANGELOG line | 80 / 200 / 200 / 75        |
| 7k2  | docs           | The release: the user guide with its example pair, fake script and run test, `docs/guides/your-first-workflow.md`, the canvas guide and `cli/README.md` | 21 / 150 / 50 / 0          |

- **Why:** a review or a plan that many workflows need should be written once, with its own loops, gates and checks.
- **YAML keys:** `stages[].uses` and `stages[].with`, and the loop keys, `outputs` and `done_when` on a `uses` stage.
- **Canvas:** a Workflow stage kind with a picker and one row for each param of the used workflow, a node in the graph
  with the used workflow's outcome and stage count and an Open action, a link from a `uses` stage to its child run in the
  Execution tab, and a line on a child run that names its parent.
- **API rows:** the workflow documents of `getWorkflow`, `openWorkflow` and `createWorkflow`, the `SaveResponse` of `saveWorkflow`
  and the answer of `checkWorkflow` carry the keys, the `used` map and the four
  diagnostics. `getRun` carries `parent`, `child_run` and the reason `CHILD_FAILED`. `getRunEvents` carries `child_run`.
  `resumeRun` answers the reason `child_run`. `listRuns` leaves out child runs. `getStageOutput` answers 404
  `no_output` for a `uses` stage. `answerStage` answers 409 `gate_unverified` on a waiting `uses` stage, and it,
  `sendStageInput` and `stopRun` take a child run's id. A workflow document carries `scope`. `getRunWorkflow` of a child run serves its kept copy, with `changed`
  computed against its own hash. The contract takes three
  minor versions, or more if a release is tagged between two steps of one version: one that 7a1 opens and 7b completes,
  one that 7g opens and 7g2 completes, and one in 7g3, with a patch version in each of 7h and 7k.
- **Not doing:** `extends` and layers (slice 8); `for_each` and conditions on a `uses` stage, an advisory failure that
  the parent reads as a value, and a budget for a tree (slice 12); a `uses` stage inside a parallel stage (slice 6
  decides; until slice 6 ships, `parallel` on a `uses` stage reports `NOT_SUPPORTED_BY_THIS_BUILD`, and after, `INVALID_VALUE`, as the spec's
  Keys rule and its Keys a `uses` stage takes bullet say); calling the adversarial review from `library/k-code-review-workflow`, whose Step 6 stays out until a later
  port decides what the call passes (slice 11b); outputs of a used workflow named by the parent in a reference (the parent declares the `outputs` it needs);
  editing a used workflow in place from the parent's canvas; a resume that continues a child run.

### 7a: The `uses` stage kind and the `flow run` refusal

- **Adds:** the `preview-slice-7` feature and its skipped-slice list; the rules for the stage kind and the keys a `uses`
  stage takes, in the core types and in `flow check` and `flow show` output (`flow show` prints `uses` and does not
  expand the used workflow), and the view of a `uses` stage in `workflow-engine/core/src/view.rs`: `kind` `uses`, `uses`
  as written, and no `agent`, a preview-only shape outside the contract until 7g. `stage_prompt` lists a `uses` stage as
  `name (uses <target>)`, with golden cases for it in the `Earlier stages:` and `Later stages:` lines. `flow run` of a file with a `uses`
  stage exits 64 with the message "This build does not run used workflows here." until 7e9 lifts it, and as a guard for
  every other caller the runner blocks a `uses` stage it reaches with `SESSION_FAILED` and that message until 7e. A `uses` file checks and is refused at
  run, as 5a was for gates; 7a12 adds what trust shows for it. The cases of
  `workflow-engine/core/tests/codes.rs` and `cli/konductor-rs/tests/flow_e2e.rs` that use `uses` as an unsupported key
  move to `run` (a case that lists `run` beside `uses` drops `uses`). `workflow-engine/core/tests/keys.rs` gets a `with_effective_key` value for `stages[].uses`, and
  `this_build_is_slice_5` and `a_build_skips_the_slices_of_the_list_even_when_it_is_past_them` assert slice 7 and the
  skip list `3b`, 6 with the feature on, and slice 5 and the skip list `3b` without it, as 5a did; if slice 6 ships
  first, they assert slice 7 and the skip list `3b` with the feature on, and slice 6 and the skip list `3b` without it.
  `.github/workflows/workflow-engine.yml` lints and tests with `preview-slice-7`, and
  `.github/workflows/workflow-canvas-real-server.yml` builds the binary with it. The corpus file
  `workflow-canvas/api/corpus/stage-kind-ambiguous.yml` and its `.json` move to `run` too. The mechanical lines
  of 7a are the `uses: None` lines that the stage literals take. The corpus
  `workflow-canvas/api/corpus-uses/` starts here, where a case is one `.yml` and one `.json`, with the cases whose `Holds` in the Corpus cases table is 7a; `workflow-engine/adapters/tests/corpus.rs` reads `corpus-uses/` too, with the
  `preview-slice-7` feature on, and its every-code test reads its `.json` files in every build, since it reads the
  files and checks no case. The engine loader checks a case as the Resolver callers section says.
- **Needs:** 5n.
- **Tests:** the test files that Adds names (`codes.rs`, `corpus.rs`, `flow_e2e.rs` and `keys.rs`); a build at slice 7 that reports `intent.writes` and `stages[].run` as unsupported, and `stages[].parallel`
  too when slice 6 has not shipped; the moved cases pass; its rows of [Corpus cases](#slice-7-reuse); and unit:
  - `stage_prompt` golden cases: a `uses` stage listed as `name (uses <target>)` in the `Earlier stages:` and the `Later stages:` line, with
    the target as written;
  - `flow show` of a file with a `uses` stage prints `uses` and no expansion;
  - the view of a `uses` stage, with `kind` `uses` and `uses` and no `agent`;
  - the exit 64 of `flow run` of a `uses` file, with that message, and a runner below `flow run` that blocks the
    `uses` stage with `SESSION_FAILED` and that message;
  - the corpus suite, with the cases that Adds names.
- **Demo:** in a build with `preview-slice-7`, `flow check` says ok on a file with a `uses` stage whose target it does
  not read, and `flow run` of it prints the refusal.

### 7a12: The trust checks of a `uses` stage

- **Adds:** the ambiguity check, the trust hash, the trust summary and the trust question treat a `uses` stage as the
  spec's [Keys a `uses` stage takes](workflows-spec.md#reuse-keys) bullet says, in `workflow-engine/core/src/trust.rs`,
  `cli/konductor-rs/src/cli/flow.rs` and `cli/konductor-rs/src/cli/flow/trust_ask.rs`; 7d2 adds the summary and
  question lines of the used workflows, not the line of a `uses` stage, and 7d adds the frames of the workflows it reaches.
- **Needs:** 7a.
- **Tests:** unit: the ambiguity check and the trust summary of a file with a `uses` stage, which flag and list no
  agent for it, also through `flow trust`; the trust question of a `uses` stage, which names its `uses` value in place
  of an agent and shows no prompt; and the trust hash, to which it adds no agent and no prompt file.
- **Demo:** `flow trust` on a file with an agent stage and a `uses` stage lists the one agent.

### 7a1: The `with` values and the loop rules

- **Adds:** the keys `stages[].with` and `stages[].with.<name>` in the key table and in `keys::find` (tag 7, a sub-key
  takes its parent's tag, as `outputs.<name>` does); the rules for `with` shapes, values and references, and the loop
  rules for the kind (a `uses` stage as a tail and in a body, and a `uses` stage whose target the check does not read,
  or whose `uses` value is not a valid name, counting 1 for each pass in the worst case, as the spec's One `USES_` code bullet says, with `LOOP_TOO_LONG` at the `uses` value
  of the stage that takes the total over 100), in the core types and in `flow check`
  and `flow show` output; and `with` as written in the view of a `uses` stage and in `flow show`.
  `workflow-engine/core/tests/keys.rs` gets the `with` and `with.<name>` rows, and `with_effective_key` (or
  `NO_EFFECT_ON_ITS_OWN`) gains `stages[].with` and `stages[].with.<name>`. So that the engine, the contract and the
  stub agree on `with` after each step, 7a1 also opens the first contract minor version with the `with` and
  `with.<name>` rows in the key table of `workflow-canvas/api/openapi.yaml` (the slice 7 row of its reserved-keys table
  stays the stage kind `stages[].uses` until 7g moves it, so the drift test counts each key once), and adds them to
  `workflow-canvas/stub-api/core/keys.ts` and `keys.test.ts`: constants a test compares. It sets `info.version` and
  writes the version paragraph, with its cases in `workflow-canvas/api/openapi.test.ts`. Row 7 of the Reserved keys
  table in `docs/design/workflows-spec.md` gets the two keys, because that table lists each slice's keys after 3a that
  `KEY_TABLE` holds (the spec's Keys section), keeping a row after its slice ships, as rows 4 and 5 are, and `with` joins `KEY_TABLE` here, as each slice 5 key did in its step. 7a1 adds the `corpus-uses` cases whose `Holds` in the Corpus cases
  table is 7a1, in the form of 7a. Its mechanical lines are the `with` default in the same stage literals as the
  `uses: None` of 7a.
- **Needs:** 7a.
- **Tests:** the test files that Adds names (`keys.rs`, `keys.test.ts` and `openapi.test.ts`); the one-slice-per-key test with the `with` and `with.<name>` rows, the drift test, `keys.test.ts`,
  `npm run api:lint` and the `openapi.test.ts` cases for the version paragraph and `info.version`; its rows of [Corpus cases](#slice-7-reuse);
  the corpus suite, with the cases that Adds names; and unit: `flow show` and the view of a `uses` stage carry `with`
  as written.
- **Demo:** in a build with `preview-slice-7`, `flow check` prints a code on each file with a broken `with` value or loop
  key.

### 7a2: The resolver

- **Adds:**
  - **Port.** A resolver port beside `WorkflowSource`, with a place type in the core crate that `Scope` of the adapters
    maps to. It finds a name from a place and returns the place found, the bytes, the files it skipped and the found
    workflow's `WorkflowSource` for its prompt files. The port says whether it reads files at all, not name by
    name; a check through a port that reads no files treats each target as not read and not as
    missing, and is the check of one file alone of the [`used` map](workflows-spec.md#reuse-canvas), and `check_text` takes the resolver as an `Option` argument.
  - **Adapter.** The resolver in the adapters, built on a sibling of `Lookup::find_in` that starts at a place and goes
    farther.
  - **Callers.** The callers of 7a2 in [Resolver callers](#slice-7-reuse) pass the resolver here. Until 7a7 a stage
    whose target is read counts 1 for each pass, as in 7a1.
- **Needs:** 7a1.
- **Tests:** its rows of [Corpus cases](#slice-7-reuse), on the resolver over place folders that the test builds in a temporary folder, with a test-only Library for the shipped place (the corpus cases
  come in 7a3), except the reads-nothing
  row, which is a check in the core crate. Its folder rows are checked here at the resolver, and at their Outcome by the
  corpus suite of 7a3.
- **Demo:** a test resolves a project workflow from a project file in a folder it builds and reads the place found.

### 7a3: Missing and broken targets

- **Adds:** the codes `USES_TARGET_MISSING` and `USES_TARGET_INVALID` through the resolver of 7a2, which
  `workflow-engine/core/tests/codes.rs` lists in spec order, each raised through a resolver-backed check. A bare `uses`
  value in a shipped workflow is `USES_TARGET_MISSING`. Until 7a4, the check of a used workflow passes it no resolver,
  so it reads no target of that workflow and no chain can loop. 7a3 adds the folder form of a case to the corpus of 7a: a case
  that needs several files is a folder `<case>/` with the checked file `root.yml`, checked as a project file, the
  subfolders `project/`, `user/` and `library/` for the files of each place, and its result `<case>/root.json` inside
  the folder. `workflow-engine/adapters/tests/corpus.rs` reads a folder case through a resolver over its place folders,
  and its every-code test reads each `<case>/root.json`. The resolver of a folder case finds `root.yml` as the project
  workflow `root`. 7a3 adds the folder cases whose `Holds` in the Corpus cases table is 7a3. Where two places hold the name, the file that the
  resolver must not find does not check clean, so a loader that finds it gives `USES_TARGET_INVALID` and fails the
  case. 7a3 also adds the spec's example pair as the project fixture
  `cli/konductor-rs/tests/fixtures/reuse/.konductor/workflows/`, with `ship-feature.yml` and `review-code.yml` as the
  spec writes them: the fixture of every later demo and test that names `ship-feature` or `review-code`.
- **Needs:** 7a2.
- **Tests:** the test files that Adds names (`codes.rs` and `corpus.rs`); its unit-only rows of [Corpus cases](#slice-7-reuse), through `flow check`, except the bare `uses` value in a shipped workflow, which runs on the resolver of 7a2 over a test-only shipped
  store, and the reads-nothing row, which runs in
  the core crate, and the reached-twice row, which runs on a resolver that counts reads; a unit test of the message of
  `USES_TARGET_INVALID`, which names the used workflow, the code of its first error by position and the line, and
  no value from it; `flow check ship-feature` on the fixture, which passes; and the corpus suite, with the cases that
  Adds names.
- **Demo:** `flow check` on a file whose `uses` names a missing workflow prints `USES_TARGET_MISSING`.

### 7a4: Cycles

- **Adds:** the code `USES_CYCLE`, and its place in the order of one `USES_` code for a stage, with the check of a used
  workflow passing the resolver on, so the check walks the `uses` stages from the checked file and stops at a workflow already on its path. The check keeps each used workflow's
  cycle result by its place and name, so it walks each `uses` stage of the reach once. A cycle back to the
  root of a folder case is `USES_CYCLE` in the engine loader. `workflow-engine/core/tests/codes.rs` lists `USES_CYCLE`
  after the codes of 7a3, in spec order, raised through a resolver-backed check. 7a4 adds the folder cases whose `Holds` in the Corpus cases table is 7a4.
- **Needs:** 7a3.
- **Tests:** the test files that Adds names (`codes.rs`); its rows of [Corpus cases](#slice-7-reuse), its unit rows among them; and the corpus suite, with
  the cases that Adds names.
- **Demo:** `flow check` on a file that uses itself prints `USES_CYCLE`.

### 7a13: Depth

- **Adds:** the code `USES_TOO_DEEP`, and its place in the order of one `USES_` code for a stage. The depth below each
  used workflow is kept with its cycle result, by its place and name.
  `workflow-engine/core/tests/codes.rs` lists `USES_TOO_DEEP` after `USES_CYCLE`, raised through a resolver-backed
  check. 7a13 adds the folder cases whose `Holds` in the Corpus cases table is 7a13.
- **Needs:** 7a4.
- **Tests:** the test files that Adds names (`codes.rs`); its rows of [Corpus cases](#slice-7-reuse), its unit row among them; and the corpus suite, with the
  cases that Adds names.
- **Demo:** `flow check` on a chain A to B to C to D to E prints `USES_TOO_DEEP` at A's stage.

### 7a5: The used workflow's `with` keys and params

- **Adds:** the rules that read the params of the used workflow: the `with` keys and the params of the child, and
  the `corpus-uses` cases whose `Holds` in the Corpus cases table is 7a5.
- **Needs:** 7a13.
- **Tests:** its rows of [Corpus cases](#slice-7-reuse); a unit test of the message for a required param with no
  source, which names the param; and the corpus suite, with the cases that Adds names.
- **Demo:** `flow check` on a file whose `with` names a key the child has no param for prints `INVALID_VALUE` at the key.

### 7a6: The refusals on the real server

- **Adds:** in the real server, the refusals of [Run guards](#slice-7-reuse) that name 7a6, with the code of a planned
  Library row, reused for a `uses` file and checked after `invalid_workflow`, on the workflow routes as 5a refused a gate file
  there and on `resumeRun` of a `uses` run. Each is a preview-only answer outside the contract, with the message of
  7a.
- **Needs:** 7a.
- **Tests:** the refusals of [Run guards](#slice-7-reuse) that name 7a6, on a `uses` file that checks clean, each with
  that message, and for `resumeRun` on a fixture run whose kept copy holds a `uses` stage; `getWorkflow` of the same file, which is not refused.
- **Demo:** in a build with `preview-slice-7`, `startRun` of a file with a `uses` stage answers 422 `not_available`.

### 7a7: The worst case

- **Adds:** the worst case that counts used workflows, with the cases whose `Holds` in the Corpus cases table is 7a7.
- **Needs:** 7a5, 7a13.
- **Tests:** its rows of [Corpus cases](#slice-7-reuse); and the corpus suite, with the cases that Adds names.
- **Demo:** `flow check` on a file whose used workflows make the worst case 101 prints `LOOP_TOO_LONG` at the
  `uses` value.

### 7a8: The reach of gates

- **Adds:** the `human_input` and `human_review` reach, with the cases whose `Holds` in the Corpus cases table is 7a8.
- **Needs:** 7a7, 7a13.
- **Tests:** its rows of [Corpus cases](#slice-7-reuse); and the corpus suite, with the cases that Adds names.
- **Demo:** `flow check` on a loop over a `uses` stage that reaches a `human_input` stage prints `INVALID_VALUE` at
  the `on_fail` value.

### 7b: The stub build and the rest of the first contract version

- **Adds:** the setting `STUB_BUILD`, and the skipped list of the stub when `STUB_BUILD` is 7: `3b`, and 6 when slice 6
  has not shipped. The four `USES_` codes of [Reuse codes](workflows-spec.md#reuse-codes) go in the contract and in `DIAGNOSTIC_CODES` of `stub-api/core/model.ts`,
  which the drift test compares with the contract, with the `LOOP_TOO_LONG` row (the used workflow's worst case in the
  sum, the position at the `uses` value) and the `WRONG_TYPE`, `INVALID_NAME` and `INVALID_VALUE` rows for the `uses`
  and `with` cases, the `INVALID_VALUE` rows at `on_fail` and at `on_exhausted` for the reach of gates among them. They go in the contract minor version that 7a1 opens when no release is tagged between them, and in
  the next minor version when one is. The rows describe the engine, which is why 7b needs 7a5, 7a7 and 7a8, and the stub reads them
  in 7b2, 7b4 and 7b3. `workflow-canvas/README.md` gets the `STUB_BUILD=7` paragraph and the `preview-slice-7` line for
  the `WC_SERVER_BIN` suite.
  `workflow-canvas/stub-api/core/keys.test.ts` asserts the skip list `3b` at the stub's released build and `3b`, 6 at
  `STUB_BUILD` 7, or `3b` alone at 7 once slice 6 has shipped.
- **Needs:** 7a8, 7a7, 7a5.
- **Tests:** the drift test, `npm run api:lint` with a schema case for the amended `LOOP_TOO_LONG` row, the
  `openapi.test.ts` cases for the version paragraph and for each key listed once, and `keys.test.ts`.
- **Demo:** the contract lists the four `USES_` codes and the amended diagnostic rows, and the stub at `STUB_BUILD` 7 skips `3b`, and 6 when slice 6 has not shipped.

### 7b2: The stub validator

- **Adds:** the rules of 7a and 7a1 in `workflow-canvas/stub-api/core`, with `uses` in `Stage.kind` of
  `workflow-canvas/stub-api/core/model.ts` as a kind of its own so the validator reads a `uses` stage, the view of a
  `uses` stage as 7a and 7a1 give it, and both `uses` cases of `workflow-canvas/stub-api/core/validator.test.ts`
  changed as in 7a (the kind table row drops `uses`, and the `STAGE_KIND_AMBIGUOUS` case moves to `run`). The corpus
  test runs and skips the cases of `corpus-uses` at `STUB_BUILD` 7 as the Stub corpus table says. It checks a
  case as the Resolver callers section says. At `STUB_BUILD` 7 the stub has the refusals
  of [Run guards](#slice-7-reuse) that name 7b2, on a `uses` file that checks clean.
  Its size is the stub ports of the kind, keys, `with` and loop rules of 7a and 7a1 in `validator.ts` and `model.ts`,
  those refusals, their validator test cases, and the corpus test's reader and skip lines.
- **Needs:** 7b, 7a1, 7a6.
- **Tests:** the test files that Adds names (`validator.test.ts`); the stub validator suite and the shared conformance files against both loaders for the rules of 7a and
  7a1, the stub corpus test with the cases that the Stub corpus table runs at 7b2, and the refusals of
  [Run guards](#slice-7-reuse) that name 7b2, each on a `uses` file that checks clean.
- **Demo:** the stub loader gives the engine's answer on each one-file case of 7a and 7a1.

### 7b4: The stub resolver and its codes

- **Adds:** the rules of 7a2, 7a3, 7a4 and 7a13 in the stub: a resolver from the place of the checked file and farther (a
  user root skips the project store), over the project store, then the user store, then the Library. The corpus test
  runs and skips cases as the Stub corpus table says. For a folder case, the stub corpus test builds its resolver from the case's `project/`, `user/` and
  `library/` folders, with a test-only Library from `library/`, finds `root.yml` as the project workflow `root`, and
  compares with `<case>/root.json`.
  Its size is the stub resolver over three stores, the target codes, cycles and depth of 7a3, 7a4 and 7a13, the folder-case
  loader of the stub corpus test, their validator test cases, and the corpus test's reader and skip lines.
- **Needs:** 7b2.
- **Tests:** the stub validator suite and the shared conformance files against both loaders for the rules of 7a2, 7a3,
  7a4 and 7a13, with the 7a4 folder case whose cycle goes back to `root.yml`, which is `USES_CYCLE` in the stub loader too, and the
  stub corpus test with the cases that the Stub corpus table runs at 7b4.
- **Demo:** the stub loader gives the engine's answer on each folder case of 7a3, 7a4 and 7a13.

### 7b3: The stub reads the used workflow

- **Adds:** the rules of 7a5, 7a7 and 7a8 in `workflow-canvas/stub-api/core`: the `with` keys, the params of the child, the
  worst case that counts used workflows, and the `human_input` and `human_review` reach, and not the `used` view,
  which 7g4 adds.
- **Needs:** 7b4.
- **Tests:** the stub validator suite, with a case for each rule; the cases of `corpus-uses` that the Stub corpus table runs at
  7b3, against both loaders.
- **Demo:** the stub corpus test gives the engine's answer on each case of 7a5, 7a7 and 7a8.

### 7c: Run state, events and the reason

- **Adds:** `parent` on a run state and `child_run` on a stage state and on a pass, the reason `CHILD_FAILED` with the
  code of that name in `core/src/result.rs` (it repeats under `on_fail`), the `child_run` field of `stage_state` events
  and its replay from the state, the reading of a missing field as `null`, and the changes to the run-state table.
  The dead-owner settle of child runs is 7e8's. `CONTRACT_REASONS` in
  `workflow-engine/core/tests/stage_result.rs` gains `CHILD_FAILED` with a comment that the contract lists it from 7g3.
  No child run starts.
- **Needs:** 7a.
- **Tests:** the test files that Adds names (`stage_result.rs`); a state with `parent` and a stage with `child_run` reads back, and a state with neither reads as a run at
  the top and a stage with `null`; a pass keeps its `child_run`; a replay where the log lags by one `stage_state` event
  adds the event with the `child_run` of the state; `CHILD_FAILED` repeats and `SESSION_FAILED` does not (a test asserts `repeats()` for
  each entry of `Reason::ALL`); a state document that holds the reason reads in the engine.
- **Demo:** a test reads a fixture child run and its parent from run states.

### 7c2: The lock and the folders of a tree

- **Adds:** the lock that names the run at the top (a reader that finds the lock held only reads a child run, and the
  stop rules read the lock's run id as the run at the top), and the
  rule that keeps `stages/` for the newest 20 trees, with a tree as one entry and no removal at the start of a child
  run.
- **Needs:** 7c.
- **Tests:** a reader that finds the lock held by the run at the top and does not settle a fixture child run; a stop
  rule asked from a child run, which reads the run at the top from the lock; one that
  finds it held by an unrelated run, which leaves the child run unsettled too; 21 fixture
  trees, some with child runs, which keep `stages/` of the newest 20 trees, the oldest tree removed whole; and a start of a
  child run, passed to the rule as the run being started, which removes nothing.
- **Demo:** a test reads a fixture child run under a live lock of its parent as `running`.

### 7d: The trust hash of the reach

- **Adds:** the callers of 7d in [Resolver callers](#slice-7-reuse), the reach of a file (each used
  workflow once, at any depth, with the place it was found), the frames `u` and `q` of the trust hash, and the sentence
  about the tag in the doc comment of `workflow-engine/core/src/trust.rs` that ties the tag to the layout. The loader
  keeps the bytes it read for the run to use.
- **Needs:** 7a13.
- **Tests:** unit: a file with no `uses` stage hashes to a digest fixed in the test from the layout of
  [Trust](workflows-spec.md#trust); a used workflow's bytes and its prompt file change the hash; a workflow reached
  twice is one frame, and two workflows of one name found in two places are two; the `u` frames are by path in byte order, then
  the `q` frames by path, and a file with a prompt file, a used workflow and a tool configuration file hashes its frames as `w`,
  `p`, `u`, `q`, `c`, with a digest fixed in the test; a change to a workflow no file reaches changes nothing; a
  test-only shipped store whose text changes, which changes the hash of a file that reaches it; a
  grandchild's bytes and its prompt file change the hash; `flow check --json` of a file with a `uses` stage, whose
  `trust_hash` covers the whole set and changes when a used workflow's bytes change.
- **Demo:** `flow check --json ship-feature` prints a `trust_hash` that changes when `review-code` is edited.

### 7d2: The trust summary and confirmation

- **Adds:** the summary lines for each used workflow (its place, agents, `run` checks and `typed_input` stages), and
  the rule that a user or shipped workflow needs confirmation when a workflow it reaches has a `run` check or a
  `typed_input` stage, and for a Run from the page the stage texts and outcomes of each reached workflow in the
  question of `flow view`, within its 200 rows and 16 KiB.
- **Needs:** 7d, 7a12.
- **Tests:** unit: the question of a Run from the page for a root that reaches a project workflow, which shows that
  workflow's stage prompt and `outcome` under its place and name, and one over 200 rows with the reached texts,
  which is not asked; the summary lists each used workflow's place and agents, a grandchild's included, and a used
  workflow's `run` check whole; a shipped workflow that reaches a Library entry with a `run` check (a test-only
  shipped store) needs confirmation, and one that reaches a `typed_input` stage, which the summary lists; `flow trust`
  on a user workflow that reaches a `run` check, which writes a record, and on one that reaches only workflows with
  neither, which prints that no trust is needed, exits 0 and writes no record; the trust gate below `flow run`, for a
  user workflow that reaches a `run` check with no terminal, which returns the trust refusal that `flow run` maps to
  exit 77 (`flow run` itself refuses a `uses` file until 7e9). Functional, through `flow trust` and the trust gate
  below `flow run`: a trusted file whose used workflow is edited asks again, and a `y` records the hash of the whole
  set; a trusted file whose grandchild is edited asks again.
- **Demo:** `flow trust ship-feature` lists `review-code` and its agent.

### 7d3: Refusals over the reach

- **Adds:** the start refusals over every workflow a run reaches (an agent that is not installed, a prompt or a param
  over its limit, with the params each child run would get), made before
  any stage starts, with the child params computed by the rules of 7a5. They go in a function of their own that
  `run_workflow` calls after the refusal of 7a, which stays until 7e9, so the tests call that function.
- **Needs:** 7a5, 7d2, 7d.
- **Tests:** an agent that is missing two levels down, a param over its limit in a child and a rendered child prompt over its limit, each of which refuses the run before any session.
- **Demo:** a test calls that function on `ship-feature` with an agent missing from the used workflow and sees the
  refusal before any session.

### 7e: The runner starts a child run

- **Adds:** the lift of 7a's guard in the runner, the child run's reservation, its kept `workflow.yml` from the loaded bytes
  and its `params.json`, which 7e2 fills with the child's params, `parent`, `child_run` in the state write and `running` event of the stage, a
  child run that passes, and the fake script keys of the form `<stage>/<child stage>`. A child run that halts is
  7e3's, so the tests of 7e use passing children only. The refusal of 7a stays on `flow run`, so the tests call the
  runner below it.
- **Needs:** 7a8, 7c2, 7d3, 7a7.
- **Tests:** functional, on the fake harness: the `running` event of the `uses` stage carries the child's id; a child
  session started with the parent's harness and goal; a child run records the `scope` and `workflow_hash` of the used
  workflow; a parent and a child that pass, the child declaring no params; a grandchild that passes; two used workflows with a stage of one name,
  which take two script entries; every functional test asserts that the sessions started are at most the worst case.
- **Demo:** a test runs a parent whose used workflow declares no params on the fake harness and leaves two runs in
  `.konductor/runs/`.

### 7e2: Params, output baseline and outcome of a child run

- **Adds:** the params and `with` values of a child run, the baseline of the stage's outputs, and the stage's
  `outcome`, which the child's prompts do not hold.
- **Needs:** 7e.
- **Tests:** functional, on the fake harness: the baseline of a declared output, recorded before the child starts;
  the `with` value and a pass-through param in the child's prompt; a same-name parent param with no value and a
  child default `src/`, where the child's prompt holds `src/`; `with: { target: '{write.code}' }`, which gives the
  child's prompt `src/feature.py` and none of that file's bytes; a `with: { p: '{run.p}' }` entry that renders as the
  empty string and satisfies a required child param; a
  `with` reference to a parent param that has no value, which gives the child the empty string over its default; a
  used workflow edited during the run, and a prompt file of it edited during the run, which leave the child on the
  loaded bytes; a grandchild workflow and its prompt file edited during the run, which leave the grandchild on the
  loaded bytes; the stage's `outcome`, which the child's prompts do not hold.
- **Demo:** a test reads the `with` value in the child's prompt on the fake harness.

### 7e3: How a child run ends

- **Adds:** the end of a halted child run mapped to the stage by
  the blocked-stages table of [What a used workflow does](workflows-spec.md#what-a-used-workflow-does), with its `detail` line, and the outputs and
  `done_when` checks of the `uses` stage after a child that passed.
- **Needs:** 7e2.
- **Tests:** functional, on the fake harness: one case inside the child for each reason of its row "None does" (`RESULT_MISSING`, `RESULT_INVALID`, `RESULT_FAILURE`, `OUTPUT_MISSING`, `OUTPUT_UNCHANGED`, a check
  that ran and failed, `REJECTED`, `LOOP_EXHAUSTED` and `CHILD_FAILED`), each giving `CHILD_FAILED`; one for each reason
  of its row "One has" (a check that cannot start, `SESSION_FAILED` and `NEEDS_PERSON`; `TIMEOUT` is in 7e6 and `STOPPED`
  in 7e8), each giving that reason with no repeat; and the `detail` line of each; a grandchild whose check cannot start, which halts the parent
  with no repeat; a child with an exhausted `continue` tail and a later stage blocked with `SESSION_FAILED`, which gives
  `SESSION_FAILED` and no repeat; a grandchild that fails, which gives `CHILD_FAILED` on the child's `uses` stage and
  again on the parent's; a declared output that the child did not leave (`OUTPUT_MISSING`), one it left as it was
  (`OUTPUT_UNCHANGED`) and a `done_when` check that fails (`CHECK_FAILED`) on the `uses` stage. A gate in a child answers from its script; the parent's `waiting` is 7e7's and these tests
  do not read it.
- **Demo:** a test halts a child run and reads `CHILD_FAILED` and its `detail` on the parent's stage.

### 7e4: A child run that cannot be made

- **Adds:** a child run that cannot be made: a reserve or a `workflow.yml` or `params.json` write that fails.
- **Needs:** 7e3.
- **Tests:** functional, on the fake harness: a reserve that fails on the first pass, which blocks the stage with no `running` write and
  leaves `child_run` `null`; a `workflow.yml` or `params.json` write that fails after the reserve, which discards the
  folder and keeps the id, each with the `detail` `Child <name> could not be started: <cause>.` and its own cause.
- **Demo:** a test makes the reserve fail and reads `Child <name> could not be started: <cause>.` on the stage.

### 7e5: Repeats

- **Adds:** a repeat that starts another child run, and no repeat lines in a child stage.
- **Needs:** 7e4.
- **Tests:** functional, on the fake harness: a parent loop that repeats the child twice and leaves two child runs on
  disk, the `running` event of each pass carrying its own child's id, with `CHILD_FAILED` repeating under `on_fail` and,
  at the last pass, `LOOP_EXHAUSTED` with `Last pass ended with CHILD_FAILED.` under `halt` and under `continue`; a
  reserve that fails on a second pass, which keeps the first pass's `child_run`; no repeat lines in a child stage; a
  parent `on_fail` over a child whose check could not start, which halts with no second child run; a child
  `human_review` rejected on the first child run and approved on the second, from one script list under its child key;
  a list of session entries under a child key taken in order across two child runs; the repeat context of the entry
  after a `CHILD_FAILED` tail, which has no `Failed checks` text. A gate in a child answers from its script; the parent's `waiting` is 7e7's
  and these tests do not read it.
- **Demo:** a test repeats a child run twice under a parent loop.

### 7e6: The time limits of a child run

- **Adds:** the 30 minute limit on each session of a child run, and the shared hour of checks.
- **Needs:** 7e5, 7e3.
- **Tests:** functional, on the fake harness: a session of a child run that times out, which gives `TIMEOUT` on the
  `uses` stage; a child run that runs past 30 minutes in all on the fake clock, where the `uses` stage is not
  `TIMEOUT`; checks of a parent and a child that share the hour.
- **Demo:** a test times out a child session on the fake clock and reads `TIMEOUT` on the `uses` stage.

### 7e7: Waiting

- **Adds:** the mirror of `waiting` through each run above a child run, with its `stage_state` events, the
  `wait_ends_at` it keeps and the replay.
- **Needs:** 7e6, 7e5.
- **Tests:** functional, on the fake harness: a gate in the child, with the child, the `uses` stage and the run
  `waiting` and then `running` again, with `wait_ends_at` kept, and a log that lags by one mirror event, whether it lacks
  the `waiting` or the `running` one, and one that lags by both; a gate in a grandchild; a loop reset that clears the `wait_ends_at` of a `uses`
  stage; a gate wait that does not count in the shared hour.
- **Demo:** a test reads the parent `waiting` while a child's gate waits, and `running` after a scripted answer.

### 7e8: Stop and the dead owner

- **Adds:** the stop request that every run of the tree reads, with the `flow stop` line of `cli/README.md`, and the
  dead-owner settle of child runs, deepest first.
- **Needs:** 7e7.
- **Tests:** functional, on the fake harness: a stop during a child session, one asked by the id of the child
  (`flow stop <child-id>` writes into the run at the top and exits 0) and one during a wait, each giving `STOPPED` on the `uses` stage by the blocked-stages table; `flow stop` of a passed child's id, which exits 1;
  an owner killed while a grandchild runs, with each run settled, `SESSION_FAILED` on each `uses` stage, and each session group swept; the same, read first by
  the grandchild's id, which settles the whole tree from the run at the top, deepest first.
- **Demo:** a test stops a parent from the id of its child run and reads both runs `halted`.

### 7f: Resume and verify

- **Adds:** the callers of 7f in [Resolver callers](#slice-7-reuse), the resume rule (a `uses` stage before the start is kept with its `child_run`, and one from the start on
  starts a child run from its first stage), the engine refusal that a child run is not resumed, and the verify rule.
- **Needs:** 7e8, 7d2.
- **Tests:** a resume that keeps a `uses` stage and one that runs it again, with the old child run untouched; a resume
  of a child run's id refused with the reason `child_run`; `flow verify` of the parent runs its own checks only, and
  of a child run's id runs the used workflow's checks; `flow verify` of a parent whose used workflow was edited, which
  asks the trust question again, and of one whose used workflow is broken, which exits 65; `flow verify` of a child run's id that asks the trust question for its own file, and checks the
  record of its `scope` and name when a project file and a user file share that name.
  A resume that keeps a `uses` stage that waited, which gets no `wait_ends_at` and no `waiting` event. A resume
  through `resume_run`, its trust question and its check of an edited or broken used workflow, are 7h3's.
- **Demo:** a test resumes a halted parent and sees the child start from its first stage.

### 7e9: `flow run` of a workflow that uses another

- **Adds:** the console names `<stage>/<child stage>`, the terminal prompt of a child's gate, the lift of 7a's refusal
  on `flow run`, with the exit 64 for a reached gate and no terminal, and the matching lines of `cli/README.md` and
  `workflow-engine/README.md`; and, as a guard in `workflow-engine/adapters/src/canvas/api.rs`, the refusals of
  [Run guards](#slice-7-reuse) that name 7e9, with their cases in `workflow-engine/adapters/tests/canvas/resume.rs`,
  `gates.rs`, `typed_input.rs` and `stop.rs`.
- **Needs:** 7e8, 7f, 7d2.
- **Tests:** functional: the console names, a grandchild's as `a/b/c`; a gate in a child answered at the terminal prompt of `flow run`, which names
  it `<stage>/<child stage>`, and the child going on; a run whose child halts, which exits 1; a `flow run` with no terminal and gates in two children, which
  exits 64 with the path of the first in a depth-first walk; a parent gate after a `uses` stage whose child holds a
  gate, where the message names `<stage>/<gate>` of the child; and on the fake harness the same file runs with no exit 64;
  the same file untrusted, with no terminal, which exits 77 and not 64; and the refusals of
  [Run guards](#slice-7-reuse) that name 7e9, on the real server, in `resume.rs`, `gates.rs`, `typed_input.rs` and `stop.rs`.
- **Demo:** in a build with `preview-slice-7`, `flow run ship-feature` runs the used workflow.

### 7g: The contract for the stage kind

- **Adds:**
  - **Contract rows.** The next contract minor version with the move of `stages[].uses` from the reserved-keys table to
    a key-table row of slice 7, with reserved row 7 dropped; the `Stage` properties `uses` and `with` with the
    `kind: uses` branch of `Stage` and its amended description; the `StageFields` description of which kinds a server
    sends; and the stage kind `uses` and its `stage_fields` entry, in the schema and in the `getWorkflow` example. The
    entry has `name`, `uses` of type `name`, required, with the pattern of the spec and `max_length` 72, and
    `outcome`, with `with` left to the `used` view, sent only when the build reads slice 7.
  - **Stub filter.** 7g adds `servedFields` to `workflow-canvas/stub-api/test-support/harness.ts`, which keeps only the kinds that the
    server under test serves at its build: on the stub `stageFieldsOf(STUB_BUILD)`, and on the real server the kinds
    without `uses` until 7h with `preview-slice-7`, and until 7k without it. `stub-api/http/workflow.test.ts` uses it at its lines that compare with `STAGE_FIELDS` and
    with the example, `stub-api/http/gates.test.ts` at its build 5 case, and `stub-api/http/ui-wire.test.ts` where it
    compares a served `GET /api/workflow` with `STAGE_FIELDS`. 7k removes it.
  - **Engine filter.** `contract_stage_fields` in `workflow-engine/adapters/tests/canvas/workflow.rs` drops the `uses`
    kind until 7h with `preview-slice-7`, and until 7k without it.
  - **Stub entry.** 7g adds the `uses` entry to `STAGE_FIELDS` and the optional `uses` key to `StageFields`, because
    `workflow-canvas/stub-api/core/contract-drift.test.ts` compares `STAGE_FIELDS` itself with the example.
    `stageFieldsOf` in `stub-api/core/fields.ts` leaves both out at every build until 7g4 serves them at build 7, and
    `workflow-canvas/test-support/field-rules-contract.test.ts` and
    `workflow-canvas/test-support/workflow-extras-contract.test.ts` read `uses` as a kind the page does not draw before
    7i2.
  - **Moved case.** The case of `workflow-canvas/src/api/workflow-extras.test.ts` that uses `uses` as an unknown kind
    moves to `run`.
- **Needs:** 7b3, 7b2.
- **Tests:** the test files that Adds names (`contract-drift.test.ts`, `field-rules-contract.test.ts`, `gates.test.ts`, `harness.ts`, `ui-wire.test.ts`, `workflow-extras-contract.test.ts`, `workflow-extras.test.ts`, `workflow.rs` and `workflow.test.ts`); `npm run api:lint`, the `openapi.test.ts` cases for `StageKind` with `uses`, for the version paragraph and
  `info.version`, for a key listed once and for the amended `StageFields` description, the stub's `workflow.test.ts`,
  `gates.test.ts` and `ui-wire.test.ts` and the engine's `workflow.rs` with the filter above, the drift test, and schema cases for
  each field above, `stages[].uses` as a key-table row and no reserved row 7, and a `uses` stage that also carries
  `agent`, which the `kind: uses` branch refuses.
- **Demo:** the contract validates a `uses` stage and refuses one that also carries `agent`.

### 7g2: The contract for reuse documents

- **Adds:** in the contract minor version that 7g opens, with no release tagged between them (if a release is tagged in between, 7g2
  opens the next minor version instead): `scope` on a workflow
  document, the `used` map beside the view, as [Reuse canvas](workflows-spec.md#reuse-canvas) defines it, the place of a text that `checkWorkflow` checks, the Trust passage and
  the `trusted` description. The `used` view is
  `{ name, scope, outcome, stage_count, params, asks_input, asks_review }`, with `params` leaving out `goal` and
  `scope` a `UsedScope` (`project`, `user` or `shipped`) of its own.
  No example of `POST /api/validate` or `GET /api/workflow` gains a `uses` stage or a `used` map here, because
  `stub-api/http/validate.test.ts` and `stub-api/http/workflow.test.ts` answer each example on the stub and on the
  real server; 7h adds those examples, once both servers serve them.
- **Needs:** 7g.
- **Tests:** `npm run api:lint`, `openapi.test.ts` cases for the Trust passage, the `trusted` description and the
  `checkWorkflow` place passage, and schema cases for `scope`, each field of the `used` map and a `null` entry, a `UsedScope` of `shipped` among them.
- **Demo:** the contract validates a workflow document with a `uses` stage, its `used` map and its `scope`.

### 7g3: The contract for child runs

- **Adds:** the next contract minor version with the run passages listed in the spec's Reuse canvas section: `parent`,
  `child_run`, `CHILD_FAILED`, the `child_run` reason of `cannot_resume`, the 404 `no_output` of a `uses` stage, and
  the actions by a child run's id, `listRuns` without child runs, `GET /api/runs/{id}/workflow` of a child run, and the
  run and action passages that the spec lists to amend. `CHILD_FAILED` joins `STAGE_REASONS`, which the drift test
  compares with the contract, and the `REASONS` list of `workflow-canvas/api/openapi.test.ts`, which pins the
  `StageReason` enum and a description of each reason.
  `workflow-canvas/stub-api/test-support/real-server-skips.ts` gains an entry for `/^a run blocked for CHILD_FAILED > /`, which stays, as the `STOPPED` entry does,
  because a fake reply cannot end a child run on the real server; 7j2 covers `CHILD_FAILED` there.
- **Needs:** 7g2, 7c.
- **Tests:** `npm run api:lint`, the `openapi.test.ts` cases for the version paragraph and `info.version`, the drift
  test with the
  `STAGE_REASONS` cases (`it.each` in `stub-api/core/runs.test.ts`, `describe.each` in `stub-api/http/run.test.ts`) passing with
  `CHILD_FAILED`, and schema cases for each field and code above, a waiting `uses` stage with no `instruction`, and an
  `openapi.test.ts` case for the paragraph that names `CHILD_FAILED` as a reason an older program does not know, as
  1.17.13 does for `STOPPED`.
- **Demo:** the contract validates a fixture run with a `child_run` and a fixture child run.

### 7g4: The stub serves reuse workflow documents

- **Adds:** in the stub, the lifts of [Run guards](#slice-7-reuse) that name 7g4, the `uses` entry that 7g puts in `STAGE_FIELDS`, which `stageFieldsOf` serves from here at
  `STUB_BUILD` 7, the place rule of `checkWorkflow` (the root's place, a project file for a root with no file), the callers of 7g4 in
  [Resolver callers](#slice-7-reuse), `scope` on a workflow
  document, and the `used` map on the answers of `getWorkflow`, `openWorkflow` and `createWorkflow`, with `trusted` reading the
  hash of the reach. It widens `servedFields` to `scope` for the shared tests. Its real-server skips are entries of `workflow-canvas/stub-api/test-support/real-server-skips.ts`.
- **Needs:** 7g2, 7b3.
- **Tests:** the stub suite, with one case for each: the lifts of [Run guards](#slice-7-reuse) that name 7g4, the view of a
  `uses` stage as the contract's `kind: uses` branch gives it, each place rule of `checkWorkflow` on the stub's `checkText` function (the route test is 7g7's, since Run guards refuses the route
  until then), `scope` on a project root, a
  user root and a root with no file, a `used` view with each field, its `params` in the order of the used workflow's file, and the entries of `uses: a/b` and of a
  stage with a `USES_` code, as the [`used` map](workflows-spec.md#reuse-canvas) gives them, and `trusted` false for a
  trusted root whose used workflow was edited. The cases for the real server are skipped against it, each skip naming 7h.
- **Demo:** `curl` on the stub answers a workflow document with a `uses` stage, its `used` map and its `scope`.

### 7g5: The stub reads child runs

- **Adds:** in the stub, `parent` and `child_run` on fixture runs read through `getRun` and `getRunEvents`, a `listRuns`
  that leaves out child runs, the 404 `no_output` of a `uses` stage, and `getRunWorkflow` of a fixture child run (its
  kept copy, `changed` against its own hash, by its `scope` and name), and the refusals of
  [Run guards](#slice-7-reuse) that name 7g5. Its real-server skips are entries of `workflow-canvas/stub-api/test-support/real-server-skips.ts`.
- **Needs:** 7g3, 7g4.
- **Tests:** the stub suite, with one case for each: a fixture run whose `uses` stage has a `child_run` and the child run
  itself, a `listRuns` that leaves out a child run, the 404 `no_output`, `getRunWorkflow` of a child run, and the 422 `not_available` of each
  refusal of [Run guards](#slice-7-reuse) that names 7g5. The cases
  for the real server are skipped against it, each skip naming 7h2.
- **Demo:** `curl` on the stub answers a fixture run with a `child_run` and the child run itself.

### 7g6: The stub runs and acts on child runs

- **Adds:** the lifts of [Run guards](#slice-7-reuse) that name 7g6,
  the stub run model: a `resumeRun` of a halted parent that starts a child run from its first stage, a
  `uses` stage that starts a child run, a child that fails, which gives the `uses` stage `CHILD_FAILED` with its
  `detail`, a repeat that starts another, a child that waits, with the `wait_ends_at` of its gate on each `uses`
  stage on the way, `stopRun`, `answerStage` and `sendStageInput` that take a child run's id, the 409 `gate_unverified` and
  `answer_open` false of a waiting `uses` stage, and the `cannot_resume` reason `child_run` ahead of `not_halted`, with the trust check of `startRun` over the reach.
  Its real-server skips are entries of `workflow-canvas/stub-api/test-support/real-server-skips.ts`.
- **Needs:** 7g5.
- **Tests:** the stub suite, with a case for each lift of [Run guards](#slice-7-reuse) that names 7g6, and cases
  for a child that fails (`CHILD_FAILED` and its `detail` on the `uses` stage), a `startRun` of a trusted root whose
  used workflow was edited, which answers 409 `trust_required`, a waiting child whose gate's
  `wait_ends_at` is on the `uses` stage, a resume of a halted parent that starts a child run from its first stage, a run that starts a child run, a repeat that starts another child run, a
  waiting child answered by its id, typed input sent to a running child stage by its id, a stop by a child run's id and by a passed child's id (409 `not_running`), the 409 `gate_unverified` and `answer_open` false for a
  waiting `uses` stage, and the `child_run` reason of `cannot_resume` for a running child run's id, ahead of
  `not_halted`. The cases for the real server are skipped against it, each skip naming 7h3 for the start, resume,
  repeat and `child_run` cases and 7h4 for the rest, except the child-failure case, named under `a run blocked for CHILD_FAILED >`,
  which keeps the lasting skip of 7g3, as 7j2's Playwright cases cover `CHILD_FAILED` on the real server. The refusal cases of 7g5 become its lift cases.
- **Demo:** `curl` on the stub answers a gate of a child run by its id.

### 7g7: The `used` map in the check answer

- **Adds:** the `used` map in `workflow-engine/core/src/view.rs`, one entry for each `uses` stage, built from the
  reach of 7a8, in the check answer of the core, and with it in
  `flow check --json`, the stub's check answer in `workflow-canvas/stub-api/core/workflow-api.ts` (which serves there the map that 7g4
  builds for the workflow routes, and adds no stub rule), with the lifts of [Run guards](#slice-7-reuse) that name 7g7 and their route cases in
  `workflow-canvas/stub-api/http/validate.test.ts` and `workflow-canvas/stub-api/http/workflow.test.ts`, and the `.json` files of the folder cases of `corpus-uses`, which both
  loaders compare, so both corpus readers compare `used`, the stub's in `workflow-canvas/stub-api/core/corpus.test.ts`. 7g7 adds about 15 lines of
  `used` map to each folder case of Corpus cases. Its real-server skips are entries of `workflow-canvas/stub-api/test-support/real-server-skips.ts`.
- **Needs:** 7a8, 7g4.
- **Tests:** the test files that Adds names (`corpus.test.ts`, `real-server-skips.ts`, `validate.test.ts` and `workflow.test.ts`); the lifts of
  [Run guards](#slice-7-reuse) that name 7g7, on the stub, with each place rule of
  `checkWorkflow` through the route; and unit, on the core:
  - the cases of the [`used` map](workflows-spec.md#reuse-canvas): each field for a used workflow with a gate at
    depth 3; `params` in the order of the used workflow's file, with two params declared out of name order; a file
    with no `uses` stage, and a check that passes no resolver or the reads-nothing one; two `uses` stages of one name; a stage
    with no `name` or with `uses` and `agent`, the file's only `uses` stage, which gives an empty map; `uses: a/b`, and a stage with `USES_TARGET_MISSING`.
  - `flow check --json` of `ship-feature`, which carries the `used` map; the stub's `checkWorkflow` and `saveWorkflow`
    answers for a file with a `uses` stage, with the `used` map; the corpus suites of both loaders (the stub's in `corpus.test.ts`) with the
    `used` map in each folder case; and a file with no `uses` stage.
  - The stub cases for the real server are skipped against it, each skip naming 7h.
- **Demo:** `flow check --json ship-feature` prints the `used` entry of `review-code`.

### 7h: The real server's workflow routes

- **Adds:** the callers of 7h in [Resolver callers](#slice-7-reuse), `named_root` in
  `cli/konductor-rs/src/cli/flow/view.rs` among them, `scope` on a workflow document, the lifts of [Run guards](#slice-7-reuse) that name
  7h, the `used` view that 7g7
  builds, the `trusted` flag of `getWorkflow` reading the reach that 7d hashes, the `uses` entry of `stage_fields` served from `workflow-engine/core/src/view.rs` at build 7, with
  `contract_stage_fields` in `workflow-engine/adapters/tests/canvas/workflow.rs` keeping the `uses` kind of the contract
  example under `preview-slice-7`, `servedFields` in `workflow-canvas/stub-api/test-support/harness.ts` keeping the `uses` kind and `scope` for the real server under `preview-slice-7`, and the place of `checkWorkflow`, with the `used` map that 7g7 puts in the check
  answer.
  It adds the `POST /api/validate` and `GET /api/workflow` examples with a `uses` stage, its `used` map and `scope`, in the next patch
  version of the contract in `workflow-canvas/api/openapi.yaml`, with its `openapi.test.ts` cases for the version paragraph and `info.version`, which
  `validate.test.ts` and `workflow.test.ts` answer on
  both servers. It removes the entries of `workflow-canvas/stub-api/test-support/real-server-skips.ts` that its Tests lift.
- **Needs:** 7a6, 7d, 7g4, 7g7.
- **Tests:** the test files that Adds names (`harness.ts`, `openapi.test.ts`, `real-server-skips.ts`, `validate.test.ts`, `workflow.rs` and `workflow.test.ts`); the lifts of
  [Run guards](#slice-7-reuse) that name 7h; the `uses` entry of `stage_fields` served by the stub and the real server and equal to the contract
  example at build 7, and absent at the released build (5, or 6 once slice 6 has shipped); the workflow-route cases of
  7g4 and 7g7 against the real server, with their skips removed; the `used` entries of `uses: a/b` and of a stage
  with `USES_TARGET_INVALID`, as the [`used` map](workflows-spec.md#reuse-canvas) gives them, and one with each field for a used workflow that holds a gate at depth 3 (`asks_input` and `asks_review` true,
  `params` without `goal`); `scope` on a project root, a user root and a root with no file; `checkWorkflow` of an unsaved text, where a
  user-place root reaches user and shipped workflows and not a project one, a root with no file, checked as a project
  file, and a `name` that is not the root, which answers 403 `read_only_workflow` and checks nothing; `checkWorkflow` in a session with no project, where a `uses` value that names only a
  working-folder file is `USES_TARGET_MISSING`; the `used` entry of a file whose required child param has no source,
  beside its `INVALID_VALUE`; the `used` map on the answers of `openWorkflow`, `createWorkflow`, `checkWorkflow` and `saveWorkflow` for a file
  with a `uses` stage; and `trusted` false from `getWorkflow` of a
  trusted file whose used workflow was edited.
- **Demo:** `curl` to the server of `flow view` answers a workflow with a `uses` stage, its `used` view and its `scope`.

### 7h2: The real server reads child runs

- **Adds:** `parent` and `child_run` in `getRun` and `getRunEvents`, the 404 `no_output` for a `uses` stage, a
  `listRuns` that does not list a child run, and `GET /api/runs/{id}/workflow` of a child run. It removes the entries of
  `workflow-canvas/stub-api/test-support/real-server-skips.ts` that its Tests lift.
- **Needs:** 7e9, 7f, 7g5, 7h.
- **Tests:** the cases of 7g5 against the real server, with their skips removed; the 404 `no_output` of a `uses`
  stage; a `listRuns` that leaves out a child run; `getRun` of a child run after the parent ends, and of a `child_run`
  whose folder was discarded (404); `GET /api/runs/{child}/workflow` answering `changed` false, then true after the used
  workflow is edited.
- **Demo:** on a run that `flow run` started, `curl` to the server of `flow view` shows a `uses` stage, its `child_run`
  and the child run.

### 7h3: The real server starts and resumes reuse runs

- **Adds:** the callers of 7h3 in [Resolver callers](#slice-7-reuse), so the check of `startRun` and `resumeRun` and their trust state read the reach,
  and `resume_run` reads and checks the used workflows again,
  the lifts of [Run guards](#slice-7-reuse) that name 7h3, and the 409 `cannot_resume` reason
  `child_run`. It removes the entries of `workflow-canvas/stub-api/test-support/real-server-skips.ts` that its Tests lift.
- **Needs:** 7h2, 7g6.
- **Tests:** the shared stub suite against the real server, with the 7g6 skips that name 7h3 removed, the lifts
  of [Run guards](#slice-7-reuse) that name 7h3 among them; a resume by a child run's id (409 `cannot_resume`), and an unknown id (404, not `child_run`); a used
  workflow broken between run and resume, where `resumeRun` answers 422 `invalid_workflow` with its diagnostic;
  `startRun` of a trusted project workflow whose used workflow was edited, which answers 409 `trust_required`, and `resumeRun` of a halted
  parent of one, which answers the same; `startRun` of a file whose used workflow is broken, which answers 422
  `invalid_workflow` with `USES_TARGET_INVALID`; `resumeRun` of a halted parent, which starts a child run from its first
  stage, reads the used workflow again and is not `workflow_changed` after an edit to it that `flow trust` records.
- **Demo:** `curl` starts a run of `ship-feature` on the server of `flow view`.

### 7h4: The real server acts on child runs

- **Adds:** a child run counted as started by the server that started the run at the top, the lifts of
  [Run guards](#slice-7-reuse) that name 7h4, `stopRun`, `answerStage` and `sendStageInput` by a child run's id, and the 409 `gate_unverified` and `answer_open` false of a waiting `uses` stage. It removes the entries of
  `workflow-canvas/stub-api/test-support/real-server-skips.ts` that its Tests lift.
- **Needs:** 7g6, 7h3.
- **Tests:** the cases of 7g6 against the real server, with their skips removed, the lifts of
  [Run guards](#slice-7-reuse) that name 7h4 among them; a child run that waits and is answered
  by its id; typed input sent to a child stage by its id; `answerStage` on a waiting `uses` stage (409
  `gate_unverified`); `getRun` of a parent while a child gate waits, where the `uses` stage and the run read `waiting`,
  `answer_open` is false and `wait_ends_at` is the gate's; a stop by a child run's id; an answer by a child run's id to
  a server that did not start the run at the top (403 `not_this_server`); a stop by the id of a passed child (409
  `not_running`).
- **Demo:** `curl` answers a gate of a child run by its id on a run served by `flow view`.

### 7i: The page reads reuse documents

- **Adds:** in `workflow-canvas/src/api/parse.ts`, a `uses` branch of `parseStage` that reads a stage with `kind`
  `uses`, its `uses` and `with` and no `agent`, as the spec says a client reads `kind` first; the `uses` entry in
  `parseStageFields`; the `used` map in `parseWorkflowDocument`, `parseSaveResult` and `parseCheckResult`; and `scope`
  in `parseWorkflowDocument`.
- **Needs:** 7g2.
- **Tests:** `workflow-canvas/src/api/parse.test.ts` cases for a `uses` stage with no `agent` and its `with`, for the
  `uses` entry of `stage_fields`, for a `used` entry with each field and a `null` one in each of the three answers,
  and for `scope`. The page draws nothing of these until 7i2, so 7i has no Playwright case.
- **Demo:** a unit test reads a `uses` stage and its `used` entry from a fixture in
  `workflow-canvas/src/test-support/fixtures.ts`.

### 7i2: The Workflow stage and its picker

- **Adds:** the Workflow stage kind, the picker of reachable workflows, the clearing of keys on a kind change, and a
  graph node for the stage that names the used workflow, as the spec's graph bullet of
  [Reuse canvas](workflows-spec.md#reuse-canvas) says, which 7i4 gives its mark, outcome and stage count; the picker's outcome, stage count and params of the
  picked workflow are 7i3's. The
  Designer keeps every other byte of the file when it writes the keys and writes no key for a control the user leaves
  alone. The canvas cases that use `uses` as an unknown kind move to `run` (`DesignView.test.tsx`,
  `edit-reducer.test.ts` and `build-graph.test.ts`). `workflow-canvas/src/designer-view/ComponentsTray.test.tsx` gains
  the Workflow kind in the tray, and `workflow-canvas/test-support/field-rules-contract.test.ts` and
  `workflow-canvas/test-support/workflow-extras-contract.test.ts` read `uses` as a kind the page draws.
- **Needs:** 7g, 7h, 7i.
- **Tests:** the test files that Adds names (`ComponentsTray.test.tsx`, `DesignView.test.tsx`, `build-graph.test.ts`, `edit-reducer.test.ts`, `field-rules-contract.test.ts` and `workflow-extras-contract.test.ts`); Playwright: a Workflow stage with the outputs, `done_when` and loop controls of an Agent stage; a change from Agent to
  Workflow that keeps `outputs`, `done_when` and the loop keys; a change from Workflow to Human review that clears
  `outputs` and `done_when` and keeps `on_fail` and `max_iterations`, and one to Human input that clears the loop keys
  too; add a Workflow stage, pick a workflow and read the saved file; pick a Library entry and read
  `uses: library/<name>` in the saved file; change the kind and see the keys clear, and answer no to the question and
  see the keys kept; a picker that leaves out the root itself for a project root, and project entries and the root
  itself for a root in the user place, a user workflow that a project file of the same name hides, which it does not
  offer there, and a planned Library row that it does not offer; the graph node, which names the used workflow. Real
  screenshots of the Designer, light and dark, go in the pull request.
- **Demo:** you can add a Workflow stage in the canvas and read the YAML it writes.

### 7i3: The `with` rows

- **Adds:** one `with` row for each param of the used workflow, read from the stage's `used` entry, the pass-through
  note, and the outcome, `<n> stages` and param rows of the picked workflow in the picker.
- **Needs:** 7i2.
- **Tests:** Playwright: fill and clear a `with` row and read the saved file; the pass-through note; the outcome,
  `<n> stages` and param rows of the picked workflow in the picker; no row for `goal`; a required child param with no source, whose
  row shows while the file reports it. Real screenshots of the rows, light and dark, go in the pull request.
- **Demo:** you can fill a `with` row in the canvas and read the YAML it writes.

### 7i4: Loop choices, the graph node and Open

- **Adds:** the `on_fail` choices that skip a body with a Workflow stage that reaches a `human_input` stage, read from
  `asks_input`, `on_exhausted` with `halt` alone for one that reaches a `human_review` stage, read from `asks_review`,
  the mark, the outcome and the stage count on the graph node, and the Open action.
- **Needs:** 7i3, 7i2.
- **Tests:** Playwright: an `on_fail` choice that skips a body holding a Workflow stage that reaches a `human_input`
  stage; `halt` alone for `on_exhausted` on a Workflow stage that reaches a `human_review` stage; the `<n> stages` of the
  node; a pick of a workflow with `asks_input` for a stage in a body and for a tail, which shows the line for
  Human input beside its diagnostic; a pick of one with `asks_review` for a stage with `on_exhausted: continue`, which asks and sets `halt`; open a Library entry, a project workflow and a user workflow from the node, and a user-place node whose name a project workflow also has, with Open off; a node whose stage has its own
  `outcome`, which shows it, and one with none, which shows the used workflow's. Real screenshots of the node, light and dark, go in the
  pull request.
- **Demo:** you can draw a loop over a Workflow stage and open the used workflow from its node.

### 7j: The child-run link

- **Adds:** the page's run read of `parent` and `child_run` in `workflow-canvas/src/next-ui/next-http.ts`, and the row of a
  waiting `uses` stage (with `answer_open` false, its `wait_ends_at` and no `instruction`) in
  `workflow-canvas/src/execution/core/gate-rules.ts`, the link from a `uses`
  stage to its child run, the line on a child run that names its parent with a way
  back, the `waiting` text that sends a person to the child run, no Resume on a child run's view, and the end to end
  cases on the real server. Those run on the fixture `workflow-canvas/e2e/real/reuse.yml` and the workflow it uses,
  which 7j adds, whose agent stages declare no outputs and whose child holds a `human_review`, so a rejection in the
  canvas gives `CHILD_FAILED` and a repeat. They are copied and trusted as `e2e/real/gates.yml` is, behind a
  `flow check` probe in `workflow-canvas/scripts/real-server.sh`, with a `WC_REQUIRE_REUSE=1` guard there that
  `workflow-canvas/scripts/e2e-real.sh` calls as it calls `require_gates`; the job of
  `.github/workflows/workflow-canvas-real-server.yml` sets it, so a binary that does not take the file fails the job.
- **Needs:** 7g, 7h4, 7i2.
- **Tests:** Playwright against the real server and the stand-in `kiro-cli`: run `e2e/real/reuse.yml` and follow the
  link to the child run and back; a child that waits for an answer, whose waiting `uses` stage shows that the answer is asked at the child run
  and a link that opens it, answered in the child run; a halted child run,
  whose view offers no Resume; stop from the child run. The fake harness cannot make a reserve fail, so two cases are
  served from `workflow-canvas/e2e/support/run-routes.ts` fixtures: a child run that could not be started, which
  shows `Child <name> could not be started: <cause>.` and no link to a child run, and a failed reserve on a second
  pass, which labels the link as the last child run that started. Real screenshots of the Execution tab, light and
  dark, go in the pull request. `workflow-canvas/test-support/real-server-script.test.ts` gets cases for the copy of
  `e2e/real/reuse.yml` and its child and for the `WC_REQUIRE_REUSE` guard failing with its message, as it has for
  `require_gates`.
- **Demo:** the example file runs from the canvas, and a person opens the child run.

### 7j2: What a `uses` stage says when it ends

- **Adds:** one plain sentence and the `detail` for `CHILD_FAILED`, and the `detail` in place of the agent sentence for any other
  reason, or one plain sentence when there is no `detail`.
- **Needs:** 7j.
- **Tests:** Playwright against the real server and the stand-in `kiro-cli`, on `e2e/real/reuse.yml`: a child that
  fails and the parent's repeat; a `uses` tail exhausted at its last pass, which shows `LOOP_EXHAUSTED` with the
  `detail` `Last pass ended with CHILD_FAILED.` and no `CHILD_FAILED` sentence. The stand-in cannot fail a session and
  the server under test is the owner, so three cases are served from `workflow-canvas/e2e/support/run-routes.ts`
  fixtures, as 7j does: a `uses` stage with no loop blocked with `CHILD_FAILED`, which shows its sentence and its
  `detail`; a `uses` stage blocked with `SESSION_FAILED` from its child, which shows the `detail` and no `CHILD_FAILED`
  sentence; and a `uses` stage settled by the dead-owner sweep, which has no `detail` and shows the plain sentence.
  Real screenshots, light and dark, go in the pull request.
- **Demo:** a person reads why a `uses` stage stopped the run.

### 7k: The release build

- **Adds:**
  - **Build slice.** `BUILD_SLICE` moves to 7 in the engine and the stub, with the skipped slices that the build needs
    at that point (3b, and 6 when slice 6 has not shipped). `workflow-engine/core/tests/keys.rs` and
    `workflow-canvas/stub-api/core/keys.test.ts` assert slice 7 and that skip list with no feature or setting, and drop
    the variants that 7a and 7b added. 7k edits the spec's Stage kind bullet to name `uses` among the kinds this release knows. Row 7 of the spec's Reserved keys table stays, as rows 4 and 5 do.
  - **Resolver.** `check_text` needs a resolver in every Rust caller; who passes which one is in
    [Resolver callers](#slice-7-reuse).
  - **Preview removed.** The `preview-slice-7` feature, the stub setting, the CI steps that use them,
    `servedFields` and its call sites in `stub-api/http/workflow.test.ts`, `stub-api/http/gates.test.ts` and
    `stub-api/http/ui-wire.test.ts`, and the feature and setting gates of the `corpus-uses` readers go, the two
    whole-document expectations of `stub-api/http/workflow.test.ts` carry `scope`, and
    `contract_stage_fields` in `workflow-engine/adapters/tests/canvas/workflow.rs` drops its `uses` filter. The `BUILD_SLICE` paragraph of
    `workflow-engine/README.md` is updated, and the `STUB_BUILD=7` paragraph and the `preview-slice-7` line leave
    `workflow-canvas/README.md`.
  - **Contract.** The next contract patch version, with a paragraph that says it changes descriptions only and that the
    server of this version reads the reuse keys of slice 7, and its `openapi.test.ts` cases for the paragraph and
    `info.version`. The contract sentence on the slices a version reads names slice 7, with its `openapi.test.ts` case.
    7k adds `a_release_build_reads_the_uses_keys` to `cli/konductor-rs/tests/flow_e2e.rs`, where the release binary
    checks a file with a `uses` stage clean, as slices 4 and 5 added theirs.
  - **CHANGELOG.** A line under `### Added` in `[Unreleased]` of `CHANGELOG.md` that says reuse is supported, and the
    design-docs line removed if it is under `[Unreleased]`, and its `### Changed` heading with it when no other
    line is under that heading.
- **Library rows:** the planned rows in `workflow-engine/adapters/src/shipped.rs`, `workflow-canvas/api/library.json` and
  the stub's `library.ts` are re-checked. The `waits` text of a row keeps only the capabilities the build lacks, such as the
  conditions and per-item stages of slice 12. A row turns ready only when its text checks clean. No shipped text holds a `uses` stage in slice 7, so the
  Library table never checks one row against another; a shipped text that uses another waits for slice 11b.
- **Needs:** 7e9, 7i4, 7j2, 7i3.
- **Checks:** the one-slice-per-key test and `a_release_build_reads_the_uses_keys` in `flow_e2e.rs` pass. A run by
  hand on each real harness runs a used workflow.
- **Demo:** you can run one workflow from a stage of another.

### 7k2: The release guides

- **Adds:** the user guide takes reuse out of "Not in this build" and has a section and an example pair
  (`workflow-engine/examples/hello-reuse.yml` and `hello-review.yml`) with its fake script `hello-reuse.fake.json`, a test in `cli/konductor-rs/tests/flow_run_e2e.rs` that runs
  `hello-reuse` on that script, as the loop and gate examples have, in the Markdown guide
  and in `tools/build-user-guide/html_workflow_edits.py`, and `docs/guides/your-first-workflow.md` (the slice list and
  the reuse line). It updates the `flow` overview of `cli/README.md` to name reuse, beside the command lines that 7e8
  and 7e9 add, and adds the sections Add a Workflow stage and Follow a child run to
  `docs/user-guide/workflows/use-the-canvas.md` with their screenshots. Do not tag a release between the merge of 7k and the merge of 7k2, so the tagged
  release that holds 7k holds it too.
- **Needs:** 7k.
- **Checks:** the user guide builds, and the `flow_run_e2e.rs` test runs the example pair on the fake harness with its
  fake script.
- **Demo:** a person reads how to run one workflow from a stage of another, and runs the example.

## Slice 11a: SOP library, first port

- **Why now:** it is the first release's proof that the format can carry a real procedure.
- **YAML keys:** none new. It uses `params` (`diff_input` or `pr_url`, one of the two, and `output_file` with default
  `adversarial-review-report.md`, all strings), sequential agent stages, `outputs` and checks.
- **Canvas:** the Library lists the port, previews it read only and copies it into the project once the build reads
  its keys ([1i](#1i-create-library-and-the-shipped-review-workflow-on-the-real-server)). The canvas never opens
  `library/<name>` as its root.
- **API rows:** none new. The three Library operations are served in 1i.
- **Engine:** shipped workflows built into the binary and named `library/<name>` (D6), with lookup that reaches them.
  From here `flow check`, `flow show`, `flow run`, `flow trust` and `flow trust --revoke` of `library/<name>` find the
  port instead of exiting 64, and a shipped run records the stem as its `workflow` and `shipped` as its `scope`. The
  port is `library/k-adversarial-pull-request-review`, named by the [rule for SOP
  ports](workflows-spec.md#where-workflows-live). The port's stages follow the SOP's steps (ingest, review passes in
  sequence, reuse, validate, filter, verdict). Parallel review passes wait for slice 6. The review stages must write
  their findings to files (D21), so they use write-capable agents. `k-researcher` is the only shipped agent with no
  shell or file-write tool on either harness, and so it cannot serve them. The port is a shipped workflow, and it has no
  `run` check, so it needs no confirmation in a repo without tool configuration files, and on Claude its agents' `tools`
  (including `Bash`, `Write` and `WebFetch`) run without asking. From here `flow view library/<name>` exits 64 with the
  message that a built-in workflow cannot be the root of a canvas session and can be copied from the Library page
  ([commands](workflows-spec.md#commands-and-exit-codes)).
- **Tests:** unit: a parity test that each SOP step maps to a stage or is listed as left out, golden files for the
  stages' prompts. Functional: the port on the fake harness end to end, and `flow view library/<name>` exits 64 and
  starts no server. Playwright: none. By hand: one run on each runner harness.
- **Demo:** you can run the shipped review workflow (`library/k-adversarial-pull-request-review`) on a diff and get the
  report file.
- **Done so far:** the port is written, as `workflow-engine/library/k-adversarial-pull-request-review.yml`. Its
  stages are ingest, the three review passes in sequence, reuse, validate, filter and verdict, with the params,
  outputs and checks above. A param of the run is readable in every stage, so each stage that judges the change
  resolves the change itself, from `diff_input` or, when that is empty, from the file `ingest` fetched, and `ingest`
  writes only the shape of the change and the context around it; a hunk
  `ingest` would have dropped is reviewed anyway, and the checker holds a finding against the change rather than
  against an agent-written copy. The review needs one of `diff_input` or `pr_url`, and both are optional because the
  format cannot tie two params together, so `ingest` checks them: with neither, it writes none of its outputs and ends
  with a line that says which to give, and the run halts there. With only `pr_url`, `ingest` fetches the diff once with
  three read-only `gh` commands (`gh auth status`, `gh pr view` and `gh pr diff`) into `adversarial-review/pr.diff`, and
  every judging stage reads that file when `diff_input` is empty, so all of them judge the same bytes. `ingest` takes
  only a `https://github.com/<owner>/<repo>/pull/<number>` URL, with letters, digits, `.`, `-` and `_` in the owner and
  repository, and quotes it in every `gh` command; that check is an instruction in the stage prompt, not code. When
  both are given, `diff_input` is the change and `pr_url` is context only. The three lenses run in sequence until the format can say "at the same time", so
  each is told to read no other pass's findings file, which is the independence the SOP gets from parallelism. The
  checker's rejection log has a declared output of its own, because the verdict counts severities from the kept
  findings and a rejected finding beside them would be counted as one that survived.
  Which lenses ran travels from the reuse pass to the verdict on one `Passes run:` line, since a lens that found
  nothing and a lens that never ran are different things and only the first may be approved. Each pass writes its
  findings file whatever happens, with its own status on the first line, so a lens that could not complete leaves
  the declared output its stage is judged by instead of blocking the stage and halting the run before the verdict
  can cap it; the reuse pass reads those status lines to build the `Passes run:` line. A session that dies without
  writing anything still blocks its stage, which is what the re-spawn of the SOP needs the retry and
  continue-after-block semantics of a later slice for. The verdict always
  writes the report to its declared output, which is the file the check names, and copies it to `output_file` when
  that names another path, so the check holds for any value of it. Each review stage loads the skill the SOP gives it, named in its prompt because the
  format has no key for a skill, and the checker runs `adversarial-code-review` in Validator Mode; the skill, not
  the prompt, is the authority on what a pass looks for. No stage declares `outcome` (a slice 1 key), so the port does
  without it. The canvas stub serves the port's text for the Library's ready entry, which is how it is exercised today,
  and a test holds the embedded copy byte-identical to the file. `core/tests/library_review_port.rs` holds every SOP
  step to a stage or to a written reason for leaving it out, holds each review stage to its skill, holds every stage
  that judges the change to resolving the run's input and reading ingest's files, holds the lenses apart, holds the
  rejection log out of the file the verdict counts from, holds the report to the labels the SOP's template pins, holds
  every stage to one sentence marking everything it reads as content under review, and holds each stage prompt to a
  golden file. The goldens pin the wording, so no test re-asserts a sentence of a prompt. It touches no engine source.
  Moved to 1i: the file is built into the binary under `library/<name>` and the lookup reaches it. Left for the engine:
  raise `BUILD_SLICE` past 3a so the file's `params.<name>`, `stages[].outputs` and `stages[].done_when` are honored
  rather than reported as `NOT_SUPPORTED_BY_THIS_BUILD`, and run it on the fake and the real harnesses, including a run
  where one lens reports that it could not complete and the report comes out incomplete, and one where a lens's session
  dies, which needs the retry and continue-after-block semantics of a later slice. The golden files then gain the `Files
  this stage must write:` line of slice 2 and are regenerated.

## Slice 11b: later SOP ports

- **Why now:** the first port proved the format carries a procedure. The rest of the ports are what make the Library
  worth opening, and each one is written and tested on its own. Each is served by the stub and built into the
  engine's binary, and checks clean at `BUILD_SLICE` 3a.
- **YAML keys:** none new. Each port uses the keys 11a used.
- **Done so far:** `library/k-comprehensive-search` and `library/k-context-gathering` are written, as
  `workflow-engine/library/k-comprehensive-search.yml` (4 stages) and `workflow-engine/library/k-context-gathering.yml`
  (4 stages). Both SOPs give a stage to `k-researcher`, which cannot leave a file behind on either harness (D21), so the
  documentation search and the pattern gathering run on `k-developer` instead. Both ports give the open web up for that
  move, on every harness: the documentation search and the gathering stage read the AWS documentation only, through
  `aws___search_documentation` and `aws___read_documentation`, with no general web search and no general web fetch. On
  `k-researcher` that reading sat behind an agent with no shell and no file write; `k-developer` has both, and on Claude
  every tool in its list runs without asking, so a fetched page would be untrusted text reaching a session that can run
  commands. A stage cannot yet run with fewer tools than its agent, which is the narrowing this would otherwise use
  (issue #542), so the prompt is the only guard and the [threats table](workflows.md#threats) carries a row for it. Both
  ports say all of this in their headers, the open web comes back once #542 lands, and each stage reports a topic the
  AWS documentation does not cover rather than an empty search. Both SOPs also run their searches at the same time,
  which waits for slice 6; the parallelism is lost and the context isolation is not, because a reference renders an
  output's path rather than its content, so the raw match output stays in a file and only the synthesis reads it. That
  is also what the SOPs' own "write a handoff file over about 100 lines" rule asks for, so neither port needs one.
  `k-comprehensive-search` cannot turn a stage off for a `search_scope` of `codebase` or `documentation`, because
  conditions are slice 12, so both searches run every time and each reads the scope itself and opens its findings file
  with a `Search status:` line: not asked for, could not complete, outside the AWS documentation, or searched. An empty
  file tells those apart from none of them, and the synthesis reads which answer it was off that line. The SOP's summary
  template heads its two source sections by agent, and the port heads them by search instead, because a heading naming
  `k-researcher` would say a run did something it did not.
  `k-context-gathering` leaves out Step 5, "Proceed to Implementation", and with it the implementation plan and the
  success criteria that step makes; the run ends at the analysis summary, which carries the complexity stage's
  `Recommendation:` line word for word. Step 2's "MUST NOT proceed to synthesis without answering all questions" is a
  check: the questions stage writes a one-line status file that a `run` check reads, so an unanswered question halts
  the run before the synthesis.
  Step 3's escalation is a recommendation the SOP asks to be written down, not a pause for a person, so no human gate is
  dropped. Gathering runs on `k-developer` and the three stages that judge what was gathered run on `k-architect`, which
  is the agent Step 3 escalates to. No stage of either port declares `outcome`, for the reason 11a gives.
  The canvas stub serves both ports' text for their Library rows, with a test holding each embedded copy
  byte-identical to its file, and the stub's Library advertises every ported SOP as a ready row and the recipes that
  are still waiting as planned rows, each planned row with one sentence saying what it waits for. `about-konductor` and
  `k-delegate` are not advertised: neither is a workflow.
  `core/tests/library_search_ports.rs` holds each SOP's steps to a stage, to a written reason, or to a listed
  relaxation its port's header has to carry, holds every stage to an agent that can write and to declaring and
  referencing its own outputs, holds each scoped search to reading the scope and writing its status line, holds both
  documentation stages to the AWS documentation and away from the open web, holds the context summary to carrying what
  the left-out step gated on, and holds each stage prompt to a golden file. Each port has a row in
  `adapters/src/shipped.rs`, so the engine builds its file into the binary and finds it as `library/<name>`, and it
  checks clean at 3a. Left for the engine: run them on the fake and the real harnesses.
  `library/k-pre-cr-critique` is written too, as `workflow-engine/library/k-pre-cr-critique.yml` (six stages: resolve,
  gather, critique, resolve-issues, finalize, present). Every stage runs on `k-developer`: the SOP is its own, and it
  asks for no independent checker, so the port does not split the personas the way the review port does. The SOP stops
  when nothing is in scope, and the gather stage's status line is read by a `run` check, so an empty scope halts the
  run there and writes no critique document. The port leaves out `mode: interactive` and declares
  no `mode` param: that path needs a human-input stage and per-stage conditions, and its SOP's own parameter section
  defaults away from it, so no gate is dropped. Its critique document's shape is the SOP's own, pinned line for line,
  and because `critique-NNN.md` is numbered at run time the `finalize` stage declares a fixed path for the check and
  writes the SOP's numbered file in `output_dir` as well. `core/tests/library_critique_port.rs` holds every SOP step to
  a stage, holds the port to its agent, holds the declared outputs and the references that read them, holds the scope
  line to reaching the last stage, holds every stage to the SOP's read-only rule, holds the critique document to the
  SOP's own template lines, and holds each stage prompt to a golden file. The canvas stub serves the port's text for one
  new ready Library row, with a test that holds the embedded copy byte-identical to its file, and it has a row in
  `adapters/src/shipped.rs`, so the engine builds the file into the binary and finds it as `library/<name>` and it
  checks clean at 3a. Left for the engine: run it on the fake and the real harnesses, including a critique run over 500
  lines.
  `k-code-cleanup` was ported alongside it and stays a planned Library row. It is the first port that would change
  source files, and the only thing limiting what it changes was its own prompts: shipped recipes run without a trust
  prompt, and the adversarial review's `gh` fetch of a pull request diff is a network call made under that rule, held
  only by the URL check in its prompt; on Claude every tool in `k-developer`'s list is pre-approved, and `intent.writes` is a later slice that takes
  fixed paths and so cannot name `{run.source_dir}`. The row waits on a way to hold a run to the files it may change
  (#543), and the port returns with it.
  The plan and verification ports are written too. `workflow-engine/library/k-plan.yml` runs six `k-tpm` stages,
  criteria, tasks, dependencies, assign, estimate and plan, one per step of `agent-sops/k-plan.sop.md` with nothing
  left out. The SOP names an agent for one step only, by delegating its agentic projection to `k-tpm`; delegation has
  no key and no stage spawns another, so the port resolves it by giving every stage to that agent. `k-tpm` has
  `fs_read` and `fs_write` and no shell on Kiro CLI, so the estimate stage carries both of the paths the SOP provides:
  the skill's bundled script where there is a shell, and the skill's documented method by hand where there is not,
  with the sentence that says the run was not script-verified. The assign stage offers the agents the SOP's own guide
  names and marks pre-planning analysis as the orchestrator's work, which no `stages[].agent` can name. The plan's six
  section headings are pinned, four of them the SOP's own, because the verification port reads the success criteria
  out of that file.
  `workflow-engine/library/k-verify.yml` runs six `k-developer` stages, pre-check, build, tests, lint, manual and
  evidence. Of Step 5, CDK verification, only the confirmed path is left out: `cdk synth`, `cdk ls` and `cdk diff`
  execute the CDK app and reach an AWS account, which the SOP will not allow without a confirmation the format cannot
  ask for, and the evidence stage records those three commands as not run, with the reason, which is what the SOP's own
  report shape asks for. The evidence stage carries the step's no-confirmation path, which runs no CDK command: validate
  an existing `cdk.out/` template, or read the stacks and the constructs where there is none, and flag any unexpected
  stack change, with one line in the final checklist covering both. The step's "only on a project that holds CDK
  infrastructure code" condition stays in prose, because no key decides whether a stage runs. It is the first port with
  `intent.accept[].run`: argv checks, each reading with `grep` a one-line status file that its stage declares as an
  output. The build, test and lint commands come from the project's own manifests and wrappers at run time, while an
  argv holds no reference and is fixed when the port is written, so the stage runs the command it detected and the check
  reads the line it wrote. Each of those stages keeps its log in a second output, so a failure quoted in a log cannot
  match the line a check tests. Each check greps a line the judged stage wrote about its own work, so the gates hold the
  status the stage reports for itself and nothing in the port builds, tests or lints anything. The SOP's Step 1 gate
  halts the run at the pre-check. Its Steps 2 to 4 gates are held by the evidence stage: a stage after a failed check
  runs nothing and writes `not run`, the evidence stage writes `Failures found` with the failing command, and its
  `done_when` then halts the run on the failed check, with the report on disk. A check in `intent.accept` has no
  freshness rule, and the runner's rule for an unchanged declared output is what stops a status line left by an earlier
  run from carrying a stage. The lint check passes on `lint: skipped` as well, because the SOP counts a project with no
  linter as skipped and not as failed. Step 6's manual verification has no gate between stages and no line the SOP
  fixes, so nothing machine-checks the observation and the evidence report carries it.
  `core/tests/library_plan_verify_ports.rs` holds every step of both SOPs to a stage or to a written reason, holds each
  port to the agent its SOP asks for, holds every stage to marking what it reads as content and to reading an earlier
  stage's declared output, reads each pinned report heading out of the SOP that writes it rather than copying it, holds
  every gate of the verification SOP to a check whose status file its own stage declares, and holds each stage prompt to
  a golden file. The canvas stub serves both ports' text for two more ready Library rows, each held byte-identical to
  its file by its own test, and each port has a row in `adapters/src/shipped.rs`, so the engine builds both files into
  the binary and finds each as `library/<name>` and it checks clean at 3a. Left for
  the engine: run the argv checks for real,
  which needs `grep` on the host's PATH, and run both ports on the fake and the real harnesses, including a verification
  run whose build fails and halts before the tests. The golden files then gain the `Files this stage must write:` line
  of slice 2 and are regenerated. The review-and-analysis ports are written too.
  `workflow-engine/library/k-code-review-workflow.yml` runs eight stages, discover, categorize, review-backend,
  review-frontend, review-infra, consolidate, critique and report. Step 6, the adversarial review, is left out: that
  step runs nothing itself, since it forbids running the adversarial SOP or spawning an agent for it, and its whole
  product is a note asking the orchestrator to run `k-adversarial-pull-request-review` next. The orchestrator is in no
  agent list a stage may name, and calling another workflow from a stage waits for slice 7, so the note has no recipient
  inside a run. The report stage writes it as a file the caller can act on, carrying the diff, the pull request url and
  the report path that step names as inputs, and keeps the SOP's own `Adversarial pass:` line for a pass that has not
  run, word for word, so a reader of the report is told the pass is outstanding. No human gate goes with it: Step 6 asks
  a coordinator to run a second procedure, not a person to decide anything. That step's one in-run decision survives,
  because skipping the pass for a frontend-only review is a value of `review_type`, which every stage can read, so the
  report stage picks between the two `Adversarial pass:` lines the SOP fixes for those cases. Step 3 runs a review skill
  per category and skips a category with no files; no key turns a stage off, so all three review stages run every time,
  each reading `review_type` and the category lists itself and opening its findings file with a `Review status:` line
  that tells reviewed, skipped for no files, skipped out of scope and could not complete apart. Which categories ran
  reaches the end on one `Categories reviewed:` line that `consolidate` writes and `critique` copies forward, because
  rejecting a category's findings is not the same as that category not being reviewed. A MISSING category on that line
  also makes the verdict `NEEDS FIXES` whatever the counts are, which is the port's one addition to the SOP's verdict
  rule and is recorded in the file's header, because a category that could not be reviewed leaves the finding set
  incomplete. The critique is the independent checker and runs on `k-architect`, with its rejection log in its own
  second output so a rejected finding cannot be counted with the kept ones; the report runs on `k-developer`, which Step
  6 names as the report's owner. Step 1's ask for a `base_branch` has nobody to ask here, so the discover stage takes
  the SOP's own unattended path and records which of the three sources the review worked from on a fixed `Diff source:`
  line the report reads. `workflow-engine/library/k-codebase-analysis.yml` runs ten `k-developer` stages, resolve, map,
  architecture, solid, patterns, dependencies, quality, security, debt and report, one per step with nothing left out.
  `focus_areas` is a string param: the resolve stage validates it and halts on an unknown area, each section it leaves
  out writes one `Section status: skipped` line, and the report omits those sections. The SOP has each section append to
  `output_file` as it goes, and nine stages cannot share one declared output, so each section writes its own file and
  the report stage assembles them under exactly the headings the SOP's own steps name, in its order; what that loses is
  the SOP's note that several runs accumulate in one `output_file`. Step 1's two stops are checks rather than sentences:
  the resolve stage writes two one-line status files, each also a declared output, and an `intent.accept[].run` check
  reads each with `grep`, so a path that does not exist or holds no source, or an unknown focus area, halts the run
  before the map stage scans nothing. The three Mermaid diagrams the SOP fixes, the module structure, the component
  graph and the integrations, live in their stages' prompts, because the format has no key for a diagram, and the report
  carries each block across unchanged. The SOP asks for no independent checker, so this port does not split the personas
  the way the review port does, and every stage says it runs none of the code it reads.
  `core/tests/library_analysis_ports.rs` holds every step of both SOPs to a stage or to a written reason, holds the
  review findings to a checker that wrote none of them, holds each review stage to its own skill and to reading the
  scope and writing its status line, holds the `Categories reviewed:` line to reaching the report, reads each pinned
  report heading and each pinned rating out of the SOP that writes it rather than copying it, holds the analysis
  refusal to a check whose status file its own stage declares, and holds each stage prompt to a golden file. The canvas
  stub serves both ports' text for two more ready Library rows, held byte-identical to their files by their own test,
  and the stub's ready rows are listed before its planned ones, each group by workflow name rather than by the title a
  card shows. Each port has a row in `adapters/src/shipped.rs`, so the engine builds both files into the binary and
  finds each as `library/<name>` and it checks clean at 3a. Left for the engine: the
  plan and verification ports' list without building the files in and reaching them from the lookup, for these two
  files, including a review run with no backend files and an analysis run against a path that holds no source.
  The coverage port is written too. `workflow-engine/library/k-test-coverage-review.yml` runs seven stages,
  discover, coverage, confirm, e2e-strategy, security-tests, report and present, one per step of
  `agent-sops/k-test-coverage-review.sop.md` with nothing left out. The SOP takes the answer to Step 3 as
  `scope_confirmed` or `scope_declined`; the port asks one required param, `e2e_planning`, so the Run button stays off
  until it has a value. It is read trimmed and in any case: `plan` is the SOP's `scope_confirmed` and plans end-to-end
  and security tests, and `skip` is its `scope_declined` and takes the SOP's declined path, where the planning stages
  write a not-planned status, the security findings read NOT EVALUATED, and the report still runs. Any other word is no
  answer: the discover stage writes `answer: invalid (<value>)` and the run halts there on its `answer-given` check,
  before the coverage analysis, and the confirm stage writes `scope: invalid` for it as a second guard. `dry_run` set
  to `true` halts the run at the confirm stage on a `run` check, and `e2e_planning` still has to be `plan` or `skip`.
  The run cannot tell who set the param, so it is the caller's claim, not a recorded human decision. Step 1's "MUST NOT proceed" is the port's other check, on the same
  pattern. Three stages name the skill their step delegates to, `test-coverage-analysis`, `e2e-test-strategy` and
  `security-test-generation`, and each is told to pass the paths the SOP hands it so that none searches its own defaults
  or stops for a path it already has. The security skill can write a task list and defer the real test content to a
  person; the SOP will not have that counted as a clean pass, so the stage writes its quality gate on one fixed
  `Security findings:` line that says NOT EVALUATED in that case and never zero, and the report and the presenting stage
  both read it as a critical gap. Step 7 produces no artifact of its own, since the report already carries the
  recommendation, so that stage declares no output, as the critique port's own presenting stage does. The discovery is a
  directory scan and goes to `k-developer`; everything after it goes to `k-quality-assurance`, whose own welcome list
  offers this procedure. `core/tests/library_coverage_port.rs` holds every step to a stage, holds the port to declaring
  no param it reads nothing with, holds both halts to a check whose status file its own stage declares, holds the
  authorisation to being read off the run rather than set by a stage, holds the unevaluated security pass to never
  reading as a clean one, reads each pinned report heading out of the SOP that writes it, and holds each stage
  prompt to a golden file. The canvas stub serves the port's text for one more ready Library row, held byte-identical
  to its file by its own test, and the port has a row in `adapters/src/shipped.rs`, so the engine builds the file into
  the binary and finds it as `library/<name>` and it checks clean at 3a. Left for the
  engine: the other ports' list without building the file in and reaching it from the lookup, for this file, including
  a run whose `e2e_planning` is `skip` and one whose security skill writes only a task list.
  The principal engineer design review port is written too. `workflow-engine/library/k-principal-engineer-design-review.yml`
  runs nine stages, load, quality-gate, principles, round-1 to round-5 and output, all on `k-architect`. Step 3's
  loop of at most five rounds is five round stages rather than one looping stage, because a stage may run for
  30 minutes and five rounds of review, corrections and a quality re-check can take longer. A round after the loop
  ends writes only `Round status: skipped (<why>)` and shows as passed, and a run that no check halts starts all nine
  sessions; the report counts rounds from those status lines. Round 1 copies `doc_input` to `pe-review/revised-doc.md`
  and every round reviews and corrects that copy, so the input document is never edited. Each round re-runs
  `design-quality-check` on the copy, and from round 2 on an architectural CRITICAL is checked before any
  correction: the round writes `Round status: escalated`, applies nothing, later rounds skip, and the report says
  FUNDAMENTAL REDESIGN REQUIRED. A missing document, a document or copy path under `pe-review/`, a document
  equal to the copy path, a quality score under 3 at Step 1 and a score under 3 after a round's corrections each halt
  the run on a `run` check, with no override.
  The review runs single-voice, which the SOP allows in place of the deliberation panel. `doc_input` is a path only.
  `core/tests/library_design_review_port.rs` holds every step to a stage, holds every halt and every round to a check
  whose status file its own stage declares, holds the input document to never being a stage's output, holds rounds 2
  to 5 to the skip and escalation lines, holds each pinned report line out of the SOP that writes it, and holds each
  stage prompt to a golden file.
- **The ports still to write:** none that slice 3a can express. Every other SOP waits on what its planned Library row
  names, such as a user-only start, browser stages that can write a file, human gates and revise loops, calls to
  other workflows, and, for `k-code-cleanup`, `k-e2e-test-generation` and `k-full-sdlc`, a way to hold a run to the
  files it may change.
- **Also in this slice:** the `fallback_sop` key, so a harness with no workflows falls back to the SOP.

## Slices not in the first release

Each stub gives Adds, Needs and Demo. A full section is written when the slice is scheduled.

- **3b, command stages and `intent.writes`.** Adds the stage kind `stages[].run` and the `intent.writes` list with a
  warning for stray changes. Needs 3a. This step adds the first warning code, so it also decides whether a run with a
  warning exits 0 or 6 (`cli/README.md` defines 6 as success with warnings). Re-check the Library's planned rows: one
  of them waits on a capability this slice adds. Demo: you can run a command as a stage and be warned when it changes
  other files.
- **4, loops.** Specified in [Slice 4: Loops](#slice-4-loops).
- **5, human gates.** Specified in [Slice 5: Human gates](#slice-5-human-gates).
- **6, parallel stages.** Adds `stages[].parallel`. Needs 1g. Demo: you can run the review passes at the same time.
  If it ships after 7a, its release step tests `parallel` on a `uses` stage (`INVALID_VALUE`, the row of slice 7's
  Corpus cases), and if it ships before, 7a tests it. If it ships while the steps of slice 7 before 7k are open, its
  release step changes the skip lists as [Slice 7: Reuse](#slice-7-reuse) says. If it ships after 7k, `BUILD_SLICE`
  is 7 by then, so its release step takes 6 out of the skipped slices in `keys.rs` and `keys.ts` and out of the
  assertions of `keys.rs` and `keys.test.ts`, in place of raising the build slice.
- **7, reuse.** Specified in [Slice 7: Reuse](#slice-7-reuse).
- **8, layers and patches.** Adds `renamed_from` and `required` and the patch layers. Needs 7k. Demo: you can change a
  shipped workflow without copying it.
- **9, canvas patch editing.** Needs 8. Demo: you can edit a shipped workflow in the canvas and save a patch. D12
  rejects edit operations and this slice plans them, so one of them changes first (see
  [open questions](#open-questions)).
- **10, customization in chat.** A skill that adapts a workflow. A workflow written by the chat is untrusted until the
  user confirms it. Needs 8. Demo: you can ask the agent to change a
  workflow and get a patch.
- **11b, later ports and `fallback_sop`.** Adds the remaining SOP ports and the `fallback_sop` key. Needs 11a and slices
  2 to 7k. Demo: you can run another SOP as a workflow, and fall back to the SOP on a harness with no workflows. The
  ports written so far are in [slice 11b](#slice-11b-later-sop-ports).
- **12, runner-only features.** Adds `runner_options`, conditions, per-item stages, a budget and worktrees.
  Needs 4f and 6. Re-check the Library's planned rows: one of them waits on a capability this slice adds. Demo: you can
  cap a run's cost and isolate a stage in a worktree.
- **13, planned keys.** Adds the [slice 13 keys](workflows-spec.md#planned-keys-slice-13). Needs 2. Demo: you can set a
  stage's `effort` and `model` tier.
- **14, exports.** Adds `flow build`, `targets`, the Kiro and Claude renderers, the final verify step, the feature
  matrix and its test, and the conformance check against both tools ([exports note](workflows-exports.md)). Needs 2 and
  3a. Demo: you can run `flow build hello-plan` and run the Kiro and Claude files natively. Cut into 14a Kiro, 14b
  Claude and 14c conformance.

## Definition of done

A step is done when all of these hold:

- At the release step of a slice, such as 4f, 5n or 7k, the build slice constant moves, or, when the build slice is past
  that slice (slice 6 after 7k), the slice leaves the skip list; at every step the one-slice-per-key test passes.
- Tests pass: unit, functional with the fake harness and, for a change to what the canvas page draws, Playwright.
- The canvas shows nothing the engine does not honor.
- The demo works with the fake harness, and once by hand on each real harness the step adds.
- Docs and an example file ship in the same change, except where [Rules for every slice](#rules-for-every-slice)
  names an exception (7k2).
- Contract tests pass: `npm run api:lint`, the drift test, and the stub test suite against the real server once 1g
  exists. The #327 CI job runs the HTTP suite; `scripts/e2e-real.sh` joins it with #356 (D94).

## Open questions

- D12 and slice 9 disagree about edit operations. Resolve before slice 9.
- A shared conformance corpus (workflow files with their expected diagnostics) is run against both the TypeScript stub
  and the Rust loader. 1g builds it, once both loaders exist.
- 1b-2: the `yaml` package (the Designer) and the Rust loader can read some files differently: anchors, aliases, tags,
  `<<` merge keys and duplicate keys. Until the shared conformance corpus above runs against both loaders, the 1b-2
  writer's refusals are the answer, and the stub validator still checks every save.
- Run state is read and written by `flow view` under the project root that `flow run` finds, or the working folder when
  none is found, so from a subfolder the two use the same `.konductor/runs/` folder (D87).
- The built canvas page ships inside a release build (#684). With no `KONDUCTOR_CANVAS_DIST` and no `dist/` next to the
  program, `flow view` serves the packed page, unpacked once into `~/.konductor/canvas/`. A build from a checkout has no
  packed page unless a built page is named when it is compiled, and with no page at all `flow view` exits 74.
- The `Harness` enum of the canvas contract has the ACP values since 1.28.0 (#296), so a run through an adapter is listed
  and read with the name that the run state records, `kiro-cli-acp` or `claude-acp` (step 1f-3). `flow view` still does
  not take an ACP value, because the canvas lists no ACP harness, and `--harness kiro-cli-acp` there is a usage error.
- Five points for the write-up of [1h](#1h-run-events), the run events:
  - Who appends the halt event: the call that writes `halted` for a dead owner appends it in the same call, after the
    state, under the run lock. A replay of the log against the state appends only what is missing, so a retry adds
    nothing (D100; it reverses "first").
  - The append rule: one JSON line per event in one write, and a torn last line is skipped on read.
  - Numbering after a server restart: the next number is the last valid line plus one.
  - Threats: `events.jsonl` is display data and never evidence, and the runner never reads it back for a decision.
  - Claude: its `claude -p` json output has no live lines, so it gives state events only, unless 1f-2 moves to
    `--output-format stream-json`. Console events are Kiro-only for now.
- A cargo feature gate for the fake harness, so a release build has no `--harness fake`. It must land before the first
  release and needs CI and release changes (D57).
- Whether the members of a leaderless session group can be found by a marker (issue #388). A group is leaderless when
  `timeout` is killed with the owner, and also when the program ends by itself with a background child after the owner
  was killed. Closed on Linux by D122. macOS is not covered and stays open: there the sweep warns once and drops the
  record (D49).
- The shipped agents' model id (D58). The conversion exists: `claude_model_id` in the Claude writer of `synth/` (#105)
  writes `claude-sonnet-5-5` into every Claude agent file an install writes, so no "model-id" step is needed. The
  conformance suite's own model constant gets a guard or a comment against drift in 1f-2 (#232, open).
- The agent front matter reader (D61) is hand written. Replacing it with `workflow_core::yaml` and a key extraction,
  failing closed, is a follow-up that the user may take before step 1e merges.
- Parked after the red-team of #175 at `2231dc412` (D69), not designed: `disallowedTools` is not subtracted from
  `tools`, so the summary can show more than the harness grants; a link to a folder under `.claude/skills` is refused,
  and `.claude/skills/foo -> ../../.agents/skills/foo` is a common layout; the 512-entry cap refuses a tree of about 400
  skills; and `~/.kiro/agents` markdown and subfolder JSON files in the home folder are not checked, because it is not
  tested that Kiro 3 loads them. Stop rule: if the next red-team pass finds nothing that grants more than the summary
  shows, they stay parked and #175 goes to merge review. The pass on `258790f46` found none (D72), so they stay parked.
  The over-claims and display gaps of that pass are follow-up 25 and are not promised here.
- A scoped escape for large or linked skill assets in the config scan (D60): a hash of a link target, a size frame, or
  an exempt kind of non-executable asset. Until then the limits refuse the run and name the path.
- A tolerant read of a Claude reply that was cut at the 16 MiB cap, from its head and tail (D64). The read of `result`
  from the head is D77; a tolerant read that also uses the kept tail stays open.
- `$HOME/.mcp.json` and the Claude settings files under `$HOME/.claude` outside the trust hash (follow-up 32, D80), when
  the project sits at or below `$HOME`. It is not part of 1f-2.
- A fresh project has no workflow, so `flow view <name>` has nothing to open (D37). `flow view` with no name starts with
  no workflow open (#637, contract 1.30.0), and the page opens on its start screen, which has no recipe to keep editing and lists the recipes of the project to open (#639). The canvas
  start screen has a
  **Blank** option that asks only for a name and creates the Blank starter once a session exists, and
  [your first workflow](../guides/your-first-workflow.md) tells a first-time user what to do. Whether the first release
  should point `flow view` at that guide when no workflow exists is still open.
- A CI job that builds `konductor` and runs the canvas contract suite and `scripts/e2e-real.sh` against the real
  server. The #327 job runs the HTTP suite; `scripts/e2e-real.sh` joins it with #356 (D94).
- Note: #493 and #501 are merged. No spec or plan text names their merge state, so the design does not change. The
  decision log has no row for this, because a merge is an event and not a decision, and the number D129 is left unused
  so that the rows after it keep their ids.
- The `pr_url` check of the adversarial review recipe (`library/k-adversarial-pull-request-review`) is held, from
  knihit's suggestion (follow-up 89). `ingest` takes only a `https://github.com/<owner>/<repo>/pull/<number>` URL and
  quotes it in every `gh` command, and that check is an instruction in the stage prompt, not code, so nothing refuses a
  URL of another shape before an agent reads it. The likely fix is a pattern on the param that the engine checks before
  the first stage starts, so a URL that does not fit is refused as a usage error and never reaches a `gh` command. The
  format has no such key today, so the fix is a format change (D20) and is not planned in this document.
