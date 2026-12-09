# Checkout load test, 2026-11-18

| target RPS | achieved RPS | p50 ms | p99 ms | errors |
|---|---|---|---|---|
| 1,000 | 1,000 | 41 | 120 | 0.0% |
| 2,000 | 2,000 | 48 | 175 | 0.1% |
| 3,000 | 2,710 | 95 | 610 | 2.4% |

The test stopped at 3,000 target RPS: the database CPU reached 95%.
