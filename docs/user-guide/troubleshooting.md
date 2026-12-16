<!-- SPDX-License-Identifier: Apache-2.0 -->

# Troubleshooting

[← Back to guide index](README.md)

Specific symptoms, in symptom → cause → fix form.

Before working through these, run the built-in check — it catches most installation problems and tells
you the fix:

```bash
konductor doctor
```

For a systematic walk-through rather than a specific symptom, see
[Diagnose problems](tasks/diagnose-problems.md).

---

## Contents

1. [`konductor: command not found`](#1-konductor-command-not-found)
2. [A command exits `64`](#2-a-command-exits-64)
3. [The orchestrator does the work itself instead of delegating](#3-the-orchestrator-does-the-work-itself-instead-of-delegating)
4. [Claude Code specialists spawn but do nothing](#4-claude-code-specialists-spawn-but-do-nothing)
5. [An agent says it cannot run a workflow](#5-an-agent-says-it-cannot-run-a-workflow)
6. [My edits to an agent, skill, or SOP had no effect](#6-my-edits-to-an-agent-skill-or-sop-had-no-effect)
7. [`konductor synth` succeeds but produces nothing](#7-konductor-synth-succeeds-but-produces-nothing)
8. [A config value is not what I set](#8-a-config-value-is-not-what-i-set)
9. [The first reply says `Orchestration: auto` but I set `coordinator`](#9-the-first-reply-says-orchestration-auto-but-i-set-coordinator)
10. [`konductor flow` exits `64`, `74`, `75` or `77`](#10-konductor-flow-exits-64-74-75-or-77)

---

## 1. `konductor: command not found`

**Symptom.**

```bash
konductor --version
```

```text
zsh: command not found: konductor
```

**Cause.** The binary is not on your `PATH`. Usually one of:

1. It was downloaded but never moved anywhere on the `PATH`.
2. It was moved to `~/.local/bin`, but that directory is not on your `PATH`.
3. You added a directory to `PATH` with `export` in a *different* terminal session — `export` does not
   persist across sessions.

**Fix.** Check whether the binary exists where you put it:

```bash
ls ~/.local/bin/konductor
```

If it is missing, rebuild and re-link it from your clone:

```bash
make -C <repo-root> build
make -C <repo-root> link
```

If the binary exists but is still not found, `~/.local/bin` is not on your `PATH`. Add it in your
shell profile:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
```

Then open a new terminal, or `source ~/.zshrc`. Use `~/.bashrc` if you use bash.

Confirm which binary you are running:

```bash
which konductor
```

```text
/Users/you/.local/bin/konductor
```

---

## 2. A command exits `64`

**Symptom.** A command prints an error and your shell reports exit status `64` — an unfamiliar number
if you are used to `1` or `2`.

```bash
konductor instal
```

```text
error: unrecognized subcommand 'instal'

  tip: some similar subcommands exist: 'init', 'uninstall', 'install'

Usage: konductor [OPTIONS] [COMMAND]

For more information, try '--help'.
```

Or:

```bash
konductor --bogus
```

```text
error: unexpected argument '--bogus' found

Usage: konductor [OPTIONS] [COMMAND]

For more information, try '--help'.
```

**Cause.** `64` is `EX_USAGE` from BSD `sysexits.h` — the CLI's code for *you typed something wrong*.
It is deliberately not `2`, so that a malformed invocation can never be confused with a substantive
failure.

**Fix.** Read the message and correct the invocation. When the subcommand is unrecognized, the `tip:`
line names the closest real commands.

```bash
konductor --help
```

Everything that exits `64` is listed in
[CLI reference → exit-code contract](reference.md#everything-that-exits-64). Note that a failed
`konductor doctor` check is **not** a usage error — it exits `1`. A `64` from `doctor` always
means the invocation itself was malformed.

---

## 3. The orchestrator does the work itself instead of delegating

**Symptom.** You asked `konductor-mux-orchestrator` or `konductor-cmux-orchestrator` to implement
something and it started editing files and running shell commands directly, rather than handing off
to `k-developer`.

**Cause.** The orchestrator is supposed to be read-only. That rule lives in
`context/k-orchestrator-routing-rules.md`, loaded at session start. If the context file did not
load, the behaviour is gone — the system prompt alone does not carry it.

The rule itself:

> **NEVER MUTATE DIRECTLY — DELEGATE INSTEAD.** You are a read-only orchestrator. You MUST NOT
> directly execute mutating operations. […] Every other `shell` command MUST be delegated.

This read-only rule applies to the mux and cmux orchestrators. `konductor` loads `k-direct-work.md`
instead, so editing files there is expected in the default `auto` mode. In `coordinator` mode it hands every change to a specialist, like the mux and cmux orchestrators. If you set `coordinator` and `konductor` still edits files, see item 9.

Running read-only commands such as `ls` or `grep` itself is expected: the Orchestrator Direct Work
table in that file allows them. Editing files, building, or running tests is not.

**Fix.**

1. Confirm the content is registered:

```bash
konductor doctor
```

Look at the `context files` line — it should report `4 registered`.

2. If it reports `0`, reinstall and start a **new** session. Context files are read at session start,
   so an in-flight session keeps the old state.

```bash
konductor install --harness kiro-cli-v2
```

3. Confirm you actually started an orchestrator. Only the mux and cmux orchestrators load this file;
   `k-developer` is *supposed* to write files, so if you invoked it directly this is correct
   behaviour rather than a bug.

**A related symptom with the same cause:** the orchestrator saying "I can't access X" or "I don't have
the ability to…". The routing rules explicitly forbid that response — the correct behaviour is to
check the routing table and delegate to a specialist that can. Hearing "I can't" is a strong signal
the routing rules did not load.

---

## 4. Claude Code specialists spawn but do nothing

**Symptom.** The orchestrator spawns a specialist. It appears, then accomplishes nothing — no error,
no permission prompt, no output.

**Cause.** Missing tool permissions. Background subagents **cannot prompt you interactively**, so any
tool not in `permissions.allow` in `~/.claude/settings.json` is **silently auto-denied**. The
specialist has no tools and no way to tell you.

The mirror-image failure has the same silence: with `permissions.allow` configured but
`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` unset, specialists never spawn at all. Both settings are
required.

**Fix.**

```bash
konductor doctor
```

`doctor` will **not** catch either of them. Its `runtime` check reports which runtime it
detects at the target and nothing more — `cli/README.md` is explicit that `doctor` "does not
check Claude Code-specific environment state". Verify both settings by hand:

```bash
claude settings get env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS
grep -A5 '"permissions"' ~/.claude/settings.json
```

Apply what it tells you, then start a **new** session — both settings are read at startup. The full
allowlist to paste is in
[Install for Claude Code](tasks/install-claude-code.md#3-grant-tool-permissions).

**Diagnosis shortcut:** specialists spawning but idle → permissions. Specialists never spawning →
environment variable.

---

## 5. An agent says it cannot run a workflow

**Symptom.** You asked an agent for a workflow by name and it says it does not have it, or it
improvises something different.

**Cause.** **A SOP is only available in a session with an agent that declares it.** For example
`k-test-coverage-review` is declared only by `k-quality-assurance` — ask
`k-product-manager` for it and there is nothing to run.

**Fix.** Either start with `konductor`, which spawns the agent that declares the SOP:

```text
Run the k-test-coverage-review SOP on src/ against test/.
```

Or go directly to the owning agent. The ownership table is in
[SOP workflows → which agent owns which SOP](sop-workflows/README.md#which-agent-owns-which-sop).

**A related case:** a workflow that tells one agent to hand off to another may find it is not allowed
to. Delegation is scoped per agent — `k-developer` can reach `k-quality-assurance` but not
`k-architect`, for instance. See
[Who can delegate to whom](agents.md#who-can-delegate-to-whom). Where that affects a specific
workflow, the SOP page says so.

---

## 6. My edits to an agent, skill, or SOP had no effect

**Symptom.** You changed a skill or a SOP, asked the agent to do the thing, and got the old behaviour.

**Cause.** Two possibilities, and both are easy to hit:

1. **Agents, skills, and context files are read at session start.** A running session keeps what it
   loaded.
2. **You edited the source tree, but the runtime reads the installed copy.** Editing
   `skills/foo/SKILL.md` in a clone does not change what your runtime loaded.

**Fix.** Regenerate and reinstall, then start a new session:

```bash
konductor synth
```

```bash
konductor install --harness kiro-cli-v2
```

Start a new runtime session and try again.

Your edits will **not** survive the next `konductor update` — it overwrites every tracked file
unconditionally. Keep them in version control, and run `konductor update --dry-run` first to see
which files would be clobbered. See
[Contributing and customizing](appendix/contributing.md#validating-your-changes).

---

## 7. `konductor synth` succeeds but produces nothing

**Symptom.** `synth` exits `0` and prints nothing, but there is no `dist/` directory.

```bash
konductor synth
```

**Cause.** Most likely you ran it somewhere without an `agents/` directory. `synth` reads `agents/`,
`skills/`, and `agent-sops/` relative to the source tree. A tree with none of them parses to an empty
model, writes zero files, and exits `0` — silently.

Silence is also what success looks like, which is what makes this confusing: **`synth` printing
nothing tells you nothing.** Check for files instead.

**Fix.** Confirm you are in a tree with the content:

```bash
ls agents
```

You should see 11 `*.agent-spec.json` files. Then re-run and verify output appeared:

```bash
ls dist/kiro-cli-v2/agents/[a-z]*.json | wc -l
```

```text
      11
```

Or point at the tree explicitly — remembering output lands in `<that path>/dist/`, not your current
directory:

```bash
konductor synth --from /path/to/konductor
```

**If a spec is malformed instead**, you get a specific error and exit `64`, not silence:

```text
konductor synth: agents/broken.agent-spec.json: invalid JSON: key must be a string at line 1 column 3
```

Fix the named file and re-run.

---

## 8. A config value is not what I set

**Symptom.** A finding severity or change tier is not what your project config says.

**Cause.** Three layers merge — CLI defaults, then `~/.konductor/config.yml`, then the project file —
and a forgotten **user-level** config applies to every project while nothing surfaces it.

**Fix.** Check the user layer:

```bash
cat ~/.konductor/config.yml
```

`No such file or directory` means you have no user-level config, and the value is coming from the CLI
defaults. Otherwise, that file is your answer — edit or remove it.

To override just for this project, edit `.konductor/config.yml` directly — project config
always wins over the user layer. Full precedence rules are in the
[CLI reference](reference.md#configuration-file).

---

## 9. The first reply says `Orchestration: auto` but I set `coordinator`

**Symptom.** `~/.konductor/config.yml` sets `orchestration.mode: coordinator`, but the first reply of
a `konductor` session reads `Orchestration: auto (default)` or `Orchestration: auto (fallback: ...)`,
and `konductor` writes files itself.

**Cause.** `Orchestration: auto (default)` with `coordinator` set means no session-start hook
output arrived. Either the harness did not deliver it, or the hook did not recognise the session as
a `konductor` session from a Konductor install and printed nothing. `Orchestration: auto (fallback: <reason>)` means the hook ran but could not
apply `coordinator`; the reason names why, for example an unknown value or a missing rules file.
Either way the session runs as `auto`. After a resume, `Orchestration: auto` without `(default)` means the mode was changed to `auto` since the session started.

**Fix.** Run the built-in check and fix what its `orchestration` row names:

```bash
konductor doctor
```

- The value must be exactly `auto` or `coordinator`, in `~/.konductor/config.yml`. A project
  `.konductor/config.yml` value is ignored; `doctor` reports it.
- Installed as the Claude Code plugin? The plugin does not wire the hook, so coordinator mode is not available there. `konductor doctor` and `konductor update` apply to CLI installs only.
- A missing hook or rules file: run `konductor update`.
- `Orchestration: auto (fallback: the install at <path> owns the agent of this session but its session-start hook
  is not wired ...)`: a nearer Konductor install owns the session and its own hook is missing for this
  harness. Run `konductor update` in the path the line names. `konductor doctor` under `coordinator` runs the
  same persona load as the hook, so it reports an over-budget digest as `failed` and an install root
  outside your home that is not a git checkout root as `warn`.
- `doctor` passes but the line still does not arrive: check that the session runs the `konductor`
  agent of the install `doctor` checked, then check the harness. Kiro CLI v3 and Claude Code
  installed with `konductor install` are supported. Kiro CLI v2 is not; its hook is wired but untested, so use v3 or Claude Code for
  `coordinator` sessions.
- On Kiro CLI v3 the rules may not come back after `/compact`. A `coordinator` session that starts
  writing files itself after a compaction has lost them; start a new session.

---

## 10. `konductor flow` exits `64`, `74`, `75` or `77`

**Exit `74` from `flow view`.**

| Message says | Cause | Fix |
| --- | --- | --- |
| The canvas page was not found | `KONDUCTOR_CANVAS_DIR` is set to a folder with no `index.html`. When it is set, `flow view` looks nowhere else. Or this `konductor` has no page in it, as in a build from a checkout, or `HOME` is not set to a usable folder | If you set `KONDUCTOR_CANVAS_DIR`, point it at a built page or unset it. Otherwise install konductor with `scripts/konductor-install.sh`, or run `konductor update --cli`. The page is built into the program. For a checkout build only, run `npm run build` in `workflow-canvas/` and set `KONDUCTOR_CANVAS_DIR` to the full path of its `dist/` |
| The canvas page in this program could not be unpacked | `~/.konductor/canvas/`, or a folder in it, is a link, is open to other users, or cannot be written | Remove the folder the message names, then run `flow view` again |
| The page folder ... is not served | A file or folder of the page can be written by every user, cannot be read, or the folder holds more than 10,000 entries | Make the page folder writable by you only, or set `KONDUCTOR_CANVAS_DIR` to a built page |
| The canvas server could not bind | The port is taken | Pick another port with `--port` |
| The canvas server could not start | The system gave no port | Try again, or name one with `--port` |

**Exit `64`, "no .konductor/ found, run konductor init".** The git project has no `.konductor/` folder.
Run `konductor init` at the top of the project, then run the command again.

**Exit `75`.** Another run is active in this project. Only one runs at a time. Wait for it to end, or
stop it with `konductor flow stop <run-id>`.

**Exit `77`.** The recipe needs your trust, and you said no or there was no terminal. Run
`konductor flow trust <name>` in a terminal and answer `y`. A run from your home folder also exits `77`;
run it inside a project.

See [Workflows](workflows/README.md#trust) for which recipes need trust.

---

## Still stuck?

- [Diagnose problems](tasks/diagnose-problems.md) — the systematic sequence, including reading
  `~/.konductor/logs/konductor.log`
- [FAQ](faq.md)
- [CLI reference](reference.md) — the exact command, flag, config, and exit-code contract
- [Getting help](getting-help.md)

---

[← CLI reference](reference.md) · [Back to guide index](README.md) · [Next: FAQ →](faq.md)
