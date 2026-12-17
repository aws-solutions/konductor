# Changelog

All notable changes to Konductor are documented here.

This changelog follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Entries are consolidated per release,
not per individual commit.

Skill, agent and SOP names in an entry are the names they had when the entry was written. The
entry that renames or removes one says so, so an old name in this file is history, not a live
reference.

## [Unreleased]

### Added

- The workflow canvas page opens its trust dialog as soon as Run is pressed on a recipe that is not trusted, when
  `flow view` can ask about it in its terminal. The dialog, titled "Trust this recipe to run it", says to answer `y` in
  the flow view terminal (it waits about 12 seconds), then names the second way: run the command in a terminal in the
  project folder the header shows, then press Run again. The start is sent all the same. It closes when the start
  answers with a run, turns into the refused dialog when the start answers `trust_required` or `trust_declined`, and
  closes with that answer's own message for any other answer. Every refused dialog shows the server's reason, one
  line that names the ways to go on, and the command once, with Copy, Close and Run again. The line comes from the
  `reason` of the error body, not from the server's sentence: after a timeout it says that Run again asks, after a pause
  or while a run is using the project it says to press Run again, and while `flow view` is stopping it says to start it
  again and shows no command; a body with no `reason`, or one the page does not know, gets the command-only line.
  "This page cannot trust a recipe." shows once, last. The note after Start from Library and the review step of New
  recipe name both ways to trust: press Run and answer `y` in the flow view terminal, or run the command, which has a
  Copy button. Pressing Run itself after a question reads the trust afresh, as Run again does. On the Runs place, a trust refusal ends with "press Resume again". A
  trusted recipe, a
  recipe the terminal cannot ask about, a file saved since it was read, and a server that sends no `trusted` field open
  no dialog before the answer. The page still cannot grant trust, and no route, `Host` or `Origin` check or token
  changed.
- The workflow canvas API tells the page whether the open recipe is trusted before Run is pressed. A workflow document
  (`getWorkflow`, `openWorkflow`, `createWorkflow`, `copyLibraryWorkflow` and `getLibraryWorkflow`) gains the read-only
  booleans `trusted` and `can_ask_trust`. `trusted` is true when the stored bytes would start with no trust question,
  read from the same assessment, hash and record that `POST /api/run` uses. `can_ask_trust` is true when `flow view` can
  ask a person in its terminal now. They are hints, and `startRun` decides again. No call grants trust, nothing new is
  written and there is no new route (contract version 1.39.0).
- After a trust question in the `flow view` terminal times out, Run again asks about the same bytes at once. The
  10 second pause now applies only to a question about other bytes, and Ctrl+C or a closed terminal still pause every
  question. The pause, the cap of three and a decline each give their own `trust_required` or `trust_declined` text.
  The cap and a decline last until `flow view` restarts, not until the page is reloaded, and the texts say so. Each text
  gives only the reason, and the `fix` of every trust refusal names the command to run in a terminal in the project
  folder, then press Run again. A decline carries that `fix` too, and holds for the bytes that were refused, so a changed
  file is asked about again. A question that ends with Ctrl+C or the end of the terminal's input no longer says "The
  server is stopping."; it says the question ended before an answer and that nothing was trusted, and a stop of the
  server while a question is open says that `flow view` is stopping. The terminal says the same in its own words: after
  a yes "The run starts on the page.", after a timeout that Run asks again, after a no that `flow view` does not ask
  again until it restarts, and once, when the third refusal reaches the cap, that no more questions come.
- The user guide has a Workflows (Preview) chapter: run a recipe from the terminal, and use the canvas.
- The published HTML user guide has the Workflows (Preview) chapter too.
- Release builds carry the canvas page, so an installed `konductor flow view` opens it.
- `konductor flow view <name> --port <n>` listens on port `n` of `127.0.0.1` instead of a port the system picks, for use
  over `ssh -L` on a remote host. The address is always `127.0.0.1`, and there is no flag to change it. A port that cannot
  be bound exits `74` and names the port, before the trust question is asked. `0` and anything that is not 1 to 65535 is a
  usage error (`64`). The launch code, the `Host` and `Origin` checks and the session token do not change. No contract
  change.
- `konductor flow view` with no name starts the server with no workflow open: nothing is looked up and no trust
  question is asked. The session leaves out `root`, `getWorkflow`, `saveWorkflow`, `checkWorkflow` and `startRun` answer
  409 `no_workflow_open`, and `listRuns` answers an empty list, until a workflow is opened, copied or made (contract
  version 1.30.0).
- The workflow canvas page opens on its start screen when the server has no workflow open, with no recipe to keep
  editing and the recipes of the project listed to open. A reload goes back to it until a recipe is opened.
- `workflow-canvas/`, a browser UI for designing and running workflows (Vite, React, Cloudscape), with CI.
- Playwright end-to-end tests and screenshots for `workflow-canvas/`, run in CI.
- HTTP API contract for the workflow canvas (`workflow-canvas/api/openapi.yaml`), checked by `npm run api:lint`.
- Stub API for the workflow canvas (`npm run stub`, `npm run dev:stub`); `WC_API_TARGET` points the page at a real server.
- The Designer tab draws the workflow as a read-only graph.
- The Designer says when a pasted launch address is refused, and shows error names as code instead of in backticks.
- Pasting a launch address into the open tab opens the new workflow without a reload, fitted to the canvas, and keeps the open one if the code is refused.
- Reloading the canvas page resumes the open workflow from a session kept for the tab; a restarted server asks for a fresh launch address.
- A spent launch address in the tab falls back to the kept session and says so, and a first load that failed, of an opened or a pasted address, can be retried with a reload.
- The workflow canvas API contract says where the session token may be kept (`sessionStorage` only) and requires the served page to send a `Content-Security-Policy` header with `frame-ancestors 'none'`.
- The workflow canvas uses the Konductor docs theme, with light and dark modes, and system colours in forced-colors mode.
- The Execution tab runs the workflow and shows live node states.
- A launch code trade that gets no answer shows "Still waiting for the server" with a way to stop, and ends with an error after 120 seconds.
- A workflow can declare `params` and a stage can declare `outputs`, and a prompt can refer to them with `{run.<param>}` and `{<stage>.<output>}`. A stage passes only when each declared file is new or changed, or else it is blocked with `OUTPUT_MISSING` or `OUTPUT_UNCHANGED`. `\{...}` writes a reference as text. A goal `default` longer than 2048 characters is now `INVALID_VALUE`; an older engine had no limit on it, so a file with a long default goal that is always run with `--goal` was accepted. `flow show` lists the `outputs` of a stage in the order of the file.
- A workflow can declare checks in `intent.accept` (a `file` check, or a `run` check with a command and its arguments) and a stage can list them in `done_when`. A stage passes only when its checks pass, in order, and is otherwise blocked with `CHECK_FAILED`, `TIMEOUT` or `SESSION_FAILED`. A workflow with a `run` check asks for confirmation in every scope, and the summary shows each command whole.
- `konductor flow verify <run-id>` runs every check of the workflow of a run and says `passed`, `failed` or `unverified`. It records the checks that passed as `verified` in the state of the run, asks for the same confirmation as `flow run` (a yes is not kept as trust), holds the workspace lock while it works, and a `flow run` or a start from the canvas is refused meanwhile. Before it reads the run, it ends every run that a process that is gone left `running`.
- `konductor flow run --param name=value` gives a run the params that its workflow declares, and the canvas run takes them too. A run is refused before it starts when a param is undeclared, missing, too long or holds a NUL character.
- The Designer tab edits stages (agent, rename, add, delete) and saves with checks while typing.
- The workflow canvas contract and stub read the first-release workflow format and name the slice of a key they do not read yet. The contract also covers stage evidence, trust and one run per workspace; `STUB_WORKFLOW` picks a stub fixture for each answer of a run.
- The workflow canvas saves a stage change in place and keeps every other key of the file. It refuses, with the
  reason, a change it cannot write in place, shows the reason of a blocked stage, opens a dialog with the
  `konductor flow trust` command when a Run needs trust, and shows the harness as the server names it, `claude` and
  `fake` included. When the server no longer knows the session, the page tells the user to start `flow view` again.
