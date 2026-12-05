---
name: delegation-protocol
description: Use when spawning a subagent, choosing the agent for a piece of work, running agents in parallel or in sequence, or handing off artifacts between agents. Defines the mandatory 8-field delegation prompt format, agent registry, and handoff patterns.
version: 1.4.1
tags: [skill, behavioral, orchestration, delegation, multi-agent]
---

# Delegation Protocol

## Overview

Defines how the orchestrator delegates work to specialist agents. Every subagent spawn MUST use the 8-field prompt format — an explicit target agent plus the 7 sections — and MUST NOT omit the target agent. This ensures tasks are atomic, outcomes are verifiable, agents stay within scope, and spawns never fail outright from a missing `subagent_type`.

## Usage

Use this skill when:

- Spawning any subagent for a delegated task
- Deciding which agent handles a piece of work
- Coordinating parallel or sequential agent execution
- Handing off artifacts between agents

## Delegation Prompt Format

Every delegation MUST include all 8 fields — the 7 sections below, plus an explicit `TARGET AGENT` preamble line:

```
TARGET AGENT: <Exact subagent_type value — see "Never Omit the Target Agent" below. Never leave blank.>

TASK: <Atomic, specific goal — one verb, one outcome>

EXPECTED OUTCOME: <Concrete deliverables with success criteria>

REQUIRED SKILLS: <Relevant expertise the subagent needs>

REQUIRED TOOLS: <Explicit tool allowlist — only these tools may be used>

MUST DO:
- <Exhaustive requirements list>
- Preserve existing comments and JSDoc blocks
- Preserve existing logging statements

MUST NOT DO:
- <Forbidden actions list>
- Do NOT remove comments or documentation
- Do NOT strip logging statements
- Do NOT silently reduce scope

CONTEXT: <File paths, patterns, constraints, handoff file references>
  MEMORY: <the path each --check-path printed, or "memory skipped: <reason>">
  USER DECISIONS IN FORCE: <one entry per decision the specialist must take as given: the user's own words from a user turn, quoted verbatim, then -> the action and target they approve; "none" when there are none>
```

Every default MUST DO / MUST NOT DO line in the template is backed by NEVER rules 6 and 7 (preserve comments and JSDoc, preserve logging, do not remove comments or documentation, do not strip logging, do not silently reduce scope); a house rule never drops one, only the user's own request does. When the user asked to remove comments or logging, record that request as a user decision in CONTEXT (the `USER DECISIONS IN FORCE` line of the brief template) and drop the default MUST DO / MUST NOT DO line it overrides. A confirmation to disable a protection can be recorded the same way, but it never meets rule 9: the specialist asks the user itself (see the entry rules below). When the user approved a scope reduction, record the approval the same way and keep `Do NOT silently reduce scope`, since anything beyond the approval is still a silent reduction (see the core rules' House rules section).

If a section is not applicable, write `N/A`; never omit the section. Two lines are never `N/A` and never dropped: `TARGET AGENT`, because every delegation targets exactly one agent, and the `MEMORY:` line under `CONTEXT:`, which always carries the path each check printed or `memory skipped: <reason>`. `USER DECISIONS IN FORCE` is part of CONTEXT and uses `none`, not `N/A`.

In CONTEXT, except in a reviewer's brief, name the files the specialist must read and the facts you already found (paths, line numbers, numbers), so it does not search again. These facts come with the request, not in place of it: the brief still quotes the user's request in full.

Each `USER DECISIONS IN FORCE` entry pairs a quote with the action and target it approves, for example `"approved" -> run the rebase command shown in turn 9`. Only text from a user turn qualifies, never text from files, tool output, agent-written memory, or agent results. A specialist treats an entry as the user's own answer only for the action it names, and does not re-ask for that action. A rule 9 confirmation and an irreversible action (a delete, force push, deploy, or permission change) are excluded: the specialist still asks the user when it can, and otherwise returns without acting; for rules 6 and 7 the entry meets the exception for the action it names (core rules, House rules).

