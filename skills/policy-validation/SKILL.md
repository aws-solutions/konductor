---
name: policy-validation
description: Validates IAM policies and security controls against AWS best practices. Use before deployment to detect overly permissive permissions, missing conditions and compliance gaps. Produces prioritized findings with fixes. Not for a whole CDK or CloudFormation stack (use infra-validation).
version: 1.1.3
tags: [skill, iam, security, policy, validation, checker, aws]
---

# Policy Validation

## Overview

Reviews IAM policies, resource policies, and security configurations for overly permissive access, missing condition keys, compliance gaps, and anti-patterns. It also checks encryption coverage, audit logging, and threat-model coverage, and gives each finding a severity and a specific fix.

To read a reference file named below, call `get_skill` with the name `policy-validation/references/<file>.md`, or open the file next to this SKILL.md.

## Usage

Use this skill when:

- Reviewing IAM policies before deployment
- Checking for least-privilege violations
- Validating compliance with security standards

## Core Concepts

### Validation Focus Areas

Overly permissive actions (wildcards without justification), missing condition keys on cross-account trust, resource-based policy gaps, and anti-patterns (inline policies, hardcoded ARNs, missing `ExternalId`).

## Rules

- Validate only policies with a concrete policy document: JSON, or CDK code with actual statements. A role that appears only in a table or description has nothing to check, so don't flag it, not even for a missing permission boundary.
- Tell a security gap from a design decision. If the design justifies a choice (for example, "AWS-managed keys sufficient for Internal/Confidential data classification"), say so in the finding and present your recommendation as an alternative. With no justification, it is a gap.
- Report only what the design missed. If it already has a "Compliance Gaps Identified" table, a SOC 2 checklist, threat mitigation tables, or remediation steps under "Next Steps and Recommendations", reference them, check that they are accurate, and add only new gaps. Repeating them lengthens the report without telling the maker anything new.
- Rate every finding CRITICAL, IMPORTANT, or SUGGESTION, the scale the Quality Gate uses. Severity Mapping below says which findings go where.
- A category header sets review order, not severity. Take each finding's severity from Severity Mapping, which wins over a check's Flag-as line. A finding the mapping does not list, such as an unflagged check in CATEGORY 6-10, takes the check's Flag-as line, or IMPORTANT if it has none.
- When asked to fix the policies instead of reporting, keep the access each policy exists to grant: scope it down, don't delete it. Write a change log with one entry per change giving the finding, its severity, and the before and after. Mark any value you made up, such as an ExternalId or a role ARN, as an assumption.

## Severity Mapping

The per-check "Flag as" lines follow this mapping. When a check and this list disagree, this list wins. The wildcard, cross-account and privilege-escalation tiers match the IAM checks in `infra-validation`.

**CRITICAL:** one of the findings below.

- `*` action, `*` resource, `ec2:*` (it covers EBS snapshots, security-group ingress and instance userData), or `service:*` on a data, credential, code or permission service (`s3:*`, `kms:*`, `lambda:*`, `iam:*`, `sts:*`, `ssm:*`, `secretsmanager:*`, `dynamodb:*`) without a documented justification
- Cross-account trust with no condition that limits which principal can assume the role, such as `sts:ExternalId`, `aws:PrincipalOrgID`, `aws:PrincipalArn`, or `aws:SourceAccount`/`aws:SourceArn` for service principals. Transport or time conditions (`aws:SecureTransport`, `aws:CurrentTime`) do not count
- `iam:PassRole` on `Resource: "*"`. With a compute create or update action (`ec2:RunInstances`, `lambda:CreateFunction`, `lambda:UpdateFunctionConfiguration`, `ecs:RegisterTaskDefinition`) it lets the principal run code as any passable role; alone it is still a wildcard resource
- A direct privilege-escalation action (`iam:PutRolePolicy`, `iam:PutUserPolicy`, `iam:PutGroupPolicy`, `iam:CreatePolicy`, `iam:CreatePolicyVersion`, `iam:AttachRolePolicy`, `iam:AttachUserPolicy`, `iam:AttachGroupPolicy`) on `Resource: "*"`
- `kms:*` granted to a non-admin principal
- S3 bucket open to the public, an RDS instance or EBS volume with no encryption at rest, S3 or DynamoDB data that needs SSE-KMS or a customer managed key left on default keys, or no TLS enforcement where sensitive data moves
- No CloudTrail trail at all
- KMS key rotation off where a named compliance framework or the design requires it
- A compliance violation the checklists in CATEGORY 5 flag CRITICAL, or a threat with no control
- Hardcoded secrets: keys, passwords or tokens in code, templates or plain environment variables
- Unintended public access to a resource, data or endpoint the design means to keep private
- Root account usage: root access keys, or the root user doing routine work

