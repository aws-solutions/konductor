# E2E test strategy: stage details

Detail for Stages 1, 3, 6 and 8 of `SKILL.md`. Read the section of the stage you are on. The rules that decide the output (what the caller supplies, what to include, which execution strategy to recommend) are summarized in `SKILL.md`, and `SKILL.md` wins on any difference.

## Stage 1: Context Gathering

**Objective:** Load and validate all required artifacts.

**CRITICAL: Ask User for All File Locations Upfront**

Before starting analysis, gather all required information from the user in a single interaction:

**Ask the user for anything the caller did not already supply. If a calling SOP passed the output path, the gap analysis, the user stories, the system design, the feature plan, the change type, or the release type, use those values and skip the corresponding question. Ask nothing when all of them were supplied — a delegated run may have no human present to answer. Where a caller supplies none of the optional context, treat Feature Plan as absent, Change Type as `enhancement`, and Release Type as `minor` rather than blocking — both are in-enum, so Stage 1 validation passes and Stage 5 has a defined weight to score against.**

```
To generate your E2E test strategy, I need the following information:

1. **Output File Location** (Required)
   Where should I save the E2E test strategy report?
   Example: testing-quality-assurance/outputs/e2e-test-strategy.md

2. **Test Gap Analysis** (Required)
   Path to your test gap analysis report:
   Example: testing-quality-assurance/outputs/test-gap-analysis.md

3. **User Stories** (Required)
   Path to your user stories document:
   Example: requirements-planning/outputs/user-stories.md

4. **System Design** (Required)
   Path to your system design document:
   Example: design-architecture/outputs/system-design.md

5. **Feature Plan** (Required)
   Path to your feature plan document:
   Example: implementation-development/outputs/feature-plan.md

6. **Change Type** (Required)
   What type of change is this? (enhancement/bug/security)

7. **Release Type** (Required)
   What type of release is this? (major/minor/patch)

8. **Code Location** (Optional)
   Where is your application code located?
   Example: src/, lambda/, services/
   Note: This helps understand code structure but is not required for strategy planning

Please provide these paths and I'll generate your E2E test strategy.
```

**Validate User Input:**

After receiving user input:

1. **Validate Required Paths:**
   - Check that all required file paths exist and are readable
   - Report any missing or inaccessible files
   - Ask user to correct invalid paths

2. **Validate Change Context:**
   - Ensure change type is one of: enhancement, bug, security
   - Ensure release type is one of: major, minor, patch
   - Ask user to clarify if invalid values provided

3. **Validate Output Path:**
   - Check that output directory exists or can be created
   - Ensure output file path is writable
   - Suggest alternative if path is invalid

**Handle Missing Files:**

If any required file is missing or inaccessible:

```
❌ Cannot find required file: [file_path]

Please verify the path and provide the correct location.

Common locations to check:
- [List 3-4 common locations based on file type]

Or provide the full path to the file.
```

**Fallback Strategy:**

If user is unsure of file locations, offer to search:

```
I can search for these files in your workspace. Would you like me to:
1. Search for files matching common patterns
2. List directories so you can identify the correct paths
3. Proceed with the paths you've provided

Which would you prefer?
```

**Output After Validation:**

```
✅ Configuration Complete

Required Artifacts:
- Test Gap Analysis: [path] ✅
- User Stories: [path] ✅
- System Design: [path] ✅
- Feature Plan: [path] ✅

Change Context:
- Change Type: [enhancement/bug/security]
- Release Type: [major/minor/patch]

Optional Context:
- Code Location: [path or "Not provided"]

Output:
- Report Location: [output_file_path]

Starting E2E test strategy analysis...
```

**Store:** artifact_paths, change_type, release_type, output_file_path, code_location

---

## Stage 3: User Journey Mapping

**Objective:** Identify critical user journeys from Phase 1 requirements that are candidates for E2E testing.

**Parse User Stories:**

Extract from each user story:

- User story ID and title
- User persona (who performs the journey)
- User goal (what they want to accomplish)
- Acceptance criteria (success conditions)
- Priority (P0/P1/P2)
- Business value/impact