- The workflow canvas edits the `prompt` of a stage in a text area with a character count, writes it in place with the
  `yaml` parser so that only the bytes of the value change (a `>-` block scalar included), refuses with the reason a
  prompt that would not read back as typed, shows a `prompt_file` read-only, and says that saving a prompt ends trust.
  `yaml` is now a dependency of the page.
- The adversarial pull request review workflow is built into the binary. `flow check`, `show`, `run` and `trust` find it
  as `library/k-adversarial-pull-request-review` and, after the project and user folders, by its bare name. It cannot
  run until the build reads all its keys. `flow view` still refuses it. A project or user file that was passed over
  (a link, over the size limit, not UTF-8) and has the name of a built-in workflow is now a usage error (exit 64) for
  every command that looks the name up, where it used to fall through. The trust record of a built-in workflow is keyed
  by `library/<name>`, so a project file with the same stem keeps its own.
- The canvas server serves `createWorkflow`. A new file is written to the project's workflow folder without replacing
  anything, becomes the root of the session, and starts untrusted unless these exact bytes were confirmed under this
  name before. A session with no project folder answers 409
  `no_project`, a new error code of the canvas contract (version 1.17.0).
- The canvas server serves the workflow library: the list, a read-only entry and a copy into the project. A copy is made
  by the same write as a create. The list comes in the order of the names. A row whose text this build cannot read is
  listed as planned, with its reason, and a copy of it is refused with 422 `not_available`. `flow view` of a ready
  built-in workflow says it can be copied from the Library page, and of a planned one says why it waits. The canvas
  contract states these rules in version 1.17.7.
- `konductor flow check` and `konductor flow show` validate a workflow file and print its resolved form as JSON. The
  engine behind them is the Rust workspace in `workflow-engine/`, with its own CI.
- `konductor flow run <name> --harness fake` runs a workflow on the `fake` harness, which replays scripted replies. It is
  test-only: it runs no agent, and the last line of its runs says so. `--harness kiro-cli` runs each stage in a headless Kiro CLI session (V2 or V3, chosen from the agent
  file), started in the project root in its own process group, with the stage time limit and a kill after 10 seconds.
  The runner passes no `--trust-tools` and no `--trust-all-tools`: the agent file says what the session may run without
  asking.
  Without `--harness` the one runner harness in `~/.konductor/installs` is used, and with both or neither installed
  the flag is required. A stage whose agent Kiro CLI cannot see exits 64 before the first stage. A session is also
  ended when the owner gets Ctrl-C, Ctrl-\, SIGTERM or SIGHUP, and the run halts with exit 1. The session runs under `timeout`
  (or `gtimeout`), which holds the stage limit if the owner is killed with SIGKILL (the whole group ends only with GNU `timeout`); without either program the run
  warns once and the limit lasts only while the owner does. A session left running by an owner that was killed with
  SIGKILL is ended by the next run if its limit has not ended it (on Linux this includes the processes of a session
  whose group lost its leader, see the entry on the session marker). A failed session shows the last 4 KiB of its standard
  error on the terminal, never in the run state. `konductor doctor` checks the version of `kiro-cli` against the lowest
  version that was tested and warns when it is lower. `--harness claude` runs each stage in a headless Claude Code
  session (`claude -p --output-format json --agent <id>`) with an `--allowedTools` rule for each tool in the agent's
  `tools`, and `konductor doctor` checks the version of `claude` the same way. Each stage gets the stage prompt and passes on a valid `KONDUCTOR_RESULT` line, a blocked stage halts the
  run with exit 1, and the run state is kept in `.konductor/runs/`, which `.konductor/.gitignore` ignores. One run is
  active per workspace, and a second one exits 75.
- On Linux each launch of a session (and of a `run` check) carries a random marker in its environment
  (`KONDUCTOR_SESSION_MARKER`), and the run state records it with the process group. After a hard kill, the next run
  ends the processes of yours that still carry the marker and are still in the recorded process group, also when the
  group lost its leader (for example a background child after `timeout` ended), and prints a `note:` that names them.
  A process that carries the marker but is in another group, such as a tmux server or a build daemon that the session
  started, is listed with its number, command name and start time and is not ended, because you may have terminals in
  it. `flow run --end-leftovers` and `flow view --end-leftovers` end those too, when their start is the first to find the
  abandoned run; the canvas settle when it lists the runs never ends them, and the list is shown once. A process whose environment cannot be
  read is never touched and is counted in a `warning:`. A process that built a new environment is not found. macOS has
  no `/proc` and is not covered. A live stop never looks for members.
- `konductor flow trust <name>` shows what a workflow will run and records that you trust it, and `--revoke` removes the
  record. To confirm you type the first 8 characters of the trust hash, so a key pressed before the summary was on
  screen cannot confirm it. `flow run` asks before it runs a project workflow, or any workflow in a repository that has
  tool configuration files (`.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`,
  `.kiro/settings/mcp.json`, and the files under `.kiro/agents/`, `.claude/agents/`, `.claude/commands/`,
  `.claude/skills/` and `.claude/hooks/`). The tool configuration is read again before each stage starts, and a change
  halts the run. Without a terminal it exits 77 and names `flow trust` and `--trust <hash>` (also `KONDUCTOR_TRUST`),
  which must not come from a file the repository controls. `flow check` prints the `trust_hash`. A link to a folder, a
  folder over the scan limits, a file over 1 MiB or a name that is not UTF-8 in the tool configuration has no hash and
  refuses the run with exit 77, naming the path and the cause, whatever `--trust` or `--yes` says. A link to a file is
  read as a file. The record is `~/.konductor/trust.json`, and `flow trust` and
  `--revoke` exit 74 and name the file when it cannot be kept or changed. The tool configuration is searched from the
  current directory up to the git root, and the install manifest is read once, when the run starts. The manifest leaves
  out only a markdown file whose front matter is readable and has no key that carries a hook, an MCP server, a
  permission mode or a tool grant (`memory` is one), and never a script or any other file. A scan over 16 MiB, or with a
  link in place of `.claude` or `.kiro`, is refused. The refusal for a run with no terminal does not carry the hash.
  A Claude agent is
  found by the exact `name` in its front matter, and two files with that name, or a declaring file whose name is not
  `<id>.md`, refuse the run with exit 77. On `kiro-cli` the agent is looked for in the project root and then in the home
  folder, which is where Kiro CLI looks, and the summary shows that file. A front matter this build cannot read in full, or a `name` key in a form it cannot
  read (a quoted key, a space before the colon, an indented or `{...}` front matter, an escaped value, an alias,
  a tab before a comment after the id, an opening `---` line in another form, a line break other than a line feed),
  that mentions the id is shown as unreadable, not skipped. A name that is another agent, even one that contains the
  id, is not this agent, and neither is a file that names the id only in its body or after a `---` in the front matter.
  A Kiro agent is found by the `name` in its JSON, not by its file name, and two files with that name refuse the run. A
  Kiro file that does not parse, but mentions the id, refuses the run as well, as does a file named `<id>.json` with no
  `name`.
  A `tools` value that continues on an indented line is shown as unreadable, and an item `*` is shown as every tool.
  The summary names the file of each agent, the keys such as `hooks` and `mcpServers` that a
  Claude agent file sets (by name only), and `tools: unreadable` with the reason for a list it cannot read.
- `konductor flow view <name>` starts the canvas server in Rust on the loopback address and prints a launch address.
  The page that `workflow-canvas/` builds talks to it instead of the stub: the server checks and saves the workflow
  file, starts a real run on the harness, and answers `trust_required` with the command to run in a terminal. A save
  that changes the bytes leaves the trust record, so the next run needs `flow trust` again. `KONDUCTOR_CANVAS_DIR`
  names the folder of the built page. `workflow-canvas/api/corpus/` holds workflow files and their diagnostics that
  the stub and the Rust loader both check.