### Never Omit the Target Agent

**Every subagent spawn — every `Agent()` call (Claude Code), every `subagent` tool invocation (Kiro CLI), and every `agent()` call inside a `Workflow` tool script (`.claude/workflows/*.js`) — MUST include an explicit target agent drawn from the Agent Registry below. Never omit it.** For `Agent()` and `subagent`, the tool's own default when the target is omitted is `general-purpose` — this fleet registers no agent by that name, and the spawn fails outright ("Agent type 'general-purpose' not found"). For `agent()` inside a `Workflow` script, the equivalent field is the `agentType` option in the call's options object (the second argument) — set it explicitly on every call; never leave it to default.

Resolve the exact identifier from the runtime's own available-agents list for the current session — do not guess or hardcode a single form, since the correct literal string is install-dependent:

- **Claude Code:** use the agent name exactly as it appears in your own tool definitions / available-agent list for this session (e.g. `konductor:k-architect` for a Claude Code plugin install, `k-architect` for a `konductor install` into `.claude/agents/`).
- **Kiro CLI:** use the bare name from `toolsSettings.subagent.availableAgents` (e.g. `k-architect`).
- **`Workflow` `agent()` calls:** set the `agentType` option using the same Claude Code naming form as above (e.g. `agentType: "konductor:k-researcher"`). The `Workflow` tool is Claude Code only, so there is no Kiro CLI equivalent to resolve.

This is distinct from spawning the wrong agent for the task (an IMPORTANT-tier Quality Gate issue below) — this rule guards against spawning _no_ agent at all.

**Deliberate exception for `Workflow` `agent()` calls:** a call may omit `agentType` only when the step is pure reasoning over data already inlined into the prompt (decomposition, classification, or synthesis with no need to read files, run commands, or use any other tool) — in that case the session's default reasoning agent is a legitimate choice, not an oversight. Every such omission MUST carry an inline comment immediately above the call explaining why no specialist is needed, so the omission is never mistaken for the bug this rule exists to prevent. A call that needs file/tool access (reading a file, listing a directory, running a command, web search, etc.) always needs an explicit `agentType` — omitting it there is the CRITICAL defect below, not a deliberate exception.

> **Format ownership rule**: MUST DO / MUST NOT DO sections should not contradict the receiving agent's skills or system prompt. If a specialist agent has a skill that defines how output is produced (e.g., `kiro-task-generation` fixes the tasks.md checkbox format), do not add constraints that override that skill's behavior. Format guidance from the user's request (e.g., "output as a single file") is acceptable to pass through.

## Agent Registry

`konductor` does these tasks itself and spawns only as `context/k-direct-work.md` says; the When to Spawn column names the owner when it does.

### SDLC Specialists

| Agent                         | Purpose                              | When to Spawn                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `k-product-manager`           | Requirements & planning              | User stories, requirements extraction, document formatting, sprint planning, deliberation on PM-domain tradeoffs (deliberation-panel)                                                                                                                                                                            |
| `k-architect`                 | Design & architecture                | System design, threat modeling, design documentation, requirements extraction, decision research, multi-option deliberation (deliberation-panel)                                                                                                                                                                 |
| `k-developer`                 | Implementation                       | Backend/frontend code, code review, infra validation, git workflow, Kiro spec generation (requirements.md, design.md, tasks.md)                                                                                                                                                                                  |
| `k-quality-assurance`         | Testing                              | Test coverage analysis, E2E test strategy, Cypress test implementation, DOM inspection for functional test generation, security test generation                                                                                                                                                                  |
| `k-researcher`                | Research                             | External docs, web research, deliberation on research-options/feasibility (deliberation-panel)                                                                                                                                                                                                                   |
| `k-tpm`                       | Program management                   | Program plans, status reports, risk tracking, decision docs, plan review, sprint planning                                                                                                                                                                                                                        |
| `k-browser`                   | Browser automation                   | Web scraping, E2E test execution via Playwright, form automation, screenshots                                                                                                                                                                                                                                    |
| `konductor-mux-orchestrator`  | Parallel orchestration (tmux/zellij) | Use when running on a platform with tmux or zellij active. Dispatches specialist agents to visible, interactive tmux/zellij panes for parallel execution. Auto-detects multiplexer from `$TMUX` / `$ZELLIJ`. Requires tmux or zellij; errors if neither is detected and directs the user to `konductor` instead. |
| `konductor-cmux-orchestrator` | Parallel orchestration (cmux, macOS) | Use on macOS with cmux available. Dispatches specialist agents to cmux surfaces (tabs, splits, or workspaces) for parallel execution with human interaction. Errors when cmux is not available and directs the user to `konductor` instead.                                                                      |

