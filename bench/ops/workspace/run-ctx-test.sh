#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-ctx-test.sh: the context-fix test (reports/context-strategies-test-plan-2026-12-02.md, Fable): konductor arms that add context-fix drafts to
# the frozen pass 9 arm, run against the pass 9 runs of the v5q study. One fixed script: the arms, cells, cap and stop rule come from a manifest
# (CTX_MANIFEST, default bench/packs/konductor/suites/context-fixes.manifest.json; read by ops/prompt-fixes/ctxtest.js). Owner terminal only; cap from the manifest
# (each test has the owner's approved cap, CAP_MAX: context-fixes 1,600, pr427-tdd 700, pr446-handoffs 500, ctx-s4-s6 1,450, ctx-s1-s25 1,050,
# skillpr-433-pilot 66, the full skill PR tests skillpr-433-full 150, skillpr-435 379 and skillpr-436 150 (total 679, owner
# 2026-12-04), pr427-retest 190 (owner 2026-12-04), s1-power at most 3,856, skillpr-433-retest 184, skillpr-435-retest 220, skillpr-436-retest 165 (owner 2026-12-05), ctx-s25b 420 and pr427-final 190, skillpr-433-pair 110, skillpr-435-final 280 and skillpr-436-final 185, pr427-more 380 (owner 2026-12-05), skillpr-433-iam 50 (Fable 2026-12-05), skills-line 500 (owner 2026-12-09); a plan cap
# above it is refused). --cap CREDITS sets the
# cap of a start (at most CAP_MAX; the plan prints it); a plan with capAtStart (s1-power) starts only with it. --optional runs the
# plan's optional arms too (s1-power's S1+S1b). A plan with fitGate (the full skill PR tests) checks it after
# the tests it waits for and before any lock or spend: 'refused: does not fit' with the numbers ends it, nothing spent.
# A selection cell (manifest `selection: SKILL`, the skill PR tests) runs one frozen selection request of SKILL: the free plan writes the set's
# tasks once into $CT/selection-tasks/SKILL (bench.js cap select --write-tasks), and each run gets --extra-tasks that folder, --stop-on first-load
# and --max-tool-calls 4, as cap trigger --mode live runs them; the report scores whether the skill loaded and prices a run.
#
#   bash run-ctx-test.sh [--test NAME] --plan   NAME is a plan file bench/packs/konductor/suites/NAME.manifest.json (default context-fixes); each test has
#                                        its own arms, cells, cap, folder (the manifest's folder) and lock. Free: builds and freezes the arms the first time (their only write), then prints the cells, the cap,
#                                        the hard run limit, the forecast, the worst case, what it waits for and every check
#   bash run-ctx-test.sh                 PAID: detaches (setsid nohup) and logs to $LOG; waits, then runs. --foreground: this terminal
#
# Arms (ctx-s1b: S1 and S1b; ctx-s125: S1, S1b, S2 and S5; S3 runs as the live plan s3-skill-refs below).
# A live plan ("live": true; --test s3-skill-refs) has no pass 9 edit set and reads no stored v5q run: each arm is konductor at its own `base`
# commit (arm-build.sh build_live_arm, bench.js cap variant --base), with the skills of `overlay` taken whole from `overlayRef`; the base arm
# runs in the test, and an A/A repeat arm is the arm judged under a second name (bench/docs/method.md, 3 Noise).
# The other arms: each is the v5q edit set with a konductor draft commit laid over it (build-candidates.js --with v5q --draft REF, which checks that every
# drafted file is the pass 9 arm's before it writes the draft's), built by build_arm as the queue builds the v5q arm (cap variant, verifyInstalled)
# and frozen with the sha256 of its tree. The A/A cell runs the frozen pass 9 arm itself ($V5Q). Vanilla is not run: the v5q runs are the baseline
# while the tasks' files are those of the pass 9 bench commit (checked) and the A/A cell stays within the manifest's drift points of them.
#
# Waits, holding no lock (checking every POLL_S seconds): the owner queue, the study chain, the prompt-fix lock, studies R and T and the restart
# chain's batches P1 to P4, CC, OC and CA (their wait
# locks) must all be free. Only then it takes the queue lock (so no queue starts meanwhile) and the prompt-fix lock $OWN_LOCK and holds them to the
# end; before each run it waits for no other bench run, a free heavy lock and a load under 4. It never writes the frozen v5q folder.
#
# Spend, before each run: the ledger of $RUNS (a run of unknown cost stops it); the run starts only while the credits left cover the largest of
# the hard run limit, the run floor and the largest charge seen; from 60% of the cap on, only while spent plus the forecast of the runs left stays
# within the cap. A cap stop ends the test partial (exit 4) with the report of the runs that finished, labelled PARTIAL.
# Stop rule (ctxtest.js): after stopAfter runs of a cell, the cell stops when its hidden-test mean is more than stopPoints under pass 9's and
# outside the A/A range (the pass 9 runs' range before the A/A cell has runs); the test stops when the A/A cell is more than driftPoints off the
# pass 9 runs (the baseline is stale: rerun vanilla first). It also stops on a wrong kiro-cli sha, an expired login or AWS profile, a changed arm
# tree, R moving off the commit of the first start, a refused reference read (kiro_pinned) or a failed run. Reruns resume.
# A Claude Code plan (harness claude) runs each bench call in the quiet-host container (quiet-host.sh ctx; build its image first), so the agent cannot reach
# this host's HOME or Claude Code auth helper (D-413). --cc-host-sandbox runs the call in the host sandbox instead and prints a risk line.
# Test overrides (each needs a test OWN_LOCK): R, CT, S4, QDIR, QUEUE_LOCK, REST_LOCK, RR, RT, DBROOT, DEBT_PAID_STATE, BENCH_JS, KBIN, KBIN_PIN, CC_BIN, CC_PIN, QH_AWS, QH_SCRIPT, QH_DOCKER, KEYS_BASE, POLL_S, QWAIT_MAX, WAIT_MAX,
# WAIT_STEP, HEAVY_LOCK, CACHE, CTX_MANIFEST, REFS_REFUSED_FILE, HOST_CHECK=0, GIT_CHECK=0.
set -u -o pipefail

REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in R CT S4 QDIR QUEUE_LOCK REST_LOCK RR RT DBROOT DEBT_PAID_STATE BENCH_JS KBIN KBIN_PIN CC_BIN CC_PIN QH_AWS QH_SCRIPT QH_DOCKER KEYS_BASE POLL_S QWAIT_MAX WAIT_MAX WAIT_STEP HEAVY_LOCK CACHE CTX_MANIFEST REFS_REFUSED_FILE; do
    [ "$v" = REFS_REFUSED_FILE ] && [ "${!v:-}" = /var/tmp/konductor-refs-split/REFUSED ] && continue
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock; unset $v and start again" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 (a test override) without a test OWN_LOCK" >&2; exit 2; fi
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
# The arguments: [--test NAME] and then --plan, --foreground or nothing.
TEST=context-fixes
TEST_SET=0
MODE=paid
CAP_FLAG=
OPTIONAL=0
CC_AUTH=${QH_CC_AUTH:-enterprise}
CC_HOST_SANDBOX=0
ctx_usage() { echo "usage: bash $0 [--test NAME] [--cap CREDITS] [--optional] [--cc-auth enterprise|bedrock-role] [--cc-host-sandbox] [--plan | --foreground]  (without --cap the cap is the plan file's; a plan with capAtStart needs --cap; --optional adds the plan's optional arms; --cc-auth only matters for a Claude Code plan: enterprise (default) uses this host's Claude Code auth helper, bedrock-role mints keys from QH_BEDROCK_ROLE; a Claude Code plan runs each bench call in the quiet-host container, --cc-host-sandbox runs it in the host sandbox instead, which can reach the auth helper: D-413)"; exit 64; }
while [ $# -gt 0 ]; do
  case "$1" in
    --test) [ $# -ge 2 ] || ctx_usage; TEST=$2; TEST_SET=1; shift 2 ;;
    --cap) [ $# -ge 2 ] || ctx_usage; CAP_FLAG=$2; shift 2; case "$CAP_FLAG" in '' | *[!0-9.]* | *.*.*) ctx_usage ;; esac ;;
    --optional) OPTIONAL=1; shift ;;
    --cc-auth) [ $# -ge 2 ] || ctx_usage; CC_AUTH=$2; shift 2 ;;
    --cc-host-sandbox) CC_HOST_SANDBOX=1; shift ;;
    --plan) MODE=plan; shift ;;
    --foreground) MODE='fg'; shift ;;
    *) ctx_usage ;;
  esac