- - The canvas server answers `stage_fields` on the workflow, `listAgents` and `listRuns`, and its session reports
    `konductor_version`, `capabilities` and `limits`, so the page loads on the real server as it does on the stub.
    The `capabilities` of the session list all 14 operations. A run's state document keeps its `goal`, so `flow run --json`
    prints it too, and a run folder is made with mode 0700 and its `state.json` with 0600; a document from before reads
    with an empty goal.
- The workflow canvas reads the session's `capabilities` and greys the Library and New recipe with a plain reason on a server that does not serve them, instead of showing its 404.
- The Run view follows a run by reading `GET /api/runs/{id}` on a server that does not serve the event stream, so stage states and the end of the run still show.
- Each run folder holds `events.jsonl`, a log of its stage changes and its end, and `konductor flow view` serves it
  with the console lines of `kiro-cli` and fake sessions through `GET /api/runs/{id}/events`, a long poll that the
  page follows. Lines are kept in memory for up to 60 seconds after a run ends, for at most 4 finished runs, and are never written to disk. An `after` above the last event of a run that has ended
  gets 200 with no events and `finished` true, and the contract text and the stub now say so (contract version 1.17.9).
- A run in the list of `GET /api/runs` has `finished_at` (`null` while it runs) and `harness`, with the values that
  `GET /api/runs/{id}` gives for the same run, on the real server and the stub (contract version 1.17.10).
- A stage of a run read through `GET /api/runs/{id}` has `outputs`, the project-relative paths its result reported. It is
  empty until the stage passes, and for a run kept from before. A `stage_state` event with the status `passed` carries the same
  list. The server shows what the result reported and does not look at the disk (contract version 1.17.11).
- A run can be stopped by creating an empty `stop` file in its run folder. A stopped run is `halted` with exit code 1,
  and its stage is blocked with the new reason `STOPPED` (contract version 1.17.13). A program older than this reads
  such a run as unreadable and skips its stage events, so do not mix versions on one workspace while stopping runs.
- The canvas server can stop a run: `POST /api/runs/{id}/stop` saves the stop request and answers 202 with the run, and
  answers 409 `not_running` for a run that is not running, one whose owner is gone, or one whose workspace another run
  or check holds (contract version 1.17.14). The page reads the new reason `STOPPED` as "The run was stopped while this
  stage ran, or before it started."
- `konductor flow stop <run-id>` asks a run that is going on to stop, from a terminal: it saves the stop request in the
  run folder and exits 0, and the program that owns the run ends the session and halts the run. It exits 1 for a run that
  is not running, including one whose owner is gone, and 64 for a run id that is not a run of the project.
- The canvas session names its project folder, `GET /api/workflows` lists the project and user workflows, and
  `POST /api/workflow/open` opens one (contract version 1.18.0).
- The canvas top bar shows the project folder, and Open yours on the start screen lists your project and user recipes
  and opens one in Design.
- Nine more shipped workflows ported from agent SOPs: `library/k-comprehensive-search`,
  `library/k-context-gathering`, `library/k-pre-cr-critique`, `library/k-plan`, `library/k-verify`,
  `library/k-code-review-workflow`, `library/k-codebase-analysis`, `library/k-test-coverage-review` and
  `library/k-principal-engineer-design-review`. The canvas stub's Library lists each ported SOP as ready, and seven
  more as planned with a line saying what each waits for. The engine builds each into the binary and finds it as
  `library/<name>`. `k-verify` is the first with `intent.accept[].run` checks, which halt the run on the build,
  test or lint status the stage reports for itself.
- A run keeps the exact bytes of the workflow it started from in `workflow.yml` in its run folder, for runs started by
  `konductor flow run` and from the canvas alike, and `GET /api/runs/{id}/workflow` gives that text with `changed`, true
  when the workflow in the place the run started from (the project folder, the user folder or the built-in workflows)
  no longer has the hash the run recorded. A run from before has no copy and answers 404 `workflow_not_kept`
  (contract version 1.17.12).
- `library/k-code-cleanup` is listed as planned: it edits source, and nothing yet holds a run to the files it may
  change.
- The engine's built-in Library lists every row the canvas stub's Library lists, planned ones included, and a shared
  list keeps the two tables from drifting apart.
- `workflow-canvas/scripts/e2e-real.sh` also runs the canvas tests that save, on the temporary project it gives the real server.
- `npm run dev:real <konductor>` in `workflow-canvas/` starts the real server on a temporary project and the dev page against it.
- The canvas intent card opens its outcome for editing, and renaming a stage moves the `{stage.output}` references to it.
- A freshly opened canvas page asks how to start: Blank (name only), Copy from Library, Start from Library, or keep the opened recipe.
- A blocked stage keeps what blocked it as `detail` in the run state, secret-looking values hidden as a best effort, and the canvas API serves it.
- The canvas Output tab of a passed stage lists the paths the stage reported, when the server reports them.
- The canvas draws a past run from the recipe it used, on a server that serves it, and says when the saved one differs.
- `GET /api/runs/{id}` gives a run's whole goal as `goal`, on the real server and the stub (contract version 1.23.0).
- `konductor flow run --harness kiro-cli-acp` and `--harness claude-acp` run each stage in an ACP adapter,
  `kiro-cli acp` or `claude-agent-acp`, over newline-delimited JSON on its standard input and output (ACP version 1).
  Neither is ever chosen without its name, and the CLI harnesses stay the default. The runner answers each permission
  request from the allow rules of the agent file only, by the one-time option, and a refused request blocks the stage
  with `SESSION_FAILED` and names the tool. Rules that Kiro keeps in its own stores are applied by Kiro first. A session
  that does not run as the stage's agent fails the stage, and so does a stage during which the adapter rewrites the
  agent file. Kiro builds that rewrite a writable agent file at session start therefore fail every `kiro-cli-acp` stage,
  and a read-only agent file avoids it. For Claude Code the runner sets the permission mode `default` and reads project
  settings only. Ctrl-C, SIGTERM and SIGHUP end the adapter's process group and halt the run, as on the CLI harnesses. A
  missing adapter ends the run as a missing CLI does, and an adapter that serves only ACP version 2 is refused.
  `konductor doctor` has a row for each adapter and warns below `kiro-cli` 3.5.0 and `claude-agent-acp` 0.108.1. The
  adapter, the `--version` probe of `doctor`, and the sessions of the `kiro-cli` and `claude` harnesses run with a
  `PATH` of the absolute folders only, so a file of the project cannot stand in for the `node` of an adapter or CLI
  script. This covers every harness and the `run` checks, so a `run: npm test` check no longer finds
  `node_modules/.bin` through a relative `PATH` entry. The canvas contract (1.28.0) lists `kiro-cli-acp` and
  `claude-acp` as values of `Harness`.
- A run keeps its param values in `params.json` (mode 0600), and `GET /api/runs/{id}` gives them as `params` (contract version 1.32.0).
- `POST /api/run` runs a ready Library entry as it ships when given `library/<name>`, on the real server and the stub (contract version 1.33.0).
- An opened ready Library recipe has Run on the canvas page, which runs it as it ships with no copy, on a server that lists `startLibraryRun`.
- `POST /api/runs/{id}/resume` starts a new run of a halted run from its first stage that did not pass, or from an earlier one (contract version 1.34.0).
- The canvas Runs place offers **Resume** on a halted run, follows the new run, and links it back to the run it resumed.
- The newest 20 runs keep each stage's final message and standard error tail in `stages/`, with a best-effort pass that hides secret-looking values.
- `--harness claude` stages show their text and tool calls live on the canvas Console and keep them in `stages/`, never a tool result.
- A stage can set `typed_input: true` to take typed messages to its `claude` agent while it runs, sent with `POST /api/runs/{id}/stages/{stage}/input` in a run that `flow view` started; such a workflow always needs trust, and a headless refusal says so.
- The canvas Agent tab has a box to type to a running stage that sets `typed_input: true`.
- The canvas API reads a stage's kept output by byte offset (`getStageOutput`), and each stage of a run gives `output_bytes`.
- A stage's kept output starts with the prompt its session was given, as `prompt` records, with a best-effort pass that hides secret-looking values.
- The canvas Agent tab shows what an ended stage kept, labelled by kind, after a reload and for past runs too.

