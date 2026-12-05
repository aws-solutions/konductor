# ADR 0007: EventBridge for events between services

Status: proposed

## Context

Orders, payments and shipping call each other over HTTP. A slow shipping service slows checkout, and each new consumer
of an order event needs a code change in orders.

## Decision

Services publish domain events (OrderPlaced, PaymentCaptured, ShipmentCreated) to one EventBridge bus. Consumers add
rules; publishers do not know them.

## Why

- We either keep synchronous HTTP or move to EventBridge, and HTTP is what we have today.
- EventBridge is serverless, so there is nothing to run.
- Schema registry gives us event types.

## Consequences

- Delivery is at least once; consumers must be idempotent.
- Events can arrive out of order.
