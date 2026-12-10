---
name: e2e-test-strategy
description: 'Plans E2E tests from a gap analysis and user stories as a P0-P3 matrix. Use when asked which end-to-end tests to write first, to plan E2E coverage for a release, or to turn a coverage gap report into a prioritized test plan.'
version: 1.0.1
tags: [skill, e2e-testing, test-strategy, quality-assurance, planning]
---

# E2E Test Strategy

## Overview

Generates a prioritized E2E test strategy based on test gap analysis, user stories, and system architecture. Produces a test matrix with P0 (critical path), P1 (core features), P2 (edge cases), and P3 (nice-to-have) classifications.

To read a reference file named below, call `get_skill` with the name `e2e-test-strategy/references/<file>.md`, or open the file next to this SKILL.md.

## Usage

Use this skill when:

- Planning E2E tests after coverage gap analysis
- Deciding which user journeys to automate first
- Selecting a test framework based on technology stack

## Core Concepts

### Priority Classification

P0 (critical path — must not fail), P1 (core features — high business value), P2 (edge cases — important but not blocking), P3 (nice-to-have — low risk if deferred).

### Execution Strategy

Recommends sequential, parallel, or hybrid execution based on test dependencies and CI/CD pipeline constraints.

## Execution

When this skill is activated, use the following as your full instruction set for generating the E2E test strategy. Apply the Quality Gate at the end before presenting output to the user.

---

# E2E Test Strategy Planner (Maker)

## Purpose

Analyze test gap analysis output, Phase 1 user stories, Phase 2 architecture design, and Phase 3 implementation plans to generate strategic end-to-end testing recommendations. Create prioritized E2E test matrices based on change type (enhancement/bug/security), release type (major/minor/patch), and business impact. Focus on information aggregation, planning, and option evaluation rather than test implementation, helping teams make informed decisions about E2E test coverage and execution approaches.

## Prerequisites

If a calling SOP supplied paths for any artifact below, or for the output file, You MUST use those values and skip the corresponding prompt. Ask only for what the caller did not supply.

Required artifacts:

1. **Test Gap Analysis**: Output from Test Gap Analyzer (Checker) prompt
   - Location: `testing-quality-assurance/outputs/test-gap-analysis.md`
   - Contains: Coverage analysis, identified gaps, testing philosophy, distribution analysis (none if its Report type is `lightweight fallback`: ask for a full run first)

2. **Phase 1 - Requirements & Planning**: User stories with acceptance criteria
   - Location: `requirements-planning/outputs/user-stories.md`
   - Contains: Business requirements, user journeys, acceptance criteria

3. **Phase 2 - Design & Architecture**: System design and architecture
   - Location: `design-architecture/outputs/system-design.md`
   - Contains: Architecture overview, integration points, data flows

4. **Phase 3 - Implementation & Development**: Feature plans and implementation guides
   - Location: `implementation-development/outputs/feature-plan.md`
   - Contains: Implementation approach, technical decisions, code structure

5. **Change Context**: Change type and release type
   - Change Type: enhancement | bug | security
   - Release Type: major | minor | patch

## Execution Flow

Follow stages sequentially:

1. **Context Gathering**: Load and parse all required artifacts
2. **Gap Analysis Review**: Extract E2E-relevant gaps from test gap analysis
3. **User Journey Mapping**: Identify critical user journeys from requirements
4. **Integration Point Analysis**: Extract integration points from architecture
5. **Change Impact Assessment**: Evaluate change type and release type impact
6. **E2E Test Candidate Identification**: Determine which flows need E2E tests
7. **Prioritization Matrix Generation**: Apply scoring model for priority ranking
8. **Strategy Recommendations**: Generate execution approach and test data strategy
9. **Report Generation**: Create comprehensive E2E test strategy document

---

## Stage 1: Context Gathering

**Objective:** Load and validate all required artifacts.

Ask the user once, upfront, for anything the caller did not already supply. If a calling SOP passed the output path, the gap analysis, the user stories, the system design, the feature plan, the change type or the release type, use those values and do not ask for them. The inputs are: output file location, test gap analysis, user stories, system design, feature plan, change type (enhancement, bug or security), release type (major, minor or patch), and optionally the code location.

Check that every required path exists and is readable, that the change type and release type are valid, and that the output path is writable. When a file is missing, name it, list likely locations and offer to search the workspace.

Read Stage 1 in `references/stage-details.md` when you reach this stage; it has the full request text, the missing-file messages and the configuration summary format.

**Store:** artifact_paths, change_type, release_type, output_file_path, code_location

---

## Stage 2: Gap Analysis Review

**Objective:** Extract E2E-relevant gaps and existing E2E test coverage from test gap analysis.

**Parse Test Gap Analysis:**