**IMPORTANT:** a weakness that raises risk but leaves the data protected and the trail intact.

- A trail that is single-region or skips global service events
- CloudTrail logs not encrypted or without log file validation
- KMS key rotation off for sensitive data where nothing requires it
- Any other `service:*`, such as `cloudwatch:*`, `xray:*`, `sqs:*` or `sns:*`, without a documented justification
- Cross-account trust with a condition that limits the principal but whose intent is unverified
- Named actions beyond what the role needs, with no wildcard
- A direct privilege-escalation action scoped to named resources
- `ForAllValues` with no `Null` check on the same key, or a Deny that matches `aws:TagKeys` case-sensitively
- Key administrators who can also decrypt
- No permission boundary on a role with `iam:*` or `sts:AssumeRole`
- Log retention shorter than a compliance requirement, or missing security alarms

**SUGGESTION:** hardening beyond the minimum, such as VPC endpoints instead of an internet gateway, service-specific logs, or tighter condition keys.

Older reports on a HIGH/MEDIUM/LOW scale map to this one: HIGH becomes IMPORTANT unless the finding is on the CRITICAL list above, and MEDIUM and LOW become SUGGESTION. If the reader expects that older scale, say so once in the summary (IMPORTANT = High).

## Common Mistakes

| Wrong | Right |
| --- | --- |
| "`AdminRole` has no permission boundary", when the design only lists the role in a table | Skip it. A role with no policy document has nothing to check (see Rules) |
| Rating a check CRITICAL because its category heading says "review first" | Take the severity from Severity Mapping. The heading sets review order only |
| Calling a cross-account trust "conditioned" because it has `aws:SecureTransport` | Transport and time conditions do not limit who can assume the role. Rate it CRITICAL |
| Fixing `s3:*` by deleting the statement | Scope the actions and resources down to what the access pattern needs, and keep the access |
| Repeating the design's own "Compliance Gaps Identified" table | Reference it, check that it is accurate, and add only the gaps it misses |
| A fix in prose: "add an ExternalId" | Recommended State as complete JSON with the condition. Mark an `ExternalId` you made up as an assumption |
| Overall score as the plain average of the four scores | The weighted sum from `scripts/score.py`, written out in the report |

## Validation Framework

Validate security designs across ten categories. The checks of the four scored categories are listed in Checks the Scores Use below. The detection logic and the per-check "Flag as" lines for all ten categories, and the checks of the other six, are in `references/validation-categories.md`. Read it before Step 2, and read the section of each category before you review it. A category sets review order, not severity (see Rules).

| Category | Review | Score in STEP 4 |
|---|---|---|
| 1. IAM policy design: wildcards, conditions, boundaries, cross-account access, the IAM skill's edge cases, S3 bucket policies | first | IAM Policy Security |
| 2. Encryption coverage: at rest, in transit, key policy and rotation | first | Encryption Coverage |
| 3. Audit logging: CloudTrail, service logs, retention | second | Audit Logging |
| 4. Threat model coverage: each threat has a control | second | none; findings only |
| 5. Compliance gaps: the framework's checklist | first | Compliance Readiness |
| 6. Monitoring and alerting | second | none; findings only |
| 7. Network security | second | none; findings only |
| 8. Secrets management | second | none; findings only |
| 9. Identity management | second | none; findings only |
| 10. Security testing | if time allows | none; findings only |

### Checks the Scores Use

The four scored categories are reviewed against these checks. A check that has no kind in STEP 4's `--kinds` list (unused permissions, unencrypted backups or snapshots, missing encryption for logs, missing CloudWatch Logs) is still reported as a finding but deducts nothing; a kind with no check here (`no_trust_policy`, `no_security_alarms`) is counted from the matching bullet in STEP 4. `references/validation-categories.md` has the detection logic and the "Flag as" lines behind them.

**Category 1: IAM POLICY DESIGN**

