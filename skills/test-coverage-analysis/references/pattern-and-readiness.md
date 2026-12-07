# Pattern analysis, readiness and risk (stages 8 to 10)

Detail for Stages 8, 9 and 10 of `SKILL.md`. Read the stage you are on. Stages 9 and 10 run in Readiness mode only.

## Stage 8: Pattern Analysis

**Objective:** Analyze test patterns and quality indicators.

**Analyze Test Patterns:**

**Test Structure:**
- Naming conventions: descriptive vs cryptic
- Organization: grouped by feature vs scattered
- Setup/teardown: proper cleanup vs resource leaks
- Assertions: specific vs vague

**Test Quality Indicators:**
- Assertion count per test (target: 1-3)
- Test independence (no shared state)
- Mock usage (appropriate vs excessive)
- Test data management (fixtures vs inline)
- Error message clarity

**Anti-Patterns Detected:**
- ❌ Tests testing implementation details (especially in frontend)
- ❌ Flaky tests (timing dependencies)
- ❌ Overly complex tests (>50 lines)
- ❌ Missing assertions
- ❌ Commented-out tests
- ❌ Wrong test type for the scenario (unit test for integration scenario)
- ❌ Shallow rendering tests (testing component in isolation when integration needed)

**Best Practices Found:**
- ✅ Clear test names (Given-When-Then)
- ✅ Proper mocking and stubbing
- ✅ Complete edge case coverage (happy path, errors, boundaries)
- ✅ Good test data management
- ✅ Effective use of test helpers

**Calculate Quality Score:**
- Structure: 0-25 points
- Independence: 0-25 points
- Assertions: 0-25 points
- Patterns: 0-25 points
- Total: 0-100 (Excellent: 80+, Good: 60-79, Fair: 40-59, Poor: <40)

**Report:** Use standard template. Summary: quality score, pattern compliance %, anti-patterns count. Test Patterns: structure, quality indicators, best practices. Anti-Patterns: list with examples, impact, remediation. Quality Score: breakdown by category. Recommendations: pattern improvements with examples. Detailed mode: all patterns, code examples, refactoring guidance. Summary mode: score, critical anti-patterns, top recommendations.

**Update Progress Tracker:** Mark "Pattern analysis complete" as complete and update timestamp.

**Store:** validation_results.pattern_analysis

**Evaluate Test Value:**

Assign value scores to existing tests based on testing philosophy:

**High Value Tests:**
- E2E tests of critical user journeys (login, checkout, payment)
- Integration tests of core business workflows
- Integration tests of service + database interactions
- Contract tests between microservices

**Medium Value Tests:**
- Unit tests of complex business logic
- Integration tests of secondary features
- E2E tests of non-critical paths

**Low Value Tests:**
- Unit tests of simple utility functions
- Unit tests of React components (testing implementation)
- Unit tests of getters/setters
- Tests with no assertions

**Identify Low-Value Tests to Consider Removing:**

For frontend (Trophy model):
- Component unit tests that only test rendering
- Snapshot tests of component structure
- Tests of CSS class names or styling

For backend (Pyramid model):
- Tests of trivial getters/setters
- Tests of framework behavior (not your code)
- Duplicate tests at multiple levels

**Report:** Include test value assessment in pattern analysis section. List high-value tests to maintain, low-value tests to consider removing or refactoring.

**Requirements:** 6.1, 6.2, 6.3

---

## Stage 9: Readiness Assessment (Readiness Mode Only)

**Objective:** Evaluate release readiness based on test coverage and quality.

**Mode:** Readiness only.

The coverage thresholds per testing model, the quality gates and the readiness status (Ready, At Risk, Not Ready) are in Stage 9 of `SKILL.md`. Use them as written there.

**Risk Assessment:**
- **High Risk:** Critical gaps, no tests for core functionality, failing security tests
- **Medium Risk:** Warning gaps, partial coverage, quality score <60
- **Low Risk:** Minor gaps, coverage meets minimum, quality acceptable

**Generate Release Checklist:**
- [ ] All critical acceptance criteria covered
- [ ] All test plans implemented
- [ ] No failing tests
- [ ] Security tests passing
- [ ] Performance tests within SLA
- [ ] Manual testing completed
- [ ] Test quality score ≥60
- [ ] Critical gaps addressed

**Report:** Use standard template. Summary: readiness status, risk level, gates passed. Coverage vs Thresholds: per-feature comparison. Quality Gates: checklist with status. Risk Assessment: high/medium/low risks with mitigation. Release Checklist: items with status. Blocking Issues: must-fix before release. Recommendations: prioritized actions. Detailed mode: all metrics, detailed risks, full checklist. Summary mode: status, blocking issues, critical actions.

**Update Progress Tracker:** Mark "Readiness assessment complete" as complete and update timestamp.

**Store:** validation_results.readiness_assessment

**Requirements:** 7.1, 7.2, 7.3

---

## Stage 10: Risk Evaluation (Readiness Mode Only)

**Objective:** Evaluate risks associated with identified gaps.

**Mode:** Readiness only.

**Categorize Risks:**

**Technical Risks:**
- Untested code paths leading to runtime errors
- Missing integration tests causing system failures
- Inadequate E2E coverage missing user-facing bugs
- Performance issues not caught by tests
- Wrong test types providing false confidence (unit tests when integration needed)
- Testing implementation details instead of behavior

**Business Risks:**
- Core features failing in production
- Security vulnerabilities exploited
- Data loss or corruption
- Poor user experience
- Compliance violations

**Operational Risks:**
- Difficult troubleshooting without proper test coverage
- Regression introduction during maintenance
- Increased support burden
- Delayed hotfix deployment

**Calculate Risk Scores:**
- Probability: High (>70%), Medium (30-70%), Low (<30%)
- Impact: Critical (system down), High (feature broken), Medium (degraded), Low (minor)
- Risk Score: Probability × Impact
- Priority: Critical (>70), High (50-70), Medium (30-50), Low (<30)

**Generate Mitigation Strategies:**
For each high/critical risk:
- Immediate actions (before release)
- Short-term mitigations (post-release monitoring)
- Long-term solutions (test coverage improvements)

**Report:** Use standard template. Summary: risk count by category, critical risks count. Risk Matrix: probability vs impact grid. Technical Risks: list with score, mitigation. Business Risks: list with impact, mitigation. Operational Risks: list with likelihood, mitigation. Mitigation Strategies: prioritized actions with timeline. Detailed mode: all risks, detailed mitigations, cost-benefit analysis. Summary mode: critical risks, immediate actions.

**Update Progress Tracker:** Mark "Risk evaluation complete" as complete and update timestamp.

**Store:** validation_results.risk_evaluation

**Requirements:** 7.4, 7.5

---
