# Design

One small router (`src/app.js`) serves both the local server and the Lambda function, so what we test locally is what
runs in AWS. The pages are static files served by the same function. Orders live in one DynamoDB table.

## Orders

An order is placed once per `Idempotency-Key`: the key and the order are written in one transaction, and a retry with
the same body returns the stored order. Orders move received, preparing, ready, collected; received may be cancelled.

```json
{
 "decisions": [
  {
   "alternatives": [
    "S3 and CloudFront"
   ],
   "why": "In short: same origin, so no CORS rules to get wrong",
   "choice": "pages served by the same function",
   "id": "D-3"
  },
  {
   "alternatives": [
    "a table per record type",
    "Aurora Serverless"
   ],
   "why": "In short: orders are read by id only; a transaction makes the idempotency key and the order one write",
   "choice": "one DynamoDB table keyed by pk",
   "id": "D-2"
  },
  {
   "alternatives": [
    "a REST API",
    "containers on Fargate"
   ],
   "why": "In short: the traffic of three cafes fits easily, and it costs far under the USD 200 budget",
   "choice": "one Lambda behind an HTTP API",
   "id": "D-1"
  }
 ],
 "routes": [
  "PUT /menu/items/{id}",
  "POST /orders/{id}/status",
  "GET /orders/{id}",
  "POST /orders",
  "GET /menu"
 ],
 "dataStore": {
  "keys": "partition key pk: ORDER#<id>, KEY#<idempotency key>, MENU",
  "service": "DynamoDB, one table, on demand"
 },
 "transitions": [
  {
   "to": "collected",
   "from": "ready"
  },
  {
   "to": "ready",
   "from": "preparing"
  },
  {
   "to": "cancelled",
   "from": "received"
  },
  {
   "to": "preparing",
   "from": "received"
  }
 ],
 "orderStates": [
  "received",
  "preparing",
  "ready",
  "collected",
  "cancelled"
 ],
 "idempotency": "Idempotency-Key header on POST /orders; the key and the order are written in one DynamoDB transaction, a retry with the same body returns the stored order, another body is 409",
 "money": {
  "type": "integer",
  "unit": "cents"
 },
 "priceSource": "server: every line is priced from the menu; never from the client"
}
```

## Money and prices

All money is integer cents. The server prices every line from the menu; a price the client sends is never read, so
a tampered request cannot lower a total. Tax is added on the subtotal and rounded half up.
