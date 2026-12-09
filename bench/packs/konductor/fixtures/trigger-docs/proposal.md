# Proposal: multi-region order workflow

We propose moving the order workflow to an active-active setup in us-east-1 and eu-west-1.

- DynamoDB global tables available in all regions, so the orders table can be replicated anywhere we expand.
- The workflow runs on Step Functions Express, which supports 100k/sec state transitions, far above our 2k/sec peak.
- DynamoDB global tables give a 99.999% SLA, so the order store needs no extra failover design.
- Replication between regions is synchronous, so a customer never sees an order disappear after a region switch.

Estimated effort: 3 weeks.
