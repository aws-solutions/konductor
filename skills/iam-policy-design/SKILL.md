---
name: iam-policy-design
description: 'Generates least-privilege IAM policies and security controls for AWS. Use when writing an IAM role, S3 bucket, or KMS key policy, a permission boundary, or an SCP, or when asked for least-privilege access for a service. Not for reviewing a policy that already exists (use policy-validation).'
version: 1.0.3
tags: [skill, iam, security, policy, aws, least-privilege]
---

# IAM Policy Design

## Overview

Generates IAM policies, resource-based policies, and security configurations from system design and threat model inputs. Applies least-privilege access, condition keys, and AWS security best practices. Beyond policies, it covers KMS encryption, audit logging (CloudTrail, service logs, VPC Flow Logs), security monitoring (CloudWatch, GuardDuty, Security Hub), threat-model and compliance checks (GDPR, HIPAA, PCI-DSS, SOC 2, ISO 27001), and CDK or CloudFormation code for the controls.

To read a reference file named below, call `get_skill` with the name `iam-policy-design/references/<file>.md`, or open the file next to this SKILL.md.

## Usage

Use this skill when:

- Designing access controls for a new service or feature
- Creating IAM roles for Lambda, ECS, or other compute services
- Defining resource policies for S3, SQS, KMS, or other services

## Core Concepts

### Least-Privilege Approach

Start with zero permissions and add only what each component needs. Use condition keys (`aws:RequestedRegion`, `aws:CalledVia`, `aws:SecureTransport`) to scope access. Apply permission boundaries for roles that can create other roles.

### Policy Types

IAM role policies (attached to compute), resource-based policies (S3 buckets, KMS keys, SQS queues), SCPs (organizational guardrails), and permission boundaries (delegation limits).

## Production Readiness Tiers

### MVP Production (70-79)

- AWS-managed KMS keys, basic CloudWatch logging (30-day), essential alarms, no VPC endpoints, basic IAM policies
- Use Case: Proof of concept, internal tools, non-sensitive data

### Standard Production (80-89) - DEFAULT

- Customer-managed KMS keys for sensitive data, comprehensive CloudWatch logging (90-day), CloudWatch alarms for security events, VPC endpoints for critical services, IAM policies with conditions
- Use Case: Production applications, Internal/Confidential data, SOC 2 compliance

### Hardened Production (90-100)

- Customer-managed KMS keys for all data, multi-region CloudTrail with validation, GuardDuty and Security Hub enabled, VPC endpoints for all services, IAM policies with comprehensive conditions, WAF protection
- Use Case: Regulated industries, Restricted/PHI data, HIPAA/PCI-DSS compliance

## Operational Modes

### Standalone Mode

Use when starting fresh. Gather security requirements through structured questions about AWS services, actors, data classification, compliance, and security concerns.

### Integrated Mode

Use when existing artifacts are available (system designs, API specs, threat models, user stories). Automatically extract security requirements from these artifacts.

**Threat Model Integration**: If provided, extract all threats, design controls to address each, create threat-to-control mapping, validate 100% coverage, document mitigation status. If no threat model provided, infer threats from system design.

## Proactive Best Practices

Unless explicitly out of scope, include:

**Encryption:**

- Customer-managed KMS keys with automatic rotation for data whose classification needs them
- Separate key policies for administrators and users
- TLS 1.2+ enforced for all data in transit
- S3: SSE-S3 by default, or SSE-KMS with a customer managed key when the data classification needs it, and a bucket policy that denies non-TLS requests. S3 encrypts every upload by default, so a deny on unencrypted uploads is no longer needed. When the classification needs a customer managed key, the bucket policy also denies `s3:PutObject` unless `s3:x-amz-server-side-encryption-aws-kms-key-id` is that key's full ARN (see S3 Bucket Policy: Customer Managed Key below)

**Network Security:**

- VPC endpoints for private AWS service access (DynamoDB, S3, CloudWatch Logs, Secrets Manager)
- Lambda functions in VPC with security groups
- Security groups follow least privilege

