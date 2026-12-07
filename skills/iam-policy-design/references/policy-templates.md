# Policy templates for iam-policy-design

Templates for the policy types that the AWS MCP server's IAM skill and `securing-s3-buckets` leave to the design. Read this file in STEP 3 of `SKILL.md` when the design needs one of them. Replace every placeholder, and keep the conditions.

## IAM Policy Templates

`aws-iam` generates identity-based policies and `securing-s3-buckets` the S3 bucket policy. These templates cover the policy types and statements those skills leave to you.

### S3 Bucket Policy: Customer Managed Key

Default bucket encryption is only a default: a `PutObject` that sends its own `x-amz-server-side-encryption` header (`AES256`, or `aws:kms` with another key) overrides it, and `securing-s3-buckets` has no statement that stops this. When the data classification needs a customer managed key, add this statement to the bucket policy, with the key's full ARN. S3 compares the key it actually uses, from the header or the bucket default, so uploads that rely on the default key still pass:

```json
{
  "Sid": "DenyOtherKmsKeys",
  "Effect": "Deny",
  "Principal": "*",
  "Action": "s3:PutObject",
  "Resource": "arn:aws:s3:::bucket-name/*",
  "Condition": {
    "StringNotEquals": {
      "s3:x-amz-server-side-encryption-aws-kms-key-id": "arn:aws:kms:region:account-id:key/key-id"
    }
  }
}
```

### Resource-Based Policy: KMS Key

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "Enable IAM User Permissions",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::account-id:root" },
      "Action": "kms:*",
      "Resource": "*"
    },
    {
      "Sid": "Allow Key Administrators",
      "Effect": "Allow",
      "Principal": { "AWS": ["arn:aws:iam::account-id:role/KeyAdminRole"] },
      "Action": [
        "kms:Create*",
        "kms:Describe*",
        "kms:Enable*",
        "kms:List*",
        "kms:Put*",
        "kms:Update*",
        "kms:Revoke*",
        "kms:Disable*",
        "kms:Get*",
        "kms:Delete*",
        "kms:ScheduleKeyDeletion",
        "kms:CancelKeyDeletion"
      ],
      "Resource": "*"
    },
    {
      "Sid": "Allow Key Users",
      "Effect": "Allow",
      "Principal": { "AWS": ["arn:aws:iam::account-id:role/ApplicationRole"] },
      "Action": ["kms:Decrypt", "kms:DescribeKey", "kms:GenerateDataKey"],
      "Resource": "*"
    },
    {
      "Sid": "Allow AWS Services",
      "Effect": "Allow",
      "Principal": {
        "Service": ["s3.amazonaws.com", "dynamodb.amazonaws.com", "logs.amazonaws.com"]
      },
      "Action": ["kms:Decrypt", "kms:GenerateDataKey"],
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "kms:ViaService": ["s3.region.amazonaws.com", "dynamodb.region.amazonaws.com"]
        }
      }
    }
  ]
}
```

**Principles:** Separate key administrators from key users, key admins manage but cannot use key, key users encrypt/decrypt but cannot manage, allow AWS services via service principals with kms:ViaService condition

### Permission Boundary for Delegated Administration

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowedServices",
      "Effect": "Allow",
      "Action": ["s3:*", "dynamodb:*", "lambda:*", "logs:*", "cloudwatch:*"],
      "Resource": "*"
    },
    {
      "Sid": "DenySecurityServiceChanges",
      "Effect": "Deny",
      "Action": ["iam:*", "kms:*", "cloudtrail:*", "guardduty:*", "securityhub:*", "config:*"],
      "Resource": "*"
    }
  ]
}
```

**Principles:** Define maximum permissions, explicitly deny security-critical services, prevent privilege escalation

### Service Control Policy Examples

**Deny Disabling Security Services:**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyDisableCloudTrail",
      "Effect": "Deny",
      "Action": ["cloudtrail:StopLogging", "cloudtrail:DeleteTrail"],
      "Resource": "*"
    },
    {
      "Sid": "DenyDisableGuardDuty",
      "Effect": "Deny",
      "Action": ["guardduty:DeleteDetector"],
      "Resource": "*"
    }
  ]
}
```

**Restrict Regions:**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyAllOutsideEU",
      "Effect": "Deny",
      "NotAction": ["iam:*", "organizations:*", "route53:*", "cloudfront:*", "support:*"],
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:RequestedRegion": ["eu-west-1", "eu-central-1"]
        }
      }
    }
  ]
}
```

**SCP Principles:** Affect all users/roles including root, use deny statements for guardrails, exempt global services, test in non-production first