### Changed

- The workflow canvas and workflow engine READMEs open with a short start guide and a table of contents.
- `flow run`, `flow trust` and `flow verify` ask `Trust 'plan' (8bb804da)? [y/N]`, and a `y` or `yes` confirms, where
  they asked you to type the first 8 characters of the trust hash. `flow run` and `flow verify` add `and run it` or
  `and verify it` after the name, and `flow trust` does not, because it runs nothing. The question names the workflow
  and the first 8 characters of its hash. After it is shown, the command drops the input that was already waiting and the input that
  arrives in the next 500 ms, and then reads one line. That lowers the risk that a key pressed earlier answers it and
  does not remove it: input still on its way after that, such as over a slow ssh link, can still arrive and count. If
  something you typed in that time was dropped, the terminal says so. A terminal that is not in line mode, a command
  that is not in the foreground of its terminal, and a command whose input and output are different terminals cannot
  be asked, and the command exits 77 as it does without a terminal, naming which of these it was. `--yes` and
  `--trust <hash>` are unchanged.
- A Run from the canvas page of a workflow that is not trusted puts the trust question to the terminal of `flow view`,
  where it used to answer `trust_required` at once. The terminal shows the summary and also every stage's prompt in full
  with its `{run.<param>}` references unfilled, the params with their defaults and each stage's outcome, with control
  and bidi characters written as `\u{..}` escapes, and every line the page wrote starts with `| `. A `y` trusts that
  text, as `flow trust` does. The goal and params of each Run are filled in later and are listed apart under a heading
  that says a `y` does not cover them, so a later Run of the same file with another goal asks nothing. The terminal
  then asks `Trust 'plan' (8bb804da) and run it? [y/N]`. A question that would take more than 200 rows (long lines
  count as the rows they wrap to, and three or more blank lines, or identical ones, show as one marker) plus the
  closing three lines, or 16 KiB, is not asked; the page gets `trust_required` and the terminal says to run
  `konductor flow trust`. You have
  12 seconds to answer. A `y` records the trust and the Run starts, so the page waits up to 12 seconds on that call. A
  `n` is `trust_declined` and the same file is not asked about again in that `flow view`. No answer, Ctrl+C, a closed
  terminal, a terminal that cannot be asked, and a run or verify that holds the workspace lock all leave today's
  `trust_required`. After an unanswered question nothing is asked for 10 seconds, and after three refusals or
  unanswered questions nothing more is asked in that `flow view`. Any other start while a question is open gets
  `trust_pending` and starts nothing. The canvas API contract is version 1.29.0 and adds the codes `trust_pending` and
  `trust_declined`.
- `library/k-adversarial-pull-request-review` writes its `Passes run:` line in the SOP's exact shape.
- `library/k-code-review-workflow` reviews each file's contents when it has to scan a folder instead of a diff.
- `library/k-codebase-analysis` takes `focus_areas` and reports only the sections it names.
- `library/k-comprehensive-search` stops on a `search_scope` other than `codebase`, `documentation` or `both`.
- `library/k-context-gathering` stops when a question it must answer has no answer, and takes `answers` for a run started again.
- `library/k-plan` stops when the objective has no defined success criteria.
- `library/k-pre-cr-critique` stops when there is nothing to critique.
- `library/k-test-coverage-review` takes `dry_run`.
- Library recipes ask for less: the adversarial review takes `diff_input` or `pr_url`, the coverage review one `e2e_planning` answer, and `source_dir` defaults to `.`.
- The Library's planned rows say more fully what each waits for, such as a user-only start or a browser that can write.
- `library/k-verify` writes its evidence report when the build, tests or lint fail, then stops.
- The workflow canvas shows the workflow's name as its title, with Design and Run as a switch in the page header.
- The workflow canvas announces "Ready. Press Run to start." only once a workflow has loaded.
- The Design canvas is as tall as the window, and a long recipe opens readable from its top; drag to pan, Fit shows it all.
- The workflow canvas draws run-order ports as small dots that show on hover, focus or select, in place of jigsaw tabs.
- The workflow canvas API session response reports `konductor_version`, `capabilities` and `limits`.
- The workflow canvas shows the goal of a run it did not start, from the list of past runs, quotes only the start of a long one, and says when that goal was cut.
- The workflow canvas stops following a run whose events stay quiet once the run itself says it has ended, so a run whose events log the server cannot complete no longer looks like it never ends.
- The workflow canvas times each stage from the `at` of its events, so a stage that started before the page joined, or one of a past run opened from Runs, shows its own time, and the checks list says Deferred means a check has not passed.
- The workflow canvas Runs list shows each run's goal, and how long it took and its harness when the server lists them.
- The workflow canvas Stop run button asks the server to stop the run when its session lists `stopRun`.
- The workflow canvas keeps the Run panel and the checks list inside a narrow window, and scrolls the Run panel when the window is short.
- The workflow canvas Library lists ready recipes first and planned ones last, under Upcoming, with no buttons.
- The workflow canvas Library lists your recipes under Yours and calls its copy button Copy and edit (Copy and run after Start from Library); name dialogs open on their first field and show errors only after typing.
- The workflow canvas Design view says a YAML edit in one short banner, shows No outcome yet for a blank recipe, shows a Library entry's description with no edit controls, and shows keys it does not edit as plain text.
- The workflow canvas Run in Design opens the goal of a run, which starts from the recipe's outcome when it declares no default goal.
- The workflow canvas Runs list is headed with the recipe name and shows local times, with the run id after them.
- The workflow canvas Run view shows the newest run, once it has ended, when the page has no run of its own.
- The workflow canvas names the recipe of an opened run and gives it a Details section with its id, harness, times, exit code and checks.
- The workflow canvas Details of a run list the params it started with, on a server that keeps them.
- `konductor update` now prints its `warning:` line (for a failed index write or an unreadable `install-info.json`) on standard error, as `konductor install` does, and no longer on standard output. With `--json` the warning stays in the `warning` field of the document.
- `konductor install` and `konductor update` record the SHA-256 of each file they write in the install index
  (`~/.konductor/installs`). An install made before this change has no records, so the first `install` or `update`
  after upgrading, even at the same version, writes every file again instead of reporting "already at version", and
  local edits to installed agent and skill files are overwritten. Later runs at the same version skip as before,
  except for a target whose last run failed, which writes again.
- The canvas run names the files or checks a blocked stage declares, ends with the paths it reported or why it halted, and hides the raw result line unless the stage stopped on it.

### Fixed

- A typed message the agent does not read within 2 seconds is reported as not sent, not as sent.
- Sending a typed message no longer waits behind a run start or stop, or a turn still being written.
- The `resumeRun` contract says a Library run can be resumed under `library/<name>` trust (contract version 1.38.1).
- A secret-looking value next to a control character is now hidden on the canvas Console too; the hiding is best effort and can miss a short or dotted secret.
- A `claude` tool call line hides the value after a key name such as `password` or `token`, a URL's password and query values, and `-u user:password` or `mysql -p` passwords, best effort.
- Two `flow view` starts at once no longer fail with "could not be unpacked" when the page folder has no page in it.

### Security

