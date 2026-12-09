# Notification Service Design

## Introduction

In today's fast-paced digital landscape, timely notifications are more important than ever. This document delves into a
robust, scalable and seamless notification service that will empower our teams to delight customers at every touchpoint.

## Problem

Order, shipping and refund messages are sent from three services, each with its own email code. Customers get duplicate
emails when an order changes twice in a minute, and there is no way to turn off marketing messages without also losing
receipts.

## Requirements

- Send email and SMS for order, shipping and refund events.
- One message per event per customer, even when an event is delivered twice.
- Customers can opt out of each category (receipts cannot be turned off).
- p99 delivery under 5 seconds.

## Solution

A new `notifications` service reads order events from the existing EventBridge bus, keeps a per-customer preferences
table in DynamoDB and sends through SES and SNS. A dedupe table keyed on `(eventId, customerId)` with a 24 hour TTL
drops repeats.

## Scale

We expect about 2 million messages a day. The service should handle peaks easily.

## Open questions

- Who owns the SMS sender ID?
- Do we migrate the three existing senders at once or one at a time?
