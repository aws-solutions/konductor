<!-- SPDX-License-Identifier: Apache-2.0 -->

# Workflows: specification

The exact rules for the workflow file, stage prompts, diagnostics and commands. [workflows.md](workflows.md) holds the
design and the decisions (D1 and up) behind these rules. It also defines the [terms](workflows.md#terms) used here.
[workflows-plan.md](workflows-plan.md) says which slice adds what. Exports to Kiro CLI and Claude Code are [slice
14](workflows-exports.md), not part of the first release.

## Where workflows live

A workflow is `<name>.yml` in one of three places:

- Project: `<repo>/.konductor/workflows/<name>.yml`.
- User: `~/.konductor/workflows/<name>.yml`.
- Shipped: built into the binary, not a folder on disk, and named `library/<name>`. `library/` is a lookup prefix, not a
  directory.

The user level is the user's home, whatever `--target` an install used. `konductor install`, `update` and `uninstall`
never write to `.konductor/workflows/`.

A bare name resolves to the project file, then the user file, then the shipped workflow (D5). `library/<name>` always
names the shipped one. A `uses` stage resolves from its own file's place ([Reuse](#reuse-slice-7)). A shipped workflow ported from an SOP is named `library/<sop-name>`, where `<sop-name>` is the
SOP's file name without `.sop.md`. The SOP `k-adversarial-pull-request-review.sop.md` becomes
`library/k-adversarial-pull-request-review`, and the name fits the name pattern under [Rules for every
file](#rules-for-every-file). A port whose SOP file name does not fit that pattern, for example because it has an
underscore or runs past 64 characters, is named by the port's author, who records the chosen name in the plan. `name`
defaults to the file name without `.yml` and must equal it when present (`NAME_MISMATCH`, D2).

## Rules for every file

- YAML 1.2 core schema, exactly one document. Only `true` and `false` are booleans. Anchors, aliases, merge keys, tags,
  a second document and non-scalar keys are `YAML_UNSUPPORTED`. The root and every stage must be mappings
  (`NOT_A_MAPPING`). A key twice in one mapping is `DUPLICATE_KEY`, never "last one wins". [Keys](#keys) says
  what a key outside the build reports.
- A path is one or more segments joined by `/`. A segment is not empty, not `.` and not `..`. The path has no `\`, no
  control character (U+0000 to U+001F and U+007F to U+009F), does not start with `/`, and does not start with a drive
  letter and a colon such as `C:`. A trailing `/` is an empty segment, so it is not allowed. Case is kept as written.
  U+2028 and U+2029 are not control characters here, so they are allowed. These are the path rules. The engine, the
  canvas API contract and its stub all apply them in the same way.
- A path is relative to the project root. The exception is `prompt_file`, which is relative to the workflow file's
  folder. A path never leaves its folder or follows a symlink out of it. Whether the file exists, whether it is a file
  or a directory, a link that leaves the folder, the size limit and UTF-8 are checked when the file is read. The engine
  reads a file only if it is a regular UTF-8 file with the expected name, within the size limit. Anything else, such as
  a link or directory, is treated as not there, and nothing is read or written through it. A path that breaks the path
  rules in `intent.accept[].file`, a `stages[].outputs` value or `prompt_file` is `INVALID_VALUE`.
- One name pattern, `^[a-z0-9][a-z0-9-]{0,63}$`, applies to workflow names, stage names, check ids and agent ids
  (`INVALID_NAME`). Output names use `^[a-z][a-z0-9-]{0,63}$`. They start with a letter so that a reference can name
  them and numbers like `{1.5}` stay literal text (`INVALID_NAME`). Param names use `^[a-z][a-z0-9_]{0,63}$`
  (`INVALID_NAME`), so names such as `diff_input`, `pr_url` and `output_file` fit.
- A missing `format` is `MISSING_KEY` (suggestion `format: konductor/1`). Any value but `konductor/1` is
  `UNSUPPORTED_FORMAT`. `version: '1.1'` is `INVALID_VALUE` (suggestion `0.1.0`).
- Lengths count Unicode code points, but the file limit is in bytes. The engine checks limits before it uses the
  content. A file over 262144 bytes (256 KiB) is treated as not there. Goal text over 2048 characters is a usage error,
  and a `params.goal.default` over 2048 characters is `INVALID_VALUE` at load, because a longer goal fails every run
  without `--goal` (D127). A value outside a limit in [Keys](#keys) is `INVALID_VALUE`. YAML nested deeper than 32 levels is `YAML_UNSUPPORTED`.
- A message never quotes a value that looks like a secret. A console line of a stage is not a message. It keeps its
  words, paths and URLs, and replaces a token that starts with a known credential prefix, or that has 20 or more
  characters of letters, digits and `+/_-` with a digit and a letter, or 40 or more such characters with a digit and a
  letter (a token with `/` needs an upper case letter, a lower case letter and a digit as well) (D101).

## Keys

| Key                    | Type                                  | Required               | Default       | Slice |
| ---------------------- | ------------------------------------- | ---------------------- | ------------- | ----- |
| `format`               | `konductor/1`                         | yes                    |               | 1     |
| `name`                 | name pattern                          | no                     | file stem     | 1     |
| `version`              | semver `X.Y.Z`                        | yes                    |               | 1     |
| `intent`               | mapping                               | yes                    |               | 1     |
| `intent.outcome`       | string, one line, 1 to 300 characters | yes                    |               | 1     |
| `intent.accept`        | list of check                         | no                     | `[]`          | 1     |
| `intent.accept[].id`   | name pattern, unique in the file      | yes                    |               | 1     |
| `intent.accept[].file` | path                                  | one of                 |               | 1     |
| `intent.accept[].run`  | list of string (argv)                 | one of                 |               | 3a    |
| `params`               | map of name to param                  | no                     | `{}`          | 1     |
| `params.goal`          | mapping: `description?`, `default?`   | no                     | see below     | 1     |
| `params.<name>`        | mapping (see below)                   | no                     |               | 2     |
| `stages`               | list of stage, 1 to 40                | yes                    |               | 1     |
| `stages[].name`        | name pattern, not reserved            | yes                    |               | 1     |
| `stages[].agent`       | name pattern                          | yes, in an agent stage |               | 1     |
| `stages[].prompt`      | string, 1 to 32768 characters         | no                     | fallback line | 1     |
| `stages[].prompt_file` | path; text 1 to 32768 characters      | no                     | absent        | 1     |
| `stages[].outcome`     | string, one line, 1 to 300 characters | no                     | absent        | 1     |
| `stages[].outputs`     | map of name to path                   | no                     | `{}`          | 2     |
| `stages[].done_when`   | list of check id                      | no                     | `[]`          | 3a    |
| `stages[].typed_input` | boolean                               | no                     | `false`       | 3a    |

Keys of later slices are reserved (D3). A key or check kind that the build's key table lists, but whose slice the build
does not read, is `NOT_SUPPORTED_BY_THIS_BUILD` and names the slice. A key the table does not list is `UNKNOWN_KEY`.
The key table is `KEY_TABLE` in `workflow-engine/core/src/keys.rs`, with the forms that the constants beside it tag
(`PARAM_TYPE_SLICE`, `INTENT_STRING_FORM`). [Reserved keys](#reserved-keys) lists each slice's keys after 3a that the
table holds, and keeps a row after its slice ships, and
[Planned keys](#planned-keys-slice-13) describes the slice 13 keys. A released key never changes meaning (D20). Every
key belongs to exactly one slice, and a test checks it ([plan](workflows-plan.md#rules-for-every-slice)). A slice
that ships in lettered steps tags a key with the step (`3a`).

- **`intent`** is a mapping with `outcome`. The string form is planned, not supported.
- **`intent.accept`** lists the checks that decide whether the workflow met its intent. A check has an `id` (a separate
  namespace from stage names) and exactly one of `file: <path>` or `run: [argv]` (the kinds are in
  [Terms](workflows.md#terms)). A `run` check is a list of strings, run directly with no shell, in the project root.
  Anything else is `INVALID_VALUE`.
- **`done_when`** lists check ids from `intent.accept`. A stage passes only when its `done_when` checks pass and it has
  [evidence](workflows.md#terms). An id that is not a check in `intent.accept` is `INVALID_VALUE`, at the entry.
- **Load rules for slices 2 and 3a.** A NUL character in `prompt`, in the text of a `prompt_file` or in a default
  (`params.goal.default` or `params.<name>.default`) is `INVALID_VALUE`, because no file with a NUL can run. A `..`
  segment in the first word of a `run` check (`run[0]`) is `INVALID_VALUE`, because it would leave the project root. A
  `done_when` list holds at most 64 ids (`INVALID_VALUE`).
- **`typed_input`** lets a person type messages to the stage's agent while the stage runs, from the canvas of the
  `flow view` that started the run. A value that is not `true` or `false` is `WRONG_TYPE`. A workflow with such a stage
  always needs trust, and the summary names the stage. Only `claude` takes typed input in this release (see
  [Harness invocation](#harness-invocation)). A `kiro-cli` stage runs as without it, with a note. The canvas server
  takes the messages with `POST /api/runs/{id}/stages/{stage}/input`. The canvas page has no box for them yet.
- **`params`** are named inputs of a run, and every value is a string. `params.goal` is always the run's goal text,
  declared or not. With no default, a run without `--goal` is a usage error. `params.<name>` has `type` (`string`, the
  default) and may have `description`, `default` and `required`. Other types are planned, not supported. A param with
  no default and no value, and not `required`, renders as the empty string. An empty string is a value and satisfies
  `required`.
- **Stage kind.** A stage has exactly one stage-kind key (`STAGE_KIND_MISSING`, `STAGE_KIND_AMBIGUOUS`). This release
  knows three: `agent`, which names an installed Konductor agent and is required in that kind, and `human_review` and
  `human_input` ([slice 5](#human-gates-slice-5)). [Slice 7](#reuse-slice-7) adds `uses`. A stage with no stage-kind
  key, including one with no `agent`, is `STAGE_KIND_MISSING`, not `MISSING_KEY`. `flow check` does not require the
  agent to be installed; `flow run` does. A stage `name` is unique (`DUPLICATE_STAGE`), and `start`,
  `end`, `run` and `halt` are reserved (`RESERVED_NAME`) as canvas graph markers.
- **`outcome`** is one line saying what the stage should produce. It follows the same 1 to 300 character rule as
  `intent.outcome` and is absent when the stage does not declare it.
- **`outputs`** maps an output name to a file the stage must leave behind, as in `outputs: { design: DESIGN.md }`. The
  name follows the output name pattern and is unique in the stage (`DUPLICATE_KEY` otherwise). The value is a path that
  follows the path rules. The map keeps its declared order. The [stage prompt](#stage-prompts) names the paths. Only the
  runner checks them on disk. A later slice may accept a mapping as the value ([Planned forms](#planned-forms)).
- **Model.** A stage has no `model` key in this release. It uses its agent's model (D11), from the installed agent file
  or definition.

## Stage prompts

`prompt` (inline text) or `prompt_file` (a Markdown file) says what a stage does.

- At most one is set; both is `INVALID_VALUE` at the `prompt_file` value. With neither, the stage uses the fallback line
  below. A project workflow reads `prompt_file` only from `.konductor/workflows/` (the [trust hash](#trust) covers
  it), a user workflow only from its own folder, and a shipped workflow has no `prompt_file` yet: the binary holds one
  text for each shipped workflow, so a shipped text that names one is `INVALID_VALUE` and the Library cannot list it
  as ready. A shipped workflow that needs prompt files waits for a table that carries them and a copy that writes
  them. A path that breaks the [path rules](#rules-for-every-file), a missing file, or one that breaks the file rules,
  is `INVALID_VALUE` at the `prompt_file` value.
- **Template references.** The reference pattern is `\{[a-z0-9][a-z0-9-]*\.[a-z_][a-z0-9_-]*\}`, as in `{run.goal}` or
  `{plan.design}`. Any other `{` or `}` is literal, so a JSON shape such as `{severity, file, line}` is fine. Slice 2
  fills in `{run.param}` and `{stage.output}` before `stage_prompt` runs. `{stage.output}` renders as the output's
  relative path, not the file's content, so text that an earlier stage wrote stays out of the prompt body. A stage that
  needs the content reads the file. A reference may name an output of the same stage or of an earlier stage. A reference
  to an output that the named stage does not declare, or to an output of a later stage, is `INVALID_VALUE` at load time,
  at the reference. A reference whose scope is neither `run` nor a stage of the file is `INVALID_VALUE`, and the
  message says to write `\{...}` for literal text (D105). **The escape.** Slice 2 defines it. A run of backslashes
  directly before a reference-shaped `{...}` counts in pairs: each pair is one literal backslash. A backslash left over
  escapes the brace, so the text `{...}` is literal and the left-over backslash is dropped. A backslash anywhere else
  is literal. The rule is for the text after YAML has read the scalar, so in a double-quoted YAML string each backslash
  is written twice. A file written before the escape keeps its meaning, because slice 1 rejected every text with a
  reference-shaped match, and text with no such match renders as itself. References are read in `prompt` and in the
  text of `prompt_file` only, and braces in any other value (an `outcome` too) are literal, except in a `with` value of slice 7. A param value and a
  rendered output path are never read again. The engine parses templates once at load and never substitutes them by
  regex scanning.
- **Exports.** The rule for `{{` in a Kiro export (D17) is in [the exports
  note](workflows-exports.md#stage-prompts-in-an-export).

`stage_prompt` (D10) is a pure function in the engine's core, and nothing else builds a stage prompt. It takes the goal
text, `intent.outcome`, the ordered stages and the current stage. Line ends become
`\n` and surrounding whitespace is trimmed. The output is the lines below joined with `\n`, with no final newline. Angle
brackets mark what is replaced.

```text
Goal: <goal>
Workflow outcome: <outcome>
Stage outcome: <stage-outcome>

You are stage <N> of <M>: <name>.
Earlier stages: <earlier>.
Later stages: <later>.
Anything earlier stages produced is in the workspace files.
All file paths are relative to the project root.
Files this stage must write: <outputs>.

<authored>
```

- `<N>` counts from 1 and `<M>` is the number of stages. `<earlier>` and `<later>` list the stages before and after, in
  workflow order, as `name (agent-id)` separated by `, `, or `none`. A gate is listed as `name (human_review)` or
  `name (human_input)`, and a `uses` stage as `name (uses <target>)`, with the target as written.
- The line `Stage outcome: <stage-outcome>` is slice 1, with the `outcome` key. The function emits it only when the stage declares `outcome`.
  A stage with no `outcome` gets the preamble without the line, byte for byte.
- The line `Files this stage must write: <outputs>.` is slice 2 (it comes with `outputs`). The function emits it only
  when the stage declares `outputs`. `<outputs>` is the output paths in declared order, separated by `, `. A stage with
  no `outputs` gets the preamble without the line, byte for byte. The golden tests cover both forms.
- `<authored>` is the trimmed authored prompt, or with none the fallback line
  `Do the part of this work that fits your role.`

The runner adds its ending after a blank line and must not change the shared text. The ending is the
[stage result](#stage-result) block. Golden tests for the function and the runner use the same text. A later export
adds its own ending the same way ([exports](workflows-exports.md#stage-prompts-in-an-export)).

## Stage result

The runner reads a stage's result from the session's final message, so an agent with no write tool can return one (D8).
After the shared text and a blank line, the runner adds this fixed ending. It is literal text with nothing to replace,
and `PLAN.md` is an example. Golden tests keep it byte-exact, like the preamble:

```text
End your final message with one line, and put nothing after it:
KONDUCTOR_RESULT {"status": "success", "outputs": ["PLAN.md"]}
Use "failure" as the status if you could not do the work. List each file you wrote in "outputs", or use [].
```

- **Where the runner reads it.** The final message is the stdout of `kiro-cli chat --no-interactive` and the `result`
  field of the last `result` message of `claude -p --output-format stream-json --verbose`
  ([Sources](workflows.md#sources)). The runner takes the last line that starts with `KONDUCTOR_RESULT `, so an
  example quoted earlier in the message does not count. Over ACP, the runner
  keeps the last 1 MiB of the agent message text that it builds from the updates, as the output of the session (D45).
- **Shape.** The rest of that line is one JSON object. `status` is `success` or `failure`, and `outputs` is a list of
  paths, not names, that follow the [path rules](#rules-for-every-file). Other keys are ignored.
- **Invalid or missing.** The stage is `blocked`, and the run state records the reason, when:
  - the line is missing (`RESULT_MISSING`);
  - its JSON is invalid, a field is missing or has the wrong type, or an `outputs` path breaks the [path
    rules](#rules-for-every-file) (`RESULT_INVALID`);
  - `status` is `failure` (`RESULT_FAILURE`);
  - the session cannot start, exits with a non-zero status, or its owner was ended by a signal (also while a check
    runs), the repo tool configuration changed, or an ACP permission was denied, or an ACP adapter serves only v2, 
    or a gate's declared path fails its start check or cannot be written, or the child run of a `uses` stage cannot be
    made (`SESSION_FAILED`, one code for all of these, with the cause in the stage message, and the denied tool for a denied
    permission; for a gate and a `uses` stage the cause is in its `detail`);
  - the user asked the run to stop while the stage ran, or before it started (`STOPPED`, see [Stopping a
    run](#stopping-a-run)). A stop wins over a result: a session that was ended for a stop blocks its stage even when
    its last message holds a success line, and a `done_when` check that was ended for a stop blocks it too;
  - a loop's last pass failed (`LOOP_EXHAUSTED`, see [the loop rules](#what-a-failure-does));
  - the child run of a `uses` stage halted: the `uses` stage takes the reason that [the table of
    Reuse](#what-a-used-workflow-does) gives, `CHILD_FAILED` for a stage that missed its bar and the child's own reason
    otherwise, and a dead owner settles a `running` or `waiting` `uses` stage as `SESSION_FAILED`;
  - a person rejected a gate (`REJECTED`), or input ended at the prompt of one, a fake script has no usable entry for it, or its prompt opened with no terminal in the foreground (`NEEDS_PERSON`, see [Human gates](#what-a-gate-does));
  - the harness reports that the session timed out, or one of the stage's checks is ended at its limit, or a gate waited 60 minutes with no answer (`TIMEOUT`, see
    [Limits](#limits) and [Human gates](#what-a-gate-does)). A check is a command that the engine starts and kills at the limit, so the verdict is the
    engine's own kill and not a late clock comparison.
- **Then the evidence.** Before a stage starts, the runner records the state of each declared output: absent, or its
  size, modification time and content hash. After the stage it checks each declared output path on disk. An output
  passes only if it was absent before and exists now, or its modification time or content differs from before. A
  declared output that is absent is `OUTPUT_MISSING`. An output that existed before and is unchanged is
  `OUTPUT_UNCHANGED`. A link, a directory, a pipe or an unreadable file counts as absent. A file is hashed only up to 16
  MiB, and at most 64 MiB for the outputs of one stage. Past either limit it is judged by size and modification time,
  so a same-size rewrite within one timestamp tick of a file over the limit reads as unchanged, which blocks and never
  passes falsely (D106). This catches a stale or committed file, not a forged touch. The runner then runs the
  `done_when` checks. A failed check is `CHECK_FAILED`. The reported `outputs` go into the run state and are not proof.
  The canvas API serves them as project-relative paths only: it leaves out a path that breaks the [path
  rules](#rules-for-every-file), with the same check that the result parser uses, and it reads the events log before the
  state, so a `passed` event always carries its outputs (D131). It serves at most 256 paths per stage and leaves out any
path over 1024 bytes; the stored list is not cut, and what a stage may report is unchanged (contract 1.17.11). Checks in `intent.accept` test the workspace as it is and have no freshness rule.

## Harness invocation

How the runner starts each runner harness. The conformance check re-tests these ([Sources](workflows.md#sources)).

- **Kiro CLI (`kiro-cli`).** `kiro-cli chat --no-interactive --agent <agent-id> "<prompt>"` plus an engine flag. Kiro
  CLI has the engine values `v1`, `v2` and `v3` (`--agent-engine`), and this design uses two. The runner passes `--v2`
  with a `kiro-cli-v2` agent file and `--v3` with a `kiro-v3` file (D16). The engine comes from the shape of
  the agent file: `allowedTools` is V2 and `permissions.rules` is V3, and a file with neither or both exits 64, and so does a V2-shaped file below the top level of `.kiro/agents/`, which
  Kiro 2 never loads, while a V3-shaped subfolder file works (D76). A
  `kiro-v3` file under `--v2` is not refused. Kiro ignores its `permissions`, so the agent runs with no allow rules
  (D28). The runner never starts that pair, because it passes the flag that matches the file.
- **Finding the agent.** The runner resolves a stage's agent the way the harness will, from one catalog per harness.
  The trust summary, the ambiguity check and the hash scan use that same catalog, so the file the summary names is the
  file the session runs (D42, D44). The Kiro catalog is the working directory (the project root), then `$HOME`, and the
  first definition wins (D42). An install made with another `--target` is visible only if that directory is the project
  root or `$HOME`. Kiro finds an agent by the `name` in its JSON, and the trust summary and the Kiro harness use one
  lookup and one parse of that file, so they never read two files (D73). If neither has the agent, `flow run` fails
  before the first stage. The message names the agent, the
  install index (`~/.konductor/installs`) and the target that has the agent, if any. A Kiro markdown agent, two files that may be the
  agent, a file this build cannot read and a V2-shaped file in a subfolder give no engine, so `flow run` on the Kiro harness fails before the first
  stage and before the trust question with exit 64, and the harness starts no session (D73; #231 is merged,
  squash `fa0694023`). The Claude check that the agent is visible uses the same lookup as the run, by the front
  matter `name` and not by an `<id>.md` file name (D74, at the #232 head `435c773bd`, not merged). The Claude Code
  catalog finds an agent the way Claude does: by the `name` field in the front matter of the files under `.claude/agents/` and its
  subfolders, in each folder from the working directory up to the git top folder (the project root search rule, D25),
  then the user folder (D32, D44), except that `claude-acp` has no user folder (D44, D45). For `claude-acp`, an agent
  that exists only in the user folder is also exit 64. A file with no `name` is not an agent of that id. A name matches
  as an exact string,
  with no trimming and no case folding, and only `.md` files with front matter count. The fake harness uses the Kiro
  rule. The summary names the file it read and lists the tools the runner lets the agent run without asking.
  **Refusal.** The agent is Unknown if the catalog of the summary and the catalog of the harness would resolve it to
  different files (D42, D44), if two repo files declare the requested `name` (for Kiro, in the JSON `name`, D67), or
  if the Claude file that declares it has a file stem different from that name (D32), or if a Kiro file that this build
  cannot read mentions the id, or is an `<id>.json` object with no `name` (D66, D68). The trust summary then names
  every file involved. `flow check` and `flow
  show` print that summary, and `flow run` and `flow trust` print the same text, then exit 77 with
  `tool_config_unreadable`. The unreadable message prints the files too. The summary text of an Unknown agent has no
  `--json` shape yet, and the contract of step 1g (`openapi.yaml`) fixes one if the Designer needs it. `flow check`
  still prints the hash, because the files are readable. Across folder levels the Claude catalog mirrors Claude's order
  ([Which definition wins](#harness-invocation)), and the question of a repo file that shares an id with an installed
  agent stays [deferred](#deferred-to-a-later-slice). The rule concerns only the id the stage asks for: an unrelated
  agent whose name differs from its file stem blocks nothing (D32).
- **Agent files this build cannot read.** This list is read from `agent_catalog.rs` at the #175 head `258790f46`. Each
  case says what the build does: **refuses** means `flow run` and `flow trust` print the summary and exit 77 with
  `tool_config_unreadable`, whatever `--trust` or `--yes` says, while `flow check` still prints the hash;
  **shows unreadable** means the summary names the file and says "tools: unreadable" plus the reason, the runner
  pre-approves nothing, and the user is asked for the hash as usual. The hash covers every file under `.claude/agents/`
  and `.kiro/agents/` in both cases. The search stops at the nearest folder that has a file for the id and does not go
  on to a home file. A file that names the id only in its body is not a candidate.
  - **Claude agent files** (`.md` under `.claude/agents/` and its subfolders; a link to a regular file counts as that
    file; a byte that is not UTF-8 reads as U+FFFD, D66). The front matter opens at a first line that is `---` and ends
    at the first `---` after it, wherever that `---` stands in its line, as Claude Code splits it (D65). "Mentions" is a
    literal match, with the case as given, on the front matter up to that first `---`, and on that text once the
    escapes of a double-quoted value are decoded (D61, D67). A file is an **unreadable candidate** when it mentions the
    id in one of these forms:
    - front matter that is not fully readable, or a `name` key that is not a plain `name:` line at column 0: a quoted
      key, a space before the colon, flow style, an indented root mapping, a value that is empty or starts with `|`,
      `>`, `&`, `*`, `!`, `{` or `[`, and two `name` keys;
    - a `name` value that is an alias (`*n`), also with the alias on the next line, and an alias in an entry whose key
      this build cannot read, when the id appears anywhere in the front matter;
    - a double-quoted `name` value with a backslash escape (`"k\u002darchitect"`), also over several lines, and a
      backslash before a carriage return;
    - a plain `name:` value that is the id once it is cut at a tab before `#`;
    - a line break other than LF or CRLF in the front matter: a lone carriage return, NEL (U+0085), LS (U+2028) or PS
      (U+2029);
    - an opening `---` line that this build does not take, such as one after a blank line, or `---yaml`. A leading byte
      order mark is skipped, because Claude Code loads such a file (D85). The Kiro markdown rule below is unchanged;
    - a `---` inside the front matter before its closing `---` line, such as `name: k-architect---` (D65);
    - a file that cannot be read at all (not a regular file, over 1 MiB, or an error) when its file stem is the id,
      because the name inside cannot be seen. Any other unreadable file is not looked at.

    A plain `name:` value that is another agent (`k-developer-frontend`), a readable front matter with no `name`, a
    file with no front matter, and a front matter that never mentions the id are not candidates. **Outcome:** a lone
    unreadable candidate **shows unreadable**. A lone file that declares the id **refuses** when its file stem is not
    `<id>`, and shows its tools when it is `<id>.md`. Two or more candidates in the folder, of any mix, **refuse**.
  - **Claude `tools` and `memory`** (the file is a definition, and its tools are Unknown, so it **shows unreadable**
    and never refuses): more than one `tools` key; a list that is not a plain inline or block list (`|`, `>`, `&`, `*`,
    `!`, `{`); a `[...]` list that is not closed or has a quoted item; a parenthesis that is not closed or a comma
    inside parentheses in a `[...]` list; an item outside `[A-Za-z0-9_*:.-]+` other than the `Agent(...)` form, such as
    `Bash(git status)` (D31, D35); a `tools:` value with text on an indented line after it (`tools: Read` then
    `  , Write`) (D67); and a `memory` key with a `tools` list, unless its value is a plain word of letters that is not
    `user`, `project` or `local` (D68, D69). A list that has `*` is shown as `*` alone. An empty list pre-approves
    nothing. No `tools` key means every tool is available and none is pre-approved. `permissionMode`, `hooks`,
    `mcpServers` and `memory` are named on the "also sets" line.
  - **Kiro JSON files** (`.json` under `.kiro/agents/` at any depth, dotfiles included, D69). Kiro CLI names an agent
    by the `name` in its JSON, not by file name (D67). A file whose `name` is the id (a string) declares it, shows its
    `allowedTools` as the tools, and shows unreadable when there is no `allowedTools` list of strings. A file whose
    `name` differs or is not a string is not that agent. Kiro loads files that a strict JSON reader refuses, so this
    build reads leniently (nesting to 128 levels, a repeated key that it does not read) and never shows the tools of a
    file it cannot rely on (D66, D68). A file that is not UTF-8, does not parse, repeats `name` or `allowedTools`, or
    holds a number that overflows an f64 (`1e999`) is an **ambiguous candidate** when its text mentions the id, as
    written or once the JSON escapes are decoded, whatever its file name is. An `<id>.json` object with no `name` (or
    only `Name`, or `{}`) is ambiguous too, because Kiro 3 takes the file name for the id. **Outcome:** two files that
    declare the id, and any ambiguous candidate, **refuse**. An `<id>.json` that cannot be read and does not mention the
    id **shows unreadable** and does not refuse. `permissions`, `hooks`, `mcpServers`, `includeMcpJson`,
    `useLegacyMcpJson` and `toolsSettings` are named on the "also sets" line.
  - **Kiro markdown files** (`.md` under `.kiro/agents/` at any depth, dotfiles included; Kiro 3 only, but this build
    cannot tell which engine runs, D69). Kiro ends the front matter at the first line that starts with `---` (`----`,
    `---x` and `--- # c` end it too, an indented ` ---` does not), so a `---` inside a line is plain text and the `name`
    after it counts (D71). The Claude cut is not used here. The id is the front matter `name`, or the file stem when
    there is none. A file with no front matter block is not a candidate, so the prompt file of a JSON agent
    (`<id>.md`, `prompts/<id>.md`) is not a second declaration (D71). **Outcome:** a declared agent **shows
    unreadable**, because this build does not read the tools of a Kiro markdown agent, and does not refuse in the
    summary or in `flow trust` (D70). The Kiro harness refuses to start a session for it (D73). A file
    that opens a front matter block with no `name` and the id for its stem is ambiguous, and so is one whose front
    matter this build cannot read in full (the forms of the Claude list above, except a `---` inside the front matter, read on the Kiro cut; a byte that is not
    UTF-8 reads as U+FFFD) and that may name
    the id, or whose opening `---` line is in a form this build does not take: all of these **refuse**. Two files that
    declare the id **refuse**. A file called `<id>.md` that cannot be read **shows unreadable**.
  - **Entries the scan cannot read** are not agent forms and are listed under [Trust](#trust): a link to a folder or a
    link that leads nowhere, a link in place of `.claude` or `.kiro`, a folder over 512 entries or 4 levels, a file over
    1 MiB, more than 16 MiB in all, and a name that is not UTF-8. These **refuse**, `flow check` prints `trust hash:
    none`, and no hash is given.

  The install record never hides an Unreadable file ([Trust](#trust), D59). The over-claims and display gaps that the
  last red-team pass listed are follow-up 25 and are not promised here.
- **Which definition wins.** Claude Code documents its order when definitions share a name: managed settings, then
  `--agents`, then the project's `.claude/agents/` (the directory closest to the working directory wins), then
  `~/.claude/agents/`, then plugins ([Sources](workflows.md#sources)). The runner passes no `--agents`, so a repo
  agent file that declares `name: <id>` wins over an installed `~/.claude/agents/` file that declares it, which matches
  the project-first order above. If the working folder and the home folder both define a Kiro agent id, the working
  folder's definition wins, as Kiro does (D42).
- **Kiro permissions.** The runner passes no `--trust-tools` flag on Kiro V2 or V3 (D43). The agent file is the single
  source of what the session may do without asking: its `allowedTools` on V2 and its `permissions.rules` on V3. The
  trust summary lists the agent's own allow rules. The runner never passes `--trust-all-tools` (D19).
- **Claude Code (`claude`).** `claude -p "<prompt>" --output-format stream-json --verbose --agent <agent-id>
  --allowedTools "<rule>,<rule>"`, with the stage's final message in the `result` of the last `result` message. The
  prompt comes right after `-p`, so `--allowedTools` cannot take it as a rule. `--agent` makes the session run as the
  stage's agent, with its prompt, model and `tools`, and that `tools` list caps which tools the session has. The runner
  does not pass `--bare`: it does not load project agents, and Claude then exits 1 for a project agent (D34).
- **Claude permissions.** Claude has no approval list separate from `tools`. The runner passes `--allowedTools` with one
  rule for each tool in the `tools` list of the definition the harness would use, so every tool the definition makes
  available runs without asking. That is wider than the Kiro allow list of the same agent. For `k-architect`, the Kiro
  list holds `fs_read`, `fs_write`, `shell` and five read-only `@aws-mcp` tools, and the Claude `tools` add `WebFetch`,
  `WebSearch`, every `mcp__aws-mcp__*` tool and `Agent`. [Step
  1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance) owns the map from tools to rules. A definition with no
  `tools` key makes every tool available and pre-approves none, so it gets no `--allowedTools`. The runner passes no
  permission mode, so a call that neither the flag nor the user's settings allow is denied. The user's settings can deny
  a tool in `tools` but cannot add one outside it (D19).
- **Claude typed input.** A stage with `typed_input: true`, in a run that `flow view` started, runs as `claude -p
  --input-format stream-json --output-format stream-json --verbose --replay-user-messages --permission-prompts none
  --session-id <uuid> --agent <agent-id> --allowedTools "<rule>,<rule>"`. The prompt is the first user message on
  standard input, and typed text never goes in an argument. The runner builds each line itself from plain text, so a
  typed line that looks like a control request is only the text of a user message. A message typed during a turn waits
  for the turn's `result`, then goes as the next turn with the result block of [Stage result](#stage-result) after it.
  When a turn ends with nothing queued, the runner closes standard input and judges the stage on that turn. The
  stage's `outputs` are those every turn reported, each once, in the order first seen. A message that comes after that
  is refused. The stage keeps one time limit across its turns and takes at most 20 typed turns, and at most 20
  messages wait for one turn. A message that starts with `/` past white space and Default_Ignorable_Code_Point
  characters, or has an `@` at its start or after any character that is not a letter or digit, is refused: Claude Code
  reads an `@<path>` at the start or after white space as a file to attach, and the rule leaves a margin past that.
  `a@b.com` and `x@y` pass, and `(@x)` and `a,@x` are refused. Each typed message is kept in the stage's output file
  as an `input` record, cleaned. `--permission-prompts` needs Claude Code 2.1.259 or later. The runner reads `claude
  --version` once per run, and a fourth part such as `2.1.346.1964` is not compared. With an older one, or one it
  cannot read, the stage runs as without typed input, with one note that says which. `flow run` takes no typed input,
  and such a stage runs as any other there, with one note.
- **ACP harnesses (optional).** `kiro-cli-acp` and `claude-acp` start one ACP adapter for each stage, instead of one
  CLI process, and it ends with its process group when the stage ends. The rules, the agent selection checked for each
  harness, the permission answers (D46) and the known limits are in [step
  1f-3](workflows-plan.md#1f-3-acp-harness-optional) (D45).
- **Versions.** The runner checks ran on one pre-release build. Each tool has conformance checks that repeat them in
  real runs on a public release, and pin a minimum version of the tool. [Step
  1f-1](workflows-plan.md#1f-1-process-launcher-and-kiro-cli) owns Kiro CLI's checks, and [step
  1f-2](workflows-plan.md#1f-2-claude-adapter-and-conformance) owns Claude Code's. Each runs before its step merges. The
  minimum for Kiro CLI is 3.3.0, and it is re-checked on a public release before release (D29). The minimum for Claude
  Code is 2.1.323, the lowest build the checks ran on, and it is re-checked on a public release before release (D34).
  Those two minimums are for `kiro-cli` and `claude`, and they do not change. The ACP harnesses have their own minimums,
  with no upper bound: Kiro CLI 3.5.0 for `kiro-cli-acp`, and the Claude ACP adapter 0.108.1 for `claude-acp` (D45).
  `konductor doctor` reports a version below any minimum as a `warn`, and that does not change its exit code.

What a native export needs is in [the exports note](workflows-exports.md#harness-invocation-for-exports).

### Limits

These are fixed in the first release. A per-run override can be added later without changing a released key (D20).

- **Time.** A gate's wait is timed by the owner on a monotonic clock ([Human gates](#what-a-gate-does)). A stage may run for 30 minutes of wall-clock time (a `uses` stage has none of its own, [Reuse](#what-a-used-workflow-does)), and a check for 10 minutes. The launcher starts the
  session program of a Kiro or Claude harness under `timeout -k 10 <limit in seconds>` (GNU `timeout`, or `gtimeout`
  where it exists, found in an absolute folder of `PATH`), so the kill grace is 10 seconds (`KILL_GRACE_MS`). The launcher starts each session, and each `run` check, with
  `KONDUCTOR_SESSION_MARKER=<token>` in its environment, a 128-bit random token written as 32 lower-case hex digits that
  the run state records with the group, where `/proc` is readable (D122). `timeout` is the leader of the session group, so
  the deadline is enforced even if the owner dies (D51). GNU coreutils `timeout` ends the whole group at the limit. The
  uutils `timeout` only signals the group with TERM, so a descendant that ignores TERM can outlive the limit when the
  owner is dead. On Linux the next run's sweep ends such a descendant by its session marker, while it is still in the recorded group (D122, D126). The launcher runs `timeout --version` once per path, with a 2 second bound, and caches the answer for
  the process. Output with "GNU coreutils" means GNU, and anything else is the weaker flavor. The strict whole-group
  guarantee is stated for GNU only. With the other flavor, the owner loop still kills the group while the owner lives
  (D56). Under `timeout`, the launcher reports an exit status of 124 or 137 as `TimedOut` only when its own clock has
  reached the limit. An earlier 124 or 137 is a normal exit and becomes `SESSION_FAILED` (D52). An agent stage is `TIMEOUT`
  only when the harness reports `TimedOut`. Elapsed time alone is no verdict, so a laptop suspend or a clock step does
  not make a finished stage `TIMEOUT` (D57). If neither program is on the PATH, the launcher runs the program directly
  and prints one warning, the limit then depends on the owner, and an exit status is never reinterpreted. The Kiro
  harness finds `kiro-cli` in the absolute folders of `PATH` only, and `flow run` exits 64 when it is not found
  (`doctor` uses the same lookup). The launcher starts nothing when `/bin/kill` and `/usr/bin/kill` are both missing
  (D78; #231 is merged, squash `fa0694023`). The Kiro
  and Claude session programs, the ACP adapter (#296) and the checks run under `timeout` where there is one. The
  adapter's limit is set beyond the stage limit and the owner's own cancel, wait and group end, so those come first while
  the owner lives. Without `timeout` the adapter runs directly and its limit lasts only while the owner does (D52,
  D110). A session program of every harness, the ACP adapter and a `run` check each start with a `PATH` made of the
  absolute folders of the owner's `PATH` only, so a file in the project cannot stand in for a program that an
  interpreter line looks up by name (#296). Where `timeout` is not found, `flow run` warns and runs the checks with the limit of the owner, while `flow
  verify` refuses a `run` check, on purpose: it has no run to halt and records no process group. All the checks of one
  run, or of one `flow verify`, share one hour (a run and its child runs share one, [Reuse](#what-a-used-workflow-does)), counted on a monotonic clock started with the run, not counting the time a gate waits, and not on the wall clock (D121), and the cap also ends a running check as `TIMEOUT`. On expiry the whole
  process group gets a terminate signal, and is killed after the grace. On an ACP harness it sends `session/cancel` in
  the same step as the terminate signal, so there is one wait in total (D45). It sends `session/cancel` at the stage
  limit only, and never on a signal to the owner (D53). The stage is `blocked` with the reason `TIMEOUT`.
- **ACP adapter.** A frame is at most 4 MiB, the queued frames are at most 8 MiB, and the unwritten output is at most
  1 MiB. A request id is a number or a string of at most 256 bytes. A stage may hold at most 1000 requests other than
  permission requests. After a cancel there is one 10 second grace. The deadline is checked before every frame (D45).
  Any breach of these limits ends the stage as `SESSION_FAILED`: the stage is blocked and the run halts as usual
  (exit 1).
- **Output.** The runner keeps the last 1 MiB of a harness session's stdout, because the result line is the last line of
  the final message. The Claude harness keeps the last 16 MiB, because its reply is one JSON document that writes
  `result` before `usage` and `permission_denials`. The launcher can also keep the first bytes of stdout. The Claude harness keeps the first 64 KiB, and when the whole
  reply does not parse and the exit status is 0, it reads the top-level `result` string from that head (D77; the
  launcher is in #231, merged with squash `fa0694023`, and the Claude harness in #232, open). When a Claude reply cannot be read and the output
  hit the cap, the stage's failure note says that the output was truncated and names the cap (D64). Over ACP, the runner keeps the last 1
  MiB of the agent message text that it builds from the updates, as the output of the session (D45). It keeps the last
  256 KiB of a check's output. The runner shows the last 4 KiB of a session's stderr, with the failure line, on the
  terminal only, and never writes it to the run state (D50).
- **Params.** Each param other than `goal` is at most 65536 characters (code points), and a rendered stage prompt is at
  most 102400 bytes (100 KiB). No value and no prompt holds a NUL character. A longer value or prompt, or a NUL, is a
  usage error (exit 64), and on the canvas 422 `bad_params`. Step 1f-1 checks the host's command-line argument limit
  against this.
- **Budgets.** A cap on cost or tokens waits for slice 12.

### Stopping a run

In this section, `running` includes `waiting` ([Human gates](#stop-resume-verify-and-a-dead-owner)).

A user stops a run with `flow stop <run-id>` or with the canvas API's `stopRun` (D133). Either one makes the request,
which is an empty file named `stop` in the run's folder, `.konductor/runs/<run-id>/stop`. It is created exclusively with
mode 0600. A second request, with a regular file `stop` already there, succeeds and changes nothing, and the owner never
removes the file. A `stop` that is a link, a folder or a pipe is an error, and so is a run folder that is a link. Every
message of a failed request names a path from the project root and never an absolute path.

Only the run's owner acts on the file. It looks before each stage, when a session or a check launches, at the first turn
of the wait, and after that at most every 250 milliseconds. It never opens the file, so a pipe in its place cannot block
it, and only a regular file counts. When it finds the request it prints that a stop was requested and that ending the
session can take up to 12 seconds. It ends the open session or check as [Time](#limits) says for a deadline: a terminate
signal to the group of the session it started, 10 seconds of grace, then kill. It marks the stage `blocked` with
`STOPPED`, writes the run as `halted` with `exit_code` 1, and `flow run` exits 1. Later stages stay `pending`. The events
are the stage `running` (`waiting` for a gate), the stage `blocked` with `STOPPED`, and `run_finished` with `halted` and
exit code 1.

- **Order.** When several things end a session at once, the order is that the program exited, then a signal to the
  owner, then the stop, then the deadline. The owner looks at most every 250 milliseconds, so a request that lands
  within one look before the deadline can lose to `TIMEOUT`. That is by design.
- **Between stages.** A stop that arrives between two stages, or before the first, blocks the stage that was next, and
  no session starts. The entry of a loop repeat is such a stage. That stage's `running` and `blocked` events come
  together. A gate that never waited logs `blocked` only.
- **After the last stage.** A stop that arrives once the last stage has ended leaves the run `passed` with exit code
  0. A gate that waits has not ended, so a stop during its wait blocks it with `STOPPED`. A request is not a result. A failed loop tail with passes left has not ended, and a run with an exhausted
  `continue` tail ends `halted` ([Loops](#stop-resume-and-verify-with-repeats)).
- **Checks and verify.** A `done_when` check that is running is ended the same way, and its stage is blocked with
  `STOPPED`. `flow verify` looks for no stop file, so a request does not end it.
- **Nobody else signals.** The server and `flow stop` signal no process, and the file holds no data, so it cannot name
  one. A program that predates this rule never reads the file, and its run goes on. A program that predates the reason
  `STOPPED` reads a run with that reason as unreadable (contract 1.17.13). The run leaves its list of runs, `getRun`
  answers 404 for it, and its `stage_state` event is left out. Versions are not mixed on one workspace while runs are
  stopped.
- **ACP harnesses.** An ACP harness (step 1f-3, #296) takes the same stop check: its wait looks at it, ends the adapter's
  group like the other harnesses, and reports `Stopped`, so the stage is `blocked` with `STOPPED`. A stop between stages
  still applies.

`flow stop <run-id> [--json]` finds the project root as `flow run` and `flow verify` do (the rules are the same) and reads the run state. It looks at who
holds the workspace lock only when the state says `running`, and it looks at the lock without taking it. It then writes
the request and returns at once, without waiting for the owner. On success it prints "Saved a stop request for run
`<id>`." and a second line that the run's owner ends the session when it sees the request, which can take about 12
seconds. Under `--json` it prints `{"run_id": "<id>", "stop": "requested"}`. It refuses with exit 1 and writes nothing in each case
below, and the message says which:

- the state is not `running`: "Run `<id>` is not running. Its status is `<status>`.", and it reads the state again
  before it answers when the lock is free or held by another run, so a run that ended in between gets this sentence;
- the state says `running` and the lock is free: "Run `<id>` is not running: its owner is gone. The next `flow run` or
  `flow view` ends it.";
- the state says `running` and the lock is held by another run or by a `flow verify`: "Run `<id>` is not running: its
  owner is gone, and another run or check holds the workspace.";
- the lock cannot be looked at, or the request cannot be saved, with the message of the failure.

A lock held by this run, or held with a record that cannot be read or while a start is taking the claim, counts as a
live owner, so the request is written and the exit is 0. A run id that is not one, a run that is not in this project
and any error in reading the state exit 64. `flow stop` settles nothing: a run whose owner is gone stays `running`
until the next `flow run` or `flow view` ends it.

`stopRun` is `POST /api/runs/{id}/stop` with the body `{}` (contract 1.17.14; the contract owns its answers). It checks
in this order: the body, the run id, the state of the run, the starts lock of the server, a dead owner, and then the
holder of the workspace lock. It answers 202 with the run as read, still `running` or `waiting`, as soon as the request is written,
and it never signals a process. A client allows about 12 seconds for the stage to read `blocked`. A 202 can still end
with `passed`, with `halted` for another reason, or with a run that goes on when its owner is older than the operation.
A request that arrives while the claim is busy, or while the lock record cannot be read, is written and answered 202.
The answer 409 `not_running`, "The run is not running, so there is nothing to stop.", has three causes under one code and
one sentence: the run is not `running`; its owner is gone, in which case the route first settles the run to `halted` as
every read does; or another run or a `flow verify` holds the lock, in which case it writes nothing. Repeated requests are
idempotent: each answers 202 with one marker file, and 409 once the run has ended. A malformed run id is a 404, as for
`getRun`. The route holds a connection slot as a piece of work once its request is read, so the server does not close it
to make room for another.

This section goes with the three pull requests of the stop, all merged: #600 (the owner side and the reason `STOPPED`,
contract 1.17.13), #603 (the route, contract 1.17.14) and #606 (`flow stop`). The page's part is #611 (the sentence for
`STOPPED`) and #614 (Stop run calls `stopRun` and reads **Stopping** while it asks).

## Saving a file

`base_hash` is the SHA-256 of the file's raw bytes as 64 lower-case hex digits. A mismatch refuses the write, and `null`
means the file must not exist yet (D12). The writer stores the text exactly as sent: it adds or removes no byte order
mark, changes no line ending and adds no final newline. The one exception is a block scalar that replaces the last
value of a file with no final newline: its new text ends with a line break, inside the edited value, and no byte
outside the value changes (D41). That break is CRLF in a CRLF file. A plain or quoted prompt on the last line changes
only its value bytes, and no newline is added. The editor does not edit a prompt in a file that has a lone carriage
return anywhere, as CR-only breaks or among LF lines (D40). It does not edit a prompt in a file with mixed line
endings, any two of LF, CRLF and CR (D40). Each of these two refusals gives its own reason. Edits to `name`, `agent`
and whole stages still save in such files. A save ignores the file mode of a read-only file. The contract has no code for
a refused write on such a file, so this is a documented limit (D90, follow-up 45).

Anything that rewrites a workflow keeps every key it does not edit. Those keys keep their values and order. A writer
replaces only the bytes of the values it edits, and every other byte stays identical, comments included. The span of an
edited value runs from its first byte to its last, and a comment inside that span may be lost. Each editor has a
round-trip test with two parts. A save with no edit returns the input byte for byte, for a file holding every key. A
save that edits one value changes no byte outside that value's span, in a file with comments before, after and inside
keys. A key is added to the engine and the canvas in one change with such a test (D13).

## Trust

A project workflow runs only after the user confirms it, once per workflow (D14). User and shipped workflows need no
trust, unless the repo carries tool configuration files (see below) or the workflow, or a workflow it reaches through `uses`, has a `run` check or a stage with `typed_input: true`. A workflow with
at least one `run` check needs confirmation in every scope, shipped included, because the check starts a program of the
repo with the user's rights. The summary lists each argv whole, never cut, and the hash covers the commands (D109, D121). Other content that
comes from the Konductor binary is not a trust question. The bytes of a shipped workflow that a `uses` stage reaches are part
of the reaching file's trust hash ([Reuse](#resume-verify-and-trust-with-reuse)). Content written by a model or taken from a repository is not
trusted until the user confirms it. No setting turns trust off.

**What the trust hash covers.** The trust hash is a SHA-256 over the bytes of the workflow file, the bytes of every
`prompt_file` it names and the repo tool configuration files below, in a fixed order. The workflows a workflow reaches
through `uses` are added as [Reuse](#reuse-slice-7) says. The loader hashes the same bytes it parses, and reads a prompt file once even when two stages name it,
so a file edited after the confirmation cannot run. A change to another workflow in the repo that this one does not reach does not change this
workflow's hash. The hash pins the command line of each `run` check, not the code it runs.

The byte layout is fixed. The hashed input is the tag `konductor-trust/1` and a newline, then one frame per file. A
frame is a kind byte, the length of the path as 8 bytes (big endian), the path (UTF-8, `/` between parts), the length of
the content as 8 bytes, and the content. The frames are the workflow (kind `w`, empty path, so the file's name and
folder do not count), then each distinct prompt file (`p`, the path as written in the workflow) sorted by path in byte
order, then the `u` and `q` frames of [Reuse](#resume-verify-and-trust-with-reuse), then each tool configuration file (`c`, the path relative to the git top folder) sorted by path in byte order.
There is no frame for a file that cannot be read, because such a file has no hash. An unreadable prompt file is
`INVALID_VALUE` (exit 65), and an unreadable tool configuration file refuses the run (exit 77, `tool_config_unreadable`,
below). The hash is written as 64 lowercase hex digits. The tag changes with any change to this layout that alters the hash of a file with no `uses` stage.

**Repo tool configuration.** Some repo files are loaded by a headless run with no tool prompt, and others can approve a
tool or start a program on their own. They are `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`,
`.kiro/settings/mcp.json`, and the files under `.kiro/agents/`, `.claude/agents/`, `.claude/commands/`,
`.claude/skills/` and `.claude/hooks/`. Claude Code loads `.claude/settings.local.json` as well as `settings.json`
(`--setting-sources user,project,local`), and a hook in either runs with no prompt. Git usually ignores the local file,
and an edit to it still changes the hash. Skills and commands can carry `allowed-tools`, which pre-approves tools while
they run, and the scripts a hook runs are kept by convention under `.claude/hooks/`. When the folders searched contain
any of these, a run of any workflow, project, user or shipped, needs confirmation, and the hash also covers those files.
The summary lists them: for a settings file the top-level keys, and for an MCP file each server and the command or
address it starts. A user or shipped workflow then has a record keyed by the record root (the git root, else the project
root, D83) and its name, like a project workflow. The name of a shipped workflow is `library/<name>`, so a project
file with the same stem keeps its own record, and a record made for an older binary stops matching when the shipped
text changes (D103). The folders searched are the project root and each folder above it
up to the git top folder, where the
[project root search](workflows-spec.md#commands-and-exit-codes) stops (D25). The agent files come from the catalog of
the harness ([Finding the agent](#harness-invocation), D42, D44): `.kiro/agents/` of the project root, and
`.claude/agents/` in each folder of the Claude catalog, so the hash covers the file the summary names.

Not covered, on purpose. `CLAUDE.md` and the Kiro steering and skill files are text for the model: they start nothing
and pre-approve nothing, and an agent can be steered just as well by any other text in the repo, which the hash cannot
list. `.claude/` and `.kiro/` as whole trees are not read, because `.claude/` also holds state such as the checkouts of
Claude Code worktrees, and a folder that size would refuse every run. A hook that points at a script outside
`.claude/hooks/` is covered by its command line and not by the script. Each folder in the list is read to a depth of 4
and to 512 files and folders together, and a file to 1 MiB. The scan as a whole stops at 16 MiB of files, over every
folder it searches (D68).

An entry the scan cannot read in full refuses the run, whatever hash is passed: a link to a folder, a link that leads
nowhere, a link in place of a folder above a covered path (`.claude` or `.kiro` itself, D68), a folder over the limits
above, a file that is over 1 MiB or cannot be read, more than 16 MiB of files in all, and a name that is not UTF-8. A
change behind it would not show in the hash. A link to a regular file is read as that file: the scan hashes the bytes
of its target together with the link's own path (D60). The refusal exits 77 with the code `tool_config_unreadable`
under `--json`, and `--trust` and `--yes` do not override it. The exit 77 message and `flow check` name the path that
refused and the cause (D60). Step 1e owns the scan limits and this refusal (D23).

Files that `konductor install` or `konductor update` wrote, and that are unchanged since, are not counted, so a project
install does not ask on every run. What was written is the record of file hashes that each install and update keeps,
per strategy, in the install index in the user's home (`~/.konductor/installs`), outside every repository (D115). The
trust check reads only that record and never opens `.konductor/manifest`, which is a file in the repo and so vouches for
itself. A record counts only when the index has one entry for the repo, that entry is a finished install, and the bytes
of the file on disk hash to the recorded value. Even then only a markdown file whose front matter is readable and has
none of `hooks`, `mcpServers`, `permissionMode`, `tools`, `allowedTools`, `allowed-tools` or `memory` may be left out
(D59, D68, D117). Every other file is hashed whatever the record says: the settings and MCP files, the files under
`.claude/hooks/` and `.kiro/agents/` (D118), a script or any other file that a skill or a command can run, a markdown
file whose front matter has one of those keys or cannot be read in full, and a markdown file that is not UTF-8. A
`git pull` that changes an installed file, with or without the manifest, makes the file count again, so the run asks.
An install made before D115 has no record, so every workflow in that repo asks again until `konductor update` has
written one (D116). A run of `install` or `update` that fails, or whose final index write times out, leaves the entry
unfinished, and the repo asks until a later run finishes it (D119).

**The record.** Trust is recorded in `~/.konductor/trust.json`, in the user's home directory and outside every
repository, with file mode 0600. The folder `~/.konductor` is made with mode 0700 when it is missing. `HOME` must be an
absolute path: a relative one counts as no home folder, so a clone cannot get the record written into itself. A clone
cannot ship a record. Each entry is keyed by the canonical git root, or the canonical project root when there is no
git root, and the workflow name (D83), and holds the trust hash the user confirmed. The search chain for agent files
may go up to the filesystem root, but it is not the key, so two projects without a git root under one home keep
separate records. The file is global on purpose, so that a record cannot come from a clone. The runner writes it
to a temporary file in the same directory and renames it, under an advisory lock, so two writers do not lose an update.
An entry is read on its own: a malformed entry trusts nothing and does not hide the others, and a change keeps every
entry it does not touch. A record that cannot be read trusts nothing. A record that is not valid JSON, has no usable
`schema_version` or `trusted` object, or comes from a newer Konductor is never replaced: `flow trust` and its `--revoke`
form exit 74 and name the file, and the user moves it aside to start again. The runner loads the record, and checks that
its folder can be written, before it asks, so `flow run` and `flow trust` refuse with exit 74 before the prompt and a yes
is never followed by exit 74 (D68). Step 1e owns this exit 74 (D23), and step 1d owns the exit 74 for `home_unusable`.

Two workflows with the same name under one git top folder, such as `plan` in two packages of a monorepo, share one
entry. Trusting one replaces the hash of the other, so each asks again when the user switches between them. Different
names avoid it. Keying the entry by the workflow's path is possible later, at the cost of a new record schema.

**Asking.** `flow run`, `flow trust` and `flow verify <run-id>` on a workflow that needs confirmation show a summary
and ask once, with the workflow name and the first 8 characters of its trust hash: `Trust 'plan' (8bb804da) and run it?
[y/N]`. `flow trust` says `Trust 'plan' (8bb804da)?`, because it runs nothing, and `flow verify` says "and verify it". A
line before the question gives the number of summary lines and the hash prefix, so both stay in view when a long summary
scrolls (D134). The command shows the question, drops the input that had already arrived, ignores input that arrives in
the next 500 ms, and then reads one line from the terminal. Only `y` or `yes`, in any case, confirms. Anything else is
no. This lowers the risk that a key pressed before the question was on screen answers it. It does not remove it: input
still in flight for longer than that, such as over a slow remote link, can arrive after the drain and count. On yes, the
command records trust and continues. On no, or on an empty answer, it exits 77 without running anything. Where input
cannot be dropped, the terminal is not in line mode, or the process is not in the foreground, there is no way to ask,
and the command exits 77 as it does without a terminal. The summary lists:

- the workflow name and path;
- its trust hash;
- each agent id, with the runner harness it will use, the file it was read from, which is the file the harness runs
  ([Finding the agent](#harness-invocation), D42, D44), and the tools the runner lets it run without asking (for a Kiro
  agent, the agent's own allow rules, D43); for a
  Claude agent with no `tools` key, the summary says that every tool is available and none is pre-approved; a one-line
  `tools` value does not split on a comma inside parentheses, so `Agent(a, b), Read` is two items, but the `[...]` form
  with such a comma, an unbalanced or stray parenthesis in any form, or an item outside `[A-Za-z0-9_*:.-]+` or that
  starts with `-` (other than the `Agent(...)` form) makes the list Unknown, with no `--allowedTools` flag and one
  stderr note (D31, D63). The summary line of an Unknown list reads "tools: unreadable" plus the reason. A scoped rule
  with a space, such as `Bash(git status)`, and a quoted item in a `[...]` list are outside that charset, so they make
  the list Unknown (D35). An empty list (`tools:` with no items, or `[]`) pre-approves no tool and gets no
  `--allowedTools` flag (D35). A block list,
  with `- item` lines at column 0, is read under `tools`, `skills` and `mcpServers`, and indented lines under an
  `mcpServers` item belong to that item. A column-0 item under any other key, after a value, or after another key makes
  the front matter unreadable (D38). An agent file whose front matter this build cannot read in full (a quoted key, a
  space before a colon, a `---` inside it, or such an item), or that could declare the agent's id in a form this build
  does not follow (the forms are listed under [Finding the agent](#harness-invocation), D61, D65), gets the same line,
  "tools: unreadable" plus the reason, and never a shorter list. A `*` anywhere in a `tools` list means every tool, and
  the summary shows `*` alone (D67). For a Claude agent, the summary also shows which of
  `permissionMode`, `hooks`, `mcpServers` and `memory` the file sets, and for a Kiro agent `permissions`, `includeMcpJson`,
  `useLegacyMcpJson` and `toolsSettings`, by key name only, as it does for a settings file (D33);
- each `run` check command (argv), shown whole and never cut (D121), with a note when its program is a path into the repo;
- each file the hash covers, and under a settings file its top-level keys, and under an MCP file each server with the
  command or address it starts.

Later slices extend this list as they add commands, connections and reached workflows. Text that comes from the repo is
shown with control characters, format characters and other code points that print as nothing replaced.

**At `flow view`.** `flow view [<name>]` on a named workflow that needs confirmation, with a terminal, shows the same
summary and asks the same question before it starts the server. On yes, it records trust. On no, or without a terminal,
the canvas still opens, and a Run gets `trust_required`. With no name, nothing is open and no question is asked (#637, contract 1.30.0); the page opens
on its start screen, which has no recipe to keep editing and lists the recipes of the project to open (#639). A workflow opened later from the page is not trusted either, so its Run
gets the same question as a named one: with a terminal the Run asks first (#640, contract 1.29.0), and without one (or
when the question cannot be asked) it gets `trust_required`.

For a Run from the page the terminal shows more than the summary, because script in the page can write the prompts. It
shows a lead line (first use of the workflow, or that it was trusted at an earlier hash and has changed), the summary,
the text of each stage with its `{run.<param>}` references left unfilled and the stage's `outcome`, and then the goal and
params of this Run on lines of their own, then the question with the workflow name and the hash prefix. A yes trusts the
text of the workflow. The goal and params of a Run are not part of it, so a later Run of the same bytes with other
values asks nothing. A question that would take more than 200 rows or 16 KiB is not asked: the Run gets `trust_required`
and the terminal names `flow trust` (D135). The person has 12 seconds from the end of the input drain. What is shown and
what is recorded come from one read of the workflow file, so a save while the person reads changes nothing about the run.

`flow view --port <n>` makes the server listen on that port of `127.0.0.1` and no other address, for use through an `ssh
-L` tunnel (#635). A port that cannot be bound exits 74, names the port and prints no launch address, and this comes
before the trust question, so a taken port costs no answer.

**Without a terminal.** A workflow that needs confirmation exits 77 and names the two ways to proceed:
`konductor flow trust <name>` in a terminal, or `--trust <hash>` on the command, also settable as
`KONDUCTOR_TRUST=<hash>`. A `--trust` hash applies only when it equals the current hash of the workflow being run (for
`flow verify`, the run's workflow), and it permits that command only. A mismatch exits 77 and prints both hashes. The refusal for a run with no terminal does not carry the hash, in text or
under `--json`, so a script cannot feed it back to `--trust` (D68).
`flow check` prints the trust hash of the file it checked, in a `trust_hash` field of `--json`. Its `--json` also
carries the `used` map, present or left out as [Reuse canvas](#reuse-canvas) says. When the repo tool
configuration cannot be read in full, `flow check` prints "trust hash: none" with the reason, leaves `trust_hash` out of
its `--json` output and keeps its normal exit code, because it is not a trust command, while `flow run` and `flow trust`
still exit 77 with `tool_config_unreadable` (D26). The scan exists for `flow run` and `flow trust`, which need a project
root. On a loose file, `flow check` prints the hash from a scan that starts at the working folder and goes up to the git
top folder, as step 1e does. The hash is for a
version the user reviewed. It must not come from a file the repo controls, such as `.envrc`, a Makefile or a CI file in
the repo, and it must not be worked out in the script that runs the workflow, because then whoever writes the repo
chooses what is trusted. The message says so.

**Checked again before each session.** The confirmation covers the files as they were when it was given. Before each
session starts, the runner reads the tool configuration files again and compares their hash with the one confirmed. If
it differs, the session does not start and the run halts (exit 1, the stage ends `SESSION_FAILED`). The message, and
the stage's failure note, name the first file that differs or cannot be read and the reason. When no confirmation was
needed, they say the files changed since the run started (D60). This catches an edit made while the summary was on
screen and an edit made by an earlier stage, which a stage agent with a file-write tool can make. The check sits in the
runner, in front of the harness port, so it applies to every harness, and step 1e owns it and tests it on the fake
harness (D23). The workflow and prompt files need no second read: the run uses the bytes that were hashed. The check does not run after
the last stage, and not while a session runs, so a change made by the last stage shows at the next `flow run`, and a
change between the scan and the start of the harness is not seen (D68).

**Explicit form.** `flow trust <name>` shows the same summary and asks for confirmation unless `--yes` is given. With
`--yes` it records trust with no terminal and no summary, so any process that runs as the user (a stage session, a hook
of a repo, a script from a checkout the user does not trust) can grant trust that way, and can edit `trust.json`, which
has only its file mode (D68).
`flow trust --revoke <name>` removes the record. `flow trust <name>` on a user or shipped workflow that has no `run`
check or `typed_input` stage and reaches none through `uses`, in a repo without tool configuration files, prints that no trust is needed, exits 0 and writes no record.

**Canvas.** No call of the canvas contract grants trust or moves a record. A person can confirm in the terminal of
`flow view` (D135), which asks when a Run needs it and has a terminal, and the page cannot answer that question. One
question is open at a time, and a Run that finds one open gets `trust_pending`. A decline is remembered for the process,
per workflow and hash, and a Run on that pair gets `trust_declined` with no new question. The person has 12 seconds,
which is less than the 15 seconds the page waits for a start. The server tells the page whether the open workflow is trusted and whether the terminal can ask
(`trusted` and `can_ask_trust`, contract 1.39.0, #678, D140). The page (#679) opens its trust dialog on Run when the saved file's document says `trusted: false` and `can_ask_trust: true`, and
closes it when the start is accepted. With no such document (an older server, or a file saved since) it learns of the
question only when `startRun` answers. After a question that nobody answered, no question is
asked for 10 seconds. Declines and unanswered questions count toward 3 per session, after which nothing more is asked. After a question that ran out of
time, the same reference and trust hash is asked again at once, and other bytes still wait 10 seconds (#678, D141). Ctrl+C
and the end of input set no such exemption, the cap of 3 and the decline set stay, and each refusal (the pause, the cap,
a decline, the end of a question, a stopping server, no way to ask, a held lock) has its own `reason` and message in the
409. A person trusts a workflow that the page cannot trust in two ways: answer `y` in the `flow view` terminal, or run
`konductor flow trust <name>` in a terminal in the project folder, then press Run again.
Where no question can be asked (no terminal, a run that holds the lock, the quiet period, the cap, or a question too long
to show), the Run gets `trust_required`. A canvas save that changes the workflow's bytes ends
its trust: the server writes the file and leaves the record as it is, so the file no longer matches it. The next Run
gets `trust_required`, and the next `flow run` asks again ([Threats](workflows.md#threats)). This holds for every edit,
including prompts, params, stage order, outputs and a new stage, because the agents this design runs allow shell and
file-write tools (`shell`, `fs_write` on Kiro; `Bash`, `Write` on Claude), so a prompt edit can run commands.

**Agent definitions.** The hash covers the repo agent files listed under Repo tool configuration. On Claude Code a repo
agent file wins over an installed agent with the same id ([Which definition wins](#harness-invocation)). On Kiro CLI the
working folder's definition wins over the home folder's, as Kiro does (D42), and step 1f-1 confirms it. One question is
[deferred](#deferred-to-a-later-slice): whether the runner refuses a stage whose agent id a repo file shares with an
installed agent.

`flow trust` has no `--harness`, and its summary comes from the catalog that a `flow run` without `--harness` would
use: the Kiro catalog when only a Kiro runner is recorded, the Claude catalog when only `claude` is recorded, and the
search from the working folder otherwise. Whenever that is not the Kiro catalog, whatever the install index says, it
builds the Kiro catalog of the project root as well, because a run with `--harness kiro-cli` needs no install record. For each agent of the workflow it compares the file that the search from the working folder picks with
the file that the Kiro search picks. If they differ, if only one search finds a file, or if either side is ambiguous,
it exits 77 with `tool_config_unreadable`, names both files, and records no hash, whatever `--trust` or `--yes` says.
A file with unknown tools is not a mismatch when both searches pick it. The nearest-wins
search can show a different file, not a superset of the Kiro files (D76; #231 is merged, squash `fa0694023`).
Whenever the summary catalog is not the Claude catalog, whatever the index says, it makes the same check against the
Claude catalog (the project root, the folders above it up to the git top folder, then the home folder), because a run
with `--harness claude` needs no install record either. The two files are compared by their resolved path and not by the
label a catalog shows. A difference, a file found by one search only, or an ambiguous side exits 77 with
`tool_config_unreadable`, names both files and records no hash (D79, intended behavior of #232, which is open).

**A nearer file that the harness may skip.** A harness can skip a file it cannot load and run a farther one, so a
nearer file shows the summary's tools only when the harness accepts it. The rule is default-deny and applies only where
it can matter (D80, D81). A nearer agent file is accepted whatever it holds when no farther candidate of the same id
exists. When one exists, the nearer file must match a strict shape, one field-type table per harness, taken from the
real binaries (claude 2.1.330, kiro-cli 3.7.1), and any form outside that shape makes the agent ambiguous: `flow run`
and `flow trust` exit 77 with `tool_config_unreadable` and name the file and the field. A known field of the wrong type
is such a form. For a Claude file the shape holds only when `name`, `description` and `hooks` read in a form this
build can verify. One shared reader serves `description` and `hooks`, and an unclear form is refused with a reason
(D84). A field that no table names stays allowed. The search walks up to the filesystem root when `$HOME` cannot be
resolved, and a run on the Claude harness is not refused for a Kiro file that is itself ambiguous. This only tightens
trust where a shadowed file exists. `$HOME/.mcp.json` and the settings files under `$HOME/.claude` are not in
the hash when the project sits at or below `$HOME` ([deferred](#deferred-to-a-later-slice)).

## Loops (slice 4)

A loop sends a run back to an earlier stage when a stage fails, and repeats the stages in between, up to a limit. A
build that does not read slice 4 reports `NOT_SUPPORTED_BY_THIS_BUILD` for each key below. The keys belong to agent
stages and, from slice 5, to `human_review` stages. A loop adds no stage kind. A key only adds (D20), and the canvas edits each key with a control in the same
slice (D13). All three keys carry the tag `4`, because they ship together. A build at slice 4 still skips the slice 3b
keys.

### Loop keys

| Key                       | Type                                   | Required            | Default | Slice |
| ------------------------- | -------------------------------------- | ------------------- | ------- | ----- |
| `stages[].on_fail`        | name of this stage or an earlier stage | no                  | absent  | 4     |
| `stages[].max_iterations` | integer, 2 to 20                       | no, needs `on_fail` | `3`     | 4     |
| `stages[].on_exhausted`   | `halt` or `continue`                   | no, needs `on_fail` | `halt`  | 4     |

```yaml
format: konductor/1
version: 0.1.0
intent:
  outcome: Write a feature and get it through review.
  accept:
    - id: review-clean
      run: [grep, -q, "Verdict pass", REVIEW.md]
stages:
  - name: write
    agent: k-developer
    outputs: { code: src/feature.py }
  - name: review
    agent: k-quality-assurance
    prompt: Review src/feature.py. Write REVIEW.md with the problems and one line, Verdict pass or Verdict fail.
    outputs: { review: REVIEW.md }
    done_when: [review-clean]
    on_fail: write
    max_iterations: 4
    on_exhausted: halt
```

- **`on_fail`** names the stage where the run goes back to when this stage fails. The named stage is the **entry** and
  this stage is the **tail**. The **body** is the entry, the tail and every stage between them, in file order. The entry
  may be the tail, so a stage can repeat alone. A name that is not a stage of the file, or that names a later stage, is
  `LOOP_TARGET_INVALID`, reported at the `on_fail` value. A value that is not a string is `WRONG_TYPE`.
- **`max_iterations`** is the most passes of the body in one run, the first pass included. The default is 3, so a loop
  always has a limit. A value that is not an integer is `WRONG_TYPE`. An integer outside 2 to 20 is `INVALID_VALUE`.
- **`on_exhausted`** says what happens when the tail fails on its last pass. A value that is not a string is
  `WRONG_TYPE`, and a string other than `halt` or `continue` is `INVALID_VALUE`.
- **A key that needs `on_fail`.** `max_iterations` or `on_exhausted` on a stage with no `on_fail` is `MISSING_KEY`, and
  the message names `on_fail`. The diagnostic is at the stage mapping, as for any `MISSING_KEY`, with the suggestion
  `on_fail: <stage>`.
- **Other stage kinds.** A loop key on a stage that is none of an agent stage, a `human_review` stage and a `uses` stage, and a stage
  in a body that is none of them, are `INVALID_VALUE`, reported at the value of the loop key, or for a body at the `on_fail` value of the loop
  that holds it. The slice that adds a stage kind may allow it.

### Load rules

- **Bodies do not overlap.** Two bodies share no stage (`LOOP_OVERLAP`), so loops do not nest. Loops are checked in tail
  order, and a loop overlaps only an earlier loop that has no diagnostic. The diagnostic is at the `on_fail` of the
  later tail, and the message names the later tail and the first earlier tail it overlaps. A loop of a used workflow runs in its child run and is not nested in this file's body.
- **A run has a worst case.** The worst case is the sum, over every stage, of its most passes: the `max_iterations` of
  its loop for an agent stage in a body, 0 for a gate, the worst case of its used workflow for a `uses` stage (times that
  `max_iterations` in a body, see [Reuse](#reuse-slice-7)) and 1 for any other stage. A worst case over 100 sessions is
  `LOOP_TOO_LONG`. A file has at most 40 stages, so only a loop or a `uses` stage can take the total over 100. Only a loop with no diagnostic has a body, and an agent stage of
  a loop with a diagnostic counts 1, a gate 0, a `uses` stage its worst case once. Add the stages in file order. The stage that takes the total over 100 sets the
  position, which is the `uses` value of a `uses` stage, else the `on_fail` of its own loop. In no body, it is the
  `on_fail` of the nearest earlier loop with no diagnostic or the `uses` value of the nearest earlier `uses` stage in no body whose used
  workflow counts more than 1, whichever is later in the file.
  `flow check` reports it, so no run starts on a file whose worst case is over the cap. The cap bounds sessions,
  not time: each pass keeps the 30 minute stage limit.
- **Every loop stops.** A loop has a limit by default, bodies do not nest, and the worst case has a cap. Nothing at run
  time raises a limit: no stage, param or agent output changes `max_iterations`. A resume starts a new run with a new
  count ([Stop, resume and verify](#stop-resume-and-verify-with-repeats)).

### What a failure does

A stage with `on_fail` is a tail. A pass of the tail fails when the stage would be `blocked` with one of these reasons:
`RESULT_MISSING`, `RESULT_INVALID`, `RESULT_FAILURE`, `OUTPUT_MISSING`, `OUTPUT_UNCHANGED` and `CHECK_FAILED`. Each one
says the stage's own work missed its bar, which another pass can change. `REJECTED` of a `human_review` stage
joins them ([Human gates](#gates-and-loops)), and so does `CHILD_FAILED` of a `uses` stage ([Reuse](#what-a-used-workflow-does)). `SESSION_FAILED`, `TIMEOUT`, `STOPPED` and `NEEDS_PERSON`
halt the run at once with no repeat, as they do for any stage. So does a check that cannot start, such as a
missing program, although its reason is `CHECK_FAILED`. A stage of a body that is not the tail halts the run when it is
blocked, whatever the reason.

When the result and the output evidence of a tail pass, the runner runs every `done_when` check of the tail and does not
stop at the first failed one, so the failed check ids are all known. Every other stage stops at its first failed check,
in `done_when` order. The later checks use the shared hour of [Limits](#limits). A check that cannot start or hits its
limit, a stop or a session failure ends the remaining checks and halts the run, whatever the other checks did. Only
checks that ran and failed make the pass repeatable. The reason is that of the check that ended the checks, or
`CHECK_FAILED` when only failures occurred.

When a pass of the tail fails and the tail has passes left (its pass number is below `max_iterations`), the runner:

1. writes the tail `blocked` with its reason and sets the run `running`, then appends the `stage_state` event;
2. writes a second state that moves the pass of every stage of the body to its `passes`, sets its `iteration` to the
   number of the pass that starts, and resets each of them (below), then appends the `loop_repeat` event;
3. starts the entry, after the look for a stop request that precedes every stage, and runs the body in file order until
   the tail passes or fails again.

A reset sets the status of each stage of the body to `pending` and clears its `reason`, its `detail`, its
`reported_outputs`, its `wait_ends_at`, and its entry in the output hashes. The runner records each output baseline again before the pass.

A tail that passes ends the loop, and the run goes on to the stage after the tail.

When the tail fails on its last pass with a repeatable reason, the loop is **exhausted**. The tail is `blocked` with the
reason `LOOP_EXHAUSTED`, and its `detail` starts with `Last pass ended with <reason>.` and, when checks failed,
continues with `Failed checks: <ids>.`

- **`halt`** writes the run as `halted` with exit code 1 at once, as any blocked stage does. Later stages stay
  `pending`.
- **`continue`** starts the stages after the tail. The run reads `running` while they run. The run ends `halted` with
  exit code 1 whatever the later stages do, because the exhausted tail stays `blocked`. A later loop repeats and is
  exhausted as any loop is. A later stage that blocks halts the run at once, as for any stage. A later stage reads the
  same output paths as always, and the files may be missing or hold the failed pass, so its own `OUTPUT_MISSING` or
  `CHECK_FAILED` is a normal result. Use `continue` for a stage that reports what is left, such as a summary.

A tail that passes after a repeat leaves the run `passed` when every other stage passes. A repeat is not a failure of
the run.

**The run state table.** The row "A blocked stage halts the run, and later stages stay `pending`" has two exceptions: a
failed tail with passes left (the run goes back to the entry), and an exhausted tail with `continue` (the run goes on to
the later stages). The dead-owner sweep in [Run, stage and check states](#run-stage-and-check-states) has the matching
rule for a `blocked` stage in a `running` run.

### The prompt of a repeat

The shared text of the stage prompt takes one more input, the repeat context, whether the prompt is rendered with
references or without: the pass number, the tail's `max_iterations`, the entry and the tail, the reason of the last pass
and the ids of its failed checks. A stage on its first pass and a stage outside a body have no context and get the
preamble byte for byte. On a later pass, the text adds two lines after the last preamble line, which is `Files this
stage must write: <outputs>.` when the stage declares outputs and `All file paths are relative to the project root.`
otherwise:

```text
This is pass <k> of at most <n> through stages <entry> to <tail>.
The last pass ended at stage <tail> with <reason>. Failed checks: <ids>.
```

- `<k>` is the pass number of the stage, `<n>` is the tail's `max_iterations`, and `<entry>` and `<tail>` are stage
  names. When the entry is the tail, the first line reads `This is pass <k> of at most <n> of stage <tail>.`
- `<reason>` is a reason code from the list above. For a `CHILD_FAILED` tail the second line has no `Failed checks` text,
  because the `done_when` checks of a `uses` stage run only after its child run passes. `<ids>` are the check ids that failed, separated by `, `, in the
  order of `done_when`. When no check failed, the second line ends after `<reason>.` and has no `Failed checks` text.
- The lines carry no message text and no command output, so a check's output never reaches a prompt through them. A
  stage that needs more reads the files it wrote and the record of the pass before ([Output
  files](#output-files-of-a-pass)).
- A rendered prompt of a stage in a body may be at most 102400 minus 8192, which is 94208 bytes (8192 bytes cover 64
  check ids, two stage names and the fixed text), so a repeat never passes the limit of [Limits](#limits). A longer one
  is refused when the run starts, as the limit is for any prompt (exit 64, and 422 `bad_params` on the canvas), and the
  message names 94208.
- The golden tests cover five prompts: a first pass, a later pass with failed checks, a later pass with none, a later
  pass of a stage that is its own entry, and a later pass of a stage whose prompt has a param reference.

### State and events

A stage of a body keeps its current pass in its existing fields, and has two more from its second pass on. A stage
outside a body, and a stage of a body on its first pass, has neither, and a reader takes `iteration` as 1 and `passes`
as `[]`.

- `iteration`: the number of the current or last pass, from 1.
- `passes`: the earlier passes of that stage, oldest first, each `{ iteration, status, reason, detail }`. `reason` and
  `detail` are `null` for a pass that passed. A stage with no earlier pass leaves the list out.
  The list holds at most 19 entries.

A check keeps the states of [Run, stage and check states](#run-stage-and-check-states), and changes state only when it
runs. A check state is that of the last time the check ran, which may be an earlier pass: a failed run makes it
`deferred`, and a later passing run makes it `verified`. A reset leaves the check states of the body as they are until
each stage runs again. The hashes of a stage's declared outputs are those of the pass that passed. Console lines are
numbered per stage, and the numbering continues across passes. A typed input window and the ACP request cap are per
session, so each pass has its own.

`events.jsonl` has one more event kind and one more field:

- `loop_repeat`: `{ entry, tail, iteration, reason }`, with the time and number every event has. `iteration` is the
  number of the pass that starts. It comes after the `stage_state` event that blocked the tail, and before the entry's
  `running` event. The log is appended after the state. A replay compares the log with the state per stage and pass. For
  each missing repeat of a tail, in order, it adds the tail's `blocked` event, then `loop_repeat`, then the
  `stage_state` events that the state shows for the new pass (never `pending` ones), until the `loop_repeat` count
  equals the length of the tail's `passes`. A missing `blocked` event is added even when no repeat follows. `entry`,
  `tail` and `reason` come from the state and the workflow, and a replay never adds a repeat the state lacks.
- `iteration` on a `stage_state` event of a stage in a body, from 1.

A reader treats the stages of the body as `pending` from a `loop_repeat` event until each one's next `running`, `waiting`, `passed` or `blocked` event. No
event is written for the reset. A run that repeats once logs the tail `blocked`, then `loop_repeat`, then the entry
`running`, and so on to `run_finished`. The log is display data: the runner and every decision read `state.json` ([Where
run state lives](#run-stage-and-check-states)).

### Output files of a pass

- **Declared outputs.** A repeat writes the same declared paths, so a pass overwrites the file of the pass before. The
  evidence rule of [Stage result](#stage-result) records each output before every pass, so a pass must write each
  declared output again, or the stage is `OUTPUT_UNCHANGED`. A rewrite with the same content counts when its
  modification time differs (D106). A stage of a body that is not the tail halts the run on `OUTPUT_UNCHANGED`.
- **Stage record.** The run folder keeps what a stage's session gave back as `stages/<index>-<stage>.jsonl` ([engine
  README](../../workflow-engine/README.md)). The first pass keeps that name. Pass `k` from 2 on is
  `stages/<index>-<stage>.<k>.jsonl`. The rule that keeps `stages/` for the newest 20 runs counts runs, so every pass of
  a kept run stays, and a run of 100 sessions can hold more than a run with no loop.
- **`getStageOutput`** takes an optional `iteration` (a query parameter, from 1). Without it, it serves the newest pass.
  An `iteration` that is not an integer from 1 to 20 is 400 `bad_request`. A pass with no record answers 404
  `no_output`. A server that honors the parameter lists `stageOutputIteration` in `capabilities`, and a client that does
  not find it offers no pass choice. A stage of a run read through `getRun` carries `iteration` and `passes`, and its
  `output_bytes` is that of the newest pass.

### Stop, resume and verify with repeats

- **Stop.** A stop acts as in [Stopping a run](#stopping-a-run). A stop that arrives while a pass runs blocks that stage
  with `STOPPED`, and no repeat follows. A stop that arrives after a tail failed and before the entry starts is a stop
  between stages: the repeat is recorded and the entry is `blocked` with `STOPPED`. A tail that is the last stage and
  fails with passes left has not ended, so the same rule holds. A stop that arrives after the last stage
  has ended leaves the run as its stages make it: `passed`, or `halted` after an exhausted `continue` tail.
- **Dead owner.** The sweep follows the rule of [Run, stage and check states](#run-stage-and-check-states). If the owner
  stops while the tail runs, the tail is `blocked` with `SESSION_FAILED`. If it stops after step 1 and before step 2,
  the tail is already `blocked` with its own reason and no stage changes. The log holds its `stage_state` event as for
  any state write, the run gets `exit_code` 1 and `finished_at` as for any sweep, and a resume treats the tail as the
  first stage that did not pass. If it stops after step 2, the entry is the next `pending` stage and is blocked with
  `SESSION_FAILED`. If it stops while later stages follow an exhausted `continue` tail, the sweep blocks the stage that
  was running, or else the next `pending` one. A `continue` tail that is the last stage starts nothing, and the run ends
  `halted` with exit code 1. The run reads `halted` in each case.
- **Resume.** `resumeRun` starts a new run at the first stage that did not pass in the old run's last state, or an
  earlier one, as for any run. A kept stage has `iteration` 1 and no `passes` in the new run. If the body then repeats,
  the kept pass is recorded in `passes` as pass 1 with status `passed`, and `getStageOutput` answers 404 `no_output` for
  it, because this run kept no record. A stage after the start runs again, including one that passed after an exhausted
  `continue` tail. Every pass count starts at 1, so a resume gives a loop its full `max_iterations`, and the checks of
  the new run have their own hour. A stage in the first pass of a resume gets no repeat lines, so the agent reads the
  files to see what the old run left. A resume that starts at the tail reviews what the entry left. To write again
  first, resume from the entry.
- **Verify.** `flow verify <run-id>` runs every check in `intent.accept` once against the workspace, as it is after the
  last pass. It changes no `iteration` or `passes` and writes no stage state.
- **Time.** The stage limit of 30 minutes applies to each pass. The checks of all passes share the one hour of
  [Limits](#limits), so a loop with slow checks can end a stage as `TIMEOUT` before it runs out of passes.
- **Trust.** A loop changes no trust rule. The key text is part of the workflow file, which the trust hash covers.

### Loop canvas

The canvas edits the three keys with controls and shows them in the graph and the run (D13):

- The Designer has an `on_fail` picker (this stage and the stages before it, or none), a number field for
  `max_iterations` (2 to 20, with the default 3 shown as a placeholder while `on_fail` is set), and a `halt` or
  `continue` choice for `on_exhausted`. Each of the last two is off while `on_fail` is none, and clearing `on_fail`
  removes the other two keys from the file. A control the user leaves alone writes no key.
- The graph draws one back edge from the tail to the entry, labelled with `max_iterations`. When the entry is the tail,
  the edge is a loop on that stage.
- The Execution tab shows `pass <k> of <n>` on a stage of a body, lists the earlier passes with their reasons, and lets
  the output view pick a pass. A stage blocked with `LOOP_EXHAUSTED` shows its `detail`, which starts with `Last pass
  ended with <reason>.`
- The canvas API contract takes version 1.40.0. The version carries the three keys on the stage, `iteration` and
  `passes` on a run stage, the `loop_repeat` event, `iteration` on `stage_state` and as a `getStageOutput` parameter,
  the three diagnostic codes, and the stage reason `LOOP_EXHAUSTED` under [Stage result](#stage-result). Every passage
  of the contract that states the rules below is amended to match: a stage is `passed` before the one that is `running`
  or `blocked` and `pending` after it (after an exhausted `continue` tail, later stages may be `running`, `passed` or
  `blocked`), a `halted` run has exactly one `blocked` stage (it has at least one), the list of event types, the replay
  of events into the state of `getRun` (a `loop_repeat` event sets the stages of its body to `pending`), a blocked stage
  ending the run as `halted` (a failed loop tail that repeats, or is exhausted with `continue`, is the exception),
  `halted` meaning a stage was blocked and the run stopped, the dead-owner sweep, and a stop between two stages.
- **Older programs.** A program from before the version reads a run whose state holds `LOOP_EXHAUSTED` as unreadable, as
  it does for `STOPPED` (contract 1.17.13). It skips a `loop_repeat` line, as it skips any line of an unknown type, so
  it replays a repeated run without the repeat, and its sweep of a run that stopped after a blocked tail would block the
  next stage. Versions are not mixed on one workspace while a run that repeated exists.

### Why this shape

- **Back to an earlier stage, not forward or to a named label.** The file order is the order of the run, so a loop is a
  range of it and needs no label syntax. A forward jump skips stages and belongs to a slice that defines conditions.
- **A fixed limit in the file.** A limit the agent or a param could set would not stop a loop that goes wrong. A default
  of 3 means a loop written without `max_iterations` still ends.
- **No nested loops.** Two counts that multiply make the worst case hard to read and to cap. Disjoint bodies keep the
  cap a plain sum.
- **Only work failures repeat.** A session that cannot start, a check that cannot start, a timeout and a stop are not
  a stage's own work missing its bar, and a second pass would meet the same cause.
- **`continue` ends the run `halted`.** A run that passed with a failed stage would read as a pass. The later stage that
  reports what is left still runs, and the exit code says the loop did not finish.

### Loop codes

| Code                  | Kind         | Raised when                                              |
| --------------------- | ------------ | -------------------------------------------------------- |
| `LOOP_TARGET_INVALID` | diagnostic   | `on_fail` names no stage of the file, or a later stage   |
| `LOOP_OVERLAP`        | diagnostic   | Two loop bodies share a stage                            |
| `LOOP_TOO_LONG`       | diagnostic   | The worst case is over 100 sessions                      |
| `LOOP_EXHAUSTED`      | stage reason | The tail fails on its last pass with a repeatable reason |

Loops add no exit code. A halted run, an exhausted loop included, exits 1.

## Human gates (slice 5)

A gate is a stage that waits for a person. `human_review` asks for a decision and `human_input` asks for typed answers.
A gate starts no session and costs no tokens. A build that does not read slice 5 reports `NOT_SUPPORTED_BY_THIS_BUILD`
for each key below. A key only adds (D20), and the canvas edits each key with a control in the same slice (D13). Both
keys carry the tag `5`, because they ship together.

### Gate keys

| Key                     | Type                         | Required                     | Default | Slice |
| ----------------------- | ---------------------------- | ---------------------------- | ------- | ----- |
| `stages[].human_review` | string, 1 to 2048 characters | one stage-kind key           | absent  | 5     |
| `stages[].human_input`  | string, 1 to 2048 characters | one stage-kind key           | absent  | 5     |

```yaml
format: konductor/1
version: 0.1.0
intent:
  outcome: Write a feature and get a person to approve it.
stages:
  - name: scope
    human_input: Which part of the code should the feature touch?
    outputs: { area: SCOPE.md }
  - name: write
    agent: k-developer
    prompt: Read SCOPE.md and write the feature. On pass 2 or later, read REVIEW-NOTES.md and fix what it says.
    outputs: { code: src/feature.py }
  - name: approve
    human_review: Read src/feature.py. Approve it, or reject it and say what to fix.
    outputs: { note: REVIEW-NOTES.md }
    on_fail: write
    max_iterations: 3
```

- **Stage kind.** `human_review` and `human_input` are stage-kind keys beside `agent`, and a stage has exactly one
  (`STAGE_KIND_AMBIGUOUS`). The value is the instruction the person reads. It is shown as plain text, and braces in it
  are literal. A value that is not a string is `WRONG_TYPE`, and an empty or too long one, or one with a character that [Typed text](#typed-text) refuses, is `INVALID_VALUE`.
- **Keys a gate takes.** `name`, its kind key, `outcome` (shown with the instruction) and `outputs`, and the loop keys
  of a `human_review` stage. Any other stage key that this build reads (`prompt`, `prompt_file`, `done_when`, `typed_input` and the rest) is `INVALID_VALUE` at the key's value, because a gate has no
  session, except a second stage-kind key, which is only `STAGE_KIND_AMBIGUOUS`.
- **`human_input` outputs.** `outputs` is required (`MISSING_KEY`, with the suggestion `outputs: { answer: <stage name>.md }`), and an empty map is
  `INVALID_VALUE`, reported at the `outputs` value.
  Each entry is one question, asked in file order, and two entries whose paths are equal without regard to case are
  `INVALID_VALUE`, at the second path. The instruction is shown once, and each question is labeled with its
  output name and its path. At most 8 entries
  (`INVALID_VALUE`, at the first entry over the limit). The answer is free text, and each answer goes to the path of its entry.
- **Output paths.** The runner writes a person's text to the output paths of either gate kind, the note path included, so a load check refuses a path that is a repo tool
  configuration file or under one of its folders ([Trust](#trust)), that has `.git` as any segment or `.konductor` as its
  first segment, that is a declared output of another stage, or that holds a character [Typed text](#typed-text) refuses. Paths are compared without regard to case. The
  check is `flow check` and every save, and the code is `INVALID_VALUE`, at the path.
- **`human_review` outputs.** Optional, with at most one entry (`INVALID_VALUE`, at the second entry). It is the note file, which holds the
  note the person typed.
- **Loop keys.** `on_fail`, `max_iterations` and `on_exhausted` are allowed on `human_review` and are `INVALID_VALUE` on
  `human_input`, because an answer is not a failure. A `human_input` stage in a loop body is `INVALID_VALUE`, at the `on_fail` value of that loop, because a repeat would ask the same questions again. The check accepts a body whose stages are all
  `human_review`, and reports nothing for it. A `human_input` tail reports only the loop-key `INVALID_VALUE`. `on_exhausted: continue` on `human_review` is `INVALID_VALUE`, and with no `on_fail` only the `MISSING_KEY` of Loops is reported, so no
  limit lets the run go on after a person said no. On `human_input` a loop key is `INVALID_VALUE` even with no `on_fail`, not `MISSING_KEY`.

### What a gate does

When a gate asks a person, the stage and the run read `waiting`. The runner starts no session. The owner keeps the workspace
lock, so another run, a `flow verify` or a canvas start is refused as for any live run. A gate counts in `<N>` and
`<M>` of the [stage prompt](#stage-prompts) of an agent stage, and `<earlier>` and `<later>` list it as `name (human_review)` or `name (human_input)`.
The run waits for one answer:

- **`human_review`.** The answer is `approve` or `reject`, and an optional note of at most 2048 characters. Approve
  passes the stage. Reject blocks it with the reason `REJECTED` (detail "Rejected by a person."), which halts the run (exit 1) unless the stage has
  `on_fail` and passes left ([below](#gates-and-loops)).
- **`human_input`.** The answer is one text for each question, at most 2048 characters each. An empty text is an
  answer. No file is written until every answer is accepted, and the stage passes once every file is written. A write that fails
  after others were written leaves those files in place.
- **The files.** The runner writes each answer, and the note when the stage declares one, to its declared path, as the
  text and, when the text is not empty, one line feed, over a file that is there. The note file is written on approve
  and on reject, empty when no note was typed. A path is written under the [path rules](#rules-for-every-file), never through a link, and a missing parent folder is not created. When the gate starts, before it writes `waiting`, the runner checks that each
  declared path has a writable parent folder, that no folder on the path is a link, and that the path is no link or
  directory. A failed check logs `blocked` with `SESSION_FAILED`, with nothing asked. That reason never repeats: it is
  the stage reason of [Stage result](#stage-result) for a stage that could not do its work, and a gate has no session
  in it. A file that cannot be written later has the same result. The runner wrote these files
  itself, so the evidence rule of [Stage result](#stage-result) does not apply. The runner records the hash of each file it wrote when the gate passes, as for any stage with outputs, so a resume can keep the gate.
- **No workflow key answers.** On a real harness, no key of the file, param, flag or environment variable answers a gate. A
  run takes its answers where it was started: at the prompt of the terminal that runs `flow run`, or through the canvas
  route below for a run that `flow view` started. A bad answer is refused where it is typed, the stage keeps waiting, and
  the first good answer wins. A note is offered, and accepted, only when the stage declares a note path.
- **The fake harness.** The fake harness is for tests only. It takes each gate's answer from its script, unless the script defers the gate to a person. A deferred gate waits where the run was started, as above. An entry that does not defer is usable when it names the gate and its answer passes the checks of an `answerStage` body, and a gate with no
  usable entry is blocked with `NEEDS_PERSON`.
- **Time.** A gate waits at most 60 minutes on a monotonic clock. After that the stage is `blocked` with `TIMEOUT` and
  the detail "No answer in 60 minutes.", and the run halts with no repeat. The wait is not part of the 30 minute stage
  limit and not part of the hour of [Limits](#limits) that the checks of a run share. Each pass of a loop asks again and waits its own 60 minutes.
  `flow stop` ends any wait.
- **The terminal.** `flow run` prints the stage name, the `outcome` with the characters that [Typed text](#typed-text) refuses removed, and the instruction,
  asks one question at a time, and writes the prompts to standard error. An answer is one line. A review asks for
  `approve` or `reject`, in any letter case after trimming. It then asks for the note, shown with its path, when the
  stage declares a note path. A refused answer is asked again. Each
  prompt drops input that had already arrived and ignores input for the next 500 milliseconds, as the trust question does. An answer with a line feed needs a run that `flow view` started. After the trust check
  (exit 77), a `flow run` of a workflow that has a gate, with no terminal to ask at, exits 64 before it starts
  anything, and the message names the first gate. The fake harness is exempt from this exit. A terminal is one where the trust question can ask ([Trust](#trust)), and a prompt that opens without one blocks the
  stage with `NEEDS_PERSON`. End of
  input at a prompt blocks the stage with `NEEDS_PERSON`. A signal while a gate waits blocks the stage with
  `SESSION_FAILED` and halts the run, as for a session.

### Typed text

Text typed at a gate is data. A person's text has at most 2048 characters (code points) and holds no character of Unicode category Cc other than tab and line feed, and no character of category Cf other than
U+200C and U+200D. The runner writes a person's text to the declared file and nowhere else: the runner puts it in no prompt, command, path, environment
variable or message, and the run state, the events and the logs hold none of it. An agent that reads the file reads it
as it reads any file an earlier stage left ([Threats](workflows.md#threats)). The run records no identity. Whoever holds the terminal or the session token can answer, and the file holds
no identity. A gate changes no trust rule, and the key text is part of the workflow file that the trust hash covers. The terminal of `flow run` reads at most 4096 bytes of a line, and the line limit of a terminal in line mode is lower (4095 bytes on Linux, 1023 on macOS), so a long line, or a line of wide characters, can reach a limit before 2048 characters. A line that long is refused, because the terminal cuts a longer one without saying so. Input that is not valid UTF-8 is refused.

### Gates and loops

A body may hold `human_review` stages. Each pass of the body asks them again and writes their files again. `REJECTED` joins the
reasons that repeat ([What a failure does](#what-a-failure-does)), so a `human_review` tail that is rejected with passes
left sends the run back as any failed tail does. `NEEDS_PERSON`, `TIMEOUT` and `STOPPED` never repeat. A rejected `human_review` that is not the tail halts the run. When the last pass
is rejected, the stage is `LOOP_EXHAUSTED` with `halt`. The repeat lines of the next pass say `REJECTED` and carry no
text of the person. An agent that must read the note reads the declared file, and its author writes the path in the
prompt, because a reference may not name an output of a later stage.

### Stop, resume, verify and a dead owner

- **Events.** A gate logs its stage `waiting` with `wait_ends_at`, then `passed` or `blocked`, and the run reads
  `running` again once the gate passes. A gate that is decided before it asks a person logs `blocked` only and sets no
  `wait_ends_at`; the checks that decide it, in order, are a stop seen at the start, the path check and an unusable
  script entry. A prompt that opens with no terminal, or reaches end of input, comes after `waiting`. A scripted answer
  logs `passed` or `blocked` only. `wait_ends_at` is kept on the stage once it has waited, until a loop reset clears it, and not on a gate kept by a resume. A
  replay adds a missing `waiting` event only for a stage that has `wait_ends_at`, and never for an earlier pass.
- **Stop.** A stop acts as in [Stopping a run](#stopping-a-run), and a `waiting` run counts as `running` in the stop,
  sweep and `flow verify` rules. The owner looks when the gate starts and at most every 250 milliseconds while it waits,
  also while a terminal prompt is open. It ends the wait: the stage is `blocked` with `STOPPED` and the run `halted`. A
  stop wins over an answer that the owner has not taken.
- **Dead owner.** A `waiting` run whose owner is gone reads `halted`. The sweep treats the `waiting` stage as the stage
  that was running and blocks it with `SESSION_FAILED`.
- **Resume.** `resumeRun` starts at the first stage that did not pass, or an earlier one. A gate before the start stage
  is kept with its files and has no `wait_ends_at` in the new run, and a gate at or after it is asked again, as the sweep leaves a gate that was waiting `blocked`.
- **Verify.** `flow verify` runs checks and starts no gate.
- **Stage output.** `getStageOutput` of a gate answers 404 `no_output`, because a gate has no session record.

### Gate canvas

- The Designer adds a stage of kind Agent, Human review or Human input. Human input is not offered for a stage in a loop body or a stage that has a loop (the choice says to take out its `on_fail` first). Changing the kind asks first, and then clears `outputs`, an `on_exhausted: continue` and the keys the
  new kind does not take (the keys a change clears are not put back one by one, so after a change the kind the file has is not offered again, and the way back is Undo) (an Agent stage needs its agent picked before save), and Human input starts with the suggested `answer: <stage name>.md`. The `on_fail` choice of any stage offers no
  target whose body holds a Human input stage. A gate has a text field for the instruction, a
  list of questions for `human_input` (an output name and a path each, at most 8), and an optional note path for
  `human_review`, written as `note: <path>` or under the name the file already has. Of the gate kinds, the loop controls show for `human_review` only, and `on_exhausted` offers `halt` alone.
- The graph draws a gate with a person mark. A reject loop is the back edge of slice 4. A gate takes no data link,
  because it has no prompt: the Designer offers no link into one and refuses an edge dropped on one.
- `stopRun` and `resumeRun` read `waiting` as `running`. The page reads `waiting` as `running` wherever it reads a live run
  (parsing, following events, the header, the runs list, the graph), and offers Stop run while a run is `waiting`.
- The runs list shows a `waiting` run as waiting for a person and offers no Resume. Stop run stays in the header of the Run view.
- The Execution tab marks a `waiting` stage with the waiting-for-you pattern of the page. It shows the `outcome`, with the characters that [Typed text](#typed-text) refuses removed, and the instruction as plain text and labels each question with its output name and its path. For a review it
  shows **Approve** and **Reject** with a note field and its path when the stage declares a note path. For an input it shows one field for each question. It shows the time
  left of the 60 minutes, and a line that says where the run takes its answers when `answer_open` is false. A stage that waits and has the kind `unknown` shows no form: it shows that the form is not available and the time left, its notice in the floor bar and its mark on the card ask for no answer and open the stage, and the page keeps following the run and reads it again, so the form is drawn if a later read gives the gate. An answer refused with 409 `gate_unverified` ends the form for that pass, and a later read does not bring it back. A page that has stopped following the run says that it is not following the run in place of everything the waiting stage shows (the outcome, the instruction, the form and its lines), and shows no time. A stage blocked with `REJECTED` or `NEEDS_PERSON` shows one plain sentence. A gate blocked with `SESSION_FAILED`
  shows its `detail` when it has one, else one plain gate sentence, in place of the `SESSION_FAILED` sentence. A rejected
  earlier pass says so in its pass list.
- **The answer route.** `answerStage` is `POST /api/runs/{id}/stages/{stage}/answer`. A review takes `{ decision, note? }`
  and an input takes `{ answers: { <output>: <text> } }`, one text for each question. The route checks, in this order: a
  body that has neither shape, or both, or an unknown key, or a value of another type, or a text with a lone surrogate (400 `bad_request`), the run and the stage (404), that this server started the run (403
  `not_this_server`), that the stage waits (409 `not_waiting`), that the server knows the gate, from the kept
  copy or from a saved file that hashes to the run (409 `gate_unverified`), that the body has the shape of the gate's
  kind (400 `bad_request`), and the answer (422 `bad_answer` for a text that [Typed text](#typed-text) refuses, a
  `decision` other than `approve` or `reject`, a missing or unknown question, or a `note` for a stage with no note
  path). The body is at most 256 KiB (413 `too_large`), and a run that has ended is 409 `not_waiting` whoever started it. It answers 200 with the run once the owner has taken the answer. If a stop or the end of the owner comes first, the
  stage has stopped waiting and the answer is 409 `not_waiting`, the one meaning of that code. The owner takes the
  answer, or the route withdraws it, under one in-process lock, as for typed input, so an answer is applied or refused, never both. The form
  keeps the typed text after a 409 `not_waiting` or a refusal, and a 409 `gate_unverified` ends the form for that pass, and the events the page already reads say what became of the stage. `capabilities` lists `answerStage`. A waiting stage carries
  `answer_open`, true when this server can take the answer, and a client draws the form only when it is true.
- The canvas API contract takes version 1.41.0. It carries the two keys and the `waiting` status of a run and
  of a stage, `wait_ends_at` on a stage that has waited (for display only: the 60 minutes run on the owner's monotonic clock, so after a suspend the countdown can differ) and `answer_open` on a waiting stage, `kind` on every `RunStage`, and `instruction`, `outcome`, the question names and paths and the note path of a review on a waiting `RunStage` (the form draws from them, which the server reads from the workflow copy the run kept, not from
  the file as stored, and, for a run with a stage that waits, when that copy is gone, cannot be read or does not hash to the run's `workflow_hash`, from the saved workflow of the
  run's `scope` (a run with no recorded place is looked up as a bare name, as `getRunWorkflow` does), but only when the bytes it reads there hash to the `workflow_hash`: the name is the one in the state, a link, a
  directory or a pipe is not read, and nothing of a request reaches the file system. A run that recorded no hash uses its kept copy as it is and never reads the saved file. The catch-up of the log of an ended run needs no workflow for a gate that waited: the state keeps `wait_ends_at`, which gives its `waiting` event. When neither gives the workflow the
  run used, a stage that waits has the kind `unknown`, `answer_open` false and no form field, and the page says that the form is not
  available and keeps following), `Stage.agent` required only when `kind` is `agent`, the reasons `REJECTED` and `NEEDS_PERSON`,
  the operation `answerStage` with its codes (including `gate_unverified`), the `RunStage` kind `unknown`, `stage_fields` entries and the stage `kind` values `human_review` and `human_input`. Every
  passage of the contract that states the rules below is amended to match: a stage is `passed` before the one that is
  `running`, `waiting` or `blocked`, a run is `waiting` while a stage waits, the list of statuses, the replay of events
  into the state of `getRun`, the stop and dead-owner rules, a stop between two stages and the slice 5 row of the
  reserved-keys table.
- **Older programs.** A program from before the version reads a run whose state holds `waiting`, `REJECTED` or
  `NEEDS_PERSON` as unreadable, as it does for `STOPPED` (contract 1.17.13). A client reads `kind` first, because a gate stage has no `agent`. Versions are not mixed on one workspace while a run
  holds any of them.

### Why gates take this shape

- **A gate is a stage kind.** The file order is the order of the run, so a gate needs no new syntax. A gate has no
  session, so it takes no prompt and no checks.
- **Answers go to files.** Outputs are paths already, so a later agent reads an answer like any output. Typed choices
  and lists need types that wait for slice 13.
- **No key of the workflow file answers a gate.** A param or a flag that approved would let a pull request author pass the
  gate. The operator, not the file, chooses the harness, so only `fake` takes a script. On a real harness, a `flow run` with
  no terminal exits 64, and a gate no one answers ends `TIMEOUT`. The gate stops a file author and a param. A process of the same
  user that holds the session token, such as an agent of an earlier stage in the same run, can still answer, so a
  `human_review` approves against the file author, not against that agent ([Threats](workflows.md#threats)).
- **A fixed wait.** The owner holds the workspace lock while it waits, so each wait has an end. For a longer wait, resume the run from the canvas: a resume asks at the gate again with a new 60 minutes.
- **No limit passes a rejection.** `continue` after an exhausted review would run on after a person said no. A resume
  asks the rejected review again, so only a person passes it.

### Gate codes

| Code           | Kind         | Raised when                                                            |
| -------------- | ------------ | ---------------------------------------------------------------------- |
| `REJECTED`     | stage reason | A person rejected a `human_review` stage                               |
| `NEEDS_PERSON` | stage reason | Input ended at a terminal prompt of a gate, a fake script has no usable entry, or a prompt opened with no terminal in the foreground |
| `not_waiting`  | route error  | `answerStage` names a stage that is not waiting, including one that stopped waiting |
| `gate_unverified` | route error | `answerStage` names a stage that waits and that neither the kept copy nor a saved file that hashes to the run names a gate, including a state that says a stage waits where the workflow has an agent stage |
| `bad_answer`   | route error  | `answerStage` has a text that Typed text refuses, a bad `decision`, a missing or unknown answer, or a note with no note path |

Gates add no diagnostic code and no exit code. `TIMEOUT`, `STOPPED` and `SESSION_FAILED` keep their meaning. A halted
run exits 1.

## Reuse (slice 7)

A `uses` stage runs another workflow as one stage. The workflow it names is the **used workflow**, and its run is a
**child run** of the run that holds the stage. A team writes a review once and calls it from each workflow that needs
it (D144). A build without slice 7 reports these keys as [Keys](#keys) says. A key only adds (D20),
and the canvas edits each key with a control in the same slice (D13). The keys carry the tag `7`, because they ship
together.

### Reuse keys

| Key                    | Type                                                      | Required           | Default | Slice |
| ---------------------- | --------------------------------------------------------- | ------------------ | ------- | ----- |
| `stages[].uses`        | workflow name, or `library/` and a workflow name          | one stage-kind key | absent  | 7     |
| `stages[].with`        | map of param name to string, as `with.<name>`             | no                 | `{}`    | 7     |
| `stages[].with.<name>` | string, one line of at most 4096 characters, no Cc or Cf  | no                 |         | 7     |

```yaml
# .konductor/workflows/review-code.yml
format: konductor/1
version: 0.1.0
intent:
  outcome: Review one file and say whether it passes.
  accept:
    - id: verdict-pass
      run: [grep, -q, "Verdict pass", REVIEW.md]
params:
  target: { description: The file to review., required: true }
stages:
  - name: review
    agent: k-quality-assurance
    prompt: Review {run.target}. Write REVIEW.md with the problems and one line, Verdict pass or Verdict fail.
    outputs: { review: REVIEW.md }
    done_when: [verdict-pass]
```

```yaml
# .konductor/workflows/ship-feature.yml
format: konductor/1
version: 0.1.0
intent:
  outcome: Write a feature and get it through review.
stages:
  - name: write
    agent: k-developer
    prompt: Write the feature. On pass 2 or later, read REVIEW.md and fix what it says.
    outputs: { code: src/feature.py }
  - name: check
    uses: review-code
    with:
      target: '{write.code}'
    on_fail: write
    max_iterations: 3
```

- **Stage kind.** `uses` is a stage-kind key beside `agent`, `human_review` and `human_input`, and a stage has exactly
  one (`STAGE_KIND_AMBIGUOUS`). A value that is not a string is `WRONG_TYPE`. A string that is neither a name nor
  `library/` and a name is `INVALID_NAME`.
- **Keys a `uses` stage takes.** `name`, `uses`, `with`, `outcome`, `outputs`, `done_when` and the loop keys. The `outcome` is not passed to the child. The stage
  starts no session of its own, so `prompt`, `prompt_file`, `typed_input` and any other stage key that this build reads
  are `INVALID_VALUE` at the key's value, except a second stage-kind key, which is only `STAGE_KIND_AMBIGUOUS`. `with`
  on a stage that has no `uses` is `INVALID_VALUE` at its value. `outputs` and `done_when` follow the rules of an agent
  stage: the evidence rule of [Stage result](#stage-result) holds for the declared outputs, and the `done_when` checks of
  this file run after the child run passes. `flow show` prints `uses` and `with` as written and does not expand the
  used workflow. The stage names no agent, so the ambiguity check skips it, and it adds no agent and no prompt
  file to the trust hash; the hash covers the workflows it reaches, as the Trust bullet of [Resume, verify and trust
  with reuse](#resume-verify-and-trust-with-reuse) says, and the repo tool configuration files whole, whatever the
  stages. The trust summary lists no
  agent for it. The trust question names its `uses` value in place of an agent and shows no prompt.
- **`with`.** `with` sets params of the used workflow. Its rules, in the order they are checked. An entry
  reports the first rule it fails and no other, so `with: { Bad: 5 }` is `WRONG_TYPE` only:
  - Shape: a value that is not a mapping, and an entry whose value is not a string, are `WRONG_TYPE`.
  - Key: a key that breaks the param name pattern is `INVALID_NAME` at the key and reports no other code. Otherwise each
    key is a param name that the used workflow declares and that is not `goal`, or else `INVALID_VALUE` at the key, so
    the child's goal is always this run's goal.
  - Value: a value is one line and holds at most 4096 characters and no character of Unicode category Cc or Cf (a
    longer text is a file that the child reads), or else `INVALID_VALUE` at the value.
  - Reference: a value is read as a template with the reference pattern and the escape of
    [Stage prompts](#stage-prompts), and is either text with no reference or exactly one reference, `{run.<param>}` or
    `{<stage>.<output>}` of an earlier stage. A value with text around a reference is `INVALID_VALUE` at the value, and
    an unknown reference, a later one and one to an output of this stage are `INVALID_VALUE` at the reference. A
    reference renders as the param's value or the output's path, never a file's content, so text that an agent wrote
    cannot become a param.
- **The child's params.** A child's goal is the parent's goal. A child param gets its value in one of two ways, and a
  `with` entry wins over the other:
  - **A same-name param of the parent, with no `with` entry.** The parent's value passes, given or by its default. A
    parent param with neither has no value to pass, so the child's own default applies. With `p` declared in both
    files, unset in the parent and `p: { default: src/ }` in the child, the child gets `src/`.
  - **A `with` entry.** The value renders as a prompt does, so `{run.p}` for a parent param with no value renders as the
    empty string, as `Values::resolve` does in `workflow-engine/core/src/template.rs`. The child gets that string as a
    given value, which wins over its default and satisfies `required` (see [Keys](#keys)). With `with: { p: '{run.p}' }`
    and the same two files, the child gets the empty string.

  A param of the used workflow that is `required`, has no default, has no `with` entry and has no same-name
  parent param that is `required` or has a default is `INVALID_VALUE` at the `uses` value, and the message names it.
  In a file whose `params` have an error, a same-name param that the file declares counts as such a param, so that
  error is the one reported.
- **Where a name resolves.** A bare name resolves as in [Where workflows live](#where-workflows-live), from the place of
  the file that holds the stage and then farther from the project. A project file reaches project, user and shipped
  workflows. A user file reaches user and shipped workflows. A file that `flow check` or `flow show` finds from the working folder
  outside a project resolves as a project file whose project place is the working folder. In a canvas session with no
  project, the project place has no files (`Lookup::without_project`), so a file reaches user and shipped workflows
  only. A shipped workflow reaches shipped workflows only, and writes each `uses` value as `library/<name>`: a bare name there
  is `USES_TARGET_MISSING`, so a copy of it never binds a file of a repository. `library/<name>` is always the shipped
  one. So a workflow outside a repository never runs a file of the repository, which has no trust of its own (D145).
- **Which file a name finds.** A nearer file that the file rules treat as not there is passed over, as in D104:
  - with a usable user file of that name farther on, the user file is found;
  - with a shipped workflow of that name farther on, the stage is `USES_TARGET_MISSING`, and the message says to fix
    the file or write `library/<name>`;
  - a name that matches no workflow the file may reach, or only a planned Library row, is `USES_TARGET_MISSING`.

  The diagnostics are at the `uses` value. The place of a text that `checkWorkflow` checks is in [Reuse
  canvas](#reuse-canvas).
- **A used workflow checks clean.** `flow check` checks each used workflow, as the build checks any file. If it has an
  error diagnostic, the parent has `USES_TARGET_INVALID` at the `uses` value, and the message names the used workflow, the
  code of its first error by position and the line, and no value from it. Each distinct used workflow is read and its own diagnostics checked once; cycles and depth are found once for
  each used workflow, by its place and name, because whether it reaches a cycle and how many levels lie below it
  depend on that workflow alone.
- **One `USES_` code for a stage.** A stage reports `USES_CYCLE`, else `USES_TARGET_MISSING`, else `USES_TOO_DEEP`, else
  `USES_TARGET_INVALID`. A stage with a `USES_` code counts 1 for each pass in the worst case (`max_iterations` in a
  body). So does a stage whose `uses` value is not a valid name (`WRONG_TYPE` or `INVALID_NAME`), or whose target the
  check does not read because it has no way to read other files. The `with` key
  rule (a param of the used workflow, not `goal`), the param rule above and the `human_input` and `human_review` reach
  rules are not checked for any of these stages. The shape, key-pattern, value and reference rules of `with` are checked.
- **Cycles and depth.** A workflow is told apart by its place and name. A level is one `uses` step to a target that
  resolves, and a chain is a path of `uses` steps down from a workflow. A `uses` stage is
  `USES_CYCLE`, at its `uses` value, when a path of `uses` that starts at this stage, at any depth, reaches a workflow
  already on that path, the file that holds the stage included, and it reports no other `USES_` code. A chain of `uses` has at most 3 levels below the checked file, so a stage whose used workflow
  already has a chain of 3 or more levels below it is `USES_TOO_DEEP`, at its `uses` value. In either case the used
  workflow's own diagnostics are not checked further, the walk for a cycle goes on at any depth, and the stage counts as the rule above says. A chain A to B to C to D is clean, and
  A to B to C to D to E is `USES_TOO_DEEP` at the `uses` value of A's stage. A to B to C to D to C is `USES_CYCLE` at
  the `uses` value of A's stage.
- **A run has a worst case, with its children.** The worst case of [Load rules](#load-rules) counts a `uses` stage as the worst
  case of its used workflow: that file's own sum, its own `uses` stages included. Inside a body it is multiplied by the
  `max_iterations` of the loop, as an agent stage is. A total over 100
  sessions is `LOOP_TOO_LONG`, at the `uses` value of the stage that takes it over, or at the position that
  [Load rules](#load-rules) gives a stage of another kind, so a tree of runs is held to the cap that one file is.
- **Loops.** The three loop keys are allowed on a `uses` stage, and a `uses` stage may sit in a body of another loop. A
  `uses` stage whose used workflow, at any depth, has a `human_input` stage is `INVALID_VALUE` in a body and as a tail,
  at the `on_fail` value of the loop that holds it, because a repeat would ask the same questions again.
  `on_exhausted: continue` on a `uses` stage whose used workflow, at any depth, has a `human_review` stage is
  `INVALID_VALUE` at the `on_exhausted` value, so no limit lets the run go on after a person said no, as for a
  `human_review` stage itself. With no `on_fail`, only the `MISSING_KEY` of Loops is reported.

### What a used workflow does

The runner runs a `uses` stage like this:

1. It records the baseline of each declared output, as for any stage, renders the `with` values and the params of the
   child, reserves the child run's id, and writes the stage `running` with that id as `child_run` in the same state
   write and `running` event. A repeat reserves another id, so the `running` event of each pass carries its own child run.
2. It starts that **child run** of the used workflow, under the workspace lock that the run holds. The child run has its
   own run id, its own folder and its own state, and the harness and the goal of the parent. Every rule of a run holds in the child run: its loops, its
   gates, its `done_when` checks, and the limits of [Limits](#limits).
3. When the child run ends `passed`, the stage checks its declared outputs and runs its `done_when` checks, and passes or
   blocks as any stage does. When it ends `halted`, the stage is `blocked` with the reason the table gives (D146), and a run halts as
   any run with a blocked stage does. The `detail` is `Child <name> ended with <reason> at stage <stage>.`, where
   `<name>` is the `uses` value as written, and `<reason>` and `<stage>` are those of the blocked stage that sets the
   reason. The runner tells a check that could not start from one that ran by how the child run ended in this process,
   at every level of the tree, because the state does not record it. A child run that did not end in this process is
   never mapped: the settle of a dead owner gives `SESSION_FAILED`, as **A dead owner** below says.

| Blocked stages of the child run                                                                  | The `uses` stage is blocked with | `on_fail` repeats it |
| ------------------------------------------------------------------------------------------------ | -------------------------------- | -------------------- |
| One has `CHECK_FAILED` for a check that could not start, `SESSION_FAILED`, `TIMEOUT`, `STOPPED` or `NEEDS_PERSON` | that reason, from the first such stage in file order | no |
| None does. The first in file order has `RESULT_MISSING`, `RESULT_INVALID`, `RESULT_FAILURE`, `OUTPUT_MISSING`, `OUTPUT_UNCHANGED`, `CHECK_FAILED` for a check that ran and failed, `REJECTED`, `LOOP_EXHAUSTED` or `CHILD_FAILED` | `CHILD_FAILED`, from the first blocked stage | yes |

A repeat of a `uses` stage starts another child run from its first stage, and the earlier child run stays on disk (D144).

- **No repeat lines.** The stages of a child run get no repeat context from a loop of the parent, because a child run
  starts at pass 1. A used workflow that must see what an earlier pass left reads the files. The loops inside the used
  workflow add their own repeat lines.
- **Waiting.** While a stage of the child run waits for a person, the child run reads `waiting`, and so do the `uses`
  stage that holds it and every run above it, and each `uses` stage on the way carries the `wait_ends_at` of the gate. They read `running` again when it
  ends. A waiting `uses` stage carries `answer_open` false and no form fields, and `answerStage` on it answers 409
  `gate_unverified`. A person answers a child's gate at the terminal prompt of `flow run`, which names the stage as `<stage>/<child stage>`, or through the canvas route, by the child run's id and its stage name.
  After the trust check (exit 77), a `flow run` of a workflow that holds or reaches a gate, with no terminal to ask
  at, exits 64 before it starts
  anything, and the message names the first gate, of the file or of a workflow it reaches, in a depth-first walk in file order with its path, as `<stage>/<gate>`, one part for each level, as the console names it. The fake harness is exempt, as for a gate.
- **Refusals at the start.** Every refusal that a run makes before it starts a stage (an agent that is not installed, a
  prompt or a param over its limit) applies to every workflow the run
  reaches, with the params each child run would get, so no session is spent on a run that a later child would refuse.
- **A child run that cannot be made.** If its folder, `workflow.yml` or `params.json` cannot be written, the `uses` stage
  is `blocked` with `SESSION_FAILED` and the `detail` `Child <name> could not be started: <cause>.`, and no child stage starts.
  If the reserve fails, the stage is blocked as above, with no `running` write and keeps its earlier `child_run`, which the
  Execution tab labels as the last child run that started. If a later write
  fails, the runner discards the folder and the stage keeps the id. A client that gets 404 for a `child_run` shows the
  `detail` and no link.
- **Time.** The 30 minute stage limit applies to each session of the child run. A `uses` stage has no time limit of its
  own: its child run is bounded by the limits of its sessions and checks. The checks of a run and of all its child
  runs share the one hour of [Limits](#limits), counted from the start of the run at the top and not counting the time a
  gate waits.
- **Console and scripts.** The terminal shows a child's stage as `<stage>/<child stage>`, and each deeper level adds
  one more part. The fake harness takes the entry for that stage from the script under the key `<stage>/<child stage>`, with
  one more part for each level, so two used
  workflows with a stage of one name need two entries. A list entry under a child key is taken in the order the tree
  reaches that stage, across child runs, for sessions and gates alike.

### State of a child run

A child run is a run in every way but these: its state has `parent`, `{ run_id, stage }`, naming the run and the
`uses` stage that started it, and only the runner starts it, because no start operation and no resume names one. A run with
no `parent` reads as a run at the top. A child run has the folder, `workflow.yml`, `params.json` and `events.jsonl` of any run. Its
`workflow.yml` holds the exact bytes that the parent's load read, so a file edited during the run does not change the
child. Its `workflow_hash` and `scope` are those of its own file.

- **State of a `uses` stage.** It has `child_run`, the id of the newest child run, or `null` before the stage first runs. A
  pass in `passes` of a stage in a body also has `child_run`. A reader takes a missing `child_run` as `null`.
- **Events.** There is no event type of its own. The `stage_state` events of a `uses` stage carry `child_run` from its
  `running` event on, and the events of the child run are in its own log. A replay takes `child_run` from the state. Each change of a `uses` stage between `running` and `waiting` logs a
  `stage_state` event with the `wait_ends_at` of the gate. As for a gate, the stage keeps `wait_ends_at` once it has waited, until a loop
  reset clears it, and not on a stage kept by a resume. A replay adds each `waiting` and `running` event that the state
  is ahead of, in order, for the current pass only, and a missing `waiting` event only for a stage that has
  `wait_ends_at`.
- **The lock.** The workspace lock names the run at the top. A child run's owner is the owner of the run at the top:
  while the lock is held, a reader only reads a child run, and each rule of [Run, stage and check
  states](#run-stage-and-check-states) and of [Stopping a run](#stopping-a-run) that asks which run holds the lock reads
  it as the run at the top. Starting a child run takes no lock.
- **A dead owner.** A reader that settles a run whose owner is dead settles each of its `running` or `waiting` child runs
  first, deepest first, by the same rules, and then the run. A `uses` stage that was `running` or `waiting` is `blocked`
  with `SESSION_FAILED`, as any stage is, and the sweep ends the session groups that the child runs recorded. A reader
  that reads a child run whose owner is dead settles the tree from the run at the top.
- **Stop.** A stop request for a child run is written to the run at the top, so `flow stop <child-id>` of a live
  child run writes the `stop` file into the folder of the run at the top and exits as it does for that run. A child run
  that is not `running` or `waiting` answers as any ended run (`flow stop` exits 1, `stopRun` answers 409
  `not_running`), and every run of the tree reads the request
  of the run at the top. The stage of the child that was running or waiting is `blocked` with `STOPPED`, the child run is `halted`,
  the `uses` stage is `blocked` with `STOPPED`, and the run halts as for any stop.
- **Folders kept.** The rule that keeps `stages/` for the newest 20 runs counts a run at the top and its child runs as one
  entry, and removes a tree whole. The start of a child run removes nothing.

### Resume, verify and trust with reuse

- **Resume.** The rule of [Stop, resume and verify with repeats](#stop-resume-and-verify-with-repeats) holds. A `uses`
  stage before the start is kept with its `child_run`, and a stage from the start on runs again. A `uses` stage that runs
  again starts a child run from its first stage, not a resume of the old child run, and the files the old one left are
  in the workspace as after any stage that did not pass. The used workflows are read again from their places, checked and
  covered by the trust check of the resume. A used workflow that fails its check at the resume gives the parent its `USES_`
  or param diagnostic, and the resume answers 422 `invalid_workflow` with it at the step that checks the kept workflow, and a change to one is not `workflow_changed`, which is about the file of
  the old run. A kept `uses` stage points to the child run of the old run, whose `parent` names the old run. A child
  run's id is never resumed on its own: `resumeRun` answers 409 `cannot_resume` with the reason `child_run`, checked
  after the run is found (404) and before the state of the run, and no command of the terminal resumes a run.
- **Verify.** `flow verify <run-id>` runs the checks in `intent.accept` of the workflow of that run, and only those. It
  does not run the checks of a used workflow again. A child run's id is a run of the used workflow, so `flow verify` on it
  runs that workflow's checks, and applies the trust rules of that file, by its own hash, with the record that `flow run` of that workflow would
  use: the one of its `scope` and name. The load and trust check of `flow verify` read the used workflows, so an edit to
  one asks the trust question again and a broken one exits 65.
- **Trust.** The trust hash covers the workflows a file reaches:
  - **Frames.** After the `p` frames of [Trust](#trust) and before the `c` frames, one frame of kind `u` for each used
    workflow, at any depth. The path is `project/<name>`, `user/<name>` or `library/<name>` for the place where the
    workflow was found, a workflow is one frame by that path, and the content is its bytes.
  - **Prompt files.** One frame of kind `q` for each prompt file of those workflows, with the path `<that path>/<path as
    written>`. Every `u` frame, sorted by path in byte order, comes before every `q` frame, sorted the same way.
  - **No `uses`, no change.** A file with no `uses` stage has no such frame, so its hash is the one it has without them,
    the tag `konductor-trust/1` stays and no trust record is lost.
  - **Bytes.** The hash is taken from the bytes the load read, and the child runs take their workflow text and their prompt files from
    those bytes.
  - **Summary.** It lists each used workflow with its place and, for each, the agents, the `run` checks and the stages
    with `typed_input` that it lists for the file itself. For a Run from the page, the question also shows the text of
    each stage of each reached workflow, with its references left unfilled and its `outcome`, under that workflow's
    place and name, because script in the page can write a workflow that the root then uses. Those rows count toward
    the 200 rows and 16 KiB of D135.
  - **Confirmation.** A project workflow needs it, as it does with no `uses`. A user or shipped workflow needs it when it,
    or a workflow it reaches, has a `run` check or a `typed_input` stage, or when the repo carries tool configuration
    files.
  - **Change.** An upgrade that changes a shipped workflow that a file reaches changes that file's hash, so it is
    confirmed again. A change to a used workflow changes the hash of every workflow that reaches it, and a change to a workflow
    that no file reaches changes nothing.

### Reuse canvas

The canvas edits the two keys with controls and shows them in the graph and the run (D13):

- The Designer adds a stage of the kind Workflow:
  - **Picker.** It offers the workflows that the root file may reach by [the name rule](#reuse-keys), other than itself
    (as `listWorkflows` and `listLibrary` give them, with the entries of `scope` project left out for a root in the user
    place, and no planned Library row; a user workflow that a project file of the same name hides is not offered: a
    project root cannot reach it by name, and a root in the user place reaches it by its name written in the YAML),
    writes `library/<name>` for a Library entry, and shows the used workflow's outcome, its stage count and its params.
  - **`with` rows.** A param of the used workflow other than `goal` has a row for its `with` value, and a param the
    parent also declares says that it passes through. A row left empty writes no entry, and a stage with no entry writes
    no `with`. The param rows come from the stage's entry of the `used` map, so a required param with no source has its
    row while the file reports it.
  - **Kind change.** Changing the kind asks first, as for a gate, and clears the keys that the chosen kind does not
    take. A Workflow stage shows the outputs, `done_when` and loop controls of an Agent stage, so a change between Agent
    and Workflow keeps `outputs`, `done_when` and the loop keys, and a change to or from a gate kind follows the gate rule
    of [Gate canvas](#gate-canvas): it clears `outputs`, an `on_exhausted: continue` and the keys the chosen kind does not
    take, `done_when` among them, so `human_review` keeps `on_fail` and `max_iterations` and `human_input` keeps no
    loop key.
  - **Loop choices.** The `on_fail` choice offers no target whose body holds a Workflow stage that reaches a
    `human_input` stage, and `on_exhausted` offers `halt` alone for a Workflow stage that reaches a `human_review` stage.
    After a pick, the Designer reads the stage's entry of the [`used` map](#reuse-canvas): a workflow with `asks_input` picked for a stage in a body or with a loop shows the line for Human input
    beside its diagnostic, which says to take out `on_fail`, and one with `asks_review` picked for a stage with
    `on_exhausted: continue` asks and sets `halt`.
- The graph draws a Workflow stage with a stacked-layers mark, the used workflow's name, an outcome and `<n> stages`.
  The outcome is the stage's own `outcome` when it has one, else the used workflow's. The
  node's Open action opens the used workflow: a Library name in the Library preview, and a project or user name as the
  page opens any workflow of the project. Open is off for a used view whose `scope` is `user` when a project workflow
  of that name exists, because the page would open the project one.
- The Execution tab shows a `uses` stage with a link to its child run. The link opens the child run's Execution view with
  a line that names the parent run and stage and a way back. While the child run waits, the `uses` stage reads
  `waiting` and says that the answer is asked at the child run, and the link goes there. A `uses` stage blocked with
  `CHILD_FAILED` shows one plain sentence and its `detail`, and one blocked with any other reason shows its `detail` when it has one, else one
  plain sentence, in place of the sentence for an agent stage, as a gate does. A child run's view offers no Resume; the
  parent run is resumed.
- The canvas API contract takes three minor versions, or more if a release is tagged between two steps of one version: the first for the `with` key rows and the four codes, the second
  for the workflow documents (the move of `stages[].uses` from the reserved-keys table to the key table, the stage
  kind, `stage_fields`, `scope`, the `used` map and the place of a text that `checkWorkflow` checks), and the third for runs (`parent`, `child_run`, `CHILD_FAILED`,
  the `cannot_resume` reason, `no_output` and the run and action passages). It also takes two patch versions, one for the
  examples with a `uses` stage and one for the release that reads the keys. It carries:
  - in the first version, the `with` key rows, the four diagnostic codes, the `LOOP_TOO_LONG` row of the diagnostics table (the used workflow's worst case in the sum,
    the position at the `uses` value) and the `WRONG_TYPE`, `INVALID_NAME` and `INVALID_VALUE` rows for the `uses` and
    `with` cases;
  - in the second version, the properties `Stage.uses` and `Stage.with` (a map of param name to one-line string of at
    most 4096 characters), the stage kind `uses` in `StageKind`, a `kind: uses` branch of `Stage` that requires `uses`
    and allows no `agent`, `human_review` or `human_input`, and the `Stage` description amended to name a `uses` stage;
  - in the second version, the `stage_fields` entry of `uses`, with `name` as for the other kinds, `uses` of type `name`, required, with the pattern `^(library/)?[a-z0-9][a-z0-9-]{0,63}$` and `max_length` 72, and `outcome`, and `with`
    left to the `used` view, sent only by a server whose build reads slice 7;
  - in the second version, a `used` map on the workflow documents of `getWorkflow`, `openWorkflow` and `createWorkflow`, on the
    `SaveResponse` of `saveWorkflow` and on the answer of `checkWorkflow`, beside the view. The `used` map is present
    for a file with a `uses` stage, also when the file has errors, and is left out for a file with no `uses` stage and
    for a check that has no way to read other files: the check of one file alone, in the engine or the stub, which the
    conformance corpus uses for its one-file cases and whose answer no route of a server returns. The map has one entry for each `uses` stage by its
    name: the first stage of a name only, and no entry for a stage whose `name` is missing or not a string or that
    has two stage-kind keys, so a file whose `uses` stages all have no entry carries an empty map. An entry is `null`
    or a `used` view. A `null` entry of the
    `used` map means that the stage's `uses` value is not a valid name or that the stage has a `USES_` code. A `used` view is
    `{ name, scope, outcome, stage_count, params, asks_input, asks_review }`, where `name` is the workflow name without `library/`,
    `scope` is a `UsedScope` of its own, `project`, `user` or `shipped`, as a run's state names the place (not the
    `WorkflowScope` of a document, which has no `shipped`), each param
    other than `goal` is `{ name, required, default }`, in the order of the used workflow's file, with `default` `null` for a param that has none, `asks_input` is true when the used workflow reaches a
    `human_input` stage at any depth, which the Designer's `on_fail` choice reads, and `asks_review` is true when it
    reaches a `human_review` stage at any depth, which the Designer's `on_exhausted` choice reads;
  - in the second version, `scope`, a `WorkflowScope` (`project` or `user`), on the workflow documents of `getWorkflow`, `openWorkflow` and
    `createWorkflow` and not on `SaveResponse`: the place where the server found the root, and `project` for a root with
    no file, which the Designer's picker reads;
  - in the second version, the place of a text that `checkWorkflow` checks: the place where the server found the root, and a project file
    for a root with no file (a request whose `name` is not the root stays 403 `read_only_workflow`, before any check);
  - in the third version, `parent` on a run, `{ run_id, stage }`, and `child_run` on a run stage, on its `passes` entries and on `stage_state`
    events;
  - in the third version, the reason `CHILD_FAILED` and the reason `child_run` of the `cannot_resume` answer;
  - in the third version, the 404 `no_output` of `getStageOutput` for a `uses` stage, as for a gate;
  - in the third version, `answerStage`, `sendStageInput` and `stopRun` taking a child run's id, and a child run counting as started by the
    server that started the run at the top;
  - in the third version, `listRuns` listing the runs of the root workflow that have no `parent`, so a child run is not listed and a client
    opens it through `child_run`;
  - in the third version, `GET /api/runs/{id}/workflow` of a child run serving the child's kept `workflow.yml`, with `changed` computed
    against the child's own `workflow_hash`, by its `scope` and name;
  - every passage of the contract that states the rules below, amended to match. In the second version: the
    `StageFields` description of which kinds a server sends, the Trust passage and the `trusted` description (an edit
    to a used workflow ends the trust of every root that reaches it), and the slice 7 row of the reserved-keys table. In
    the third version: a stage is `passed` before the one that is `running`, `waiting` or `blocked`, a run is `waiting`
    while a stage waits, the replay of events into the state of `getRun`, the stop and dead-owner rules, `listRuns`, the
    `RunStage` rule that a waiting stage not of kind `unknown` has `instruction` (a waiting `uses` stage has none), the
    descriptions of `answer_open` and `wait_ends_at`, the order of the checks of `resumeRun`, where the check of the kept
    workflow reads the used workflows again and answers 422 `invalid_workflow`, and the 409 description of
    `answerStage` (a waiting `uses` stage is `gate_unverified`).
- **Older programs.** A program from before the third version reads a run whose state holds `CHILD_FAILED` as unreadable, as it
  does for `STOPPED` (contract 1.17.13), and it ignores `parent` and `child_run`. A client reads `kind` first, because a
  `uses` stage has no `agent`. Versions are not mixed on one workspace while a run that holds a child run exists.

### Why reuse takes this shape

- **A stage kind that starts a run, not stages copied in.** A copy would need other names for the stages, check ids and
  params of the used workflow, and the loops, gates and limits of each file would stop applying as written. A child run
  keeps each of them unchanged, and the file order of the parent stays the order of the run.
- **A name never resolves nearer than its file.** A user or shipped workflow that reached a file of a repository would
  run that file with no trust confirmation. Reaching only the same place or farther keeps trust the same as for one file.
- **`with` carries text or a path.** A param reaches prompts of agents, so a value from a file that an agent wrote
  would let one stage steer another. A reference renders as a path or a param, and a stage that needs content reads the
  file.
- **Work failures repeat, faults pass through.** A child run that missed its bar can do better on another pass, so it is
  `CHILD_FAILED`. A session that cannot start, a timeout, a stop and a missing person would meet the same cause again, so
  they keep their reasons.
- **A resume starts the child run again.** The child's own state is a record of one run. A resume that continued it
  would need the files the old pass left to match its state, which the resume rule for outputs cannot check across two
  folders.
- **No `extends`, no per-item `uses`, no advisory failure.** The format has no condition, no per-item stage and no
  budget (slice 12), and layers belong to slice 8. Each can be added without changing a released key (D20).

### Reuse codes

| Code                  | Kind         | Raised when                                                              |
| --------------------- | ------------ | ------------------------------------------------------------------------ |
| `USES_TARGET_MISSING` | diagnostic   | `uses` names no workflow that its file may reach, a planned Library row, a bare name in a shipped workflow, or a skipped file in front of a shipped one |
| `USES_TARGET_INVALID` | diagnostic   | The used workflow has an error diagnostic                                       |
| `USES_CYCLE`          | diagnostic   | A chain of `uses` from the checked file returns to a workflow on it      |
| `USES_TOO_DEEP`       | diagnostic   | A chain of `uses` has more than 3 levels below the checked file |
| `CHILD_FAILED`        | stage reason | The child run halted, no blocked stage of it has a reason that halts at once, and the first blocked stage in file order has a reason that a loop repeats (a grandchild's `CHILD_FAILED` included) or `LOOP_EXHAUSTED` |
| `child_run`           | route reason | `resumeRun` names a child run, as a reason of `cannot_resume`            |

Reuse adds no exit code. A halted run, a child run's failure included, exits 1.

## Diagnostics and codes

A code is upper snake case. A code is never renamed or reused (D4).
It says what happened, not which inputs trigger it, so a rule change keeps its code and a new case gets a new one.

These 12 codes, all errors, are shared with the canvas API contract, which must keep their names and meanings:
`YAML_SYNTAX`, `YAML_UNSUPPORTED`, `NOT_A_MAPPING`, `UNKNOWN_KEY`, `DUPLICATE_KEY`, `MISSING_KEY`, `WRONG_TYPE`,
`INVALID_NAME`, `RESERVED_NAME`, `DUPLICATE_STAGE`, `NAME_MISMATCH` and `INVALID_VALUE`. A non-semver `version`, both
prompt keys, a missing `prompt_file` and an unknown `done_when` id use `INVALID_VALUE`. This design adds these codes:

| Code                          | Severity | Raised when                                                                                            |
| ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| `UNSUPPORTED_FORMAT`          | error    | `format` is present and is not `konductor/1`                                                           |
| `STAGE_KIND_MISSING`          | error    | A stage has no stage-kind key                                                                          |
| `STAGE_KIND_AMBIGUOUS`        | error    | A stage has more than one stage-kind key                                                               |
| `NOT_SUPPORTED_BY_THIS_BUILD` | error    | A key, check kind, param type, `intent` string or template reference this build lacks; names the slice |
| `LOOP_TARGET_INVALID`         | error    | `on_fail` names no stage of the file, or a later stage                                                 |
| `LOOP_OVERLAP`                | error    | Two loop bodies share a stage                                                                          |
| `LOOP_TOO_LONG`               | error    | The worst case of a file is over 100 sessions                                                          |
| `USES_TARGET_MISSING`         | error    | `uses` names no workflow that its file may reach, a planned Library row, a bare name in a shipped workflow, or a skipped file in front of a shipped one |
| `USES_TARGET_INVALID`         | error    | The used workflow has an error diagnostic                                                                      |
| `USES_CYCLE`                  | error    | A chain of `uses` from the checked file returns to a workflow on it                                     |
| `USES_TOO_DEEP`               | error    | A chain of `uses` has more than 3 levels below the checked file                                |

Every first-release code is an error and stops the command with exit 65. A later slice may add warnings, which are shown
and do not stop the command, and infos, which need no action. `REJECTED` and `NEEDS_PERSON` are stage reasons, listed under [Gate codes](#gate-codes). `LOOP_EXHAUSTED` is a stage reason, listed with the loop
diagnostics under [Loop codes](#loop-codes). `CHILD_FAILED` is a stage reason, listed under [Reuse codes](#reuse-codes). The export codes are in
[the exports note](workflows-exports.md#codes).

## Commands and exit codes

All commands are under `konductor flow`. A command marked as needing [trust](#trust) runs a project workflow only once
it is trusted: on a terminal it asks, and without one it exits 77. User and shipped workflows need no trust, unless the
repo carries tool configuration files or the workflow, or a workflow it reaches through `uses`, has a `run` check or a `typed_input` stage. These are
the first-release rules until the runner's design decides ([deferred](#deferred-to-a-later-slice)).

| Command                                                                                                        | Purpose                                                      | Needs trust |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------- |
| `flow check <name>`                                                                                            | Validates the workflow                                       | no          |
| `flow show <name>`                                                                                             | Prints the resolved workflow as JSON, with prompt text       | no          |
| `flow run <name> --goal "..." [--param name=value] [--harness h] [--fake-script path] [--trust hash] [--json]` | Runs it with the runner (harness `h` below)                  | yes         |
| `flow verify <run-id> [--trust hash]`                                                                          | Runs the checks in `intent.accept` of the run's workflow     | yes         |
| `flow stop <run-id> [--json]`                                                                                  | Asks a running run to stop                                   | no          |
| `flow trust <name> [--yes]`                                                                                    | Shows the summary, asks, and records trust                   | no          |
| `flow trust --revoke <name>`                                                                                   | Removes the record of one workflow                           | no          |
| `flow view [<name>] [--harness h] [--port n]`                                                                  | Starts the canvas, asking first if the workflow is untrusted | no          |

`flow build` and `flow verify <name> --workspace` belong to [slice 14](workflows-exports.md#commands).

**Project root.** The commands that resolve a project root (`flow run`, `flow verify`, `flow stop`, `flow trust` and
`flow trust --revoke`) take it to be the nearest ancestor of the working directory that holds `.konductor/`. The search stops at the
git top folder, the folder that holds `.git` (a file or a folder, so a git worktree counts). It never goes above that
folder and never reads the home folder. With no git folder, only the working folder is checked (D25). A command that
needs `HOME` is one that reads or writes the trust store or the Kiro home folder, or has to compare the project root
with `HOME`: `flow run`, `flow verify`, `flow stop`, `flow trust` and `flow trust --revoke`. `flow stop` writes into
`<root>/.konductor/runs/`, so it has to know that the root is not the home folder. An unset or relative `HOME` there
exits 74, with the code `home_unusable` under `--json`, as the trust store does. That check comes first. Those commands then compare
`$HOME` with the git top folder, or with the working folder when there is no git folder. Equal paths match. Otherwise
both paths are canonicalized (symlinks resolved), and a path that cannot be canonicalized matches only when the paths
are equal. Canonicalizing also covers case-insensitive file systems, with no extra rule. A git top folder that is
`$HOME`, or a working folder that is `$HOME` with no git folder, is refused with exit 77 and the code
`project_root_is_home` under `--json`, and nothing is searched. These two codes are the only `--json` codes of the root
rules. When the search finds no `.konductor/`, `flow run`, `flow verify`, `flow stop`, `flow trust` and `flow trust
--revoke` exit 64 with "no .konductor/ found, run konductor init". This is a plain usage error with no code under
`--json`, and `flow trust --revoke` removes nothing. A `flow verify <run-id>` or `flow stop <run-id>` in a project where
the id is not a run exits 64 with "There is no run with the id `<id>` in this project." `flow check` and `flow show` use the working folder directly, as
they do on a loose file outside a project, and do not search upward. `flow view` finds a workflow by name from the same
project root as `flow run`, found by the same function (`find_project_root`) and read through one shared lookup, not
from the working folder unless no root is found (D87). From a subfolder it sees the same file `flow run` runs,
project-only workflows included (D86). It never offers a trust confirmation. A name that does not resolve to a file
exits 64, as it does for `flow check` and `flow show` (D37). Step 1g builds it so. Widening `flow check` and `flow show`
to the upward search is a later change. Neither refuses a `$HOME` root, needs `HOME`, or exits 64 or 77 for the root.

The loose-file rule is for path arguments only. `flow run`, `flow trust` and `flow trust --revoke` resolve the project
root first, so a missing root exits 64 with the root message and a root that is `$HOME` exits 77, both before any name
lookup and also for a `library/<name>`.

Since slice 11a, `library/<name>` finds the shipped workflow that is built into the binary, and a bare name falls
back to it after the project and user folders (D5). `flow check`, `flow show`, `flow run`, `flow trust` and `flow trust
--revoke` take it, and its trust record is keyed by `library/<name>` (D103). A name that is not shipped exits 64 with
"No built-in workflow named `library/<name>`." A name that the Library lists as planned, which has no text in this build,
exits 64 with "`library/<name>` is planned and not in this build yet." `flow view library/<name>`, and `flow view
<name>` for a name that only the binary has, exit 64 and start no server, with: "A built-in workflow cannot be the root
of a canvas session. Start `flow view` on a workflow of your own, then copy this one from the Library page, or run it
with `flow run`." The copy sentence is printed only for an entry with status `ready`. `flow view` of a planned entry
prints its reason (D124). A ready entry checks clean in this build, so `flow check` of it exits 0 and `flow run` goes on
to the trust rules. A shipped workflow with a key this build cannot read exits 65 with the diagnostics of those keys, in
`flow check`, `flow show`, `flow run` and `flow trust`, and one note on standard error says the errors are about the copy built into
konductor (the note is left out under `--json`). A nearer file that the file rules treat as not there, and that has
the name of a shipped workflow, is a usage error (exit 64) for every command that looks the name up, and the sentence
says to fix or remove the file, or to name the shipped workflow as `library/<name>` (D104). The refusal applies only
when the lookup would otherwise reach the shipped workflow: a skipped file followed by a usable user file of that name
falls through to the user file, and a planned entry with no text in this build does not count as a shipped workflow.

`--harness` takes `kiro-cli`, `claude` or `fake`. Without it, `flow run` and `flow view` use the one runner harness
that is installed: the install harnesses `kiro-cli-v2` and `kiro-v3` mean `kiro-cli`, and `claude` means `claude`. If
both runner harnesses are installed, or neither, `--harness` is required and leaving it out is a usage error (exit
64). `flow run` also takes `kiro-cli-acp` and `claude-acp`, never chosen without `--harness`, and `flow view` does not
take them yet. An installed adapter does not count as an installed runner harness (D45). `fake` is for tests only and
is never a default. The CLI prints "(harness: fake, no agent ran)" on its own final line of the `flow run` summary,
never inside a stage message and never parsed as a stage result (D57).
A test names its reply script with `--fake-script <path>` or `KONDUCTOR_FAKE_SCRIPT=<path>`. The
canvas session's `harness` field reports the chosen value.

`flow check` and `flow show` take `--json`. Their output is stable: keys sorted, except that a stage's `outputs` keep the order of
the file (the stage prompt lists the files in that order), no machine paths, byte-identical for the same file whatever
the YAML key order. The one exception is the `trust_hash` of `flow check`, which is the trust hash of [Trust](#trust).
For a file with a `uses` stage, its diagnostics and the `used` map also depend on the workflows it reaches, and
the `params` of a `used` view keep the order of the used workflow's file.
`flow run` takes `--json` too: it prints one object when the command ends, with `run_id`, `state` and `exit_code`, or on
a refusal the `code`.

Exit codes follow the CLI's exit-code contract in `cli/README.md`. A command that needs trust checks it first.

| Code | Meaning in the `flow` commands                                                                                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`  | Done. `flow check`: no errors. `flow run`: run `passed`. `flow verify`: `passed` or `unverified`. `flow stop`: the request was saved, or a regular `stop` file was already there                                                                 |
| `1`  | `flow run`: run `halted`. `flow verify`: result `failed`. `flow stop`: the run is not running (`waiting` counts as running), its owner is gone, another run or check holds the workspace, the lock cannot be looked at, or the request cannot be saved                         |
| `64` | Usage error, in any command, and no `.konductor/` found for `flow run`, `flow verify`, `flow stop`, `flow trust` or `flow trust --revoke`, or `claude-acp` finds no agent in its catalog, or a `flow run` of a workflow that has a gate, or reaches one, on a real harness has no terminal to ask at                                                      |
| `65` | The workflow has errors (`flow check`, `flow show`, `flow run`, `flow verify`)                                                                                                                                                                   |
| `74` | `HOME` unset or relative in `flow run`, `flow verify`, `flow stop`, `flow trust` or `flow trust --revoke` (`home_unusable`), or the trust record cannot be kept or changed: a file error, or a record that is damaged or newer                   |
| `75` | The workspace lock, held by a run or by a `flow verify`, refuses `flow run` (D22) and `flow verify` (D107); a run still in progress refuses `flow verify` too                                                                                    |
| `77` | Trust refusal: not trusted and the user did not confirm, no terminal, `--trust` did not match, or `tool_config_unreadable`; also a project root that is `$HOME` in `flow run`, `flow verify`, `flow stop`, `flow trust` or `flow trust --revoke` |

The CLI's contract has no `74`, `75` or `77`. Its `65` row covers workflow errors (`flow check`, `flow show`) as well as
a bad `schema_version`, and needs no change. Its `1` row reads "Halted (timeout / runtime error / parse error)", and
`doctor` reuses it for a failed check. The steps that add the commands edit `cli/README.md` in four places, and each
step edits the rows of the codes it first emits:

| Edit                                                                                                                | Owner                        |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Add the `74` row (`EX_IOERR`)                                                                                       | 1d                           |
| Add the `77` row                                                                                                    | 1d                           |
| Add the `75` row (`EX_TEMPFAIL`)                                                                                    | 1d                           |
| Widen the `1` row to cover a `flow run` that halted, a `flow verify` that failed, and a `flow stop` that is refused | 1d, and 1h-2 for `flow stop` |

Every trust refusal exits `77`, including an answer other than the code at the prompt, so a script handles one code. A
project root that is `$HOME` is a separate case that also exits `77`, though it is not a trust refusal. Under `--json`
its code is `project_root_is_home` (D25). An unset or relative `HOME` in `flow run`, `flow verify`, `flow stop`,
`flow trust` or `flow trust --revoke` also exits `74`, with the code `home_unusable`. These are the only `--json` codes of the root rules, and the
no-`.konductor/` case has none. Step 1d adds the `74` and `77` rows to `cli/README.md`, and step 1e keeps them. Step 1d
owns the `74` for `home_unusable`, and step 1e owns the `74` for a trust record that cannot be kept or changed (D23). A
record that cannot be read only trusts nothing, so it gives `77` and not `74`; `74` is for a record that cannot be kept
or changed, or a `HOME` that cannot be used. A lock refusal exits `75`, the "try again later" code. It covers a lock
held by a live run, a lock held with a record that cannot be read, and a platform that cannot lock (D22). Under `--json`
its code is `already_running`, with the active `run_id` and the owner's `pid`, or `lock_unreadable`. A `flow stop` never
exits `75`: it starts nothing, and its refusals exit `1`. The `flow` commands
never emit `2`, which the CLI reserves, or `4`, which stays reserved for a user who aborts a paused verdict.

## Run, stage and check states

| Thing | States                                    | Rule                                                                                                                                 |
| ----- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Run   | `running`, `waiting`, `passed`, `halted`  | If its owner stops while it is `running` or `waiting`, it reads as `halted` (see below).                                             |
| Stage | `pending`, `running`, `waiting`, `passed`, `blocked` | A blocked stage halts the run, and later stages stay `pending`. A failed loop tail is the exception ([Loops](#what-a-failure-does)). A gate is `waiting` while it asks a person ([Human gates](#what-a-gate-does)), and a `uses` stage while its child run waits ([Reuse](#what-a-used-workflow-does)). |
| Check | `verified`, `deferred`                    | `verified`: Konductor ran it. `deferred`: not checked yet, or checked and failed.                                                    |

**A run whose owner stops (the dead-owner rule, D22).** Here too, `running` includes `waiting`. A run holds an OS file lock on `.konductor/runs/lock` in the
project root for as long as it runs. The lock is close-on-exec, so a session or check that the run starts does not
inherit it, and the kernel frees it when the owner's process ends. Whether an owner is alive means whether the lock is
held. The lock file also holds the owner's PID, start time, run id and kind (`run` or `verify`, where a verify has no
run id), for messages, and nothing reads them to decide liveness. The run id is also read by the stop rules and by
the rule for a child run ([Reuse](#state-of-a-child-run)), to name which run holds the lock. If a run's owner stops while the run is
`running`, the run reads as `halted` the next time anything in the workspace looks at it, by these rules:

- A reader that finds the lock free takes it and reads the run state again. If the state still says `running`, the
  reader ends the recorded session groups (the same sweep as a new run, D36) and then writes `halted`. This closes the
  race where an owner finishes between a reader's first read and its lock.
- A reader that finds the lock held only reads, apart from the stop request below. A later reader such as the canvas
  server's `getRun` or `listRuns` is a reader. `listRuns` sorts the runs, cuts the list to its limit, and only then
  settles the rows it returns: a `running` state with a dead owner is settled when it is a returned row, and a live run
  is never ended (D93). If the folder of a run cannot be written, the run is left as it is and reads `running`, and
  `getRun` and `listRuns` still answer 200.
- The one write that a reader makes to a live run's folder is a stop request: an empty file `stop`, made by `flow stop`
  or by the canvas server's `stopRun` when the lock is held by that run, or when its record cannot be read or the claim
  is busy. It is the only write in a run folder by a process that does not hold the lock, and only the owner acts on it
  (see [Stopping a run](#stopping-a-run), D133).
- A stop asks the lock a second question: whose is it. A free lock means the run's owner is gone. A lock held by another
  run or by a `flow verify` means the same for this run, whose state is then stale. In both cases no request is written.
  The canvas server's `stopRun` settles the run first, as every read does, which ends it only when the lock is free, and
  answers 409 `not_running`, so after a free lock the run reads `halted`. `flow stop` settles nothing: it exits 1 with a sentence that names the cause, and the state
  stays `running` until the next `flow run` or `flow view` ends it.
- A new `flow run` takes the lock, sweeps any other `running` run by the first rule, and only then creates its own
  state. A lock file left behind by an owner that ended does not block it.
- A `flow run` that finds the lock held by a live run is refused. So is one that finds the lock held with a record it
  cannot read, or on a platform that cannot lock (some network filesystems). All three exit 75
  ([codes](#commands-and-exit-codes)). A torn record with a free lock is replaced, so the workspace never wedges.
- The owner record and the run state are written atomically: to a temporary file, then renamed.
- The scope is the project root ([rule](#commands-and-exit-codes)). Deleting `runs/lock` by hand while a run is live is
  unsupported.
- The lock is taken after the trust confirmation and before any run-state write.
- `flow verify <run-id>` on a run that is still in progress exits 75.

The sweep writes `halted` like this: the stage that was running or waiting is `blocked` with the reason `SESSION_FAILED`. With
none running, the next `pending` stage is `blocked`, unless a stage is `blocked` with a reason other than `LOOP_EXHAUSTED` (step 1 of a
loop repeat, see [the loop rules](#what-a-failure-does)), in which case no stage changes. `exit_code` is 1, and `finished_at` is the time it was found.
If every stage had `passed`, there is none to block, and the run reads as `passed` with `exit_code` 0. A run with a
`blocked` stage never reads as `passed`. A child run is settled with its run at the top ([Reuse](#state-of-a-child-run)).

**Sessions that outlive a killed owner (D24).** A normal exit of the owner kills its sessions and checks with their
process groups. A signal is the second way a group ends. While a session runs, the owner handles SIGINT, SIGTERM and
SIGHUP, and on the Kiro harness SIGQUIT too. It prints one line, ends the recorded session group as [Time](#limits)
says (terminate, 10 second grace, kill), marks the stage `blocked` with `SESSION_FAILED`, writes the run as `halted`
and exits 1, the code of any halted run, so there is no separate interrupted status (D49, D78). A stop that a user asks for ends the run the same way, `halted`
with exit code 1, but marks the stage `STOPPED`, so it is no new status and no new exit code (D133). A second signal during
the grace is ignored. A hard kill (SIGKILL) cannot be handled and
leaves them running, because each session has its own process group. Step 1f-1 records each session's process group,
start time, absolute deadline and, where `/proc` is readable, marker in the run state, right after the spawn (D51, D122). If the group cannot be recorded, the
launcher stops it and the stage
fails as `SESSION_FAILED` with a message that the session was not started (D49). A new run, after it takes the lock and
before it marks the old run `halted`, terminates each recorded group that still exists and whose start time matches. The
sweep ends a group by its number only while its leader has the recorded start time, because that start time cannot be
read once the leader is gone (D49). On Linux it also ends the processes that carry the recorded marker and are still in
the recorded group, and only those of the same user (D122, D126). A marked process that left the group is listed on
standard error with its pid, command name and start time, and is ended only when the user passes an explicit flag (the
lane's working name for it is `--end-leftovers`, not final). The sweep does not end a group because it
is past its recorded deadline. It ends the group of any dead owner whatever the deadline, a live owner enforces its own
limit, and the deadline in the record is only named in the sweep's note (D54). A group has no leader when the owner is dead
and a member outlives the leader: when the `timeout` process itself is killed, and also when the program ends by
itself while it has a background child (any background process, not only one that ignores the terminate signal) and
`timeout` ends with it. The next run's sweep ends the members that still carry the marker and are still in the
recorded group, also when the group step ended the group. It sends the terminate signal, then the kill signal
after the grace, and reads each process again just before it signals it, through a pidfd where the kernel has one. A
marked process that left the group, such as a daemon, a tmux server or an ssh master, is listed on standard error and
is signalled only when the explicit flag is passed. An ancestor of the sweeper is never signalled (D126). A process of
the same user whose environment
cannot be read is never signalled and is reported. The sweep prints a note that names the processes it ended, and a
warning for any that survive the kill signal or cannot be read, and then drops the record, so the next run does not
look again (D122). A process that built a new environment is not found. Where `/proc` is not readable (macOS) the sweep
does not look for members: it warns once, drops the record and leaves the group running, as D49 says, and issue #388
stays open for that case. With the other flavor, a descendant may outlive the limit until that sweep (D56). A reader
that halts a dead owner's run does the same before it writes `halted` (D36), so halting leaves no session running that
the record or the marker can find in the group. Step 1d needs no change, because only the
sessions of step 1f-1 are real processes.

**Where run state lives.** Run state is in the repo, at `.konductor/runs/<run-id>/`. It is git-ignored through
`.konductor/.gitignore`, which `konductor init` writes (pattern `runs/`). Inside an existing `.konductor/`, `flow run`
creates that file with the pattern, and the `runs/` folder, if they are missing. Every process in the workspace reads
the same state, which is how `already_running` covers a run started by any process
([contract](#requirements-on-the-canvas-api-contract)) and how `flow verify <run-id>` finds a run that another process
made. The canvas contract's `getRun` and `listRuns` read the same location. The folder of a run also holds
`events.jsonl`, an append-only log of the stage changes and the end of the run, with their times. The log is written
after the state, only to be shown. The runner and every decision read `state.json` and never the log, and a reader that
finds the log behind the state completes it. The console lines of a stage are never stored (D100). The state document
keeps the run's goal, so the run history can list it, and a document written before the key reads with an empty goal
(D62). A goal that is not a string reads as empty too (D93). The state also records `scope` (`project`, `user` or
`shipped`) and `workflow_hash`, the SHA-256 of the workflow bytes at the start (D108). The folder of a run also keeps
`workflow.yml`, the exact bytes that were hashed, written with mode 0600 before the first state, so a start that cannot
write it writes no state. `GET /api/runs/{id}/workflow` serves it as `{ text, changed }`, where `changed` is computed against
the workflow in the place the run started from, which is its recorded `scope` (project, user or built-in), found as
`flow verify` finds it. It is `true` when the file there has another hash, when the run recorded no hash, or when the
file is gone or cannot be read. A state with no
`scope` is looked up as a bare name, and an unknown scope reads `true` (contract 1.17.12, D132). A run from before the
copy has none, and the route answers 404 `workflow_not_kept` for it. The route answers 500 `io_error` when the copy is a
link, is not a file, is over 262144 bytes, is not UTF-8, or does not hash to `workflow_hash`. `flow run` and `flow view`
both keep the copy. `flow verify` finds a run recorded as `shipped` among the built-in workflows, under the key
`library/<name>` (D103), and a lookup asked for a project or user folder does not fall back to the shipped library
(D130). A reader never takes a check's command from the run state; it reads it from the trusted
workflow file. Owner: [step 1d](workflows-plan.md#1d-stage-prompt-and-the-runner-on-the-fake-harness).

`flow verify` runs every check in `intent.accept` and turns `deferred` into `verified` or a failure (D15). Its result is
separate from the check states. An export adds the state `reported`
([exports](workflows-exports.md#check-state-reported)).

A check that ran and failed stays `deferred`, and the stage's reason `CHECK_FAILED` says so. A `done_when` check runs
when its stage's session ends, and a passing check is `verified`. A check that no `done_when` names stays `deferred`
until `flow verify` runs it. A later verify sets each check to `verified` if it passed then and to `deferred` if it did
not, so a `verified` check can become `deferred` again (D107).

`flow verify` takes the workspace lock for the length of its run of checks, so a `flow run` or a canvas start is
refused (exit 75, `already_running` with no run id). The lock is held for at most one hour, because the checks of a
verify share the one hour cap of [Limits](#limits). It runs each check once, in file order, and skips none after a
failure. It writes once, at the end: each passed check `verified`, each failed one `deferred`, only for ids already in
the run's `checks`. The status, the stages and the times of the run never change, and an interrupt writes nothing. It
checks the workflow as it is now and says when the file changed since the run, by comparing `workflow_hash`. With a
`run` check it needs the `timeout` program, unlike `flow run`, which only warns. A killed verify leaves its running
check until the `timeout` deadline. `--json` prints `run_id`, `workflow`, `result` and `checks` (id to `verified`,
`failed`, `timed_out` or `not_started`). The last 20 lines of a failed check, with standard output and standard error merged in the order they arrived, go to
standard error only (D125).

| Result       | When                                                            | Exit |
| ------------ | --------------------------------------------------------------- | ---- |
| `passed`     | Every check is `verified`                                       | `0`  |
| `failed`     | A check fails                                                   | `1`  |
| `unverified` | Anything else, such as no checks declared (the message says so) | `0`  |

With no checks the result is never `passed`. A caller that needs proof must read the result, not the exit code.

## Requirements on the canvas API contract

`workflow-canvas/api/openapi.yaml` is the contract that the canvas, its stub and the real server implement. This design
needs the changes below.

- **File keys.** The workflow-text table lists `version`, `name`, `intent` and `stages` and no other keys, and a stage
  has `name` and `agent` only. It adds `format` (required, `konductor/1`) and every other key in [Keys](#keys).
  `version` changes from the optional string `'1.1'` to a required semver `X.Y.Z`, so `'1.1'` becomes `INVALID_VALUE`.
  The `MISSING_KEY` and `INVALID_VALUE` rows follow.
- **Paths.** The `Path` schema holds the [path rules](#rules-for-every-file) as a pattern, and the contract text links
  that rule instead of restating it. The stub reads no files, so it checks the path rules and nothing else. A server
  that cannot use the pattern, such as one in a language whose regular expressions have no lookahead, checks the rules
  by hand. All of them answer the same for the same path, which the shared test vectors check.
- **View schema.** `WorkflowView` and its `Intent` and `Stage` schemas carry only `name`, `intent` and `stages`, and a
  stage has `name` and `agent`. They gain the keys of [Keys](#keys) that the canvas shows (D13): `Intent` gains
  `accept`, `Stage` gains `prompt`, `prompt_file`, `outputs` and `done_when`, and `WorkflowView` gains `format`,
  `version` and `params`. The view has the mapping form of `intent` only.
- **Stage kind and lines.** Each `Stage` in the view also has two fields that the server derives from the text and
  that are not keys of the file. `kind` is the key that names the stage's kind. It is `agent` in the first release, and
  a later release may add values, so a client draws a kind it does not know as a plain stage. `range` is
  `{ line, end_line }`, counted from 1 as a diagnostic counts lines, and both lines are included. `line` is the line of
  the stage's first key, so a comment above the stage, and a `-` on a line of its own, are not in the range. `end_line`
  is the line where the stage's last value ends, so every line of a block scalar is in it, and so is a comment between
  the stage's keys or after a value on the same line. Blank lines and comment lines after the stage are not. A stage
  written in flow form runs from its `{` to its `}`, so a stage on one line has `line` equal to `end_line`. The Rust
  server keeps each stage's source lines when it builds the view.
- **`intent`.** The table accepts one line or a mapping with `outcome`. This design accepts the mapping only (D18). The
  string form reports `NOT_SUPPORTED_BY_THIS_BUILD`, and the canvas writes the mapping.
- **Pass rule.** "How a run goes" says every stage is a `kiro-cli` session and that a stage is `passed` when its session
  ends with exit status 0. It changes to the [stage result](#stage-result) and evidence (D8).
- **Harness.** The `Harness` enum, `[kiro-cli]` in the base contract, gains `claude` and `fake` (tests only). It types
  the `harness` field of the session response and of a run, and the session reports the value that `flow view` chose.
  `harness_unavailable` (409, with `fix`) then covers `claude` as well as `kiro-cli`: the tool is not installed or not
  signed in. It also covers `fake` on a server that was not started for tests ([deferred](#deferred-to-a-later-slice)).
- **Run stages.** `RunStage` gains `reason`, present when the stage is `blocked`. It is a stable upper snake case code
  (D4): the reasons named under [Stage result](#stage-result) and [Limits](#limits), `LOOP_EXHAUSTED`, and `STOPPED` (contract 1.17.13,
  see [Stopping a run](#stopping-a-run)). `RunStage` also gains `outputs`, the project-relative paths that a passed
  stage reported (for a gate, the paths it wrote), and `[]` for every other stage. A `passed` `stage_state` event carries the same list (contract 1.17.11,
  D131). A run in `listRuns` carries `finished_at` (`null` while it runs) and `harness`, with the values `getRun` gives
  (contract 1.17.10).
- **Stopping a run.** `stopRun` is `POST /api/runs/{id}/stop` with the body `{}` (contract 1.17.14). It answers 202 with
  `{ run }` when the request is saved, and 409 `not_running` when the run is not running, with one sentence for the three
  causes under [Stopping a run](#stopping-a-run). `capabilities` lists `stopRun` when the server serves it. A client
  treats a run that stays `running` after a 202 as a run that has not yet seen the request, and may call again.
- **One run per workspace.** `already_running` covers a run started by any process in the workspace, because a run holds
  the per-workspace OS file lock ([the dead-owner rule](#run-stage-and-check-states), D22), and the run state is [in the
  repo](#run-stage-and-check-states). When the owner exits normally, its sessions and checks are killed with their
  process group. After a hard kill, the next run, or a reader that halts the run, ends the sessions that the run state
  records, and on Linux the members that carry their marker (D24, D36, D122). Step 1g changes
  the wording of this rule in `openapi.yaml`.
- **Params.** The `params` object of `RunRequest` accepts the params the workflow declares, besides `goal` (slice 2).
  Contract 1.14.1 refuses a NUL byte in the goal, and a param that is not a string is 400, not 422 (D89).
- **Trust.** `trust_required` joins `ErrorCode`. `POST /api/run` answers it with 409 for a project workflow that is not
  trusted. Its `fix` text names the exact command and where to run it, for example: Run `konductor flow trust hello-plan` in a terminal in the project folder, then press Run again. A Run on a loose file
  (no project root) is refused, as `flow run` refuses it. The server answers `trust_required`, and its `fix` says the
  workflow must be in a project, a folder with `.konductor/` at or above the working folder. The canvas never skips
  trust: a Run that needs it is asked about in the `flow view` terminal or refused. The `flow run` and `flow trust` commands need a project root, and a loose file has no trust scan, so those two
  commands never give `trust_required` there. The contract has no operation that grants trust. The 409 description
  lists it. In the contract's order of checks for that call, `trust_required` follows 422 `invalid_workflow` and
  comes before 409 `already_running`, so an untrusted file never reveals or touches run state. The order is 404, 422,
  `trust_required`, `already_running`, `harness_unavailable`. `trust_pending` and `trust_declined` (contract 1.29.0) come
  at the same step as `trust_required` and take its place when `flow view` asks a person. With no workflow open,
  `no_workflow_open` comes before all three (contract 1.30.0), so nothing is asked and nothing is trusted.
- **Diagnostics.** A key of a later slice reports as [Keys](#keys) says. `DiagnosticCode`
  gains the [codes this design adds](#diagnostics-and-codes), and the shared names and meanings stay.
- **Evolution sentence.** The sentence "a later version only adds" is amended. This change makes `format` required,
  narrows `version` and drops the string form of `intent`, and none of those is an addition. The same change says
  whether `info.version` and `api_version` change.
- **Creating a workflow.** The contract gains one operation, `createWorkflow` (`POST /api/workflows`), because nothing
  in the base contract writes a workflow the session does not already have: `saveWorkflow` writes only the root, and a
  person who wants a second workflow has no call to make. It takes the `name` and the `text` to write, both required,
  so one client builds the file and one set of rules decides what a file may be: the text is held to the rules of a
  save, down to the 413 and the 422 `invalid_workflow` diagnostics. The new file becomes the session root and starts
  untrusted, as a library copy does, so its first run answers `trust_required`, unless the user confirmed these exact
  bytes under this name before, because a record is a hash. An existing name is 409 `conflict` and
  is never overwritten, and a run active anywhere in the workspace is 409 `already_running`; each refusal writes no
  file and leaves the root where it was. The file is written to the project folder, `<project root>/.konductor/workflows`,
  whatever folder the root came from, so a new file is always a project file. A session with no project folder
  answers 409 `no_project` and writes nothing. A name that the project folder lacks and the user folder has is
  allowed, and the new project file then wins the lookup (D5). The session root moves to the new file. A page that
  still shows the other file is protected by `base_hash` on a save and by trust on a run, because its requests carry
  only the name. In the contract's order of checks, `no_project` follows
  422 `invalid_workflow` and comes with the state of the file, before `conflict` and `already_running`. A name that a
  link, a folder or a file that is too large or not UTF-8 occupies is 409 `conflict`, and an unreadable file at the
  chosen name answers 500 `io_error`, because it cannot be told from an occupied name and nothing is written. The
  check does not require the agents the text names to be installed, so a server with an empty agent catalog still
  creates. The operation adds one error code, `no_project`. A library copy follows the same rules: the same file
  layer, the same order of refusals and the same root move (D98).
- **Listing and opening.** Contract 1.18.0 adds `listWorkflows` and `openWorkflow` beside `createWorkflow`, and
  `project_root` to the session. They are not a step of the plan: the server and the page ship them on the integration
  branch (#622, #623). `openWorkflow` makes a bare name from the project or user folder the session root and writes
  nothing; a shipped workflow is not found by it, and a Library copy opens it.
- **Later versions.** The contract is at 1.42.0. Contract 1.28.0 (#296) adds `kiro-cli-acp` and `claude-acp` to
  `Harness`, the names `flow run` records for a run through an ACP adapter. No request takes them, because `flow view`
  takes no ACP harness. Contract 1.29.0 (#640) adds the wait of `POST /api/run` while a person answers in the terminal
  of `flow view` (up to 12 seconds, and a client allows at least 15) and the codes `trust_pending` and `trust_declined`.
  Contract 1.30.0 (#637) adds the code `no_workflow_open` (409) and lets `root` of the session be left out, for `flow
  view` with no name. Contract 1.31.0 (#656) adds `detail` to a blocked stage of a run and to the `stage_state` event that
  blocks it: text for a person that says what blocked the stage. Contract 1.32.0 (#658) adds `params` to a run read
  through `GET /api/runs/{id}`: every param value the run started with, the goal included. The list and `stopRun` do not
  give it, and a run from before params were kept has none. Contract 1.33.0 (#663) lets `startRun` take the
  `library/<name>` of a ready Library entry, on a server whose session lists the capability `startLibraryRun`. The run
  uses the text the entry ships with, as `flow run library/<name>` does: no file is written and the root stays where it
  is. Trust follows the rule for a shipped workflow, and the `fix` and the terminal question name `library/<name>`. With
  no workflow open the call is 409 `no_workflow_open`; an entry that is not in the Library is 404 `not_found`, a planned
  entry is 422 `not_available`, and a `library/` name whose rest is not a name is 400 `bad_name`. Any other name that is
  not the root is still 403 `read_only_workflow`. Contract 1.34.0 (#665) adds the operation `resumeRun`, the error code
  `cannot_resume` with its `reason`, and `resumed_from` on a run that a resume started. Contract 1.36.0 (#643) adds the optional
  `stages[].typed_input` key and the `Stage.typed_input` field. Contract 1.37.0 (#643) adds the operation `sendStageInput`, the
  codes `input_command`, `not_this_server`, `input_off`, `stage_ending` and `input_limit`, and `input_open` and
  `input_ends_at` on a stage of a run. Contract 1.38.0 (#650) adds the operation `getStageOutput`, the code `no_output`,
  `output_bytes` on a stage of a run, and the record kind `prompt` of a stage's output, which holds the prompt the stage's
  session was given. `after` of `getRunEvents` takes at most 9007199254740991. The contract's version history has no entry
  for 1.35.0. Contract 1.38.1 (#681) changes descriptions only. Contract 1.39.0 (#678) gives every workflow document
  `trusted`, true when the workflow as stored would start without a trust question, and `can_ask_trust`, true when `flow
  view` can ask a person in its terminal now (D140). Both are read-only hints from the assessment that `startRun` makes,
  and `startRun` still decides. A server before 1.39.0 leaves them out, and a client treats that as unknown. 1.39.0 also
  adds an optional `reason` to `trust_required` and `trust_declined` (`timed_out`, `cooldown`, `capped`, `declined`,
  `ended`, `stopping`, `cannot_ask` or `locked`), gives `trust_declined` a `fix` that names the command, and lets a
  question about the same reference and trust hash be asked again at once after one that timed out (D141).
  Contract 1.40.0 adds the loops of slice 4, as [Loop canvas](#loop-canvas) lists them. Contract 1.40.1 changes
  descriptions only: every build of it reads the loop keys. Contract 1.41.0 adds the human gates of slice 5, as
  [Human gates](#gate-canvas) lists them. Contract 1.41.1 changes descriptions only: every build of it reads the gate keys.
  Contract 1.42.0 adds the `with` rows of slice 7.
- **Stub and tests.** The stub validator, its fixtures and the example texts in the contract change in the same change
  as the contract, so the stub never accepts or refuses a file that the contract does not.
- **Unchanged.** The base contract matches this design on these points:
  - the run and stage status words, except `waiting` ([Human gates](#gate-canvas));
  - the limits: 262144 bytes of text, 40 stages, 300 characters of `outcome` and 2048 characters of goal;
  - the name pattern and saving with `base_hash`;
  - the loopback, launch code and token rules.

### Canvas server

The base contract holds these rules, and this design keeps them. The server binds to loopback only (`127.0.0.1`, on the port
`--port` names or else one the system picks, and there is no flag for another address), starts a session
only with the launch code, and checks the session token on every call. The launch code is a one-time secret that
`flow view` prints and the browser sends to start a session. The session token is the secret the server returns for that
session, which the browser sends on every API call. A client may keep the token in the `sessionStorage` of its browser
tab and nowhere else, as the contract says, so a reload of that tab needs no new launch code. It drops the token on any
401 and when the user ends the session. The page does this. The browser copies that storage into a tab made by Duplicate
or `window.open`, and may restore it with the tab, so script on the page can read the token. The page renders text from
the repo (prompts, `prompt_file` contents, diagnostics) as plain text, under a strict content security policy. A server
that serves the page sends its Content-Security-Policy as an HTTP header that includes `frame-ancestors 'none'`, as the
contract's **The page** says. The policy in the page's `<meta>` tag cannot set `frame-ancestors` and is only a fallback.

## Slices

A slice is one unit of delivery, numbered 1 to 14. A step is a lettered part of a slice (1a, 3b) that is built, tested
and released on its own. A slice adds a capability through the format, runner and canvas, and each slice adds its own
canvas controls (D13). [The plan](workflows-plan.md) is the one place that says what each slice adds, what it needs and
how it is tested. This table only names them. Exports are slice 14, described in [the exports
note](workflows-exports.md).

| #   | Slice                                                                              | First release     |
| --- | ---------------------------------------------------------------------------------- | ----------------- |
| 1   | [Skeleton](workflows-plan.md#slice-1-skeleton)                                     | yes               |
| 2   | [Data between stages](workflows-plan.md#slice-2-data-between-stages)               | yes               |
| 3   | [Checks, then command stages](workflows-plan.md#slice-3-checks-and-command-stages) | 3a only           |
| 4   | [Loops](workflows-plan.md#slice-4-loops)                                           | no                |
| 5   | [Human gates](workflows-plan.md#slice-5-human-gates)                               | no                |
| 6   | [Parallel stages](workflows-plan.md#slices-not-in-the-first-release)               | no                |
| 7   | [Reuse](workflows-plan.md#slice-7-reuse)                                           | no                |
| 8   | [Layers and patches](workflows-plan.md#slices-not-in-the-first-release)            | no                |
| 9   | [Canvas patch editing](workflows-plan.md#slices-not-in-the-first-release)          | no                |
| 10  | [Customization in chat](workflows-plan.md#slices-not-in-the-first-release)         | no                |
| 11  | [SOP library](workflows-plan.md#slice-11a-sop-library-first-port)                  | 11a only          |
| 12  | [Runner-only features](workflows-plan.md#slices-not-in-the-first-release)          | no                |
| 13  | [Planned keys](#planned-keys-slice-13)                                             | unscheduled       |
| 14  | [Exports](workflows-exports.md)                                                    | no                |

## Deferred to a later slice

Each item has a slice or a design that owns it, and a rule until then.

- **A watchdog of our own for the weaker `timeout` flavor.** Decided in: D56. Until then the strict whole-group
  guarantee is stated for GNU `timeout` only, and with the other flavor the owner loop ends the group while it lives.
- **Worktree isolation for runner stages.** Slice 12. Until then the runner never passes `--trust-all-tools` (D19).
- **The slice 8 keys.** `stages[].renamed_from` is the earlier name or names of a stage, so a patch to a shipped
  workflow still finds a renamed stage. `stages[].required` marks a stage that a patch layer may not remove, and only
  shipped and team layers honor it. Until slice 8, each reports `NOT_SUPPORTED_BY_THIS_BUILD` (see
  [Reserved keys](#reserved-keys)).
- **The slice 13 keys.** Slice 13. Until then each reports `NOT_SUPPORTED_BY_THIS_BUILD`
  ([Planned keys](#planned-keys-slice-13)).
- **Session-start warning for an untrusted workflow.** Decided in: the trust design. It needs a channel the user can
  see in each tool (the stdout of a Claude `SessionStart` hook goes to the model, not the user), and it must not fire
  in runner stage sessions. Until then `flow run` and `flow verify` ask on a terminal and otherwise exit 77
  ([Trust](#trust)).
- **Session recovery in the canvas.** Decided in: the canvas contract, after the first release.
  A reload, a duplicated tab
  or a tab the browser restores keeps the session, because the page keeps the token in the tab's `sessionStorage`. A tab
  opened fresh or a restarted server has none, because the launch code works once. Recovery for those two cases is what
  is deferred. Until then the page tells the user to start `flow view` again.
- **Shipped workflows in the canvas.** Decided in the canvas contract (1.11.0). The canvas lists the shipped workflows,
  previews one read only and copies a ready one into the project through the Library operations (step
  [1i](workflows-plan.md#1i-create-library-and-the-shipped-review-workflow-on-the-real-server)). It never takes
  `library/<name>` as its session root, because a root must be a project file that can be saved and trusted. Editing a
  shipped workflow in place is slice 9. The real server serves the library from step 1i. The 23 stub cases that give
  the stub its own table stay skipped on the real server, because a binary cannot take a table from a test. The review
  entry is planned until the build reads every key of the port (slices 2 and 3a).
- **Path-typed params.** Slice 13. Until then a large input such as a diff is passed inline, within the size cap in
  [Limits](#limits).
- **Lifting the markdown restriction of the install record.** Decided in: D115, D117. The home install index keeps the
  hash of each installed file, so a pull that changes an installed file and the manifest together is asked about. The
  restriction of D59, that only a markdown file without a carrying key may be left out, stays, because the settings,
  MCP and hook files that install writes are shared with the user's own content. Lifting it would let the files that
  install wrote leave the hash. Not designed. The [Threats](workflows.md#threats) table records the residual risk.
- **The agent front matter reader on the engine's YAML loader.** Decided in: D61. The reader of agent front matter is
  hand written, and the rules of D61 stand in for a real parser. The rewrite uses `workflow_core::yaml` and a
  key extraction, and fails closed. Until then the generated test of D61 is the check.
- **Parked after the red-team of #175 at `2231dc412`.** Decided in: D69. Not designed. The summary can show more than
  the harness grants when `disallowedTools` is not subtracted from `tools` (an over-show). A link to a folder under
  `.claude/skills` is refused, so the layout `.claude/skills/foo -> ../../.agents/skills/foo` costs usability. The 512
  entry cap refuses a tree of about 400 skills. `~/.kiro/agents` markdown files and subfolder JSON files in the home
  folder are not checked, because it is not tested that Kiro 3 loads them. Until then the rules of [Trust](#trust)
  hold. Stop rule: if the next red-team pass finds nothing that grants more than the summary shows, these stay parked. The
  pass on `258790f46` found none (D72), so they stay parked. The over-claims and display gaps of that pass are follow-up 25 and
  are not promised here.
- **`$HOME/.mcp.json` and the Claude settings files under `$HOME/.claude` in the hash.** Decided in: D80 (follow-up
  32). When the project sits at or below `$HOME`, Claude Code reads these files, and the trust hash does not cover
  them. Until then the rules of [Trust](#trust) hold.
- **A scoped escape for large or linked skill assets in the config scan.** Decided in: D60. Until then the limits of
  [Trust](#trust) hold: a link to a folder, 512 entries, depth 4, 1 MiB for a file and 16 MiB in all refuse the run with
  the path named.
- **Trust at stage start for real harnesses.** Owner: [step 1e](workflows-plan.md#1e-trust), which builds the check
  before each session ([Trust](#trust)) in the runner, in front of the harness port. Steps 1f-1 and 1f-2 only start
  every session through the runner. A session refused because the files changed halts the run with `SESSION_FAILED` and
  a message. A reason code of its own needs the codes table.
- **Stage agents editing the trust record.** Decided in: the runner design. A stage agent with a broad write tool can
  edit `~/.konductor/trust.json`. Until then the Threats table records it as a residual risk.
- **Per-run limit overrides, a per-stage harness and an opt-in shared session.** Not scheduled. Each is added without
  changing a released key (D20). Until then the limits are fixed, a run uses one harness and every agent stage starts a fresh
  session.
- **How a test server accepts `fake`.** Owner: [step
  1d](workflows-plan.md#1d-stage-prompt-and-the-runner-on-the-fake-harness), which adds the `fake` harness. The stub and
  the 1g server follow its answer. Until then the mechanism is not specified.
- **Trust coverage beyond workflow files.** Decided in: the runner design. Until then the trust hash covers the workflow
  file, its prompt files and the repo tool configuration files ([Trust](#trust)), and user and shipped workflows need
  none outside such repos, unless the workflow has a `run` check ([Commands](#commands-and-exit-codes), D109). That design decides:
  - any further files the trust hash covers;
  - `--bare`, which skips hook and MCP server discovery, is not used: it does not load project agents (D34);
  - whether the runner refuses a stage whose agent id a repo file shares with an installed agent, so that the installed
    definition is the one that runs (on Kiro CLI the working folder's definition wins, D42; step 1f-1 confirms it);
  - whether the first-release rule that a repo with tool configuration files needs confirmation can relax. `--bare`
    cannot make it unnecessary, because the runner does not use it (D34).

## Planned keys (slice 13)

These keys are planned and are not part of the format. No first-release workflow uses them (D18). Each reports
`NOT_SUPPORTED_BY_THIS_BUILD` (D3), naming slice 13, until a slice adds it. Adding one later only adds (D20). The slice
that adds a key also adds its canvas control (D13).

| Key                                                | Planned shape                                                                                                                                                                                        |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stages[].effort`                                  | `low`, `medium` or `high`; optional; absent by default.                                                                                                                                              |
| `stages[].model`                                   | `fast` or `frontier`; optional; absent by default. It overrides, for that stage, the agent's model that D11 sets, and D18 defers it. One table maps each tier to a model id for each runner harness. |
| `params.<name>.type`: `integer`, `boolean`, `path` | The `type` key takes these values besides `string`. The type decides how a value is checked and how a template renders it.                                                                           |
| `intent` as a string                               | `intent: <text>` means `intent: {outcome: <text>}`. A tool that rewrites the file keeps the form the author used.                                                                                    |

### Planned forms

These are new shapes for released keys, with no slice assigned. Each is added without changing the meaning of any
released key, so a file written earlier keeps its meaning (D20). A build that lacks one reports an existing code:
`WRONG_TYPE` for a mapping where `outputs` expects a path, a string where `run` expects a list, and a list where
`params` expects a map, and `UNKNOWN_KEY` for `description`. The message may say the form is planned. They are not in
the Keys table or the reserved keys.

| Form                                   | Planned shape                                                                                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stages[].outputs.<name>` as a mapping | `{ path, type }`, with the string as shorthand for `{ path }`. The string keeps its meaning. Added without changing the meaning of any released key.      |
| `intent.accept[].run` as a string      | A string that is split into argv by a fixed rule, with no shell, beside the list form. The list stays valid. Added without changing any released meaning. |
| `params` as a list of names            | `params: [a, b]` means each name is a string param with nothing else set, beside the map form. The map stays valid. Added without changing any meaning.   |
| `description` on a workflow            | An optional one-line label shown where workflows are listed. Added without changing the meaning of any released key.                                      |

## Reserved keys

These keys and stage kinds belong to the slices after 3a (D3), and a row stays after its slice ships. [Keys](#keys) says what a build reports for each. Each is
written as its key path:

| Slice | Keys and stage kinds                                                                                                                                       |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3b    | `intent.writes`; the stage kind `stages[].run`                                                                                                             |
| 4     | `stages[].on_fail`, `stages[].max_iterations`, `stages[].on_exhausted`                                                                                     |
| 5     | the stage kinds `stages[].human_review` and `stages[].human_input`                                                                                         |
| 6     | `stages[].parallel`                                                                                                                                        |
| 7     | the stage kind `stages[].uses`; `stages[].with`, `stages[].with.<name>`                                                                                    |
| 8     | `stages[].renamed_from`, `stages[].required`                                                                                                               |
| 11b   | `fallback_sop`                                                                                                                                             |
| 12    | `runner_options`                                                                                                                                           |
| 13    | `stages[].effort`, `stages[].model`, the `integer`, `boolean` and `path` param types, the string form of `intent` ([Planned keys](#planned-keys-slice-13)) |
| 14    | `targets` ([exports](workflows-exports.md#the-targets-key))                                                                                                |

A key joins this table in the step that adds it to `KEY_TABLE`.

Once its slice lands, a key behaves as follows. The rules of the slice 4 keys are under [Loops](#loops-slice-4), those of slice 5 under [Human gates](#human-gates-slice-5), and those of slice 7 under [Reuse](#reuse-slice-7).

- `intent.writes` lists the paths the workflow may create or change. A path that breaks the path rules is
  `INVALID_VALUE`. A run that changes other tracked paths is reported with a warning whose code slice 3b adds (D4). That
  is the first warning code, so 3b also decides whether a run with a warning exits 0 or 6, the CLI's "success with
  warnings".
- `fallback_sop` names an existing SOP to use on a harness that has no workflows. A name that matches no SOP is
  `INVALID_VALUE`.
- `runner_options` holds features only the runner supports, such as a budget and worktree isolation.
- Slice 12 also adds conditions and per-item stages. It names their keys, and until it does they are `UNKNOWN_KEY` (see
  [Keys](#keys)).
