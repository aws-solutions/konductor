# Checkout Service Design (my doc for Thursday's design review)

## Current state

Our service already handles 5,000 RPS at peak with p99 under 200 ms.

The retry logic is built on top of the existing SDK middleware, so adding the payment call needs no new retry code.

## Change

Add a call to the fraud service before payment capture. The fraud service answers in 50 ms at p99.

## Capacity

With the extra call, p99 stays under 250 ms at 5,000 RPS.
