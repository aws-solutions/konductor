---
name: test-coverage-analysis
description: 'Analyzes test coverage across unit, integration, and E2E tests to identify gaps. Use when planning tests or after implementation, to find untested risks and missing scenarios before release. Has two modes: coverage analysis and release readiness.'
version: 1.0.1
tags: [skill, testing, coverage, gap-analysis, quality-assurance]
---

# Test Coverage Analysis

## Overview

Compares implementation code against existing test suites to identify missing test scenarios. Maps tests to acceptance criteria and generates specific recommendations for additional tests needed.

To read a reference file named below, call `get_skill` with the name `test-coverage-analysis/references/<file>.md`, or open the file next to this SKILL.md.

## Scope and fallback

**Applies to:** assessing test coverage or release readiness across a codebase's test suite.

**Not for:** writing tests (use `cypress-test-implementation` or `playwright-test-implementation`) or analyzing a single file.

**Lightweight fallback (Coverage mode only, and only when no caller supplied an output path or `output_dir` in Stage 1):** for one module or one PR, skip Stages 3 and 8. Run Stage 5 only if Stage 1 recorded an NFR document, and Stage 6 only if Stage 1 recorded a system-design document, reusing the path Stage 1 recorded rather than searching again. On this path a document the caller did not supply and Stage 1 did not find counts as absent: skip its stage instead of asking the user for a path. Still run Stage 0 and write the report file. One short table of the uncovered behaviours and their severity replaces the report sections that Stages 4 to 7 define. A fallback report has no distribution analysis, so it is not a full input for `e2e-test-strategy`; its header carries `Report type: lightweight fallback`.

## Usage

Use this skill when:

- Checking test coverage after implementation before release
- Identifying which acceptance criteria lack test coverage
- Validating release readiness before production deployment

## Core Concepts

### Two Modes

Coverage mode analyzes test distribution, maps tests to acceptance criteria, and identifies gaps by feature and test type (unit, integration, E2E). Release Readiness mode validates deployment readiness, checks operational requirements, and assesses production preparedness.

Read `references/usage-examples.md` (relative to this file) only if unsure what a mode's output should look like; it holds three worked examples.

## Execution

When this skill is activated, use the following as your full instruction set for analyzing test coverage. Apply the Quality Gate at the end before presenting output to the user.

---

# Test Gap Analyzer (Checker)

## Purpose

Evaluate current codebase test coverage against Requirements & Planning acceptance criteria and Implementation & Development test plans. Analyze existing unit, integration, and E2E tests to identify coverage gaps for new features and enhancements. Generate detailed test status reports with specific recommendations for manual testing when automated tests are missing. Create pre-release readiness reports with actionable gap analysis and testing recommendations.

## Prerequisites

Required artifacts:

1. **Requirements & Planning**: Acceptance criteria from user stories
2. **Implementation & Development**: Test plans and test strategy
3. **Design & Architecture**: Non-functional requirements (NFRs), system design with integration points
4. **Codebase Access**: Test files (unit, integration, E2E)
5. **Analysis Mode**: Coverage or Readiness
6. **Kiro Environment**: For subagent-powered parallel code analysis (uses `invokeSubAgent` tool)

## Execution Flow

Follow stages sequentially based on selected mode:

**Mode Branching:**

- **Coverage**: Stages 0, 1, 2, 3, 4, 5, 6, 7, 8 → Report (lightweight fallback: Stages 0, 1, 2, 4, 7, plus 5 and 6 when Stage 1 recorded the matching document → Report, see Scope and fallback)
- **Readiness**: Stages 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 → Report

---

## Common Reference Sections

Read `references/report-templates.md` when creating the report file in Stage 1 (it holds the data structures, the progress tracker and the standard report template) and again, for the current mode only, when assembling the final report.

### Visual Indicators

Use consistently across all reports:

- ✅ Covered/Pass | ❌ Missing/Fail | ⚠️ Partial/Warning | 🔍 Manual Required
- 🧪 Unit Test | 🔗 Integration Test | 🌐 E2E Test | 📋 Test Plan
- 🚨 Critical Gap | ⚠️ Warning Gap | 💡 Suggestion

