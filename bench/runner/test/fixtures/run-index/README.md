# Fixtures of run-index.test.js

Small copies of real files, so the run index tests read real shapes. Nothing here is made up except `k56-mini/report.json`.

| Folder or file | Where it came from |
| --- | --- |
| `k56-mini/answers`, `judgments`, `checklists` | 24 files of the 12-14 skill study run `k56-r1`: the tasks `code-review-rules-2` (outcome reading) and `program-planning-rules-b4-1` (outcome and items readings), with and without the skill, three judge seats |
| `k56-mini/raw` | The `raw.jsonl` of the four answers (one attempt each, with its credits) |
| `k56-mini/report.json` | The keys of `k56-r1/report.json` that the reader uses, with their real values (the rest of that file is left out) |
| `ledgers/row66-mini.jsonl` | The first three reserve and settle pairs of row 66's ledger, and one reserve that never settled |
| `rows/56-b2.json`, `66.json`, `70.json` | The row records `bench run-row` keeps, copied whole |
| `rows.json` | The title, caps, approval and needs of those three rows from `bench/ops/rows.json` |
| `harbor/jobs/fix-git-vanilla` | One trial of row 70's Harbor pilot: the job and trial `result.json`, the agent's `trajectory.json` and the verifier's `reward.txt` (the trial's config and logs are left out) |
| `golden/` | What `bench runs index` writes for these files. Rebuild with `BENCH_UPDATE_GOLDEN=1 node --test bench/runner/test/run-index.test.js` and read the diff |
