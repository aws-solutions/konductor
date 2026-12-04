#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# D-334: a non-Claude recheck of the current version of the ten LITE tasks the gate blocks as "hand-edited, recheck missing"
# (t1-bug-event-listeners, t1-impl-job-retry, t1-ref-esm-migrate, t2-dr-notify-fanout, t5-qa-checkout-strategy,
# t5-qa-sync-strategy, t6-req-field-inspections, t9-review-checkout-ui, t11-wide-settings-refactor, t12-delegated-worker-fix).
# Four calls (deepseek-3.2, glm-5, qwen3-coder-next, deepseek-3.2), each by a family that is neither the task's author nor its
# editor. --plan (the default) is free: it checks the families, builds every bundle and prompt, and prints the calls and the
# cap. --go is PAID and needs your own cap, in counted credits (15 per call or its real credits, whichever is more); the
# job stops before the call that could pass it. The owner approved 90 on 2026-11-30; a higher --cap is refused.
#   bash run-debt-d334-recheck.sh [--plan]
#   bash run-debt-d334-recheck.sh --go --cap 90 [--call-worst N]
# After the calls, a worker applies the results (free): `node debt-paid/apply-recheck.js REPO jobs.txt D-334 RESULTS --write`
# records each all-pass task in review.recheck at its current version and lists any fail in the scenario's HAND-EDITS.md for
# Fable, without ruling on it. Engine and rules: debt-paid/run.sh. The tasks are read from its own checkout,
# $KONDUCTOR_WS/worktrees/d334-recheck (made at origin/feat/bench-pilot-nk on the first run), so push the task changes first.
# Body: debt-paid/recheck-job.sh.
exec bash "$(dirname "$0")/debt-paid/recheck-job.sh" D-334 90 d334-recheck "$@"