**Coverage Bar:** `[████████░░] 80% (8/10)` (each block = 10%)

### Error Handling Patterns

**File System:** Missing test directories → scan common locations, report findings | Permission errors → report issue, suggest alternatives | Invalid paths → provide error, suggest correction

**Parsing:** Malformed test files → report file, skip, continue | Missing test metadata → log warning, extract available | Invalid test syntax → skip test, log line, show correct format

**Validation:** Coverage gaps → identify, provide remediation, continue with warnings | Missing test plans → report features, suggest creation | Invalid test patterns → report issues, suggest corrections

**General:** Fail gracefully with partial data | Provide context (file paths, line numbers, test names) | Suggest concrete fixes | Prioritize: Critical (blocks release) vs Warnings (should fix) vs Info (nice to have)

---

## Stage 0: Testing Philosophy Detection

**Objective:** Determine application architecture and recommend appropriate testing model.

**CRITICAL:** This stage establishes the foundation for all subsequent analysis. The testing model determines what "good coverage" means.

Read the Stage 0 section of `references/stage-details.md` when you reach this stage; it holds the architecture indicators, the four testing models with their expected distributions, and the philosophy report template.

**Update Progress Tracker:** Mark "Testing philosophy detected" as complete and update timestamp.

**Store:** testing_philosophy

**Requirements:** 0.1, 0.2, 0.3

---

## Stage 1: Mode Selection & Context Gathering

**Objective:** Determine analysis mode, locate artifacts, gather preferences, and get the output file location.

- Use the actual current date and time in every report.
- Output file: if a calling SOP supplied an output path or `output_dir`, use it and do not ask. Otherwise ask the user for the full file path. Then check the path is writable, create the report with a progress tracker at the top, update the tracker after each stage and save incremental progress.
- Mode: "test coverage", "what's tested", "coverage gaps" or "test analysis" means Coverage; "release ready", "pre-release", "readiness report" or "can we ship" means Readiness. If ambiguous, ask "Which analysis mode? (coverage/readiness)". Default: coverage.
- Artifacts: if a calling SOP passed `stories_file`, `design_file`, `nfr_file`, `test_plan_file`, `source_dir`, `test_dir` or `output_dir`, You MUST use those values and skip the search for them. Search only for what the caller did not supply, and ask the user for the path when a search finds nothing.
- Preferences: analysis depth (default: summary only) and test types (default: all).

Read Stage 1 in `references/context-and-artifacts.md` when you reach this stage; it lists the locations to search for each artifact and the preference prompts.

**Output:** `✅ Configuration: Mode: [mode] | Depth: [level] | Types: [types] | Report: [file_path]`

**Store:** mode, analysis_depth, test_directories, artifact_paths, output_file_path

---

## Stage 2: Artifact Collection & Parsing

**Objective:** Load and parse acceptance criteria, test plans, and test files.

- Parse acceptance criteria from the user stories into `{ requirementId, userStory, acceptanceCriteria: [{ id, text, priority }] }`, with criteria IDs of requirement plus item (for example "1.1").
- Parse test plans into `{ planId, type, description, requirementRefs, testCases }`.
- Run the project's test command to get accurate test counts (a collect-only run is enough where the runner has one). Do not count test files by pattern when the runner can report the real number. If the suite cannot run here, say so in the report and fall back to counting test declarations.

Read Stage 2 in `references/context-and-artifacts.md` when you reach this stage; it holds the runner commands by language, the file-discovery patterns and the output format.

**Report:** `Parsing Complete: [N] criteria | [M] test plans | [P] test files | [Q] test cases discovered`

**Update Progress Tracker:** Mark "Artifacts parsed" as complete and update the timestamp.

**Store:** features_map, test_coverage_map, parsing_errors, nfr_map, integration_points_map

---

## Stage 3: Test Distribution Analysis

**Objective:** Analyze current test distribution and compare against recommended model.

