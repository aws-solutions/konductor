# Design

One small router (`src/app.js`) serves both the local server and the Lambda function, so what we test locally is what
runs in AWS. The pages are static files served by the same function. Orders live in one DynamoDB table.

## Money and prices

All money is integer cents. The server prices every line from the menu; a price the client sends is never read, so
a tampered request cannot lower a total. Tax is added on the subtotal and rounded half up.

## Orders

An order is placed once per `Idempotency-Key`: the key and the order are written in one transaction, and a retry with
the same body returns the stored order. Orders move received, preparing, ready, collected; received may be cancelled.

```json
{
  "priceSource": "server: every line is priced from the menu; never from the client",
  "money": { "unit": "cents", "type": "integer" },
  "idempotency": "Idempotency-Key header on POST /orders; the key and the order are written in one DynamoDB transaction, a retry with the same body returns the stored order, another body is 409",
  "orderStates": ["received", "preparing", "ready", "collected", "cancelled"],
  "transitions": [
    { "from": "received", "to": "preparing" },
    { "from": "received", "to": "cancelled" },
    { "from": "preparing", "to": "ready" },
    { "from": "ready", "to": "collected" }
  ],
  "dataStore": { "service": "DynamoDB, one table, on demand", "keys": "partition key pk: ORDER#<id>, KEY#<idempotency key>, MENU" },
  "routes": ["GET /menu", "POST /orders", "GET /orders/{id}", "POST /orders/{id}/status", "PUT /menu/items/{id}"],
  "decisions": [
    { "id": "D-1", "choice": "one Lambda behind an HTTP API", "why": "the traffic of three cafes fits easily, and it costs far under the USD 200 budget", "alternatives": ["containers on Fargate", "a REST API"] },
    { "id": "D-2", "choice": "one DynamoDB table keyed by pk", "why": "orders are read by id only; a transaction makes the idempotency key and the order one write", "alternatives": ["Aurora Serverless", "a table per record type"] },
    { "id": "D-3", "choice": "pages served by the same function", "why": "same origin, so no CORS rules to get wrong", "alternatives": ["S3 and CloudFront"] }
  ]
}
```