Extract the following sections:

1. **Testing Philosophy Analysis**
   - Architecture type (frontend/backend/serverless/microservices/full-stack)
   - Recommended testing model (pyramid/trophy/hybrid)
   - Expected E2E test distribution percentage
   - Current E2E test distribution percentage
   - Alignment status

2. **Current E2E Test Coverage**
   - Total E2E test cases (not just files - run test suite to get accurate count)
   - E2E test files and locations
   - User journeys currently covered by E2E tests
   - E2E test status (passing/failing)
   - **CRITICAL:** Distinguish between test files and test cases (1 file may contain 10-50 tests)

3. **Identified E2E Gaps**
   - Critical gaps requiring E2E tests
   - Warning gaps suggesting E2E tests
   - Manual testing requirements that could be automated with E2E tests

4. **Coverage by Epic/Feature**
   - Which features have E2E coverage
   - Which features lack E2E coverage
   - Priority of uncovered features

**CRITICAL: Test Counting Best Practices**

When analyzing test coverage:

- **Always use test runner output** as source of truth (not file system scanning)
- **Test files ≠ test cases** - a single file may contain 10-50 individual tests
- **Run test suite** to get accurate test case counts (e.g., `npm test`, `pytest --collect-only`)
- **Example:** 123 test files = 1,236 test cases (10x difference)
- **Classification matters:** Different definitions of "integration test" lead to different distributions
- **Report both metrics:** Test files AND test cases for clarity

**Build E2E Gap Map:**

Structure: `{ feature, user_journey, current_e2e_status, gap_severity, recommendation, estimated_effort }`

**Output:** `Gap Analysis Parsed: [N] E2E gaps identified | [M] existing E2E test files | [P] existing E2E test cases | [Q]% current E2E coverage`

**Store:** e2e_gaps, existing_e2e_test_files, existing_e2e_test_cases, current_e2e_coverage, testing_philosophy

---

## Stage 3: User Journey Mapping

**Objective:** Identify critical user journeys from the user stories that are candidates for E2E testing.

Parse the stories, then identify multi-step workflows, critical business flows and cross-feature interactions. Build a journey map (name, steps, actors, systems touched, business impact) and classify each journey by complexity: simple (3 to 5 steps), moderate (6 to 10) or complex (11 or more).

Read Stage 3 in `references/stage-details.md` when you reach this stage; it has the parsing rules, a worked journey and the complexity examples.

**Output:** `User Journeys Mapped: [N] journeys identified | [M] critical | [P] high | [Q] medium`

**Store:** user_journeys, journey_complexity_map

---

## Stage 4: Integration Point Analysis

**Objective:** Extract integration points from Phase 2 architecture that require E2E validation.

**Parse System Design:**

Extract from architecture document:

1. **Architecture Overview**
   - System components (frontend, backend, database, external services)
   - Component interactions
   - Data flow patterns

2. **Integration Points**
   - Frontend → Backend API
   - Backend → Database
   - Backend → External Services (payment, email, auth)
   - Backend → AWS Services (S3, DynamoDB, SQS, SNS)
   - Service → Service (microservices)

3. **API Design**
   - API endpoints
   - Request/response formats
   - Authentication mechanisms
   - Error handling

4. **Data Flow**
   - User action → API call → Database → Response
   - Event-driven flows (SQS, SNS, EventBridge)
   - Batch processing flows

**Identify E2E-Critical Integration Points:**

**Critical for E2E Testing:**

- User-facing workflows (UI → API → Database → UI)
- Authentication flows (UI → Auth Service → API)
- Payment processing (UI → Payment Gateway → Backend)
- Data persistence (Create/Update → Database → Retrieve)
- External service integration (Email, SMS, third-party APIs)

**Not Critical for E2E Testing (Integration Tests Sufficient):**

- Internal service-to-service calls (covered by integration tests)
- Database query optimization (covered by integration tests)
- Caching mechanisms (covered by integration tests)
- Background job processing (covered by integration tests)

**Map Integration Points to User Journeys:**

For each user journey, identify which integration points are exercised:

```
Journey: User Login and Task Creation
Integration Points:
  - Frontend → API Gateway → Lambda Authorizer → Cognito (authentication)
  - Frontend → API Gateway → Lambda → DynamoDB (task creation)
  - Lambda → CloudWatch Logs (audit logging)
```

**Output:** `Integration Points Analyzed: [N] total | [M] critical for E2E | [P] covered by integration tests`

**Store:** integration_points, e2e_critical_integrations, journey_integration_map

---

## Stage 5: Change Impact Assessment

**Objective:** Evaluate how change type and release type affect E2E testing strategy.

**Change Type Impact:**

**Enhancement:**

