# Validation categories for policy-validation

The ten review categories of `SKILL.md`: what to check, the detection logic and the "Flag as" line of each check. Severity comes from Severity Mapping in `SKILL.md`, which wins over a check's "Flag as" line. A category heading sets review order only. Scores come from the rubric in STEP 4 of `SKILL.md`.

## Validation Framework

Validate security designs across these categories:

### CATEGORY 1: IAM POLICY DESIGN (review first)

Check for:

- Wildcard actions (`Action: "*"`) without justification
- Wildcard resources (`Resource: "*"`) without justification
- Missing IAM conditions for fine-grained access control
- Over-permissive policies granting unnecessary permissions
- Missing permission boundaries for delegated administration (ONLY if the role policy is actually defined)
- Policies not following least privilege principle
- Unused permissions (granted but never used)
- Cross-account access without proper restrictions

**Wildcard Action Detection Logic**:

- Scan all IAM policies for `"Action": "*"` or `"Action": ["*"]`
- Flag as CRITICAL if found without explicit justification
- Recommend specific AWS service actions based on resource types
- Example: Replace `s3:*` with `["s3:GetObject", "s3:PutObject", "s3:ListBucket"]`

**Wildcard Resource Detection Logic**:

- Scan all IAM policies for `"Resource": "*"` or `"Resource": ["*"]`
- Flag as CRITICAL if found without explicit justification
- Recommend specific ARN patterns with account ID, region, and resource identifiers
- Example: Replace `*` with `arn:aws:s3:::bucket-name/path/${aws:userid}/*`

**Missing or Unsafe IAM Conditions**:

- Check if policies lack condition blocks for fine-grained access control
- Load the AWS MCP server's `aws-iam` skill through `find-aws-skills` and check each statement against its verified edge cases: `ForAllValues` without a `Null` check on the same key, case-sensitive `aws:TagKeys` matches in a Deny, `iam:PassRole` on `Resource: "*"`, and the direct privilege-escalation actions. Check each service role's trust policy against its `references/aws-iam-role-management.md`, which requires the confused-deputy keys `aws:SourceArn` and `aws:SourceAccount` when the assuming service supports them. Rate what it flags with the Severity Mapping above
- This skill's own rule, not taken from `aws-iam`: a resource-based policy that grants a service or another account access needs `aws:SourceArn`, `aws:SourceAccount` or `aws:PrincipalOrgID`
- Without the AWS MCP server, check the edge cases named above directly, and state in the report that `aws-iam` was not consulted
- For S3 bucket policies and settings, read `references/audit-checklist.md` from the `securing-s3-buckets` skill as a list of controls and judge each one from the design or IaC. Its audit workflow runs AWS CLI commands against a live bucket; run none of them. Rate a control that fails or is not configured the same way. A control on the Severity Mapping CRITICAL list stays CRITICAL whatever its checklist tier; otherwise Critical and High become IMPORTANT, and Medium and Low become SUGGESTION

**Permission Boundary Validation**:

- Check if delegated administration roles have permission boundaries
- Flag as IMPORTANT if missing for roles with `iam:*` or `sts:AssumeRole` permissions
- Recommend managed policy boundaries like `PowerUserAccess` or custom boundaries

Score the category with the IAM Policy Security Score in STEP 4.

### CATEGORY 2: ENCRYPTION COVERAGE (review first)

Check for:

- RDS instances or EBS volumes without encryption at rest
- S3 or DynamoDB data that needs SSE-KMS or a customer managed key but uses the default encryption
- Missing TLS enforcement for data in transit
- KMS keys without rotation enabled
- Weak encryption algorithms (< AES-256)
- Missing VPC endpoints for private AWS service access
- Unencrypted backups or snapshots
- Missing encryption for logs and audit trails

**Data Store Encryption Detection**:

- **S3 Buckets**: A missing `BucketEncryption` is not a finding by itself, since S3 applies SSE-S3 to every new object. If the data needs SSE-KMS or a customer managed key, check for `SSEAlgorithm: aws:kms` and `KMSMasterKeyID`
- **DynamoDB Tables**: A missing `SSESpecification` is not a finding by itself, since DynamoDB encrypts with an AWS owned key. If the data needs a customer managed key, check for `SSEEnabled: true` and `KMSMasterKeyId`
- **RDS Instances**: Check for `StorageEncrypted: true` with `KmsKeyId`
- **EBS Volumes**: Check for `Encrypted: true` with `KmsKeyId`
- Flag as CRITICAL if an RDS instance or EBS volume lacks encryption at rest, or if S3 or DynamoDB data that needs SSE-KMS or a customer managed key is left on default keys

**TLS Enforcement Validation**:

