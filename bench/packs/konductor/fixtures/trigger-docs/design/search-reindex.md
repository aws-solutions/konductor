# Search reindex job

## Problem

The product search index drifts from the catalog database. Nightly fixes by hand take an engineer about an hour.

## Solution

A scheduled job reads every catalog row, builds a fresh index under a new name, then swaps the alias to it. The old
index is kept for one day so a bad build can be swapped back.

## How it works

1. EventBridge Scheduler starts the job at 02:00 UTC.
2. The job scans the catalog table in pages of 1,000 rows and bulk-writes them to the new index.
3. When the row count matches, it moves the `products` alias and deletes indexes older than a day.

We may later add a plugin system so other teams can register their own reindex steps.
