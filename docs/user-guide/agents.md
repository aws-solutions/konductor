<!-- SPDX-License-Identifier: Apache-2.0 -->

# Agents reference

[← Back to guide index](README.md)

All **11 agents** the package ships: what each one does, what it can access, which SOPs it can
run, and who it is allowed to delegate to.

Everything on this page was read out of `agents/*.agent-spec.json`: the tool lists, the
`allowedTools` arrays, the orchestrators' `subagent` target lists, the declared skills and SOPs,
and the MCP registry entries.

---

## Contents

- [At a glance](#at-a-glance)
- [What each agent can do to your machine](#what-each-agent-can-do-to-your-machine)
- [Who can delegate to whom](#who-can-delegate-to-whom)
- [The three orchestrators](#the-three-orchestrators)
- [The eight specialists](#the-eight-specialists)
- [Runtime differences that matter](#runtime-differences-that-matter)

---

## At a glance

| Agent | Role | Model | Skills | Preloaded on Claude Code | SOPs | MCP |
| --- | --- | --- | --- | --- | --- | --- |
| `konductor` | Works solo or with a team. Does the work, reviews at each phase gate. | `claude-sonnet-5.5` | 71 | 2 | 11 | `aws-mcp` |
| `konductor-mux-orchestrator` | Coordinator. Delegates every change, dispatching into tmux/zellij panes. | `claude-sonnet-5.5` | 11 | 1 | 10 | none |
| `konductor-cmux-orchestrator` | Coordinator. Delegates every change, dispatching into cmux surfaces. | `claude-sonnet-5.5` | 11 | 1 | 10 | none |
| `k-product-manager` | Requirements, user stories, decision research. | `claude-sonnet-5.5` | 16 | 1 | 0 | none |
| `k-architect` | System designs, APIs, data models, threat models. | `claude-sonnet-5.5` | **37** | 2 | 3 | `aws-mcp` |
| `k-developer` | Implementation, code review, git, builds. | `claude-sonnet-5.5` | 27 | 4 | 4 | `aws-mcp` |
| `k-quality-assurance` | Test coverage, E2E strategy, security tests. | `claude-sonnet-5.5` | 13 | 2 | 1 | none |
| `k-tpm` | Program plans, status, risk, estimation. | `claude-sonnet-5.5` | 14 | 1 | 0 | none |
| `k-researcher` | External documentation and web research. | `claude-sonnet-5.5` | 9 | 2 | 0 | none |
| `k-browser` | Browser automation via Playwright. | `claude-sonnet-5.5` | 5 | 4 | 0 | `playwright-mcp` |
| `k-media-analyzer` | Interprets PDFs, images, diagrams. | `claude-sonnet-5.5` | 2 | 1 | 0 | none |

A few things stand out and are worth knowing before you pick an agent:

- **Every agent runs the same model**: `claude-sonnet-5.5` on Kiro CLI, `claude-sonnet-5-5` on
  Claude Code. Agents differ by what they carry, not by what powers them.
- **`konductor` declares 71 of the 79 skills; of the specialists, `k-architect` carries the most**
  — **37**, close to half. Design work routed to another specialist comes back thinner.
- **Skills is what an agent declares; Preloaded is what Claude Code injects up front.**
  When an agent runs as a Claude Code subagent, Claude Code puts the full text of its
  preloaded skills into its context before the first turn. Every other declared skill loads
  on demand through the `Skill` tool. Kiro CLI, and a top-level Claude Code agent, load every
  skill on demand.
- **`konductor` declares 71 skills and preloads 2 on Claude Code** (`constraints`,
  `claude-teams-behavior`). `claude-teams-behavior` is only in the spec's `clientConfig.claudeCli`
  block, so Kiro CLI never sees it.
- **Five agents declare zero SOPs**: `k-product-manager`, `k-tpm`, `k-researcher`,
  `k-browser`, and `k-media-analyzer`. They are skill-driven — you ask for an outcome and
  they apply the relevant skills, rather than following a scripted procedure.

Every agent declares the `context/k-core-rules.md` context file, the eight `k-*` specialists also
declare `context/k-specialist-rules.md` (the specialist handoff rules), and the three orchestrators also
declare `context/k-orchestrator-shared.md`. The mux and cmux orchestrators
also declare `context/k-orchestrator-routing-rules.md`, which is what makes them behave as
dispatchers; `konductor` declares `context/k-direct-work.md` and does the work itself in the default `auto` mode. In `coordinator` mode it hands every change to a specialist, like the mux and cmux orchestrators.

---

## What each agent can do to your machine

This is the table to check before you let an agent loose on a repository. "Write" means the
agent can create or modify files; "Shell" means it can run commands.

Read the two runtimes differently, because they draw the line in different places:

- **Kiro CLI** has two lists. `tools` is what the agent is *allowed to use* — reaching for
  anything in it prompts you for permission. `allowedTools` is the subset that is
  **pre-approved**, so it runs with no prompt. Every agent in the package declares `@builtin`
  in `tools`, and `@builtin` includes `fs_write` and `shell`. So **no agent is incapable of
  writing or running commands in Kiro CLI** — the difference between agents is whether it
  happens silently or stops to ask you.
- **Claude Code** has one list. `clientConfig.claudeCli.tools` is the ceiling: a tool that is
  not in it cannot be used at all. Whether a granted tool prompts is then decided by *your*
  `~/.claude/settings.json`, which sorts tool calls into `allow`, `ask`, and `deny`. That file
  is yours, not the package's, so the same agent can be silent on one machine and
  ask-before-everything on another.

| Agent | Kiro CLI: write | Kiro CLI: shell | Claude Code: write | Claude Code: shell |
| --- | --- | --- | --- | --- |
| `konductor` | asks | asks | **granted** | **granted** |
| `konductor-mux-orchestrator` | asks | **pre-approved** | **granted** | **granted** |
| `konductor-cmux-orchestrator` | asks | **pre-approved** | **granted** | **granted** |
| `k-product-manager` | **pre-approved** | asks | **granted** | **granted** |
| `k-architect` | **pre-approved** | **pre-approved** | **granted** | **granted** |
| `k-developer` | **pre-approved** | **pre-approved** | **granted** | **granted** |
| `k-quality-assurance` | **pre-approved** | **pre-approved** | **granted** | **granted** |
| `k-tpm` | **pre-approved** | asks | **granted** | **granted** |
| `k-researcher` | asks | asks | not granted | not granted |
| `k-browser` | asks | asks | **granted** | **granted** |
| `k-media-analyzer` | asks | asks | **granted** | **granted** |

Read as: "asks" means the capability is in `clientConfig.kiroCli.tools` via `@builtin` but not
in `allowedTools`, so Kiro CLI prompts you each time. "pre-approved" means `allowedTools`
names `fs_write` or `shell`. Claude Code values come from `clientConfig.claudeCli.tools`
(`Write`/`Edit`, `Bash`) — the ceiling, not the prompting behaviour.

These rows describe agents started by `konductor`. `konductor-mux-orchestrator` and
`konductor-cmux-orchestrator` start each specialist in its own pane. On Kiro CLI it runs with
`--trust-all-tools`, so every granted tool runs without asking, MCP tools included. On Claude Code,
`KONDUCTOR_DISPATCH_PERMISSION_MODE` (or the plugin's `dispatch_permission_mode` option) decides:
`interactive`, the default, asks you in the pane; `headless` runs with `-p`, accepts file edits and
denies any other call that would prompt unless your `permissions.allow` allows it; and the opt-in
`bypass` runs with `--dangerously-skip-permissions`, for isolated environments only. In `headless`
and `bypass`, deny rules in your `settings.json` still block, and an ask rule denies the call,
because the child runs with `-p` and can't prompt. An `interactive` Claude Code child completes when
it writes its `.done` file (`$KONDUCTOR_DONE_FILE`), but its session stays open until you type
`/exit` in its pane. A mistyped `dispatch_permission_mode` value makes the dispatch stop with an
error rather than fall back to `interactive`.

`konductor install --harness claude` sets an ask rule for each AWS MCP tool that acts on AWS
(`aws___run_script`, `aws___get_presigned_url` and `aws___get_tasks`) in the settings file it
installs into. An `interactive` pane that file applies to asks you before each call, and a `headless`
or `bypass` pane cannot call them: every pane for the default `$HOME` install, and only panes running
in the target project for a `--target` install. These rules apply to every Claude Code session using
that settings file, not only Konductor's agents, because Claude Code has no per-agent permission
settings. No ask rule is written for a Claude Code plugin install (add them yourself, see
[Install from the Claude plugin marketplace](tasks/install-claude-plugin-marketplace.md)), when the
settings file cannot be written (install still succeeds and ends by printing the rules to add by
hand), or for a tool one of your own `deny` rules covers or one of your `allow` entries names
exactly (a broad allow such as `mcp__aws-mcp__*` does not count). Calls to these tools need a person
to approve them; run that work from `konductor` or an `interactive` pane. Add deny rules for anything
a dispatched agent must never do.

Three observations that are not obvious and do affect what you should trust:

1. **No orchestrator is locked down in Claude Code, and none is incapable in Kiro CLI
   either.** All three declare `Write` and `Bash` in `clientConfig.claudeCli.tools`. In Kiro
   CLI `konductor` pre-approves only reads (`fs_read` and read-only `aws-mcp` lookups), and the
   two multiplexer variants
   pre-approve shell — which is a *prompting* difference, not a capability one. If you are
   relying on "the mux or cmux orchestrator only delegates, it never touches my repository",
   what actually holds that line is the routing rule in
   [`context/k-orchestrator-routing-rules.md`](#the-three-orchestrators) plus your own answer
   to the prompt, not the tool configuration. `konductor` is outside that line by design: it
   writes in its own session.
2. **`k-browser` and `k-media-analyzer` pre-approve reads only in Kiro CLI, and are granted
   write and shell outright in Claude Code.** If you expect a media analyser to be incapable
   of editing your repository, that expectation does not hold in either runtime — in Kiro CLI
   it will ask first, and in Claude Code it depends on your `settings.json`.
3. **`k-product-manager` and `k-tpm` pre-approve writes but not shell in Kiro CLI**, and are
   granted both in Claude Code.

The pattern behind 1–3: **Kiro CLI pre-approves narrowly and Claude Code grants broadly.**
Every agent except `k-researcher` is granted write and shell in Claude Code, whatever its
Kiro CLI configuration says.

`k-researcher` is the only agent — specialist or orchestrator — with no write or shell tool in
Claude Code at all, which makes it the safe default for exploratory work there. In Kiro CLI it
pre-approves `fs_read` alone, so anything beyond reading stops to ask you.

> **Delegation does not narrow permissions in Claude Code.** A subagent runs inside its
> parent's permission context, so the parent has to hold a tool for the subagent to use it —
> and a `deny` you set on the parent covers everything it dispatches.

---

## Who can delegate to whom

Only the orchestrators delegate. A specialist (any agent other than the three orchestrators)
never spawns another agent:
it does its own part and returns to its caller, with a handoff note naming the next role or a
proposed parallel split. The orchestrator routes that note.

This is enforced in config, not just in the prompt:

- Kiro CLI: no specialist spec grants the `subagent` tool, and its `toolsSettings.subagent`
  names no agent. For Kiro CLI v3, synth also writes
  `excludedTools: ["invoke_sub_agent", "run_workflow"]` into every specialist, because
  `@builtin` carries `run_workflow`, which can start any agent. This was
  tested with kiro-cli 2.35.0; an older client that rejects unknown agent-file fields
  may fail to load the specialists. After an upgrade, open a specialist and run `/tools` to
  confirm no new spawn-capable built-in appears.
- Claude Code: synth drops `Agent(...)`, `Task` and `Workflow` from every specialist's `tools`
  list and denies them with `disallowedTools` as well, so a specialist with no `tools` list is
  still blocked.
- Kiro CLI v2 ignores `excludedTools`, and its `@builtin` includes the `subagent` tool. Synth
  therefore replaces `@builtin` with the v2 built-in tools listed one by one, without
  `subagent`, and drops `toolsSettings.subagent`, for every agent except `konductor`: the
  specialists and the two multiplexer orchestrators, which dispatch through shell panes, get the
  same explicit list, so only `konductor` holds `subagent` on Kiro CLI v2. A `*` entry gets the
  same list plus `@<server>` for each of the spec's MCP servers. The list matches kiro-cli
  2.36.0 and the v2 engine in kiro-cli 3.0.0, which shows `fs_read`, `fs_write` and
  `execute_bash` as `read`, `write` and `shell`; kiro-cli 3.1.0 still defaults to the v2 engine
  and was not re-probed. Older v2 clients were not checked. An unknown tool name does not stop
  an agent from loading, and `kiro-cli agent validate` checks the file's schema, not tool names,
  so to confirm the set on your client start `kiro-cli chat --agent-engine v2 --agent <name>`
  and run `/tools`; the 13 built-ins should be listed and `subagent` should not. Setting
  `toolsSettings.subagent.availableAgents` is not an alternative: a list that matches no agent
  still exposes the tool.

The block covers the runtime's agent-spawning tools only, not shell. A specialist with shell
access could still start a new agent session by running `kiro-cli` or `claude` from the shell.
`k-architect`, `k-developer` and `k-quality-assurance` have shell pre-approved in Kiro CLI, and
every specialist except `k-researcher` is granted `Bash` in Claude Code.

The edges below are the orchestrator's tool grants. Specialists hold none in any runtime.
A specialist does its own part, then returns a handoff note or a proposed parallel
split to its caller.

```mermaid
%%{init:{'theme':'base','themeVariables':{'fontSize':'14px','primaryColor':'#eef2f7','primaryTextColor':'#0f172a','primaryBorderColor':'#40556e','lineColor':'#7a8899','textColor':'#0f172a','edgeLabelBackground':'#ffffff','clusterBkg':'#fafbfc','clusterBorder':'#c9d2dc'}}}%%
flowchart LR
    Orch["konductor<br/><i>the 8 specialists</i>"]:::focus
    Arch["k-architect"]
    Dev["k-developer"]
    QA["k-quality-assurance"]
    TPM["k-tpm"]
    Res["k-researcher"]
    PM["k-product-manager"]
    Br["k-browser"]
    MA["k-media-analyzer"]
    Mux["konductor-mux-orchestrator<br/>konductor-cmux-orchestrator<br/><i>dispatch via shell, not subagent</i>"]:::muted

    Orch --> Arch & Dev & QA & TPM & Res & PM & Br & MA

    classDef focus fill:#dbe7f5,stroke:#2a5d8f,stroke-width:2px,color:#0f172a;
    classDef muted fill:#f4f4f5,stroke:#8a8a8a,stroke-width:1.2px,color:#0f172a,stroke-dasharray:4 3;
```

| Agent | Kiro CLI can spawn | Claude Code can spawn |
| --- | --- | --- |
| `konductor` | the 8 specialists (an explicit allowlist, not "anything") | the same 8, via `Agent(...)`, plus `SendMessage` |
| `konductor-mux-orchestrator` | no `subagent` tool (on v2, the same explicit built-in list as a specialist); dispatches via shell scripts | dispatches via shell |
| `konductor-cmux-orchestrator` | no `subagent` tool (on v2, the same explicit built-in list as a specialist); dispatches via shell scripts | dispatches via shell |
| every `k-*` specialist | **nothing** | **nothing** |

Run directly with no orchestrator, the caller is you and the note or split comes back to you.
The adversarial review is the exception: only the orchestrators declare
`k-adversarial-pull-request-review`, which spawns four `k-developer` passes and then a fresh
`k-architect` checker, so run it through `konductor`.

### Why this matters: a real consequence

`k-code-review-workflow` step 6 is an adversarial pass. That SOP is declared only by
`k-developer`, which **cannot run the adversarial review** in any runtime:

- Specialists hold no spawn tool in any runtime (see above).
- The core rules tell a specialist to do such steps itself or return them to its caller.

Step 6 has `k-developer` write the report, then end with a note asking the orchestrator to run
`k-adversarial-pull-request-review` on the same diff. The verdict comes from the findings
(`NEEDS FIXES` when any CRITICAL or IMPORTANT is open), and the adversarial state is its own line
(`Adversarial pass: not run`, `complete (<path>)` or `skipped (frontend only)`), so a known
problem is never hidden behind a pending pass. Under `konductor`, the orchestrator runs the
adversarial review from the note, records its verdict and report path next to the report's
own verdict, and replaces a `PENDING ADVERSARIAL PASS` verdict with the final one: `READY FOR
CR`, or `NEEDS FIXES` when the adversarial report lists a CRITICAL or IMPORTANT finding, even
with a pass MISSING. A MISSING pass with no such finding keeps the report pending
(`Adversarial pass: incomplete`). The
report's two lines are written by the orchestrator, or by `k-developer` on its behalf when the
orchestrator does not write files. When `k-developer` is started directly, the note comes back
to you: ask `konductor` to run the adversarial review.

To be sure the adversarial pass runs, run
[`k-adversarial-pull-request-review`](sop-workflows/code-review.md#k-adversarial-pull-request-review)
through `konductor`, which coordinates it.

### The two multiplexer orchestrators do not use subagents at all

`konductor-mux-orchestrator` and `konductor-cmux-orchestrator` have **no `subagent` tool and no
`Agent(...)` tool**. Their specs declare `["@builtin", "read", "shell", "todo"]` for Kiro CLI; on
Kiro CLI v2 synth replaces that `@builtin` with the same explicit built-in list a specialist gets,
so only `konductor` holds `subagent` on Kiro CLI v2. Shell
is how they work: their `mux-dispatch` / `cmux-dispatch` skills ship shell scripts that open a
pane or surface per specialist, run the runtime's CLI inside it, and poll for a `.done` marker
file in each dispatch's directory under the registry (`/tmp/konductor-mux/` or `/tmp/konductor-cmux/`
by default; `KONDUCTOR_MUX_REGISTRY_DIR` or `KONDUCTOR_CMUX_REGISTRY_DIR` overrides it).

That is why they are granted shell in Kiro CLI while the plain orchestrator is not. In Claude
Code the distinction disappears — all three declare `Bash` there.

---

## The three orchestrators

The mux and cmux orchestrators load `context/k-orchestrator-routing-rules.md` at session start,
which is what makes them behave as dispatchers rather than implementers. `konductor` loads
`context/k-direct-work.md` instead and writes and runs commands itself in the default `auto` mode; it commits when you ask. In `coordinator` mode it hands every change to a specialist, like the mux and cmux orchestrators. Treat the
dispatcher rule as intent, not enforcement: it
is a prompt rule, and the tool configuration does not back it up in either runtime. Kiro CLI
pre-approves reads only, so a mutating call stops to ask you rather than being refused, and
Claude Code grants all three `Write` and `Bash` outright.

### `konductor`

The default entry point, and the one to use unless you have a specific reason not to.

| | |
| --- | --- |
| **Model** | `claude-sonnet-5.5` (`claude-sonnet-5-5` on Claude Code) |
| **SOPs** (11) | `kiro-spec-workflow`, `k-delegate`, `k-plan`, `k-context-gathering`, `k-verify`, `k-light-ui-testing`, `k-comprehensive-search`, `k-full-sdlc`, `k-e2e-test-generation`, `k-adversarial-pull-request-review`, `about-konductor` |
| **Skills** (71) | `constraints`, `humanize-writing`, `delegation-protocol`, `agents-md-authoring`, `pre-planning-analysis`, `socratic-elicitation`, `deliberation-panel`, `verification`, `persistent-memory`, `workspace-skills`, `sdlc-navigator`, `sop-state-management`, `about-konductor`, `threat-modeling`, `design-doc-guidelines`, `user-story-writing`, `backend-review`, `frontend-review`, `backend-development`, `frontend-development`, `design-evaluation`, `plan-review`, `design-impact-review`, `infra-validation`, `find-aws-skills`, and the 46 role skills the specialists declare (all but the mux, cmux and merge skills and the ones only the adversarial-review passes use). On Claude Code it preloads `constraints` and `claude-teams-behavior`, which is Claude Code only and not one of the 71 |
| **Kiro CLI tools** | `@builtin`, `subagent`, and by name the five read-only `aws-mcp` tools `k-architect` pre-approves; `allowedTools` is `fs_read` plus those five |
| **MCP** | `aws-mcp`, same as the architect, so it can run `infra-validation`'s AWS checks |
| **Claude Code tools** | `Workflow`, `WebFetch`, `WebSearch`, `TodoWrite`, `Agent(...)` over the 8 specialists, `SendMessage`, `Read`, `Glob`, `Grep`, `Bash`, `Write`, `Edit`, `Skill`, and five read-only `aws-mcp` tools: `mcp__aws-mcp__aws___retrieve_skill`, `mcp__aws-mcp__aws___search_documentation`, `mcp__aws-mcp__aws___read_documentation`, `mcp__aws-mcp__aws___list_regions`, `mcp__aws-mcp__aws___get_regional_availability` |
| **Can mutate?** | Yes, by design: it does the work itself in the default `auto` mode. In `coordinator` mode it hands every change to a specialist, like the mux and cmux orchestrators. In Claude Code it declares `Bash`, `Write` and `Edit`. In Kiro CLI it can too, but nothing beyond reading is pre-approved: `allowedTools` is `fs_read` and read-only `aws-mcp` lookups, so every write or command stops to ask you |

It is the agent with the widest delegation reach — an explicit allowlist of all eight
specialists — and the only one that declares
`k-delegate` (the SOP that builds the 7-section delegation prompt).

### `konductor-mux-orchestrator` and `konductor-cmux-orchestrator`

| | |
| --- | --- |
| **SOPs** (10) | `kiro-spec-workflow`, `k-plan`, `k-context-gathering`, `k-verify`, `k-comprehensive-search`, `k-full-sdlc`, `k-e2e-test-generation`, `k-light-ui-testing`, `k-adversarial-pull-request-review`, `about-konductor`. `konductor`'s eleven, minus `k-delegate` |
| **Skills** (11) | `constraints`, `humanize-writing`, `delegation-protocol`, `sdlc-navigator`, `git-merge`, `pre-planning-analysis`, `socratic-elicitation`, `verification`, `sop-state-management`, `about-konductor`, plus `mux-dispatch` or `cmux-dispatch`. On Claude Code each preloads only `constraints` |
| **Kiro CLI tools** | `@builtin`, `read`, `shell`, `todo`; `allowedTools` is `fs_read`, `shell` |
| **Claude Code tools** | `Workflow`, `TodoWrite`, `Read`, `Bash`, `Grep`, `Glob`, `Write`, `Skill` |
| **Can mutate?** | In Kiro CLI, shell is **pre-approved** — needed for pane dispatch — and writes ask first. In Claude Code, **both** are granted: they declare `Write` as well as `Bash` |

Pick one when you want to watch each specialist work in its own pane rather than as a background
subagent. `konductor-mux-orchestrator` auto-detects tmux versus zellij from environment variables.
They are also the only two agents that declare `git-merge`.

---

## The eight specialists

### `k-architect`

The most capable agent in the package, on the strongest model.

| | |
| --- | --- |
| **Model** | `claude-sonnet-5.5` (`claude-sonnet-5-5` on Claude Code), the same model every agent runs |
| **SOPs** (3) | `k-design-doc-creation`, `k-existing-design-review`, `k-principal-engineer-design-review` |
| **Skills** | **37** — the most of any specialist. See [Architecture and design](skills.md#architecture-and-design), [Design quality gates](skills.md#design-quality-gates), [API and data modelling](skills.md#api-and-data-modelling) |
| **MCP** | `aws-mcp`, launched via `uvx mcp-proxy-for-aws-cli==2.0.0`. Both runtimes grant the server's 8 known tools by name (`@aws-mcp/<tool>` in Kiro CLI's `tools`, `mcp__aws-mcp__<tool>` in Claude Code's), including the three AWS-API-acting ones: `aws___run_script`, `aws___get_presigned_url`, `aws___get_tasks`. A tool the hosted server adds later is not granted until it is classified. Kiro CLI's `allowedTools` pre-approves five of them (documentation search, documentation read, skill retrieval, region list, regional availability) |
| **Can mutate?** | Write and shell in both runtimes — pre-approved in Kiro CLI, granted in Claude Code |
| **Can delegate to** | nothing (returns to the orchestrator) |

Owns the design SOPs and is the checker the orchestrator spawns in `k-adversarial-pull-request-review`. Its system prompt applies a
maker-checker pass to every artifact and presents findings as CRITICAL → IMPORTANT → SUGGESTION
followed by `Fix these issues? [y/n]`.

### `k-developer`

| | |
| --- | --- |
| **SOPs** | `k-code-cleanup`, `k-pre-cr-critique`, `k-codebase-analysis`, `k-code-review-workflow` |
| **Skills** | 27 — backend and frontend development and review, `infra-validation`, `code-review`, `git-workflow`, `k-code-simplifier`, `design-impact-review`, `find-aws-skills`, `security-remediation`, the three `adversarial-code-review-pass-*` skills, `verification`, and others |
| **MCP** | `aws-mcp`, same as the architect |
| **Can mutate?** | Write and shell in both runtimes — pre-approved in Kiro CLI, granted in Claude Code |
| **Can delegate to** | nothing (returns to the orchestrator) |

The workhorse. Everything the orchestrator cannot do itself — file writes, git, shell, builds —
lands here. It owns the only source-modifying SOP, `k-code-cleanup`.

### `k-quality-assurance`

| | |
| --- | --- |
| **SOPs** | `k-test-coverage-review` |
| **Skills** | 13: `test-coverage-analysis`, `e2e-test-strategy`, `cypress-test-implementation`, `playwright-test-implementation`, `security-test-generation`, `dom-inspection`, `ui-text-validation`, and others |
| **Can mutate?** | Write and shell in both runtimes — pre-approved in Kiro CLI, granted in Claude Code |
| **Can delegate to** | nothing (returns to the orchestrator) |

### `k-product-manager`

| | |
| --- | --- |
| **SOPs** | **none** — skill-driven |
| **Skills** | 16 — `user-story-writing`, `requirements-extraction`, `decision-research`, `doc-accuracy-analyzer`, `sprint-planning`, `task-decomposition`, `legacy-to-agentic-estimate`, `humanize-writing`, `deliberation-panel`, `kiro-requirements-generation`, and others |
| **Can mutate?** | Write pre-approved in Kiro CLI and granted in Claude Code; shell asks first in Kiro CLI and is granted in Claude Code |
| **Can delegate to** | nothing (returns to the orchestrator) |

Because it declares no SOPs there is no scripted procedure to invoke. Ask for the outcome — user
stories, a requirements summary, a sprint plan — and it applies the relevant skill.

### `k-tpm`

| | |
| --- | --- |
| **SOPs** | **none** — skill-driven |
| **Skills** | 14 — `program-planning`, `status-reporting`, `risk-management`, `program-decision-docs`, `plan-review`, `legacy-to-agentic-estimate`, `sprint-planning`, and others |
| **Can mutate?** | Write pre-approved in Kiro CLI and granted in Claude Code; shell asks first in Kiro CLI and is granted in Claude Code |
| **Can delegate to** | nothing (returns to the orchestrator) |

Owns `legacy-to-agentic-estimate` and its `convert_estimates.py` script, which is why
`k-plan` step 5 delegates the Agentic Projection here.

### `k-researcher`

| | |
| --- | --- |
| **SOPs** | **none** — skill-driven |
| **Skills** | 9: `external-research`, `sdlc-navigator`, `docx-conversion`, `deliberation-panel`, `socratic-elicitation`, `persistent-memory`, `workspace-skills`, `constraints`, `humanize-writing` |
| **Kiro CLI tools** | `@builtin`; `allowedTools` is `fs_read` only |
| **Claude Code tools** | `WebFetch`, `WebSearch`, `TodoWrite`, `Read`, `Skill` — the narrowest tool list of any agent, and the only one with no write or shell tool |
| **Can mutate?** | **Not in Claude Code** — no write or shell tool is granted at all. In Kiro CLI it pre-approves `fs_read` only, so anything more asks first |
| **Can delegate to** | nothing (returns to the orchestrator) |

The only specialist that cannot modify anything in either runtime, which makes it the safest
agent to point at unfamiliar code. `k-context-gathering` step 1 spawns one or two of these in parallel.

Optional Slack search is opt-in — see
[docs/guides/slack-integration.md](../guides/slack-integration.md).

### `k-browser`

| | |
| --- | --- |
| **SOPs** | **none** |
| **Skills** | 5: `constraints`, `sdlc-navigator`, `app-discovery`, `dom-inspection`, `humanize-writing`. On Claude Code it preloads the first four |
| **MCP** | `playwright-mcp` (`@playwright/mcp@latest`). Kiro CLI `allowedTools` enumerates 13 specific browser tools — snapshot, screenshot, console messages, network requests, tabs, navigate, navigate back, wait for, click, type, select option, press key, close |
| **Can mutate?** | Pre-approved for reads only in Kiro CLI, so writes and commands ask first; **write and shell granted in Claude Code** |
| **Can delegate to** | nothing (returns to the orchestrator) |

Needs the browser binary: `npx playwright install chromium`. Note the Kiro CLI tool list is an
explicit allowlist — it cannot, for example, upload files or evaluate arbitrary JavaScript.

### `k-media-analyzer`

| | |
| --- | --- |
| **SOPs** | **none** |
| **Skills** | 2: `constraints`, `humanize-writing`. On Claude Code only `constraints` is preloaded |
| **Kiro CLI tools** | `@builtin`; `allowedTools` is `fs_read`, `web_fetch` |
| **Can mutate?** | Pre-approved for reads only in Kiro CLI, so writes and commands ask first; **write and shell granted in Claude Code** |
| **Can delegate to** | nothing (returns to the orchestrator) |

The leanest agent in the package. Its capability is the model's ability to interpret PDFs,
images, and diagrams — not a skill library. Point it at a file and ask a question about it.

---

## Runtime differences that matter

| Difference | Kiro CLI | Claude Code |
| --- | --- | --- |
| Agent name | `konductor` | `konductor` |
| Cross-agent delegation | only `konductor` holds `subagent` on Kiro CLI v2; the mux orchestrators dispatch through shell and get the same explicit built-in list as specialists. Synth also keeps the built-in spawn tools out of specialists (`excludedTools` on v3, an explicit built-in list on v2) | only `konductor` holds `Agent(...)` |
| MCP servers | `aws-mcp` launched from `dependencies.mcpRegistry`; tools granted by name (`@aws-mcp/<tool>`): the eight known tools on `k-architect` and `k-developer`, five read-only ones on `konductor` | `aws-mcp` launched from `dependencies.mcpRegistry`; tools granted by name (`mcp__aws-mcp__<tool>`), the same eight and five; `playwright-mcp` tools requested by glob (`mcp__playwright-mcp__*`), and you configure that server yourself |
| Tool naming | `fs_read`, `fs_write`, `shell` | `Read`, `Write`, `Edit`, `Bash` |
| Permission model | two lists: `tools` grants with a prompt, `allowedTools` pre-approves | one list: `clientConfig.claudeCli.tools` is the ceiling, and your `settings.json` decides what prompts |
| `k-browser` / `k-media-analyzer` | reads pre-approved; writes and shell ask first | write and shell granted |
| `k-product-manager` / `k-tpm` | shell asks first | shell granted |
| Skills resolution | through the bundled `skill-lookup` MCP server. Skills install to `.konductor/skills/`, deliberately outside the `.kiro/skills/` tree Kiro CLI scans, and the agent reaches them through that server | native Claude Code skills: each body installs to `.claude/skills/<name>/SKILL.md`. `clientConfig.claudeCli.skills` names the few a subagent preloads, and the rest load through the `Skill` tool |
| Extra setup | none | agent-teams env var **and** a permissions allowlist |

In both runtimes a specialist hands off by returning to the orchestrator, never by spawning.

---

## Related

- [Skills catalog](skills.md) — all 79 skills, and which agents declare each
- [SOP workflows](sop-workflows/README.md) — the 19 procedures and which agent owns each
- [Core concepts → agent](concepts.md#agent) — what an agent is
- [Install for Kiro CLI](tasks/install-kiro-cli.md) · [Install for Claude Code](tasks/install-claude-code.md)

---

[← Skills catalog](skills.md) · [Back to guide index](README.md) · [Next: Use cases →](use-cases/README.md)
