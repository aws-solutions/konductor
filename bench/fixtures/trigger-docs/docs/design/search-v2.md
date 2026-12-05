# Search v2 Design

## Decisions

1. Move order search from OpenSearch 1.3 to OpenSearch Serverless: no cluster sizing, pay per OCU.
2. Index only the last 2 years of orders; older orders are searched through Athena.
3. Add a typo-tolerant name search with a fuzziness of 1.
4. Feed the index from EventBridge order events instead of DynamoDB Streams, so other teams can reuse the events.
5. Keep the old cluster for 30 days after the switch as a fallback.

## Timeline

Build in December, shadow traffic in January, switch in February.
