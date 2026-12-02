---
name: verification
description: 'Use when you fix a bug, add a feature or refactor, and before saying it is done: run tests before and after and show the output. Run the checker the Verification Protocol names, or say which one has not run. Covers TDD, test-first, spec-first and maker-checker. Not for reviewing someone else''s diff (use code-review).'
version: 1.0.3
tags: [skill, behavioral, verification, tdd, evidence, quality]
---

# Verification

## Overview

Evidence collection protocol that ensures no task is declared complete without proof it works. Applies to code changes, artifact generation, and manual testing.

## Usage

Load this skill before you say a task with a testable outcome is done, and before you start it when you are asked to fix a bug, add a feature, refactor, or implement a ticket: code, build artifacts, generated documents, or infrastructure changes.

## TDD Workflow

For code changes, follow these phases in order. Do not skip phases, except as the Refactor paragraph below says. For a document or infrastructure change with no test to write, keep SPEC, then build or validate the change instead of RED, GREEN and REFACTOR, then run VERIFY if the repo has tests that cover the change, and go to EVIDENCE.

**Refactor.** A refactor keeps behavior, so skip RED and GREEN. Run the existing tests before and after the change and show both outputs. If no test covers the code you change, first write a test for its current behavior, or say in the reply that the refactor is unverified for that code.

1. **SPEC** — Define success criteria before implementation. What must be true when done?
2. **RED** — Write a failing test. Run it. Confirm it FAILS. Show the output.
3. **GREEN** — Write minimal code to make the test pass. Run it. Confirm it PASSES. Show the output.
4. **REFACTOR** — Clean up code. Run tests again. Confirm they stay GREEN. Show the output.
5. **VERIFY** — Run the full test suite. Confirm all tests pass. Show the output.

   ```bash
   # Node.js / TypeScript
   npm run build && npm test

   # Rust
   cargo build && cargo test

   # Python
   pytest

   # Java / Kotlin
   ./gradlew build test
   ```

6. **EVIDENCE** — Present the output proving it works.

## Evidence Requirements

| Phase    | Action             | Required Evidence                       |
| -------- | ------------------ | --------------------------------------- |
| Build    | Run build command  | Exit code 0, no errors in output        |
| Test     | Execute test suite | All tests pass (full output shown), or the reply names what could not run (see When You Cannot Verify) |
| Artifact | Generate document  | The named checker passes, or the reply names it as still to run, says none applies, or lists open findings under `UNRESOLVED:` |
| Manual   | Test the feature   | Describe exactly what was observed      |

### Evidence by change type

| Change          | Evidence                                                            |
| --------------- | ------------------------------------------------------------------- |
| Bug fix         | A test or command that fails before the fix and passes after it     |
| Feature         | New tests pass, the full suite passes, the build passes             |
| Refactor        | The same tests, covering the changed code, pass before and after    |
| Config or infra | The validate or plan command and its output                         |
| Document        | The named checker's result (see Maker-Checker Integration)          |

### Evidence Format

```
## Evidence
- **Command:** `npm test`
- **Exit code:** 0
- **Output:** [paste relevant output]
- **Result:** PASS / FAIL
- **Not verified:** [what could not run or is not covered, or "nothing"]
```

## Maker-Checker Integration

After generating an artifact (a design doc, a plan, a policy, infrastructure code, an API model or user-facing text):

