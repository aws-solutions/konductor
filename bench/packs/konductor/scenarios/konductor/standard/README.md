# STANDARD: the paid run kit

STANDARD is the middle konductor run level: every DEV task that passes the lock and recheck gate. Its task list comes
from `../levels.js` (`--level standard` over `bench/packs/konductor/suites/pack.json`). What the level is: [run levels](../../../../../docs/run-levels.md).

Run every kit script from your own terminal, never from an agent shell. The paid stages need the sandbox (`unshare`)
and spend credits or dollars.

| File | What it is | Cost |
| --- | --- | --- |
| `run-standard.sh` | The STANDARD run: every DEV task that passes the lock and recheck gate, four arms (vanilla, konductor, konductor-noskills, konductor-list), two stages of one replicate each. `--prepare-only` builds and trial-installs the noskills and list arms and prepares all four. Add `--cargo-online` when the crates are not in the offline cargo cache. The first paid start freezes the plan and the kit in the study dir. | free prepare; paid stages, 1600 real credits cap per stage |
| `judge-standard.sh` | The three-family judge pass over the finished STANDARD units, then the reports: all arms against vanilla (with the three-arm section), and konductor-list against konductor and against noskills, for the Kiro units and the Claude Code units. `--plan` makes no model call. | paid, USD 25 cap |
| `claude-standard.sh` | The four arms on Claude Code (`cc-` prefix) over the frozen plan's tasks and batches, in the same stages. `--plan` and `--prepare-only` make no model call. | paid, USD 1.5 per run, USD 110 cap per stage |
| `helper.js`, `test-*.sh` | The free helper (task gate, spend, stage check, tables) and the paid-path tests on stubs, run by `bench/runner/test/kit-standard.test.js`. | free |

Free gate check: `node bench/packs/konductor/scenarios/konductor/standard/helper.js plan .` from the repo root prints the tasks that run
and the ones skipped, with the reason.