done
case "$TEST" in *[!a-z0-9-]* | '') ctx_usage ;; esac
case "$CC_AUTH" in enterprise | bedrock-role) ;; *) ctx_usage ;; esac
. "$HERE/../lib.sh"
. "$HERE/refs-study-lib.sh"
. "$HERE/../arm-build.sh"
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
# CTX_PLAN: the plan file ctxtest.js reads. The script sets it itself (the named test's; without --test, CTX_MANIFEST in tests or context-fixes), so a value
# inherited by a detached child is overwritten, never trusted.
CTX_PLAN=$R/bench/packs/konductor/suites/$TEST.manifest.json
[ "$TEST_SET" = 1 ] || CTX_PLAN=${CTX_MANIFEST:-$CTX_PLAN}
[ -s "$CTX_PLAN" ] || { echo "no plan file $CTX_PLAN for test $TEST"; exit 64; }
export CTX_PLAN
CT=${CT:-$(node -p "require('$CTX_PLAN').folder || '/var/tmp/konductor-ctx-test'")}
S4=${S4:-/var/tmp/konductor-prompt-fix-v4}
V5Q=$S4/followup/v5q
QDIR=${QDIR:-/var/tmp/konductor-owner-queue}
QUEUE_LOCK=${QUEUE_LOCK:-/var/tmp/konductor-owner-queue.lock}
REST_LOCK=${REST_LOCK:-$S4/rest.lock}
RR=${RR:-/var/tmp/konductor-refs-split}
RT=${RT:-/var/tmp/konductor-refs-tail}
# The restart chain's batches and plant jobs (run-restart-all.sh) run before this test; each holds DBROOT/NAME/wait.lock while it waits or runs.
DBROOT=${DBROOT:-/var/tmp/konductor-debt}
# The debt-paid jobs' results (debt-paid/run.sh STATE): a plan's needsRecheck gate reads its job there (s1-power: D-378).
DEBT_PAID_STATE=${DEBT_PAID_STATE:-${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}/reports/debt-paid}
CHAIN_BATCHES='P1 P2 P3 P4 CC OC CA'
OWN_LOCK=${OWN_LOCK:-$REAL_LOCK}
HEAVY_LOCK=${HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
KBIN=${KBIN:-$KIRO_PIN_BIN}
KBIN_PIN=${KBIN_PIN:-$KIRO_PIN_SHA}
# A plan with "harness": "claude" runs Claude Code on Bedrock (cc- arms, the numbers of the plan are USD) instead of the pinned kiro-cli:
# the pinned claude binary, and a Bedrock gateway per run (bedrock-gateway.sh): the agent holds no AWS key, only the gateway's address and token. The gateway's keys:
# --cc-auth enterprise (default) takes them from this host's Claude Code auth helper (settings awsCredentialExport), --cc-auth bedrock-role
# mints them from QH_BEDROCK_ROLE.
HARNESS=$(node -p "require('$CTX_PLAN').harness || 'kiro'")
case "$HARNESS" in kiro) UW=credits ;; claude) UW=USD ;; *) echo "plan $CTX_PLAN: unknown harness $HARNESS" >&2; exit 64 ;; esac
# The pinned claude (version and sha256) is read from the quiet-host Dockerfile, the one place that holds it.
QH_DOCKERFILE=$HERE/../quiet-host/Dockerfile
CC_BIN=${CC_BIN:-$HOME/.toolbox/tools/claude-code/$(sed -n 's/^ARG CLAUDE_VERSION=//p' "$QH_DOCKERFILE")/claude}
CC_PIN=${CC_PIN:-$(sed -n 's/^ARG CLAUDE_SHA256=//p' "$QH_DOCKERFILE")}
AWS=${QH_AWS:-aws}
# A Claude Code plan runs each bench call inside the quiet-host container (quiet-host.sh ctx): no host HOME, no auth helper, no key in the agent's reach
# (D-413). Its mounts sit outside /tmp, /var/tmp and the homes (SR-12), so the call's paths are translated (ctx_in). --cc-host-sandbox keeps the host sandbox.
CC_IN_CONTAINER=0; [ "$HARNESS" = claude ] && [ "$CC_HOST_SANDBOX" = 0 ] && CC_IN_CONTAINER=1
QH=${QH_SCRIPT:-$HERE/../quiet-host/quiet-host.sh}
R_IN=/work/konductor-r; CT_IN=/work/ctx-test; CACHE_IN=/work/cache; CC_IN=""
[ "$CC_IN_CONTAINER" = 0 ] || CC_IN=$(bash "$QH" claude-path)
PIN_SHA=$KBIN_PIN; [ "$HARNESS" = claude ] && PIN_SHA=$CC_PIN
. "$HERE/../bedrock-gateway.sh"
CACHE=${CACHE:-/tmp/b-cache}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
WAIT_MAX=${WAIT_MAX:-3600}; WAIT_STEP=${WAIT_STEP:-60}
PROFILE=${AWS_PROFILE_NAME:-default}
# The v5q study's seed, so the arm is the only difference from its runs.
SEED=20261127
KSHA=c042c7ba7520a3332f1151e3f9733f7033557e65
# The owner's approved cap of each test (2026-12-02); a plan file's cap above it is refused, and a test not listed here cannot start.
case "$TEST" in
  context-fixes) CAP_MAX=1600 ;;
  pr427-tdd) CAP_MAX=700 ;;
  pr446-handoffs) CAP_MAX=500 ;;
  ctx-s4-s6) CAP_MAX=1450 ;;
  ctx-s1-s25) CAP_MAX=1050 ;;
  skillpr-433-pilot) CAP_MAX=66 ;;
  # The full skill PR tests (owner 2026-12-04, total 679 = 150 + 379 + 150): each starts only when its fit gate fits.
  skillpr-433-full) CAP_MAX=150 ;;
  skillpr-435) CAP_MAX=379 ;;
  skillpr-436) CAP_MAX=150 ;;
  # The #427 retest after its edit (owner 2026-12-04): t8 only, 4 runs per arm.
  pr427-retest) CAP_MAX=190 ;;
  # The S1/S1b powered test (owner 2026-12-04): the ceiling is its 3-arm forecast with the 1.2 factor; its plan has capAtStart, so a
  # start needs --cap CREDITS (the cap the owner approves, at most this), and nobody edits this line to set it.
  s1-power) CAP_MAX=3856 ;;
  # The #433 selection retest on the trigger-docs fixture (owner 2026-12-05): capAtStart, so a start needs --cap 184 or less.
  skillpr-433-retest) CAP_MAX=184 ;;
  # The #435 and #436 doc-ready retests (owner 2026-12-05): capAtStart, so a start needs --cap 220 / --cap 165 or less.
  skillpr-435-retest) CAP_MAX=220 ;;
  skillpr-436-retest) CAP_MAX=165 ;;
  # The tests of the final PR text (Fable 2026-12-05): #545 with #546 on t12 (ctx-s25b), #427 on t8 (pr427-final); capAtStart.
  ctx-s25b) CAP_MAX=420 ;;
  pr427-final) CAP_MAX=190 ;;
  # 7 more runs an arm of pr427-final, read with its 3 + 3 (owner 2026-12-05); capAtStart.
  pr427-more) CAP_MAX=380 ;;
  # The tests of the final text of skill PRs #433, #435 and #436 (Fable 2026-12-05), in that order; capAtStart.
  skillpr-433-pair) CAP_MAX=110 ;;
  skillpr-435-final) CAP_MAX=280 ;;
  skillpr-436-final) CAP_MAX=185 ;;
  # #433 retest on its 4 plain IAM requests (Fable 2026-12-05, after skillpr-433-pair); capAtStart.
  skillpr-433-iam) CAP_MAX=50 ;;
  # S3 (skill text moved to references/) against main, a live plan: 5 tasks, A, B and B's repeat (owner approval pending; cap 1,675).
  s3-skill-refs) CAP_MAX=1675 ;;
  # Its Claude Code pilot (harness claude: USD): 6 runs priced by guess, cap USD 22 (owner approval pending).
  s3-skill-refs-cc) CAP_MAX=22 ;;
  # S3's read cue on one task whose fact lives only in references/pr-workflow.md (D-424): 9 runs, capAtStart (owner approval pending).
  s3-read-cue) CAP_MAX=80 ;;
  # The Skills line as a required first step (run-sheet row 50): 22 clean-study konductor runs rerun on a live draft arm, capAtStart (owner 2026-12-09 about 14:35 UTC).
  skills-line) CAP_MAX=500 ;;
  # Row 51 (owner 12-09): the selection-only confirm of the 8 skill description fixes, first-load stop; capAtStart, fit gate 580.
  skill-desc-confirm) CAP_MAX=580 ;;
  *) CAP_MAX=0 ;;
esac
D314_FIX=0edff505f
D315_FIX=52602f523
H=$R/bench/ops/prompt-fixes/ctxtest.js
STUDY=$R/bench/ops/prompt-fixes/study.js
RUNS=$CT/runs
LOG=$CT/ctx-test.log
REFS_REFUSED_FILE=${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}
# The paid queue this test waits for (lib.sh queue_wait): studies R and T, the chain batches, and the tests its plan runs after.
QW_RR=$RR; QW_RT=$RT; TEST_DIRS=$(node "$H" after)

