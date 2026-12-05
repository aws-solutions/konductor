# Caching for the pricing service

## Plan

Turn on API Gateway caching for `GET /prices/{sku}`. This requires only configuration: no code changes.

Cache keys include the customer's region, which also requires only configuration, because API Gateway can read it
from the `x-region` header.

Price changes must show within 1 minute, so the TTL is 60 seconds. Invalidation on a price change requires only
configuration too.

## Cost

The 0.5 GB cache costs about $14 a month.
