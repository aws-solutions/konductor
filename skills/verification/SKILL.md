---
name: verification
description: 'Use when you fix a bug, add a feature or refactor, and before saying it is done: run tests before and after, show the output, run the checker skill. Covers TDD, test-first and maker-checker. Not for reviewing someone else''s diff (use code-review).'
version: 1.0.3
tags: [skill, behavioral, verification, tdd, evidence, quality]
---

# Verification

## Overview

Evidence collection protocol that ensures no task is declared complete without proof it works. Applies to code changes, artifact generation, and manual testing.

## Usage

Load this skill before you say a task with a testable outcome is done, and before you start it when you are asked to fix a bug, add a feature, refactor, or implement a ticket: code, build artifacts, generated documents, or infrastructure changes.

## TDD Workflow

For code changes, follow these phases in order. Do not skip phases. For a document or infrastructure change with no test to write, keep SPEC, then build or validate the change instead of RED, GREEN and REFACTOR, then run VERIFY if the repo has tests that cover the change, and go to EVIDENCE.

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
| Test     | Execute test suite | All tests pass (full output shown)      |
| Artifact | Generate document  | Corresponding checker skill scores PASS, or the artifact is not in the checker table and the evidence says so |
| Manual   | Test the feature   | Describe exactly what was observed      |

### Evidence by change type

| Change          | Evidence                                                            |
| --------------- | ------------------------------------------------------------------- |
| Bug fix         | A test or command that fails before the fix and passes after it     |
| Feature         | New tests pass, the full suite passes, the build passes             |
| Refactor        | The same tests pass before and after, unchanged                     |
| Config or infra | The validate or plan command and its output                         |
| Document        | The matching checker skill's result (see Maker-Checker Integration) |

### Evidence Format

```
## Evidence
- **Command:** `npm test`
- **Exit code:** 0
- **Output:** [paste relevant output]
- **Result:** PASS / FAIL
```

## Maker-Checker Integration

After generating any artifact (design doc, implementation guide, specification):

1. Run the checker skill for the artifact, using the table below
2. Checker must score PASS before presenting to user, unless the artifact is not in the table below and the evidence says so, or its checker is one your skill tool does not list and your reply names it as still to run (see below the table), or item 3 stopped the loop
3. If the checker does not pass (CRITICAL issues, or a failing score or verdict such as a score below 3 or BLOCKED), fix and re-run. When an SOP drives the artifact's review loop and sets its own limit, that limit and its stop handling win, as in the checker skills. When no SOP drives the loop, or the SOP sets no limit, run each checker at most 3 times in total: one run and two re-runs after fixes. Only failing runs count. A checker's own round cap counts toward this limit. If it still does not pass after the third run, stop: present the artifact with each open finding under "Left for the author" and what would close it, and do not report PASS. When no SOP limit applies and the orchestrator's rules treat a checker's findings as review findings (Direct Work does), the review ceilings in its Verification Protocol win: one fix and one re-check.
4. Include checker score in evidence

| You made                                                  | Run this checker                                     |
| --------------------------------------------------------- | ---------------------------------------------------- |
| Design doc: writing quality, then claims                  | `design-quality-check`, then `doc-accuracy-analyzer` |
| Design or threat model, when the design phase closes      | `design-evaluation`                                  |
| User stories                                              | `user-story-writing`                                 |
| A Kiro requirements.md or bugfix.md                       | the Quality Gate in `kiro-requirements-generation`   |
| Claims about AWS features or limits, outside a design doc | `aws-service-validator`                              |
| IAM or resource policy                                    | `policy-validation`                                  |
| CDK or CloudFormation code                                | `infra-validation`                                   |
| Smithy API model                                          | `smithy-validation`                                  |
| User-facing text                                          | `ui-text-validation`                                 |
| Work plan or task breakdown                               | `plan-review`                                        |

The orchestrator's Verification Protocol decides who reviews and when. If the brief or the Direct Work rules name a different checker for the artifact, use that one, except for a Kiro requirements.md or bugfix.md: its checker is the Quality Gate in `kiro-requirements-generation`, even when Direct Work names `user-story-writing`. `doc-accuracy-analyzer` already sends AWS claims in a design doc to `aws-service-validator`, so run that one directly only for AWS claims outside a design doc. If the table names a checker your skill tool does not list, the artifact is not checked yet: an orchestrator spawns the specialist that declares the checker (the artifact owners in its Verification Protocol), and a specialist does not present the artifact as verified and says in its reply which checker still has to run. Only for an artifact the table does not cover, say in the evidence that it has no checker and name what you checked instead.

## When You Cannot Verify

If the repo has no tests, or they cannot run here (no runtime, a missing service or credential, a setup that also fails without your change), say so in your reply. A setup your change broke, such as a new import or collection error, is a failure to fix, not a reason you cannot verify. Name what you checked instead: a build, a type check, a linter, a manual run with its output, or a read of the changed code path. Write what is still unverified. Never write "tests pass" without output you ran in this session. Do not add a test framework to the repo unless the user asked for one: write the failing check as a command or a manual run and show its output. Report the work as done but unverified for the named gap, not as blocked.

## Anti-Patterns

These are NOT verification:

- "I believe this works" — not evidence. Run it.
- "The code looks correct" — not evidence. Compile it.
- "Tests should pass" — not evidence. Execute them and show output.
- Skipping verification because "it's a small change" — all changes need evidence.
- Deleting failing tests instead of fixing code — fix the code, never delete the test.
- Presenting an artifact without running the checker — always run maker-checker first.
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

- Task declared complete with no evidence provided
- Test output not shown when tests were claimed to pass
- Failing tests deleted or skipped instead of code being fixed
- Artifact presented to user without checker validation, unless the artifact is not in the checker table and the evidence says so, or the reply names a checker your skill tool does not list as still to run, or item 3 of Maker-Checker Integration (the 3-run cap, or an SOP's own limit, or the review ceilings) stopped the loop and the open findings are listed

**IMPORTANT (must fix before proceeding):**

- Evidence provided but incomplete (e.g., exit code shown but output omitted)
- TDD phase skipped on a code change (e.g., jumped from SPEC to GREEN without RED)
- Manual test described vaguely ("it works") instead of specific observations
- No-test or could-not-run case not stated: the reply must say what was not verified

**SUGGESTION:**

- Could include before/after comparison in evidence
- Could add timing information for performance-sensitive changes
- Could capture screenshots for UI changes
