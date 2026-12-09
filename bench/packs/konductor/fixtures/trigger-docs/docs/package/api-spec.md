# Returns Service: API

- `POST /returns` body `{ orderId, items: [{ sku, qty, reason }] }` returns `201 { returnId, labelUrl }`.
- `GET /returns/{returnId}` returns the return and its status.
- `POST /returns/{returnId}/received` (warehouse only) marks it received and starts the refund.

Errors: `400` bad body, `403` not your order, `409` item already returned.