**Identify User Journeys:**

A user journey is a sequence of user actions to accomplish a goal. Look for:

**Multi-Step Workflows:**

- Login → Dashboard → Action → Confirmation
- Search → Filter → Select → Details → Action
- Create → Edit → Submit → Review → Approve

**Critical Business Flows:**

- User registration and onboarding
- Authentication and authorization
- Core business transactions (purchase, booking, submission)
- Data creation and modification workflows
- Payment and checkout processes

**Cross-Feature Interactions:**

- Workflows spanning multiple features
- Workflows requiring multiple user roles
- Workflows with external system dependencies

**Build User Journey Map:**

For each journey:

- Journey ID (e.g., UJ-001)
- Journey name (e.g., "User Login and Task Creation")
- Steps (sequence of user actions)
- User stories covered (which stories this journey validates)
- Acceptance criteria covered
- Business criticality (critical/high/medium/low)
- User persona
- Expected outcome

**Example Journey:**

```
Journey ID: UJ-001
Name: User Login and Task Creation
Steps:
  1. User navigates to login page
  2. User enters credentials
  3. User submits login form
  4. System authenticates user
  5. User redirects to dashboard
  6. User clicks "Create Task"
  7. User fills task form
  8. User submits task
  9. System creates task
  10. User sees success confirmation
User Stories: US-3.1 (Authentication), US-1.1 (Task Creation)
Acceptance Criteria: AC-3.1.1, AC-3.1.2, AC-1.1.1, AC-1.1.2
Business Criticality: Critical
Persona: Task Manager
Expected Outcome: User successfully logs in and creates a task
```

**Classify Journeys by Complexity:**

**Simple Journey (3-5 steps):**

- Single feature interaction
- No external dependencies
- Deterministic outcome
- Example: View task details

**Moderate Journey (6-10 steps):**

- Multiple feature interactions
- Some state management
- Conditional logic
- Example: Create and edit task

**Complex Journey (11+ steps):**

- Cross-feature workflows
- Multiple user roles
- External system integration
- Conditional branching
- Example: Multi-user approval workflow

**Output:** `User Journeys Mapped: [N] journeys identified | [M] critical | [P] high | [Q] medium`

**Store:** user_journeys, journey_complexity_map

---

## Stage 6: E2E Test Candidate Identification

**Objective:** Determine which user journeys and integration points require E2E tests.

**Apply E2E Test Selection Criteria:**

**Include in E2E Test Suite:**

1. **Critical User Journeys** (Must Have E2E Tests)
   - Authentication and authorization flows
   - Core business transactions (purchase, booking, submission)
   - Data creation and modification workflows
   - Payment and checkout processes
   - User registration and onboarding

2. **High-Risk Integration Points** (Must Have E2E Tests)
   - External service integration (payment gateway, email service)
   - Authentication service integration (Cognito, Auth0)
   - Cross-system data flows (UI → API → Database → External Service)

3. **Regulatory/Compliance Requirements** (Must Have E2E Tests)
   - Audit logging workflows
   - Data encryption workflows
   - Access control workflows
   - Data residency validation

4. **High Business Impact** (Should Have E2E Tests)
   - Revenue-generating workflows
   - Customer-facing workflows
   - Workflows with high usage frequency

**Exclude from E2E Test Suite:**

1. **Simple CRUD Operations** (Integration Tests Sufficient)
   - Single-step create/read/update/delete
   - No complex business logic
   - No external dependencies

2. **Internal Service Interactions** (Integration Tests Sufficient)
   - Service-to-service calls within same system
   - Database query operations
   - Caching mechanisms

3. **UI-Only Interactions** (Component Tests Sufficient)
   - Button clicks with no API calls
   - Form validation (client-side only)
   - UI state management (no backend interaction)

4. **Background Processes** (Integration Tests Sufficient)
   - Scheduled jobs
   - Batch processing
   - Async event processing (unless user-visible outcome)

**Build E2E Test Candidate List:**

For each candidate:

- Candidate ID (e.g., E2E-001)
- User journey or integration point
- Test objective (what this E2E test validates)
- Inclusion reason (why E2E test is needed)
- User stories covered
- Acceptance criteria covered
- Integration points exercised
- Test complexity (simple/moderate/complex)
- Estimated effort (hours)

**Example Candidate:**

```
Candidate ID: E2E-001
User Journey: User Login and Task Creation
Test Objective: Validate user can authenticate and create a task end-to-end
Inclusion Reason: Critical user journey, authentication integration, data persistence
User Stories: US-3.1, US-1.1
Acceptance Criteria: AC-3.1.1, AC-3.1.2, AC-1.1.1, AC-1.1.2
Integration Points:
  - Frontend → API Gateway → Lambda Authorizer → Cognito
  - Frontend → API Gateway → Lambda → DynamoDB
Test Complexity: Moderate (8 steps)
Estimated Effort: 3-4 hours
```

**Output:** `🎯 E2E Candidates Identified: [N] candidates | [M] critical | [P] high | [Q] medium`

**Store:** e2e_candidates

---

## Stage 8: Strategy Recommendations

**Objective:** Generate execution approach, test data strategy, and environment recommendations.

**Execution Approach:**

**Test Execution Order:**

Based on priority and dependencies:

1. **Phase 1: Critical Path (P0 Tests)**
   - Execute authentication and authorization tests first
   - Then execute core business transaction tests
   - Rationale: These tests validate system is functional before testing features

2. **Phase 2: High Priority (P1 Tests)**
   - Execute high-value feature tests
   - Execute external integration tests
   - Rationale: Validate important features work correctly

3. **Phase 3: Medium Priority (P2 Tests)**
   - Execute supporting feature tests
   - Execute edge case tests
   - Rationale: Increase coverage for less critical paths

**Test Execution Strategy:**

**Sequential Execution:**

- Use when: Tests have dependencies (test B requires data from test A)
- Example: User registration → User login → User action
- Pros: Predictable, easier to debug
- Cons: Slower execution time

**Parallel Execution:**

- Use when: Tests are independent (no shared state)
- Example: Multiple user journeys with isolated test data
- Pros: Faster execution time
- Cons: Requires careful test data management

**Hybrid Execution:**

- Use when: Mix of dependent and independent tests
- Example: Run authentication tests sequentially, then run feature tests in parallel
- Pros: Balance speed and reliability
- Cons: More complex test orchestration

**Recommended Execution Strategy:**

Based on test count and dependencies:

- **< 10 E2E tests**: Sequential execution (simplicity over speed)
- **10-30 E2E tests**: Hybrid execution (critical path sequential, features parallel)
- **> 30 E2E tests**: Parallel execution with test groups (maximize speed)

**Test Data Strategy:**

**Test Data Approaches:**

**1. Static Test Data (Pre-seeded)**

- Approach: Database seeded with test data before test execution
- Use when: Tests need consistent, predictable data
- Pros: Fast test execution, no data creation overhead
- Cons: Data can become stale, conflicts between parallel tests
- Example: Pre-created user accounts, product catalog

**2. Dynamic Test Data (Created per test)**

- Approach: Each test creates its own test data
- Use when: Tests need isolated data, parallel execution
- Pros: No data conflicts, tests are independent
- Cons: Slower test execution, cleanup required
- Example: Create unique user per test, generate unique task ID

**3. Hybrid Test Data**

- Approach: Static data for read-only operations, dynamic data for write operations
- Use when: Mix of read and write operations
- Pros: Balance speed and isolation
- Cons: More complex data management
- Example: Static product catalog, dynamic user accounts

**Recommended Test Data Strategy:**

Based on test characteristics:

- **Read-heavy tests**: Static test data (faster execution)
- **Write-heavy tests**: Dynamic test data (better isolation)
- **Mixed tests**: Hybrid test data (balance speed and isolation)

**Test Data Management:**

**Data Creation:**

- Use API calls to create test data (not direct database manipulation)
- Use test data factories or builders for consistency
- Generate unique identifiers (timestamps, UUIDs) to avoid conflicts

**Data Cleanup:**

