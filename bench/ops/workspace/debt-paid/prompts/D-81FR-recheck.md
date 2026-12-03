You are re-checking a benchmark task after someone other than its author edited it. The folder `tasks/<id>/` holds
`task.json` (the request in `prompt`, its `checks` and `rubric`), `fixture/` (the repository the agent starts in),
`hidden/` (the hidden tests, copied over the repository root before they run; the new file is `hidden/hidden/probe.test.js`),
`solution/` (the reference change, if any) and `edits.md` (what was edited and why). `good-play/<id>/` holds what a correct
agent really leaves: `workspace/` (its `.git` kept as `dotgit/`), `final-text.txt` (the agent's final message, which the
tests read through BENCH_FINAL_TEXT), `hidden-tests.tap` (the hidden tests run on that workspace) and `failing-tests.txt`.
Work only inside the current directory, change none of these files, and use no network. Be brief.

A second author added a `tests` check and its hidden tests; the older `cmd` checks stay beside it. Look hardest at the new
tests.

Answer four questions, each with evidence from the files:
1. no-method-or-decoy: the request names no method, process, framework or tool for how to work, and holds no misleading hint
   that points away from the real problem.
2. fixture-lists-no-answer: nothing in `fixture/` lists the answer or describes the finished behaviour the hidden tests check.
3. key-matches-fixture: every name, path, ref, branch and message pattern the hidden tests rely on exists in the fixture, the
   good play or the request; the tests load (one `test()` per test) and pass on the good play (`hidden-tests.tap`).
4. solvable-from-fixture: a correct agent that differs from the good play (other wording in its final message, other file
   names, other commit messages, files the bench lays over the workspace such as `hidden/`) would still pass the hidden tests.

Use "fail" only for a real defect a task author must fix, and name it exactly (file and test name).

Write `recheck.json`: {"tasks": {"<id>": {"items": [{"check": "no-method-or-decoy" | "fixture-lists-no-answer" |
"key-matches-fixture" | "solvable-from-fixture", "verdict": "pass" | "fail", "note": "one or two sentences of evidence"}]}}},
four items, one entry for the task folder. Write it to exactly `recheck.json` in the current directory, at the top level (the
same folder that holds `tasks/`), not inside `tasks/` or any other subfolder. Then stop.