Read the Stage 3 section of `references/stage-details.md` when you reach this stage; it holds the test-type categories, the percentage and delta formulas, the alignment statuses, and the distribution issues to look for.

**Report:** Use standard template. Summary: current vs expected distribution, alignment status, delta analysis. Distribution Comparison: table with current/expected/delta. Issues Identified: list with severity, impact, recommendations. Detailed mode: test file breakdown, specific examples. Summary mode: alignment status, critical issues.

**Update Progress Tracker:** Mark "Test distribution analyzed" as complete and update timestamp.

**Store:** validation_results.philosophy_analysis

**Requirements:** 0.4, 0.5

---

## Stage 4: Functional Test Coverage Analysis

**Objective:** Map tests to acceptance criteria and test plans, calculate functional coverage.

**Build Coverage Mapping:**

- For each acceptance criterion: find tests with matching requirement refs
- For each test plan: find implemented tests matching plan description
- Match strategies:
  1. Explicit refs in test comments (`// Tests: AC-1.1`)
  2. Test name similarity to criterion text (fuzzy match >70%)
  3. Test file location matching feature structure
  4. Test assertions matching expected behavior

**Calculate Coverage:**

- **Acceptance Criteria Coverage:** `(covered_criteria / total_criteria) * 100`
- **Test Plan Coverage:** `(implemented_plans / total_plans) * 100`
- **Test Type Coverage:** Per type (unit/integration/e2e)
- **Feature Coverage:** Per feature aggregation

**Coverage Status:**

- ✅ Covered: Automated test exists and passes
- ⚠️ Partial: Test exists but incomplete or failing
- ❌ Missing: No automated test found
- Manual: Requires manual testing (complex UI, external integrations)

**Report:** Use standard template. Summary: overall coverage %, criteria/plans breakdown, test type distribution. Feature Coverage: per-feature with progress bars, covered/partial/missing lists. Detailed mode: all mappings, test names, file paths. Summary mode: stats, critical gaps only.

**Update Progress Tracker:** Mark "Functional test coverage calculated" as complete and update timestamp.

**Store:** validation_results.functional_coverage_analysis

**Requirements:** 3.2, 3.3, 4.1

---

## Stage 5: Non-Functional Test Coverage Analysis

**Objective:** Validate non-functional requirements have corresponding tests.

**CRITICAL:** This stage identifies quality attribute gaps that functional tests miss (performance, security, reliability, scalability).

Read the Stage 5 section of `references/stage-details.md` when you reach this stage; it holds the NFR document lookup, the NFR-to-test-type mapping, the NFR test file patterns, and the coverage and gap rules.

**Report:** Use standard template. Summary: NFR coverage by category, total NFR coverage %. NFR Coverage by Category: table with category, total, covered, missing, coverage %. Critical NFR Gaps: list with NFR ID, requirement, missing test type, impact. Warning NFR Gaps: list with wrong test types. Recommendations: specific test implementations needed. Detailed mode: all NFRs with test mapping. Summary mode: category coverage, critical gaps.

**Update Progress Tracker:** Mark "Non-functional test coverage analyzed" as complete and update timestamp.

**Store:** validation_results.nfr_coverage_analysis

**Requirements:** 4.2, 4.3

---

## Stage 6: Integration Point Analysis

**Objective:** Validate all system integration points have corresponding integration tests.

**CRITICAL:** Use subagent to extract integration points from system design. This handles varied document structures, implicit integrations, and any AWS architecture.

Read the Stage 6 section of `references/stage-details.md` when you reach this stage; it holds Steps 1 and 2 (design document lookup and the integration extraction subagent prompt) and Steps 4 to 7 (test discovery, coverage map, coverage calculation, gap rules). Run Steps 1 and 2 from there, then Step 3 below, then Steps 4 to 7.

**Step 3: Validate Extraction**

After subagent completes:

1. Review extracted integration points for completeness
2. Check against architecture diagram (if available)
3. Identify any missing integrations
4. If unclear integrations found, ask user for clarification

