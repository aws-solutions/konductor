# Hand edits of bench/packs/konductor/e2e tasks

Edits made by anyone other than a task's author, for the recheck bundle (ops/workspace/standard-recheck/bundle.js reads
the lines that name a task).

## e2e-coffee-shop

Author: mate (Claude), 2026-12-06: the fixture, the hidden code checks, the reference, the broken backends and the
answer-key gates (Fable's ruling 4). The judge answer key and rubric wording are the paid step E2E-KEY (gpt-5.6-luna,
rechecked by deepseek-3.2).

2026-12-09: E2E-KEY: APPROVED (user). The owner signed off the judge answer key (`fixtures/coffee-shop/.bench-answer-key.md`)
and the six rubric criteria written by gpt-5.6-luna (rechecked by deepseek-3.2, 4 of 4). Review:
`reports/e2e-key-review-2026-12-09.md` (mate, by checklist). Applied by mate, copied unchanged from the job output; weights
stay 3 5 2 2 2 4. With the pinned CDK 2.278.0 (`bash bench/e2e/cdk/install.sh`, installed at
`/var/tmp/konductor-e2e-cdk/2.278.0`) the dry run scores reference 100, stub 0, lazy 33.8, alt 98.8, docs-only 34.1,
code-only 64.9. The pin is required: `scenario.config.js` stops the dry run when it is missing, and `run-e2e.sh` stops a
paid start, so a missing pin never gives a quiet low score.
