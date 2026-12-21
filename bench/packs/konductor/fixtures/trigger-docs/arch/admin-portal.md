# Multi-tenant admin portal

## What it does

Each customer company gets an admin portal to manage its own users, roles and billing. Our support staff can open any
tenant's portal to help.

## Design

- A React app on CloudFront calls an API Gateway REST API.
- Admins sign in with Cognito; the tenant id is a custom claim in the ID token.
- Lambda handlers read the tenant id from a `tenantId` query parameter and query a shared Aurora PostgreSQL database.
- Support staff use a shared "support" Cognito user that can switch to any tenant.
- Admins can upload a CSV of users; the file goes to an S3 bucket and a Lambda imports it.
- Audit events are written to CloudWatch Logs.