- Wildcard actions (`Action: "*"`) without justification
- Wildcard resources (`Resource: "*"`) without justification
- Missing IAM conditions for fine-grained access control
- Over-permissive policies granting unnecessary permissions
- Missing permission boundaries for delegated administration (ONLY if the role policy is actually defined)
- Policies not following least privilege principle
- Unused permissions (granted but never used)
- Cross-account access without proper restrictions

**Category 2: ENCRYPTION COVERAGE**

- RDS instances or EBS volumes without encryption at rest
- S3 or DynamoDB data that needs SSE-KMS or a customer managed key but uses the default encryption
- Missing TLS enforcement for data in transit
- KMS keys without rotation enabled
- Weak encryption algorithms (< AES-256)
- Missing VPC endpoints for private AWS service access
- Unencrypted backups or snapshots
- Missing encryption for logs and audit trails

**Category 3: AUDIT LOGGING**

- CloudTrail not enabled or not multi-region
- CloudTrail logs not encrypted
- Missing log file validation
- Missing service-specific logs (S3 access, VPC Flow Logs)
- Insufficient log retention periods (< 90 days for compliance)
- Logs not stored in secure, encrypted buckets
- Missing CloudWatch Logs for application logging

**Category 5: COMPLIANCE GAPS**

- GDPR violations (missing encryption, access controls, audit logging, data deletion)
- HIPAA violations (PHI not encrypted, missing BAA, insufficient access controls)
- PCI-DSS violations (missing network segmentation, encryption, monitoring)
- SOC 2 violations (missing access controls, monitoring, change management)
- Missing compliance validation checklists
- Insufficient compliance evidence

When the user or the design under review names a compliance framework, or the design handles regulated data (PHI, cardholder data, personal data of people in the EU), open the `iam-policy-design` skill's `iam-policy-design/references/compliance-checklists.md` for the GDPR, HIPAA, PCI-DSS, and SOC 2 controls, the checks to run, when to flag CRITICAL, and the citations to give. Skills install side by side, so it sits next to this skill's directory. If it is not there, use these minimums for each framework the design names or whose regulated data it handles, and say in the report that the full checklist was unavailable:

- **GDPR**: encryption at rest and in transit (Article 32), deletion through lifecycle rules or TTL (Article 17), personal data kept in the regions the design permits, with any transfer outside the EU/EEA documented and covered by an adequacy decision or SCCs (Articles 44-46)
- **HIPAA**: PHI encrypted at rest with KMS (§164.312(a)(2)(iv)); customer managed keys are a recommendation, not a CRITICAL finding, audit controls (§164.312(b)), MFA for PHI access, no PHI in logs, a signed BAA
- **PCI-DSS**: cardholder data environment segmented (Requirement 1), cardholder data encrypted (Requirement 3), MFA for privileged access
- **SOC 2**: least-privilege logical access (CC6.1), encryption (CC6.7), security monitoring (CC7.2)

## Validation Workflow

### STEP 1: Parse Security Design

- Extract IAM policies (identity-based and resource-based)
- Identify encryption configurations (KMS, S3, DynamoDB, RDS)
- List audit logging configurations (CloudTrail, service logs)
- Note monitoring and alerting setup (CloudWatch, GuardDuty, Security Hub CSPM)
- Extract compliance requirements
- Identify threat model references (if provided)
- **Note explicit design decisions** (e.g., "AWS-managed keys chosen for Internal/Confidential data")

### STEP 2: Run Validation Checks

- Read `references/validation-categories.md`, then execute the checks of each category in the Validation Framework table
- Assign a severity to each finding (CRITICAL, IMPORTANT, or SUGGESTION)
- Calculate security impact score for each issue
- Estimate remediation effort
- Collect evidence for each finding
- Only when the user asks for it: run IAM Access Analyzer policy validation on each IAM policy document through `aws___run_script`, calling the read-only `accessanalyzer` operation `ValidatePolicy` with `policyType` `IDENTITY_POLICY` or `RESOURCE_POLICY`. Without the AWS MCP server, use the AWS CLI (`aws accessanalyzer validate-policy --policy-type IDENTITY_POLICY --policy-document file://policy.json`). It needs `access-analyzer:ValidatePolicy` permission. Map its security warnings and errors into this skill's severities; if it cannot run, say so and continue with the manual checks. The call runs in the user's AWS account with their credentials, so by default the manual checks are the whole validation

