# Orders Platform: High-Level Design

## Architecture

- API: API Gateway + Lambda (Node.js), one function per route.
- Data: one DynamoDB table for orders, customers and refunds (single-table design).
- Events: EventBridge bus; consumers are Lambda functions.
- Search: OpenSearch, fed from DynamoDB Streams.

## Key decisions

1. Single-table DynamoDB over Aurora: no joins needed, pay per request.
2. One Lambda per route over a container service: no servers to run, cold starts accepted.
3. OpenSearch for order search over DynamoDB queries: free-text search on notes and addresses.
4. Synchronous calls from the order API to inventory and payments, no queue in between.

## Trade-offs we accept

- Cold starts of up to 1 second on rarely used routes.
- Reports need an export to S3 and Athena.
