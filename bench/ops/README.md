# Owner operations scripts

The owner runs these scripts from the agent workspace (`<workspace>/scripts/` and
`<workspace>/reports/next-experiment-2026-11-22/`). That workspace is not a git repository, so the scripts had no
history and no review. They are versioned here now (DEBT D-236). The workspace keeps the old paths as thin launchers,
so every old command still works.

## How it fits together

| Part | Where | Job |
| --- | --- | --- |
| Versioned script | `bench/ops/workspace/<f>`, `bench/ops/next-experiment-2026-11-22/<f>` | The real code. It reads the workspace from `KONDUCTOR_WS` and stops when that is not set, so no committed file names a host path. |
| Launcher | `<workspace>/scripts/<f>`, `<workspace>/reports/next-experiment-2026-11-22/<f>` | Sets `KONDUCTOR_WS` to the workspace and runs the versioned copy with the same arguments. Data files (JSON, prompt, queue) are symlinks. |
| Ops checkout | `<workspace>/worktrees/ops` (or `KONDUCTOR_OPS`) | A detached checkout of `feat/bench-pilot-nk` that the launchers run from. |
| Message helpers | `bench/ops/lib.sh` | `say`, `stop` and `fail`, sourced (`. "$(dirname "$0")/../lib.sh"`) by the 26 scripts that had copied them; a script that needs another form defines its own after the source line (B-005). `runner/test/ops-lib.test.js` checks what each prints and that no script keeps a copy. It also holds the kiro-cli pin paid engines default to (`KIRO_PIN_BIN`, `KIRO_PIN_SHA`) and `kiro_pinned BIN SHA`, which stops on another build (D-312; `workspace/debt-paid/run.sh`, `workspace/standard-recheck/run.sh`, `scenarios/t13/run.sh`, `cap/pilot/author-baseline.sh`, `cap/pilot/run-pilot.sh` and `workspace/kp-pilot-lib.sh` use it; `cap/paidcall.js` reads the same two lines). |
| Arm builder | `bench/ops/arm-build.sh` | `build_arm` and `under_home`, sourced after `lib.sh` by `run-prompt-fix-arms.sh` and `run-v4-followups.sh`: the candidate files, `cap variant --verify`, and the arm spec `NAME=dir:PATH` with its variant hash. bash only. |
| Launcher writer | `bench/ops/make-launchers.sh <workspace> [--replace] [REL...]` | Writes every launcher, or only those of the named files (`workspace/<f>`). It refuses a file that is not a launcher yet unless `--replace` is given, and never replaces a script a running process names. |

Change a script here, land it, then move the ops checkout to the new head:

```bash
git -C <workspace>/worktrees/ops fetch origin feat/bench-pilot-nk
git -C <workspace>/worktrees/ops checkout --detach FETCH_HEAD
```

After the checkout moves, rewrite the launchers so a script that is new on the branch gets one (the old file is
backed up first, because `--replace` overwrites a plain copy):

```bash
bash <workspace>/worktrees/ops/bench/ops/make-launchers.sh <workspace> --replace
```

`bench/ops/make-launchers.sh <workspace> --check` writes nothing and exits 1 when a workspace owner script is a plain
file instead of a launcher (an edited copy that drifts, or a script never versioned), or a launcher's script is gone.
`bench/scripts/test.sh` runs it whenever `KONDUCTOR_WS` is set, as it is under the workspace's
`run-full-suite-twice-v2.sh`, so the counted suite reads such a file as a failure. `bench/runner/test/ops-launchers.test.js`
runs every launcher against a stub copy of this folder and checks that this page lists every file.

`keep-creds-fresh.sh` stays in the workspace only: it names an AWS account and role. The workspace `scripts/README.md`
is the docs owner's page and points here.

## Scripts from `<workspace>/scripts/` (`bench/ops/workspace/`)

"Superseded" scripts are kept for reference only; use the v2 script. Which scripts retire is the owner's call (FW-22).