1. Run the checker for the artifact: the one your orchestrator's Verification Protocol or the Direct Work rules name or, as a specialist, the one your brief or your own prompt names.
2. The checker must pass before you present the artifact: no CRITICAL or IMPORTANT finding, or the pass verdict the checker defines, or item 3 stopped the loop. If your skill tool does not list that checker, do not present the artifact as verified: an orchestrator spawns the reviewer the Direct Work rules name, and a specialist names the artifact type and says in its reply that its checker has not run. If no checker applies, say so in the evidence and name what you checked instead.
3. If the checker does not pass (CRITICAL or IMPORTANT findings, or a failing score or verdict such as a score below 3 or BLOCKED), fix and re-run. When an SOP drives the artifact's review loop and sets its own limit, that limit and its stop handling win, as in the checker skills. When no SOP drives the loop, or the SOP sets no limit, run each checker at most 3 times in total: one run and two re-runs after fixes. Only failing runs count. A checker's own round cap counts toward this limit. If it still does not pass after the third run, stop: present the artifact with each open finding under "Left for the author" and what would close it, and do not report PASS. When no SOP limit applies and the orchestrator's rules treat a checker's findings as review findings (Direct Work does), the review ceilings in its Verification Protocol win: one fix and one re-check.
4. Include the checker's verdict in the evidence

## When You Cannot Verify

If the repo has no tests, or they cannot run here (no runtime, a missing service or credential, a setup that also fails without your change), say so in your reply. A setup your change broke, such as a new import or collection error, is a failure to fix, not a reason you cannot verify. Name what you checked instead: a build, a type check, a linter, a manual run with its output, or a read of the changed code path. Write what is still unverified. Never write "tests pass" without output you ran in this session. Do not add a test framework to the repo unless the user asked for one: write the failing check as a command or a manual run and show its output. Report the work as done but unverified for the named gap, not as blocked.

## Anti-Patterns

These are NOT verification:

- "I believe this works" — not evidence. Run it.
- "The code looks correct" — not evidence. Compile it, unless nothing can build or run here and the reply names that gap (see When You Cannot Verify).
- "Tests should pass" — not evidence. Execute them and show output.
- Skipping verification because "it's a small change" — all changes need evidence.
- Deleting failing tests instead of fixing code — fix the code, never delete the test.
- Presenting an artifact as verified without its checker passing, or without saying which checker has not run or that none applies — run maker-checker first.
- Writing "tests pass" when the tests could not run, or running only part of the suite — say what ran and what did not.

## Self-Validation Checklist

Before reporting any finding or declaring a task done, verify:

- [ ] I searched the codebase to confirm this issue exists
- [ ] I have exact file paths and line numbers
- [ ] I verified this isn't already handled elsewhere
- [ ] I read the actual implementation, not assumed patterns
- [ ] I traced types through the code path (not assumed)

If you cannot check all boxes: do more investigation before reporting.

## False Positive Patterns

These patterns produce wrong conclusions:

| Pattern                       | Problem                               | Fix                                          |
| ----------------------------- | ------------------------------------- | -------------------------------------------- |
| "This looks like standard X"  | Assumed behavior without reading code | Read the actual implementation               |
| "Builders typically return Y" | Assumed types without tracing         | Check the factory method                     |
| "This will fail at runtime"   | Assumed without type tracing          | Trace the actual types                       |
| "This assertion is weak"      | Assumed without checking test data    | Verify test data would cause false positives |

**Key principle:** Read implementations, don't assume patterns. Every codebase has variations.

## Quality Gate

**CRITICAL (immediate stop):**

- Task declared complete with no evidence provided, except a gap named in the reply as When You Cannot Verify says
- Test output not shown when tests were claimed to pass
- Failing tests deleted or skipped instead of code being fixed
- Artifact presented as verified without checker validation, unless the reply names the checker still to run or says none applies, or item 3 of Maker-Checker Integration (the 3-run cap, or an SOP's own limit, or the review ceilings) stopped the loop and the open findings are listed

**IMPORTANT (must fix before proceeding):**

- Evidence provided but incomplete (e.g., exit code shown but output omitted)
- TDD phase skipped on a code change (e.g., jumped from SPEC to GREEN without RED), except RED and GREEN on a refactor with test output from before and after
- Manual test described vaguely ("it works") instead of specific observations
- No-test or could-not-run case not stated: the reply must say what was not verified

**SUGGESTION:**

- Could include before/after comparison in evidence
- Could add timing information for performance-sensitive changes
- Could capture screenshots for UI changes
