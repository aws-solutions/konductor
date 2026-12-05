# Tenant Isolation Design

## Context

The orders platform is moving to a multi-tenant SaaS model. Each tenant is a retailer with its own customers.

## Components

- Web app: React, served from S3 through CloudFront.
- API: API Gateway with a Cognito authorizer; the tenant ID is a custom claim in the ID token.
- Services: Lambda functions that read the tenant ID from the request context.
- Data: one DynamoDB table for all tenants, partition key `tenantId#orderId`.
- Files: one S3 bucket, prefix per tenant (`s3://orders-files/<tenantId>/`).
- Admin console: an internal app that can read every tenant's data, behind the corporate VPN.

## Isolation

Each Lambda adds the tenant ID to every query. The S3 prefix is built from the same claim.

## Out of scope

Per-tenant encryption keys; noisy-neighbour limits.