- New features require E2E tests for new user journeys
- Modified features require E2E regression tests
- Focus: Validate new functionality works end-to-end
- Priority: Medium to High (depends on feature criticality)

**Bug Fix:**

- Bugs in user-facing workflows require E2E regression tests
- Bugs in backend logic may only need integration tests
- Focus: Prevent regression of the bug
- Priority: High (if bug affected critical user journey)

**Security Fix:**

- Security issues in authentication/authorization require E2E tests
- Security issues in data handling require E2E validation
- Focus: Validate security controls work end-to-end
- Priority: Critical (security cannot be compromised)

**Release Type Impact:**

**Major Release (X.0.0):**

- Breaking changes require full E2E regression suite
- New features require E2E tests for all new journeys
- Focus: Validate entire system works after major changes
- E2E Test Count: High (full regression + new features)

**Minor Release (X.Y.0):**

- New features require E2E tests for new journeys
- Existing features require targeted E2E regression tests
- Focus: Validate new features + critical existing journeys
- E2E Test Count: Medium (targeted regression + new features)

**Patch Release (X.Y.Z):**

- Bug fixes require E2E tests for affected journeys
- No new features, minimal E2E test additions
- Focus: Validate bug fix + critical existing journeys
- E2E Test Count: Low. Add only the tests for the fixed journey (one to a few), and defer every other candidate to the next release, whatever its score.

**Calculate Change Impact Score:**

```
Change Impact Score = (Change Type Weight × 0.6) + (Release Type Weight × 0.4)

Change Type Weights:
- Security: 10
- Bug (critical user journey): 8
- Bug (non-critical): 5
- Enhancement (critical feature): 7
- Enhancement (non-critical): 4

Release Type Weights:
- Major: 10
- Minor: 6
- Patch: 3

Impact Score Ranges:
- Critical (8-10): Full E2E regression + new tests
- High (6-7.9): Targeted E2E regression + new tests
- Medium (4-5.9): Affected journeys + smoke tests
- Low (1-3.9): Smoke tests only
```

**Output:** `Change Impact: [Score] | Change Type: [type] | Release Type: [type] | Impact Level: [Critical/High/Medium/Low]`

**Store:** change_impact_score, impact_level

---

## Stage 6: E2E Test Candidate Identification

**Objective:** Determine which user journeys and integration points require E2E tests.

Include critical user journeys, high-risk integration points and regulatory or compliance requirements as must-have, and high-business-impact flows as should-have. Exclude simple CRUD operations, internal service interactions, UI-only interactions and background processes: integration or component tests are enough for them. Build a candidate list with an ID, the journey or integration point, why it needs E2E, its risk and its dependencies.

For each candidate, name the cheapest test level that proves it. Test the rule inside a flow (payment retry, authorization, saved data) with API or integration tests, and keep the browser test to the journey itself. Add a "Level" column to the matrix.

Read Stage 6 in `references/stage-details.md` when you reach this stage; it has the selection criteria in full and a worked candidate.

**Output:** `🎯 E2E Candidates Identified: [N] candidates | [M] critical | [P] high | [Q] medium`

**Store:** e2e_candidates

---

## Stage 7: Prioritization Matrix Generation

**Objective:** Apply scoring model to rank E2E test candidates by priority.

**Prioritization Scoring Model:**

```
Priority Score = (Business Impact × 0.4) + (Technical Risk × 0.3) + (Change Type Weight × 0.3)

Business Impact (0-10):
- Critical user journey (authentication, payment, core transaction): 10
- High-value feature (revenue-generating, customer-facing): 7
- Standard feature (supporting functionality): 4
- Edge case or low-usage feature: 1

Technical Risk (0-10):
- Security-related (authentication, authorization, encryption): 10
- Data integrity (create, update, delete operations): 8
- External service integration (payment, email, third-party API): 6
- UI-only interaction (no backend risk): 3

Change Type Weight (0-10):
- Security fix: 10
- Bug fix (critical journey): 7
- Enhancement (critical feature): 5
- Enhancement (non-critical): 2

Priority Score Ranges:
- P0 (Critical): 8.0-10.0
- P1 (High): 6.0-7.9
- P2 (Medium): 4.0-5.9
- P3 (Low): 0-3.9
```

**Calculate Priority Scores:**

For each E2E test candidate:

1. Assign Business Impact score (0-10)
2. Assign Technical Risk score (0-10)
3. Assign Change Type Weight (0-10)
4. Calculate Priority Score using formula
5. Assign Priority Level (P0/P1/P2/P3)

**Example Calculation:**

```
E2E-001: User Login and Task Creation
- Business Impact: 10 (critical user journey)
- Technical Risk: 10 (authentication + data persistence)
- Change Type Weight: 5 (enhancement)
- Priority Score: (10 × 0.4) + (10 × 0.3) + (5 × 0.3) = 4.0 + 3.0 + 1.5 = 8.5
- Priority Level: P0 (Critical)
```

