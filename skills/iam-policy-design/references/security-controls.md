# Security controls detail for iam-policy-design

Detail for STEP 4 of both modes in `SKILL.md`: encryption, audit logging and monitoring, threat model integration and compliance validation. Read it when you design the security controls.

## Encryption and Security Controls

### KMS Key Configuration

- Separate key administrators (manage key) from key users (encrypt/decrypt)
- Enable automatic key rotation
- Use kms:ViaService condition for AWS services
- Create separate keys for different data classification levels

### Encryption at Rest (Service Configurations)

- **S3:** SSE-S3 (SSEAlgorithm: AES256) with SSE-C blocked by default. When the data classification needs a customer managed key: SSEAlgorithm: aws:kms, KMSMasterKeyID set to the key's full ARN (never `aws/s3`), BucketKeyEnabled: true
- **DynamoDB:** SSESpecification: Enabled: true, SSEType: KMS, KMSMasterKeyId
- **RDS:** StorageEncrypted: true, KmsKeyId
- **EBS:** Encrypted: true, KmsKeyId
- **EFS:** Encrypted: true, KmsKeyId

**Principles:** Use customer-managed keys for sensitive data and the service's default encryption for less sensitive data (for S3, SSE-S3 rather than the AWS managed `aws/s3` key), enable S3 Bucket Keys with SSE-KMS to reduce KMS costs, encrypt all data stores by default

### Encryption in Transit

- API Gateway: SecurityPolicy: TLS_1_2, CertificateArn (ACM)
- ALB: Protocol: HTTPS, Port: 443, SslPolicy: ELBSecurityPolicy-TLS-1-2-2017-01
- CloudFront: MinimumProtocolVersion: TLSv1.2_2021
- VPC endpoints for private AWS service connectivity

### VPC Endpoint Configuration

- **Gateway Endpoints:** S3, DynamoDB (no cost)
- **Interface Endpoints:** Secrets Manager, KMS, Systems Manager, CloudWatch Logs, STS, ECR, Lambda
- Enable private DNS for interface endpoints
- Configure security groups to allow traffic from application subnets
- Use VPC endpoint policies to restrict access

## Audit Logging and Monitoring

### CloudTrail Configuration

Take the trail settings from `setting-up-cloudtrail-multi-region`: one multi-region trail with global service events, log file validation and KMS encryption, plus data events for sensitive resources.

### Service-Specific Logging

- **S3:** Server access logging to audit bucket
- **VPC:** Flow Logs to CloudWatch Logs (ALL traffic)
- **Lambda:** CloudWatch Logs with 90-day retention
- **API Gateway:** Access logging and execution logging
- **RDS:** Enable CloudWatch Logs exports (audit, error, general, slowquery)
- **ALB:** Access logs to S3

### CloudWatch Alarms (Critical Security Events)

Create metric filters and alarms for:

- Unauthorized API calls: `{ ($.errorCode = "*UnauthorizedOperation") || ($.errorCode = "AccessDenied*") }`
- Root account usage: `{ $.userIdentity.type = "Root" && $.userIdentity.invokedBy NOT EXISTS }`
- IAM policy changes: `{($.eventName=PutGroupPolicy)||($.eventName=PutRolePolicy)||($.eventName=AttachRolePolicy)...}`
- Security group changes: `{ ($.eventName = AuthorizeSecurityGroupIngress) || ... }`
- Failed authentication: `{ ($.eventName = ConsoleLogin) && ($.errorMessage = "Failed authentication") }`
- KMS key deletion: `{ ($.eventSource = kms.amazonaws.com) && (($.eventName = DisableKey) || ($.eventName = ScheduleKeyDeletion)) }`
- S3 bucket policy changes: `{ ($.eventSource = s3.amazonaws.com) && (($.eventName = PutBucketPolicy) || ...) }`
- CloudTrail changes: `{ ($.eventName = CreateTrail) || ($.eventName = DeleteTrail) || ... }`

**Alarm Configuration:** Threshold: 1, SNS topic for notifications, separate critical alerts from high priority

### GuardDuty and Security Hub

- **GuardDuty:** Enable in all regions, FindingPublishingFrequency: FIFTEEN_MINUTES, enable S3 logs, Kubernetes audit logs, malware protection
- **Security Hub:** Enable with standards (AWS Foundational Security Best Practices, CIS AWS Foundations Benchmark, PCI-DSS if applicable)

### Log Retention

- **Operational:** 90 days (CloudWatch Logs, VPC Flow Logs, Lambda logs, API Gateway logs)
- **Compliance:** 7 years (CloudTrail, S3 access logs for sensitive buckets, RDS audit logs)
- **Cost Optimization:** Use S3 lifecycle policies (0-30 days: Standard, 30-90: Standard-IA, 90-365: Glacier Instant, 365+: Glacier Deep Archive)

## Threat Model Integration

### Threat-to-Control Mapping Workflow

