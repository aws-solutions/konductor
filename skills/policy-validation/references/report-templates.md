# Report sections for policy-validation

Read this file when you write the sections after the Security Metrics Breakdown. The finding templates, the Validation Summary, the severity sections and the Security Metrics Breakdown are in `SKILL.md`, because a review cannot be written without them. The severity rules, the score rubric and the quality gate stay in `SKILL.md` too.

Keep the report short: list only new findings (see Rules). Add these sections after the Security Metrics Breakdown, in this order, when they apply:

```markdown
## Threat Model Coverage (if applicable)

| Threat ID | Threat Description   | Mitigation Status | Gap                          |
| --------- | -------------------- | ----------------- | ---------------------------- |
| T-001     | Unauthorized access  | Mitigated         | IAM policies with conditions |
| T-002     | Data exfiltration    | Partial           | Missing VPC endpoints        |
| T-003     | Privilege escalation | Not mitigated     | No permission boundaries     |

**Mitigation Status Legend**:

- Mitigated: Security control fully addresses the threat
- Partial: Security control partially addresses the threat, gaps remain
- Not mitigated: No security control assigned to this threat

## Compliance Gap Analysis

### [Framework] Compliance

- [Control]: [compliant / partial / violated, with the gap]

**Remediation Priority**: [CRITICAL/IMPORTANT/SUGGESTION]
**Estimated Effort**: [hours]
**Regulatory Citations**: [Citation (requirement)]

[Repeat for each framework in scope. A filled example is in `iam-policy-design/references/compliance-checklists.md`.]

## Iteration Progress (if applicable)

### Comparison to Previous Review

- **Previous Score**: [X]/100
- **Current Score**: [Y]/100
- **Improvement**: [+/-Z]% ([+/-W] points)

### Issues Resolved Since Last Review

1. **[Issue Title]** (Category: [Category], Severity: [CRITICAL/IMPORTANT/SUGGESTION])
   - Previous State: [Description]
   - Current State: [Description]
   - Remediation Applied: [Specific action taken]

### Issues Remaining from Previous Review

1. **[Issue Title]** (Category: [Category], Severity: [CRITICAL/IMPORTANT/SUGGESTION])
   - Status: Still present
   - Recommendation: [Updated remediation guidance]

### New Issues Identified

1. **[Issue Title]** (Category: [Category], Severity: [CRITICAL/IMPORTANT/SUGGESTION])
   - Reason: [Why this issue appeared]
   - Recommendation: [Remediation guidance]

### Security Posture Trend

- Issues Resolved: [X]
- Issues Remaining: [Y]
- New Issues: [Z]
- Net Improvement: [+/-W] issues

## Recommendations Summary

### Immediate Actions (CRITICAL and IMPORTANT)

1. **Remove PHI from CloudWatch Logs** (CRITICAL, 4-8 hours)
   - Implement log filtering to exclude PHI data
   - Use AWS Secrets Manager for sensitive data
   - Update application logging configuration

2. **Enable GuardDuty** (IMPORTANT, 1-2 hours)
   - Enable GuardDuty in all regions
   - Configure SNS notifications for findings
   - Set up automated remediation for critical threats

3. **Encrypt new S3 bucket** (CRITICAL, < 1 hour)
   - Enable default encryption with KMS customer-managed key
   - Add a bucket policy statement that denies `s3:PutObject` unless `s3:x-amz-server-side-encryption-aws-kms-key-id` is that key's full ARN
   - Add a bucket policy that denies non-TLS requests
   - Enable versioning and MFA delete

### Future Improvements (SUGGESTION)

1. **Implement data deletion capabilities** (SUGGESTION, 2-4 hours)
   - Configure S3 lifecycle policies for automatic deletion
   - Implement DynamoDB TTL for time-based deletion
   - Document data retention and deletion procedures

2. **Add VPC Flow Logs** (SUGGESTION, 1-2 hours)
   - Enable VPC Flow Logs for all VPCs
   - Store logs in CloudWatch Logs with 90-day retention
   - Create CloudWatch alarms for suspicious network activity

**Estimated Total Effort**: [X] hours
**Security Risk Reduction**: [High/Medium/Low]
**Compliance Impact**: [CRITICAL/IMPORTANT/SUGGESTION]

---

## Iteration Guidance

### Current State

- **Current Score**: [X]/100 ([MVP/Standard/Hardened] Production)
- **Production Readiness**: [Ready/Needs Improvements/Not Ready]

### To Reach Standard Production (80-89 points)

**Required Fixes** (Must address before production deployment):

1. [Finding ID]: [Finding Title] ([Effort], [+X points])
2. [Finding ID]: [Finding Title] ([Effort], [+X points])

**Estimated Effort**: [X] hours
**Expected Score After**: [Y]/100
**Timeline**: [Immediate/1 week/2 weeks]

### To Reach Hardened Production (90-100 points)

**Recommended Fixes** (Post-launch enhancements):

1. [Finding ID]: [Finding Title] ([Effort], [+X points])
2. [Finding ID]: [Finding Title] ([Effort], [+X points])

**Estimated Effort**: [X] hours
**Expected Score After**: [Y]/100
**Timeline**: [1 month/3 months/6 months]

### Optional Enhancements

**Nice-to-Have Improvements** (SUGGESTION):

1. [Finding ID]: [Finding Title] ([Effort], [+X points])
2. [Finding ID]: [Finding Title] ([Effort], [+X points])

**Estimated Effort**: [X] hours
**Expected Score After**: [Y]/100

### Iteration Priority Matrix

| Finding ID | Priority   | Effort | Points | ROI (Points/Hour) | Recommended Iteration        |
| ---------- | ---------- | ------ | ------ | ----------------- | ---------------------------- |
| [ID]       | CRITICAL   | [X]h   | +[Y]   | [Z]               | Iteration 1                  |
| [ID]       | IMPORTANT  | [X]h   | +[Y]   | [Z]               | Iteration 1 (ROI > 2.0) or 2 |
| [ID]       | SUGGESTION | [X]h   | +[Y]   | [Z]               | Iteration 2 or later         |

**ROI Calculation**: Points gained ÷ Hours of effort = Points per hour

**Iteration Strategy**:

- **Iteration 1** (Before Production): Fix all CRITICAL findings, and IMPORTANT findings with ROI > 2.0
- **Iteration 2** (Post-Launch): Fix the remaining IMPORTANT findings, and SUGGESTION findings with ROI > 1.0
- **Optional**: Fix the remaining SUGGESTION findings when time permits
```
