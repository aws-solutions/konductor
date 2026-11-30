# Threat mitigation mapping

| Threat ID | Threat Description | Severity | Mitigation | Policy/Control | Validation Method | Status |
|---|---|---|---|---|---|---|
| T-101 | Credential theft from a build role | HIGH | Short-lived role sessions with a condition on the CI principal | Role trust policy with aws:SourceArn | IAM Policy Simulator test | Mitigated |
| T-102 | Public exposure of the reports bucket | CRITICAL | Block public access and a deny statement for non-TLS and non-VPC access | Bucket policy | Security Hub control check | Mitigated |