limit() { node "$H" limits | cut -d' ' -f"$1"; }
# The cap of this start: --cap N when given (the owner's approval on the start line), else the plan file's.
ctx_cap_of() { if [ -n "$CAP_FLAG" ]; then echo "$CAP_FLAG"; else limit 1; fi; }
CAP_AT_START=$(node -p "require('$CTX_PLAN').capAtStart === true ? 1 : 0")
# A cap above the approved ceiling, or a capAtStart plan started without --cap, is a usage error: nothing starts, nothing is spent.
if [ -n "$CAP_FLAG" ] && ! node -e "process.exit($CAP_FLAG > 0 && $CAP_FLAG <= $CAP_MAX ? 0 : 1)"; then echo "--cap $CAP_FLAG is above the approved $CAP_MAX credits (or not above 0): a cap is never raised here"; exit 64; fi
if [ "$CAP_AT_START" = 1 ] && [ -z "$CAP_FLAG" ] && [ "$MODE" != plan ]; then echo "a start of this test needs --cap CREDITS (at most $CAP_MAX): the cap the owner approves"; exit 64; fi
# --optional: ctxtest.js reads the plan's optional arms' cells too (CTX_OPTIONAL); without it they are left out of every count.
CTX_OPTIONAL=$OPTIONAL; export CTX_OPTIONAL
aws_fine() { [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; }

# cap_why: empty when the manifest's cap is at most the approved CAP_MAX.
cap_why() { node -e "process.exit($(ctx_cap_of) <= $CAP_MAX ? 0 : 1)" || echo "the manifest's cap $(ctx_cap_of) is above the approved $CAP_MAX credits: a cap is never raised here"; }

# ctx_build_arms: builds and freezes each manifest arm that is not frozen yet (free); a frozen arm is never rebuilt.
ctx_build_arms() {
  local name with draft base oref skills ksha
  while read -r name with draft base oref skills; do
    [ -s "$CT/arms/$name/plan.json" ] && continue
    # A plan made before its PR head is known (pr427-retest) carries an empty draft until it is set.
    [ "$draft" != - ] || stop "arm $name has no draft commit yet: set its draft in the plan file"
    git -C "$R" cat-file -e "$draft^{commit}" 2> /dev/null || stop "the draft commit $draft of arm $name is not in $R's repository"
    ksha=$KSHA
    if [ "$base" != - ]; then
      # A live arm: konductor at its own base commit, its skills overlaid from another commit (the plan's "live": true).
      git -C "$R" cat-file -e "$base^{commit}" 2> /dev/null || stop "the base commit $base of arm $name is not in $R's repository"
      if [ "$HARNESS" = claude ]; then build_cc_arm "$R" "$CT/arms/$name/build" "$name" "$base" "$oref" "$skills"
      else build_live_arm "$R" "$CT/arms/$name/build" "$name" "$base" "$oref" "$skills"; fi
      ksha=$base
    else
      [ "$HARNESS" = kiro ] || stop "arm $name: a Claude Code plan takes live arms only (base, overlayRef, overlay)"
      build_arm "$R" "$CT/arms/$name/build" "$name" "$with" "$draft"
    fi
    node "$H" freeze "$CT/arms" "$name" "$BUILT_ARM" "$BUILT_HASH" "$(git -C "$R" rev-parse HEAD)" "$ksha" "$draft" > /dev/null || stop "cannot freeze arm $name"
    say "arm $name built and frozen: variantHash ${BUILT_HASH:0:12}, verifyInstalled ok"
  done < <(node "$H" arms)
}

# ctx_selection_tasks: writes each selection skill's frozen requests as bench tasks into $CT/selection-tasks/SKILL (free; a written
# folder is kept, so every run reads the same files), then stops when a selection cell's task is not there.
ctx_selection_tasks() {
  local s task why
  local -a extra
  while read -r s; do
    [ -d "$CT/selection-tasks/$s" ] && continue
    rm -rf "$CT/selection-tasks/$s.part"
    # A plan's own request set and fixture for the skill (selectionSets, the #433 pair test); none for the frozen set.
    mapfile -t extra < <(node "$H" selection-args "$s" "$R")
    node "$BENCH_JS" cap select --skill "$s" --write-tasks "$CT/selection-tasks/$s.part" --repo-root "$R" "${extra[@]}" > /dev/null || stop "cannot write the selection tasks of $s"
    mv "$CT/selection-tasks/$s.part" "$CT/selection-tasks/$s"
  done < <(node "$H" selection-skills)
  while read -r task s; do
    [ -s "$CT/selection-tasks/$s/$task.json" ] || stop "no selection task $task in $CT/selection-tasks/$s"
  done < <(node "$H" selection-cells)
  return 0
}

# ctx_checks: every condition a paid run needs that does not change run to run; stops with the first failure.
ctx_checks() {
  local why
  why=$(cap_why); [ -z "$why" ] || stop "$why"
  # In the container the pin is checked there, against the image's own claude (quiet-host.sh ctx), not against a host binary.
  if [ "$HARNESS" = claude ]; then [ "$CC_IN_CONTAINER" = 1 ] || claude_pinned "$CC_BIN" "$CC_PIN"; else kiro_pinned "$KBIN" "$KBIN_PIN"; fi
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  why=$(node "$H" check "$CT" "$V5Q") || stop "$why"
  [ "$GIT_CHECK" = 0 ] || why=$(node "$H" baseline "$R") || stop "$why"
  [ "$GIT_CHECK" = 0 ] || [ ! -s "$CT/bench-sha" ] || [ "$(git -C "$R" rev-parse HEAD)" = "$(cat "$CT/bench-sha")" ] || stop "$R moved off $(cut -c1-9 "$CT/bench-sha"), the commit of the first start; check it out again"
}

# ctx_spent_of: "<spent> <unknown>" of the runs: credits (kiro-cli), or USD (a Claude Code plan: ledger lines in unit usd; claude's own
# --run-budget-usd caps a run, so no largest-charge rule applies there).
ctx_spent_of() { if [ "$HARNESS" = claude ]; then echo "$(node "$STUDY" usd-spent "$RUNS") 0"; else node "$STUDY" spent "$RUNS"; fi; }
largest_of() { if [ "$HARNESS" = claude ]; then echo 0; else node "$STUDY" largest "$RUNS"; fi; }

# ctx_gateway_start LEFT_USD: the Bedrock gateway of the next Claude Code run (bedrock-gateway.sh). The agent gets its address and token and
# no AWS key; the keys live in the gateway only, which counts spend at the pinned price and refuses every request past LEFT_USD. The gateway
# and its fifo go with the run (ctx_gateway_stop) or, on any exit, with the script (the trap). Stops without QH_BEDROCK_ROLE (bedrock-role)
# or when the first keys do not come.
ctx_gateway_start() {
  [ "$CC_AUTH" = enterprise ] || [ -n "${QH_BEDROCK_ROLE:-}" ] || stop "--cc-auth bedrock-role needs QH_BEDROCK_ROLE: the ARN of a role your profile may assume (the keys are narrowed to Bedrock InvokeModel, one hour); nothing started"
  if [ -z "${KEYS_DIR:-}" ]; then
    KEYS_DIR=$(mktemp -d "${KEYS_BASE:-/dev/shm}/ctx-keys.XXXXXX" 2> /dev/null || mktemp -d "${TMPDIR:-/tmp}/ctx-keys.XXXXXX")
    chmod 700 "$KEYS_DIR"
    trap 'gateway_stop; rm -rf -- "$KEYS_DIR"' EXIT
  fi
  gateway_feed_cmd "$CC_AUTH" "${QH_BEDROCK_ROLE:-}" "${QH_AWS_PROFILE:-}" || stop "bad --cc-auth; nothing started"
  GW_SPEND_FILE=$KEYS_DIR/spend.json
  say "gateway: cap USD $1 (what is left of the test's; the gateway refuses every request past it), 127.0.0.1 only, the agent gets no AWS key"
  gateway_start "$KEYS_DIR" "$1" || stop "the Bedrock gateway did not get keys (the key helper failed or gave no temporary key set: ${QH_CC_AUTH_CMD:-claude default-credential-export}); nothing started"
}
# ctx_gateway_stop: ends the gateway; says what it counted. Its fifo and files go with $KEYS_DIR at the end of the script.
ctx_gateway_stop() {
  say "gateway spend (counted from the replies' usage at the pinned price): USD $(gateway_spent_usd "$KEYS_DIR/spend.json")"
  gateway_stop
  rm -f -- "$KEYS_DIR/keys" "$KEYS_DIR/info" "$KEYS_DIR/spend.json"
}

# ctx_in TEXT: TEXT with this host's paths (R, CT, CACHE, the claude binary) as the quiet-host container sees them.
ctx_in() {
  local s=$1
  s=${s//"$CC_BIN"/$CC_IN}; s=${s//"$CT"/$CT_IN}; s=${s//"$R"/$R_IN}; s=${s//"$CACHE"/$CACHE_IN}
  printf '%s' "$s"
}

# ctx_container_run LEFT_USD LOG BENCH_ARG...: the bench call in a throwaway quiet-host container (quiet-host.sh ctx): R read-only (and the git folder its
# worktree points to, read-only), CT and the cache read-write, nothing else of this host; the gateway runs beside the call and gets the keys by stdin.
# The call's output goes to LOG; its exit status is returned.
ctx_container_run() {
  local left=$1 log=$2 gitdir a; shift 2
  local -a in=() mounts=(--mount "$R:$R_IN:ro" --mount "$CT:$CT_IN" --mount "$CACHE:$CACHE_IN")
  mkdir -p "$CACHE"
  gitdir=$(git -C "$R" rev-parse --path-format=absolute --git-common-dir 2> /dev/null) || gitdir=""
  case "$gitdir/" in "$R"/* | /) gitdir="" ;; esac
  [ -z "$gitdir" ] || [ ! -d "$gitdir" ] || mounts+=(--mount "$gitdir:$gitdir:ro")
  for a in "$@"; do in+=("$(ctx_in "$a")"); done
  bash "$QH" ctx --budget-usd "$left" --cc-auth "$CC_AUTH" --gateway-lib "$R_IN/bench/runner/lib/bedrock-gateway" "${mounts[@]}" -- node "$R_IN/bench/runner/bench.js" "${in[@]}" >> "$log" 2>&1
}

# ctx_run TASK ARM REP: one paid run into $RUNS/TASK/ARM/rREP after the checks and the spend check.
ctx_run() {
  local task=$1 arm=$2 rep=$3 U here unknown left need lim floor cap tmo spec rc=0 why sel ef
  local -a A=()
  U=$RUNS/$task/$arm/r$rep
  [ -e "$U.done" ] && return 0
  [ -e "$CT/stopped/$task.$arm" ] && return 0
  ctx_checks
  [ "$HOST_CHECK" = 0 ] || [ "$HARNESS" = claude ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  cap=$(ctx_cap_of); lim=$(limit 2); floor=$(limit 3)
  read -r here unknown < <(ctx_spent_of)
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $RUNS before going on"
  left=$(calc "$cap - $here")
  if ! node -e "process.exit($here >= 0.6 * $cap && $here + $(node "$H" remaining "$RUNS") > $cap ? 1 : 0)"; then
    cap_stop "60% stop: $here $UW spent of $cap and the runs left may cost $(node "$H" remaining "$RUNS") more, which passes the cap; nothing more started"
    return "$CAP_PARTIAL_EXIT"
  fi
  # A run can be charged past its limit (engine v3 meters at turn ends), so the next one needs the largest of the limit, the floor and the
  # largest charge seen in this test (D-347).
  need=$(node -p "Math.max($lim, $floor, $(largest_of))")
  if ! node -e "process.exit($left >= $need ? 0 : 1)"; then
    cap_stop "cap: $here $UW spent of $cap; $left$([ "$HARNESS" = claude ] && echo " USD") left is under the $need a run may cost, so $task $arm r$rep does not start"
    return "$CAP_PARTIAL_EXIT"
  fi
  wait_quiet
  spec=$(node "$H" spec "$CT" "$V5Q" "$arm") || stop "no arm spec for $arm"
  if [ "$HARNESS" = claude ]; then
    A=(run --arms "$spec" --suite pack --tasks "$task" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R"
      --isolate unshare --seed "$SEED" --effort high --claude-bin "$CC_BIN" --cache "$CACHE" --budget-usd "$left" --run-budget-usd "$lim" --out "$U")
  else
    A=(run --arms "$spec" --suite pack --tasks "$task" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R"
      --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN" --cache "$CACHE"
      --budget-credits "$left" --run-credit-limit "$lim" --run-credit-limit-mode hard --out "$U")
  fi
  tmo=$(node "$H" timeout "$task"); [ "$tmo" = - ] || A+=(--timeout-sec "$tmo")
  sel=$(node "$H" selection "$task")
  [ "$sel" = - ] || A+=(--extra-tasks "$CT/selection-tasks/$sel" --stop-on first-load --max-tool-calls 4)
  # A plan with stopAtFirstLoad (row 51) stops a plain task's run the same way: only its first skill load is read.
  st=$(node "$H" stop-args); [ "$st" = - ] || [ "$sel" != - ] || A+=(--stop-on first-load --max-tool-calls 4)
  # A plan whose task is outside the pack suite (extraTasks, D-424: bench/packs/konductor/refs) names its folders for the run.
  xt=$(node "$H" extra-tasks "$R"); [ "$xt" = - ] || [ "$sel" != - ] || A+=(--extra-tasks "$xt")
  # A plan with earlyStopFloor: an early stop is charged at least that floor or the largest finished run (a lower bound for short runs).
  ef=$(node "$H" early-floor "$RUNS"); [ "$ef" = - ] || A+=(--censored-floor "$ef")
  # A run folder without .done is one a stop left (a failed run stops the test), so the rerun redoes an errored cell too (D-400).
  [ -f "$U/run-config.json" ] && A+=(--resume --resume-errors)
  mkdir -p "$(dirname "$U")"
  say "$task $arm r$rep: start (spent $here of $cap $UW, hard run limit $lim)"
  if [ "$CC_IN_CONTAINER" = 1 ]; then
    ctx_container_run "$left" "$U.log" "${A[@]}" || rc=$?
  elif [ "$HARNESS" = claude ]; then
    # The bench call gets the gateway's address and token, never a key; the gateway stops with the call (its cap is what is left of the test's).
    ctx_gateway_start "$left"
    # TMPDIR must be outside HOME: Claude Code would load $HOME/.claude/skills as project skills (the runner refuses a scratch under HOME).
    mkdir -p "$CT/tmp"
    ( export TMPDIR=$CT/tmp BENCH_GATEWAY_URL=$GW_URL BENCH_GATEWAY_TOKEN=$GW_TOKEN; unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE AWS_CONFIG_FILE AWS_SHARED_CREDENTIALS_FILE AWS_BEARER_TOKEN_BEDROCK; exec nice -n 10 node "$BENCH_JS" "${A[@]}" >> "$U.log" 2>&1 ) || rc=$?
    ctx_gateway_stop
  else
    nice -n 10 node "$BENCH_JS" "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  fi
  say "$task $arm r$rep: exit $rc, spent $(ctx_spent_of | cut -d' ' -f1)"
  case "$rc" in
    0) touch "$U.done" ;;
    3) stop "bench credit guard stopped $task $arm r$rep (exit 3)" ;;
    6) stop "login failures (exit 6): $([ "$HARNESS" = claude ] && echo "the Bedrock keys were refused; check the role" || echo "run '$KBIN login'"), then this script again" ;;
    *) stop "bench exit $rc on $task $arm r$rep (see $U.log); rerun to resume" ;;
  esac
  why=$(node "$H" drift "$RUNS" "$V5Q") || { write_report; stop "$why"; }
  # The plan's futility look (s1-power): one look once both cells have their runs; a stop ends the test with its report.
  why=$(node "$H" futility "$RUNS") || { write_report; stop "$why"; }
  if ! why=$(node "$H" stop "$RUNS" "$V5Q" "$task" "$arm"); then
    mkdir -p "$CT/stopped"; echo "$why" > "$CT/stopped/$task.$arm"; say "cell stopped by the rule: $why"
  fi
  return 0
}

# write_report: the report of the runs that finished, with the cells the stop rule ended.
write_report() {
  mkdir -p "$CT/report"
  node "$H" report "$RUNS" "$V5Q" "$R" > "$CT/report/report.md" || stop "the report failed"
  if [ -d "$CT/stopped" ]; then { echo; echo "## Cells the stop rule ended"; echo; cat "$CT"/stopped/*; } >> "$CT/report/report.md"; fi
}

# ctx_take_locks: waits for the queue and the tests this one runs after (lib.sh queue_wait), checks the fit gate (a plan with fitGate:
# the full skill PR tests; 'refused: does not fit' ends it, nothing spent), then takes the queue lock and the prompt-fix lock. A lock
# check of another waiting job holds a lock for an instant, and a job may start between the wait and the take; on either it lets go of
# what it took and waits again instead of stopping (the 2026-12-04 21:28 restart: four tests started at once and the first one stopped).
ctx_take_locks() {
  local why rn=0 rc
  while :; do
    queue_wait
    # The recheck gate (a plan with needsRecheck: s1-power waits for D-378): a wait polls like queue_wait, a fail refuses.
    why=$(node "$H" recheck-gate "$DEBT_PAID_STATE"); rc=$?
    if [ "$rc" = 3 ]; then
      { [ "$rn" = 0 ] || [ $((rn % 12)) = 0 ]; } && say "recheck gate: $why; checking every ${POLL_S}s"
      rn=$((rn + 1))
      [ "$QWAIT_MAX" = 0 ] || [ "$rn" -le "$QWAIT_MAX" ] || stop "still waiting after $QWAIT_MAX checks (${why#wait: }); nothing started"
      sleep "$POLL_S"; continue
    fi
    [ "$rc" = 0 ] || { say "recheck gate: $why"; exit 1; }
    [ "$why" = "no recheck gate" ] || say "recheck gate: $why"
    why=$(node "$H" fit-gate) || { say "$why"; exit 1; }
    [ "$why" = "no fit gate" ] || say "fit gate: $why"
    exec 6> "$QUEUE_LOCK"
    if flock -w 10 6; then
      exec 9> "$OWN_LOCK"
      flock -w 10 9 && return 0
    fi
    exec 6>&- 9>&-
    say "the owner queue or another prompt-fix step took its lock after the wait; waiting again"
  done
}

# ctx_where_line: where a Claude Code plan's agent runs, and the risk when it is the host sandbox (D-413).
ctx_where_line() {
  if [ "$CC_IN_CONTAINER" = 1 ]; then echo "the agent runs in the quiet-host container (image konductor-quiet-host:1, build it first): no host HOME, no auth helper, the gateway beside it"
  else echo "RISK: --cc-host-sandbox runs the agent in the host sandbox, which hides ~/.claude and ~/.aws but leaves the Claude Code auth helper runnable: an agent that runs it may get the owner's role (D-413; check with bench/ops/check-helper-reach.js)"; fi
}

run_test() {
  local task arm rep line why
  mkdir -p "$CT"
  [ "$HARNESS" != claude ] || say "$(ctx_where_line)"
  # -w: a waiter behind this test checks this lock by taking it for an instant (lib.sh held_lock).
  exec 7> "$CT/wait.lock"; flock -w 10 7 || stop "another run-ctx-test.sh is waiting or running ($CT/wait.lock)"
  ctx_checks
  [ "$HARNESS $CC_AUTH" = "claude enterprise" ] || aws_fine || stop "AWS profile $PROFILE is missing or expired: run mwinit, then this script again (it resumes)"
  ctx_take_locks
  ctx_checks
  ctx_selection_tasks
  [ -s "$CT/bench-sha" ] || git -C "$R" rev-parse HEAD > "$CT/bench-sha"
  say "context-fix test: start (R $(git -C "$R" rev-parse --short HEAD 2> /dev/null), cap $(ctx_cap_of) $UW, hard run limit $(limit 2) a run)"
  while read -r task arm rep; do ctx_run "$task" "$arm" "$rep" || break; done < <(node "$H" cells)
  say "context-fix test: runs done, $(ctx_spent_of | cut -d' ' -f1) $UW of $(ctx_cap_of)"
  write_report
  say "report: $CT/report/report.md"
  [ -z "$CAP_STOP" ] && return 0
  line="the context-fix test stopped at its cap: $(done_count "$RUNS") of $(node "$H" cells | wc -l) runs done, spent $(ctx_spent_of | cut -d' ' -f1) of $(ctx_cap_of) $UW; not run: $(node "$H" cells | cells_left "$RUNS")"
  { echo "> PARTIAL: $line"; echo; cat "$CT/report/report.md"; } > "$CT/report/report.md.part" && mv "$CT/report/report.md.part" "$CT/report/report.md"
  partial_end "$line"
}

# ctx_cc_prepare: a Claude Code plan's free trial: bench run --prepare-only builds each frozen cc- arm and trial-installs it for Claude Code
# (no agent started, no keys, no run folder), so a missing references/ file or a failed install shows in --plan, not in a paid run.
ctx_cc_prepare() {
  local name specs=
  [ "$HARNESS" = claude ] || return 0
  while read -r name _; do specs=${specs:+$specs,}$(node "$H" spec "$CT" "$V5Q" "$name"); done < <(node "$H" arms)
  mkdir -p "$CT/tmp"
  TMPDIR=$CT/tmp nice -n 10 node "$BENCH_JS" run --prepare-only --arms "$specs" --suite pack --tasks "$(node "$H" cells | head -1 | cut -d' ' -f1)" --repo-root "$R" --hide "$R" \
    --isolate unshare --effort high --claude-bin "$CC_BIN" --cache "$CACHE" --out "$CT/prepare-only" 2>&1 | tail -6 || stop "bench --prepare-only failed on the Claude Code arms"
}

ctx_plan() {
  local why b name
  echo "test $TEST (plan $CTX_PLAN, folder $CT; free plan: builds and freezes the arms the first time, no model call)"
  why=$(cap_why); [ -z "$why" ] || echo "check: $why (a start would stop)"
  ctx_build_arms
  while read -r name _; do
    echo "arm $name: $(node -e "const p = require('$CT/arms/$name/plan.json'); console.log('variant hash ' + p.variantHash + ', tree hash ' + p.treeHash + ', draft ' + p.draft.slice(0, 9) + ', built at bench ' + p.benchSha.slice(0, 9))")"
  done < <(node "$H" arms)
  ctx_cc_prepare
  ctx_selection_tasks
  while read -r name; do echo "selection tasks: $name in $CT/selection-tasks/$name ($(find "$CT/selection-tasks/$name" -maxdepth 1 -name '*.json' | wc -l) requests of its frozen set; each run stops at its first skill load, at most 4 tool calls)"; done < <(node "$H" selection-skills)
  if [ "$(node -p "!!require('$CTX_PLAN').live")" = true ]; then echo "live plan: base arm $(node -p "require('$CTX_PLAN').base.arm") runs here; no stored v5q run is read"
  else echo "arm konductor-adaptive-v5q (A/A): the frozen pass 9 arm, variant hash $(node -p "require('$V5Q/plan.json').variantHash.slice(0, 12)" 2> /dev/null || echo 'missing')"; fi
  echo "order: $(node "$H" order)"
  echo "cells (task arm runs):"
  node "$H" cells | awk '{n[$1" "$2]++; if (!s[$1" "$2]++) o[++k]=$1" "$2} END {for (i=1;i<=k;i++) print "  " o[i] " x" n[o[i]]}'
  [ "$HARNESS" = claude ] && echo "$(ctx_where_line)"
  [ "$HARNESS" = claude ] && echo "harness claude: Claude Code on Bedrock, cc- arms, numbers in USD; pinned claude $CC_BIN (sha256 ${CC_PIN:0:12}); cc-auth: $CC_AUTH ($([ "$CC_AUTH" = enterprise ] && echo "keys from the Claude Code auth helper, read again when under 45 minutes are left" || echo "keys minted per run from QH_BEDROCK_ROLE, one hour, InvokeModel only"))"
  echo "runs: $(node "$H" cells | wc -l), one bench call each, parallel 1; $([ "$HARNESS" = claude ] && echo "claude-code $CC_BIN" || echo "pinned kiro-cli $KBIN") (sha256 ${PIN_SHA:0:12}); model claude-sonnet-5.5, effort high, seed $SEED; t6 --timeout-sec $(node "$H" timeout t6-req-data-export)"
  echo "forecast at the v5q means: $(node "$H" forecast)"
  if [ -n "$CAP_FLAG" ]; then echo "cap: $CAP_FLAG $UW (--cap; at most $CAP_MAX)"; elif [ "$CAP_AT_START" = 1 ]; then echo "cap: a start needs --cap CREDITS, at most $CAP_MAX (the cap the owner approves)"; fi
  [ "$CAP_AT_START" = 1 ] && [ -z "$CAP_FLAG" ] || echo "cap: $(ctx_cap_of) $UW (approved $CAP_MAX; $([ -n "$CAP_FLAG" ] && echo "from --cap" || echo "no cap flag")); hard run limit $(limit 2) a run, floor $(limit 3); a run starts only while the credits left cover the larger of its limit and the largest charge seen; from $(node -p "0.6 * $(ctx_cap_of)") spent, only while spent plus the runs left stay within the cap"
  echo "worst case: $(node -p "$(node "$H" cells | wc -l) * $(limit 2)") $UW if every run hit its limit; the cap stops the test first (partial, exit 4)"
  # D-383: a run starts only while the credits left cover the floor, so a cap of runs x price leaves the last runs out
  read -r lr_cap lr_runs lr_floor < <(node "$H" last-run)
  if [ "$CAP_AT_START" = 1 ] && [ -z "$CAP_FLAG" ]; then lr_is="a start's --cap needs at least that"
  elif node -e "process.exit($(ctx_cap_of) >= $lr_cap ? 0 : 1)"; then lr_is="cap $(ctx_cap_of): ok"
  else lr_is="cap $(ctx_cap_of): SHORT, the last run may not start (the owner approves the larger cap)"; fi
  echo "last run: a cap of at least $lr_cap $UW lets all $lr_runs runs start (the $((lr_runs - 1)) before the last at their price, plus the floor $lr_floor); $lr_is"
  echo "stop rule: $(node -p "const m = require('$CTX_PLAN'); 'after ' + m.stopAfter + ' runs a cell stops if more than ' + m.stopPoints + ' points under pass 9 and outside the A range (the A/A cell, or this test\\'s own pass 9 cell where no v5q run of the task exists); the test stops if an A/A cell is more than ' + m.driftPoints + ' points off the pass 9 runs'")"
  node -p "const f = require('$CTX_PLAN').futility; f ? 'futility: one look once ' + f.arm + ' and pass 9 have ' + f.after + ' runs each on ' + f.task + '; ' + f.arm + ' not above pass 9 there stops the test' : ''" | grep . || true
  node -p "const o = (require('$CTX_PLAN').arms || []).filter((a) => a.optional).map((a) => a.name); o.length ? 'optional arms: ' + o.join(', ') + ' ' + ($OPTIONAL ? 'in (--optional)' : 'out (add --optional to run them)') : ''" | grep . || true
  echo "after: $(node "$H" after | paste -sd' ' -) (each must be done: its report written)"
  why=$(node "$H" fit-gate); [ "$why" = "no fit gate" ] || echo "fit gate: $why (checked again at the start, after the tests it waits for)"
  why=$(node "$H" recheck-gate "$DEBT_PAID_STATE"); [ "$why" = "no recheck gate" ] || echo "recheck gate: $why (a wait is checked again every ${POLL_S}s before the first run, a fail refuses the start)"
  why=$(node "$H" rules-check "$CT" "$V5Q" 2> /dev/null) && [ -n "$why" ] && echo "$why"
  b=$(queue_busy); echo "waits for (holding no lock, every ${POLL_S}s): the owner queue, the study chain, the prompt-fix lock, studies R and T and the batches $CHAIN_BATCHES to be free (now: ${b:-all free})"
  if [ -e "$REFS_REFUSED_FILE" ]; then echo "check: $REFS_REFUSED_FILE: PRESENT (a start would stop)"; else echo "check: no refused read recorded: ok"; fi
  if [ "$HARNESS" = claude ]; then
    if [ -f "$CC_BIN" ] && [ "$(sha256sum "$CC_BIN" | cut -d' ' -f1)" = "$CC_PIN" ]; then echo "check: claude-code pin: ok"; else echo "check: claude-code pin: NO (a paid start would stop)"; fi
    if [ "$CC_AUTH" = enterprise ]; then echo "check: cc-auth enterprise (no role needed; the auth helper is called at the start of a paid run, never in --plan)"
    elif [ -n "${QH_BEDROCK_ROLE:-}" ]; then echo "check: QH_BEDROCK_ROLE set (keys minted at the start, one hour each)"; else echo "check: QH_BEDROCK_ROLE not set (a paid start needs it)"; fi
  else
    if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  fi
  why=$(runner_why); if [ -z "$why" ]; then echo "check: runner fixes D-314 and D-315, clean checkout, --no-telemetry: ok"; else echo "check: $why (a paid start would stop)"; fi
  if [ "$(node -p "!!require('$CTX_PLAN').live")" = true ]; then
    if why=$(node "$H" check "$CT" "$V5Q"); then echo "check: live plan: every arm frozen with an intact tree (no pass 9 arm, no stored v5q run): ok"; else echo "check: $why (a paid start would stop)"; fi
  else
    if why=$(node "$H" check "$CT" "$V5Q"); then echo "check: arms frozen with intact trees, the pass 9 arm frozen with its hash: ok"; else echo "check: $why (a paid start would stop)"; fi
    if [ "$GIT_CHECK" = 0 ] || why=$(node "$H" baseline "$R"); then echo "check: the tasks' files are those of the pass 9 bench commit, so the v5q runs stay the baseline: ok"; else echo "check: $why"; fi
  fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if [ "$HARNESS" = claude ]; then :; elif "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
  if [ "$HARNESS $CC_AUTH" = "claude enterprise" ]; then :; elif aws_fine; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (run mwinit)"; fi
}

case "$MODE" in
  plan) ctx_plan ;;
  fg) mkdir -p "$CT"; run_test ;;
  paid)
    mkdir -p "$CT"; CT_X=(); [ "$OPTIONAL" != 1 ] || CT_X+=(--optional); [ "$CC_HOST_SANDBOX" != 1 ] || CT_X+=(--cc-host-sandbox)
    if (exec 7> "$CT/wait.lock" && flock -n 7); then :; else echo "another run-ctx-test.sh is waiting or running ($CT/wait.lock); nothing started"; exit 1; fi
    CT_CHILD=1 setsid nohup bash "$0" --test "$TEST" ${CAP_FLAG:+--cap "$CAP_FLAG"} --cc-auth "$CC_AUTH" "${CT_X[@]}" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "test $TEST started (pid $!): it waits for the owner queue, studies R and T, the batches and the tests before it, then runs. Watch: tail -f $LOG" ;;
esac