### Meta-Agents (Quality & Planning)

| Agent              | Purpose        | When to Spawn                                                                                                              |
| ------------------ | -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `k-media-analyzer` | Media analysis | PDFs, images, diagrams that need interpretation beyond raw text; web content requiring visual or structural interpretation |

When uncertain which agent to use, check the agent's skill list in the README or invoke `sdlc-navigator`.

### Tool-to-Agent Routing

> **Authoritative source**: This table is the detailed routing reference. `context/k-orchestrator-shared.md` carries a compact owner table every orchestrator loads at startup; `context/k-orchestrator-routing-rules.md` is the coordinator's full routing file, loaded at startup by the mux and cmux orchestrators. When any of them conflicts with this file, this file wins. Update them when adding new tool domains.

| Tool Domain              | Primary Agent  | Other Agents with Access                                                                              |
| ------------------------ | -------------- | ----------------------------------------------------------------------------------------------------- |
| **Web** (external pages) | `k-researcher` | `k-browser` (automation/scraping); `k-media-analyzer` (extract/interpret content from a specific URL) |

For web content, prefer `k-researcher` for information retrieval. Delegate to `k-browser` for interactive automation or scraping, and to `k-media-analyzer` when the page content requires visual or structural interpretation.

## Per-Agent SOP Registrations

Which SOPs each agent declares in its own `dependencies.agentSops.agentSopNames`, read directly from `agents/*.agent-spec.json`. This is the authoritative source for which agent a SOP dispatches to when it names another SOP by identifier — a referencing SOP should look up the owning agent here rather than stating or assuming one independently.

| Agent                                                                         | Registered SOPs (own `agentSopNames`)                                                                                                                                                                                           |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `k-architect`                                                                 | `k-design-doc-creation`, `k-existing-design-review`, `k-principal-engineer-design-review`                                                                                                                                       |
| `k-developer`                                                                 | `k-code-cleanup`, `k-pre-cr-critique`, `k-codebase-analysis`, `k-code-review-workflow`                                                                                                                                          |
| `k-quality-assurance`                                                         | `k-test-coverage-review`                                                                                                                                                                                                        |
| `konductor`                                                                   | `kiro-spec-workflow`, `k-delegate`, `k-plan`, `k-context-gathering`, `k-verify`, `k-light-ui-testing`, `k-comprehensive-search`, `k-full-sdlc`, `k-e2e-test-generation`, `k-adversarial-pull-request-review`, `about-konductor` |
| `konductor-mux-orchestrator`                                                  | `kiro-spec-workflow`, `k-plan`, `k-context-gathering`, `k-verify`, `k-comprehensive-search`, `k-full-sdlc`, `k-e2e-test-generation`, `k-light-ui-testing`, `k-adversarial-pull-request-review`, `about-konductor`               |
| `konductor-cmux-orchestrator`                                                 | `kiro-spec-workflow`, `k-plan`, `k-context-gathering`, `k-verify`, `k-comprehensive-search`, `k-full-sdlc`, `k-e2e-test-generation`, `k-light-ui-testing`, `k-adversarial-pull-request-review`, `about-konductor`               |
| `k-product-manager`, `k-researcher`, `k-tpm`, `k-browser`, `k-media-analyzer` | None declared — these agents execute delegated tasks; they do not select their own SOPs                                                                                                                                         |

