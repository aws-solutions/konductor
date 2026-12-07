# Context gathering and artifact parsing (stages 1 and 2)

Detail for Stage 1 and Stage 2 of `SKILL.md`. Read the stage you are on. The caller-supplied-path rule and the output-path rule are also in `SKILL.md`, and they win.

## Stage 1: Mode Selection & Context Gathering

**Objective:** Determine analysis mode, locate artifacts, gather preferences, and get output file location.

**CRITICAL: Use Current Date** - Always use the actual current date/time when generating reports.

**CRITICAL: Output File Location**

**If a calling SOP supplied an output path or `output_dir`, use it and do not ask.** Only when no caller supplied one, ask the user:

"Where would you like me to save the test gap analysis report? Please provide the full file path (e.g., `test-analysis-reports/coverage-2025-01-15.md` or `docs/testing/gap-analysis.md`)."

**Once you have the file path:**

1. Validate the path is writable
2. Create the report file at the specified location
3. Include a progress tracker at the top of the file
4. Update the progress tracker as you complete each stage
5. Save incremental progress so work is not lost

**Mode Detection:** Analyze request for keywords:

- Coverage: "test coverage", "what's tested", "coverage gaps", "test analysis"
- Readiness: "release ready", "pre-release", "readiness report", "can we ship"

If ambiguous, ask: "Which analysis mode? (coverage/readiness)" with descriptions. Default: coverage.

**Locate Artifacts:**

Before searching, check what the caller supplied. If a calling SOP passed `stories_file`, `design_file`, `nfr_file`, `test_plan_file`, `source_dir`, `test_dir`, or `output_dir`, You MUST use those values and skip the corresponding search below. A caller that collects its artifacts under its own output directory knows where they are; searching would find nothing and stall on a prompt. Search only for what the caller did not supply. On the lightweight fallback path (see Scope and fallback), do not ask the user for a path for items 3 and 4: record the NFR document or the system-design document as absent in `artifact_paths`, because the fallback's stage list depends on which of the two Stage 1 located.

1. **Acceptance Criteria**: Check common locations:
   - `requirements-planning/outputs/user-stories.md`
   - `requirements/user-stories.md`
   - `docs/requirements/user-stories.md`
   - `user-stories.md`

   If not found, ask user for path.

2. **Test Plans**: Check common locations:
   - `implementation-development/outputs/test-strategy.md`
   - `implementation/test-strategy.md`
   - `docs/testing/test-strategy.md`
   - `test-strategy.md`

   If not found, ask user for path.

3. **Non-Functional Requirements**: Check common locations:
   - `design-architecture/outputs/non-functional-requirements.md`
   - `design/non-functional-requirements.md`
   - `docs/design/nfr.md`
   - `quality-requirements.md`
   - `nfrs.md`

   If not found, ask user for path.

4. **System Design**: Check common locations:
   - `design-architecture/outputs/system-design.md`
   - `design/system-design.md`
   - `docs/design/architecture.md`
   - `technical-design.md`
   - `architecture.md`

   If not found, ask user for path.

5. **Test Directories**: Auto-detect common patterns:
   - `tests/`, `test/`, `__tests__/`, `spec/`, `specs/`

   If not found, ask user for paths.

Validate all paths exist and are readable.

**Gather Preferences:**

1. Analysis Depth: "Detailed analysis?" (yes/no, default: no) → Yes: all tests, examples, recommendations | No: summary only
2. Test Types: "Which test types to analyze?" (unit/integration/e2e/all, default: all)

**Output:** `✅ Configuration: Mode: [mode] | Depth: [level] | Types: [types] | Report: [file_path]`

Store: mode, analysis_depth, test_directories, artifact_paths, output_file_path

**Requirements:** 1.1, 1.2

---

## Stage 2: Artifact Collection & Parsing

**Objective:** Load and parse acceptance criteria, test plans, and test files.

**Parse Acceptance Criteria:**

- Extract from user stories: requirement ID, acceptance criteria list, priority
- Build structure: `{ requirementId, userStory, acceptanceCriteria: [{ id, text, priority }] }`
- Criteria IDs: requirement + item (e.g., "1.1", "1.2")

**Parse Test Plans:**

- Extract from test strategy: test plan ID, type (unit/integration/e2e), description, requirements coverage
- Build structure: `{ planId, type, description, requirementRefs, testCases: [{ id, description, steps }] }`
- Identify test types and expected coverage

**Discover Test Files:**

**CRITICAL: Run Test Suite for Accurate Counts**

**Step 1: Execute Test Runner**

Run the project's test command to get accurate test counts:

```bash
# For JavaScript/TypeScript projects
npm run test 2>&1 | tee test-output.log

# For Python projects
pytest --collect-only

# For Java projects
mvn test -DskipTests=false

# For Go projects
go test -v ./...
```

**Extract Test Metrics from Output:**

- Total test files
- Total test cases (individual tests)
- Passed/failed counts
- Test duration
- Coverage percentage (if available)

**IMPORTANT:** Test FILES ≠ Test CASES

- A single test file may contain 10-50 test cases
- Always use test case count from test runner, not file count
- Example: 123 test files = 1,236 test cases

**Step 2: Discover Test File Patterns**

Scan test directories for common test file patterns:

**JavaScript/TypeScript:**

- `*.test.ts`, `*.test.tsx`, `*.test.js`, `*.test.jsx`
- `*.spec.ts`, `*.spec.tsx`, `*.spec.js`, `*.spec.jsx`
- `*.cy.ts`, `*.cy.js` (Cypress E2E)
- `*.e2e.ts`, `*.e2e.js` (E2E tests)

**Python:**

- `*_test.py`, `test_*.py`

**Java:**

- `*Test.java`, `*Tests.java`

**Go:**

- `*_test.go`

Group by type based on directory structure or naming:

- Unit: `unit/`, `__tests__/unit/`, `*.unit.test.*`, `*.unit.spec.*`
- Integration: `integration/`, `__tests__/integration/`, `*.integration.test.*`, `*.int.test.*`
- E2E: `e2e/`, `__tests__/e2e/`, `*.e2e.test.*`, `*.cy.*`, `cypress/`, `playwright/`, `tests/e2e/`

**Step 3: Parse Test Files**

Extract test metadata:

- Test name, describe blocks, test assertions
- Coverage comments: `// Tests: AC-1.1`, `// Covers: Req 2.3`
- Test patterns: `describe()`, `it()`, `test()`, `expect()`, `assert()`
- Build structure: `{ file, testName, type, requirementRefs, assertions, status }`

Apply error handling patterns for missing files, malformed tests, invalid formats.

**Step 4: Build Coverage Map**

Combine parsed data per feature. Calculate initial stats using test case counts from test runner.

**Report:** `Parsing Complete: [N] criteria | [M] test plans | [P] test files | [Q] test cases discovered`

**Example Output:**

```
Test Discovery Results:
- Test Files: 123 files
- Test Cases: 1,236 individual tests
- Test Suites: 8 packages
- Duration: 32.98s
- Status: 1,236 passed
```

**Update Progress Tracker:** Mark "Artifacts parsed" as complete and update timestamp.

**Store:** features_map, test_coverage_map, parsing_errors, nfr_map, integration_points_map

**Requirements:** 2.1, 2.2, 3.1

---
