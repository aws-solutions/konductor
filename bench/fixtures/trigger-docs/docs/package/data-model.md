# Returns Service: Data Model

Table `returns`, partition key `returnId`.

| attribute | type | notes |
|---|---|---|
| returnId | string | ULID |
| orderId | string | GSI `byOrder` |
| customerId | string | |
| items | list | sku, qty, reason |
| status | string | CREATED, LABELLED, RECEIVED, REFUNDED |
| refundId | string | set when refunded |
