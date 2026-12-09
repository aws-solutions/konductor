# Storage

## 1. Buckets

`uploads` holds customer files; `exports` holds report exports.

## 2. Lifecycle

Uploads move to S3 Glacier Instant Retrieval after 90 days. Exports are deleted after 30 days.

## 3. Encryption

Both buckets use SSE-KMS with one customer managed key, rotated every year.

## 4. Consistency

S3 is strongly consistent for all operations, already used by our upload service: a file listed right after upload
is always there, and the upload service relies on this when it lists a prefix to build the customer's file list.
Bucket configuration changes, such as a new lifecycle rule, also apply immediately.

## 5. Costs

About 40 TB in uploads, $920 a month.