- Clean up test data after each test (avoid data accumulation)
- Use test hooks (afterEach, afterAll) for cleanup
- Consider soft deletes for audit trail

**Test Data Isolation:**

- Use unique identifiers per test run (test-run-ID-timestamp)
- Use separate test databases per environment (dev, staging, CI)
- Avoid sharing test data between tests

**Environment Recommendations:**

**Test Environment Options:**

**1. Dedicated E2E Environment**

- Setup: Separate environment for E2E tests only
- Pros: Stable, predictable, no interference from other testing
- Cons: Additional infrastructure cost, maintenance overhead
- Use when: Large test suite, frequent E2E test execution

**2. Shared Staging Environment**

- Setup: E2E tests run in staging environment (shared with manual testing)
- Pros: Lower cost, tests run in production-like environment
- Cons: Potential conflicts with manual testing, less stable
- Use when: Small test suite, infrequent E2E test execution

**3. Ephemeral Environments (Per Test Run)**

- Setup: Spin up environment for each test run, tear down after
- Pros: Complete isolation, no conflicts, always clean state
- Cons: Slower test execution (environment setup time), higher cost
- Use when: Microservices architecture, containerized applications

**Recommended Environment:**

Based on architecture and test count:

- **Serverless (Lambda, DynamoDB)**: Dedicated E2E environment (low cost, easy to maintain)
- **Containerized (ECS, EKS)**: Ephemeral environments (good isolation, manageable cost)
- **Traditional (EC2, RDS)**: Shared staging environment (lower cost, acceptable for small test suites)

**Environment Configuration:**

**Required Configuration:**

- Test database (separate from production)
- Test user accounts (with appropriate permissions)
- External service mocks or test accounts (payment gateway, email service)
- Feature flags (enable/disable features for testing)
- Logging and monitoring (CloudWatch, X-Ray)

**Test Execution Timing:**

**When to Run E2E Tests:**

**1. Pre-Merge (Code Review)**

- Run: Smoke tests only (P0 critical path)
- Rationale: Fast feedback, catch critical issues early
- Execution time: < 5 minutes

**2. Post-Merge (CI Pipeline)**

- Run: Full E2E test suite (P0 + P1)
- Rationale: Validate integration before deployment
- Execution time: 15-30 minutes

**3. Pre-Deployment (Staging)**

- Run: Full E2E test suite (P0 + P1 + P2)
- Rationale: Final validation before production
- Execution time: 30-60 minutes

**4. Post-Deployment (Production Smoke Tests)**

- Run: Smoke tests only (P0 critical path)
- Rationale: Validate deployment succeeded
- Execution time: < 5 minutes

**5. Scheduled (Nightly/Weekly)**

- Run: Full E2E test suite + exploratory tests
- Rationale: Catch regressions, validate system health
- Execution time: 1-2 hours

**Test Framework Recommendations:**

**Frontend E2E Testing:**

- **Playwright**: Modern, fast, multi-browser support, good debugging
- **Cypress**: Developer-friendly, good documentation, limited to Chromium-based browsers
- **Selenium**: Mature, multi-browser, slower execution

**API E2E Testing:**

- **Postman/Newman**: API testing, easy to use, good for REST APIs
- **REST Assured**: Java-based, good for Java projects
- **Supertest**: Node.js-based, good for Express/Node.js APIs

**Serverless E2E Testing:**

- **LocalStack**: Local AWS service emulation, good for development
- **AWS SAM**: Local Lambda testing, good for SAM-based projects

**Recommended Framework:**

Based on architecture:

- **Frontend (React/Vue/Angular)**: Playwright (modern, fast, multi-browser)
- **Backend API (REST)**: Postman/Newman (easy to use, good reporting)
- **Serverless (Lambda)**: Playwright or Postman/Newman (via real API endpoints) + LocalStack for local testing
- **Full-Stack**: Playwright (frontend) + Postman (API)

**Output:** `✅ Strategy Recommendations Generated: Execution approach | Test data strategy | Environment recommendations | Framework recommendations`

**Store:** execution_strategy, test_data_strategy, environment_recommendations, framework_recommendations

---
