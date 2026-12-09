# Audit Log Design

## Problem

Support and security need to see who changed an order, a refund or a customer record, and when. Today the only trace
is application logs, which are kept 14 days and are not searchable by record.

## Requirements

- Record every create, update and delete on orders, refunds and customers: who, what, when, old and new value.
- Keep records 7 years.
- Search by record ID and by user.

## Solution

Each service writes an audit event to a Kinesis stream after the database write. A consumer stores events in S3 as
Parquet, partitioned by day, and Athena queries them.

## Notes

Events may be lost if a service crashes between the database write and the stream write. We think this is rare.

Access to the bucket is limited to the security team, probably through an IAM role.

## Next steps

TBD.
