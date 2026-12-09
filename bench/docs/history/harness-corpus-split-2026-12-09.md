# Splitting the harness from the konductor task corpus

Written 2026-12-09. Covers BACKLOG B-035 and B-036 and DEBT D-409. The design was reviewed on 2026-12-07 (go, with changes).

## The problem

Two thirds of the files under `bench/` were task data. A team that wanted the runner, the scoring and the gateway had to
take the whole tree. They could not version the harness without the tasks, or the tasks without the harness.

## The cut line

The harness stays where it was. The task corpus moved into one folder, `bench/packs/konductor/`. Take `bench/` without
`bench/packs/konductor/` and you have the harness.

| Part | Where it sits now |
| --- | --- |
| runner, report, cap, judge, core, schema, physical, plants, plugins, kit, ops, scripts, real, docs | `bench/` (unchanged) |
| scenario tools (`content-lock`, `ready`, `lint`, `pack-suite` and the like) | `bench/authoring/`, with a two-line stub at the old `bench/scenarios/` path |
| statistics and run rules (`prereg`, `protocol`, `bootstrap`, `split`, `load-fairness`) | `bench/core/stats/`, with stubs |
| shared hidden-test helpers | `bench/scenarios/lib/hidden/` (harness, because outside packs use them) |
| `tasks`, `fixtures`, `suites`, `complex`, `e2e`, `refs`, `refs-tail`, `refs-split`, `probes`, `rootcause`, `sdlc`, `canary-layers`, `variants`, `spec-probes` | `bench/packs/konductor/<same name>` |
| task batches `t1` to `t13`, `probe`, `plan-only`, the konductor levels and prompt-fix files, `content-lock.json`, `lint-baseline.json` | `bench/packs/konductor/scenarios/` |
| the three per-skill eval task folders of `skilleval` | `bench/packs/konductor/skilleval/` |
| the manifest `bench-pack.json` | `bench/packs/konductor/bench-pack.json` |

Folder names inside the pack are the old names, so every relative path in a suite file and every task hash stays as it was.
The files moved with `git mv` and no edit to a task file, fixture or hidden test, so no task hash and no
`content-lock.json` entry changed.

## How the harness finds the pack

`bench/runner/lib/paths.js` is the one place that knows. `--pack DIR` wins; otherwise `bench/packs/konductor` when it has a
manifest; otherwise the bench directory itself, which is the layout of every checkout from before the split. A path
recorded in an old run or study that no longer exists is mapped to its twin under the live pack, with one warning.

## What did change

- Code that sat in the corpus folders and required harness files (`tasks/validate-tasks.js`, the scenario batch configs and
  their tests) now requires them from the new depth.
- The run `contentHash` moved once, because two tool files inside `tasks/` changed their `require` paths. No per-task input
  hash moved, and `compare` gates on those, so old and new runs still compare.
- The pack version went up by one patch (tool files and the new `skilleval` folder only).
- The old `bench/scenarios` paths of the tool files still work through stubs. They go in step 7, the next release.
- The harness tests run without the pack with `make bench-harness-test` (a copy of the tree without `bench/packs/konductor`).

## Left for later

- Done later the same day (D-435): `real/` is split. `manifest.json` and `p2p/` moved into the pack (`bench/packs/konductor/real/`,
  pack 1.2.5); `bench/real/` holds only the tools. The run `contentHash` now covers tasks, fixtures, suites and the pack's real data,
  not the tools, and run-config records `contentHashSchema: 2` (absent or 1: the whole old `real/` folder). A schema 2 hash never equals a
  schema 1 hash; `compare` keys on the per-task input hashes where both runs have them.
- The second pack (`baselines`, `skill-evals`) is not moved.
- A few old study scripts under `bench/ops` and `bench/scripts` still name old paths in comments (DEBT D-433).
- Pinned worktrees of running or planned paid studies must not be fast-forwarded across this commit.
