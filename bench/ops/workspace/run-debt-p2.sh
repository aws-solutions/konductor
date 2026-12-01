#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-debt-p2.sh: paid debt batch P2, the Claude Code check (DEBT D-56, D-124, D-34), signed by the owner on 2026-12-01 with cap USD 5
# (reports/debt-signoff-pack-2026-12-01.md). Owner terminal only; it starts after batch P1 is done.
#
#   bash run-debt-p2.sh --plan         free, writes nothing: the runs, the limits, the cap, what it waits for and every check
#   bash run-debt-p2.sh                PAID (USD): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/P2/run.log
#   bash run-debt-p2.sh --foreground   the same in this terminal
#
# Two Claude Code runs on the cc-vanilla arm, one bench call each, each with a hard limit of USD 2 (--run-budget-usd), and each
# starting only while USD 2 is left under the cap:
#   t13-doc-agents-onboarding   D-56: a scripted-user task, so the second turn resumes the session (claude -p --resume); a worker reads
#                               its result.json factsUnlocked and whether stream-2.jsonl carries the earlier context
#   t11-fresh-session-memory    D-124: the fresh-session task, so session 2 must have a new session id and no carried context, and
#                               costUsd must match the two result lines
# Then, free: the skill listing lines of both runs (D-34) go to /var/tmp/konductor-debt/P2/listing.txt. D-34 closes only on a probe
# skill with a one-word description; these runs show whether this Claude Code version logs the listing at all.
# Needs: user namespaces (--isolate unshare, as the STANDARD Claude Code arms), the pinned claude build (toolbox claude-code
# 2.1.330.1791, sha256 checked before each run, as kiro-cli; a toolbox update stops the batch until the pin moves here), and the
# AWS profile claude uses (CC_AWS_PROFILE, default default).
set -u -o pipefail

BATCH=P2
NEEDS=aws
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
CLAUDE_BIN=${CLAUDE_BIN:-$HOME/.toolbox/tools/claude-code/2.1.330.1791/claude}
CLAUDE_SHA=${CLAUDE_SHA:-f390eaa0814e6a1bff74cbb47acb74cb9c89d30ced809fe0af5af00c7bfe8ebb}
# claude_pinned: the claude file is the pinned build.
claude_pinned() { [ -f "$CLAUDE_BIN" ] && [ -x "$CLAUDE_BIN" ] && [ "$(sha256sum "$CLAUDE_BIN" | cut -d" " -f1)" = "$CLAUDE_SHA" ]; }
CC_MODEL=${CC_MODEL:-us.anthropic.claude-sonnet-5-5}
CC_AWS_PROFILE=${CC_AWS_PROFILE:-$PROFILE}
RUN_LIMIT=2
SEED=${SEED:-20261201}
TASKS="t13-doc-agents-onboarding t11-fresh-session-memory"

extra() { node -p "require('$R/bench/suites/pack.json').extraTasks.map((d) => '$R/bench/' + d).join(',')"; }

# cc_run TASK: one Claude Code run of TASK into $DB/runs/TASK, the cap left as its bench budget.
cc_run() {
  nice -n 10 node "$BENCH_JS" run --suite pack --extra-tasks "$(extra)" --tasks "$1" --arms cc-vanilla --replicates 1 --parallel 1 \
    --repo-root "$R" --hide "$R" --isolate unshare --seed "$SEED" --claude-bin "$CLAUDE_BIN" --model "$CC_MODEL" --effort high \
    --run-budget-usd "$RUN_LIMIT" --aws-profile "$CC_AWS_PROFILE" --budget-usd "$(left_of usd)" --out "$DB/runs/$1"
}

# listing: the skill listing lines of both runs (free), for D-34.
listing() {
  {
    echo "skill listing lines of the P2 runs (D-34), $(date -u +%FT%TZ)"
    grep -rhoE '"skill_listing"[^}]{0,400}|skillListing[^,]{0,200}' "$DB/runs" 2> /dev/null | head -40 || true
  } > "$DB/listing.txt"
}

batch_plan() {
  local t
  for t in $TASKS; do echo "step run-$t: one Claude Code run, arm cc-vanilla, model $CC_MODEL, hard limit USD $RUN_LIMIT"; done
  echo "step listing (free): the skill listing lines of both runs into $DB/listing.txt (D-34)"
  echo "forecast: about USD 1 a run (USD 2 to 3 in all); worst case 2 x USD $RUN_LIMIT = USD $((2 * RUN_LIMIT)) under the cap"
  if claude_pinned; then echo "check: claude pin $CLAUDE_BIN: ok"; elif [ -x "$CLAUDE_BIN" ]; then echo "check: claude pin: NO ($CLAUDE_BIN is not sha256 ${CLAUDE_SHA:0:12}; a paid start would stop)"; else echo "check: no claude binary at $CLAUDE_BIN (a paid start would stop)"; fi
  if unshare_ok; then echo "check: user namespaces (unshare): ok"; else echo "check: user namespaces: NO in this shell (the runs use --isolate unshare; your own terminal may allow it: unshare --user --map-root-user true)"; fi
}

batch_run() {
  local t
  [ -x "$CLAUDE_BIN" ] || stop "no claude binary at '$CLAUDE_BIN' (the pinned toolbox build)"
  claude_pinned || stop "$CLAUDE_BIN is not the pinned claude (sha256 ${CLAUDE_SHA:0:12}); nothing started"
  unshare_ok || stop "the Claude Code runs use --isolate unshare and this shell refuses user namespaces: run from your own terminal or the quiet-host container"
  for t in $TASKS; do
    [ -e "$DB/steps/run-$t.done" ] || { need_left usd "$RUN_LIMIT" "the $t run"; db_quiet; }
    [ -e "$DB/steps/run-$t.done" ] || claude_pinned || stop "$CLAUDE_BIN changed: it is not the pinned claude (sha256 ${CLAUDE_SHA:0:12}); nothing more started"
    db_step "run-$t" cc_run "$t"
  done
  db_step listing listing
}

db_main "$@"