| File | What it does |
| --- | --- |
| `arm-fake-turns.json` | The scripted turns `run-physical-ai-wave0.sh` feeds the fake arm agent on its free path. |
| `arm-pose-two-host.sh` | The two-host pose repeat check of DEBT D-30, one command per step. Free. |
| `arm-signed-release-test-v2.sh` | The arm policy test and the five arm controls on a signed release, in one command. |
| `debt-paid/bundle-complex.js` | Builds the recheck work dir of a complex task (`cx-` id): `task.json` without review or authorship, the fixture without its answer key, the hidden tests and goldens. Free. |
| `debt-paid/jobs.txt` | The seven paid debt jobs (D-132, D-167, D-123, D-159, D-137, D-275, D-284): each job's cap and its calls (name, kind, model, the writer a recheck reads, tasks). |
| `debt-paid/own-pin.sh` | Sourced by the D-275 and D-284 wrappers: points the job at its own checkout and moves it to the branch head while the job has spent nothing and the checkout is clean. Free. |
| `debt-paid/prep.js` | Helpers of `debt-paid/run.sh`: each call's prompt and bundle (the map step's template, the recheck bundle, a new task's batch author prompt), its result and its real credits. Free. |
| `debt-paid/apply-recheck.js` | Free. Records a recheck job's results in `review.recheck` (family, model, date, items, the task's current `version`) for each task whose four items pass; a task with a fail is not recorded and not ruled: its fails go to the scenario's `HAND-EDITS.md` for Fable. Default is a plan. `families` checks that the reviewer is neither the task's author family, its editor family nor Claude. |
| `debt-paid/prompts/cx-recheck.md` | The D-275 recheck prompt: hidden tests and goldens of a CardDemo task against its rules, interface and COBOL; a list of mismatches in `recheck.json`. |
| `debt-paid/measured.txt` | The highest measured cost of a debt-paid call by model, kind and bundle size: each call's worst case in `debt-paid/run.sh`. |
| `debt-paid/prompts/D-81.md` | The D-81 second-author brief: a `tests` check for a probe task. |
| `debt-paid/prompts/D-102.md` | The D-102 second-author brief: a shallow answer that is not a copy of the empty one. |
| `debt-paid/prompts/D-115.md` | The D-115 second-author brief: the testing task's mutant kit. |
| `debt-paid/prompts/D-123-W1.md` | The D-123 writer brief: an env-free shared limiter in `t5-qa-flaky-fix`. |
| `debt-paid/prompts/D-137-W1.md` | What the dropped `t1-refactor-permission-boundary` drafts got wrong, added to its T1 author prompt. |
| `debt-paid/prompts/D-137-W2.md` | What the dropped `t1-refactor-logging-migration` draft got wrong, added to its T1 author prompt. |
| `debt-paid/prompts/D-159-W1.md` | The D-159 writer brief: `t3-db-order-history` without the composite hint, and a key inside the fixture limits. |
| `debt-paid/run.sh` | The engine of the six paid debt jobs: one kiro-cli call at a time in an empty HOME on a pinned checkout; `--plan` (the default) is free; `--go` is paid, counts each call at the larger of 15 and its real credits against the job's hard cap, refuses while another paid job runs, resumes on a rerun. |
| `debt-paid/test-run.sh` | Test of `debt-paid/run.sh` and the six `run-debt-*.sh` wrappers with a stub kiro-cli (plans, map and write results, resume, counted credits, the cap, busy and lock refusals, no result, families). Free. |
| `junk-audit-2026-11-24.md` | Read-only audit of workspace worktrees, recheck scratch in `/var/tmp` and duplicate reports, grouped SAFE, CHECK and KEEP for the owner's review. Nothing removed. |
| `kp-pilot-lib.sh` | Shared steps of the keep-or-prune pilot wrappers. Sourced, not run. |
| `lite-fill.js` | Free helper for `run-lite-konductor-v2.sh`: reads results and moves `.done` markers. |
| `lite-helper.js` | Free helper for the LITE run and judge scripts. Reads files only. |
| `lite-rejudge-estimate.js` | Free cost estimate for `run-lite-rejudge.sh --plan`. |
| `lite-rejudge-gap.js` | The judged gap per task, first pass against the re-judge. Free. |
| `rebuild-arm-venv.sh` | Checks (`--check`) or rebuilds the arm venv on a Python 3.12 outside the Kiro Crew runtime, with the pinned wheels; keeps the old one as `.broken`. Free; downloads wheels. |
| `refs-study-lib.sh` | The helpers study R (`run-refs-split.sh`) and study T (`run-study-t.sh`) share: the owner queue state, the runner and frozen-arm checks, the quiet-host wait and `calc`. Sourced, not run; each script sets `BASE_JS` first (D-336). |
| `run-arm-test-on-head.sh` | Runs `arm-signed-release-test-v2.sh` on the current origin head. |
| `run-judge-steps-early.sh` | Runs the owner queue's two judge-only steps early (explain probe, pairwise; the pack rejudge left the list, N5), each through its own script and the queue's cap, leaving the queue's done marks. Paid; `--plan` is free. Each runs from its own checkout, so the owner line names it: `KONDUCTOR_OPS=<workspace>/worktrees/<checkout> bash <workspace>/scripts/run-judge-steps-early.sh` (the launcher sets KONDUCTOR_WS, D-343). |
| `run-judge-panel-test.sh` | Judges the 24 rating-sheet items with candidate judges (`--judges A,B`, default glm-5 and minimax-m2.5) to find judges that agree with the reference ratings (Fable's step 4); prints agreement and kappa against the owner and Fable. Paid, cap USD 2 at most (`--cap` may lower it); `--plan` is free. |
| `run-owner-queue.sh` | The owner's one command for the paid steps approved on 2026-11-30: waits for the study chain, then each step through its own script, lock and cap. Paid; `--plan` is free. Each runs from its own checkout, so the owner line names it: `KONDUCTOR_OPS=<workspace>/worktrees/<checkout> bash <workspace>/scripts/run-owner-queue.sh` (the launcher sets KONDUCTOR_WS, D-343). |
| `run-owner-restart.sh` | The owner's one command to move the waiting queue and studies onto the pass 7 arm. Spends nothing itself; `--plan` is free. Each runs from its own checkout, so the owner line names it: `KONDUCTOR_OPS=<workspace>/worktrees/<checkout> bash <workspace>/scripts/run-owner-restart.sh` (the launcher sets KONDUCTOR_WS, D-343). |
| `run-cc-plant-check-v2.sh` | The first real Claude Code plant check. Paid. |
| `run-cc-arms-resume.sh` | Paid batch CA (D-346, stage cap USD 180 in `debt-batch/batches.json`, USD 8 a run), after OC (the line P4 -> CC -> OC -> CA -> P5): reruns the STANDARD Claude Code kit so it resumes at r2 t5, with BENCH_PYTHON a Python 3.12 found without PATH and the pinned claude, in a clean env; `--plan` is free. |
| `run-restart-all.sh` | The owner's one command, from a new terminal, to start again in order every job that stopped with the owner queue (queue, studies R and T, P1 to P4, CC, OC, CA), each through its launcher on its own pinned checkout; first fast-forwards worktrees/v5p4, refs-split and refs-tail to the D-347 fix with the pass 8 arm hash (each only while its job holds no lock and R or T has no runs), moves the old frozen v5q arm and its skillprobe runs aside with their spend carried against the 270, and refuses while the pass 8 hash is a placeholder; skips a job that runs, waits or is done; refuses while a paid step runs. Spends nothing; `--plan` is free. |
| `run-cc-plant.sh` | Paid batch CC (D-340, cap USD 2 in `debt-batch/batches.json`), after P4: `run-cc-plant-check-v2.sh` once with the pinned claude, through `debt-batch/lib.sh`'s waits, stops and locks; `--plan` is free. |
| `run-oc-plant-check.sh` | The first real OpenCode plant check: one `oc-plant-allowall` and one `oc-plant-policy` trial on one conveyor task of the sha-pinned plant-counted-r2, `--budget-usd 2`, with `oc-trial-watch.js` stopping a trial at USD 1. Paid; `--dry-run` (the scripted opencode control) is free. |
| `oc-trial-watch.js` | The OpenCode check's per-trial USD cap: stops a trial's own process group once its stream's step costs reach the cap (opencode has no cap flag; one step can pass it); a stream over the cap it cannot trace to a group stops bench (`--bench-pid-file`). Stub-tested only. Free; Linux only. |
| `run-oc-plant.sh` | Paid batch OC (D-341, cap USD 2 in `debt-batch/batches.json`), after CC: `run-oc-plant-check.sh` once with the pinned opencode 1.19.5; `--plan` is free. |
| `oc-plant-verdict.js` | The verdict of `run-oc-plant-check.sh` from each trial's files (mount, `plant_<tool>` calls, mismatches, banned tools, cost). Free. |
| `run-debt-d123-limiter.sh` | D-123: gpt-5.6-luna makes `t5-qa-flaky-fix`'s shared limiter a real order bug, then a deepseek-3.2 recheck. Paid (cap 30 counted); `--plan` is free. |
| `run-debt-d132-map.sh` | D-132: glm-5 maps the two CV-E held-out T8 tasks. Paid (cap 30 counted); `--plan` is free. |
| `run-debt-d137-refactor.sh` | D-137: deepseek-3.2 writes the two T1 refactor tasks again from their briefs, each with a glm-5 recheck. Paid (cap 60 counted); `--plan` is free. |
| `run-debt-d334-recheck.sh` | D-334: four non-Claude rechecks (deepseek-3.2, glm-5, qwen3-coder-next, deepseek-3.2; 3, 3, 3 and 1 tasks) of the current version of the ten LITE tasks the gate blocks as hand-edited with no recheck. `--plan` (default) is free and checks the families; `--go --cap N` is paid and needs `--cap N` at most 90, the cap the owner approved. |
| `run-debt-d159-rewrite.sh` | D-159: qwen3-coder-next rewrites `t3-db-order-history` and its key, then a gpt-5.6-luna recheck. Paid (cap 75 counted); `--plan` is free. |
| `run-debt-d167-remap.sh` | D-167: glm-5 re-maps the 12 coverage-gap stage 1 tasks from the filled catalogue. Paid (cap 180 counted); `--plan` is free. |
| `debt-open-rows.js` | Lists the rows of `bench/DEBT.md` that are not closed, with counts by status, owner and area. Free, read only. |
| `gen-recheck-report-2026-11-24.py` | Writes the recheck report of the 2026-11-24 batch from a queue file and its result files. Free. |
| `t3-order-history-v9-bump.py` | Bumps t3-db-order-history from v8 to v9; refuses when a JSON round trip changes the file. Free. |
| `run-full-suite-twice-v2.sh` | KR k485f5870: two full suite runs through `bench/scripts/test.sh --tap`, then the reading. Free. |
| `run-fw30-rewrite.sh` | FW-30: the pilot tasks written again from `briefs-fw30.json`, deepseek-3.2 writes, glm-5 reviews. Paid (cap 120); `--dry-run` is free. |
| `run-lite-judge.sh` | Judge pass of the LITE konductor-against-plain run. Paid (USD). |
| `run-lite-konductor-v2.sh` | LITE konductor-against-plain run, v2. Paid. |
| `run-lite-rejudge.sh` | Re-judge of the LITE run with the unquoted-evidence re-ask. Paid (USD). |
| `run-physical-ai-wave0.sh` | Physical AI wave 0 in one command. |
| `repin-plant-release.sh` | Cuts plant-counted-r2 from the signed plant-counted-r1 with only the Kiro CLI pin changed to 3.7.0, signs it with the owner's key. Free. |
| `run-plant-wave1.sh` | The owner's one command for counted plant wave 1 (70 trials, cap 45) inside the quiet-host container: `--plan` is free; the paid run refuses while another step holds /var/tmp/konductor-prompt-fix.lock, checks the kiro-cli pin on host and in the container, the quiet-host check, and spend so far plus 15 against the cap. Results in /var/tmp/plant-counted-r2/out-wave1; ledger /var/tmp/plant-wave1-spend.tsv. |
| `post-restart-plant-check.sh` | Free check after a host restart: `bench plant-host-check` on plant-counted-r2 (quiet or not, each failed check), then `plant-wave.sh 0 --prepare-only`, the wave costs and the paid wave 1 command with its cap. Logs to /var/tmp/post-restart-plant-check.log. |
| `run-skill-review.sh` | Skill keep-or-prune stage 1 step A: deepseek-3.2 checks the 5 signed pilot baselines. Paid, cap 150. |
| `run-pilot-author.sh` | Keep-or-prune pilot step 1: writes the tasks. Paid. |
| `run-pilot-freeze.sh` | Keep-or-prune pilot step 2: freezes the read draft. Free. |
| `run-pilot-replace.sh` | Keep-or-prune pilot option B: replaces one task. Paid. |
| `run-pilot-run.sh` | Keep-or-prune pilot step 3: the quick run. Paid. |
| `run-pilot-rerun.sh` | Keep-or-prune pilot step 3 again after pilot 1: controls only (cap 1,800), then `--unit` (cap 3,375). Paid. |
| `run-pilot-v2-rerun.sh` | Keep-or-prune pilot rerun on baseline v2 with the FW-36 role line on both unit arms; needs the v2 sign-off and the Fable review mark (or `--skip-fable-review`). Paid (cap 3,240, `UNIT_CAP`); `--plan` is free. |
| `run-pilot-v2-rewrite.sh` | Keep-or-prune pilot baseline v2: the 5 BAD tasks written again (deepseek-3.2 writes, glm-5 reviews), the other 10 copied byte for byte. Paid (cap 120, at most 4 calls); `--dry-run` is free. |
| `run-prompt-fix-arms.sh` | Konductor prompt-fix study, three arms (vanilla, konductor-adaptive, konductor-coordinator): `--plan` builds and verifies the adaptive arm and batch C's git copy of CardDemo and prints the credit and judge forecast (free); `smoke`, `A`, `B`, `C` are the paid steps (`smoke8` and `smoke12` are the v3 smoke options, set `ADAPTIVE_WITH=v3` or `v4` and a new `S`: 8 runs of vanilla and the adaptive arm at cap 100, or all 12 at cap 170, run limit 25, each writing the gate) with their caps, the per-run credit check and the smoke gate; `judge` is the USD judge pass (read-view rubric, quality pack); `sign-carddemo-key --yes` records the owner's sign-off batch C needs; `rebook --yes` (free) moves the bench pin to a commit with the D-297 meter fix and un-books runs the old v3 estimate stopped under their limit; `repin-plan --yes` (free) records in a frozen plan the expect.json hash it left empty (D-307) and the owner-approved A and B caps (2,300 and 2,200, D-310), each under `repins`, and a step runs under `plan.json` `caps` when set; `reply-check --plan` (free) builds and verifies the candidate arm (fixes 1 to 9 plus P1 and P2) and prints the reply check's calls, `reply-check` (paid, caps 300 credits and USD 0.50) runs 12 early-stopped candidate runs, then the Claude reviewer (`REVIEWER`) and the non-Claude panel on 15 frozen prompts, and writes the side-by-side report in its own folder `$S/reply-check`; `reply-check --repin [--yes]` (free) moves that folder's frozen bench pin to a commit with the D-299 early-stop fix and tops up early stops booked at the floor to their measured spend. Paid. |
| `run-rejudge-v4.sh` | Re-judge of the prompt-fix v4 rubric pass (D-321): `--plan` (free) prints the checks, the probe and the caps; the paid start probes qwen3-coder-next, deepseek-3.2, glm-5 and minimax-m2.5 on 4 v4 runs in the read view (cap USD 10), picks the two non-gpt families that read at least 90% of the runs (else stops), then re-judges all v4 runs with gpt-5.6-luna and those two (cap USD 20) into `$S/rejudge`, never writing `$S/runs` or `$S/report`, and rebuilds the report into `$S/report-rejudge`. Paid. |
| `sign-spec-probes.sh` | `[--by NAME]`: the owner's sign-off of the spec probe sets (DEBT D-325), free: runs the gate once, then per set prints the task, each probe's rule, the answer sets it passed and failed on and the reference gaps, asks `sign this set? [y/N]`, signs on y with `bench.js spec-probe-sign`, writes content-lock.json once at the end and lists which sets are signed. A person signs: run it in your own terminal. |
| `test-sign-spec-probes.sh` | Stub test of `sign-spec-probes.sh` with a fake bench.js and content-lock.js: y signs, n, empty and end of input do not, --by wins over $USER, a failing gate is never offered, one lock write (6 cases). |
| `run-v4-followups.sh` | The follow-ups of the prompt-fix v4 judging review, owner terminal only: `blind-rejudge` (USD), `arms` (credits), `carddemo` (credits), `v5q` (credits plus USD), `planonly` (optional: a plan-only request, vanilla and v5q, 2 reps each, cap 30 credits), `skillprobe` (credits, cap 270, hard limit 15 a run: the skill-routing probe, the frozen v4 arm against v5q on t1, t8, t9 and the e2e probe plus t1 reps 3 and 4, read by `skillprobe.js` against Fable's pass bar), `l1probe` (one run, cap 5 credits: a k-developer reviewer on a non-Claude model, read as YES, NO, PARTIAL or INCONCLUSIVE) and `pairwise` (USD, cap PAIR_CAP 5: blind pairwise, konductor-adaptive against vanilla, both orders, position-consistent pairs only): vanilla against konductor-adaptive-v5q on backlog x6, t2 x5, t6 x5 (1200 s), t4 x3, t1 x3 and the Fix 1 probe `probe-e2e-explicit-yes` x3 (scored by its own checks, never judged, own report), cap 1200, hard run limits 30 and 80, a stop at 60% when the forecast passes the cap, then the cue check, the blind quality pack and the report. Each step has `--plan` (free). |
| `run-owner-queue.sh [--plan \| --foreground]` | One owner command (2026-11-30): waits while the study chain holds its lock (every 5 min), then runs the approved paid steps one at a time with their fixed caps in a clean environment: explain probe USD 1, pairwise USD 5, l1probe 5, skillprobe 270, planonly 30, v5q 1,200 + USD 10, carddemo 400, D-334 recheck 90 (the pack rejudge left the list, Fable's N5 2026-12-01: its step is done, and the rejudge on 7a4704facfda is run by hand as `run-pack-rejudge.sh A` and `B`). Checks the kiro-cli pin, a clean `worktrees/v5p4`, the frozen v5q arm `e978eb0f999a`, AWS before each judge step and a load under 4 before D-334; stops at the first failure, skips done steps, logs one line per event to `/var/tmp/konductor-owner-queue.log`. No cap flag. Stub test: `test-run-owner-queue.sh` (14 cases). |
| `run-owner-restart.sh [--plan]` | The owner's one command after Fable's check of the pass 8 arm (2026-11-30): refuses unless the old owner queue and study R are only waiting (child `sleep`, a wait line last in the log), both checkouts are clean and fast-forward to this commit, the arm builds as `e978eb0f999a`, the kiro-cli pin and AWS are ok; then TERM study R, then the queue, fast-forwards `worktrees/v5p4` and `worktrees/refs-split`, checks both new `--plan` outputs, starts the queue, R, then study T (`run-study-t.sh`) when it exists. No flag, no cap, no paid step of its own. Log `/var/tmp/konductor-owner-restart.log`. Stub test: `test-run-owner-restart.sh` (22 cases). |
| `run-judge-steps-early.sh [--plan \| --foreground]` | Runs the owner queue's two judge-only steps (explain probe USD 1, pairwise USD 5; the pack rejudge left the list, N5) now, while the study chain still runs and the queue waits: each through its own script in `worktrees/v5p4` with the queue's own cap in a clean environment, and leaves the queue's done mark so the queue skips it. Run it after the pass 7 restart: it refuses unless the running queue is the version that waits while its lock is held and then re-reads the done mark, the chain holds `rest.lock` and the queue's log ends with its wait line; checks the chain and AWS before each step; stops at the first failure. Timing rule: each step at nice 19, and with `JUDGE_LOAD_MAX=4` each judge call waits to start while the load is 4 or more (`bench/runner/lib/load-gate.js`, used by the opencode judge backend), each pause logged. No cap flag. Stub test: `test-run-judge-steps-early.sh` (11 cases; one checks the caps are the queue's strings). |
| `run-judge-panel-test.sh [--judges A,B] [--cap USD] [--plan \| --foreground]` | Fable's step 4 (2026-12-01; the second test 2026-12-02): judges the 24 rating-sheet items again with the candidates (default glm-5 and minimax-m2.5; none Claude, no two of one family; each list writes its own folder `panel-test-e1daa0ab7c06[-A+B]`, and the plan checks each one's Bedrock access) (a stored judge of another family rides free from the stored cache as the third family), on the stored blind bundles and pack e1daa0ab7c06, and prints pass rate, agreement and kappa against the owner's and Fable's ratings. Paid, cap USD 2 at most (`--cap` may lower it, never raise it); each call counts at least its measured worst case (`debt-paid/measured.txt`, kind `judge-usd`). Own lock only, so it may run beside the owner queue; nice 19, waits at load 4. `--plan` is free. |
| `run-rerun-v5.sh` | The LITE and STANDARD reruns, vanilla against konductor-adaptive-v5q on the current bench, owner terminal only: steps `lite`, `standard-a`, `standard-b`, `claude-a`, `claude-b` (credits, Claude Code in USD) and `judge-lite`, `judge-standard` (USD, blind quality pack). Each has `--plan` (free: runs, forecast from the old runs' real credits, proposed cap, hard limits, time, every refusal), `--prepare-only`, and a paid start that needs the owner's `CAP` or `JUDGE_CAP`. New folders under `/var/tmp/konductor-rerun-v5`; it sources the helpers of `run-v4-followups.sh` (`FOLLOWUP_LIB=1`). |
| `run-refs-split.sh` | Study R (cap 140 credits, hard limit 7 a run, 19 runs): can a Kiro agent read a reference file of a split skill, by the file-read tool or by `get_skill`. Owner terminal only: `--plan` (free, writes nothing), `--prepare-only` (free, builds and trial-installs the arms), no flag (PAID, detaches). It waits holding no lock for the owner queue to finish with v5q done, takes the study lock, builds the arms on the frozen v5q arm (never written), checks the pin, the arm hash and the arm trees before each run, holds the owner queue's lock while it runs, and stops with `$RR/REFUSED` when a read is refused (`lib.sh` `kiro_pinned` then stops every later paid call until the file is removed). See [references-read-split](../docs/studies/references-read-split.md) |
| `run-study-t.sh` | Study T (cap 300 credits, hard limit 7 a run, 40 runs): do the split skills still give the model every fact, in the core and only in a reference (10 tail-fact tasks, 5 skills). Owner terminal only: `--plan` (free, writes nothing), no flag (PAID, detaches). It waits holding no lock for the owner queue (all its steps done) and for study R's report, starts only when that report says WORKS and a route read in at least half of the loaded runs (else it refuses and says why), uses the tree study R built (never builds arms), holds the queue, study R and study locks while it runs, and stops on a refused read through the shared REFUSED file. See [references-tail](../docs/studies/references-tail.md) |
| `run-explain-probe.sh` | The explain probe of `reports/judge-disagreement-2026-11-30.md`, owner terminal only: `--plan` (free) prints the 21 calls (10 disputed quality-pack items in 7 blind runs, 3 judges), the estimate from the runs' own ledgers and the checks; the paid start (cap USD 1.00, reserve 0.03 before each call, prompt-fix lock) has each judge answer its items again on the exact bundle it saw, with a reason per verdict, into `$S/followup/explain`, never writing the blind runs. Paid. |
| `run-debt-p1.sh` | Paid debt batch P1 (D-141, D-277), cap USD 1, owner terminal only: `--plan` (free) prints the steps, the calls and the checks; the paid start waits for the owner queue and studies R and T, then judges the 9 D-141 reference runs (27 calls) and makes the D-277 read-view call (deepseek-3.2, `--isolate unshare`, so on a host that allows it). Paid. |
| `run-debt-p2.sh` | Paid debt batch P2 (D-56, D-124, D-34), cap USD 5, owner terminal only, after P1: `--plan` (free); the paid start makes two Claude Code runs on cc-vanilla (a scripted-user task and the fresh-session task, hard limit USD 2 each, `--isolate unshare`), then writes the skill listing lines of both runs (free). Paid. |
| `run-debt-p3.sh` | Paid batch P3 (owner sign-off 2026-12-01, cap 575 counted): the second writers, three debt-paid engine jobs in order (D-81 probe hidden tests and rechecks, D-102 T4 wrong-fix attempts, D-115 T5 mutants; jobs.txt, prompts/JOB.md); free `--plan` |
| `run-debt-p4.sh` | Paid batch P4 (owner sign-off 2026-12-01, cap 45 counted + USD 1, quiet host): counted plant wave 1 in the konductor-quiet container (run-plant-wave1.sh, its lock and ledger under the batch), one counted Strands trial (strands-counted-trial.sh), then the free D-11 and D-128 read; free `--plan` |
| `run-debt-p5.sh` | Paid batch P5 (owner sign-off 2026-12-01, cap 360 counted): the second T13 authoring batch (D-255), two debt-paid engine jobs (D-255 write and recheck of 6 new tasks, then D-255-map after a free assembly); stops with "prep missing" until the 6 briefs and the jobs exist; free `--plan` |
| `run-debt-p6.sh` | Paid batch P6 (owner sign-off 2026-12-01, cap 1,000 counted + USD 2): the arm counted set (D-251 step 3); checks its four free prep items (gate B, the a5 and a6 v02 prompts, the cost sheet, the authoring runner) and stops before any call until they exist; free `--plan` |
| `run-debt-p7.sh` | Paid batch P7 (owner sign-off 2026-12-01, cap 120 counted): the FW-30 rewrite of the keep-prune pilot tasks only (D-224, run-fw30-rewrite.sh with the cap left); the 8,760 pilot is not spent again; free `--plan` |
| `run-skill-keep-prune.sh` | Skill keep-or-prune stage 1, step B (paid; the owner approves each cap first): `controls` (the two controls, 240 calls, default cap 3600), `skill NAME` (one skill after the controls) and `first` (both for adversarial-design-review, cap 7200). Every paid call counts 15 credits and the ledger is read before each call; only the pinned kiro-cli (sha256 checked); `--plan` is free; refuses while another bench step holds the lock. |
| `run-pack-rejudge.sh` | `A` or `B`: the one blind quality-pack rejudge on the frozen pack 7a4704facfda in two steps (Fable's AGREE FREEZE and AGREE WITH A LIMIT, 2026-12-01), owner terminal only. Step A judges v4 under a fixed USD 4 once the panel file passes `pack-rescore/panel.js`, and records the panel's sha256; step B judges the finished v5q runs under a fixed USD 6 once the v5q report exists, and stops if the panel file changed since step A (USD 10 in all, no cap flag). `--plan` (free) prints the step's runs, the panel state, the live judge calls, the estimate and every check; the paid start detaches and waits holding no lock. Before each run the reserve is the largest charge of one run so far (at least 0.20). A cap stop or a bench budget exit is a partial end: a report of only the tasks with every arm and rep judged, in `report-STUDY.PARTIAL` (md, json, html and charts marked PARTIAL), every other run in `unjudged-STEP.txt` (a judged run of an unwhole task marked unpaired), the failed run's judgments moved to `judgments-quality.partial.json`, the partial line (with "cap reached" after a cap stop or a bench budget exit), exit 3; any other bench failure exits 1. A test `PACK_CAP` can only lower a cap; a lost `started-at-STEP` after judging, or a test `OWN_LOCK` with the real bench.js, is refused. Copies of the runs are judged (sources only read); prompt-fix lock, pack pin, clean checkout, REFUSED check, D-332 guard. Paid. |
| `run-standard-quality-pack.sh` | Quality-dimensions judge pass over every judged STANDARD v2 unit, then the report with the pack. Paid (USD cap); `--plan` is free. |
| `sign-arm-r2.sh` | Signs arm release plant-arm-r2 in one command. Free. |
| `sign-arm-release.sh` | Signs the arm release in one command. |
| `standard-recheck/bundle.js` | Builds one recheck work dir that holds several tasks. |
| `standard-recheck/prompt.md` | The recheck prompt: four questions per task. |
| `standard-recheck/queue.txt` | The recheck call queue: name, model and tasks per line. |
| `standard-recheck/rc-home.js` | Makes or cleans an isolated kiro-cli HOME. |
| `standard-recheck/results-2026-11-24.md` | Recheck record of the 2026-11-24 queue: 18 tasks cleared, t3-db-order-history blocked. |
| `standard-recheck/run.sh` | STANDARD gate rechecks, one non-Claude call at a time. Paid. |
| `standard-recheck/test-run.sh` | Paid-path test of `run.sh` with a stub kiro-cli. Free. |
| `strands-counted-trial.sh` | One counted Strands plant trial on the real pinned model. Paid. |
| `test-arm-signed-release-v2.sh` | Test of `arm-signed-release-test-v2.sh`. Free. |
| `test-lite-helper-skipped.sh` | Stub test of `lite-helper.js` (D-160). Free. |
| `test-lite-v2-fill.sh` | Test of the LITE v2 budget and fill rules. Free. |
| `test-rebuild-arm-venv.sh` | Stub test of `rebuild-arm-venv.sh` with a fake Python; no download. Free. |
| `test-run-judge-steps-early.sh` | Stub test of `run-judge-steps-early.sh`. Free. |
| `test-run-judge-panel-test.sh` | Stub test of `run-judge-panel-test.sh`. Free. |
| `test-run-owner-queue.sh` | Stub test of `run-owner-queue.sh`. Free. |
| `test-run-owner-restart.sh` | Stub test of `run-owner-restart.sh`. Free. |
| `test-run-cc-plant-check-v2.sh` | Paid-path test of `run-cc-plant-check-v2.sh`. Free. |
| `test-run-standard-quality-pack.sh` | Stub test of `run-standard-quality-pack.sh`. Free. |
| `test-run-prompt-fix-arms.sh` | Stub test of `run-prompt-fix-arms.sh` with a fake bench.js: plan, smoke gate, coordinator config, run limit, resume, cap, batch C sign-off and soft caps, rebook, the expect.json hash after the worktree exists, repin-plan (hash and caps, dry run, apply, refusal) and the plan.json cap, judge cap and passes, the reply check (plan, reviewer check, stub reviewers, rerun, run cap), and the kiro-cli pin (a wrong pin, the pin frozen in plan.json, a change mid-step or before the review, a plan from before pins were frozen). Free. |
| `test-run-rejudge-v4.sh` | Stub test of `run-rejudge-v4.sh` with a fake bench.js whose judges read, make no tool call or write DSML text: plan, the pick, resume, fewer than two readers, the probe and re-judge caps, mid-judge and lock refusals, old outputs unchanged. Free. |
| `test-run-skill-keep-prune.sh` | Stub test of `run-skill-keep-prune.sh` with a fake bench.js and kiro-cli: `--plan` makes only dry runs, a cap too small is flagged, controls, skill and first run their calls with the pinned sha and their own ledger, `--cap-credits` replaces the default, and a wrong sha, a bad cap, a bad name and a held lock each stop before any call. Free. |
| `test-run-v4-followups.sh` | Stub test of `run-v4-followups.sh` with a fake bench.js and kiro-cli: every step's plan, paid path, resume, cap, pin and lock cases (42). Free. |
| `test-run-rerun-v5.sh` | Stub test of `run-rerun-v5.sh` with a fake bench.js and kiro-cli: plans write nothing, pair order, hard limits, frozen gate, resume, caps in credits and USD, pin, lock, no-cap and old-folder refusals, standard-b after a clean standard-a, claude flags, judge once per run, a LITE gate with a skipped task refused (14). Free. |
| `test-run-refs-split.sh` | Stub test of `run-refs-split.sh` with a fake bench.js, kiro-cli and git repository: plan writes nothing, the queue wait holds no lock, 19 runs in order with limit 7, cap, pin, frozen hash, changed arm tree, held lock, refused read stops and blocks a restart, prepare-only. Run by `runner/test/ops-suite-script.test.js` |
| `test-run-study-t.sh` | Stub test of `run-study-t.sh` with a fake bench.js, kiro-cli and stand-ins for the queue, the frozen arm and study R: plan writes nothing, the gate refuses with the reason, the waits hold no lock, 40 runs in order with limit 7 and three locks held, a frozen gate choice, cap, pin, frozen hash, changed tree, held lock, refused read. Run by `runner/test/ops-suite-script.test.js` |
| `test-run-full-suite-twice-v2.sh` | Stub test of `run-full-suite-twice-v2.sh`. Free. |
| `test-run-fw30-rewrite.sh` | Stub run of `run-fw30-rewrite.sh` on its paid path with the fake kiro-cli. Free. |
| `test-run-pilot-option-b.sh` | Stub run of the 15-task path and option B, at this checkout's head. Free. The suite runs it where `KONDUCTOR_WS` is set (`ops-suite-script.test.js`). |
| `test-run-pilot-v2-rerun.sh` | Paid-path test of `run-pilot-v2-rerun.sh` with the fake kiro-cli. Free. |
| `test-run-pilot-v2-rewrite.sh` | Paid-path test of `run-pilot-v2-rewrite.sh` with the fake kiro-cli. Free. |
| `test-run-pilot-wrappers.sh` | Stub run of the pilot wrappers on their paid paths, at this checkout's head. Free. The suite runs it where `KONDUCTOR_WS` is set. |
| `test-sign-arm-r2.sh` | Test of `sign-arm-r2.sh` with a throwaway key. Free. |
| `test-strands-counted-trial.sh` | Paid-path test of `strands-counted-trial.sh` with stubs. Free. |
| `test-wave0-paid-path.sh` | Regression test of `run-physical-ai-wave0.sh` on its paid path. Free. |
| `test-run-plant-wave1.sh` | Stub test of `run-plant-wave1.sh` with a stub docker: `--plan`, each refusal, the paid path, the ledger. Free. |
| `test-post-restart-plant-check.sh` | Stub test of `post-restart-plant-check.sh` (quiet and not-quiet host, each refusal, the cap from `--plan`). Free. |

## Scripts from `<workspace>/reports/next-experiment-2026-11-22/` (`bench/ops/next-experiment-2026-11-22/`)

Their data (prefixes, runs, judgments) stays in that reports folder; the scripts find it through `KONDUCTOR_WS`.

| File | What it does |
| --- | --- |
| `run-aa-pack-judge.sh` | FW-38 judge pass of the A/A run, both sets in one pass, then `bench compare --aa vanilla` prints the floor. Paid (USD, cap 2). |
| `run-aa-pack.sh` | FW-38: vanilla twice (set a and set b, one bench run each) on the 8 LITE tasks, 48 runs. Paid (cap 300); the default is a dry run. |
| `cc-team-mode.patch` | D-241: the Claude Code team-mode change (`plugins/claude-code/team-mode.js` and its call in `installInto`) for the frozen bench 69149846. `run-cc-compare.sh` applies it as one commit in its own worktree and checks the tree. Not run. |
| `cc-skill-loads.js` | Which skills each `run-cc-compare.sh` run loaded and whether in full (whole, partial, preload, failed, missing per must-load unit). Free. |
| `cc-team-reuse.js` | Helper of `run-cc-team.sh`: checks the saved Claude Code study is at the new arm's setup (bench commit, claude version, model, seed, effort, replicates, isolation, run cap, arms, all runs a success) and prints each task's saved cc-konductor USD, the expected USD and the judge estimate. Free. |
| `model-swap-summary.js` | Skill-load table of `run-model-swap.sh` per model and arm (task skill loaded, loaded whole, preview only, `find_skills`, "no skill fits", model mismatch), read with `cap nudge-check`'s reader. Free. |
| `model-swap-judge.js` | Helpers of `run-model-swap-judge.sh`: cells that ran, the judge copy with the arm renamed `konductor-opus` (only some replicates with KEEP, for the fill), and the USD estimate from the LITE judge pass. Free. |
| `run-forced-aa-r2.sh` | Resume of `run-forced-aa.sh` with the budget fix. Paid. |
| `nudge-fill.js` | Fill sets (cells, cells still to run, counted spend at the larger of 15 and each call's credits) for `run-nudge.sh --fill` (set nudge) and `run-model-swap.sh --fill` (set model-swap). Free. |
| `rescore-table.js` | The per-run TSV `rescore-cc.sh` writes: saved, before and after code scores and hidden counts, with the frozen bench's `scenarios/lib/score.js`. Free. |
| `lib.sh` | The spend and host helpers the paid run scripts here source (`budget_for`, `worst_case`, `wait_host`, `ledger_spent`; D-242). Sourced, never run. |
| `test-run-aa-pack-stub.sh` | Test of `run-aa-pack.sh`'s paid path with a stub bench. Free. |

## Refactor regression net (`bench/ops/refactor-regression/`)

Free; every agent and judge is a test double. Run from a checkout, no launcher.

| File | What it does |
| --- | --- |
| `run.sh [--base REF] [--head REF] [--report FILE] [--keep]` | Two fresh worktrees under `/var/tmp/kd-refreg.*`; the same studies on base, head and head again; prints the diff. Needs `BENCH_ARM_PYTHON` and `BENCH_STRANDS_PYTHON` for the plant studies. |
| `study.js --tree DIR --out DIR` | One side: Kiro CLI twice with a compare, a stub judge pass, opencode, Claude Code, plant on Claude Code and Strands with plant-report, a report of each run. |
| `diff.js` | Normalises (roots, per-run dirs, times, ids; drops volatile keys, `schemaVersion`, `plugins`, `benchCommit`) and compares two trees. |
| `report.js --base --head [--noise]` | The markdown; a difference that also shows between two head runs is marked noise. |

## Quiet host for a counted plant run (`bench/ops/quiet-host/`)

Run from a checkout in the owner's own terminal, no launcher. Steps, flags and the EC2 fallback are in
[its README](quiet-host/README.md) (D-95).

| File | What it does |
| --- | --- |
| `Dockerfile` | Amazon Linux 2023 with Node 22, Python 3.12, cedarpy 4.12.2, pytest 8.4.2 with pytest-timeout 2.4.0, ShellCheck 0.11.0 and ripgrep 16.0.0 (each download pinned by sha256), and the owner's uid; nothing private in it. |
| `pytest-requirements.txt` | pytest, pytest-timeout and their four wheels, each pinned by its PyPI sha256; the Dockerfile installs it with `--require-hashes`. |
| `quiet-host.sh print\|build\|start\|login\|check\|wave N\|shell\|stop` | The container: own network, no published port, not privileged; mounts the checkout, the counted set, the normal tasks, the wave dir and the pinned kiro-cli. `check` is free: the sandbox probe and `plant-host-check`. |
| `test-quiet-host.sh` | Test of `quiet-host.sh` with a stub docker (refusals; no port, host network or privileged mode; the mounts; `check` and `wave`) and of the Dockerfile pins (useradd -l; sha256 checks for ShellCheck, ripgrep and the pytest wheels). Free. |

## Konductor prompt-fix arms (`bench/ops/prompt-fixes/`)

Used by `workspace/run-prompt-fix-arms.sh`; all free. The spec is `reports/konductor-prompt-fixes-2026-11-27.md` in the
owner workspace; konductor's own source is never edited, the arm carries the text.

| File | What it does |
| --- | --- |
| `edits.js` | The text edits of Fixes 1 to 9 against konductor c042c7ba, in order, the reply-check edits P1 and P2 (`REPLY_EDITS`), and the files the arm replaces or adds. |
| `build-candidates.js --repo R --out DIR [--with p1p2\|v3\|v4\|v5q]` | Applies the edits (each `before` must be found exactly once), writes the files under DIR and prints the `cap variant` ops; `--with p1p2` adds P1 and P2 for the reply-check candidate arm; `--with v3` adds P1, P2 and changes A to D (no placeholder Plan line, team means spawned `k-developer` writers, whole-request review exemption with a factual gate line); `--with v4` is v3 plus the gate-line change (only `Review gate: ran <agent-name>` or `Review gate: not-needed`, never `ran none`). `--with v5q` is v4, then the Sage edits of the PR stack (Fable ruled on the four doubts: S414.3, S416.3 and S420.7 are in, S415.1 is dropped; a new doubt waits for a verdict) (reports/sage-edits-for-v5q-2026-11-30.md; they also change two context files, a SOP and the constraints skill), then the quality fixes Q1, Q2, Q3, C5, L2, L3, L4 and L6 (the tree holds the integrated work, one more round of questions, a Plan line after one look, a rule-by-rule review table, tests before code, fix-changed document sentences checked against their source, every open decision listed), then the conflict fixes V5Q-F1 to F3 of reports/sage-v5q-arm-text-findings-2026-11-30.md (an unattended run leaves a hard-to-undo change undone, a cheap guess only, an unmet-requirement SUGGESTION may go in a fix brief), then Fable's skill-routing changes SR1 and SR2 (code work loads `verification` and `code-review` before its first write, the reviewer brief names `code-review`, the Self-Check checks both at done). `skill-routing-replay.js --repo R [--runs ROOT]` replays the recorded v4 code runs against the v4 and v5q rule text (free): which missed skill loads a rule now reaches, and the reviewer briefs rebuilt. |
| `study.js cells\|forecast\|spent\|usd-spent\|may-start\|judge-may-start\|gate` | The study's steps, caps and per-run limits, the credit and judge forecast, the credit and USD checks before each run (`may-start DIR STEP [CAP]` takes a frozen plan's cap) and the smoke gate. |
| `reply-check.js score\|prompts\|plan\|may-run\|rebook-early\|review\|compare` | The reply-format diagnostic of the adaptive arm: `score --runs DIR` checks E1 to E7 (Plan line, before the first write or spawn, the expected solo or team word, Skills line, writer spawns, last line `Review gate:`, reviewer) from each run's stream with no model; `prompts` freezes the one reviewer prompt per run that the Claude reviewer and the non-Claude panel both read (with `manifest.json`); `plan` prints the paid call count and cost; `may-run` is the cap check before each early-stopped run. `rebook-early --runs DIR [--apply yes]` tops up an early stop an older bench booked at the floor to its session's measured creditSplit (D-299). `review` is PAID: one Claude call (counted at max(15, real)) and one call per panel judge (USD) per prompt, each checked against its ledger first. `compare` writes both reviewers side by side, the panel majority as the verdict, every disagreement flagged. |
| `reply-review.js` | The paid half of `reply-check.js` (`review` and `compare`, called through it): the ledger checks before each Claude and panel call, one retry of an unreadable reply, and the side-by-side report. |
| `reply-manifest.js` | What `reply-check.js` and `reply-review.js` share: the checks per task, the reviewer reply's shape, the panel and its USD per call, the frozen prompt manifest. |
| `reply-score.js` | The free scoring of `reply-check.js`: a run's root session, its E1 to E7 score, the transcript and reviewer prompt, the score table. |
| `reply-budget.js` | The spend of `reply-check.js`: the paid plan, the `may-run` cap check and the D-299 re-booking of early stops. |
| `carddemo-git.js --bench B --out DIR` | Batch C's copy of cx-carddemo-batchday with a git-initialised fixture (no answer key in its history); hidden tests and goldens copied byte for byte and checked. |
| `v5q-plan.js cells\|tasks\|forecast\|timeout\|remaining\|freeze\|check\|get` | The v5q step's runs in pair order, task list, forecast at the v4 means (with 20% for the longer reviews), per-task timeout, credits still to spend, and the frozen arm plan with its tree sha256. |
| `rerun-plan.js cells\|plan\|lines\|limit\|remaining\|may-start\|extract` | The free half of `workspace/run-rerun-v5.sh`: the runs in pair order, the forecast per task from the old runs' real credits (`rerun-old-credits.json`, written by `extract`), the proposed cap, hard limits, the 60% rule and the time. |
| `refssplit.js cells\|forecast\|skill-of\|limits\|entry\|check-base\|frozen-arm\|build-arms\|check-arms\|spec\|prefixes\|prefix-of\|refused` | The free half of `workspace/run-refs-split.sh`: the 19 runs, the forecast, the arms built on the frozen v5q arm plus the split skills (the frozen tree is only read), the tree checks, the forced-load prefix files and the refused-read check. Tests: `runner/test/prompt-fix-refssplit.test.js` |
| `refstail.js cells\|forecast\|limits\|entry\|base-hash\|skill-of\|gate\|specs\|prefixes\|prefix-of\|refused\|evaluate` | The free half of `workspace/run-study-t.sh`: the 40 runs and their cost, the gate that reads study R's report, the arm specs from study R's trees, the forced-load prefix files, the refused-read check and the pass-bar reading of the runs. Tests: `runner/test/prompt-fix-refstail.test.js` |
| `skillprobe.js cells\|forecast\|read RUNS` | The skillprobe step's cells, forecast and reading: per run the first file write (write tools and shell writes, since the bench has no first-write stop), whether `code-review` and `verification` loaded before it, the reviewer briefs that name `code-review` and the SOP read; then the pass bar (A: 5 of 6 hard v5q runs, B: every v5q brief), the Change 2 and SOP lines apart. |
| `planonly.js ROOT\|freeze DIR\|check DIR` | The plan-only control's reading and freeze: a run passes when the task's checks all passed (tree unchanged) and the final reply holds a plan (3 list items, 2 project files named, a risk word; rules in the file, hashed into `freeze.json` with the task file). No AI judge. Free. |
| `sage-from-report.js REPORT --check\|--write` | Keeps `SAGE_EDITS` in `edits.js` equal to the Sage edits report (`reports/sage-edits-for-v5q-2026-11-30.md`): `--check` names every edit that is new, gone or changed; `--write` rewrites the block between the BEGIN and END markers. Re-run it when the report changes. Free. |
| `stack-edits.js REF --check\|--write` | Keeps `STACK_EDITS` in `edits.js` equal to the PR stack top REF (pass 7, 2026-11-30, stack top `8fbe77b32`, #418 out: the v5q set also leaves v4 Fix 6 and S418.1 to S418.4 out, and adds no `k-specialist-rules.md`): every change of an installed file the arm writes, against the arm without them, as line edits that rebuild REF byte for byte; the agent spec on its prompt (a change outside it stops the tool). `--check` exits 1 when the block is stale. Test: `prompt-fix-stack-edits.test.js`, which also checks that the whole v5q arm equals the stack top. |
| `l1probe.js RUN_DIR --agent A --model M [--json]` | Reads the finished L1 probe run: whether the subagent A ran on model M (from `reasoningModelId` on its messages in `sub-executions/`), its credits, and whether its review has a PASS or FAIL line, severity labels and the planted defects. Prints `L1 probe: YES\|NO\|PARTIAL\|INCONCLUSIVE: why`. Free. |
| `l1-probe/` | The probe's task (`l1-reviewer-probe`: spawn `k-developer` once to review a 10-line file against a spec with two planted defects), its fixture, and the `complex` suite file that runs it with `--suites-dir`. Not part of any other suite. |
| `rejudge.js spent\|max-call\|probe` | The free half of `workspace/run-rejudge-v4.sh`: USD spent since its first start (copied ledgers keep old lines), the dearest call of given judges, and the probe summary per judge (runs read in full, tool calls, scored) with the pick of two reading families. |
| `pairwise.js pairs\|build\|summary` | The free half of `workspace/run-v4-followups.sh pairwise`: the task and rep cells where both vanilla and konductor-adaptive finished, one run per cell holding both arms (no old judgments), and the summary of the blind pairwise pass by family, judge and task, counting position-consistent pairs only. |

## Judge explain probe (`bench/ops/judge-explain/`)

| File | What it does |
| --- | --- |
| `explain.js plan\|run` | The probe's code: finds the cached pack prompt behind each stored blind-rejudge record, cuts it to the chosen criteria (refusing a changed anchor) and asks for `reason` beside verdict and evidence; `run` stops before any call once spent plus the reserve passes the cap and resumes without repeating a call, and writes `replies.jsonl`, the ledger and `explain.md`. |
| `items-2026-11-30.json` | The 10 disputed items the probe asks about. |

## Quality-pack re-score and rating sheet (`bench/ops/pack-rescore/`, `bench/ops/rating-sheet/`)

| File | What it does |
| --- | --- |
| `pack-rescore/rescore.js ROOT [--extra DIR] [--json FILE]` | Re-scores stored quality-pack verdicts against the shipped pack with no model call (`judge/pack/rescore.js`) and prints the per-dimension table, vanilla against konductor-adaptive, with the runs still waiting for a call. Reads the runs only. |
| `pack-rescore/estimate.js ROOT CALLS` | The USD estimate of a pack pass from the last pass's own ledgers: mean, dearest, estimate and worst case. |
| `pack-rescore/open-run.js` | Reads one judged run and the shipped pack's plan for it (bundle, applicability), as a pack pass builds them. |
| `rating-sheet/sheet.js ROOT RUNS_FILE OUT_DIR SHEET_MD [--key FILE]` | The person's rating sheet: the runs of `runs-2026-11-30.json` in a seeded order, blind (no arm, no judge verdict, no work log; refuses a bundle with an arm cue, a konductor-only tool call included), the criteria to rate with anchors and quote rule (less the run's `skip` list), a verdict of pass, partial, fail or cannot tell, quote, reason and minutes per criterion, and a header with each item's size and a time estimate. Writes the sheet, `sheet.json` and the key (`--key`, kept away from the rater). |
| `rating-sheet/score.js SHEET_DIR [KEY] [--records-root DIR] [--versus-sheet FILE] [--save FILE]` | Judge against person on a filled sheet: agreement and Cohen's kappa per judge over the pass, partial and fail ratings; cannot tell and blanks are counted apart and never paired; only records of the sheet's pack revision. A sheet with reviewed flags is scored only when every item is reviewed; `--status` shows the review state, `--prefill FILE` fills an empty sheet from another rater's. `--records-root` reads a re-scored copy of the runs, `--versus-sheet` adds another rater's sheet as one more judge, and `--save` writes the calibration that `report --judge-calibration` shows and `pack-rescore/panel.js` re-scores (with `sheetDir`, `key`, `recordsRoot`, `recordsFrom` and `remembered`). A rated cell whose reason starts with "remembered" is left out of the kappa and counted. |
| `rating-sheet/cells-blind30-2026-12-01.json` | The owner's blind 30-cell sheet (Fable's ruling 2026-12-01): six main-sheet items, only their picked criteria, nothing prefilled; built by `sheet.js` like the main sheet. |
| `pack-rescore/panel.js check FILE PACK` | The judge panel a pack rejudge may use: three judges of three families, none Claude, on the pinned pack, signed by the owner, drawn from the owner's blind30 calibration. The calibration must be a `rating-sheet/score.js --save` file on pack e1daa0ab7c06 with no prefill; panel.js re-scores its sheet from its records itself and trusts no number in the file: 30 cells, and each judge's kappa 0.4 or more and equal to the panel file's. Order: the panel test result (`panel-test-e1daa0ab7c06/`), then the calibration, then the panel file; every records root lies under `pack-e1daa0ab7c06*/runs` or the panel test's runs. Prints the judges or the problems. |
| `pack-rescore/partial.js DIR IN_REPORT TOTAL UNJUDGED_FILE` | Marks a pack rejudge's partial report PARTIAL: a first line in report.md, a `partial` field in report.json, a line in report.html, and a PARTIAL text and title in each chart. |
| `pack-rescore/quote-rescore.js SRC_ROOT OUT_ROOT [--extra-tasks DIR,DIR]` | Re-scores stored pack verdicts with quote scorer 2 (`judge/pack/ask.js`: the quote may come from the CHANGES section; escaped quote marks and a lone `...` part are ignored), with no model call: copies the runs to `OUT_ROOT/runs`, rewrites the copies only, and writes `quote-rescore.json` (misses and splits per criterion before and after, dimension scores per blind arm label under both scorers). |

## Signed debt batches (`bench/ops/workspace/debt-batch/`)

The batches P1 to P8 the owner signed on 2026-12-01 (P8 dropped), then the plant checks CC and OC (`reports/debt-signoff-pack-2026-12-01.md` in the owner workspace). Each `run-debt-pN.sh` sources `lib.sh`; the caps are fixed in `batches.json`.

| File | What it does |
| --- | --- |
| `debt-batch/batches.json` | The seven signed batches in run order, then CC and OC (each names the batch it waits for in `after`): rows, fixed caps (counted credits and USD), time, host condition and script. |
| `debt-batch/batch.js` | `cap\|prev\|rows\|get\|spent\|table`: The free half of the batch scripts: a batch's cap and the batch before it, the spend under a folder (a paid kiro call counts at least 15), and the plan table of every batch. |
| `debt-batch/lib.sh` | Sourced by every `run-debt-pN.sh`: the waits holding no lock (owner queue, studies R and T, the batch before), the stops (REFUSED file, kiro-cli pin, AWS and kiro login, local changes), the locks held while it runs, one done mark per step, `--plan` and the detach. |
| `debt-batch/ref-runs.js` | `refs\|readprobe`: Free, for P1: judgeable run folders made from a task's reference (fixture plus solution, no agent): the D-141 reference runs and the D-277 read probe. |
