# Cache Layer Design

## Decision

Use ElastiCache for Redis (cluster mode, 3 shards, 1 replica each) in front of the product table, instead of DynamoDB
Accelerator (DAX).

## Why Redis

- The team knows Redis.
- Redis can also hold the session store and rate-limit counters later.
- Sorted sets help the "top products" page.

## Why not DAX

- DAX only caches DynamoDB reads.
- DAX is item-cache and query-cache only, with no data structures.

## Failover plan

If a primary node fails, ElastiCache promotes its replica, usually in under a minute. During that time reads for that
shard go to the table directly. The application treats any Redis error as a cache miss.

## Consistency

Writes update the table, then delete the cache key. A read between the two can put a stale value back in the cache
for up to the 10 minute TTL.