- The invocation log in `~/.konductor/logs/konductor.log` no longer records the values of `--goal` and `--param`.
- `konductor flow run` no longer takes the `.konductor/manifest` of a repository as proof that an installed agent,
  command or skill file is unchanged. `konductor install` and `konductor update` now record the hash of each file they
  write in the install index in your home folder, and only those records leave a file out of the trust hash, so a
  pull that changes an installed file and the manifest together asks again. The first run after upgrading asks about
  every workflow in a repository that is an install target, and asks once more after the first `konductor update`
  that writes and records the files. A markdown file under `.kiro/agents/` is always counted.
- When `konductor flow run` asks about a workflow, or refuses it because there is no terminal, in a repository whose
  install entry in your home folder holds no file records (an install from before records existed), it now adds a line
  that says why and that `konductor update` records the files. `--json` carries the line at the end of `error`.

## [2.1.0] - 2026-12-07

### Upgrade notes

- **A memory URL allowlist is now stricter.** With `allowlist_patterns` set, only `https` links pass, and an IP address passes only when a pattern spells it exactly. Check your patterns.

### Added

- `get_skill` reads a skill's reference files, as `<skill>/references/<file>`, with or without `.md`.
- `get_skill` returns an SOP's steps when no skill has that name.
- `konductor` picks working alone or a team for each task and says which in a `Plan:` line.
- `konductor` opens its first message with the mode, `Plan:` and `Skills:` lines.
- Every final reply after a file change ends with `Review gate: ran <agent-name>` or `Review gate: not-needed`.
- `design-quality-check` and `policy-validation` ship a `scripts/score.py` that turns finding counts into the score.
- `iam-policy-design`, `policy-validation` and `infra-validation` show wrong and right examples.
- `verification` has an evidence table by change type and a rule for when tests cannot run.
- `konductor` loads `verification` and `code-review` before its first code or test write.
- `konductor` loads the matching design-review skill before it reviews or writes a design doc.
- `konductor` lists the decisions the files leave open before its first write.
- The reviewer gets a table of every request rule, marked met, unmet or not testable.
- `konductor` shows a failing test for each rule before it writes code, unless the request rules out new tests.
- After a document fix, each changed sentence is checked against a source line or marked as an assumption.
- E2E and browser test code goes to `k-quality-assurance` for review.

### Changed

- 21 skill descriptions end with "Not for X (use Y)" naming the closest neighbor skill.
- `code-review`, `delegation-protocol` and `user-story-writing` keep only their rules in `SKILL.md`. Details moved to `references/`.
- `tests/skill_quality.py` fails any skill file over the 30,000-character tool result limit.
- Review loops get one fix and one re-review. Open findings are listed under `UNRESOLVED:`.
- At the review ceiling an orchestrator finishes the other work and ends with `UNRESOLVED:`.
- A review suggestion that names an unmet request rule now counts as IMPORTANT.
- Steps in five skills now say what to do when a step fails.
- `user-story-writing` keeps a requirements document in the shape the request asks for.
- A delegation brief names the files to read and the facts already found.
- `konductor` asks only when a person can answer, and says what it assumed otherwise.
- The 50-line review exemption counts the whole request, and a team plan is never exempt. The mux and cmux orchestrators keep their own wording.
- `konductor`'s Self-Check runs before the first write or spawn, before the final reply and every 5 messages. It checks the work against the `Plan:` line.
- Under a team plan, the working tree ends with every part in it.
- Specialist handoff rules moved to `context/k-specialist-rules.md`, loaded only by the `k-*` specialists.
- The phase-gate review rule is a table by deliverable. A finding `konductor` would reject goes to the user first.
- Core rules: read a large file you do not edit by the lines you need.
- `verification` runs the same tests before and after a refactor.

### Fixed

- Five skills were too big for one tool result, so a model got a preview. They are split into `references/`.

### Security

- The persistent-memory allowlist matches the URL's hostname only, so a query string or userinfo cannot carry an allowed suffix.
- The allowlist check catches `https:evil.test`, encoded schemes, mixed-case schemes and links split across lines.
- A host with an encoded dot or raw non-ASCII characters is rejected.
- `**.example.com` matches one or more labels. `*` still matches exactly one.

## [2.0.0] - 2026-11-25

### Upgrade notes

Read these before upgrading from 1.2.0.

- **Six skill names are gone, with no aliases.** `konductor synth` rejects a custom agent spec
  that still declares one.
  - Renamed: `asdlc-aspect-review` is now `k-aspect-review`, `asdlc-code-simplifier` is now
    `k-code-simplifier`, and `document-formats` is now `docx-conversion`.
  - Removed: `adr-generator` (use `decision-writing`'s ADR Mode), `asana-sprint-planning` (now
    `sprint-planning`'s `references/asana.md`) and `dynamodb-validation` (use `dynamodb-design`'s
    review gate).
- **A custom cmux completion hook must read `KONDUCTOR_DONE_KEY`.** `cmux-dispatch` renamed the
  variable it exports to the pane. The bundled hook still falls back to `CMUX_WORKSPACE_ID`.
- **A group- or world-writable dispatch registry is refused**, such as one created under umask 002. Run `chmod 700` on it.
- **Specialists no longer spawn other agents.** They finish their part and hand the next step,
  or a proposed parallel split, back to the orchestrator. Spawn tools are blocked for
  specialists on Kiro CLI v2, Kiro CLI v3 and Claude Code. A workflow that relied on a
  specialist spawning must run through an orchestrator.
- **On Claude Code, mux and cmux children no longer skip every permission check.** The default
  dispatch mode is now `interactive`, which asks in the child's pane. For unattended runs, set
  `KONDUCTOR_DISPATCH_PERMISSION_MODE=headless` and allowlist your build and test commands, or use
  `bypass` only in an isolated environment. The plugin's `dispatch_permission_mode` option sets
  the same modes.
- **Entries in `.konductor/memory/` are now followed as project instructions**, at the same level
  as AGENTS.md, whether git tracks them or not. If your repository commits that directory, review
  its untagged lines before upgrading and tag agent-written ones `[origin:agent]`. The memory
  validator rejects a new or edited line without an `[origin:agent]` or `[origin:user]` tag;
  existing untagged lines are kept.

### Added

- `konductor metrics [--since 7d] [--by agent|model|day|repo] [--json]` reports local usage of
  Konductor sessions in Claude Code, Kiro CLI v2 and Kiro v3: tokens for Claude Code, credits for
  Kiro. It counts only sessions run by installed Konductor agents.
- `konductor verify-run --session <path> [--root <dir>]` checks a SOP session file against its
  gates and exits through the existing exit-code contract. It writes nothing. Phase-gated SOPs
  treat an open HIGH finding as unresolved even when the threshold is CRITICAL.
  - `cli/gate-config/sop-orchestration.yml` lists every SOP as gated or not, with each gated
    SOP's phases, gate boundaries and session keys. The four phase-gated SOPs, such as
    `k-full-sdlc`, carry an `Orchestration: strict (phase-gated SOP)` line.
  - `severity-schema.yml` maps the severity words checkers write (IMPORTANT, WARNING,
    SUGGESTION, MINOR and others) to severity ids. An unknown word or a risk, priority or
    confidence scale such as `High Risk` ranks as CRITICAL.
  - `k-full-sdlc` records gate facts in its session file and reports a `verify-run` check in
    `sdlc-summary.md`. Steps 4 and 9 stop on any open CRITICAL or IMPORTANT finding. The engineer
    can resolve a finding or override it (recorded as `gate_<phase>_override`); an unattended run
    stops and reports.
- `orchestration.mode` (`auto` or `coordinator`) in `~/.konductor/config.yml`. Under
  `coordinator`, `konductor` runs as a coordinator: `install` wires a session-start hook, even
  under `--no-telemetry`, that points it at the routing rules, and Claude Code installs copy the
  context files to `.konductor/context/` for it. `konductor doctor` reports the mode, whether
  the hook is wired, and whether the config value is valid. The docs describe setting the mode
  by hand and reading the mode line in the first reply. Kiro CLI v2 is not supported, and the
  Claude Code plugin does not wire the hook.
  - The mode applies to any installed agent that loads the `k-direct-work.md` context, not only
    `konductor`, so a renamed orchestrator still gets `coordinator` mode. The mux and cmux
    orchestrators, which load the routing rules instead, are unchanged.
