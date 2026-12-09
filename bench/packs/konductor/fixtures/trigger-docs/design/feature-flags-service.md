# Feature Flags Service (older draft)

## Summary

A flags service that every other service calls on each request to ask whether a flag is on.

## Architecture

- Calls are synchronous HTTP: the caller waits for the answer before it serves the request.
- The service reads flags from DynamoDB through an in-process cache with a 5-minute TTL.
- It runs on ECS Fargate, three tasks behind an ALB. The design is multi-AZ because the ALB spans three AZs.

## Load

Today 2,000 requests a second across all callers. Each flag check adds about 8 ms.

## Failure

If the service is down, callers time out after 2 seconds and treat the flag as off.