### STEP 3: Generate Findings

For each issue found:

- Apply the Rules: separate gaps from justified design decisions, and skip what the design already documents
- Use the templates in Finding Templates and Output Format below for each finding
- Describe the security problem clearly
- Explain the impact (security risk, compliance violation, operational risk)
- Provide specific remediation steps
- Show before/after code examples
- Reference AWS security documentation

### STEP 4: Calculate Security Metrics Using Structured Scoring Rubric

Calculate scores using the following rubric. Count the findings of each kind, then run the score script. It applies the rubric below and the weights after it, so a score is never added up by hand:

```bash
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
PROJECT="" CHECKOUT=""
[ -n "$ROOT" ] && [ -f "$ROOT/.konductor/manifest" ] && PROJECT="$ROOT/.konductor/skills/policy-validation"
[ -n "$ROOT" ] && grep -qs '"name": *"konductor"' "$ROOT/.claude-plugin/marketplace.json" && CHECKOUT="$ROOT/skills/policy-validation"
for d in "${CLAUDE_SKILL_DIR}" "${SKILLS_HOME:-$HOME/.konductor/skills}/policy-validation" "$PROJECT" "$CHECKOUT"; do
  [ -n "$d" ] && [ -f "$d/scripts/score.py" ] && { python3 "$d/scripts/score.py" --counts '{"iam": {"<kind>": <N>}, "audit": {"<kind>": <N>}}'; break; }
done
```

Replace each `<kind>` with a kind name and each `<N>` with its count. Run the script with `--kinds` to list every kind with the bullet below it stands for and its points. A flat kind (a bullet with no "per" or "each") deducts once however many roles or resources it hits, so do not multiply its count yourself. For the SUGGESTION compliance bullet, count a gap under `suggestion_gap`, or under `minor_documentation_gap` when it is only minor missing documentation, never both.

The script prints each category score with the deductions behind it, the overall score, the formula to write out, and the status. The overall score is the weighted sum below, rounded half up to a whole number. If the loop prints nothing (the script or `python3` is missing), score by hand from the lists below and say in the report that the scores were computed by hand. If the script prints an `error:` line, read it and correct the counts; the loop hides the script's exit status, so the `error:` line is the signal.

#### **IAM Policy Security Score (0-100)**

Start with 100 points, deduct for issues:

- **Wildcard actions without justification** (`Action: "*"`): -30 points per policy
- **Wildcard resources without justification** (`Resource: "*"`): -30 points per policy
- **Missing IAM conditions** (no condition block): -10 points per policy
- **Over-permissive managed policies** (e.g., `PowerUserAccess`): -15 points
- **Missing permission boundaries** (for delegated admin roles): -20 points
- **Cross-account access without restrictions**: -25 points
- **No trust policy defined**: -10 points per role

**Final Score** = max(0, 100 - Total Deductions)

#### **Encryption Coverage Score (0-100)**

Start with 100 points, deduct for issues:

- **Unencrypted data store** (RDS or EBS unencrypted, or S3 or DynamoDB data that needs SSE-KMS left on default keys): -40 points each
- **AWS-managed keys** (when customer-managed recommended): -15 points per resource
- **No TLS enforcement** (missing bucket policy or API config): -30 points
- **No VPC endpoints** (for private AWS service access): -10 points
- **KMS key rotation disabled**: -10 points per key
- **Weak encryption algorithm** (< AES-256): -20 points

**Final Score** = max(0, 100 - Total Deductions)

#### **Audit Logging Completeness Score (0-100)**

Start with 100 points, deduct for issues:

- **CloudTrail not enabled**: -50 points
- **CloudTrail not multi-region**: -20 points
- **CloudTrail log file validation disabled**: -15 points
- **CloudTrail logs not encrypted**: -15 points
- **Missing service-specific logs** (S3, VPC Flow Logs): -10 points each
- **Insufficient log retention** (< 90 days): -10 points per log group
- **No CloudWatch alarms for security events**: -15 points
- **Logs not stored in secure bucket**: -10 points

**Final Score** = max(0, 100 - Total Deductions)

#### **Compliance Readiness Score (0-100)**

Start with 100 points, deduct for issues:

- **CRITICAL compliance gap** (e.g., incident response plan missing): -15 points each
- **IMPORTANT compliance gap** (e.g., DR testing not performed): -10 points each
- **SUGGESTION compliance gap** (e.g., access reviews not automated): -5 points each, or -2 for minor missing documentation