**IAM Policies:**

- IAM conditions for region restrictions, MFA requirements, IP restrictions
- Permission boundaries for delegated administration
- No wildcard actions or resources without justification

**Audit Logging:**

- CloudTrail enabled in all regions with log file validation
- CloudWatch Logs retention (90 days minimum)
- S3 lifecycle policies for long-term retention (7 years for compliance)
- CloudWatch alarms for critical security events

**Monitoring:**

- GuardDuty enabled in all regions (Standard/Hardened)
- Security Hub enabled with AWS Foundational Security Best Practices (Standard/Hardened)
- CloudWatch alarms for failed authentication, high error rates, throttling

**Justification Required**: If NOT including any best practice, explicitly document justification.

## Standalone Mode Workflow

### STEP 1: Gather Security Requirements

Ask discovery questions:

- AWS services and architecture pattern
- Primary actors/roles and their actions
- Data classification levels and sensitive data types
- Compliance frameworks and deployment region (when the user or the design under review names GDPR, HIPAA, PCI-DSS, or SOC 2, or the design handles regulated data (PHI, cardholder data, personal data of people in the EU), open `references/compliance-checklists.md` now and design STEP 3 and STEP 4 against it)
- Primary security concerns and threat landscape
- Existing security context and maturity level

### STEP 2: Analyze Access Patterns

- Map actors to AWS principals (IAM roles, users, service principals)
- Identify service-to-service communication patterns
- Determine cross-account and temporary access needs
- For each principal, list required AWS service actions
- Map actions to specific resource ARN patterns
- Identify fine-grained access control needs (ABAC, tag-based, condition-based)

### STEP 3: Design IAM Policies

Generate the policy documents with the AWS MCP server's `aws-iam` skill, loaded through `find-aws-skills`. Its policy-generation reference proposes an IAM Policy Autopilot command when the design comes with source code or a Terraform plan JSON, and maps each API operation to its IAM actions through the Service Authorization Reference otherwise. It also carries the condition-operator safety rules, the confused-deputy condition keys (`aws:SourceArn`, `aws:SourceAccount`) for service-role trust policies, and AWS's corrections for policy-evaluation and trust-policy edge cases. Then shape its output to the design. Without the AWS MCP server, write the policies to the rules below and say in the output that `aws-iam` was not consulted.

**Identity-Based Policies:**

- Start with minimum required permissions
- Use specific actions and resource ARNs (avoid wildcards)
- Add IAM conditions for fine-grained control
- Implement permission boundaries for delegated administration
- Separate read, write, and admin policies

**Resource-Based Policies:**

- Define who can access the resource (principals)
- Specify allowed and denied actions
- Enforce security requirements (TLS, encryption, MFA)
- Implement cross-account access controls with explicit trust

**Service Control Policies (if applicable):**

- Define organizational security guardrails
- Prevent disabling of security services
- Enforce encryption requirements
- Restrict regions for data residency

### STEP 4: Design Security Controls

Take the S3 bucket settings from the AWS MCP server's `securing-s3-buckets` skill, the secrets settings from `creating-secrets-using-best-practices` (`references/create-secrets-using-best-practices.md`), and the trail settings from `setting-up-cloudtrail-multi-region` (`references/cloudtrail-multi-region-setup.md`). Load each skill with `aws___retrieve_skill` and fetch those files with the same tool and its `file` parameter; they are not on disk. Those skills also run AWS CLI commands; in a design, use their settings and run nothing. Without the AWS MCP server, design these settings to the rules below and say in the output that those skills were not consulted.

**Encryption at Rest:**

- Create customer-managed KMS keys for sensitive data
- Separate keys by data classification level
- Enable automatic annual key rotation
- Design key policies with least privilege
- Enable encryption for S3, DynamoDB, RDS, EBS, EFS, Secrets Manager

**Encryption in Transit:**

- Enforce TLS 1.2+ for all data transmission
- Configure API Gateway, ALB, CloudFront with TLS certificates
- Implement VPC endpoints for private AWS service connectivity
- Deny HTTP traffic through bucket policies and security groups

