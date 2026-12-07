# konductor_bench (Python client)

[← cli contract](../../docs/cli-contract.md)

A thin client for a team without Node code. It calls the bench CLI, reads `--json` output, checks it against
[verdict-schema.json](../../docs/verdict-schema.json) and raises on a non-zero exit. Python 3.8 or newer, standard library only.
It needs a `node` (22 or newer) on PATH, or [the container](../container/README.md) as `node`.

```python
from konductor_bench import Bench, BenchError, RunStopped

bench = Bench(bench_dir="/path/to/konductor/bench")
try:
    summary = bench.run(suite="lite", arms=["vanilla"], out="/tmp/run", budget_credits=50)
except RunStopped as stop:      # exit 3 to 6: the summary is still there
    summary = stop.summary
verdict = bench.report(run="/tmp/run", verdict="platform", baseline="vanilla", out="/tmp/verdict")
```

| Method | CLI call | Returns |
| --- | --- | --- |
| `run(**flags)` | `run --json` | run summary (dict). `RunStopped` on exit 3 to 6 |
| `report(**flags)` | `report --json` | report or verdict (dict) |
| `plant_report(**flags)` | `plant-report --json` | plant report (dict) |
| `keep_prune(**flags)` | `cap keep-prune --json` | keep-or-prune record (dict) |
| `keep_prune_plan(**flags)` | `cap keep-prune --dry-run` | plan text |
| `judge_plan(**flags)` | `judge --plan` | plan text |
| `compare(**flags)` | `compare` | `CompareResult(exit_code, text, regressed)`; exit 1 is a result |

Flags are keyword arguments: `budget_credits=50` becomes `--budget-credits 50`, a list joins with commas, `True` is a bare
flag. A non-zero exit raises `BenchError` with `exit_code`, `meaning` and `stderr`. Output that fails the schema raises
`InvalidOutput`. Set `KONDUCTOR_BENCH_DIR` instead of passing `bench_dir`; pass `env={"BENCH_PLUGIN_PATH": ...}` for `BENCH_*` variables.

Test (no Node needed, a stub CLI stands in):

```bash
cd bench/clients/python && python3 -m unittest discover -s tests
```