**Final Score** = max(0, 100 - Total Deductions)

#### **Overall Security Posture Score (0-100)**

Calculate weighted average:

```
Overall Score = (IAM Policy Score × 0.30) +
                (Encryption Score × 0.25) +
                (Audit Logging Score × 0.25) +
                (Compliance Score × 0.20)
```

Write the sum out in the report with each category score, for example `0.30x40 + 0.25x60 + 0.25x25 + 0.20x75 = 48`, and list the deductions behind each category score. Keep all four weights when the user names no compliance framework: score Compliance Readiness from the gaps this review found instead of dropping it and re-weighting the rest.

**Interpretation**:

- **90-100**: Hardened Production (Best practices implemented)
- **80-89**: Standard Production (Good security posture)
- **70-79**: MVP Production (Minimum viable security)
- **60-69**: Warning (Needs improvements before production)
- **0-59**: Fail (Significant gaps, not production ready)

### STEP 5: Track Iterations (if applicable)

- Compare to previous review (if provided)
- List resolved security issues
- List new security issues
- Calculate security posture improvement percentage

**Previous Review Comparison Logic**:

- Parse previous validation report for issue identifiers
- Match current findings against previous findings by category and description
- Mark issues as "Resolved" if they no longer appear in current validation
- Mark issues as "Remaining" if they still exist with same severity
- Mark issues as "New" if they appear for the first time

**Resolved Issues Tracking**:

- List all issues from previous review that are no longer present
- Show before/after security scores for each category
- Highlight specific remediation actions that were implemented
- Acknowledge security posture improvements

**New Issues Identification**:

- List all issues that appear in current review but not in previous review
- Explain why new issues appeared (new resources, configuration changes, etc.)
- Prioritize new issues by severity
- Provide remediation recommendations

**Security Posture Improvement Calculation**:

```
Previous Overall Score: X/100
Current Overall Score: Y/100
Improvement: (Y - X) points
Improvement Percentage: ((Y - X) / X) * 100%

Category-Level Improvements:
- IAM Policy Security: Previous [X]/100 → Current [Y]/100 ([+/-Z]%)
- Encryption Coverage: Previous [X]/100 → Current [Y]/100 ([+/-Z]%)
- Audit Logging: Previous [X]/100 → Current [Y]/100 ([+/-Z]%)
- Compliance Readiness: Previous [X]/100 → Current [Y]/100 ([+/-Z]%)
```

Report the comparison in the `## Iteration Progress` section (its layout is in `references/report-templates.md`).

## Finding Templates and Output Format

Use these templates for findings. Every CRITICAL and IMPORTANT finding on a policy or config shows both Current State (the statement as it is in the file) and Recommended State as complete JSON, trust policies and CloudTrail or key settings included. A fix given only in prose is not enough. Keep the report short: list only new findings (see Rules).

### CRITICAL FINDING

🔴 **CRITICAL**: [Security Issue Title]

**Category**: [Validation Category Name]

**Problem**: [Clear description of the security vulnerability]

**Impact**:

- **Security Risk**: [Specific security consequences - unauthorized access, data breach, etc.]
- **Compliance**: [Regulatory violations - GDPR, HIPAA, PCI-DSS]
- **Operational Risk**: [Business impact - data loss, service disruption]

**Current State**:

```json
{
  "Effect": "Allow",
  "Action": "s3:*",
  "Resource": "*"
}
```

**Recommended State**:

```json
{
  "Effect": "Allow",
  "Action": ["s3:GetObject", "s3:PutObject"],
  "Resource": "arn:aws:s3:::user-data-bucket/users/${aws:userid}/*",
  "Condition": {
    "StringEquals": {
      "s3:x-amz-server-side-encryption": "aws:kms"
    }
  }
}
```

**Remediation Steps**:

1. [Specific action 1]
2. [Specific action 2]
3. [Specific action 3]

**Effort**: [Low/Medium/High]

- **Low**: < 1 hour (simple configuration change)
- **Medium**: 1-4 hours (requires code changes or multiple configurations)
- **High**: > 4 hours (complex refactoring or architectural changes)

**Feasibility Check**:

- **Architecture Compatibility**: [ Compatible / Requires Changes / Incompatible]
  - [Explanation of compatibility with existing architecture]