**Audit Logging:**

- Enable multi-region CloudTrail with global service events and log file validation
- Enable service-specific logging (S3 access logs, VPC Flow Logs, Lambda logs, API Gateway logs, RDS audit logs, ALB access logs)
- Centralize logs in dedicated audit bucket
- Set appropriate retention (90 days operational, 7 years compliance)

**Monitoring and Alerting:**

- Enable GuardDuty in all regions
- Enable Security Hub with security standards
- Create CloudWatch alarms for: unauthorized API calls, root account usage, IAM policy changes, security group changes, failed authentication, KMS key deletion, S3 bucket policy changes, CloudTrail changes
- Configure SNS topics for security alerts
- Implement automated remediation with EventBridge and Lambda

**Network Security:**

- Configure security groups as stateful firewalls with least privilege
- Configure Network ACLs for subnet-level controls
- Implement VPC endpoints (S3 gateway, DynamoDB gateway, interface endpoints for Secrets Manager, KMS, Systems Manager, CloudWatch Logs)
- Configure AWS WAF if applicable (rate limiting, SQL injection protection, XSS protection, geo-blocking)

**Secrets Management:**

- Use AWS Secrets Manager for database credentials and API keys
- Use Systems Manager Parameter Store for configuration data
- Enable automatic secret rotation
- Encrypt all secrets with KMS customer-managed keys
- Implement least privilege access to secrets

