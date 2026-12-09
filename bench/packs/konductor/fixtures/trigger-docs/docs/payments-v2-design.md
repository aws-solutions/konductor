# Payments v2 Design

## Problem

Payments v1 supports one card processor. Finance wants a second processor as a fallback when the first one is down,
which happened twice last quarter for about 40 minutes each time.

## Requirements

- Fail over to the second processor when the first returns errors for 60 seconds.
- No double charges.
- Reconciliation report per processor.

## Solution

### Processor plugin framework

We introduce a general plugin system so any number of processors can be added at runtime. Plugins are loaded from an
S3 bucket, run in a sandbox, declare capabilities through a manifest, and are versioned with a plugin registry
service. A plugin marketplace UI lets teams publish processors for others to reuse.

### Routing engine

A rules engine with its own DSL decides which processor each payment goes to, by amount, country, card type, time of
day and an ML score. Rules are edited in a new admin console.

### Failover

When the primary processor fails, the routing engine sends payments to the secondary.

### Idempotency

Each payment carries an idempotency key; both processors receive it.

## Rollout

Build the framework, the registry, the marketplace and the rules engine first, then add the second processor.