**STEP 1: Extract Threats**
Parse threat model to identify: Threat ID, description, actor, attack vector, severity, affected assets, existing mitigations

**STEP 2: Map Threats to Security Control Categories**

- **IAM Policy Controls:** Unauthorized access → least privilege with conditions; Privilege escalation → permission boundaries; Cross-account → resource-based policies with explicit trust
- **Encryption Controls:** Data exfiltration → KMS encryption, VPC endpoints; Data tampering → encryption at rest, S3 versioning; Man-in-the-middle → TLS enforcement
- **Audit Logging Controls:** Insider threats → CloudTrail, S3 access logs; Unauthorized changes → CloudTrail with log file validation; Compliance violations → comprehensive logging
- **Network Security Controls:** DDoS → AWS Shield, WAF; Network intrusion → security groups, NACLs; Lateral movement → network segmentation
- **Monitoring Controls:** Anomalous behavior → GuardDuty; Threat detection → Security Hub; Incident response → automated remediation

**STEP 3: Design Security Controls for Each Threat**
For each threat, specify: Threat ID, description, severity, specific mitigations (IAM policies, encryption, logging, monitoring, network controls)

**STEP 4: Validate Threat Coverage**
Ensure every threat has at least one security control, verify mitigations are specific and actionable, confirm mitigations address root cause

**STEP 5: Generate Threat Mitigation Coverage Report**

| Threat ID | Threat Description       | Severity | Affected Assets | Security Controls                                                               | Mitigation Status | Validation Method                            |
| --------- | ------------------------ | -------- | --------------- | ------------------------------------------------------------------------------- | ----------------- | -------------------------------------------- |
| T-001     | Unauthorized data access | Critical | S3, DynamoDB    | IAM policies with conditions, KMS encryption, S3 access logs, CloudWatch alarms | Mitigated         | IAM Policy Simulator, penetration testing    |
| T-002     | Data exfiltration        | Critical | DynamoDB, S3    | VPC endpoints, IAM conditions, GuardDuty, VPC Flow Logs                         | Mitigated         | Network traffic analysis, GuardDuty findings |
| T-003     | Privilege escalation     | High     | IAM roles       | Permission boundaries, explicit denies, CloudWatch alarms                       | Mitigated         | IAM Access Analyzer, policy testing          |

**Mitigation Status:** Mitigated (fully addressed), Partial (gaps remain), Not Mitigated (no controls)

**Validation Methods:** IAM Policy Simulator, penetration testing, security scanning (Config, Security Hub, GuardDuty), audit log review, compliance scanning, automated testing, red team exercises

**Validation Schedule:** Critical threats quarterly, High semi-annually, Medium/Low annually, after any control changes

### Threat Mitigation Examples

**Example 1: Unauthorized Access to Customer Data**

- Threat: Unauthorized users accessing customer PII in DynamoDB
- IAM Policy: `"Action": ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:PutItem"]` with `"Condition": {"ForAllValues:StringEquals": {"dynamodb:LeadingKeys": ["${aws:userid}"]}, "Null": {"dynamodb:LeadingKeys": "false"}}`. `ForAllValues` passes when the key is absent, so the `Null` check on the same key is required
- Encryption: DynamoDB encryption with KMS customer-managed key
- Logging: CloudTrail data events, CloudWatch alarm for unauthorized access

**Example 2: Data Exfiltration via S3**

- Threat: Malicious actor copying sensitive data from S3 to external account
- IAM Policy: `"Condition": {"StringNotEquals": {"aws:SourceVpce": "vpce-id"}}`
- Encryption: S3 bucket policy denying non-TLS requests, default encryption with a customer managed KMS key for this sensitive data, VPC endpoint
- Logging: S3 access logs, CloudTrail data events, CloudWatch alarm, GuardDuty

**Example 3: Privilege Escalation**

- Threat: User modifying their own IAM policy to gain admin access
- IAM Policy: `"Effect": "Deny", "Action": ["iam:PutUserPolicy", "iam:AttachUserPolicy"]`
- Permission Boundary: Prevents IAM policy modifications
- Logging: CloudTrail, CloudWatch alarm for IAM policy changes, Security Hub, automated remediation

## Compliance Validation

When the user or the design under review names a compliance framework (GDPR, HIPAA, PCI-DSS, SOC 2), or the design handles regulated data (PHI, cardholder data, personal data of people in the EU), or the user asks for a compliance gap report, open `compliance-checklists.md` (in this folder). It holds the GDPR, HIPAA, PCI-DSS, and SOC 2 control checklists and the citations to use, shared with `policy-validation`.

### Compliance Gap Workflow

1. Review compliance requirements for each framework
2. Assess current security posture, map controls to requirements
3. Prioritize gaps: Critical (immediate), High (30 days), Medium (90 days), Low (180 days)
4. Generate gap report: Framework, Requirement, Current State, Gap, Remediation, Effort, Priority, Timeline
5. Develop remediation plan with owners and deadlines
6. Validate compliance after remediation, document evidence
