# Threat coverage gap report

| Threat ID | Threat Description | Assigned Controls | Mitigation Status | Gap Analysis |
|---|---|---|---|---|
| T-001 | Unauthorized access to customer records | Least-privilege IAM roles, MFA | Mitigated | None |
| T-002 | Data exfiltration from the export bucket | None | Not mitigated | Needs encryption, a VPC endpoint and a bucket policy |
| T-003 | Insider tampering with audit logs | CloudTrail with validation, partial alarms | Partial | Add alarms for log changes |
