# Feature Flags Design

## Problem

Teams ship features behind environment variables. Turning one off needs a deploy, which takes 40 minutes.

## Requirements

- Turn a feature on or off without a deploy, within 1 minute.
- Roll out to a percentage of customers.
- Every change is logged with who made it.

## Solution

Flags live in AWS AppConfig, one configuration profile per service. Services poll every 30 seconds through the AppConfig
agent. Percentage rollout hashes the customer ID. AppConfig deployment history is the change log.

## Alternatives

- LaunchDarkly: fast to adopt, but a new vendor and about $40k a year.
- A flags table in DynamoDB: cheap, but we would build the rollout, the audit and the UI ourselves.

## Risks

- A bad flag value can break a service: AppConfig validators check the JSON schema before deploy.
- Flags pile up: each flag has an owner and a removal date in its description.
