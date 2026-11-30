# Web shop: system description

The shop sells printed posters. It has four parts.

- **Front end.** A single-page React application served from a CDN. It shows the catalogue, the basket and the checkout.
- **API.** An API Gateway REST API in front of about 25 Lambda functions written in TypeScript. The functions hold the business rules: prices, discounts, stock checks and order states.
- **Data.** DynamoDB tables for products, baskets and orders. A queue passes paid orders to a fulfilment function.
- **Payments.** A third-party payment provider called from one Lambda function.

Today the team of six has about 900 unit tests, 40 integration tests that run against a deployed test stack, and 6 browser tests for the checkout. Releases happen twice a week. The last two incidents were an order stuck in the wrong state and a discount that stacked twice, and neither was caught before release.
