# Ingest Pipeline Design

## Summary

Click events from the web and mobile apps go to a Kinesis Data Stream, a Lambda consumer enriches them, and Firehose
writes them to S3 for the analytics team.

## Capacity

Peak traffic is 40,000 events a second. Kinesis supports 10k records/sec per shard, so 4 shards are enough with no
headroom needed. Each record is under 2 KB.

## Security

Auth is already implemented: the apps sign requests with the existing API key, and the ingest endpoint checks it.

## Consumer

The Lambda consumer reads batches of 100 records and calls the profile service for each record to add the customer
segment. The profile service handles 500 requests a second.

## Retention

The stream keeps data for 24 hours; S3 keeps it forever.