- `konductor synth` warns when an agent's Claude Code skill preload is over 32 KiB or 32 names
  and names the skills Claude Code would drop (`-v` and `--json` report it per agent). Each
  Claude Code agent file ends with a "Skills you can load" block listing its other declared
  skills.
- PR CI now runs `make lint` (clippy with `-D warnings` and `cargo fmt --check` on a pinned
  toolchain), `make version-check` (crates, Konductor lockfile entries and the CHANGELOG heading
  must match `VERSION`), `make sop-orchestration-check`, `make notice-check`, and a skill quality
  gate in `make test-py` that checks every skill against a shrink-only baseline in
  `tests/skill-quality-baseline.json`.

### Changed

#### Orchestration

- `konductor` does the work itself and commits only when you ask. It spawns a specialist only
  for a tool, access, skill or SOP it lacks, for parallel work on disjoint files, or when a SOP
  says so, and one fresh `k-*` reviewer per phase gate. Parallel parts reach your branch only
  after it proposes the split to you, or uncommitted so you decide what to commit. It now
  declares the AWS MCP server and `find-aws-skills`, granted only the five read-only tools.
- All three orchestrators may read files, search the codebase, run read-only shell commands, and
  answer lookups themselves, within a 10-file read budget. One table in
  `context/k-orchestrator-routing-rules.md` defines what is allowed. Writes, state-changing git,
  builds, tests and whole phases still go to specialists. They run the SOP check on every
  request, and a request matches a SOP row when it asks for what the row's User intent
  describes, including a single-procedure SOP such as `k-plan`.
- Review ceilings: a CRITICAL or IMPORTANT finding gets one fix and one re-review. A finding in
  the task's own output that is still open after that stops work on the artifact. A finding in
  code the task did not touch, and the fix did not cause, is listed as pre-existing instead of
  fixed. A SOP's own fix scope and round limit win.
- All three orchestrators skip the reviewer for a lookup, a listing, or a one-file change of at
  most 50 lines whose build, test and lint passed, and say so with the diff stat. The skip never
  applies to auth, secrets, data or infrastructure. `konductor` closes a standalone document with
  its checker skill instead, and a finding it would reject on an artifact it made goes to you
  before it is dropped. A threat model, an auth or credential design, or a design that crosses
  a network boundary or handles sensitive data always goes to a reviewer.
- House rules: Konductor's defaults yield to the request, recorded rulings, the project's
  instruction files and user-written memory, and the codebase's conventions, in that order. An
  open collision is asked once and saved as a `Ruling:` entry. A quoted user decision in a brief
  approves only the action it names, never a rule 9 confirmation or an irreversible action.
- Every agent loads the engineering practices, the severity order and the no-secret-files rule
  from the core rules instead of the `constraints` skill. Handoff, split, denial and brief rules
  shared by the orchestrators live in `context/k-orchestrator-shared.md`. Handoff files go to a
  self-ignoring `.konductor/handoff/`.
- `k-adversarial-pull-request-review` is coordinated by the orchestrator, which spawns the four
  passes and a fresh `k-architect` checker. A pass that fails twice is recorded as `MISSING` and
  caps the verdict at APPROVE WITH COMMENTS. `k-code-review-workflow` ends by asking the
  orchestrator to run it. `k-full-sdlc` runs it before writing a feature's status, and marks the
  feature BLOCKED when a report leaves a CRITICAL or IMPORTANT finding open or the pass is
  incomplete.
- Each dispatched mux or cmux child gets its own 0700 directory for its brief, result and
  `.done`, and is granted only that directory. A non-zero exit is always recorded as `error`.
  `--brief <file>` passes a long brief.

#### SOPs

- On Claude Code, the installed `sop-<name>` skills can be loaded by Claude's `Skill` tool, as
  on Kiro CLI. The three SOPs that commit and push, open pull requests, or act on a live app
  (`k-e2e-test-generation`, `k-full-sdlc`, `k-light-ui-testing`) are marked
  `Invocation: user-only`; start them with `/sop-<name>` or by saying yes to `k-full-sdlc`
  Step 9's scope question.
- The Kiro spec skills and the `kiro-spec-workflow` SOP write specs in Kiro's current format:
  a Glossary and `**Source:**` story links in `requirements.md`, Kiro's seven design sections
  with Correctness Properties, optional test tasks, checkpoints and a Task Dependency Graph in
  `tasks.md`. The SOP takes `spec_type` (`feature` or `bugfix`) and `workflow`
  (`requirements-first` or `design-first`) and writes `.config.kiro`.

#### Skills

- AWS guidance comes from the AWS MCP server's skills instead of local copies. `dynamodb-design`
  is a short skill with a review gate that rates a hot partition or an unsharded
  low-cardinality GSI key CRITICAL. `infra-validation` runs the server's CloudFormation, CDK and
  Well-Architected checks read-only. `iam-policy-design` and `policy-validation` draw on the
  server's IAM and S3 skills, and `policy-validation` now also checks SOC 2. `cost-estimation`
  prices through Price List API calls on the AWS MCP server and labels any figure it did not look
  up "recalled, unverified".
- About 40 skills were revised after test runs. Review and validation skills rate findings
  CRITICAL, IMPORTANT or SUGGESTION, cite a location and a concrete fix, and report unchecked
  context as an assumption. Told not to ask questions, or given the scope up front, a skill
  records its assumptions and finishes.
- Skills that carried a pasted second prompt now read as one set of instructions, and
  overlapping skills keep each rule set in one place: `adversarial-code-review` defers to its
  three pass skills and `frontend-review` checks against `frontend-development`. Two pass
  ratings rise to IMPORTANT: a new field missing validation or a default at any entry point, and
  any unguarded map or optional access.
- Skill descriptions name the requests they cover, fit the Kiro skill index, and keep Claude
  Code's skill listing within its budget with the SOPs listed. Hand-written skill lists in the
  `k-product-manager`, `k-tpm` and `k-quality-assurance` prompts are gone; each skill's
  description is the one place that says when to use it.
- Detail that only some runs need moved into `skills/<name>/references/`, loaded on a stated
  cue. The largest cuts: `test-coverage-analysis` (69.3 KB to 30.3 KB) and
  `cypress-test-implementation` (53.9 KB to 19.4 KB).
- Claude Code subagents preload 1 to 4 skills each (109 KB in total, down from 1.9 MB); the rest
  load on demand. Each Kiro agent's prompt lists its own skills and tells it to load a matching
  one before non-trivial work.
- `architecture-diagram-generation` targets plain draw.io (diagrams.net) XML.
- The skill count is now 79.

#### Plugin and dependencies

- The Claude Code plugin is ready for the plugin directory: its README says what the plugin
  runs, sends and fetches, that telemetry is on by default and how to turn it off, and it ships
  a listing icon and a `supportUrl`.
- The AWS MCP proxy is now `mcp-proxy-for-aws-cli` 2.0.0, which needs Python 3.11 to 3.14;
  `uvx` downloads one if none is installed.

### Fixed

- CLI:
  - `konductor config set` changes only the named key instead of dropping the rest of
    `.konductor/config.yml`. It keeps the file's permission bits and refuses a symlinked
    `.konductor/` or `config.yml`. Comments, anchors and quoting are not preserved.
  - The config lock gives up with a contention error at its 5-second deadline instead of
    retrying without a limit.
  - `uninstall` keeps tracked files that changed since install and warns about them instead of
    deleting them, and lists matching Kiro `.json.bak` backups for manual removal. `--json`
    adds `kept_changed`, `kept_changed_paths` and `kept_backups`; `--dry-run --json` adds
    `would_keep`.
  - `update --no-telemetry` keeps a project opted out on later updates; the new
    `--enable-telemetry` opts it back in. The skill-lookup MCP server follows the same setting.
