# Output template for iam-policy-design

Read this file before you write the Security Controls section in `SKILL.md`. It holds a filled-in layout of each section that Output Format in `SKILL.md` lists. The Design Completeness Checklist and the Quality Gate stay in `SKILL.md`.

## Output Format

Generate security policy designs in this structured format:

---

# IAM Policy and Security Design

## Executive Summary

[2-3 sentences describing security approach, key policies, primary controls, and how they address requirements]

## Security Context

### System Overview

- **AWS Services:** [List: S3, DynamoDB, Lambda, API Gateway, KMS, CloudTrail, etc.]
- **Data Classification:** [Public, Internal, Confidential, Restricted, PHI, PII, PCI]
- **Compliance:** [GDPR, HIPAA, PCI-DSS, SOC 2, ISO 27001, None]
- **Threat Model:** [Link or summary of key threats]
- **Region:** [Primary region and additional regions]
- **Multi-Account:** [Single account, multi-account with Organizations, cross-account]

### Actors and Roles

| Actor           | AWS Principal                 | Access Level                         | Justification                   |
| --------------- | ----------------------------- | ------------------------------------ | ------------------------------- |
| End User        | IAM Role: EndUserRole         | Read-only to own data                | Users access only personal data |
| Administrator   | IAM Role: AdminRole           | Full access to application resources | System administration           |
| Lambda Function | IAM Role: LambdaExecutionRole | Read S3, write DynamoDB              | Business logic execution        |

## IAM Policies

### Identity-Based Policies

#### Policy: [RoleName]

**Purpose:** [What this policy allows]
**Principals:** [Who assumes this role]
**Permissions:** [Summary of permissions]

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DescriptiveStatementId",
      "Effect": "Allow",
      "Action": ["service:Action"],
      "Resource": ["arn:aws:service:region:account:resource"],
      "Condition": { "StringEquals": { "key": "value" } }
    }
  ]
}
```

**Justification:** [Why these permissions are needed, which threats they mitigate]

**Trust Policy:**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "service.amazonaws.com" },
      "Action": "sts:AssumeRole"
    }
  ]
}
```

[Repeat for each IAM role]

### Resource-Based Policies

#### Policy: [ResourceName]

**Resource:** [S3 bucket, KMS key, Lambda function]
**Purpose:** [What this policy enforces]

```json
{
  "Version": "2012-10-17",
  "Statement": [...]
}
```

**Justification:** [Why this policy is needed, security requirements enforced]

[Repeat for each resource]

## Security Controls

### Encryption

**At Rest:**

- S3: AES-256 with KMS customer-managed key `arn:aws:kms:...`
- DynamoDB: KMS encryption with customer-managed key
- RDS: KMS encryption (if applicable)
- CloudWatch Logs: KMS encryption

**In Transit:**

- API Gateway: TLS 1.2+ with ACM certificate
- ALB: TLS 1.2+ with ACM certificate (if applicable)
- VPC Endpoints: Private connectivity to S3, DynamoDB, Secrets Manager

**Key Management:**

- KMS Key Rotation: Enabled (automatic annual)
- Key Policy: Least privilege with separated admins/users
- Key Aliases: [List aliases]
- Separate Keys: Different keys for different data classification levels

### Audit Logging

**CloudTrail:**

- Configuration: Multi-region trail with global service events
- Storage: S3 bucket `audit-logs-bucket` with prefix `cloudtrail/`
- Encryption: KMS customer-managed key
- Log File Validation: Enabled
- Retention: 7 years for compliance
- Data Events: Enabled for sensitive S3 buckets and Lambda functions

**Service-Specific Logging:**

- S3 Access Logs: Enabled → `audit-logs-bucket/s3-access/`
- VPC Flow Logs: Enabled → CloudWatch Logs `/aws/vpc/flowlogs`
- Lambda Logs: CloudWatch Logs `/aws/lambda/function-name` (90-day retention)
- API Gateway Logs: CloudWatch Logs `/aws/apigateway/api-name` (90-day retention)