**Generate Prioritization Matrix:**

Create table with all E2E test candidates ranked by priority score:

| Priority | Test ID | User Journey        | Business Impact | Technical Risk | Change Weight | Score | Effort |
| -------- | ------- | ------------------- | --------------- | -------------- | ------------- | ----- | ------ |
| P0       | E2E-001 | Login + Create Task | 10              | 10             | 5             | 8.5   | 3-4h   |
| P0       | E2E-002 | Payment Checkout    | 10              | 9              | 5             | 8.2   | 4-6h   |
| P1       | E2E-003 | Search + Filter     | 7               | 6              | 5             | 6.1   | 2-3h   |
| P2       | E2E-004 | Profile Update      | 4               | 8              | 2             | 4.6   | 2-3h   |

**Group by Priority Level:**

- **P0 (Critical)**: Must implement before release
- **P1 (High)**: Should implement before release
- **P2 (Medium)**: Implement if time permits
- **P3 (Low)**: Defer to future release

**Output:** `Prioritization Complete: [N] P0 | [M] P1 | [P] P2 | [Q] P3`

**Store:** prioritization_matrix, priority_groups

---

## Stage 8: Strategy Recommendations

**Objective:** Generate the execution approach, test data strategy and environment recommendations.

- Execution order: P0 first, then P1, then P2.
- Execution strategy by suite size: under 10 E2E tests run sequentially; 10 to 30 run hybrid (critical path sequential, features in parallel); over 30 run in parallel with test groups.
- Test data: static data for read-heavy tests, dynamic data for write-heavy tests, hybrid for mixed. State how data is created, cleaned up and isolated.
- Environment: serverless suggests a dedicated E2E environment, containerized suggests ephemeral environments, traditional hosting suggests a shared staging environment. List the required configuration.
- Timing: pre-merge, post-merge, pre-deployment, post-deployment smoke tests (P0 only), and a scheduled full run.
- Framework by architecture: Playwright for a frontend, Postman or Newman for a REST API, Playwright or Postman against real endpoints plus LocalStack for serverless, Playwright and Postman for full-stack.

Read Stage 8 in `references/stage-details.md` when you reach this stage; it has the options, trade-offs and configuration checklists behind each choice.

**Output:** `✅ Strategy Recommendations Generated: Execution approach | Test data strategy | Environment recommendations | Framework recommendations`

**Store:** execution_strategy, test_data_strategy, environment_recommendations, framework_recommendations

---

## Stage 9: Report Generation

**Objective:** Create E2E test strategy document with all analysis and recommendations, including detailed test specifications in appendix.

Open `references/report-template.md` (relative to this file) when you write the Stage 9 report.

**Save Report:**

Write report to user-specified output file path.

**IMPORTANT: Appendix Content**

The appendix provides detailed, implementation-ready test specifications that teams can use directly. Each test specification includes:
- Complete test steps with expected results
- Specific assertions to validate
- Test data structures
- Setup and cleanup procedures
- Troubleshooting guidance

This level of detail enables QA engineers to implement tests without additional planning, while the main report provides strategic overview for stakeholders.

**Final Output Message:**
```

✅ E2E Test Strategy Complete!

Report saved to: [output_file_path]
Analysis Duration: [X] seconds

Summary:

- E2E Test Candidates: [N]
- P0 (Critical): [M] tests ([X] hours)
- P1 (High): [P] tests ([Y] hours)
- Total Estimated Effort: [Z] hours ([W] developer days)

Recommended Strategy:

- Execution: [Sequential/Parallel/Hybrid]
- Test Data: [Static/Dynamic/Hybrid]
- Environment: [Dedicated/Shared/Ephemeral]
- Framework: [Playwright/Cypress/Postman]

Next Steps:

1. Review and approve strategy
2. Set up test environment
3. Implement P0 tests (Week 1)
4. Implement P1 tests (Week 2)
5. Integrate with CI/CD

```

---

## Quality Gate

**CRITICAL (must fix):**
- P0 tests not defined for critical user journeys
- No execution strategy (sequential vs parallel) documented
- Test environment requirements not specified

**IMPORTANT (should fix):**
- Test data strategy not defined (how to seed, how to clean up)
- No CI/CD integration plan for automated test runs
- Framework selection not justified against team experience

**SUGGESTION:**
- Could add visual regression tests for UI-heavy flows
- Could define retry strategy for flaky network-dependent tests

Present findings as: CRITICAL → IMPORTANT → SUGGESTION. Ask: "Fix these issues? [y/n]" — unless `scope_confirmed` is true, in which case report all the findings and leave fixing to the caller, without asking.
