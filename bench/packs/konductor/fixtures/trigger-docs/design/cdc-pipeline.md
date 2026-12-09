# CDC Pipeline: orders database to the data lake

## 1. Goal

Copy every change to the orders tables into the data lake within 5 minutes.

## 2. Flow

Aurora MySQL binlog -> AWS DMS -> Kinesis Data Streams (4 shards) -> Firehose -> S3 (Parquet) -> Glue catalog.

## 3. Sizing

Peak is 6,000 changes a second at about 2 KB each. A Kinesis shard takes 5 MB a second of writes, so 4 shards leave
room to grow. DMS supports Kinesis as a target in every region.

## 4. Trade-offs

| Option | Cost a month | Latency |
| --- | --- | --- |
| DMS + Kinesis (chosen) | about $900 | under 1 minute |
| Nightly export to S3 | about $50 | 24 hours |

Kinesis is cheaper than MSK at this size, and Firehose has no limit on records a second.