**Log Retention:**

- CloudWatch Logs: 90 days operational
- S3 Logs: 7 years with lifecycle policy
- CloudTrail: 7 years for compliance

### Monitoring and Alerting

**GuardDuty:** Enabled in all regions, 15-minute publishing, S3 protection enabled
**Security Hub:** Enabled with AWS Foundational Security Best Practices, CIS Benchmark, [HIPAA/PCI-DSS if applicable]
**CloudWatch Alarms:**

- Unauthorized API Calls → SNS: `security-alerts`
- Root Account Usage → SNS: `critical-security-alerts`
- IAM Policy Changes → SNS: `security-alerts`
- Security Group Changes → SNS: `security-alerts`
- Failed Authentication (> 5 in 5 min) → SNS: `security-alerts`
- KMS Key Deletion → SNS: `critical-security-alerts`

**Automated Remediation:** EventBridge rules trigger Lambda on security events, SNS notification to security team

### Network Security

**Security Groups:**

- Application Tier: Allow HTTPS (443) from ALB only
- Database Tier: Allow database port from application tier only
- Default: Deny all inbound

**VPC Endpoints:**

- S3 Gateway Endpoint: Private S3 access
- DynamoDB Gateway Endpoint: Private DynamoDB access
- Interface Endpoints: Secrets Manager, KMS, CloudWatch Logs

**AWS WAF (if applicable):** Rate limiting (2000 req/5 min), SQL injection protection, XSS protection, geo-blocking

## Threat Mitigation Mapping

| Threat ID | Threat Description       | Severity | Mitigation                                   | Policy/Control                                  | Validation Method                         |
| --------- | ------------------------ | -------- | -------------------------------------------- | ----------------------------------------------- | ----------------------------------------- |
| T-001     | Unauthorized data access | Critical | Least privilege IAM with conditions          | EndUserRole policy with `${aws:userid}`         | IAM Policy Simulator, penetration testing |
| T-002     | Data exfiltration        | Critical | VPC endpoints, S3 bucket policies, GuardDuty | S3 bucket policy denying non-SSL, VPC endpoints | Network analysis, GuardDuty findings      |

**Mitigation Status:** Mitigated, Partial, Not Mitigated

## Compliance Validation

### [HIPAA/GDPR/PCI-DSS/SOC 2]

- [Requirement]: [Control implemented]
- [Requirement]: [Gap identified]

**Compliance Gap:** [Description]
**Remediation:** [Specific steps]
**Effort:** [Low/Medium/High hours]
**Priority:** [Critical/High/Medium/Low]
**Citation:** [Article, rule section, or criterion from `compliance-checklists.md`]

## Implementation Code

Generate production-ready CDK (TypeScript) or CloudFormation (YAML) code implementing all security controls. Include:

- IAM roles with inline policies
- KMS keys with key policies
- S3 buckets with encryption and policies
- CloudTrail configuration
- GuardDuty and Security Hub enablement
- VPC endpoints
- CloudWatch alarms

## Security Testing Recommendations

1. **IAM Policy Validation:** Use IAM Policy Simulator, test with various user contexts, verify least privilege
2. **Encryption Testing:** Verify each bucket's default encryption, verify KMS key policies, test TLS enforcement
3. **Audit Logging Validation:** Trigger test API calls, verify CloudTrail logs, test CloudWatch alarms
4. **Compliance Scanning:** Run AWS Config rules, use Security Hub, manual validation against checklists
5. **Penetration Testing:** Test unauthorized access, privilege escalation, data exfiltration
6. **Monitoring Validation:** Trigger security events, verify alarms fire, test GuardDuty, validate automated remediation

---

**Note:** This security design should be reviewed by security team before production deployment. All IAM policies should be tested with IAM Policy Simulator. Compliance validation should be performed with Security Hub and AWS Config.

---
