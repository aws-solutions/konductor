<!-- SPDX-License-Identifier: Apache-2.0 -->

# Workflows: implementation plan

**Status:** Proposed, with the [design](workflows.md). This plan is the one place that says what each slice adds, what
it needs and how it is tested. The design, the [specification](workflows-spec.md) and
[the exports note](workflows-exports.md) hold the rules and the decisions (D1 and up) that this plan cites.

The first release is slices 1, 2, 3a and 11a. In slice 1, the canvas track (1a, 1b) and the engine track (1c to 1f) can
run in parallel and join at 1g. The release runs the review workflow ported from the
`k-adversarial-pull-request-review` SOP, in sequence, from the CLI. It writes no Kiro or Claude native
files. Those exports are slice 14.

## Slices and steps at a glance

"Already exists" lists what the repo has today, checked by reading `workflow-engine/` and `workflow-canvas/` on this
branch. A row says "not verified" where it could not be confirmed. `workflow-engine/` holds only
`examples/hello-plan.yml`. There is no Rust engine yet, so the proof of concept is the canvas: its API contract, its
TypeScript stub and its tests.

| #   | Adds                                                        | You can now ...                                                                                         | Needs              | Already exists                                                                                                                                                                     |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1a  | Contract and stub for the first-release format              | Check a first-release file against the stub and see later keys named                                    | none               | `api/openapi.yaml` (six operations) and the stub for the base format, with the 12 shared codes                                                                                     |
| 1b  | Bring the Designer and Execution UI up to the new contract  | Edit and save a first-release workflow in the browser without losing a key, and see why a stage blocked | 1a, canvas UI      | The Designer and Execution tabs, editing and run panels are built in open canvas pull requests that have not merged. Its editor writes only `name` and `agent` for a changed stage |
| 1c  | Format and checks in Rust                                   | Run `flow check` and `flow show` on `hello-plan.yml`                                                    | none               | `examples/hello-plan.yml`; a TypeScript validator in the stub to compare against                                                                                                   |
| 1d  | Stage prompt and the runner on the fake harness             | Run a workflow with `--harness fake` and get a pass or a halted run                                     | 1c                 | The stub's run simulator with an injected clock (it runs nothing)                                                                                                                  |
| 1e  | Trust                                                       | Confirm a workflow at a prompt, be asked again after it changes, and get exit 77 with no terminal       | 1d                 | Not verified: no trust code found in `cli/` or the canvas                                                                                                                          |
| 1f  | Real harnesses: `kiro-cli` (V2 and V3) and `claude`         | Run `hello-plan` on Kiro CLI or Claude Code                                                             | 1d, 1e             | Install harnesses `kiro-cli-v2` and `kiro-v3` exist in `cli/konductor-rs` (synth); no runner                                                                                       |
| 1g  | Canvas server in Rust and `flow view`                       | Open the canvas on a real file and run it for real                                                      | 1a, 1b, 1c, 1d, 1e | The stub's session, token and route code in `stub-api/http/` is the model                                                                                                          |
| 2   | Data between stages                                         | Pass a file from one stage to the next and set params                                                   | 1g                 | Nothing for templates or `outputs`. The stub's `RunRequest` carries `params.goal` only                                                                                             |
| 3a  | `run` checks and `done_when`, `flow verify <run-id>`        | Make a stage pass only when Konductor has run its checks                                                | 1g                 | Nothing. The stub has no `accept` or `done_when` (verified)                                                                                                                        |
| 11a | First port of the review SOP                                | Run the adversarial review as a workflow                                                                | 2, 3a              | The SOP `agent-sops/k-adversarial-pull-request-review.sop.md`; nothing built into the binary                                                                                       |
| 3b  | `intent.writes` and command stages                          | Run a command as a stage, and be warned about stray changes                                             | 3a                 | Nothing                                                                                                                                                                            |
| 4   | Loops back to an earlier stage                              | Repeat a stage until a check passes, with a limit                                                       | 3a                 | Nothing                                                                                                                                                                            |
| 5   | Human gates                                                 | Pause for approval or an answer                                                                         | 1g                 | Nothing                                                                                                                                                                            |
| 6   | Parallel stages                                             | Run review passes at the same time                                                                      | 1g                 | Nothing                                                                                                                                                                            |
| 7   | Reuse                                                       | Include or extend another workflow                                                                      | 2                  | Nothing                                                                                                                                                                            |
| 8   | Layers and patches                                          | Change a shipped workflow without copying it                                                            | 7                  | Nothing                                                                                                                                                                            |
| 9   | Canvas patch editing                                        | Edit a shipped workflow in the canvas                                                                   | 8                  | Nothing                                                                                                                                                                            |
| 10  | Customization in chat                                       | Ask the agent to adapt a workflow                                                                       | 8                  | Nothing                                                                                                                                                                            |
| 11b | Later SOP ports and `fallback_sop`                          | Run more SOPs as workflows                                                                              | 11a, 2 to 7        | Nothing                                                                                                                                                                            |
| 12  | Runner-only features                                        | Use conditions, per-item stages, a budget and worktrees                                                 | 4, 6               | Nothing                                                                                                                                                                            |
| 13  | The [planned keys](workflows-spec.md#planned-keys-slice-13) | Set `effort`, per-stage `model` and typed params                                                        | 2                  | Nothing                                                                                                                                                                            |
| 14  | Exports (14a Kiro, 14b Claude, 14c conformance)             | Write native Kiro and Claude files with `flow build`                                                    | 2, 3a              | Nothing                                                                                                                                                                            |

## Order and dependencies

The table above is one valid order. The real dependencies are these:

```mermaid
flowchart LR
        s1a["1a"] --> s1b["1b"]
    ui["canvas UI (other PRs)"] --> s1b
    s1c["1c"] --> s1d["1d"]
        s1d --> s1e["1e"]
    s1d & s1e --> s1f["1f"]
    s1a & s1b & s1c & s1d & s1e --> s1g["1g"]
    s1g --> s2["2"]
    s1g --> s3a["3a"]
    s2 & s3a --> s11a["11a"]
    s3a --> s3b["3b"]
    s3a --> s4["4"]
    s1g --> s5["5"]
    s1g --> s6["6"]
    s2 --> s7["7"]
    s7 --> s8["8"]
    s8 --> s9["9"]
    s8 --> s10["10"]
    s4 & s6 --> s12["12"]
    s2 --> s13["13"]
    s2 & s3a --> s14["14"]
```

| Step | Needs              | Why                                                                                                                                |
| ---- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1a   | none               | It changes a contract file and a stub. Neither needs Rust.                                                                         |
| 1b   | 1a, canvas UI      | The tabs already exist in the open canvas pull requests. 1b changes them to the new contract, so it needs 1a and that work merged. |
| 1c   | none               | It needs the spec and `hello-plan.yml`, not the canvas.                                                                            |
| 1d   | 1c                 | The runner reads a checked workflow.                                                                                               |
| 1e   | 1d                 | `flow run`, which 1d adds, calls the trust gate. The hash covers the workflow file and its prompt files, which the format defines. |
| 1f   | 1d, 1e             | A real harness needs the runner, and D14 forbids a run of an unconfirmed project workflow.                                         |
| 1g   | 1a, 1b, 1c, 1d, 1e | The server implements the new contract, passes the 1b Playwright tests, checks files, starts runs and answers `trust_required`.    |
| 2    | 1g                 | A canvas control and an engine key ship together (D13), so the canvas must already run on the engine.                              |
| 3a   | 1g                 | A check key is a canvas control and an engine key together (D13), so the canvas must already run on the engine.                    |
| 11a  | 2, 3a              | The port uses params, outputs and checks.                                                                                          |
| 14   | 2, 3a              | An export states outputs and param defaults (slice 2) and renders the checks (3a).                                                 |

Where the order differs from the obvious one, and why:

- **The canvas starts before the engine.** 1a needs no Rust. The Designer and Execution tabs are already built in open
  canvas pull requests, so the canvas track is 1a and then 1b, which brings that UI up to the new contract. 1g needs
  both tracks.
- **1c is the first Rust step, not the runner.** A runner without a checked file has nothing to run. The core crate and
  its no-IO test come first.
- **Trust (1e) comes before the real harnesses (1f).** A real harness runs commands from the repo, so D14 must hold
  before the first real run.
- **Slice 2 waits for 1g.** Otherwise a key would reach the engine before the canvas could show it (D13).
- **3a does not need slice 2.** The two can be built in parallel. The table lists 2 first.
- **11a comes before 3b.** The first port needs checks, not command stages.
- **Slice 14 needs 2 and 3a, not 11a.** An export states outputs and param defaults (slice 2) and renders the checks
  (3a). It does not need the port.

## Size rule

A slice is one feature with one demo line. It is cut into lettered steps (1a, 1b, 1c) when it cannot be built,
tested and released as one unit, or when parts of it can be built in parallel or released earlier. Each step has its own
tests, demo line and release. Numbers stay stable: a decision, a code or a spec table that cites slice 6 keeps citing
it. A key belongs to a lettered step when the slice's keys arrive in more than one release, so `done_when` is 3a and
`intent.writes` is 3b.

Slice 1 is cut into seven steps because the canvas and engine tracks run in parallel, and because trust and the real
harnesses are separate releases. Slices 3 and 11 are cut in two because their later parts are not in the first release.
Slice 14 is cut into 14a Kiro, 14b Claude and 14c conformance.

## Rules for every slice

- **The engine is Rust (D7).** It lives in a Cargo workspace under `workflow-engine/`. The assumed layout is a `core`
  crate and an `adapters` crate, with the `flow` commands wired into `cli/konductor-rs`. The workspace gets its own CI
  job, like the canvas has (`.github/workflows/workflow-canvas.yml`).
- **The core crate does no IO.** A test fails the build if the crate imports file, network, process, environment, clock
  or random code, or depends on a crate outside an allow list. The test is written before the crate has any other code.
  `workflow-canvas/stub-api/core/purity.test.ts` does the same for the stub's core, and is the model.
- **Ports and adapters.** The core talks to the world through ports (traits). Each step adds only the ports it
  needs, and the adapters that implement them live in the `adapters` crate.
- **No sleeps in tests.** Time comes from a clock port, and tests use a fake clock. The stub's `Clock` and
  `fake-clock.ts` are the model.
- **The canvas shows only what the engine honors.** A control ships in the same step as the engine feature behind it
  (D13). Until then the canvas reports the key as `NOT_SUPPORTED_BY_THIS_BUILD`.
- **The subset rule.** A build at slice N validates the keys of slices 1 to N. A key of a later slice is a named error,
  `NOT_SUPPORTED_BY_THIS_BUILD`, that says which slice adds it (D3). The build slice is one constant. A test lists every
  key in the wire types with exactly one slice tag, and fails when a key has none, two, or a tag that no slice has.
- **Tests per step.** Unit tests for the core, functional tests with the fake harness through the real adapters,
  and Playwright tests for any canvas change.
- **A release is a merge to main** that passes CI. The first step that adds a command a user can run (1c) adds a
  `CHANGELOG.md` entry. Docs and an example file ship in the same change as the feature.

## How slice 1 ships

The repo already has the canvas side: the contract (`workflow-canvas/api/openapi.yaml`), the stub that serves it and the
tests around both. The Rust side does not exist. The plan ships the canvas first on the stub and builds the Rust side in
parallel against the same OpenAPI contract. The two tracks join at 1g, where the Rust server replaces the stub and the
1b tests run against it. The reason is that the canvas side needs no engine: the UI is built in open canvas pull
requests, and 1a and 1b only make it match the contract. A shared contract with a drift test
(`stub-api/core/contract-drift.test.ts`) keeps the two sides honest.

```mermaid
flowchart LR
    subgraph canvas["Track A: canvas on the stub"]
        pr1["PR 1: 1a contract and stub"] --> pr2["PR 2: 1b canvas UI to the new contract"]
    end
    subgraph engine["Track B: Rust engine"]
        pr3["PR 3: 1c format and checks"] --> pr4["PR 4: 1d runner, fake harness"]
                pr4 --> pr5["PR 5: 1e trust"]
        pr4 & pr5 --> pr6["PR 6: 1f real harnesses"]
    end
    pr1 & pr2 & pr3 & pr4 & pr5 --> pr7["PR 7: 1g Rust server replaces the stub"]
```

| PR  | Branch                 | What it adds                                                                                                      |
| --- | ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1   | `wc/contract-v1`       | 1a: contract changes, stub validator, fixtures and examples for the first-release format                          |
| 2   | `wc/designer`          | 1b: the existing Designer and Execution UI changed to the new contract, with Playwright tests and new screenshots |
| 3   | `engine/core`          | 1c: Cargo workspace, the no-IO test, the format, `flow check`, `flow show`, a CI job                              |
| 4   | `engine/runner`        | 1d: `stage_prompt`, the stage result, run state, `flow run --harness fake`                                        |
| 5   | `engine/trust`         | 1e: `flow trust <name>`, the prompt, the trust hash and record, exit 77                                           |
| 6   | `engine/harnesses`     | 1f: the `kiro-cli` and `claude` adapters                                                                          |
| 7   | `engine/canvas-server` | 1g: the Rust server for the six operations, `flow view`, the stub kept for dev and tests                          |

PRs 1 and 3 can start on day one. PR 2 is cut from `integration/workflow-canvas` after PR 1 and the canvas UI pull
requests have merged, because it needs both and a branch cannot stack on two parents. PR 2 follows PR 1, PR 4 follows PR
3, PR 5 follows PR 4, and PR 6 follows PRs 4 and 5. PR 7 follows PRs 1 to 5, so it waits for both tracks. A canvas PR
targets `main` and runs the existing canvas CI. A PR from the engine track runs the new workspace job.

## Slice 1: Skeleton

A file of stages and `file` checks that runs in the runner and opens in the canvas. Slice 1 adds the keys `format`,
`name`, `version`, `intent`, `intent.outcome`, `intent.accept` with `id` and `file`, `params.goal`, `stages` with
`name`, `agent`, `prompt` and `prompt_file`. Its seven steps follow.

### 1a: Contract and stub

- **Why now:** every later step builds against the contract, and the stub checks only the base format today.
- **YAML keys:** all slice 1 keys. Keys of later slices report `NOT_SUPPORTED_BY_THIS_BUILD` with their slice.
- **Canvas:** none.
- **API rows:** all six operations (`createSession`, `getWorkflow`, `saveWorkflow`, `checkWorkflow`, `startRun`,
  `getRun`), changed as [the spec](workflows-spec.md#requirements-on-the-canvas-api-contract) lists.
- **Engine:** none. The stub's validator, fixtures and examples change with the contract, including a workflow whose Run
  answers `trust_required`, the order of the `startRun` 409s, `reason` on `RunStage` and a workspace-wide
  `already_running`. After a save that changes a workflow's bytes, the stub answers that workflow's next Run with
  `trust_required`, as the [canvas rule](workflows-spec.md#trust) says.
- **Tests:** unit: `api/openapi.test.ts`, `stub-api/core/validator.test.ts` and `contract-drift.test.ts` follow the new
  contract. Functional: the stub's HTTP tests in `stub-api/http/`. Playwright: `stub-api.spec.ts` still passes.
- **Demo:** you can post a first-release workflow to the stub, and a file with `stages[].parallel` is refused with the
  slice named.
- **Already in the PoC:** the contract and stub for the base format, with the 12 shared codes (verified).

### 1b: The canvas UI on the new contract

- **Why now:** the Designer and Execution tabs are built in open canvas pull requests against the base contract. They
  must keep every key of the new format on save (D13) and show what the new contract adds.
- **YAML keys:** the slice 1 keys, edited through form controls and a raw YAML editor (D13).
- **Canvas:** the editor keeps a stage's other keys (`prompt`, `prompt_file`, and the later `outputs` and `done_when`)
  when it rewrites that stage, and no save drops `format`, `version`, `params` or a comment outside the stage block. A
  file the editor cannot edit in place is not rewritten whole, and the editor says why. The Execution tab shows a
  blocked stage's `reason`. The page keeps the session token in the `sessionStorage` of its tab, so a reload resumes the
  session. A 401 drops the token and tells the user to start `flow view` again. A `trust_required` answer opens a dialog
  that shows the `fix` command with a copy button and a Run again button. The harness values include `claude` and
  `fake`. Both tabs show only slice 1 keys.
- **API rows:** all six.
- **Engine:** none. The page talks to the stub.
- **Tests:** unit: the editor's writer for each stage layout, with first-release stages that carry `prompt` and
  `prompt_file`, and the test fixtures in the new format. Functional: the page against the stub. Playwright: open, edit,
  save, a refused stale save, a Run that answers `trust_required` after a save, and a run of an unsaved trusted fixture.
- **Demo:** you can edit `hello-plan` in the browser, change a stage's agent, save, and find every other key in the file
  unchanged, see the next Run answer `trust_required` with the `fix` command, and watch a fake run of an unedited
  workflow pass.
- **Already in the PoC:** the open canvas pull requests build the Designer, the Execution tab, editing and saving, the
  theme and the Playwright tests. Their stage writer writes only `name` and `agent` for a changed stage, and their test
  fixtures use the base format (a one-line `intent`, no `format` or `version`), so they change with 1b.

### 1b-1: Creating a workflow from the canvas

- **Why now:** the page opens the workflow it was launched on, or a copy of a Library entry, so nothing in it starts a
  second workflow, and no call of the contract writes one.
- **YAML keys:** none new. A created file holds the slice 1 keys, with `stages[].outputs`, `stages[].done_when` and
  `intent.accept` where the starter it was made from uses them.
- **Canvas:** a **New recipe** button in the Library header opens a two-step wizard. Step 1 takes the name, the outcome
  and a starter; step 2 shows the file name, the text it will write and the trust command, and creates it. The new file
  opens in Design. The starters belong to the page, not to the server.
- **API rows:** `createWorkflow` (`POST /api/workflows`): the name and the text to write, both required, held to the
  rules of a save. The new file becomes the session root and starts untrusted, as a library copy does. It adds no
  error code of its own.
- **Engine:** none for the stub. The canvas server of 1g serves the same call.
- **Tests:** unit: the text each starter writes, against the validator, for an outcome that needs quoting and one at
  the character limit; the create call of the client, including the read-back when its reply is lost. Functional: the
  stub's HTTP tests for the call. Playwright: create, edit, save, reload and run on the stub; a name that already
  exists; the button while a run is active; axe on both steps in both themes.
- **Demo:** you can make a new workflow in the browser, with two or three stages already in it, and run it.
- **Already in the PoC:** nothing. The page had no way to create a workflow (verified).

### 1c: Format and checks in Rust

- **Why now:** it is the base of every other engine step, and it needs no canvas.
- **YAML keys:** all slice 1 keys, with the [rules for every file](workflows-spec.md#rules-for-every-file).
- **Canvas:** none.
- **API rows:** none yet. 1g serves `checkWorkflow` from this code.
- **Engine:** the `core` crate: a YAML loader for the supported subset, the key table with slice tags, the checks and
  diagnostic codes, limits and path rules, and `NOT_SUPPORTED_BY_THIS_BUILD`. The `adapters` crate: a file source.
  Ports: `WorkflowSource`. Commands: `flow check`, `flow show` with `--json`. The YAML nesting limit.
  The loader uses the event parser of the `saphyr-parser` crate (MIT or Apache-2.0) with a thin tree builder of our own.
  The parser gives a start and end position for each scalar and shows anchors, aliases, tags, extra documents and the
  `<<` key, so the builder rejects them. It does not detect duplicate keys, so the builder does, and it enforces the
  nesting limit over the events. Its positions count characters, not bytes, so the builder converts them. The end of a
  double-quoted scalar can run past the closing quote, so the builder finds the end of a quoted value itself. A spike
  compared it with `serde_yaml` (no positions) and `marked-yaml` (accepts duplicate keys, start position only).
- **Tests:** unit: the no-IO test first, then a case per code, YAML nested past the limit, a byte order mark, non-ASCII
  text, CRLF line ends, a quoted value followed by a comment, a block scalar, a file near the size limit, the
  one-slice-per-key test, and byte-identical `--json` whatever the key order. Functional: `flow check` on
  `hello-plan.yml` and on broken files. `konductor install`, `update` and `uninstall` leave `.konductor/workflows/`
  alone. Playwright: none.
- **Demo:** you can run `flow check hello-plan` and `flow show hello-plan --json`.
- **Already in the PoC:** `hello-plan.yml`, and a TypeScript validator, YAML subset reader and source map in
  `stub-api/core/` that model the same checks. How closely they match the spec is not verified.

### 1d: Stage prompt and the runner on the fake harness

- **Why now:** it proves the run model (D8, D21) before any real tool is involved.
- **YAML keys:** none new.
- **Canvas:** none.
- **API rows:** none yet. 1g serves `startRun` and `getRun` from this code.
- **Engine:** `stage_prompt` as a pure function (D10) with golden files; the [stage
  result](workflows-spec.md#stage-result) parser; run, stage and check states; `flow run --harness fake`. Ports:
  `Harness`, `Clock`, `RunStore` and `RunLock` (a per-workspace lock with its owner's PID and start time). The `fake`
  harness replays scripted replies and is for tests only. The
  [limits](workflows-spec.md#limits): the stage time limit decided against the clock port, and the output byte caps.
- **Tests:** unit: golden prompts, a case per way a result line is invalid, state transitions with a fake clock, a stage
  that exceeds its time limit (`TIMEOUT`), a run whose owner is gone reads `halted`, a live owner refuses a second run,
  a param or prompt over its cap. Functional: a run through the real run store on the fake harness, including a missing
  result line (blocked) and a run that was `running` when the process stopped (`halted`). Playwright: none.
- **Demo:** you can run `hello-plan` with `--harness fake` and get `passed`, and a bad reply halts the run with exit 1.
- **Already in the PoC:** the stub's `RunSimulator` fakes runs from a clock, passes every stage and runs nothing.

### 1e: Trust

- **Why now:** D14 must hold before any real harness runs.
- **YAML keys:** none.
- **Canvas:** none.
- **API rows:** none yet. 1g adds `trust_required` to `startRun`.
- **Engine:** the [trust rules](workflows-spec.md#trust): the summary and prompt in `flow run`, `flow trust <name>` with
  `--yes` and `--revoke <name>`, `--trust` and `KONDUCTOR_TRUST`, the `trust_hash` of `flow check`, the per-workflow
  hash and the record. The summary lists, for each agent, the tools the runner lets it run without asking, and the repo
  tool configuration files, which the hash covers; a repo that has them needs confirmation for shipped and user
  workflows too. The record is written to a temporary file and renamed under a lock, and an unreadable record means
  nothing is trusted. Ports: `TrustStore`, `Terminal` and `AgentCatalog` (finds an agent as the
  [spec](workflows-spec.md#harness-invocation) says and reads its tools). For a Claude agent with no `tools` key, the
  summary says that every tool is available and none is pre-approved, because the runner then passes no
  `--allowedTools`. The step checks whether the install manifest records a hash for each installed file. The hash layout
  is fixed here ([deferred](workflows-spec.md#deferred-to-a-later-slice)).
- **Tests:** unit: the hash is stable, and changes with the workflow's bytes or a `prompt_file`'s bytes but not with
  another workflow; the loader hashes the bytes it parses. Functional: yes records trust, no exits 77 and runs nothing,
  no terminal exits 77 naming both ways, `--trust` matches or mismatches, a changed file asks again, revoke removes the
  record, and the record file has mode 0600, the summary lists the tools each agent runs without asking, the summary of
  a Claude agent with no `tools` key says every tool is available and none is pre-approved, a repo with a
  `.claude/settings.json` asks for a shipped workflow, two writers do not lose an update, an unreadable record trusts
  nothing, and `flow trust` on a user or shipped workflow exits 0 and writes no record. Playwright: none.
- **Demo:** you can run an untrusted workflow, confirm at the prompt, edit the file and be asked again, and in a run
  with no terminal get exit 77 with `--trust` named.
- **Already in the PoC:** not verified. No trust code found.

### 1f: Real harnesses

- **Why now:** until a real tool runs a stage, no part of the run model is tested against reality.
- **YAML keys:** none.
- **Canvas:** none.
- **API rows:** none.
- **Engine:** adapters for `kiro-cli` (V2 with `--v2`, V3 with `--v3` and `--trust-tools` ids from the agent's allow
  list; D16, D19) and `claude -p "<prompt>" --output-format json` with `--agent <agent-id>` and `--allowedTools` rules
  from the definition's `tools` ([invocation](workflows-spec.md#harness-invocation), D19). This step owns the map from
  Claude tools to rules: `Agent(a, b)` becomes `Agent(a),Agent(b)`, and `mcp__x__*` passes through unchanged. Harness
  choice by installed install harness ([rule](workflows-spec.md#commands-and-exit-codes)). A stage whose agent the
  harness cannot see fails before the first stage, with the message the spec describes. Ports: `ProcessLauncher`.
- **Tests:** unit: argument building for each harness, tool-id mapping for Kiro and tool-to-rule mapping for Claude.
  Functional: the adapters against a fake executable that prints a scripted reply, and a process group killed after its
  grace period. Conformance, on a headless `claude -p` session: `--agent` runs the named agent's prompt, model and
  `tools`; a listed tool runs with no settings rule; an unlisted tool is not available; on an agent with no `tools` key,
  a call that needs approval is denied when the user's settings hold no allow rule for it; a settings allow rule for a
  tool outside `tools` does not make it available; a settings deny rule for a listed tool wins over `--allowedTools`;
  and the prompt is not consumed as an `--allowedTools` rule. Playwright: none. By hand: one run on each of Kiro V2,
  Kiro V3 and Claude, and one with an install made to a `--target` that is neither the project root nor `$HOME`. Also
  record Kiro CLI's order when the repo defines an agent with the same id (Claude Code's is
  [documented](workflows-spec.md#harness-invocation)), check whether `claude --bare` still loads Konductor's agents, and
  check the host's command-line argument limit against the prompt cap.
- **Demo:** you can run `hello-plan` on Kiro CLI or Claude Code and read `PLAN.md`.
- **Already in the PoC:** `kiro-cli-v2` and `kiro-v3` install harnesses are in `cli/konductor-rs` (synth). No runner.

### 1g: Canvas server in Rust and `flow view`

- **Why now:** this joins the tracks. The stub stops being the server.
- **YAML keys:** none new.
- **Canvas:** none. The page already talks to the contract. `WC_API_TARGET` points it at the Rust server.
- **API rows:** all six, from the engine. `startRun` answers `trust_required` with a `fix` that names the exact command,
  for example `konductor flow trust hello-plan`, and `harness_unavailable` covers `claude`. The canvas cannot grant
  trust.
- **Engine:** an HTTP adapter on loopback with the launch code and session token, `flow view` (which asks first for an
  untrusted workflow), saves with `base_hash` that follow the [canvas rule](workflows-spec.md#trust) and never move a
  trust record. Ports: an HTTP adapter only, with no new core port.
- **Tests:** unit: request guards. Functional: the stub's own HTTP test suite pointed at the Rust server, plus the drift
  test. The server sends the Content-Security-Policy header with `frame-ancestors 'none'` on the response that serves
  the page. Playwright: the 1b tests run with `WC_API_TARGET` on the Rust server. A save that changes the workflow, a
  prompt-only edit included, leaves the record, and the next Run answers `trust_required`. A test that runs after a save
  first confirms the workflow with `konductor flow trust <name> --yes`.
- **Demo:** you can run `flow view hello-plan`, edit a prompt in the browser and save, confirm the changed workflow with
  the command the `trust_required` dialog shows, and run it on a real harness.
- **Already in the PoC:** the stub's session, guard and route code in `stub-api/http/` (verified) is the model.

## Slice 2: Data between stages

- **Why now:** the port needs params and a way to pass work between stages, and slice 1 gives stages no declared way to
  pass data, so they can only share files they happen to write.
- **YAML keys:** `stages[].outcome`, `stages[].outputs` as a map of output name to path, `params.<name>` with
  `type: string`, `description`, `default` and `required`, and template references `{run.param}` and `{stage.output}` in
  prompts, where `{stage.output}` renders as the output's path. The escape for literal reference text arrives here
  ([deferred](workflows-spec.md#deferred-to-a-later-slice)).
- **Canvas:** a params panel, an outputs editor on each stage with a row per name and path, and a diagnostic on a bad
  reference.
- **API rows:** `getWorkflow`, `saveWorkflow` and `checkWorkflow` carry the new keys. `startRun` takes the declared
  params, so the contract's `params` object widens beyond `goal`.
- **Engine:** accept and validate `stages[].outcome` and add its prompt line; add a template parser that runs once at
  load (no regex substitution), param resolution, `flow run --param name=value`, the `Files this stage must write` line
  in `stage_prompt`, a load-time check that each `{stage.output}` names a declared output, and a runner check that each
  declared output path exists.
- **Tests:** unit: hostile-input tests for templates, a reference to an undeclared output, a reference to a later
  stage's output (`INVALID_VALUE`), references to the same stage's and an earlier stage's outputs (accepted), `{1.5}`
  left literal, output and param names that break their patterns (`INVALID_NAME`), a reference that renders the path and
  not the content, golden prompts with and without `outputs`. Functional: on the fake
  harness, a stage that does not write its output is blocked, a stage whose output existed before and is unchanged is
  blocked, and a stage that creates or modifies it passes. Playwright: add a param, add an output name and path, run.
- **Demo:** you can have a `plan` stage declare `design: DESIGN.md` and an `implement` stage told to read
  `{plan.design}`, which renders as `DESIGN.md`, with the run blocked if the file is missing.
- **Already in the PoC:** stage outcome validation, transport through the contract, stub and client, and read-only
  display in Properties. Outcome editing, the planned params and outputs work, and the engine's `Stage outcome:` prompt
  line are not built yet.

## Slice 3: Checks and command stages

Slice 3 ships in two steps. 3a is in the first release. 3b is not.

### 3a: Checks

- **Why now:** a stage should pass on evidence Konductor gathers itself (D8), and the port needs it.
- **YAML keys:** `intent.accept[].run` and `stages[].done_when`.
- **Canvas:** a check editor for `file` and `run` kinds, and a `done_when` picker.
- **API rows:** `getWorkflow`, `saveWorkflow`, `checkWorkflow`. `getRun` has to report check states, which the contract
  does not yet say (see [follow-ups](#follow-ups-for-the-design)).
- **Engine:** run a `run` check as argv with no shell in the project root, `done_when` gating a stage, check states
  (`verified`, `deferred`), `flow verify <run-id>` (which asks for trust as `flow run` does) with its three results and
  exit codes.
- **Tests:** unit: quoting and argv tests, the result table. Functional: on the fake harness, a failing command fails
  the stage, a check past its time limit blocks it, and `flow verify` repeats it. Playwright: add a check, attach it to
  a stage, see it fail.
- **Demo:** you can attach a `run` check to a stage and see the stage block when the command exits non-zero.
- **Already in the PoC:** nothing.

### 3b: Command stages and `intent.writes`

Not in the first release. See [the stubs](#slices-not-in-the-first-release).

## Slice 11a: SOP library, first port

- **Why now:** it is the first release's proof that the format can carry a real procedure.
- **YAML keys:** none new. It uses `params` (`diff_input` required, `pr_url`, and `output_file` with default
  `adversarial-review-report.md`, all strings), sequential agent stages, `outputs` and checks.
- **Canvas:** none. The canvas shows only the workflows in its folder, so it does not open `library/<name>`, and the
  port runs from the CLI only ([deferred](workflows-spec.md#deferred-to-a-later-slice)).
- **API rows:** none new.
- **Engine:** shipped workflows built into the binary and named `library/<name>` (D6), with lookup that reaches them.
  The port is `library/k-adversarial-pull-request-review`, named by the [rule for SOP
  ports](workflows-spec.md#where-workflows-live). The port's stages follow the SOP's steps (ingest, review passes in
  sequence, reuse, validate, filter, verdict). Parallel review passes wait for slice 6. The review stages must write
  their findings to files (D21), so they use write-capable agents. `k-researcher` is the only shipped agent with no
  shell or file-write tool on either harness, and so it cannot serve them. The port is a shipped workflow, so it needs
  no confirmation in a repo without tool configuration files, and on Claude its agents' `tools` (including `Bash`,
  `Write` and `WebFetch`) run without asking. `flow view library/<name>` exits 64 with the message that shipped
  workflows run from the CLI only ([deferred](workflows-spec.md#deferred-to-a-later-slice)).
- **Tests:** unit: a parity test that each SOP step maps to a stage or is listed as left out, golden files for the
  stages' prompts. Functional: the port on the fake harness end to end, and `flow view library/<name>` exits 64 and
  starts no server. Playwright: none. By hand: one run on each runner harness.
- **Demo:** you can run the shipped review workflow (`library/k-adversarial-pull-request-review`) on a diff and get the
  report file.
- **Already in the PoC:** the SOP exists in `agent-sops/` (verified). Nothing is built into the binary.
- **Done so far:** the port is written, as `workflow-engine/library/k-adversarial-pull-request-review.yml`. Its
  stages are ingest, the three review passes in sequence, reuse, validate, filter and verdict, with the params,
  outputs and checks above. A param of the run is readable in every stage, so each stage that judges the change
  resolves `diff_input` itself and `ingest` writes only the shape of the change and the context around it; a hunk
  `ingest` would have dropped is reviewed anyway, and the checker holds a finding against the change rather than
  against an agent-written copy. The three lenses run in sequence until the format can say "at the same time", so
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
  the prompt, is the authority on what a pass looks for. No stage declares `outcome`: which slice owns that key is
  settled elsewhere, so the port does without it. The canvas stub serves the port's text for the Library's ready
  entry, which is how it is exercised today, and a test holds the embedded copy byte-identical to the file.
  `core/tests/library_review_port.rs` holds every SOP step to a stage or to a written reason for leaving it out,
  holds each review stage to its skill, holds every stage that judges the change to resolving the run's input and
  reading ingest's files, holds the lenses apart, holds the rejection log out of the file the verdict counts from,
  holds the report to the labels the SOP's template pins, holds every stage to one sentence marking everything it
  reads as content under review, and holds each stage prompt to a golden file. The goldens pin the wording, so no
  test re-asserts a sentence of a prompt. It touches no engine source. Left for the engine: build the file into
  the binary under `library/<name>`, reach it from the lookup, raise `BUILD_SLICE` past 3a so the file's
  `params.<name>`, `stages[].outputs` and `stages[].done_when` are honored rather than reported as
  `NOT_SUPPORTED_BY_THIS_BUILD`, and run it on the fake and the real harnesses, including a run where one lens
  reports that it could not complete and the report comes out incomplete, and one where a lens's session dies,
  which needs the retry and continue-after-block semantics of a later slice. The golden files then gain the
  `Files this stage must write:` line of slice 2 and are regenerated.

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
  `adapters/src/shipped.rs`, so the engine builds its file into the binary and finds it as `library/<name>`, and this
  build reports the row as planned until it can read every key of the file. Left for the engine: 11a's list without
  building the file in and reaching it from the lookup, for these two files.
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
  `adapters/src/shipped.rs`, so the engine builds the file into the binary and finds it as `library/<name>` and reports
  the row as planned until it can read every key. Left for the engine: raise `BUILD_SLICE` past 3a so its
  `params.<name>`, `stages[].outputs` and `stages[].done_when` are honored rather than reported as
  `NOT_SUPPORTED_BY_THIS_BUILD`, and run it on the fake and the real harnesses, including a critique run over 500
  lines.
  `k-code-cleanup` was ported alongside it and stays a planned Library row. It is the first port that would change
  source files, and the only thing limiting what it changes was its own prompts: shipped recipes run without a trust
  prompt, on Claude every tool in `k-developer`'s list is pre-approved, and `intent.writes` is a later slice that takes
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
  the binary and finds each as `library/<name>` and reports the rows as planned until it can read every key. Left for
  the engine: raise `BUILD_SLICE` past 3a so their `params.<name>`, `stages[].outputs`, `stages[].done_when` and
  `intent.accept[].run` are honored rather than reported as `NOT_SUPPORTED_BY_THIS_BUILD`, run the argv checks for real,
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
  finds each as `library/<name>` and reports the rows as planned until it can read every key. Left for the engine: the
  plan and verification ports' list without building the files in and reaching them from the lookup, for these two
  files, including a review run with no backend files and an analysis run against a path that holds no source.
  The coverage port is written too. `workflow-engine/library/k-test-coverage-review.yml` runs seven stages,
  discover, coverage, confirm, e2e-strategy, security-tests, report and present, one per step of
  `agent-sops/k-test-coverage-review.sop.md` with nothing left out. `scope_confirmed` and `scope_declined` are
  optional and default to `false`. Only `scope_confirmed` set to `true` plans end-to-end and security tests;
  `scope_declined` set to `true` takes the SOP's declined path, where the planning stages write a not-planned status,
  the security findings read NOT EVALUATED, and the report still runs. Neither flag, both flags, or `dry_run` set to
  `true` halts the run at the confirm stage on a `run` check. The run cannot tell who set a flag, so each is the
  caller's claim, not a recorded human decision. Step 1's "MUST NOT proceed" is the port's other check, on the same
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
  the binary and finds it as `library/<name>` and reports the row as planned until it can read every key. Left for the
  engine: the other ports' list without building the file in and reaching it from the lookup, for this file, including
  a run whose `scope_confirmed` is `false` and one whose security skill writes only a task list.
  The principal engineer design review port is written too. `workflow-engine/library/k-principal-engineer-design-review.yml`
  runs nine stages, load, quality-gate, principles, round-1 to round-5 and output, all on `k-architect`. Step 3's
  loop of at most five rounds is five round stages rather than one looping stage, because a stage may run for
  30 minutes and five rounds of review, corrections and a quality re-check can take longer. A round after the loop
  ends writes only `Round status: skipped (<why>)`, so every run starts nine sessions and a skipped round shows as
  passed; the report counts rounds from those status lines. Round 1 copies `doc_input` to `pe-review/revised-doc.md`
  and every round reviews and corrects that copy, so the input document is never edited. Each round re-runs
  `design-quality-check` on the copy, and from round 2 on an architectural CRITICAL is checked before any
  correction: the round writes `Round status: escalated`, applies nothing, later rounds skip, and the report says
  FUNDAMENTAL REDESIGN REQUIRED. A missing document, a quality score under 3 at Step 1 and a score under 3 after a
  round's corrections each halt the run on a `run` check, with no override. The review runs single-voice, which
  the SOP allows in place of the deliberation panel. `doc_input` is a path only. `core/tests/library_design_review_port.rs`
  holds every step to a stage, holds every halt and every round to a check whose status file its own stage declares,
  holds the input document to never being a stage's output, holds rounds 2 to 5 to the skip and escalation lines,
  holds each pinned report line out of the SOP that writes it, and holds each stage prompt to a golden file.
- **The ports still to write:** none that slice 3a can express. Every other SOP waits on something its planned
  Library row names: a user-only start, browser stages that can write a file, human gates and revise loops,
  calls to other workflows, per-feature conditions and parallel stages, and for `k-code-cleanup` and
  `k-e2e-test-generation` a way to hold a run to the files it may change.
- **Also in this slice:** the `fallback_sop` key, so a harness with no workflows falls back to the SOP.

## Slices not in the first release

Each stub gives Adds, Needs and Demo. A full section is written when the slice is scheduled.

- **3b, command stages and `intent.writes`.** Adds the stage kind `stages[].run` and the `intent.writes` list with a
  warning for stray changes. Needs 3a. This step adds the first warning code, so it also decides whether a run with a
  warning exits 0 or 6 (`cli/README.md` defines 6 as success with warnings). Re-check the Library's planned rows: one
  of them waits on a capability this slice adds. Demo: you can run a command as a stage and be warned when it changes
  other files.
- **4, loops.** Adds `on_fail`, `max_iterations` and `on_exhausted`. Needs 3a. Re-check the Library's planned rows:
  one of them waits on a capability this slice adds. Demo: you can send a failed stage back to an earlier one, with a
  limit.
- **5, human gates.** Adds the stage kinds `human_review` and `human_input`. Needs 1g. Re-check the Library's planned
  rows: one of them waits on a capability this slice adds. Demo: you can pause a run for an approval or an answer in
  the canvas.
- **6, parallel stages.** Adds `stages[].parallel`. Needs 1g. Demo: you can run the review passes at the same time.
- **7, reuse.** Adds the stage kind `uses`, to include or extend another workflow. Needs 2. Re-check the Library's
  planned rows: one of them waits on a capability this slice adds. Demo: you can build one workflow from another.
- **8, layers and patches.** Adds `renamed_from` and `required` and the patch layers. Needs 7. Demo: you can change a
  shipped workflow without copying it.
- **9, canvas patch editing.** Needs 8. Demo: you can edit a shipped workflow in the canvas and save a patch. D12
  rejects edit operations and this slice plans them, so one of them changes first (see
  [follow-ups](#follow-ups-for-the-design)).
- **10, customization in chat.** A skill that adapts a workflow. A workflow written by the chat is untrusted until the
  user confirms it. Needs 8. Demo: you can ask the agent to change a
  workflow and get a patch.
- **11b, later ports and `fallback_sop`.** Adds the remaining SOP ports and the `fallback_sop` key. Needs 11a and slices
  2 to 7. Demo: you can run another SOP as a workflow, and fall back to the SOP on a harness with no workflows. The
  ports written so far are in [slice 11b](#slice-11b-later-sop-ports).
- **12, runner-only features.** Adds `runner_options`, conditions, per-item stages, a budget and worktrees.
  Needs 4 and 6. Re-check the Library's planned rows: one of them waits on a capability this slice adds. Demo: you can
  cap a run's cost and isolate a stage in a worktree.
- **13, planned keys.** Adds the [slice 13 keys](workflows-spec.md#planned-keys-slice-13). Needs 2. Demo: you can set a
  stage's `effort` and `model` tier.
- **14, exports.** Adds `flow build`, `targets`, the Kiro and Claude renderers, the final verify step, the feature
  matrix and its test, and the conformance check against both tools ([exports note](workflows-exports.md)). Needs 2 and
  3a. Demo: you can run `flow build hello-plan` and run the Kiro and Claude files natively. Cut into 14a Kiro, 14b
  Claude and 14c conformance.

## Definition of done

A step is done when all of these hold:

- The subset table is raised: the build slice constant moves, and the one-slice-per-key test passes.
- Tests pass: unit, functional with the fake harness and, for canvas changes, Playwright.
- The canvas shows nothing the engine does not honor.
- The demo works with the fake harness, and once by hand on each real harness the step adds.
- Docs and an example file ship in the same change.
- Contract tests pass: `npm run api:lint`, the drift test, and the stub test suite against the real server once 1g
  exists.

## Follow-ups for the design

Edits that other docs need so nothing is left dead.

- The spec's canvas-contract requirements do not say how `getRun` reports check results. Slice 3a needs that answer.
- The stub reads no files, so it cannot raise `INVALID_VALUE` for a missing `prompt_file`. Decide in 1a whether the
  stub checks only the path rules, and say so in the contract.
- `cli/README.md` changes in 1c (the `flow` commands) and in 1e (the `77` row), as [the
  spec](workflows-spec.md#commands-and-exit-codes) says.
- `README.md` of `workflow-canvas/` says the only harness is `kiro-cli` and lists a base format. It changes in 1a.
- D12 and slice 9 disagree about edit operations. Resolve before slice 9.