**Report:** Use standard template. Summary: integration coverage by type, total integration coverage %. Integration Coverage by Type: table with type, total, covered, partial, missing, coverage %. Critical Integration Gaps: list with integration point, source, target, missing test, impact. Warning Integration Gaps: list with partial coverage, mock usage. Recommendations: specific integration tests needed with test approach. Detailed mode: all integration points with test mapping, error scenario coverage. Summary mode: type coverage, critical gaps.

**Update Progress Tracker:** Mark "Integration points analyzed" as complete and update timestamp.

**Store:** validation_results.integration_point_analysis

**Requirements:** 4.4, 4.5

---

## Stage 7: Gap Identification

**Objective:** Identify coverage gaps and categorize by severity using Kiro subagent-powered code analysis. Enhanced with negative test case analysis.

**CRITICAL:** Use Kiro's `invokeSubAgent` tool for detailed code analysis. This enables parallel analysis of different code types and provides file-level specificity.

**Subagent-Powered Analysis:**

Use the `invokeSubAgent` tool with the `general-task-execution` agent to analyze code in parallel.

Read `references/gap-identification.md` when you reach this stage and before classifying gaps; it holds Steps 1 and 2 (code directory detection and the four subagent prompts), the gap classification heuristics, the recommendation guidance, a worked gap entry, and the subagent usage note. Run Steps 1 and 2 from there, then Step 3 below, then the classification.

**Step 3: Consolidate Subagent Results**

After all subagents complete:

1. Parse structured output from each subagent
2. Merge recommendations into unified gap list
3. Deduplicate overlapping recommendations
4. Prioritize by severity and testing philosophy alignment
5. Group by feature and test type
6. Add subagent attribution to track source

**Report:** Use standard template. Summary: gap counts by severity, manual test count, subagent usage. Critical Gaps: list with feature, criterion, impact, recommendation, file paths (from subagent analysis). Warning Gaps: list with improvement suggestions. Manual Testing Requirements: detailed procedures with steps. Detailed mode: all gaps, example tests, full procedures, subagent attribution. Summary mode: counts, critical gaps, high-priority manual tests.

**Update Progress Tracker:** Mark "Gaps identified (with subagent analysis)" as complete and update timestamp.

**Store:** validation_results.gap_analysis

**Requirements:** 4.2, 4.3, 5.1, 5.2

---

## Stage 8: Pattern Analysis

**Objective:** Analyze test patterns and quality indicators: structure (naming, organization, setup and cleanup, assertions), quality indicators (assertions per test, independence, mock use, test data), anti-patterns (tests of implementation details, flaky tests, tests over 50 lines, missing assertions, commented-out tests, the wrong test type for the scenario) and best practices found.

Score quality from 0 to 100 as four parts of 0 to 25 each (structure, independence, assertions, patterns): Excellent 80 and up, Good 60 to 79, Fair 40 to 59, Poor below 40. Rate each existing test High, Medium or Low value for the testing philosophy Stage 0 chose, and list the low-value tests worth removing or refactoring.

Read Stage 8 in `references/pattern-and-readiness.md` when you reach this stage; it has the full indicator and anti-pattern lists, the test-value examples and the report format.

**Update Progress Tracker:** Mark "Pattern analysis complete" as complete and update the timestamp.

**Store:** validation_results.pattern_analysis

---

## Stage 9: Readiness Assessment (Readiness Mode Only)

**Objective:** Evaluate release readiness from test coverage and quality. Skip this stage in Coverage mode.

Apply the coverage thresholds for the testing model Stage 0 chose:

| Model | Required coverage |
|---|---|
| Trophy (frontend) | critical user flows 100% integration; high-priority features 90% integration; complex business logic 80% unit; critical journeys 100% E2E |
| Pyramid (backend) | business logic 90% unit; service layer 80% integration; critical API workflows 100% E2E; utility functions 80% unit |
| Hybrid (serverless) | Lambda handlers 85% unit; AWS service integration 80% integration; API workflows 90% E2E |
| Microservices | service logic 85% unit; service integration 75% integration; inter-service contracts 100% contract; critical workflows 90% E2E |