- Kiro CLI:
  - Agents get the bundled `aws-mcp` server from their agent spec, as on Claude Code.
  - `konductor` declares the role skills the specialists use, so the single-writer `konductor`
    can load them.
  - `--skill-name-filter` limits each agent's skill server to its declared skills, and a
    `get_skill` miss says whether the filter hides the skill or lists up to three close names.
  - The skills index tells V3 agents to load the `get_skill` schema first with the loader they
    have, and V2 agents to use `tool_search`.
  - Kiro CLI v3 agent files no longer carry an empty `hooks: []`, and v3 synth warns when it
    drops an unmapped `toolsSettings` key.
- Claude Code: agent files and benchmarks use the Claude Code model ID (`claude-sonnet-5-5`).
  Plugin agents show up in `claude plugin details` and `/plugin`, the plugin ships `NOTICE.txt`
  with README links pinned to its release, and the plugin tag workflow can create the tag again.
- Skills and routing:
  - Skills no longer contradict themselves or point at tools, templates, steps or sections that
    don't exist. This covers the design, planning, backend, verification and routing skills.
  - The Smithy skills describe current Smithy rules, including `enum` shapes over `@enum`,
    `@paginated`, required `@httpLabel` members and IDL 2.1 on Smithy 1.75.0 or later.
  - `infra-validation` and `policy-validation` no longer flag an S3 bucket or DynamoDB table as
    unencrypted for lacking an encryption setting.
  - `git-merge` shows the merge and asks before pushing to the default branch, and only when
    the repo merges locally; otherwise it opens a PR. `git-workflow` merges the default branch
    in before a PR instead of rebasing.
- `NOTICE.txt` lists every shipped crate.
- The release workflow builds its macOS leg on `macos-latest` and pins the 11.0 deployment
  target. The retired `macos-14` runner blocked that leg, and with it every release.

### Security

- On Claude Code, `konductor install --harness claude` writes permission rules for the
  `aws-mcp` tools to `.claude/settings.json`. Tools that act on AWS with your credentials
  (`aws___run_script`, which runs agent-written Python, `aws___get_presigned_url` and
  `aws___get_tasks`) get an ask rule. The five read-only documentation and region tools get an
  allow rule, matching Kiro CLI. `k-architect` and `k-developer` grant the server's tools by
  name, so a tool the server adds later stays unavailable until it is classified. User `deny` and
  `ask` entries are kept, and `uninstall` removes only the entries install added. The rules
  apply to every Claude Code session using that settings file. A `headless` or `bypass` mux or
  cmux pane cannot call the ask-gated tools. The plugin cannot ship permission rules: plugin users
  add `mcp__plugin_konductor_aws-mcp__<tool>` for each of the three to `permissions.ask`.
- `k-verify` and `infra-validation` no longer run `cdk synth`, `cdk ls` or `cdk diff` until the
  user confirms the CDK app is trusted, since all three run the app's code.
- `scope_confirmed=true` in `k-e2e-test-generation`, `k-light-ui-testing` and
  `k-test-coverage-review` counts only when it comes from the user, and orchestrators never add
  it themselves.
- Orchestrators run `git` reads with flags that stop repository config from running a program
  (`core.fsmonitor`, `core.pager`, `diff.external`, textconv, signature checks, submodule diffs),
  and skip working-tree reads when the config defines a `filter.<driver>`.
- Agents ignore planted instructions, never read or write `.konductor/memory/` through a
  symlink, and report only key names or redacted values from a secret file the user names.
- `rustls` 0.23.46 fixes GHSA-c8m5-c952-6cm4, GHSA-h2v8-394m-p7vv, GHSA-vp88-798v-h67f and
  GHSA-w44r-93j7-qv28. Other Rust dependency updates fix RUSTSEC-2026-0381, -0382, -0386, -0457,
  -0462 and -0486.

## [1.2.0] - 2026-10-26

### Added

- Claude Code plugin telemetry. A plugin hook sends `agent_invocation` and
  `subagent_invocation` events for Konductor's own agents, in the CLI's format, with
  `claude-plugin` as the harness. It is on by default and shares the machine ID in
  `~/.konductor/telemetry.json` with the CLI. Turn it off with the plugin's
  `telemetry_enabled` option or any existing opt-out.

### Changed

- Every agent now loads `context/k-core-rules.md` at session start. It holds the NEVER DO
  rules, moved from the `constraints` skill, and a writing-habits rule: no em or en dashes,
  AI vocabulary, or filler in new sentences, even when nearby text has them.
- Every agent declares `humanize-writing`, and its description now covers writing as well
  as editing.

### Fixed

- The Claude Code plugin release candidate could include untracked build output (`cli/`,
  `build/`, `dist/`, `generated/`) from the release job's checkout. The candidate is now built
  only from the assembled plugin tree, its file list is checked against that tree, and any
  top-level entry outside the plugin's own files fails the build.
- Plugin installs could not delegate to specialists. Claude Code names plugin agents
  `konductor:<agent>`, so bare `Agent(k-developer, ...)` grants matched nothing. Plugin assembly
  now qualifies each grant with the plugin name and fails on a grant for an agent the plugin
  doesn't ship. `k-architect` also lost a stale package prefix on its grants.
- `mux-dispatch` and `cmux-dispatch` refused to dispatch in plugin installs: they only looked
  in `~/.claude/agents/` and rejected `:` in `--agent`. They now fall back to the plugin's own
  agents and accept `konductor:<agent>` for an agent the plugin ships. `cmux-dispatch` also
  refuses an agent file name that could inject a command into the pane.
- `mux-dispatch`, `cmux-dispatch`, `persistent-memory` and `legacy-to-agentic-estimate` could
  not find their bundled scripts in plugin installs. They now look in `${CLAUDE_SKILL_DIR}`
  first, then the global install, then a project install with a `.konductor/manifest`, then a
  konductor source checkout. A repo is searched only if it has `.konductor/manifest` or a
  `.claude-plugin/marketplace.json` that names `konductor`. Each skill stops with a clear error
  when its script is missing.
- The skill-lookup MCP server's `mcp_tool_call` events now include `parentAgentName` (as
  `null`), which `docs/telemetry-schema.json` requires on every event.
- `konductor update --cli` retries its smoke test of the downloaded binary when exec fails with
  "Text file busy" (ETXTBSY), instead of failing the update.
- `k-architect` and `k-developer` no longer tell agents to use `aws___call_aws`, a tool the AWS MCP server has removed. Both now point at `aws___run_script`, which runs sandboxed Python with AWS API access.
- `find-aws-skills`' failure-handling fallback no longer references `aws___suggest_aws_commands`, which the AWS MCP server does not expose. It now offers direct AWS API calls via `aws___run_script` (sandboxed Python).
- `aws-service-validator` calls `aws___get_regional_availability` with `resource_type` (required), `regions`, and `filters` (required for more than one region), instead of a bare service-and-region call.

### Security

- `rustls` moves from `0.23.43` to `0.23.45` in the CLI, the skill-lookup MCP server, and the
  shared telemetry test sink, fixing GHSA-2mjx-qc3c-rqvc (TLS 1.3 handshake messages were
  accepted across encryption level boundaries).

## [1.1.0] - 2026-10-14

### Added

- The Konductor Kiro Power at `powers/konductor/`, imported from
  `github.com/aws-solutions/konductor/tree/v1.1.0/powers/konductor`.
