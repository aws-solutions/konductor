# Returns Service: Threat Model

| threat | mitigation |
|---|---|
| A customer starts a return for someone else's order | The API checks the order belongs to the caller's customer ID |
| Replayed refund events | Refunds are keyed on the return ID |
| Carrier API key leak | Key in Secrets Manager, rotated every 90 days |
