# Threat model

| ID | Threat | Controls in the design |
|---|---|---|
| T-001 | Unauthorized access to customer records | Least-privilege IAM roles, MFA for operators |
| T-002 | Data exfiltration from the export bucket | None assigned yet |
| T-003 | Insider tampering with audit logs | CloudTrail with log file validation, partial alarms |
