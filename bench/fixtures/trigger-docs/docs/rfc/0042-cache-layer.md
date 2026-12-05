# RFC 0042: Cache layer for the catalog API

Status: draft

## Summary

It is worth noting that, at the end of the day, caching is basically a very important and essentially fundamental
part of any modern, cloud-native architecture. In order to truly leverage the full potential of our catalog, we
believe that it would arguably be beneficial to introduce what could be described as a cache layer.

## Motivation

The catalog API is slow. Product pages take a long time to load, and customers notice. Adding a cache will make it
significantly faster: we expect p50 latency to drop from 180 ms to 12 ms and p99 from 950 ms to 40 ms.

## Design

Put a read-through cache in front of `GET /products/{id}` and `GET /categories/{id}/products`. Entries expire after
10 minutes. Writes to the catalog invalidate the product key.

## Expected impact

Database load should go down by roughly 85%, and the cache hit rate will likely be around 97% in production.

## Alternatives

Not really needed, since caching is the obvious answer here.
