# Orders app

A small AWS CDK app: an S3 bucket for uploads, a DynamoDB table of orders and a Lambda function that handles them.

- `lib/app-stack.ts`: the stack.
- `bin/app.ts`: the CDK entry point.
- `policies/deploy-role-policy.json`: the policy of the CI role that deploys the stack.
- `policies/bucket-policy.json`: the bucket policy for a partner that reads uploads.