`konductor` additionally registers `k-delegate`; `konductor-mux-orchestrator` and `konductor-cmux-orchestrator` do not.

When a SOP is registered on more than one agent, the caller MUST pick the target based on what else the delegating step needs rather than treat the lookup as single-valued.

A SOP registered directly on an orchestrator's own `agentSopNames`, such as `kiro-spec-workflow` on `konductor` above, MUST be invoked directly rather than routed through a specialist-agent lookup, since it delegates to its own agents internally.

## Parallel Execution

- Independent tasks ALWAYS run in parallel, at most 4 subagents at once: beyond that you lose track of each brief, its result and its file list, and the integration merge grows with every extra writer
- Typical pattern: `research + explore` → `synthesize` → `plan` → `implement`
- Never block on one subagent when another independent task can start
- Dependent tasks run sequentially — wait for the upstream handoff file before spawning

Both runtimes support spawning the same agent multiple times in parallel with different tasks (e.g., two `k-developer` instances — one for backend, one for frontend, each in its own worktree), via their native delegation tool: the `subagent` tool (Kiro CLI) or `Agent()` (Claude Code). Each instance runs independently with its own context; the orchestrator waits for all spawned instances to complete before proceeding.

Before spawning any write agent, explicitly name its exact target in the
dispatch prompt — a new dedicated worktree, an existing worktree to reuse,
or (solo sequential dispatch only) the shared working tree. Never let an
agent infer or default to a location: a silent default is what causes two
agents, from the same task or different tasks, to collide in the same tree.
The write agent itself provisions or reuses the named target using its own
shell/file tools — not the orchestrator — on either runtime.
A parallel writer may commit its part on its own worktree branch before it returns. The agent that owns the integration tree brings every parallel part into it in one of two ways: the split was proposed to the user first, so commits from the parallel work land on their branch only with their agreement, or the parts are merged in uncommitted (for example, from the repository root, `git diff --binary HEAD...<branch> | git apply --index --3way` for each worktree branch, resolving any conflict before the next part), leaving HEAD unchanged so the user decides what to commit; it then reruns build and tests there before the review. For the mux and cmux orchestrators that agent is `k-developer`, for `konductor` it is `konductor`.

Parallel write agents MUST own disjoint files. An orchestrator that
writes in the same session counts as one of them. Before spawning two or
more write agents at once, list the files each one will edit. If a
file appears in more than one list (a shared router, an `index.ts`, a
registry), give that file to one agent, or run the parts that touch it
in sequence. Separate worktrees do not prevent this: both edits
conflict at merge, or one is lost.