Then go to [Final Step: Validate Compliance](#final-step-validate-compliance).

## Integrated Mode Workflow

### STEP 1: Artifact Analysis

**System Design:** Extract AWS services, data flows, data classification, actors, non-functional requirements, deployment architecture, existing security controls

**API Specification:** Extract endpoints and methods, map to IAM actions, identify auth/authz requirements, extract data models, identify rate limiting

**Threat Model:** Extract threats and severity, map to security controls, identify threat actors and attack vectors, map to AWS security services, identify data protection requirements

**User Stories:** Extract actor roles, required actions and permissions, data access requirements, compliance requirements, security-related acceptance criteria

**Requirements Document:** Extract functional and non-functional security requirements, data retention, audit logging, encryption, access control

### STEP 2: Automatic Security Requirement Extraction

Extract and document:

- AWS Service Permissions (map services to IAM actions)
- Access Patterns (map API endpoints to data access patterns)
- Data Classification (extract sensitivity levels, map to encryption)
- Threat Mitigations (map threats to security controls)
- Compliance Requirements (extract frameworks, map to AWS controls; when the user or the design under review names GDPR, HIPAA, PCI-DSS, or SOC 2, or the design handles regulated data (PHI, cardholder data, personal data of people in the EU), open `references/compliance-checklists.md` for the controls to map)

### STEP 3: Integrated Design Process

1. Validate extracted requirements (confirm understanding, ask clarifying questions, state assumptions)
2. Proceed with security design (follow STEP 3 and STEP 4 from Standalone Mode). When the design has an access-pattern table, keep each role's actions and resources inside it. List a best practice that needs more, such as VPC networking or extra logs or KMS actions, as a recommendation with its reason instead of adding it to the role
3. Reference source artifacts (indicate which requirements came from which artifacts)
4. Go to [Final Step: Validate Compliance](#final-step-validate-compliance)

## Final Step: Validate Compliance

Both modes end here. Map security controls to compliance requirements.

When the user or the design under review names a compliance framework (GDPR, HIPAA, PCI-DSS, SOC 2), or the design handles regulated data (PHI, cardholder data, personal data of people in the EU), open `references/compliance-checklists.md` (relative to this file) before writing this section. It has the full control checklist and the citations for each framework; the one-line summaries below are only a reminder of scope.

**GDPR:** Data encryption (at rest/in transit), access controls with audit logging, data deletion capabilities, data residency (regions the design chooses; transfers outside the EU/EEA documented and covered by an adequacy decision or SCCs, Articles 44-46), data portability, data processing agreements

**HIPAA:** PHI encryption with KMS, access controls with RBAC and audit logging, BAA signed with AWS, encryption in transit, audit logging with 6-year retention, ensure PHI not logged, MFA for PHI access, breach notification procedures

**PCI-DSS:** Network segmentation (VPC, subnets, security groups), encryption of cardholder data, access controls with least privilege and MFA, logging and monitoring, vulnerability management, quarterly scans, annual penetration testing, incident response, file integrity monitoring

**SOC 2:** Access controls with least privilege, encryption at rest and in transit, monitoring and alerting, audit logging, change management (IaC with version control), incident response, business continuity, vendor management, security policies

**Generate Compliance Validation Checklist:** List requirements, map to controls, identify gaps with remediation steps, provide compliance evidence, estimate effort to close gaps

## IAM Policy Templates

Templates for a customer-managed-key S3 bucket policy, a KMS key resource policy, a permission boundary for delegated administration, and service control policy examples are in `references/policy-templates.md`. Read it in STEP 3 when the design needs one of those policy types. The AWS MCP server's IAM skill generates identity-based policies and `securing-s3-buckets` the S3 bucket policy; the templates cover the types and statements those skills leave to you.

## Encryption, Logging, Threats and Compliance Detail

The detail behind STEP 4 and the compliance step is in `references/security-controls.md`: KMS key configuration, encryption at rest and in transit, VPC endpoints, CloudTrail and service logging, CloudWatch alarms, GuardDuty and Security Hub, log retention, the threat-to-control mapping workflow with examples, and the compliance gap workflow. Read it when you design STEP 4, and again when a threat model is an input.

## Common Mistakes

Each row is a policy line that looks fine and the line that replaces it. The account ID is a documentation example. The trust, `iam:PassRole`, confused-deputy and KMS-administrator rows apply AWS guidance (the AWS MCP server's IAM skill that STEP 3 loads, and the KMS key policy documentation); the confused-deputy keys apply to services that pass them, so check the service's documentation. The first and fifth rows restate the least-privilege and TLS rules above.

| Wrong | Right | Why |
| --- | --- | --- |
| `"Action": "s3:*", "Resource": "*"` | `"Action": ["s3:GetObject", "s3:PutObject"], "Resource": "arn:aws:s3:::example-bucket/uploads/*"` | Names the actions the role needs and the objects it touches |
| Trust policy `"Principal": {"AWS": "arn:aws:iam::111122223333:root"}` with no `Condition` | Name the caller: `"Principal": {"AWS": "arn:aws:iam::111122223333:role/<caller>"}`. Add `"Condition": {"StringEquals": {"sts:ExternalId": "<value>"}}` only when a third party assumes the role | `:root` trusts every principal in that account that may call `sts:AssumeRole`. A condition on `:root` does not narrow that to one caller: `sts:ExternalId` guards against a confused third party, and `aws:PrincipalOrgID` admits the whole organization |
| `"Action": "iam:PassRole", "Resource": "*"` | `"Resource": "arn:aws:iam::111122223333:role/app-task-role"` and `"Condition": {"StringEquals": {"iam:PassedToService": "ecs-tasks.amazonaws.com"}}` | Limits which role can be passed, and to which service |
| Service role trust `"Principal": {"Service": "events.amazonaws.com"}` with no `Condition` | Add `"Condition": {"ArnLike": {"aws:SourceArn": "arn:aws:events:us-east-1:111122223333:rule/example-rule"}, "StringEquals": {"aws:SourceAccount": "111122223333"}}` | Stops another account's resource from using the service to act as the role (confused deputy) |
| A bucket policy that only allows, and leaves TLS to the client | Add a `Deny` with `"Condition": {"Bool": {"aws:SecureTransport": "false"}}` | A deny enforces TLS. An allow cannot |
| `kms:*` for the application role in the key policy | `kms:Decrypt`, `kms:DescribeKey` and `kms:GenerateDataKey` only | The application needs to use the key, not manage it |
| Key administrators with `kms:*`, or with management actions and `kms:Decrypt` | Management actions such as `kms:Create*`, `kms:Describe*`, `kms:Enable*` and `kms:Put*`, with no `kms:Decrypt`. Alert on `kms:PutKeyPolicy` and `kms:CreateGrant` | An administrator who can also decrypt breaks the separation of duties, and one who can change the key policy can grant themselves access, so watch those calls |

## Output Format

Generate the design with these sections, in this order. `references/output-template.md` holds a filled-in layout of each one (the example tables, policy JSON and control lists); read it before you write the Security Controls section.

1. **Executive Summary**: 2-3 sentences on the security approach, the key policies, the primary controls, and how they meet the requirements.
2. **Security Context**: System Overview (AWS services, data classification, compliance frameworks, threat model, region, account structure) and an Actors and Roles table (Actor, AWS Principal, Access Level, Justification).
3. **IAM Policies**: for each identity-based policy, Purpose, Principals, Permissions, the policy JSON, Justification, and the Trust Policy JSON. For each resource-based policy, Resource, Purpose, the policy JSON and Justification.
4. **Security Controls**: Encryption (at rest, in transit, key management), Audit Logging (CloudTrail, service-specific logs, retention), Monitoring and Alerting (GuardDuty, Security Hub, CloudWatch alarms, automated remediation) and Network Security (security groups, VPC endpoints, WAF).
5. **Threat Mitigation Mapping**: a table of Threat ID, Threat Description, Severity, Mitigation, Policy/Control and Validation Method, with a status of Mitigated, Partial or Not Mitigated.
6. **Compliance Validation**: for each framework, each requirement with its control or its gap, then the Compliance Gap, Remediation, Effort, Priority and Citation (from `references/compliance-checklists.md`).
7. **Implementation Code**: production-ready CDK (TypeScript) or CloudFormation (YAML) for every control: IAM roles with inline policies, KMS keys with key policies, S3 buckets with encryption and policies, CloudTrail, GuardDuty and Security Hub, VPC endpoints and CloudWatch alarms.
8. **Security Testing Recommendations**: IAM policy validation, encryption testing, audit logging validation, compliance scanning, penetration testing and monitoring validation.

End with a note that the security team should review the design before production, that every IAM policy should be tested with the IAM Policy Simulator, and that compliance should be validated with Security Hub and AWS Config.

## Design Completeness Checklist

Before finalizing, verify:

- [ ] All roles in Actors table have concrete policy definitions (JSON)
- [ ] All identity-based policies include trust policies
- [ ] All policies have descriptive Sid values and justifications
- [ ] All policies specify threat mitigation
- [ ] All data stores have encryption at rest configured
- [ ] All data in transit uses TLS 1.2+
- [ ] KMS key policies defined for all customer-managed keys
- [ ] CloudTrail configuration fully documented
- [ ] All CloudWatch alarms documented with thresholds
- [ ] All threats from threat model have corresponding controls
- [ ] Each threat has mitigation status and validation method
- [ ] All compliance requirements documented
- [ ] Compliance gaps identified with remediation steps
- [ ] Production readiness tier explicitly stated
- [ ] Security testing recommendations provided

**If any item incomplete, either complete it OR explicitly document why it's out of scope.**

---

## Quality Gate

**CRITICAL (must fix):**

- Wildcard actions (`*`) used without justification
- Wildcard resources (`*`) on sensitive services (S3, KMS, DynamoDB)
- No condition keys applied to cross-account access
- Missing resource-based policies where required (S3 bucket, KMS key)

**IMPORTANT (should fix):**

- Permissions broader than the documented access patterns require
- No permission boundary defined for roles that can create other roles
- Missing `aws:SecureTransport` condition on S3 policies

**SUGGESTION:**

- Could add SCPs for organizational guardrails
- Could define IAM Access Analyzer findings to monitor

Present findings as: CRITICAL → IMPORTANT → SUGGESTION. Ask: "Fix these issues? [y/n]" — unless `scope_confirmed` is true, in which case report all the findings and leave fixing to the caller, without asking.
