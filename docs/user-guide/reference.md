<!-- SPDX-License-Identifier: Apache-2.0 -->

# CLI reference

[← Back to guide index](README.md)

Complete tables for the command surface, configuration schema, exit-code contract, and repository
layout.

For the agents and skills themselves, see the [Agents reference](agents.md) and
[Skills catalog](skills.md).

---

## Contents

- [Command table](#command-table)
- [Global flags](#global-flags)
- [Per-command flags and arguments](#per-command-flags-and-arguments)
- [Configuration file](#configuration-file)
- [Exit-code contract](#exit-code-contract)
- [Invocation log](#invocation-log)
- [`synth` output](#synth-output)
- [Repository layout](#repository-layout)
- [Agent roster](#agent-roster)
- [SOP roster](#sop-roster)


---

## Command table

Nine commands.

| Command | Purpose |
| --- | --- |
| `konductor install` | Register agents, skills, SOPs, and context files with the harness named by `--harness` (required) |
| `konductor update` | Unconditionally overwrite a tracked install in place from `--from`; `--dry-run` previews it |
| `konductor uninstall` | Remove a tracked install's files and its index entry; `--dry-run` previews it |
| `konductor doctor` | Check the runtime, the installed content, the project config, and available updates |
| `konductor init` | Create `.konductor/` and write a starter `config.yml` |
| `konductor synth` | Parse `agents/`, `skills/`, and `agent-sops/` and write per-runtime output to `<source>/dist/` |
| `konductor flow` | Work with recipes (workflow files, Preview): `check`, `show`, `run`, `view` (the canvas), `verify`, `stop` and `trust`. See [Workflows](workflows/README.md) |
| `konductor verify-run` | Check a SOP session file (`--session <path>`, optional `--root <dir>` and `--max-fix-cycles <N>`) against its gates and exit through the exit-code contract; reads only, writes nothing |
| `konductor metrics` | Show quality trends from recent runs |

`update` and `uninstall` both accept `--target <dir>`, `--all`, and `--dry-run`, and share one
target-selection table — see [Update an installation](tasks/update.md#choosing-which-install-to-update).
Neither prompts for confirmation: `--dry-run` is the only preview, and it is the only way to see
**which** files carry local edits that a real run would destroy.

`konductor metrics` is a **stub** in this release — it prints "not yet implemented."

**`install` fetches its content from a GitHub Release, and whether it succeeds depends on one
being published.** It looks for one asset — `konductor-v<version>.tar.gz` — plus a `.sha256`
sidecar, and `.github/workflows/release.yml` publishes exactly that pair and gates on its
presence before publishing. It is **not** a per-platform tarball; the per-platform assets are the
raw binaries. If no release carrying those assets exists, the fetch reports a missing-asset error
and exits `64`. `main`'s `dist/` tarball is the automatic fallback, verified the same way.

Two caveats apply to the remote path regardless: GitHub API rate limiting, and SHA-256 transport
integrity only — there is no GPG or sigstore provenance check.

**SOPs are installed.** `install`'s phase list (`cli/konductor-rs/src/cli/install/phases.rs`) runs
`SopInstallPhase`. On Kiro CLI it copies every `.sop.md` verbatim into `<target>/.konductor/sops/`
and converts each into `<target>/.kiro/skills/sop-<name>/SKILL.md`. On Claude Code (`--harness
claude`, and the plugin's `skills/` directory) it writes only the converted
`<target>/.claude/skills/sop-<name>/SKILL.md`; there is no `.sop.md` copy. A Kiro install into a
target that already has `.claude/` also writes the Claude skills. The Claude Code skill is one that
both you (`/sop-<name>`) and Claude (its `Skill` tool) can invoke, the same reach the
`.kiro/skills/sop-<name>/SKILL.md` copy has on Kiro CLI. The three SOPs that commit and
push, open pull requests, or act on a live app (`k-e2e-test-generation`, `k-full-sdlc`,
`k-light-ui-testing`) carry `disable-model-invocation: true`, so Claude cannot start them through its
`Skill` tool. You start them with `/sop-<name>`. `k-full-sdlc`, which you start yourself, also
runs the other two when you say yes to its UI test question in Step 9.
Kiro CLI has no per-SOP setting for this, so there the model can load those three too; their
behavior differs by runtime on purpose.
Context files install too, into `<target>/.kiro/context/`.

`konductor help [COMMAND]` prints help for a command, and `--help` works at every level.

**The CLI does not run SOPs.** There is no `konductor review` or `konductor design`. SOPs are
driven by the agents inside your runtime session. The CLI handles setup, content build, lifecycle and
diagnostics, and it runs recipes with `konductor flow run` (see [Workflows](workflows/README.md)).


## Global flags

Accepted before or after a subcommand.

| Flag | Type | Default | Effect |
| --- | --- | --- | --- |
| `-v`, `--verbose` | flag | off | Print additional detail about what the command is doing |
| `--json` | flag | off | Emit machine-readable JSON instead of human text |
| `--version` | flag | — | Print the CLI version and exit `0`. Top-level only |
| `--no-color` | flag | off | Disable ANSI colour in output |
| `-h`, `--help` | flag | — | Print help and exit `0` |


## Per-command flags and arguments

| Command | Flag / argument | Type | Required | Values |
| --- | --- | --- | --- | --- |
| `install` | `--harness <NAME>` | enum | **Yes** | `kiro-cli-v2` (Kiro CLI v2, CLI only), `kiro-v3` (Kiro v3, CLI and IDE unified), `claude`. No default and no auto-detection |
| `install` | `--from <PATH>` | path | No | Install from a local repo root with already-synthed content instead of fetching a release. A maintainer path — the documented workflows all install from a release |
| `install` | `--target <DIR>` | path | No | Destination. Defaults to `$HOME` |
| `install` | `--link-bin` | flag | No | Symlink `konductor` into `$HOME/.local/bin` |
| `install` | `--no-telemetry` | flag | No | Opt the whole target out of telemetry. Persists for later `update` runs and also stops the skill-lookup MCP server reporting |
| `install` | `--use-github-token` | flag | No | Authenticate the release fetch with a GitHub token |
| `update` | `--from <PATH>` | path | No | Source repo root. No default — pass it every time |
| `update` | `--target <DIR>` | path | No | Which tracked install to update. Conflicts with `--all` |
| `update` | `--all` | flag | No | Update every tracked install. Conflicts with `--target` |
| `update` | `--dry-run` | flag | No | Report what would be overwritten, per path, flagging local edits. Writes nothing |
| `update` | `--harness <NAME>` | enum | No | Narrow the selection to one harness |
| `update` | `--no-telemetry` | flag | No | Opt the whole target out of telemetry, durably. Conflicts with `--enable-telemetry` |
| `update` | `--enable-telemetry` | flag | No | Opt the whole target back in to telemetry, durably. Conflicts with `--no-telemetry` |
| `uninstall` | `--target <DIR>` | path | No | Which tracked install to remove. Conflicts with `--all` |
| `uninstall` | `--all` | flag | No | Remove every tracked install. Conflicts with `--target` |
| `uninstall` | `--dry-run` | flag | No | Report what would be removed, per path, flagging local edits. Writes nothing |
| `uninstall` | `--harness <NAME>` | enum | No | Narrow the selection to one harness |
| `doctor` | `--from <PATH>` | path | No | Source tree to check. Conflicts with `--all` |
| `doctor` | `--target <DIR>` | path | No | Install directory to check. Defaults to `$HOME`. Conflicts with `--all` |
| `doctor` | `--all` | flag | No | Check every tracked install. Conflicts with `--from` and `--target` |
| `init` | `--preset <PRESET>` | enum | No | `solo`, `team`, `org` |
| `init` | `--force` | flag | No | Overwrite an existing `.konductor/` instead of failing |
| `synth` | `--from <PATH>` | path | No | Synthesize this source tree instead of the current directory. Output goes to `<PATH>/dist/` |
| `synth` | `--claude-bundled-mcp-servers <LIST>` | string | No | Comma-separated allowlist of `dependencies.mcpRegistry` server names to merge into each agent's rendered Claude Code `mcpServers:` frontmatter and Kiro CLI `mcpServers` object. Omitted: nothing is merged. `make synth` and `make claude-plugin` pass this from `scripts/claude-plugin-mcp-servers.json` |
| `flow run` | `--goal <TEXT>` | string | No | What the run should achieve, at most 2048 characters. Without it the recipe's default goal is used |
| `flow run` | `--param <NAME=VALUE>` | string | No | One param the recipe declares. Give it once per param. A `required` param with no default must be given |
| `flow run` | `--harness <NAME>` | string | When both or neither harness is installed | `kiro-cli` or `claude`. Without it the one harness `install` recorded is used |
| `flow run` | `--trust <HASH>` | string | No | Run once without being asked. Must equal the `trust_hash` that `flow check --json` prints. Nothing is recorded |
| `flow run` | `--end-leftovers` | flag | No | After a hard kill, also end processes that left the session's process group, such as a tmux server |
| `flow view` | `--harness <NAME>` | string | When both or neither harness is installed | `kiro-cli` or `claude`, for runs started from the canvas |
| `flow view` | `--port <N>` | number | No | Listen on this port of `127.0.0.1`, 1 to 65535, for use over `ssh -L` |
| `flow view` | `--end-leftovers` | flag | No | As for `flow run`, for an abandoned run the canvas settles |
| `flow verify` | `--trust <HASH>` | string | No | As for `flow run` |
| `flow trust` | `--yes` | flag | No | Record trust without showing the summary or asking |
| `flow trust` | `--revoke <NAME>` | string | No | Remove the trust record of this recipe |
| `metrics` | `--since <WINDOW>` | string | No | Limit the report to runs within a time window. `metrics` is a stub in this release |


## Configuration file

**Path:** `.konductor/config.yml`, relative to the current working directory. `konductor init`
writes it and `konductor doctor` validates it; edit it by hand.
**Format:** a YAML mapping at the top level, with flat scalar keys. Nested dotted keys are not
supported.

### Schema

| Key | Type | Valid values | Default |
| --- | --- | --- | --- |
| `version` | integer | `1` — any other value is rejected | `1` |
| `severities_source` | string | A path, relative to the CLI's policy directory, to the file defining finding severities | `severity-schema.yml` |
| `tiers_source` | string | A path, relative to the CLI's policy directory, to the file defining change tiers | `scope-table.yml` |
| `tier` | string | The active change tier: `trivial`, `bugfix`, `minor`, `major`, or `full` | `minor` |
| `default_severity` | string | `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, or `INFO` — loaded and validated, but not applied to gate evaluation; a finding with an empty, whitespace-only or unrecognized severity label always ranks `CRITICAL` | `MEDIUM` |
| `fail_on_severity_at_or_above` | string | `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, or `INFO` — the lowest severity treated as blocking | `CRITICAL` |

Unrecognized extra keys are ignored.

### Minimal valid file

```yaml
version: 1
```

Every other field falls through to the user layer and then the CLI defaults.

### Precedence

Three layers, merged **shallow and per-field**. Later layers win per field; a field absent from a
layer falls through.

| Order | Layer | Path | Missing is an error? |
| --- | --- | --- | --- |
| 1 (lowest) | CLI defaults | Compiled into the binary | Never missing |
| 2 | User config | `~/.konductor/config.yml`, resolved from `$HOME` | No |
| 3 (highest) | Project config | `<cwd>/.konductor/config.yml` | No |

### Config error messages

All exit `64`, except under `verify-run`, where an invalid config exits `65` (see [Exit-code contract](#exit-code-contract)).

| Message | Cause |
| --- | --- |
| `config version <n> is not supported by this CLI (expected 1)` | `version` is not `1` |
| `config file <path> is not valid YAML: …` | Syntax error, or a value of the wrong type for its field |
| `config file <path> is not valid YAML: invalid type: sequence, expected struct RawConfig` | The top level is a list rather than key-value pairs |
| `<path> already exists. Re-run with --force to overwrite it.` | `init` on an existing `.konductor/` |

An **empty** `config.yml` is not an error — every field falls through to its default.


## Exit-code contract

| Code | Constant | Meaning |
| --- | --- | --- |
| `0` | — | Success |
| `1` | `EXIT_HALTED` | A command ran correctly and reported failure — `doctor` with one or more `failed`/`stale` checks, or `verify-run` on a blocked phase |
| `2` | `EXIT_CRITICAL_GATE` | Unresolved gating finding: an open finding at or above the effective threshold. Emitted by `verify-run`; a bad invocation never exits `2` |
| `3` | `EXIT_BUDGET_EXCEEDED` | Budget exceeded. Emitted by `verify-run` when a feature's fix cycles go above the cap |
| `6` | `EXIT_SUCCESS_WITH_WARNINGS` | Everything the command was responsible for succeeded, but something peripheral did not — today, `uninstall` when a tracked `--link-bin` symlink could not be removed, or `verify-run` when a run passed with a skipped gate phase |
| `64` | `EXIT_USAGE_ERROR` | Usage error (`EX_USAGE`, BSD `sysexits.h`) — a bad flag, unknown command, missing argument, invalid value, or an invalid config. For `verify-run`, argument problems only (including a `--root` that is not a directory, or a `--max-fix-cycles` value that is not a non-negative integer) |
| `65` | `EXIT_VERIFY_FAILED` | A verification failed — a checksum mismatch on a fetched install source, or an unsupported `~/.konductor/installs` schema version. For `verify-run`, any content failure: an unusable session file (unreadable, not UTF-8, invalid YAML, a rejected tag or key, a symlink, outside `--root`, over 1 MiB) or config, a missing gate fact, an inconsistent session record (including a started or completed phase after an earlier phase still `PENDING`), a recorded `max_fix_cycles` above a pinned `--max-fix-cycles` (reason `CAP_RAISED`), or a run still in progress without `--allow-running` |
| `74` | `EXIT_RECORD` | `flow` only. `flow view` found no page folder, could not unpack the page in the program, would not serve it, or could not use the port. Also a trust record that cannot be kept, or no usable `HOME` |
| `75` | `EXIT_ALREADY_RUNNING` | `flow` only. Another run (or `flow verify`) is active in the workspace |
| `77` | `EXIT_NOT_TRUSTED` | `flow` only. The recipe is not trusted and you said no, there was no terminal, or a `--trust` hash did not match. Also a project root that would be the home folder |

For `flow`, `1` is a run that halted, a `flow verify` that says `failed`, or a `flow stop` for a run
that is not active, and `65` is a recipe with errors. [Workflows](workflows/README.md#exit-codes) has
the `flow` codes on one page.

### Why `64` and not `2`

Most command-line tools use `2` for a usage error. Konductor uses `64` — the BSD `sysexits.h`
`EX_USAGE` value — and reserves the low codes so a malformed invocation can never be confused with a
substantive failure signal. If you script against the CLI, treat `64` as *you typed something wrong*
(for `verify-run`, a bad argument; a bad session file exits `65`) rather than lumping every non-zero code together.

`--help` and `--version` are not usage errors and exit `0`.

### Everything that exits `64`

| Situation | Example |
| --- | --- |
| No command given | `konductor` |
| Unknown subcommand | `konductor instal` |
| Unknown flag | `konductor --bogus` |
| Missing required argument | `konductor install` without `--harness` |
| Invalid enum value | `konductor init --preset enterprise` |
| Malformed config on load | Any command, against a broken `.konductor/config.yml` |
| `init` without `--force` on an existing `.konductor/` | `konductor init` |
| `synth` parse failure | A malformed `agents/*.agent-spec.json` |
| Current directory cannot be resolved (also under `verify-run`) | — |
| `verify-run` with a `--root` that is missing or not a directory | `konductor verify-run --session s.yml --root nope` |
| `verify-run` with a `--max-fix-cycles` that is not digits only (no sign, spaces or decimals) | `konductor verify-run --session s.yml --max-fix-cycles -1` |

### Pinning the fix-cycle budget

`konductor verify-run --session <path> --max-fix-cycles <N>` takes the fix-cycle budget from
the command line instead of the session file.

- A recorded `max_fix_cycles` above `N` exits `65` with reason `CAP_RAISED`, naming both values.
- A recorded value at or below `N` stays the cap, so a stricter recorded cap is still enforced (exit `3` when exceeded).
- An absent `max_fix_cycles` takes `N` instead of the default `2`.
- A malformed `N` exits `64`. A malformed recorded value is still a `65` integrity failure.
- Without the flag nothing changes: the recorded cap is trusted and only an absent key defaults to `2`.

The flag protects checks that CI or an engineer runs with a budget they chose. It does not protect
an agent that writes the session and also runs `verify-run`, because that agent can pass any value.

### Unknown-command suggestions

An unknown subcommand suggests close matches from the real command set:

```bash
konductor instal
```

```text
error: unrecognized subcommand 'instal'

  tip: some similar subcommands exist: 'init', 'uninstall', 'install'

Usage: konductor [OPTIONS] [COMMAND]

For more information, try '--help'.
```

Exit `64`.


## Invocation log

| Property | Value |
| --- | --- |
| Path | `~/.konductor/logs/konductor.log` |
| Directory mode | `0700` — owner only |
| File mode | `0600` — owner read/write only |
| One line per | CLI invocation, including failures |
| Line format | `<ISO-8601 UTC timestamp> argv=[...] exit_code=<n>` |
| Rotation | None. Grows without bound. |
| On write failure | **Fail-open.** The command's own exit code is never affected. |

Example lines:

```text
2026-08-13T20:13:52Z argv=["konductor", "install"] exit_code=0
2026-08-13T20:14:11Z argv=["konductor", "doctor"] exit_code=0
2026-08-13T20:15:02Z argv=["konductor", "doctor"] exit_code=0
2026-08-13T20:16:40Z argv=["konductor", "flow", "run", "review", "--goal", "<hidden>", "--param=<hidden>"] exit_code=0
```

The values of `--goal` and `--param` are logged as `<hidden>`, because they are text you type and
can hold a secret. The flag names stay. Lines written by older versions still hold those values.
To clear them, run `: > ~/.konductor/logs/konductor.log`. A mistyped flag is not hidden, so its
value is logged as typed.

The restrictive permissions are deliberate: argument vectors can contain paths and config keys
you may consider sensitive. Modes are re-pinned on every call, so a pre-existing world-readable
file is tightened on first use.

---

## `synth` output

`konductor synth` parses the source tree and runs every registered transformer.

**What it reads:**

| Directory | Files | Rules |
| --- | --- | --- |
| `agents/` | `*.agent-spec.json` | Aborts on the first parse failure. Duplicate names rejected. |
| `skills/` | `<name>/SKILL.md` | Names validated against `^[a-z0-9]+(-[a-z0-9]+)*$`. Auxiliary files over 1 MiB are rejected before being read. |
| `agent-sops/` | `*.sop.md` | Duplicate names rejected. |

Each collection is sorted alphabetically by name so output is reproducible.

**What it writes:** four directories under `<source>/dist/<harness>/` — `agents/`, `skills/`,
`sops/`, and `context/`. Agent files land at `agents/<agent-name>.json`, one per spec, in
Kiro's own agent-config format.

Each file has this shape:

```text
name, description, prompt, model, tools, allowedTools,
toolsSettings, mcpServers, hooks, resources
```

Field names follow Kiro's agent-config format rather than the source spec's naming.

**Behaviour worth knowing:**

- Output always goes to `<source>/dist/`, **never the process working directory** — so
  `--from <dir>` writes to `<dir>/dist/`.
- `dist/` is gitignored — it is generated output.
- Success prints **nothing** and exits `0`.
- A source tree with no `agents/` directory exits `0` and writes nothing. Silence alone does not
  prove your specs were validated — check that files appeared.
- A parse failure names the file and reason, and exits `64`:

```text
konductor synth: /path/to/agents/broken.agent-spec.json: invalid JSON: key must be a string at line 1 column 3
```

- Skills and SOPs are parsed and validated before anything is written, so a bad skill name or a
  duplicate SOP fails the whole run rather than producing a partial tree.
- On Kiro CLI v2 and v3, synth appends a `## Your skills` block to each agent's `prompt`. It lists
  the agent's declared skills with a rule for when to load one. Skills whose description starts
  "MUST USE for every" (today only `constraints`) are left out, since they claim every task.
- On Claude Code, each agent file ends with a `## Skills you can load` block instead. It lists the
  agent's declared skills that are not in its `clientConfig.claudeCli.skills` preload, to be
  loaded with the `Skill` tool.
- synth prints a `konductor: warning:` line for an agent whose Claude Code preload is over 32 KiB
  or 32 skill names. Past 32 names the warning lists the skills Claude Code would drop. It is a
  warning, so synth still exits `0`.

---

## Repository layout

```text
konductor/
├── agents/                       11 agent specs (*.agent-spec.json)
├── agent-sops/                   19 SOPs (*.sop.md)
├── skills/                       79 skills (<name>/SKILL.md, plus optional helper files)
├── context/                      Loaded at agent startup
│   ├── k-core-rules.md
│   ├── k-direct-work.md
│   ├── k-orchestrator-routing-rules.md
│   ├── k-orchestrator-shared.md
│   └── k-specialist-rules.md
├── cli/                          The Konductor CLI
│   ├── README.md                 CLI-specific docs
│   └── gate-config/              Declarative policy; the CLI embeds config.yml only
│       ├── config.yml            Default configuration
│       ├── severity-schema.yml   Finding severities
│       ├── scope-table.yml       Change tiers
│       └── sop-orchestration.yml Gated SOP list, repository lint input
├── workflow-engine/              The engine `konductor flow` runs recipes with, and the Library recipes
├── workflow-canvas/              The canvas page that `konductor flow view` serves
├── mcp/                          MCP servers the CLI installs alongside the agents
│   ├── lib/                      Shared crates: skill-lookup-core, telemetry-net
│   └── servers/skill-lookup/     Serves skills to Kiro CLI sessions
├── docs/
│   ├── guides/                   Integration guides
│   │   ├── getting-started-claude.md
│   │   ├── slack-integration.md
│   │   └── asana-integration.md
│   └── user-guide/               This guide
├── .github/                      Issue and PR templates
├── AGENTS.md                     Agent-facing project instructions
├── CLAUDE.md                     Claude Code entry point (includes AGENTS.md)
├── CHANGELOG.md
├── CONTRIBUTING.md
├── CODE_OF_CONDUCT.md
├── SECURITY.md
├── LICENSE.txt                   Apache-2.0
├── NOTICE.txt                    third-party attributions, generated from Cargo data
└── README.md
```

The four content directories are the ones to know: **`agents/`**, **`agent-sops/`**, **`skills/`**,
and **`context/`**. Everything Konductor does behaviourally is defined there, and all four are plain
JSON or Markdown you can read and change — see
[Contributing and customizing](appendix/contributing.md).

### Paths created at run time

| Path | Created by | Gitignored? |
| --- | --- | --- |
| `.konductor/config.yml` | `konductor init` | No |
| `dist/` | `konductor synth` | **Yes** |
| `~/.konductor/logs/konductor.log` | Every CLI invocation | Outside the repo |
| `~/.konductor/config.yml` | You, by hand | Outside the repo |
| `.konductor/handoff/<name>.md` | The `k-context-gathering` and `k-comprehensive-search` SOPs, and subagents under the `delegation-protocol` handoff pattern | By `.konductor/.gitignore` when `konductor init` created it; otherwise by the `.konductor/handoff/.gitignore` the writer creates first |
| `.agents/scratchpad/critique-NNN.md` | The `k-pre-cr-critique` SOP | No |
| `.kiro/specs/<feature>/` | The `kiro-spec-workflow` SOP | No |
| `.konductor/workflows/<name>.yml` | You, or the canvas (a new recipe or a Library copy) | No |
| `.konductor/runs/<run-id>/` | `konductor flow run`, and runs started from the canvas | **Yes**, by the `runs/` line the run adds to `.konductor/.gitignore` |
| `~/.konductor/workflows/<name>.yml` | You, by hand | Outside the repo |
| `~/.konductor/trust.json` | `konductor flow trust`, and an approval at a trust question | Outside the repo |


## Agent roster

All 11, with the model each declares and the SOPs it makes available. For write and shell access
per runtime, delegation targets, and the full per-agent breakdown, see the
[Agents reference](agents.md).

| Agent | Model | SOPs declared | Skills | Preloaded on Claude Code | MCP registry |
| --- | --- | --- | --- | --- | --- |
| `konductor` | `claude-sonnet-5.5` | `kiro-spec-workflow`, `k-delegate`, `k-plan`, `k-context-gathering`, `k-verify`, `k-light-ui-testing`, `k-comprehensive-search`, `k-full-sdlc`, `k-e2e-test-generation`, `k-adversarial-pull-request-review`, `about-konductor` | 71 | 2 | `aws-mcp` |
| `konductor-mux-orchestrator` | `claude-sonnet-5.5` | `kiro-spec-workflow`, `k-plan`, `k-context-gathering`, `k-verify`, `k-comprehensive-search`, `k-full-sdlc`, `k-e2e-test-generation`, `k-light-ui-testing`, `k-adversarial-pull-request-review`, `about-konductor` | 11 | 1 | none |
| `konductor-cmux-orchestrator` | `claude-sonnet-5.5` | `kiro-spec-workflow`, `k-plan`, `k-context-gathering`, `k-verify`, `k-comprehensive-search`, `k-full-sdlc`, `k-e2e-test-generation`, `k-light-ui-testing`, `k-adversarial-pull-request-review`, `about-konductor` | 11 | 1 | none |
| `k-architect` | `claude-sonnet-5.5` | `k-design-doc-creation`, `k-existing-design-review`, `k-principal-engineer-design-review` | 37 | 2 | `aws-mcp` |
| `k-developer` | `claude-sonnet-5.5` | `k-code-cleanup`, `k-pre-cr-critique`, `k-codebase-analysis`, `k-code-review-workflow` | 27 | 4 | `aws-mcp` |
| `k-quality-assurance` | `claude-sonnet-5.5` | `k-test-coverage-review` | 13 | 2 | none |
| `k-product-manager` | `claude-sonnet-5.5` | none | 16 | 1 | none |
| `k-tpm` | `claude-sonnet-5.5` | none | 14 | 1 | none |
| `k-researcher` | `claude-sonnet-5.5` | none | 9 | 2 | none |
| `k-browser` | `claude-sonnet-5.5` | none | 5 | 4 | `playwright-mcp` |
| `k-media-analyzer` | `claude-sonnet-5.5` | none | 2 | 1 | none |

Every agent runs `claude-sonnet-5.5`, the Kiro CLI form of the ID. On Claude Code, `konductor synth`
writes it as `claude-sonnet-5-5`. The SOP column is each spec's
`dependencies.agentSops.agentSopNames`; the skill count is
`dependencies.skills.skillNames`, the skills its own agent file lists as loadable. Only Kiro CLI
holds an agent to that list; a Claude Code install puts every skill under `.claude/skills/`, where
any of them stays reachable. The preload column is
`clientConfig.claudeCli.skills`, the 1 to 4 skills Claude Code injects when the agent runs as a
subagent; everything else loads on demand through the `Skill` tool. A top-level Claude Code
agent, and every agent on Kiro CLI, loads skills on demand. `konductor` additionally preloads
`claude-teams-behavior`, which is not in its `skillNames`. Every skill is catalogued in the
[Skills catalog](skills.md).

Every agent declares `context/k-core-rules.md`. The eight `k-*` specialists also declare
`context/k-specialist-rules.md`, which holds the specialist handoff rules. The three orchestrators also declare
`context/k-orchestrator-shared.md`. Only the mux and cmux orchestrators also declare
`context/k-orchestrator-routing-rules.md`; `konductor` declares `context/k-direct-work.md`.

### MCP registry entries

| Entry | Declared by | Definition |
| --- | --- | --- |
| `aws-mcp` | `konductor`, `k-architect`, `k-developer` | `command: uvx`, args `mcp-proxy-for-aws-cli==2.0.0`, `https://aws-mcp.us-east-1.api.aws/mcp`, `--metadata`, `AWS_REGION=us-east-1`, `--skip-auth` |
| `playwright-mcp` | `k-browser` | args `-y`, `@playwright/mcp@latest` |

`konductor synth --claude-bundled-mcp-servers aws-mcp` (what `make synth` and the release build
run) writes the `aws-mcp` entry into the Claude Code and Kiro CLI agent files, so `konductor`,
`k-architect` and `k-developer` launch it themselves. `k-architect` and `k-developer` request the
eight known `aws-mcp` tools by name (`mcp__aws-mcp__<tool>` in Claude Code, `@aws-mcp/<tool>` in
Kiro CLI). `konductor` requests only five read-only `aws-mcp` tools: `aws___retrieve_skill`,
`aws___search_documentation`, `aws___read_documentation`, `aws___list_regions` and
`aws___get_regional_availability`.
`playwright-mcp` is not bundled: `k-browser` requests its tools (`mcp__playwright-mcp__*` in Claude
Code, `@playwright-mcp` in Kiro CLI) and you configure the server yourself.

---

## SOP roster

All 19, with owning agent and required parameters. Detail and flowcharts:
[SOP workflows](sop-workflows/README.md). End-to-end walkthroughs: [Use cases](use-cases/README.md).

| SOP | Owner(s) | Required parameters |
| --- | --- | --- |
| `k-plan` | orchestrators | `objective` |
| `k-context-gathering` | orchestrators | `target` |
| `k-verify` | orchestrators | none (`source_dir` defaults to the current directory) |
| `k-delegate` | `konductor` | `task_description`, `target_agent` |
| `kiro-spec-workflow` | orchestrators | `feature_name`, `feature_scope_path`, `user_stories_path`, `design_artifacts_path` (a bugfix spec: `feature_name`, `bug_report_path`) |
| `k-design-doc-creation` | `k-architect` | `topic` |
| `k-existing-design-review` | `k-architect` | `design_dir` |
| `k-adversarial-pull-request-review` | orchestrators (`k-architect` is the checker) | `diff_input` or `pr_url` |
| `k-code-review-workflow` | `k-developer` | none (`source_dir` defaults to the current directory) |
| `k-code-cleanup` | `k-developer` | `source_dir` |
| `k-pre-cr-critique` | `k-developer` | none — all parameters have defaults |
| `k-codebase-analysis` | `k-developer` | none — all parameters have defaults |
| `k-test-coverage-review` | `k-quality-assurance` | `source_dir`, `test_dir` |
| `k-principal-engineer-design-review` | `k-architect` | `doc_input` |
| `k-e2e-test-generation` | orchestrators | `url`, `output_mode` (+ `project_mode`/`project_dir` for the spec modes) |
| `k-light-ui-testing` | orchestrators | `url`, `features` |
| `k-full-sdlc` | orchestrators | `project_description` |
| `k-comprehensive-search` | orchestrators | `search_target` |
| `about-konductor` | orchestrators | none — `question` is optional |

---


---

[← Back to guide index](README.md) · [Next: Troubleshooting →](troubleshooting.md)