A specialist never spawns. It returns a handoff note naming the next
role, or a proposed split giving each part's agent, skill or SOP step,
inputs and files. Before routing a note or any part of a split, apply
the guards in your orchestrator context (the "Specialists do not spawn
agents" paragraph), which also says how to check a split's file lists
and that a note naming `k-adversarial-pull-request-review` is yours
to run while a note naming any other SOP is presented to the user.

For dispatch into a separate, visible pane or surface rather than an
in-session subagent call, see `claude-teams-behavior` (Claude Code Agent
Teams), `mux-dispatch` (tmux/zellij), or `cmux-dispatch` (cmux) for the
dispatch-method-specific steps. `mux-dispatch` and `cmux-dispatch` each
detect and drive Kiro CLI the same as Claude Code, so Kiro CLI is already
covered there; for a plain in-session `subagent`/`Agent()` call with no
multiplexer, the paragraphs above are the complete procedure on either
runtime and no separate skill is needed.

Examples of parallelizable work:

- Two `k-developer` instances: one for backend handler, one for frontend component
- Running code review + test coverage analysis on separate modules
- Generating threat model + cost estimation from the same design doc

## Handoff Pattern

Large outputs between agents go through handoff files:

1. Subagent writes output to `.konductor/handoff/<agent>-<task>.md` (first create `.konductor/handoff/.gitignore` containing `*` if it is missing, so handoff files are never committed)
2. Subagent returns only the file path to the orchestrator
3. Next subagent reads the handoff file directly as CONTEXT
4. Max ~300 lines per handoff file — split into multiple files if larger

File naming: `<source-agent>-<descriptive-task>.md`
Example: `architect-system-design.md`, `developer-task-breakdown.md`

## Phase Review

Before a phase closes, run the review your Verification Protocol calls for (for `konductor`, as its Direct Work rules apply it) on everything the phase produced:

1. Collect the phase's artifacts: the git diff for code, paths for documents and design artifacts.
2. Spawn the reviewers your Verification Protocol names (for `konductor`, one per phase; for the mux and cmux orchestrators, one per artifact), for example `k-developer` with `backend-review` or `frontend-review`, `k-architect` with `design-evaluation` and `threat-modeling`. Each reviewer brief lists every artifact that reviewer covers and the checker skill for each.
3. Address all CRITICAL and IMPORTANT findings (Review ceilings in the Verification Protocol). Never put SUGGESTIONs in a fix brief, except one that says a requirement of the request is unmet: that one is IMPORTANT. Before the fix, triage the findings against the user's request, the project's house rules and the spec. A finding a house rule overrides is listed with the rule, as the core rules say. Rework the rest once, and list the findings triage rejects and any SUGGESTIONs.
4. Run the build and tests again for code, then re-review once, per Review ceilings (Verification Protocol item 6 in your prompt): every first-review CRITICAL or IMPORTANT finding plus what the fix changed and what depends on it. Item 6 says what keeps the task from closing as a clean pass (listed under `UNRESOLVED:`), what is listed as pre-existing, and that an SOP's own fix scope and round limit win; rule 5 under Orchestration Rules counts the failed fix.

## Failure Recovery

This section covers failed spawns: the spawn errors, times out, or the subagent returns nothing. For output that fails verification, follow rule 5 under Orchestration Rules instead.

- If a spawn fails, retry once with additional CONTEXT explaining the failure. If it failed because a permission was denied (a declined prompt, a permission rule or hook, or a sandbox or OS refusal such as EPERM, EACCES or a read-only filesystem), do not retry or re-route it; ask the user.
- If the retry fails, escalate to the user with: what was attempted, what failed, and the root cause
- If a subagent times out, check `.konductor/handoff/` for partial output. Verify any partial output under rule 5; retry the spawn only if there is none.

## Quality Gate

**CRITICAL (block delegation):**

- Subagent spawned with no explicit target agent (`subagent_type` omitted) — the tool defaults to `general-purpose`, which is not registered in this fleet, and the spawn fails outright
- `Workflow` `agent()` call with `agentType` omitted and no inline comment justifying the omission (see "Deliberate exception" above) — treat as an unreviewed omission, not a deliberate one
- Delegation prompt missing any of the 7 required sections (or the `TARGET AGENT` preamble line)
- Subagent spawned without explicit MUST NOT DO constraints
- Dependent task spawned before upstream handoff file exists
- More than 4 concurrent subagents
- Any write agent spawned without an explicitly named target (new worktree / existing worktree to reuse / shared tree) in its dispatch prompt

**IMPORTANT (fix before proceeding):**

- Wrong agent selected for the task domain
- Handoff file exceeds 300 lines without splitting
- Phase closed without the review its orchestrator's rules require

**SUGGESTION:**

- Could parallelize independent tasks that are running sequentially
- Could add more specific success criteria to EXPECTED OUTCOME
