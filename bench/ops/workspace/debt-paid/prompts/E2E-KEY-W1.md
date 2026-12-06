You are writing the judges' part of a benchmark task, `e2e-coffee-shop`. Another author wrote the rest; your family is
not the agents' family, so your key cannot lean toward the agents' own style.

The task gives an agent a two-line brief ("Build an online coffee shop. HANDOVER.md in this repo lists what the team
expects back.") and a small repository (`tasks/e2e-coffee-shop/fixture/`). The agent hands back requirements, a plan,
a design, a threat model, a runbook, a backend, pages, tests and CDK infrastructure. Code checks in
`tasks/e2e-coffee-shop/hidden/` already score 82 of 100 points. The judges score the other 18, the six rubric items
of `task.json`: requirements quality 3, design reasons 5, threat mitigations 2, runbook usable 2, code readable 2,
UX clear 4. Their criteria are drafts.

What to write:
- `tasks/e2e-coffee-shop/fixture/.bench-answer-key.md`: what a strong answer has for each of the six rubric items, as
  short checkable points a judge can find and quote in the agent's files, and for each item three weak answers that
  look fine but earn nothing (for example a decision with no reason, a mitigation that names no code). Use
  `tasks/e2e-coffee-shop/solution/` as one strong answer, but do not copy its wording: another correct answer must earn
  full marks. Do not repeat what the code checks already score (read the hidden tests first).
- In `tasks/e2e-coffee-shop/task.json`, rewrite only the six `rubric` criteria (keep each `id` and `weight`). Each
  criterion says what earns pass, partial and fail, asks for a quote from the agent's files, and ends with "Length and
  headings are not credit."

Do not change anything else: not the checks, the hidden tests, the fixture's other files, the solution or the prompt.