- **S3 Bucket Policies**: Check for policy statement denying requests where `"aws:SecureTransport": "false"`
- **API Gateway**: Check custom domain names for `SecurityPolicy: TLS_1_2` or any enhanced `SecurityPolicy_*` policy (not `TLS_1_0`). An enhanced policy also needs an endpoint access mode set; AWS recommends `STRICT`
- **Application Load Balancer**: Check for HTTPS listeners with TLS 1.2+ policy
- **CloudFront**: Check for `ViewerProtocolPolicy: https-only` and `MinimumProtocolVersion: TLSv1.2_2021`
- Flag as CRITICAL if TLS enforcement is missing for any service handling sensitive data

**KMS Key Rotation Validation**:

- Check for `EnableKeyRotation: true` on all KMS customer-managed keys
- Verify the rotation period meets the requirement: 365 days by default, configurable from 90 to 2560 days (`RotationPeriodInDays`)
- Flag as CRITICAL if rotation is disabled and a named compliance framework or the design requires it; otherwise flag as IMPORTANT if rotation is disabled for keys encrypting sensitive data
- Recommend enabling automatic rotation for all customer-managed keys

**KMS Key Policy Validation**:

- Check for least privilege separation between key administrators and key users
- Key administrators should have: `kms:Create*`, `kms:Describe*`, `kms:Enable*`, `kms:List*`, `kms:Put*`, `kms:Update*`, `kms:Revoke*`, `kms:Disable*`, `kms:Get*`, `kms:Delete*`, `kms:ScheduleKeyDeletion`, `kms:CancelKeyDeletion`
- Key users should have: `kms:Encrypt`, `kms:Decrypt`, `kms:ReEncrypt*`, `kms:GenerateDataKey*`, `kms:DescribeKey`
- Flag as IMPORTANT if key administrators also have decrypt permissions (violates separation of duties)

**VPC Endpoint Validation**:

- Check for VPC gateway endpoints for S3 and DynamoDB
- Check for VPC interface endpoints for other AWS services (Secrets Manager, KMS, etc.)
- Flag as SUGGESTION if resources access AWS services over internet gateway instead of VPC endpoints
- Recommend private connectivity through VPC endpoints for security and cost optimization

### CATEGORY 3: AUDIT LOGGING (review second)

Check for:

- CloudTrail not enabled or not multi-region
- CloudTrail logs not encrypted
- Missing log file validation
- Missing service-specific logs (S3 access, VPC Flow Logs)
- Insufficient log retention periods (< 90 days for compliance)
- Logs not stored in secure, encrypted buckets
- Missing CloudWatch Logs for application logging

**CloudTrail Multi-Region Validation**:

- Check for `IsMultiRegionTrail: true` on CloudTrail configuration
- Check for `IncludeGlobalServiceEvents: true` to capture IAM, STS, CloudFront events
- Flag as CRITICAL if no trail exists; flag as IMPORTANT if the trail is single-region or misses global service events
- Recommend single multi-region trail for centralized audit logging

**CloudTrail Encryption and Log File Validation**:

- Check for `KmsKeyId` on CloudTrail configuration (logs encrypted with KMS)
- Check for `EnableLogFileValidation: true` for integrity verification
- Flag as IMPORTANT if CloudTrail logs are not encrypted or lack validation
- Recommend KMS encryption and log file validation for tamper detection

**Service-Specific Logging Detection**:

- **S3 Access Logs**: Check for `LoggingConfiguration` on S3 buckets with `TargetBucket` and `TargetPrefix`
- **VPC Flow Logs**: Check for `FlowLog` resources with `ResourceType: VPC` or `ResourceType: Subnet`
- **Lambda Logs**: Check for CloudWatch Logs group `/aws/lambda/function-name`
- **API Gateway Logs**: Check for `AccessLogSettings` with CloudWatch Logs destination
- Flag as SUGGESTION if service-specific logs are missing for critical resources

**Log Retention Period Validation**:

- Check CloudWatch Logs retention: Minimum 90 days for operational logs
- Check S3 lifecycle policies: Minimum 7 years for compliance audit trails (HIPAA, SOC 2)
- Flag as IMPORTANT if retention periods are insufficient for compliance requirements
- Recommend tiered retention: 90 days in CloudWatch → 1 year in S3 Standard → 7 years in S3 Glacier

**CloudWatch Alarm Validation**:

- Check for alarms on critical security events:
  - Unauthorized API calls (CloudTrail filter: `errorCode = *UnauthorizedOperation OR errorCode = AccessDenied*`)
  - Root account usage (CloudTrail filter: `userIdentity.type = Root`)
  - IAM policy changes (CloudTrail filter: `eventName = DeleteGroupPolicy OR eventName = DeleteRolePolicy OR eventName = DeleteUserPolicy OR eventName = PutGroupPolicy OR eventName = PutRolePolicy OR eventName = PutUserPolicy`)
  - Security group changes (CloudTrail filter: `eventName = AuthorizeSecurityGroupIngress OR eventName = AuthorizeSecurityGroupEgress OR eventName = RevokeSecurityGroupIngress OR eventName = RevokeSecurityGroupEgress`)
  - Failed authentication attempts (CloudTrail filter: `eventName = ConsoleLogin AND errorMessage = "Failed authentication"`)
  - KMS key deletion or disabling (CloudTrail filter: `eventSource = kms.amazonaws.com AND (eventName = DisableKey OR eventName = ScheduleKeyDeletion)`)