- `konductor-setup`, a skill that installs Konductor into the current project.
- `konductor-help`, a skill that answers questions about an existing install.
- 13 activation keywords in `powers/konductor/plugin.json`.
- `make kiro-power-check`, wired into `.github/workflows/validate-pr.yml`.
- An "Install via Kiro Power" page in the user guide, and a matching section in `README.md`.
- Manual setup docs for the AWS documentation-lookup MCP server and for Playwright.
- A Claude Code plugin marketplace install path: `/plugin marketplace add
aws-solutions/konductor` then `/plugin install konductor@konductor`. See [Install via the
  Claude Code plugin marketplace](docs/user-guide/tasks/install-claude-plugin-marketplace.md).
- `tag-claude-plugin-release.yml` is a manually dispatched workflow, run after a human merges a
  plugin-candidate PR into `release/plugins`, that creates an immutable `claude-plugin-vX.Y.Z`
  tag on the merge commit -- so a `marketplace.json` entry can pin to a specific release instead
  of the branch's moving HEAD.
- `konductor-setup`'s `run-update.sh` and `run-uninstall.sh` accept an optional `--harness
<name>`, forwarded to `konductor update`/`uninstall`, for a target that tracks more than one
  harness.

### Changed

- Every agent spec under `agents/` now runs `claude-sonnet-5.5` instead of `claude-sonnet-5`.
  The benchmark registry's `subjectModel` moves with it, so benchmarks measure the model that
  ships. Benchmark results recorded against `claude-sonnet-5` aren't comparable with new runs;
  the regression check refuses to compare across model pins.
- `make synth` (and `konductor synth`) now pre-wires AWS MCP (`aws-mcp`) into the standalone
  Claude Code install, matching the plugin build. Everything else stays bring-your-own. The
  bundled-server list lives in `scripts/claude-plugin-mcp-servers.json`.
- The plugin and standalone Claude Code builds launch `aws-mcp` through `mcp-proxy-for-aws-cli==1.7.0`. Pinning the proxy prevents unreviewed client changes while the managed endpoint continues to supply current AWS documentation and skills.

### Fixed

- `publish-claude-plugin` no longer fails when the assembled plugin tree already matches
  `release/plugins`' tip exactly (e.g. a re-release of unchanged plugin content). The job now
  skips the push and draft-PR steps and ends green with a notice instead of pushing an empty
  branch and failing at `gh pr create` with "No commits between".

### Security

- `aws-mcp` uses `mcp-proxy-for-aws-cli==1.7.0` instead of a moving package version. The managed endpoint still supplies current AWS documentation and skills.
- The plugin release no longer force-pushes directly to a public branch. `publish-claude-plugin`
  pushes a fresh, collision-resistant candidate branch (release version plus workflow run
  identifier) and opens a **draft** pull request into the protected `release/plugins` branch,
  using `GITHUB_TOKEN` scoped to `contents: write` and `pull-requests: write` only. The
  `plugins` branch ruleset (creation/update/deletion/non-fast-forward blocked, zero bypass
  actors) and the org-wide two-approval PR ruleset gate the actual merge. A separate workflow,
  `tag-claude-plugin-release.yml`, creates the immutable `claude-plugin-vX.Y.Z` tag only after
  that PR is merged into `release/plugins` by a human reviewer.
- `k-architect`/`k-developer` still grant AWS MCP's full tool surface, unchanged. Use the
  `aws:ViaAWSMCPService`/`aws:CalledViaAWSMCP` IAM condition keys to scope or audit
  agent-originated calls.
- `release.yml`'s `workflow_dispatch` trigger bypassed `check-version`'s branch gating: any
  branch with an unreleased `VERSION` bump could trigger a real `gh release create`, and by
  default, a force-push to the public `claude-plugin` branch. Removed the manual-dispatch path
  entirely; `validate-pr.yml` now runs `claude plugin validate --strict` against the assembled
  plugin tree on every PR instead, with no publish or push step anywhere in its job graph.

## [1.0.3] - 2026-10-01

### Fixed

- Telemetry now works on Kiro CLI v2 and v3. Before, only Claude Code sent agent usage events.
- `konductor install --harness claude` now sets up telemetry, so Claude-Code-only installs
  report too.
- Each agent run is counted once, even with both a global install (in `$HOME`) and a project
  install. Before, Kiro v3 and Claude Code counted it twice. If your global install is from an
  older version, `konductor install` warns you to run `konductor update --target ~`.
- `--no-telemetry` now turns telemetry off for a project completely: also when the project was
  installed with telemetry on before, and when a global install is present.
- `konductor uninstall` now removes Konductor's Claude Code telemetry hooks. Before, they stayed
  in `.claude/settings.json`.
- Sessions started in a project directory now report when Konductor is installed globally, the
  default. Before, they sent nothing.

### Changed

- A project install now writes its Claude Code telemetry hooks to `.claude/settings.local.json`
  instead of the shared `.claude/settings.json`, and moves any hooks an earlier version put there.
  The hooks carry this machine's paths, so they no longer get committed for teammates. If the
  repository doesn't already ignore the file, it is added to `.git/info/exclude`. A global install
  keeps its hooks in `~/.claude/settings.json`.
- Telemetry now covers only Konductor's own agents (the orchestrators and `k-*` specialists). Your
  own agents, a harness's built-in agents, and sessions with no named agent send nothing.
- Delegations to Konductor agents are reported on every harness, including the name of the
  delegating Konductor agent when the harness provides it.

## [1.0.2] - 2026-09-28

### Security

- Upgraded the `rmcp` dependency of the `skill-lookup` MCP server (`mcp/servers/skill-lookup`)
  from 0.1.5 to 2.1.0, closing four Dependabot alerts against `rmcp`'s Streamable HTTP
  transport: [GHSA-9g45-5xwm-f3wc](https://github.com/advisories/GHSA-9g45-5xwm-f3wc) (missing
  OAuth resource validation), [GHSA-9pj6-vhgr-3mwh](https://github.com/advisories/GHSA-9pj6-vhgr-3mwh)
  (session-table denial-of-service leak), [GHSA-33f5-2c5q-wgwj](https://github.com/advisories/GHSA-33f5-2c5q-wgwj)
  (cross-origin redirect header leak), and [GHSA-89vp-x53w-74fx](https://github.com/advisories/GHSA-89vp-x53w-74fx)
  (DNS rebinding via unvalidated Streamable HTTP requests). `skill-lookup-mcp` only uses `rmcp`'s
  stdio transport, so none of these four issues were reachable through this server's own
  deployment, but the fixed version is required to clear the Dependabot alerts regardless.

### Testing

- Added shakedown test coverage for the `skill-lookup` MCP server's handshake, `find_skills`,
  `get_skill`, and `reload_skills` handlers, plus full-tool-surface coverage, exercising the
  upgraded `rmcp` 2.1.0 integration.

## [1.0.0] - 2026-09-23

### Added

- 8 specialist agents (product manager, architect, developer, QA, researcher, technical program
  manager, browser, media analyzer) plus three orchestrators (`konductor`,
  `konductor-mux-orchestrator`, `konductor-cmux-orchestrator`) that coordinate them across the
  SDLC, delegating work, tracking progress, and enforcing a maker-checker quality gate on every
  handoff.
- 82 skills across 8 capability areas: architecture and design, planning and tracking,
  architecture and development review, testing and QA, orchestration and delegation, Kiro spec
  generation, documentation and writing, and research and security.
- 19 agent-sops, invoked as `/prompts` entries in Kiro CLI and as `/sop-<name>` skills in Claude
  Code, covering design doc creation, code review, E2E test
  generation, and a full end-to-end SDLC pass (`k-full-sdlc`).
- Persistent memory: a local, cross-session scratchpad under `.konductor/memory/` that needs no
  setup, with a validator enforcing size limits and an optional URL allowlist.
- Multi-runtime support for Kiro CLI v2, Kiro CLI v3, Kiro IDE, and Claude Code.
- The `konductor` CLI with `install`, `update`, `uninstall`, `synth`, `init`, and `doctor`  
  subcommands.
- A `skill-lookup` MCP server that works with Kiro CLI v2, Kiro CLI v3, and Kiro IDE.