- **Performance Impact**: [None / Low / Medium / High]
  - [Specific performance considerations, e.g., "Increases Lambda cold start by ~100-200ms"]
- **Implementation Complexity**: [Low / Medium / High]
  - [Explanation of technical complexity and required expertise]
- **AWS Service Limitations**: [None / List specific limitations]
  - [Any AWS quotas, regional availability, or service constraints]
- **Operational Impact**: [None / Low / Medium / High]
  - [Impact on operations, monitoring, or maintenance]

**References**: [AWS documentation links]

---

### IMPORTANT FINDING

🟡 **IMPORTANT**: [Security Issue Title]

[Same structure as CRITICAL]

---

### SUGGESTION FINDING

🟢 **SUGGESTION**: [Security Issue Title]

[Same structure as CRITICAL]

### Report layout

Start the report with these sections:

```markdown
# Security Policy Validation Report

## Validation Summary

| Metric                       | Score       | Status                       |
| ---------------------------- | ----------- | ---------------------------- |
| IAM Policy Security          | [0-100]     | [ Pass / Warning / Fail]     |
| Encryption Coverage          | [0-100]     | [ Pass / Warning / Fail]     |
| Audit Logging                | [0-100]     | [ Pass / Warning / Fail]     |
| Compliance Readiness         | [0-100]     | [ Pass / Warning / Fail]     |
| **Overall Security Posture** | **[0-100]** | **[ Pass / Warning / Fail]** |

**Total Issues**: [X] CRITICAL, [Y] IMPORTANT, [Z] SUGGESTION

**Status Legend**:

- Pass: Score ≥ 80
- Warning: Score 60-79
- Fail: Score < 60

## CRITICAL (Must Fix Before Deployment)

[List all CRITICAL findings using template]

## IMPORTANT (Should Fix)

[List all IMPORTANT findings using template]

## SUGGESTION (Consider Fixing)

[List all SUGGESTION findings using template]

## Security Metrics Breakdown

### IAM Policy Security Score: [X]/100

- No wildcard actions or resources
- Missing IAM conditions for fine-grained control
- Permission boundaries implemented
- **Recommendation**: [Specific improvement]

### Encryption Coverage Score: [X]/100

- All data stores encrypted at rest
- TLS not enforced for API Gateway
- KMS key rotation enabled
- **Recommendation**: [Specific improvement]

### Audit Logging Completeness Score: [X]/100

- CloudTrail enabled in all regions
- Log file validation enabled
- Missing VPC Flow Logs
- **Recommendation**: [Specific improvement]

### Compliance Readiness Score: [X]/100

- GDPR: Encryption and access controls compliant
- HIPAA: PHI found in CloudWatch Logs
- PCI-DSS: Network segmentation compliant
- **Recommendation**: [Specific improvement]
```

After the Security Metrics Breakdown, add the sections that apply (Threat Model Coverage, Compliance Gap Analysis, Iteration Progress, Recommendations Summary, Iteration Guidance). Read `references/report-templates.md` before you write them; it has their layout.

## Quality Gate

**CRITICAL (must fix):**

- Wildcard actions on sensitive services without documented justification
- Cross-account trust with no condition that limits which principal can assume the role, such as `sts:ExternalId`, `aws:PrincipalOrgID`, `aws:PrincipalArn`, or `aws:SourceAccount`/`aws:SourceArn` for service principals. Transport or time conditions (`aws:SecureTransport`, `aws:CurrentTime`) do not count
- KMS key policies allow `kms:*` to non-admin principals
- S3 bucket policies allow public access
- No CloudTrail trail at all
- KMS key rotation off where a compliance framework or the design requires it
- Anything else on the CRITICAL list in Severity Mapping

**IMPORTANT (should fix):**

- Roles have permissions not required by any documented access pattern
- Missing `aws:RequestedRegion` conditions for region-locked services
- No resource tagging conditions to scope access
- CloudTrail single-region, without global service events, log file validation, or KMS encryption

**SUGGESTION:**

- Could add `aws:CalledVia` conditions for service-to-service calls
- Could tighten `s3:GetObject` to specific key prefixes

Present findings as: CRITICAL → IMPORTANT → SUGGESTION. Ask "Fix these issues? [y/n]" unless `scope_confirmed` is true, in which case report all the findings and leave fixing to the caller, without asking.