- Flag as IMPORTANT if critical alarms are missing
- Recommend SNS topic subscriptions for security team notifications

### CATEGORY 4: THREAT MODEL COVERAGE (review second)

**Threat Model Integration Validation**:

- Verify the security design explicitly states whether threat model was provided as input or inferred
- If threat model was provided, validate that the design references it correctly
- If threat model was inferred, verify that inferred threats are documented

Check for:

- Threats without corresponding security controls
- Incomplete threat mitigations
- Missing security controls for identified threats
- Threats not validated with security testing
- Insufficient threat detection capabilities
- Threat-to-control mapping table missing or incomplete
- Mitigation status not documented for each threat

**Threat-to-Control Mapping Validation Logic**:

- Parse threat model document for threat identifiers (T-001, T-002, etc.)
- For each threat, verify at least one security control is assigned
- Check that security control actually mitigates the threat (not just mentioned)
- Flag as CRITICAL if any threat lacks a security control

**Unauthorized Access Threat Detection**:

- Check if threat model includes unauthorized access threats
- Verify IAM policies implement least privilege with conditions
- Verify MFA is enforced for privileged accounts
- Verify permission boundaries are used for delegated administration
- Flag as CRITICAL if unauthorized access threats exist without IAM restrictions

**Data Protection Threat Detection**:

- Check if threat model includes data exfiltration or data tampering threats
- Verify encryption at rest is enabled for all data stores
- Verify TLS enforcement for data in transit
- Verify VPC endpoints are used for private AWS service access
- Verify S3 bucket policies deny non-SSL requests
- Flag as CRITICAL if data protection threats exist without encryption controls

**Audit Logging Coverage Validation**:

- Check if threat model includes insider threats or external attacks
- Verify CloudTrail is enabled in all regions with log file validation
- Verify service-specific logs are enabled (S3 access logs, VPC Flow Logs)
- Verify CloudWatch alarms are configured for security events
- Verify GuardDuty is enabled for threat detection
- Flag as IMPORTANT if threat detection threats exist without comprehensive audit logging

**Threat Coverage Gap Report Generation**:

- Create table with columns: Threat ID, Threat Description, Assigned Controls, Mitigation Status, Gap Analysis
- For each unmitigated threat, provide:
  - Specific security control recommendations
  - Implementation effort estimate (Low/Medium/High)
  - Security impact if not mitigated (CRITICAL/IMPORTANT/SUGGESTION)
  - Remediation code examples (IAM policies, encryption configs, etc.)

### CATEGORY 5: COMPLIANCE GAPS (review first)

Check for:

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

**Compliance Gap Report Generation**:

- For each compliance framework, create section with:
  - Each control marked compliant, partial (with the specific gap), or violated, as in the example gap analysis in `compliance-checklists.md`
  - Remediation priority (CRITICAL/IMPORTANT/SUGGESTION)
  - Estimated implementation effort (hours)
  - Regulatory citations for each requirement

**Compliance Finding Prioritization**:

- **CRITICAL**: Violations that could result in regulatory penalties or data breaches
- **IMPORTANT**: Violations that significantly increase compliance risk
- **SUGGESTION**: Partial compliance with minor gaps, or optional improvements beyond minimum compliance requirements

### CATEGORY 6: MONITORING AND ALERTING (review second)

Check for:

- GuardDuty not enabled
- AWS Security Hub CSPM not enabled
- Missing CloudWatch alarms for security events
- No automated remediation for security violations
- Missing SNS notifications for critical alerts
- Insufficient monitoring coverage

### CATEGORY 7: NETWORK SECURITY (review second)

Check for:

- Overly permissive security groups (0.0.0.0/0 for non-HTTP/HTTPS)
- Missing VPC endpoints for AWS services
- Public access to resources that should be private
- Missing WAF protection for web applications
- Insufficient network segmentation
- Missing bastion hosts or Session Manager for SSH access

### CATEGORY 8: SECRETS MANAGEMENT (review second)

Check for:

- Hardcoded secrets in code or configuration
- Long-term access keys instead of temporary credentials
- Missing Secrets Manager or Parameter Store usage
- Secrets not encrypted with KMS
- Missing automatic secret rotation
- Secrets access not audited

### CATEGORY 9: IDENTITY MANAGEMENT (review second)

Check for:

- Long-term access keys instead of IAM roles
- Missing MFA for privileged accounts
- Weak password policies
- Shared credentials across users or applications
- Root account usage for daily operations
- Missing IAM Access Analyzer usage

### CATEGORY 10: SECURITY TESTING (review if time allows)

Check for:

- Missing IAM Policy Simulator validation
- No penetration testing plan
- Missing compliance scanning with AWS Config
- Insufficient security testing recommendations
- No automated security validation in CI/CD
