# Payments Ledger v2 Design

## Problem

The v1 ledger is one PostgreSQL table on a single RDS instance. Month-end close locks it for 2 hours, and a failover
lost 11 minutes of entries in October.

## Requirements

- Every payment, refund and fee is an append-only entry; balances are derived.
- 2,000 entries a second at peak, 400 on average.
- Close the month in under 10 minutes.

## Solution

- Store: Aurora PostgreSQL with one writer and two readers across three AZs.
- Intake: services send entries to an SQS standard queue; a worker writes them to Aurora in batches of 100.
- Close: a reader runs the month-end query.

## Why these choices

- Aurora over DynamoDB: the finance team knows SQL, and DynamoDB cannot do joins.
- SQS over Kinesis: SQS is simpler and scales without shards.

## Open questions

- Ordering of entries for one account.
- What happens to a batch the worker fails halfway.
