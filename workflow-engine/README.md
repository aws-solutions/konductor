<!-- SPDX-License-Identifier: Apache-2.0 -->

<div align="center">

<img src="../docs/assets/konductor-workflows.svg" alt="Konductor workflows mark: the Konductor K tile joined to three stage cards" width="300" />

# Workflow engine

**The Rust code that checks and runs Konductor workflows.**

</div>

> [!NOTE]
> **Preview.** Workflows are a preview feature. The workflow format and the
> engine can still change between releases.

The engine reads a workflow file, checks it against the rules in [the specification](../docs/design/workflows-spec.md)
and runs it, one stage after another. The design is in [docs/design/workflows.md](../docs/design/workflows.md).

## Start here

Build and test the engine, then check a shipped recipe with the CLI that uses it:

```bash
cd workflow-engine
cargo test --locked
cd ../cli/konductor-rs
cargo run --locked -- flow check library/k-plan
```

The crates need Rust 1.89 or later. [Build and test](#build-and-test) has the full set of checks.

## Contents

- [How it fits together](#how-it-fits-together)
- [Crates](#crates)
- [ACP harnesses](#acp-harnesses)
- [Keys and slices](#keys-and-slices)
- [Reading agent definitions](#reading-agent-definitions)
- [Build and test](#build-and-test)

## How it fits together

```mermaid
flowchart LR
    CLI["konductor flow<br/>(cli/konductor-rs)"] --> AD
    PAGE["canvas page<br/>(workflow-canvas)"] -->|"HTTP on 127.0.0.1"| SRV
    subgraph AD["workflow-adapters"]
        SRV["canvas server<br/>(canvas/)"]
    end
    AD --> CORE["workflow-core"]
    classDef k fill:#7C5CFF,color:#ffffff,stroke:#7C5CFF
    classDef d fill:#0B0A12,color:#ffffff,stroke:#3DDC97
    class CLI,PAGE k
    class CORE,SRV d
```

| Part | Where | What it does |
| ---- | ----- | ------------ |
| `workflow-core` | `core/` | The format, the checks, the stage prompt and the runner. Does no IO. |
| `workflow-adapters` | `adapters/` | Everything that touches the world: files, the run store, the lock, trust, the harnesses and the canvas server. |
| `konductor flow` | `../cli/konductor-rs/` | The command. It takes both crates as path dependencies, owns the signal handlers and passes the run entry to the canvas server. |
| Canvas server | `adapters/src/canvas/` | What `konductor flow view` serves: the API of [the canvas contract](../workflow-canvas/api/openapi.yaml) and the built page. |
| Canvas page | `../workflow-canvas/` | The browser page. See [its README](../workflow-canvas/README.md). |
| Library recipes | `library/` | The workflows built into the binary (`adapters/src/shipped.rs`). |
| Examples | `examples/` | Example workflows. The engine tests check `hello-plan.yml`, and the CLI tests use the others. |

## Crates

### `core`

| File | What it holds |
| ---- | ------------- |
| `yaml.rs` | The YAML loader |
| `keys.rs` | The key table |
| `check.rs`, `diagnostic.rs` | The checks and the diagnostics |
| `limits.rs`, `rules.rs` | The limits, and the rules for names, versions and paths |
| `json.rs` | The stable JSON |
| `prompt.rs` | The stage prompt |
| `result.rs` | The stage result parser |
| `run.rs` | The run, stage and check states |
| `events.rs` | The events of a run: the event types, the rule that says which events a state lacks in a log, the stored line, the rules that clean a console line, and the tap a session gives its lines to |
| `runner.rs` | The runner, and the guard that stops a session when the repo tool configuration changed after the confirmation |
| `ports.rs` | The ports through which the world reaches the crate |
| `trust.rs` | The trust hash and its byte layout, the verdict on a `--trust` hash, and the summary the user reads before confirming |
| `checks.rs` | The checks that a stage names in `done_when` |
| `verify.rs` | Every check of a workflow, run once for `flow verify` |
| `check_data.rs` | The checks of `params`, `stages[].outputs` and prompt references |
| `evidence.rs` | The evidence of a stage: each declared output is new or changed |
| `input.rs` | Typed input to a running stage |
| `model.rs` | The resolved workflow, with defaults applied and prompt files read |
| `reference.rs` | What a user types to name a workflow |
| `report.rs` | Problems found while loading and checking, as diagnostics |
| `source.rs` | The port through which the core reaches workflow files |
| `source_map.rs` | Text positions: characters, bytes, lines and columns |
| `template.rs` | Stage prompt templates and their references |
| `time.rs` | UTC times of the contract, and the run id |
| `view.rs` | The contract's `WorkflowView` and `CheckResponse` |

`core/tests/purity.rs` fails the build if the crate reads a file, opens a socket, starts a process, reads the
environment, the clock or a random source, uses `unsafe`, or depends on a crate that is not in its allow list. The world
reaches it through ports: `WorkflowSource`, `Clock`, `Harness`, `ProcessLauncher`, `RunStore`, `RunLock`, `TrustStore`,
`Terminal` and `AgentCatalog` (`ports.rs`).

The runner records the process group of each running session in the run state. A new run ends the groups that a killed
owner left behind, and the members that still carry the session's marker (`runner.rs`, `sweep_abandoned`;
`sweep_session` is the call for a run that is still live and never looks for members). A harness that cannot get the
group recorded stops the session, because the callback that records it returns a `Result`.

`checks.rs` runs the checks that a stage names in `done_when` after its outputs are judged, through the launcher port. A
`file` check looks for a regular file. A `run` check starts a program with no shell, in the project folder, with a 10
minute limit and a one hour total for the run. The trust hash covers the workflow and the tool files, not the program a
check starts, so a `run` check can run a file that an earlier stage wrote. `run` and `done_when` are read from slice 3a,
which this build honors. `verify.rs` runs every check of a workflow once for `flow verify`, and gives the result to
write into the checks of a finished run.

### `adapters`

| File | What it does |
| ---- | ------------ |
| `file_source.rs`, `lookup.rs` | The file source, and the lookup of a bare name |
| `shipped.rs` | The workflows built into the binary |
| `run_store.rs`, `run_lock.rs` | The run store and the workspace lock under `.konductor/runs/` |
| `run_events.rs` | The in-memory hub of console lines |
| `clock.rs` | The system clock |
| `trust_store.rs` | The trust record `~/.konductor/trust.json` |
| `repo_config.rs` | The scan of the repo tool configuration files |
| `agent_catalog.rs` | The agent catalog, which reads the tools of a Kiro or Claude agent definition |
| `terminal.rs` | The terminal |
| `launcher.rs`, `members.rs` | The process launcher, and the end of a group that lost its leader |
| `kiro_harness.rs` | The `kiro-cli` harness |
| `claude_harness.rs` | The `claude` harness |
| `acp_*.rs` | The ACP harnesses (see [ACP harnesses](#acp-harnesses)) |
| `fake_harness.rs` | The `fake` harness, for tests only |
| `project_files.rs` | The project files that a stage's evidence looks at |
| `harness_choice.rs` | Which harness a run may use |
| `canvas/` | The canvas server |
| `marker.rs` | The session marker in a launched program's environment |
| `process.rs` | This process's PID and start time, for the lock and the run state |
| `stop.rs` | The `stop` marker file that asks a run's owner to end it |

**Lookup.** A bare name is looked up in `.konductor/workflows/` of the project, then of the home folder, then among the
workflows built into the binary. `shipped.rs` embeds the files of `library/`, works out whether this build can read
each, and is held to the canvas stub's table of the same rows by `workflow-canvas/api/library.json`.

**Run store.** Each run has a folder under `.konductor/runs/`.

- Each state write also appends the stage changes and the end of the run to `events.jsonl` in the run folder, after the
  state. The next state write of the run completes a log that a crash cut short. The log is for display, so no decision
  reads it.
- A start also writes the exact bytes it hashed for `workflow_hash` to `workflow.yml` in the run folder, and every param
  value to `params.json` (mode 0600, never logged), both before the first state.
- A read of `workflow.yml` refuses a link, a non-file, a file over the size limit of a workflow and text that is not
  UTF-8. It also refuses a name that was swapped for another file between the look and the open, which every read of a
  regular file in the run store checks, `state.json` included.
- Each stage whose session ended with something to keep writes its prompt, what it streamed (assistant text and tool
  calls, on `claude`), its final message, standard error tail and notes, cleaned as best effort, to
  `stages/<index>-<stage>.jsonl` in the run folder, through no link. A pass after the first of a stage in a loop body is
  `stages/<index>-<stage>.<pass>.jsonl`. A start removes `stages/` from all but the newest 20 runs.

**Console lines.** A harness gives the lines of a session to the hub (`run_events.rs`) through a console tap. The hub
redacts, cuts and numbers them with the stored events and keeps them for a bounded time. A token of 20 or more letters,
digits and `+ / _ -` that holds a digit and a letter is hidden even when it is an id or a git hash. A token with a `/`
is hidden only when it also mixes upper case, lower case and a digit, such as `/Users/jsmith/Documents/MyProject2/src`,
because a real secret has the same shape.

**Process launcher.** `launcher.rs` starts a program as the leader of its own process group, under the system `timeout`
(or `gtimeout`) when one is on `PATH`, so that the limit outlives the owner. It runs it directly with a warning when
there is none. It keeps the tail of its output and of its standard error, stops it at a deadline or when the interrupt
flag it was given is set, and ends a group with the system `kill` program. The CLI crate owns the signal handlers, so
this crate has no signal handler and no `unsafe`. On Linux it ends the members of a group that lost its leader by the
marker in their environment (`members.rs`, which holds each process through a pidfd, `rustix` wrapping the calls).

**Harnesses.**

- `kiro_harness.rs` runs one headless Kiro CLI session for each stage and passes no `--trust-tools`, so the agent file
  alone says what may run without asking.
- `claude_harness.rs` runs one headless Claude Code session for each stage. It maps the agent's `tools` to
  `--allowedTools` rules and reads its stream-json output line by line into console lines and stage records, never a
  tool result. For a `typed_input` stage given a `StageInputs` (`core/src/input.rs`) it takes the prompt and typed
  messages on standard input, one turn at a time.
- The ACP harnesses (`acp_harness.rs`) run one ACP adapter for each stage (see below).
- The `fake` harness replays scripted replies and is for tests only. A script entry may have `writes`, a list of files
  the session writes, so a test can show a stage that leaves its declared outputs behind. `writes` makes the fake
  harness write files, so a script is code you run.
- `harness_choice.rs` decides which harness a run may use: the name given, or else the one runner harness that the
  install index records, which the CLI reads and passes in.

**Project files.** The project files that a stage's evidence looks at (`project_files.rs`) are looked at without
following a link. An output path may not go through a link, so a monorepo with `docs -> ../shared/docs` must declare the
real path, and a link, a folder or a pipe at an output counts as not there.

### The canvas server

The canvas server (`canvas/`) is the HTTP adapter. It adds no port to the core.

- It binds `127.0.0.1` only. It answers the operations of [the canvas contract](../workflow-canvas/api/openapi.yaml)
  from the checker, the file source and the run state: all 20 operations, the workflow library included, which it takes
  from the table built into the binary. The session lists them all in its `capabilities`.
- It serves the built page with a `Content-Security-Policy` header that has `frame-ancestors 'none'`.
- It uses the standard library only: one thread for each connection, at most 32 open at once, a request line of at most
  8 KiB, a header block of at most 32 KiB with at most 64 headers, and a body of at most 1 MiB.
- Each connection has deadlines counted from its accept: 2 seconds to send a first byte, 5 for the request line and
  headers, 15 for the whole request, and 15 to write the answer.
- When 32 are open, a new connection closes one, in this order:
  1. the oldest with no token, more than a second old
  2. the oldest being sent a page
  3. the oldest with no token
  4. the oldest still sending a request body with a token

  A request whose body has been read is never closed. If every connection is at work, the new one is refused. A local
  process with no token can therefore not hold the slots with idle sockets or stalled bodies, and a client with a token
  can send a large save slowly. A local process that opens more than about a thousand connections a second can still cut
  a page that is being sent, which a reload gets back, and it cuts no API call.
- A save syncs the folder it wrote into, and a sync that fails is logged and not reported, since the file is already in
  place.
- It checks the `Host` and `Origin` of every call, trades a one-time launch code for a session token, and compares
  secrets in constant time.
- A run starts through a `RunEntry` that the command passes in, so the server holds no trust or harness code. `getRun`
  ends a run whose owner is gone by the dead-owner rule.
- `getRunWorkflow` returns the copy of a run's workflow with `changed`, which compares the hash of the workflow in the
  run's `scope` to the run's `workflow_hash`. A run with no copy is 404 `workflow_not_kept`, and a copy that does not
  hash to `workflow_hash` is 500 `io_error`. The workflow is found by `Lookup::find_in` with the `project_root` and
  `home` of `CanvasConfig` and its built-in table, as `flow verify` finds it, so a run of a user or built-in workflow is
  not compared with a project file of the same name. A state with no `scope` is looked up as a bare name, and an unknown
  `scope` reads as changed.
- `getStageOutput` (`canvas/stage_output.rs`) finds the stage by name in the run's own stages, makes the file name from
  its place and the name the run keeps, and reads whole records from a byte offset through no link. A stage with no file
  is 404 `no_output`.
- `getRunEvents` (`canvas/events.rs`) merges the stored events of `events.jsonl` with the console lines of the hub, and
  answers up to the hub's snapshot so no stored event is skipped. It holds a poll in its connection's thread for up to
  25 seconds, with at most 2 waiting polls for a run and 4 in all (`CanvasConfig` fields), checking every few seconds
  that the owner of its run lives.

To use another transport, replace `canvas/http.rs` and `canvas/server.rs` and keep the functions in `canvas/api.rs`.

## ACP harnesses

`kiro-cli-acp` and `claude-acp` run a stage in an adapter that speaks the Agent Client Protocol, version 1, over the
adapter's standard input and output. The parts are:

- `acp_frames.rs` cuts the adapter's output into newline-delimited frames of at most 4 MiB.
- `acp_client.rs` is the conversation: `initialize`, `session/new`, `session/prompt`, the updates and permission
  requests that come while the agent works, and `session/cancel` at the time limit. It runs over a `Wire` trait, so its
  tests use no process. The agent's message is the text of its `agent_message_chunk` updates, of which the last 1 MiB is
  kept. Any other update is dropped, because updates are display data and never evidence. The deadline is checked before
  every frame, so an adapter that keeps sending updates cannot extend the time limit. A frame that is too long, is not
  JSON or answers a request that was not asked ends the stage with the cause. So does a request of the adapter whose id
  is not a number or a string of at most 256 bytes, more than 1000 requests of its own in one stage, a permission
  request for another session, and a change of the Claude permission mode away from `default`.
- `acp_permission.rs` answers `session/request_permission` from the allow rules of the agent file. A rule that names the
  tool allows the request through its `allow_once` option, chosen by `kind` and never by option id. Nothing else is
  allowed: `allow_always` is never chosen, a request that offers no one-time option is refused, and a rule narrowed in a
  way the matcher does not know (a Kiro rule scoped to some commands, or one with a deny rule beside it) matches
  nothing, and so does a name that starts with `-`. A rule that ends in `_*`, `/*`, `:*` or `.*`, as in
  `mcp__server__*`, is a prefix rule, and a `*` anywhere else matches nothing. The CLI harnesses have no matcher of
  their own: they hand the rules to Kiro or to Claude Code, which read them. A refusal ends the stage as
  `SESSION_FAILED` with the tool in the message, and the run halts. The agent file is the only source of allow rules
  that the runner uses. Kiro sends a permission request only when its own policy did not allow the tool, and the harness
  then answers from the agent file alone. Kiro also holds rules of its own, in its user and workspace permission stores
  and in what a user chose to always allow, and applies them without a request. Konductor does not read those stores,
  so a tool that one of them allows can run with no request and no mention in the agent file.
- `acp_process.rs` starts the adapter with `SystemLauncher::spawn_piped`: its own process group, piped input and output,
  and the group and start time recorded through the same callback as `launch`, so the sweep of a killed owner ends it. A
  reader thread and a writer thread keep every wait bounded by the time limit. Frames that wait for the client are
  bounded by bytes (8 MiB), so a fast adapter is slowed by the pipe, and so is what waits to be written to the adapter
  (1 MiB). Like a launched session, the adapter runs under `timeout` where there is one: that program is the group
  leader and the one whose start time is recorded, and its limit is set beyond the owner's own cancel, wait and group
  end, so these come first while the owner lives and the limit still ends the group if the owner is killed. The record
  carries that deadline. Without `timeout` the adapter runs directly. The group is ended on every path, and the adapter
  gets the environment of this process as it is. If the callback that records the group fails, the adapter is stopped
  and the stage does not start. A launcher given an interrupt flag passes it on: on Ctrl-C, SIGTERM or SIGHUP the
  conversation ends at once with no `session/cancel`, and the group gets the terminate signal, the grace period and the
  kill, as for the CLI harnesses. The last 4 KiB of the adapter's standard error are kept for the terminal and cut to
  printable lines under a failure line.
- `acp_harness.rs` implements `Harness` on the agent file that the catalog finds. One adapter runs for each stage and is
  ended when the stage ends. The agent file is hashed before the adapter starts and after the stage, and a stage during
  which the adapter rewrote the file fails. Every refusal names the agent file as the trust summary shows it, with the
  reason: a denied permission names the file whose rules decided it, and a rewrite says whether the file is gone or its
  content differs.

A link to an agent file counts as that file, as in the config scan. Some Kiro CLI builds, 3.5.0 among them, rewrite a
writable agent file at the start of a session, so on them every `kiro-cli-acp` stage fails with this message. A
read-only agent file in a read-only `.kiro/agents` folder avoids the rewrite. The check detects the rewrite after the
stage. It does not prevent it.

The harness reports a session as timed out only when the stage limit passed in the conversation, because the runner
treats that verdict as the whole of the time limit. An adapter that exits with 124 or 137 early is a failed session, and
so is every other end. The message text keeps its last 1 MiB, which is where the result line is, and that is the amount
the runner reads. The Claude harness keeps the first 64 KiB and the last 16 MiB of a JSON reply, because its `result`
comes before the usage fields, so a long reply is read from its start. The ACP message text has its result line at the
end, so only the last 1 MiB is read and no head is kept.

The agent is chosen the way each adapter allows, and the answer to `session/new` has to name it, or the stage fails.
Kiro's V2 engine takes `--agent <id>`, and its V3 engine takes the agent as the session mode in `_meta.kiro.modeId`.
Claude's adapter takes `_meta.claudeCode.options.agent`, and the runner also passes `settingSources: ["project"]`, so
the user's settings and the local settings, which can hold allow rules the agent file does not, are not read. It sets
the permission mode `default` before the first prompt, because the adapter starts in `auto`. A session that does not
confirm the mode never gets the prompt.

The tests run a scripted ACP agent, `adapters/tests/common/fake_acp_agent.sh`. The engine's `adapters/tests/acp.rs` runs
it through the harness, and the CLI end-to-end tests put the same script on `PATH` under the name of an adapter. The
adapters are checked against the real programs by hand.

Two environment variables shorten the limits of an ACP stage for a test: `KONDUCTOR_ACP_TEST_LIMIT_MS` caps the stage
time limit (30 minutes) and `KONDUCTOR_ACP_TEST_GRACE_MS` sets the wait after `session/cancel` (10 seconds). The
`konductor` binary reads them in debug builds only, so a release build ignores them, and they can only make the limits
shorter.

The golden files of the stage prompt are in `core/tests/golden/`. They hold the exact text, with no final newline.

`examples/hello-plan.yml` is the example that the tests check. `tests/canvas/` runs the server on a loopback port with
the fake harness, and `tests/corpus.rs` checks the workflow files in `workflow-canvas/api/corpus/`, which the stub's
tests read too.

## Keys and slices

`core/src/keys.rs` has the one table that tags every key with the slice that adds it. A build at slice N honors the keys
of slices 1 to N, except the slices in `SKIPPED_SLICES`, which hold keys that no engine code or canvas control serves
(3b). A key of a later or skipped slice is `NOT_SUPPORTED_BY_THIS_BUILD`, and a key that no slice plans is
`UNKNOWN_KEY`. The message is plain, and the slice is in the `slice` field of the diagnostic. `BUILD_SLICE` is the slice
of this build. To add a slice, raise `BUILD_SLICE` and add the code that reads its keys.
The `preview-slice-5` cargo feature (core, adapters and the CLI) raises `BUILD_SLICE` to 5 and reads the gate keys
(`human_review`, `human_input`). A release build leaves it off. With it on, `flow check` accepts a gate file and `flow run` asks its gates at the terminal
(`adapters/src/gate_terminal.rs`). The canvas of `flow view` shows, runs and answers a gate: the run waits, and `answerStage`
(`adapters/src/canvas/answers.rs`) gives the answer of a person to the runner, which writes the files.

## Reading agent definitions

The trust summary of `konductor flow` shows what the harness lets an agent run without asking, and for that the adapters
read the agent file the way the harness does (`adapters/src/agent_catalog.rs`). The user-facing rules are in [the CLI
README](../cli/README.md#flow). This section holds the edge cases. The Claude front matter is read by a small reader of
top-level keys and not by a YAML parser. Wherever the reader cannot be sure what the harness reads, it fails closed: the
file is an unreadable candidate, and the tools are not shown.

### The `tools` value

A `tools` list is shown as `tools: unreadable` with the reason when it has an item outside `A-Z a-z 0-9 _ * : . -`
(other than the `Agent(a, b)` form), such as `Bash(git status)`, a quoted item in a `[...]` list, or an indented line
after a `tools:` value that has text on its own line (`tools: Read` then `  , Write`), which the harness reads as a
longer list. A list with the item `*` grants every tool and is shown as `*` alone. An empty list, `tools:` with no items
or `[]`, pre-approves no tool. The items of a block list may be indented or start in column 0 right under `tools:`, as
installed agent files write them, and the list ends at the next key. A column-0 `- item` under any other key, or after
an indented item, makes the file unreadable. None of this changes the trust hash.

A Claude agent file with `memory: user`, `project` or `local` gets Read, Write and Edit from the harness besides its
`tools` list. YAML writes those values in many forms (quoted, with an escape, an alias or a tag, a block scalar, after a
tab and a comment, or on the next line), so when the file has a `tools` list and a `memory` key, the tools are shown as
unreadable unless the value is a plain word of letters that is not one of the three (`memory: none`). `memory` is listed
on the "also sets" line. An install record never exempts a markdown file that has a `memory` key.

### Which file declares the agent

Claude Code identifies an agent by the exact `name` in the front matter of the `.md` files under `.claude/agents/` and
its subfolders (a link to a regular file counts as that file, as in the scan of the tool configuration), with no
trimming and no case folding. Only that `name` key declares an agent: the id in the body, in a comment, in another key's
value or in a file name does not. A file with no front matter or no `name` is not an agent. One rule covers the forms
this build cannot read: when the front matter is not fully readable (a quoted key, a space before the colon, an indented
root mapping, a `{...}` front matter), or the plain `name:` value is double-quoted with a backslash escape, the file is
an unreadable candidate if the text that may hold a `name` key mentions the id, either as written or once `\x`, `\u` and
`\U` escapes are decoded. So is a file whose `name:` value is the id followed by a tab and a comment (`name: <id><TAB>#
x`), and a file with an alias (`*n`) in a `name` entry or in any entry whose key this build cannot read (`"name": *n`,
`name : *n`, `<<: *n`) when the id is anywhere in the front matter. A double-quoted value continued at column 0 is read
as one text. A line break other than a line feed or a CRLF pair (a lone carriage return, U+0085, U+2028 or U+2029) makes
the front matter unreadable when it mentions the id, and so does an opening `---` line this build does not take (a byte
order mark, a blank line first, `---yaml`). A `---` anywhere in the front matter but on the closing line of its own
(inside a value, a comment or an indented block) does the same, because a reader may end the front matter at the first
`---`. The id counts only when it is in the front matter, up to that first `---`: another agent's file that names the id
in its body, or in a description after a `---`, is not this agent and is not unreadable. A value with two hyphens in a
row (`a--b`) is not affected. An install record never exempts such a file in the config scan. A byte that is not UTF-8
in an agent file reads as U+FFFD, so the file is still looked at. It is then shown as `tools: unreadable` instead of the
home folder's agent. A plain name that is another agent, such as `<id>-helper`, or a comment that names the id on
another agent's `name` line, is not this agent and is not unreadable. A front matter this build reads in full, with no
`name`, is not an agent, even if its `description` mentions the id. In the nearest folder that has the id, two files
that declare it, or a declaring file whose name is not `<id>.md`, make the agent unknown: `flow run` and `flow trust`
exit `77` with the code `tool_config_unreadable` and name the agent, whatever `--trust` or `--yes` says, while `flow
check` still prints the hash. A file that declares another name blocks nothing.

### Kiro agent files

Kiro CLI 2 loads the top-level `.kiro/agents/*.json` files. Kiro CLI 3 also loads `.json` files in subfolders and `.md`
files at any depth, dotfiles included, and a markdown file's id is its front matter `name`, or its file stem when there
is none. This build cannot tell which engine a run uses, so it looks at all of them, as deep as the config scan goes. A
markdown agent is shown with unknown tools, and one that opens a front matter block with no `name` and the id for its
stem is an ambiguous candidate, as is one whose front matter cannot be read in full and may name the id. Kiro ends the
front matter at the first line that starts with `---` (`----`, `---x` and `--- # c` end it too, an indented ` ---` does
not), so a `---` inside a line is ordinary text and the `name` after it counts. A markdown file with no front matter
block, such as the prompt file of a JSON agent (`<id>.md` or `prompts/<id>.md`), is not loaded by Kiro and is not a
candidate. A subfolder `.json` file follows the rules below.

Kiro CLI loads a `.json` agent file that a strict JSON reader refuses: a trailing comma, `//` or `/* */` comments, a
repeated key, nesting of up to 127 levels, and invalid UTF-8 inside a string it ignores. This build reads such a file
leniently to find the id: it accepts nesting up to 128 levels and a repeated key that it does not read (`name` and
`allowedTools` repeated are not accepted, as the two Kiro engines disagree about them, and neither is a number too large
for an f64, such as `1e999`, which both engines refuse). A file that is not UTF-8, does not parse or repeats one of
those keys is never shown as a definition. When its text mentions the id, as written or once the JSON escapes are
decoded, it is an ambiguous candidate whatever its file name is. An `<id>.json` that is an object with no `name` (or
only `Name`, or `{}`) is an ambiguous candidate too, because Kiro 3 takes the file name for the id then.

## Build and test

```bash
cd workflow-engine
cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked
```

The crates declare `rust-version = "1.89"`, the first release with `File::try_lock`, which the workspace lock uses.

The checks of the `claude` harness against the real Claude Code are opt-in, because each one starts a session and spends
model time. A plain `cargo test` skips them with a message. To run them:

```bash
KONDUCTOR_CLAUDE_CONFORMANCE=1 cargo test --test claude_conformance -- --nocapture --test-threads=1
```

Each check works in a temporary project with its own `.claude/agents` and `.claude/settings.json` and a temporary
`CLAUDE_CONFIG_DIR`, so your own settings are not read. `KONDUCTOR_CLAUDE_PROGRAM` names another program than `claude`.
