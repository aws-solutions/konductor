# Document Sharing Service

## Purpose

Let a retailer share invoices and contracts with its customers through a link.

## Components

- API Gateway (REST) in front of three Lambda functions: `upload`, `share`, `download`.
- Cognito user pool for retailer staff; customers open links without an account.
- S3 bucket `doc-share-files` holds the documents.
- DynamoDB table `shares`: share ID, document key, owner, expiry.

## Flows

1. Upload: staff call `POST /docs`; `upload` returns an S3 presigned PUT URL valid 15 minutes.
2. Share: staff call `POST /docs/{id}/share`; `share` writes a row with a random share ID and a 7-day expiry.
3. Download: anyone with `GET /s/{shareId}` gets a presigned GET URL valid 1 hour from `download`.

## Permissions

Each Lambda has its own role. `upload` writes to the bucket, `share` writes to the table, `download` reads both.
