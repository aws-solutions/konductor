---
name: mux-dispatch
description: Delegates tasks to parallel agent sessions via tmux or zellij, detecting which is active. Use when tmux or zellij is running and the work should show in its own pane, or to delegate to a specific agent. Claude Code panes skip permission prompts. Not for cmux (use cmux-dispatch).
---

# mux Dispatch

## Runtime Selection

The orchestrator always dispatches via panes. The dispatch script selects the CLI automatically:

- **Claude Code** (`$CLAUDECODE` is set): runs `claude --add-dir <dispatch dir> --agent <PREFIX><agent-name> <mode flags> "<prompt>"` in the pane, with the flags set by the permission mode (see [Permission modes](#permission-modes-claude-code)), where `<agent-name>` is the exact value passed via `--agent` (e.g. `k-developer`). The script never strips a prefix. `<PREFIX>` is the package-install prefix (e.g. `local-your-package-`), derived by searching `~/.claude/agents/` for any installed agent file ending in `-<agent-name>.md` (local- installs preferred over registry installs, checked as separate tiers). No package name is hardcoded, so this resolves correctly for any installed package. If `~/.claude/agents/` has no match and the skill ships inside a Claude Code plugin whose `agents/` has that agent, the bare name is launched and Claude resolves it to `<plugin>:<agent>`. A qualified `--agent` (`konductor:k-developer`) is launched only if the prefix is this plugin's name (from its `.claude-plugin/plugin.json`) and the plugin ships that agent; anything else is refused as not installed. **`--agent` must be a fully-qualified name.** If it matches 2+ installed agent files within the same tier (e.g. a partial name like `orchestrator` matching both `konductor-mux-orchestrator` and `konductor-cmux-orchestrator`), the script errors and lists the candidates rather than guessing. To fix that error, pass one listed candidate verbatim (`konductor-mux-orchestrator`), never a shorter suffix such as `mux-orchestrator`. `--agent` values are also restricted to `[a-z0-9-]+`, optionally prefixed with `<plugin>:`, before any of this runs. Completion follows the `.done` contract in [Completion Detection](#completion-detection).
- **kiro-cli** (default): runs `kiro-cli chat --agent <agent-name> ...` in the pane, using the exact `--agent` value passed in — no prefix is added or stripped. Completion is detected via the kiro-cli `stop` hook writing the `.done` file.

## Permission modes (Claude Code)

`KONDUCTOR_DISPATCH_PERMISSION_MODE` sets how a Claude Code child session starts. Kiro CLI children ignore it.

| Mode | Child command | What the child can do |
| --- | --- | --- |
| `interactive` (default) | `claude --add-dir <dispatch dir> --agent <agent> "<prompt>"` | Runs as a normal session in the pane and asks you there before it uses a tool that needs permission. Its task is complete when it writes its `.done`; the session stays open until you type `/exit`. |
| `headless` | `claude --add-dir <dispatch dir> --agent <agent> -p --permission-mode acceptEdits --permission-prompts none "<prompt>"` | Runs once and exits. It can edit files in its working directory and its dispatch dir. `-p` also skips the workspace trust dialog. Any other call that would prompt, Bash and network calls included, is denied unless `permissions.allow` in your `settings.json` (or `--allowedTools`) allows it. `acceptEdits` alone does not allow build or test commands. |
| `bypass` | `claude --add-dir <dispatch dir> --agent <agent> --dangerously-skip-permissions -p "<prompt>"` | Skips every permission check. It is opt-in and meant only for an isolated environment, such as a disposable container or VM. The dispatch script prints a warning. |

Any other value makes the dispatch script exit with an error before it opens a pane. Set the mode by exporting the variable in the shell that starts Claude Code, or, in the Claude Code plugin, with the plugin's `dispatch_permission_mode` option. An exported variable wins over the option. The child's prompt is always the same fixed instruction naming its files, so task text never reaches the command line.

`<dispatch dir>` is `<registry>/<id>/`, where `<registry>` is `/tmp/konductor-mux` (or `$KONDUCTOR_MUX_REGISTRY_DIR` when set) and `<id>` is the dispatch's own id. The script creates it with mode 0700 and prints it as `dispatch_dir=`. It holds that dispatch's brief (`task.md`), result (`result.md`) and `.done`, and it is the only directory `--add-dir` grants: the shared `dispatched.json`, the launchers and every other dispatch's directory stay outside it. Without the grant, `headless` denies reading the brief and writing the result. `--add-dir` comes before `--agent` because it takes a list and would otherwise swallow the prompt.

The registry must be private to you. The dispatch script creates it with mode 700, and it refuses to dispatch, as the cleanup helper refuses to remove, when the registry is a symlink, is not owned by you, or is group- or world-writable. Fix an older registry with `chmod 700`, or point `KONDUCTOR_MUX_REGISTRY_DIR` at a private directory. The registry is per-user: on a host where several users share the default path, each user sets their own `KONDUCTOR_MUX_REGISTRY_DIR`.

## Overview

Spawn agent sessions in tmux or zellij panes so delegated work is visible, interactive, and course-correctable in real time. Auto-detects the active multiplexer via `$TMUX` (tmux) or `$ZELLIJ` (zellij).

On Claude Code, the pane runs `claude -p` with `--dangerously-skip-permissions`: print mode can't stop for a permission prompt, so tool calls run without approval. Before dispatching a task that pushes, deletes, deploys, or reads untrusted input (repo files from others, issue text, web pages), ask the user in your own turn first, or tell them to run it from base konductor. Say so in any plan or command list you hand the user, naming what the child may do unattended (edit, commit, push). Never dispatch a merge into the default branch (`git-merge` Phase 2): run it from base konductor or open a PR.

**For cmux (macOS):** use the `cmux-dispatch` skill instead.

## Usage

Use this skill when:

- User asks to delegate, spawn, or run a task in a separate pane with a specific agent
- Running on Linux or any platform with tmux or zellij
- A tmux or zellij session is running and the work should be visible in its own pane, so the user can watch and correct it as it runs

**You MUST immediately run the dispatch script without pre-checking the environment.** The script handles all validation and exits with a clear error if anything is missing.

## Locating dispatch.sh

Run this once. It prints the skill's directory; use that absolute path for
`<MUX_DISPATCH_DIR>` in every command below. A shell variable doesn't survive to the
next command.

```bash
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
PROJECT="" CHECKOUT=""
[ -n "$ROOT" ] && [ -f "$ROOT/.konductor/manifest" ] && PROJECT="$ROOT/.konductor/skills/mux-dispatch"
[ -n "$ROOT" ] && grep -qs '"name": *"konductor"' "$ROOT/.claude-plugin/marketplace.json" && CHECKOUT="$ROOT/skills/mux-dispatch"
MUX_DISPATCH_DIR=""
for d in "${CLAUDE_SKILL_DIR}" "${SKILLS_HOME:-$HOME/.konductor/skills}/mux-dispatch" "$PROJECT" "$CHECKOUT"; do
  [ -n "$d" ] && [ -f "$d/dispatch.sh" ] && { MUX_DISPATCH_DIR="$d"; break; }
done
[ -n "$MUX_DISPATCH_DIR" ] || { echo "ERROR: dispatch.sh not found; not dispatching" >&2; exit 1; }
echo "MUX_DISPATCH_DIR=$MUX_DISPATCH_DIR"
```

If it exits 1, dispatch can't run: tell the user and fall back to the base
orchestrator.

## Multiplexer Detection

**Always call `dispatch.sh`. Never detect-then-branch yourself.** It detects
the active multiplexer and `exec`s the matching backend script with your
arguments unchanged:

```bash
bash "<MUX_DISPATCH_DIR>/dispatch.sh" --agent <name> --task "..." --cwd <path>
```

| Env var set | Backend | Script routed to                       |
| ----------- | ------- | -------------------------------------- |
| `$TMUX`     | tmux    | `tmux-dispatch.sh`                     |
| `$ZELLIJ`   | zellij  | `zellij-dispatch.sh`                   |
| Neither     | —       | Error + use base orchestrator (exit 1) |

All flags documented below for `tmux-dispatch.sh` / `zellij-dispatch.sh` apply
unchanged when calling them through `dispatch.sh`.

## Dispatch Scripts

### tmux-dispatch.sh

**Parameters:**

| Flag                  | Required | Description                                                                                                       |
| --------------------- | -------- | ----------------------------------------------------------------------------------------------------------------- |
| `--agent`             | Yes      | Agent name (e.g. `k-developer`) or a plugin-qualified name (`konductor:k-developer`). On Claude Code the install prefix is resolved as described above |
| `--task` or `--brief` | Yes      | Task text, or a file holding it; the script copies either to `<dispatch dir>/task.md`                                                                                  |
| `--cwd`               | Yes      | Absolute path to project root                                                                                     |
| `--name`              | No       | Pane/window title                                                                                                 |
| `--split right\|down` | No       | Split direction (default: right)                                                                                  |
| `--tab`               | No       | Create a new window instead of a split                                                                            |
| `--close`             | No       | Auto-close pane when agent finishes (panes stay open by default; close via `--close` or `mux-close-pane.sh`)      |
| `--interactive`       | No       | Keep the kiro-cli session open for mid-task human interaction (kiro-cli only; on Claude Code the permission mode decides) |

**Examples:**

```bash
# Delegate implementation (split right, default)
bash "<MUX_DISPATCH_DIR>/tmux-dispatch.sh" \
  --agent k-developer \
  --cwd /path/to/project \
  --task "Implement the user authentication API endpoint"

# Side-by-side split downward
bash "<MUX_DISPATCH_DIR>/tmux-dispatch.sh" \
  --agent k-architect \
  --cwd /path/to/project \
  --split down \
  --task "Review the DynamoDB table design"
```

### zellij-dispatch.sh

Same flags as `tmux-dispatch.sh`. Uses `env MUX_WORKSPACE_ID=...` wrapper to pass the workspace ID (zellij does not support `--env` on `new-pane`).

**`--split stacked` is zellij-only** — creates a stacked pane via `zellij action new-pane --stacked` (no `--direction`; conflicts with `--stacked`). tmux and cmux do not support stacked panes.

```bash
bash "<MUX_DISPATCH_DIR>/zellij-dispatch.sh" \
  --agent k-developer \
  --cwd /path/to/project \
  --task "Implement the user authentication API endpoint"

# Stacked pane (zellij only)
bash "<MUX_DISPATCH_DIR>/zellij-dispatch.sh" \
  --agent k-developer \
  --cwd /path/to/project \
  --split stacked \
  --task "Implement the user authentication API endpoint"
```

## Completion Detection

Every dispatch has one `.done` file:

- Path: `<registry>/<id>/<id>.done`, inside the dispatch's own directory. The script prints it as `done_file=` and exports it to the child as `KONDUCTOR_DONE_FILE`.
- Format: `{"workspace_id": "...", "status": "done|error", "summary": "..."}`, plus `"exit_code"` once the session has ended.
- The child writes it as its last step: the script's prompt tells it to. That is the completion signal, so an interactive Claude Code child completes without `/exit`; `/exit` only closes the pane.
- On Kiro CLI the `mux-completion-hook.sh` stop hook may also write it, to `KONDUCTOR_DONE_FILE`.
- When the child's session ends, the launcher keeps any `.done` already there and adds `exit_code`, or writes one with summary `"shell fallback"` if nothing did. A non-zero exit sets `status` to `"error"`, so a `.done` the child wrote early never hides a crash.
- A `.done` the child wrote can turn into `"status": "error"` after you first read it, once the launcher records a non-zero exit. Check it again once it has an `exit_code`.
- Remove `<dispatch dir>` only once its `.done` has an `exit_code`, and only with `bash "<MUX_DISPATCH_DIR>/mux-cleanup-dispatch.sh" --id <workspace-id>`. It takes the id, never a path: it refuses an id that doesn't match the dispatch format, a symlinked directory, and a registry that fails the checks below, and removes nothing outside `<registry>/<id>`.

Poll (glob-free — an unmatched `*.done` glob is a hard error under zsh, which
aborts the whole compound command before `2>/dev/null` can apply):
`find "${KONDUCTOR_MUX_REGISTRY_DIR:-/tmp/konductor-mux}" -mindepth 2 -maxdepth 2 -name '*.done' 2>/dev/null`

That is the registry the dispatch script used. To check one dispatch, test the `done_file=` it printed.

Running the dispatch script, polling, and reading result files are orchestrator direct work, as defined in the Orchestrator Direct Work table of `k-orchestrator-routing-rules.md`. Run them yourself; never dispatch them to another pane.

The `MUX_WORKSPACE_ID` env var is set per pane by the dispatch script and read by the completion hook.

### Results — write to a file, don't rely on the `.done` summary

The `.done` payload's `summary` field is a short, often-truncated status string
(and is literally `"shell fallback"` when the launcher's fallback wrote the file);
it is not a substitute for the deliverable. The script tells every child to write
its full deliverable to `<dispatch dir>/result.md`; the orchestrator reads that
file once `.done` appears. Use a pane-content dump (see below)
only as a fallback when no result file was written or the pane exited before
producing one.

### Peeking at a running pane (polling fallback, before `.done` appears)

Peek only when the polling fallback in the orchestrator prompt's Completion
Detection section calls for it, not on every poll.

```bash
# tmux — last 10 lines of a running pane
tmux capture-pane -t <pane-id> -p | tail -10

# zellij — --path (no short form) writes the dump to a file; omitting it
# dumps to stdout, which returns empty here. -f/--full is a separate boolean
# for full scrollback, not a shorthand for --path.
# Pane IDs are NOT unique across concurrent zellij sessions, so pass the
# session name recorded in the dispatch registry (dispatched.json) alongside
# pane_id.
zellij --session <session-name> action dump-screen --pane-id <pane-id> -f --path "${KONDUCTOR_MUX_REGISTRY_DIR:-/tmp/konductor-mux}/dump-<pane-id>.txt"
cat "${KONDUCTOR_MUX_REGISTRY_DIR:-/tmp/konductor-mux}/dump-<pane-id>.txt"
```

Registry entries in `<registry>/dispatched.json` record `session`
alongside `pane_id` for exactly this reason — always pass both when peeking.

## Worktree Provisioning for Write Agents

**The rule: every write-agent dispatch task must explicitly name the exact
target — never let the agent infer or default.** A silent default is the
actual collision mechanism: two write agents (any agent that edits, creates,
or deletes files) — from the same task or from different tasks — can each
independently default into the same working tree and step on each other:
half-applied edits, index contention, build contamination. This can happen
even when neither dispatch looks "concurrent" on its own. The named target
is one of three legitimate forms:

1. A new dedicated worktree — `wt-<id>` on branch `wt-<id>` (worktree and
   branch share one flat name), for the agent to create.
2. An existing worktree to reuse — `wt-<id>` at `<path>` on branch `wt-<id>`.
3. The shared primary tree, on a named feature branch `<branch>` — a
   deliberate, explicit choice, only for a single sequential write agent
   with no concurrent writer sharing that tree.

**Before dispatch (read-only):** check `.wt-ledger.json` and `git worktree
list` (ground truth over the ledger, which can go stale) and decide which of
the three forms applies for this task.

**`--cwd` points at the shared primary working tree** for every write-agent
dispatch, regardless of which of the three forms is named — a worktree named
under forms 1 or 2 may not exist yet at pane-launch time, and the primary
tree is guaranteed to already be a git repository, so `git worktree
list`/`git worktree add` work there with no extra `cd`. Pass the named
target in the dispatched task instead:

```bash
bash "<MUX_DISPATCH_DIR>/dispatch.sh" \
  --agent k-developer \
  --cwd <primary-working-tree> \
  --task "Before touching any file, run git worktree list. If wt-<id>
          exists, cd into it; otherwise create wt-<id> on branch wt-<id>.
          [OR: Work directly on branch <branch> in this shared working tree
          - no worktree for this task.]
          Implement the feature; commit and push the branch you're on; open
          a draft PR to the main branch."
```

**Read-only agents** (research, investigation, review) need no worktree
decision at all — they share the primary working tree by default, and
`--cwd` points directly at the shared tree with no target to name.

**Write agent's first action, before touching any file:** if a worktree was
named (forms 1 or 2), independently re-run `git worktree list` (the
orchestrator's read could be stale by dispatch time), then either `cd` into
the existing worktree or provision it — running `$WORKTREE_PROVISION_CMD
wt-<id>` if that variable is set in its environment, otherwise `git worktree
add` (see Provisioning command below). If the shared tree was named (form
3), check out the named branch there.

### Provisioning command

The write agent provisions generically via `git worktree add`, but any
environment that has a more specific worktree tool can override this with
the `WORKTREE_PROVISION_CMD` environment variable. Set it in the
orchestrator's shell before dispatching — `tmux-dispatch.sh` and
`zellij-dispatch.sh` both forward it automatically into the dispatched
pane's launcher script, so no extra flag is needed:

```bash
# Default (no WORKTREE_PROVISION_CMD set): plain git worktree, landed under
# a worktrees/ folder at the repo root.
# `git rev-parse --show-toplevel` returns the repo root
# (<workspace-root>/<repo>), 1 level below <workspace-root>, so `/..` reaches
# <workspace-root>.
git worktree add -b wt-<id> "$(git rev-parse --show-toplevel)/../worktrees/wt-<id>"

# Override point — set WORKTREE_PROVISION_CMD to substitute a
# project-specific provisioning command. It is invoked as:
#   $WORKTREE_PROVISION_CMD <wt-id>
# and must create (or otherwise make ready) a worktree whose directory
# name / return path corresponds to <wt-id>, landed at
# <workspace-root>/worktrees/wt-<id>.
export WORKTREE_PROVISION_CMD="<your-provisioning-command> --name"
```

This skill documents the hook generically; it does not prescribe what
`WORKTREE_PROVISION_CMD` should be set to in any specific environment —
environment-specific documentation (outside this package) covers that.

**Naming.** Worktree and branch share one flat name, `wt-<id>` (hyphens
only — no slashes). Slashes in a worktree identifier can cause
directory-nesting problems in some worktree tooling (a parent path segment
getting registered as a single entry, masking children).

`git worktree add` checks out at exactly the path given, creating any
missing intermediate directories.

**Sequential handoff** is the reuse case (form 2) above, or continuing on the
same named shared-tree branch (form 3) — a second write agent continuing the
same task gets the same named target in its task, and resumes there.
**Concurrent collaboration on one target is not supported, by design** —
whether that target is a worktree or the shared tree, a maker/checker pair
never shares it; a checker gets its own separate read-only checkout, never
the maker's tree.

This is a **best-effort guardrail, not a hard boundary** — the agent
dispatched into the pane could in principle ignore the named target. Two
things provide harder enforcement after the fact:

- The pre-commit hook (husky/lint-staged, or the equivalent for this
  project) runs inside the tree the agent actually committed from — edits
  made outside the named target simply will not surface in that commit.
- The PR diff at review time shows exactly which files changed; a human
  reviewer catches any file that should not have been touched before merge.

Cleanup (removing the worktree and branch) happens only after the agent's
draft PR has merged, and only with explicit user confirmation. This skill
does not perform cleanup itself.

## Best Practices

1. **`--cwd` is always the shared primary working tree for write-agent
   dispatch** — the dispatched agent acts on whichever target (new worktree,
   existing worktree, or the shared tree itself) is explicitly named in the
   task, as its first action from there; the pane launch never depends on a
   named worktree already existing. Read-only agents also use `--cwd`
   pointed at this same shared primary tree, with no target to name.
2. **Default to non-interactive** — agent processes task and exits
3. **Use --interactive** for tasks needing human review (specs, design review)
4. **Always prefer --split (default)** — keeps agents visible alongside the orchestrator; panes are auto-equalized via `tmux select-layout tiled` after each dispatch
5. **Use --tab only** for long-running background tasks unrelated to the current workflow (e.g. a background watcher, a separate service) — never just because there are many agents
6. **Zellij note** — zellij has no equalize command; use `Alt+[arrow]` to manually resize panes
