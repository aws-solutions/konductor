# S3 Ingest Design

## Flow

Partners upload CSV files to the `partner-uploads` bucket. An S3 event triggers the `ingest` Lambda
(`src/ingest/handler.js`), which parses each file and writes the rows to the `orders` DynamoDB table.

## Batching and retries

The handler writes rows with BatchWriteItem in batches of 25 items, the DynamoDB maximum. Unprocessed items are retried
3 times with exponential backoff, then the file is moved to `partner-uploads-failed/`.

## Limits

Files up to 50 MB. A larger file is rejected and the partner is emailed.
