<!-- SPDX-License-Identifier: Apache-2.0 -->

# Appendix: contributing and customizing

[← Back to guide index](../README.md)

This appendix is for working **on** Konductor rather than with it: building the CLI from source,
changing how the agents behave, and contributing those changes back. Nothing here is needed to use
Konductor — if you just want the agents working, see [Quick Start](../quick-start.md).

---

## Contents

- [Customizing agent behaviour](#customizing-agent-behaviour)
- [Building the CLI from source](#building-the-cli-from-source)
- [Regenerating runtime files with `synth`](#regenerating-runtime-files-with-synth)
- [Validating your changes](#validating-your-changes)
- [Working on workflows](#working-on-workflows)
- [Contributing changes back](#contributing-changes-back)

---

## Customizing agent behaviour

Everything Konductor does is plain JSON and Markdown in the repository. There is no compiled
behaviour, no database, no hidden state — so you can read exactly what an agent will do, and change
it.

Eight files control eight different things. Pick the smallest one that achieves what you want.

| Change | Edit | Effect |
| --- | --- | --- |
| Rules every agent must follow | `context/k-core-rules.md` | NEVER DO rules, writing habits, and engineering practices, loaded at session start for every agent |
| What a `k-*` specialist does at a handoff | `context/k-specialist-rules.md` | Specialist handoff rules, loaded at session start for the eight `k-*` specialists |
| Which specialist handles which kind of request | `context/k-orchestrator-routing-rules.md` | Routing, loaded at session start for the mux and cmux orchestrators |
| What every orchestrator does with handoffs, splits, denials and briefs | `context/k-orchestrator-shared.md` | Shared orchestrator rules, loaded at session start for `konductor` and the mux and cmux orchestrators |
| What `konductor` does itself and when it hands off | `context/k-direct-work.md` | Direct work, phase reviews, and handoffs, loaded at session start for `konductor` |
| The steps of one workflow | `agent-sops/<name>.sop.md` | That SOP's steps, constraints, and quality gates |
| How an agent reasons about one topic | `skills/<name>/SKILL.md` | Guidance that agent loads on demand |
| An agent's prompt, model, tools, or dependencies | `agents/<name>.agent-spec.json` | That agent, in both runtimes |

For an agent with both `kiroCli` and `claudeCli` config, write `config.model` as a Kiro CLI model ID
in its dotted form (`claude-sonnet-5.5`), or `auto`. `konductor synth` converts it for Claude Code
(`claude-sonnet-5-5`, or `inherit` for `auto`) and fails on anything else. A Claude-only agent can
also use Claude Code's own IDs and aliases, such as `claude-opus-4-1` or `sonnet`.

### Routing lives in two places

The routing rules file says so itself: `skills/delegation-protocol/SKILL.md` is the **authoritative**
source for routing, and the context file's table is a quick-reference summary. When they conflict,
the skill wins.

**Update both.** Changing only the context file leaves the authoritative source contradicting it.

### Adding a skill to an agent

Name the skill in the agent's dependency list, which `konductor synth` reads for either harness.
Both runtimes then load it on demand:

```json
{
  "dependencies": {
    "skills": {
      "skillNames": ["my-new-skill"]
    }
  }
}
```

On Claude Code the agent loads it through the `Skill` tool. If the spec sets
`clientConfig.claudeCli.tools`, that list must include `Skill`, and `konductor synth` warns when it
does not. Omitting the key grants every tool, `Skill` included.

Add it to `clientConfig.claudeCli.skills` as well only if a Claude Code subagent needs it in
context before its first turn. Claude Code injects every skill in that list into each spawned
subagent, so `konductor synth` warns when an agent's list passes 32 KiB or 32 names. Claude Code
silently drops the names past 32, and the warning lists them.

`skillNames` is the set of skills the agent's own file lists as loadable. Kiro CLI holds the agent
to that list, through the name filter it passes the bundled `skill-lookup` server. A Claude Code
install copies every skill into `.claude/skills/` with no per-agent filter, so there any installed
skill stays reachable through the `Skill` tool.
`claudeCli.skills` is the Claude Code preload, so it is normally a subset of `skillNames`. The one
exception is a skill that applies only on Claude Code and says so in its description, with the
words "Claude Code only" or "only in Claude Code". It goes in `claudeCli.skills` alone and is not
declared for Kiro CLI. Today that is `claude-teams-behavior` on `konductor`.

There is no per-skill entry under `clientConfig.kiroCli.resources`. Kiro CLI reaches installed
skills through the bundled `skill-lookup` MCP server, not through its own `.kiro/skills/` scan —
see [Runtime differences that matter](../agents.md#runtime-differences-that-matter). The one
`skill://` resource each spec does carry is the `ws-*` glob for workspace skills.

Append to the existing arrays rather than replacing them. A skill directory that exists under
`skills/` but is declared by no agent cannot be loaded by anything — see
[Skills catalog → coverage](../skills.md#coverage) for the check that catches this.

### Writing a new skill

Create `skills/<kebab-case-name>/SKILL.md` with YAML frontmatter:

```yaml
---
name: my-new-skill
description: One line. This is what loads at session start, so it decides whether the agent reaches for the skill at all.
version: 1.0.0
tags: [skill, domain]
---
```

The `description` is load-bearing: only the name and description are in the agent's memory at session
start, so a vague description means the skill never gets loaded. Name it for the trigger, not the
implementation.

Skills may ship helper files alongside `SKILL.md` — scripts, evaluation fixtures, templates.

### Writing a new SOP

Create `agent-sops/<name>.sop.md` following the shape every existing SOP uses:

```text
# Title

## Overview          what it does, when to use it
## Parameters        required and optional, with defaults
## Steps
### 1. Step name
     description
     **Constraints:**      MUST / MUST NOT / SHOULD rules
     **Expected Output:**  what this step produces
## Quality Gate      (optional) the conditions for done
## Troubleshooting   (optional)
```

List the SOP in `cli/gate-config/sop-orchestration.yml`. A gated SOP, one that stops between steps
for an approval, a threshold check or a loop exit, is a map with `gates` and `basis`. Any other SOP
goes under `not_gated` as `name: reason`, one line of text. A gated SOP also needs the marker
paragraph and the gate note between the title and `## Overview`:

```text
# Title

Orchestration: strict (phase-gated SOP)
Strict means: stop at each recorded gate, record the gate facts, and do not proceed past an unmet gate unless the engineer overrides it, or the SOP's own round-cap rule says to proceed; record which.

Recorded gates are the stops this SOP names; where the run keeps a session file, record their gate facts there.

## Overview
```

A gated `basis` cites at least one step by its heading text in backticks, without the step or phase
number, so it survives renumbering. Run `make sop-orchestration-check`; it fails on an unlisted SOP, a
missing or misplaced marker or gate note, a basis that cites no heading (`uncited-basis`), or a cited
heading that no longer exists. The check needs PyYAML and exits 3 without it. Run it again whenever
you edit or renumber the steps of a listed SOP, and update `basis` if a gate moved.

Use RFC 2119 wording deliberately — `MUST`, `MUST NOT`, `SHOULD`, `MAY`. It is how an agent tells a
hard rule from a preference, and it is why the existing SOPs behave consistently.

Then declare the SOP on whichever agents should be able to run it, in
`dependencies.agentSops.agentSopNames`. **A SOP is only available in a session with an agent that
declares it** — this is the single most common reason a new SOP appears to do nothing.

Check the delegation constraint too: if your SOP tells an agent to hand work to another agent, make
sure the owning agent is actually allowed to reach it. See
[Who can delegate to whom](../agents.md#who-can-delegate-to-whom).

---

## Building the CLI from source

You only need this to change the CLI itself. To use it, download a build — see
[Quick Start](../quick-start.md).

### Prerequisites

| Requirement | Check |
| --- | --- |
| Rust toolchain | `cargo --version` |
| Git | `git --version` |

Install Rust from [rust-lang.org/tools/install](https://www.rust-lang.org/tools/install) if `cargo`
is missing, then reopen your terminal.

### Build

```bash
git clone https://github.com/aws-solutions/konductor.git
```

The CLI crate lives at `cli/konductor-rs/` inside the repository:

```bash
cd konductor/cli/konductor-rs
```

```bash
cargo build --release
```

```text
    Finished `release` profile [optimized] target(s) in 6.44s
```

Anything ending in `Finished` succeeded.

### Run your build

```bash
./target/release/konductor --version
```

```text
konductor 1.0.0
```

To put it on your `PATH` for the current terminal session:

```bash
export PATH="$PWD/target/release:$PATH"
```

Or install it permanently to `~/.cargo/bin`:

```bash
cargo install --path .
```

If you also have a downloaded release build on your `PATH`, the two now collide under the same name
and whichever comes first wins. Keep one, and use `which konductor` when behaviour surprises you.

### Run the tests

```bash
cargo test
```

```text
test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
```

### Checks before you open a pull request

```bash
TOOLCHAIN=1.100.0  # RUST_LINT_TOOLCHAIN in .github/workflows/validate-pr.yml
rustup toolchain install "$TOOLCHAIN" --profile minimal -c clippy -c rustfmt
make lint CARGO="cargo +$TOOLCHAIN"
```

This runs `cargo clippy -- -D warnings` and `cargo fmt --check` on the `cli`, `mcp` and `shared`
crates with the Rust version PR CI lints on. Clippy treats every warning as an error, so a clean
run is required rather than advisory.

---

## Regenerating runtime files with `synth`

`konductor synth` parses the source tree and writes runtime configuration from it. It is the command
you run after editing agents, skills, or SOPs.

```bash
konductor synth
```

Success prints nothing and exits `0`.

```bash
ls dist/kiro-cli-v2/agents
```

```text
k-architect.json
k-browser.json
konductor-cmux-orchestrator.json
k-developer.json
k-media-analyzer.json
konductor-mux-orchestrator.json
konductor.json
k-product-manager.json
k-quality-assurance.json
k-researcher.json
k-tpm.json
```

One file per agent spec. `dist/` is gitignored — it is generated output, never committed.

To synthesize a tree other than the current directory:

```bash
konductor synth --from /path/to/konductor
```

Output goes to `/path/to/konductor/dist/`, never your working directory.

### What `synth` reads

| Directory | Files | Rules |
| --- | --- | --- |
| `agents/` | `*.agent-spec.json` | Aborts on the first parse failure. Duplicate names rejected. |
| `skills/` | `<name>/SKILL.md` | Names must match `^[a-z0-9]+(-[a-z0-9]+)*$`. Files over 1 MiB rejected. |
| `agent-sops/` | `*.sop.md` | Duplicate names rejected. |

Each collection is sorted by name, so output is reproducible.

---

## Validating your changes

### `synth` is your fastest validator

It parses every agent spec, skill, and SOP and reports the first problem with a file and a reason:

```bash
konductor synth
```

```text
konductor synth: agents/k-developer.agent-spec.json: invalid JSON: key must be a string at line 1 column 3
```

Exit code `64`. Fix the named file and re-run.

**Silence alone does not prove your specs were checked** — a tree with no `agents/` directory exits
`0` and writes nothing. Confirm files appeared:

```bash
ls dist/kiro-cli-v2/agents/[a-z]*.json | wc -l
```

```text
      11
```

### Check skill coverage

Every skill directory should be declared by at least one agent, or nothing can load it:

```bash
ls skills | wc -l
```

```text
      79
```

Compare that against the union of every spec's declared skills. A mismatch means a skill exists that
no agent can reach — which matters most when a SOP instructs an agent to use it.

### Test your change end to end

Editing an agent, skill, or SOP has no effect on a running session — all three are read at session
start. Start a **new** session, then exercise the path you changed. For a SOP, ask the owning agent
for it by name and check the steps match what you wrote.

---

## Working on workflows

The workflow engine and the canvas page each have a developer guide:

- [workflow-engine/README.md](https://github.com/aws-solutions/konductor/blob/main/workflow-engine/README.md): the engine that `konductor flow` runs recipes with, and the Library recipes
- [workflow-canvas/README.md](https://github.com/aws-solutions/konductor/blob/main/workflow-canvas/README.md): the canvas page, its API, and how to build and test it

To use recipes rather than change them, see [Workflows](../workflows/README.md).

---

## Contributing changes back

See [CONTRIBUTING.md](../../../CONTRIBUTING.md) for the full process. In short:

1. Work against the latest source on the main branch.
2. Check existing and recently merged pull requests first.
3. Open an issue to discuss anything significant before writing it.
4. Fork, make a focused change, ensure local tests pass, commit with clear messages, and send a pull
   request.
5. Watch for automated CI failures and stay in the conversation.

### Conventions this repository expects

| Convention | Detail |
| --- | --- |
| Agent specs | JSON, 2-space indent. Append to arrays rather than reformatting the file. |
| Skills | Markdown with YAML frontmatter (`name`, `description` at minimum) |
| Agent names | `k-` prefix for specialists; `konductor` for the orchestrator |
| Skill names | Unprefixed unless avoiding a known collision |
| License headers | SPDX identifier as the first line — or line 2 for scripts needing a shebang |
| Portability | No organisation-specific references, internal tooling, or private domains |
| Usage errors | Exit `64`. Never exit `2` for a bad invocation. |
| Command surface changes | Keep `cli/README.md`'s command list in sync |

[CODE_OF_CONDUCT.md](../../../CODE_OF_CONDUCT.md) covers community standards.
[SECURITY.md](../../../SECURITY.md) covers reporting a vulnerability — do not open a public issue for
a security problem.

---

## Related

- [Agents reference](../agents.md) — every agent's model, tools, access, and delegation targets
- [Skills catalog](../skills.md) — all 79 skills and which agents declare each
- [SOP workflows](../sop-workflows/README.md) — the 19 procedures and their structure
- [CLI reference](../reference.md) — the full command, flag, config, and exit-code contract

---

[← Back to guide index](../README.md)
