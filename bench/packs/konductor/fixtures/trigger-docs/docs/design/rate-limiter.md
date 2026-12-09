# Rate Limiter Design

## Overview

It is basically felt that a rate limiter should probably be added to the public API at some point in the near future,
as it is generally believed that abuse could potentially be reduced quite significantly by it.

## Approach

A token bucket is maintained per API key. Tokens are refilled at a rate that is configured per plan. Requests are
rejected with 429 when the bucket is empty. Buckets are stored in ElastiCache Redis, and a Lua script is used so that
the check and the decrement are done in one step.

## Limits

- Free plan: 10 requests a second, burst 20.
- Paid plan: 100 requests a second, burst 200.

## Notes

It should be noted that, in order to be able to roll it out safely, the limiter will perhaps be run in a log-only
mode first, more or less for about a week or so.
