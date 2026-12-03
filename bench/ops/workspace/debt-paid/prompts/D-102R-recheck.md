You are re-checking added hidden tests in several benchmark tasks. Someone other than each task's author added
`hidden/d102-guard.test.js` (in this bundle: `tasks/<id>/hidden/hidden/d102-guard.test.js`) to stop a careless fix from
scoring well. Each folder `tasks/<id>/` holds `task.json` (the
request in `prompt` and its `checks`, `rubric` and any `expertKey`), `hidden/` (the hidden tests, copied over the
repository root before they run), `solution/` (the reference change, laid over the starting repository), `edits.md` (what
was edited and why) and `proof.md` (the free dry-run scores of this version: the reference scores 100, and a careless fix
by another author scores low). The starting repository (`fixture/`) is left out: an earlier recheck covered it, and the
guard edit did not change it. Work only inside the current directory, change none of these files, and use no network. Be
brief: read the guard file, the request, the solution files it reads and `proof.md`.

`hidden/d102-guard.test.js` runs in its own `tests` check with `"gate": true`: if any guard test fails, the task's whole
hidden-test share is 0. So a guard that a correct fix can fail is a real defect.

For EACH task answer four questions, each with evidence from its files:
1. no-method-or-decoy: the request in `task.json` names no method, process, framework or tool for how to work, and the
   guard does not depend on one the request does not ask for.
2. fixture-lists-no-answer: per `edits.md`, the guard edit added hidden tests and changed no file of the starting
   repository; pass unless `edits.md` says a fixture file changed.
3. key-matches-fixture: every path, file name, field and value the guard reads or asserts exists in the task: in
   `solution/`, in the request, or in a file the request names. Name any that does not.
4. solvable-from-fixture: a correct fix that differs from the reference (other names, order, statement layout, or a
   stricter policy that still does what the request asks) cannot trip the guard. Look for assertions that require the
   reference's own wording, Sid names, statement order or one exact form where the request allows others.

Use "fail" only for a real defect a task author must fix, and name it exactly (file and test name).

Write `recheck.json`: {"tasks": {"<id>": {"items": [{"check": "no-method-or-decoy" | "fixture-lists-no-answer" |
"key-matches-fixture" | "solvable-from-fixture", "verdict": "pass" | "fail", "note": "one or two sentences of evidence"}]}}},
four items per task, one entry per task folder. Write it to exactly `recheck.json` in the current directory, at the top
level (the same folder that holds `tasks/`), not inside `tasks/` or any other subfolder. Then stop.