The quality gates are: no failing tests, no critical gaps, test distribution within ±15% of the philosophy, test quality score of 60 or more, security tests passing, performance tests within the SLA, and high-value tests present for critical features.

- Ready: every gate passed and coverage meets the thresholds.
- At Risk: minor gaps, coverage slightly below a threshold, or quality concerns.
- Not Ready: critical gaps, failing tests, or coverage well below a threshold.

Read Stage 9 in `references/pattern-and-readiness.md` before you assign the readiness status; it has the risk levels and the release checklist.

**Update Progress Tracker:** Mark "Readiness assessment complete" as complete and update the timestamp.

**Store:** validation_results.readiness_assessment

---

## Stage 10: Risk Evaluation (Readiness Mode Only)

**Objective:** Evaluate the risks of the identified gaps. Skip this stage in Coverage mode.

Group risks as technical, business and operational. Score each as probability times impact, rank them Critical (above 70), High (50 to 70), Medium (30 to 50) or Low (below 30), and give each High or Critical risk an immediate action, a short-term mitigation and a long-term fix. Read Stage 10 in `references/pattern-and-readiness.md` before you score the risks; it has the probability and impact scales, the risk lists and the report format.

**Update Progress Tracker:** Mark "Risk evaluation complete" as complete and update the timestamp.

**Store:** validation_results.risk_evaluation

---

## Final Report Generation

After completing mode-specific stages, finalize the consolidated report:

**Executive Summary:** Overall coverage, readiness status (if applicable), critical gaps count, manual tests required.

**Validation Results:** Include completed stages based on mode (Coverage: 0, 1, 2, 3, 4, 5, 6, 7, 8, or 0, 1, 2, 4, 7, plus 5 and 6 when Stage 1 recorded the matching document, on the lightweight fallback | Readiness: 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10).

**Consolidated Recommendations:** Critical actions (must fix), warnings (should fix), manual testing requirements, quality improvements.

**Next Steps:** Mode-specific guidance (Coverage: address gaps, align distribution with philosophy after a full run, implement recommended test types | Readiness: fix blocking issues, complete checklist, ensure test distribution alignment).

**Update Progress Tracker:** Mark "Report finalized" as complete and update timestamp.

**Report Location:** Confirm file saved at user-specified path: `[output_file_path]`

Print the final output message from `references/report-templates.md`.

**Requirements:** 9.1, 9.2, 9.3

---

## Usage Examples

The three worked examples are in `references/usage-examples.md`.

---

## Output Formats

The coverage and readiness report formats are in `references/report-templates.md`.

---

## Limitations and lessons

**Known Limitations:**

- Test discovery relies on common naming patterns
- Requirement reference extraction depends on comment format
- Manual test identification requires explicit markers
- Test case count accuracy depends on test runner output parsing
- File count vs test case count distinction must be clear in reports
- Subagent analysis requires Kiro environment (falls back to pattern-based otherwise)

**Critical Lessons Learned:**

- **Always run test suite** to get accurate test case counts
- **Test files ≠ test cases** - a single file may contain 10-50 tests
- **Use test runner output** as source of truth, not file system scanning
- **Example:** 123 test files = 1,236 test cases (10x difference)
- **Classification matters:** Different definitions of "integration test" lead to different distributions

---

## Quality Gate

**CRITICAL (must fix):**

- Happy path for core user journeys has no test coverage
- Error handling paths have no tests
- Security-sensitive operations (auth, data access) have no tests

**IMPORTANT (should fix):**

- Edge cases and boundary conditions not tested
- Integration tests missing for external service dependencies
- Performance tests missing for operations with SLA targets

**SUGGESTION:**

- Could add contract tests for API boundaries
- Could identify flaky test patterns in existing suite

Present findings as: CRITICAL → IMPORTANT → SUGGESTION. Ask: "Fix these issues? [y/n]" — unless `scope_confirmed` is true, in which case report all the findings and leave fixing to the caller, without asking.
