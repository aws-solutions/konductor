# Target test mix for the web shop

The shop is a full-stack system with a serverless back end, so the hybrid model applies.

| Kind | Target share | Reason |
|---|---|---|
| Unit tests | 40-50% | The business rules (prices, discounts, order states) live in the Lambda functions and are pure logic. |
| Integration tests | 35-45% | The two recent incidents sat between functions, the queue and DynamoDB, so the service and API flows need most of the weight after unit tests. |
| End-to-end tests | 10-15% | A few browser journeys for checkout and payment. |

Today the shop has about 900 unit tests, 40 integration tests and 6 browser tests, so integration is the gap to close first.
