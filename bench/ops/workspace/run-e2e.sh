#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-e2e.sh: one paid wave of the coffee-shop end-to-end test (bench/packs/konductor/e2e, suite e2e), from bench/packs/konductor/e2e/waves/waves.json. One script
# for every wave: the wave number picks the cells, the cap and the folder. Owner terminal only; a paid start needs the
# owner's approved cap, which is the wave's capCredits in waves.json (there is no cap flag).
#
#   ARM_FROM=<konductor main sha> bash run-e2e.sh --wave 1 --plan    free: the forecast, the start rule at the high case, every
#                                                                    check a paid start makes; no model call, writes nothing
#   ARM_FROM=<konductor main sha> bash run-e2e.sh --wave 1           PAID: detaches (setsid nohup) and logs to <folder>/e2e.log
#   ... --foreground                                                 the paid run in this terminal
#
# Arms: vanilla, and konductor and konductor-b, both the bench's git-ref arm <name>=<ARM_FROM full sha> (the A/A pair). Each run:
# the pinned kiro-cli 3.7.0 (sha256), the checkout pin (this checkout and ARM_FROM frozen in <folder>/plan.json at the first
# start), the pinned CDK install (bench/packs/konductor/e2e/cdk/install.sh --check), Playwright, a quiet host (wait_free: no other bench run, the
# heavy lock free, load under 4), and the start rule of wave-plan.js: the credits left under the cap must cover the run's hard
# limit or the largest charge of its arm so far. A run that does not fit ends the wave PARTIAL (exit 4). Every run is resumable:
# a done run is skipped. After the last run: bench/packs/konductor/e2e/report.js runs <folder>/runs > <folder>/report.md (free).
# Test overrides (each needs a test OWN_LOCK): R, F, BENCH_JS, KBIN, KBIN_PIN, HEAVY_LOCK, WAIT_MAX, WAIT_STEP, HOST_CHECK=0, GIT_CHECK=0.
set -u -o pipefail

REAL_LOCK=/var/tmp/konductor-e2e.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in R F BENCH_JS KBIN KBIN_PIN HEAVY_LOCK; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 without a test OWN_LOCK" >&2; exit 2; fi
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/../lib.sh"
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
WP=$R/bench/packs/konductor/e2e/waves/wave-plan.js
STUDY=$R/bench/ops/prompt-fixes/study.js
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
KBIN=${KBIN:-$KIRO_PIN_BIN}
KBIN_PIN=${KBIN_PIN:-$KIRO_PIN_SHA}
OWN_LOCK=${OWN_LOCK:-$REAL_LOCK}
HEAVY_LOCK=${HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
WAIT_MAX=${WAIT_MAX:-3600}; WAIT_STEP=${WAIT_STEP:-60}
D314_FIX=0edff505f; D315_FIX=52602f523
. "$HERE/refs-study-lib.sh"
SEED=${SEED:-20261206}
PW=${BENCH_PLAYWRIGHT:-/var/tmp/pw/node_modules/playwright}
ARM_FROM=${ARM_FROM:-}
WAVE='' MODE=paid

while [ $# -gt 0 ]; do
  case "$1" in
    --wave) WAVE=${2:-}; shift 2 ;;
    --plan) MODE=plan; shift ;;
    --foreground) MODE='fg'; shift ;;
    *) echo "usage: ARM_FROM=<sha> bash $0 --wave N [--plan | --foreground]"; exit 64 ;;
  esac
done
[ -n "$WAVE" ] || { echo "usage: ARM_FROM=<sha> bash $0 --wave N [--plan | --foreground]"; exit 64; }
F=${F:-$(node "$WP" folder "$WAVE" 2> /dev/null)}
[ -n "$F" ] || { echo "STOP: no wave $WAVE in bench/packs/konductor/e2e/waves/waves.json"; exit 1; }
RUNS=$F/runs
LOG=$F/e2e.log
CAP=$(node "$WP" cap "$WAVE" 2> /dev/null)

SAY_LOG=$LOG SAY_CHILD=${E2E_CHILD:-0} # lib.sh say: the log line and the quiet child
ARM_SHA=
[ -z "$ARM_FROM" ] || ARM_SHA=$(git -C "$R" rev-parse --verify -q "$ARM_FROM^{commit}")

# e2e_arm_why: empty when ARM_FROM names a main commit and the folder is frozen for it and for this checkout (or not frozen yet).
e2e_arm_why() {
  [ -n "$ARM_FROM" ] || { echo "no ARM_FROM: set it to the konductor main commit the two konductor arms are built from"; return; }
  [ -n "$ARM_SHA" ] || { echo "ARM_FROM $ARM_FROM is not a commit here (git fetch origin first)"; return; }
  [ "$GIT_CHECK" = 0 ] || git -C "$R" merge-base --is-ancestor "$ARM_SHA" origin/main 2> /dev/null || { echo "ARM_FROM ${ARM_SHA:0:12} is not on origin/main"; return; }
  [ -s "$F/plan.json" ] || return 0
  [ "$(node -p "require('$F/plan.json').armSha")" = "$ARM_SHA" ] || { echo "$F is frozen for another konductor commit; use it or another F"; return; }
  [ "$GIT_CHECK" = 0 ] || [ "$(git -C "$R" rev-parse HEAD)" = "$(node -p "require('$F/plan.json').benchSha")" ] || echo "$R moved since the wave was frozen; check out $(node -p "require('$F/plan.json').benchSha") again"
}

# host_why: the free checks of the task's tools: the pinned CDK and Playwright.
host_why() {
  bash "$R/bench/packs/konductor/e2e/cdk/install.sh" --check > /dev/null 2>&1 || { echo "the pinned CDK is missing: run bash bench/packs/konductor/e2e/cdk/install.sh (free, npm)"; return; }
  [ -d "$PW" ] || echo "Playwright is missing at $PW (the UX checks need it)"
}

arm_spec() { case "$(node "$WP" kind "$1")" in vanilla) echo vanilla ;; konductor) echo "$1=$ARM_SHA" ;; *) stop "unknown arm kind for $1" ;; esac; }

# e2e_run_cell ARM REP: one paid run after every check.
e2e_run_cell() {
  local arm=$1 rep=$2 U here unknown lim big need left rc=0 why
  local -a A=()
  U=$RUNS/$arm/r$rep
  [ -e "$U.done" ] && return 0
  wait_quiet
  kiro_pinned "$KBIN" "$KBIN_PIN"
  why=$(e2e_arm_why); [ -z "$why" ] || stop "$why; nothing more started"
  why=$(host_why); [ -z "$why" ] || stop "$why; nothing more started"
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  read -r here unknown < <(node "$STUDY" spent "$RUNS")
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $RUNS first"
  lim=$(node "$WP" limit "$arm")
  big=$(node "$STUDY" largest "$RUNS/$arm" 2> /dev/null || echo 0)
  need=$(node -p "Math.max($lim, ${big:-0})")
  left=$(calc "$CAP - $here")
  node -e "process.exit($left >= $need ? 0 : 1)" || { cap_stop "cap: $here of $CAP credits spent; $left left is under the $need $arm r$rep may cost"; return "$CAP_PARTIAL_EXIT"; }
  A=(run --suite e2e --tasks e2e-coffee-shop --arms "$(arm_spec "$arm")" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1
    --repo-root "$R" --hide "$R" --isolate unshare --seed "$SEED" --model "$(node -p "require('$R/bench/packs/konductor/e2e/waves/waves.json').model")"
    --effort "$(node -p "require('$R/bench/packs/konductor/e2e/waves/waves.json').effort")" --agent-engine v3 --kiro-bin "$KBIN"
    --budget-credits "$left" --run-credit-limit "$lim" --run-credit-limit-mode hard --out "$U")
  [ -f "$U/run-config.json" ] && A+=(--resume --resume-errors)
  mkdir -p "$(dirname "$U")"
  say "$arm r$rep: start (spent $here of $CAP credits, hard limit $lim)"
  nice -n 10 node "$BENCH_JS" "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "$arm r$rep: exit $rc, spent $(node "$STUDY" spent "$RUNS" | cut -d' ' -f1)"
  case "$rc" in
    0) touch "$U.done" ;;
    3) stop "bench credit guard stopped $arm r$rep (exit 3)" ;;
    6) stop "login failures (exit 6): run '$KBIN login', then this script again" ;;
    *) stop "bench exit $rc on $arm r$rep (see $U.log); rerun to resume" ;;
  esac
}

run_wave() {
  local why arm rep
  why=$(node "$WP" check "$WAVE") || stop "the wave plan is refused: $why"
  exec 9> "$OWN_LOCK"; flock -n 9 || stop "another run-e2e.sh holds $OWN_LOCK"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  why=$(e2e_arm_why); [ -z "$why" ] || stop "$why"
  mkdir -p "$RUNS"
  if [ ! -s "$F/plan.json" ]; then
    node -e 'const [f, a, b, k, c] = process.argv.slice(1); require("fs").writeFileSync(f, JSON.stringify({ created: new Date().toISOString(), armSha: a, benchSha: b, kiroPin: k, awsCdkLib: c }, null, 2) + "\n")' \
      "$F/plan.json" "$ARM_SHA" "$(git -C "$R" rev-parse HEAD)" "$KBIN_PIN" "$(node -p "require('$R/bench/packs/konductor/e2e/cdk/package.json').dependencies['aws-cdk-lib']")" || stop "cannot freeze the wave"
    say "wave $WAVE frozen: konductor ${ARM_SHA:0:12}, bench $(git -C "$R" rev-parse --short HEAD), $F/plan.json"
  fi
  say "wave $WAVE: start, cap $CAP credits"
  while read -r arm rep; do e2e_run_cell "$arm" "$rep" || break; done < <(node "$WP" cells "$WAVE")
  node "$R/bench/packs/konductor/e2e/report.js" runs "$RUNS" > "$F/report.md" || stop "the report failed"
  say "report: $F/report.md; spent $(node "$STUDY" spent "$RUNS" | cut -d' ' -f1) of $CAP credits"
  [ -z "$CAP_STOP" ] || partial_end "wave $WAVE stopped at its cap: $(done_count "$RUNS") of $(node "$WP" cells "$WAVE" | wc -l) runs done ($CAP_STOP)"
}

e2e_plan() {
  local why
  echo "e2e wave $WAVE (free plan: nothing written, nothing run)"
  node "$WP" describe "$WAVE"
  if why=$(node "$WP" check "$WAVE"); then echo "check: the wave plan and its cap: ok (every run starts at the high case)"; else echo "check: the wave plan is refused: $why"; fi
  echo "arms: vanilla; konductor and konductor-b = ${ARM_SHA:-<ARM_FROM>} (the A/A pair); pinned kiro-cli $KBIN (sha256 ${KBIN_PIN:0:12})"
  echo "folder: $F (runs, plan.json, e2e.log, report.md); report: bench/packs/konductor/e2e/report.js runs (free)"
  why=$(e2e_arm_why); if [ -z "$why" ]; then echo "check: ARM_FROM and the checkout pin: ok"; else echo "check: $why (a paid start would stop)"; fi
  why=$(runner_why); if [ -z "$why" ]; then echo "check: runner fixes, clean checkout, --no-telemetry: ok"; else echo "check: $why (a paid start would stop)"; fi
  why=$(host_why); if [ -z "$why" ]; then echo "check: pinned CDK and Playwright: ok"; else echo "check: $why (a paid start would stop)"; fi
  if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  why=$(quiet_why); if [ -z "$why" ]; then echo "check: host quiet now: ok"; else echo "check: host busy now: $why (each run waits up to ${WAIT_MAX}s)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
}

case "$MODE" in
  plan) e2e_plan ;;
  fg) mkdir -p "$F"; run_wave ;;
  paid)
    node "$WP" check "$WAVE" > /dev/null || { node "$WP" check "$WAVE"; exit 1; }
    mkdir -p "$F"
    if (exec 8> "$OWN_LOCK" && flock -n 8); then :; else echo "another run-e2e.sh is running ($OWN_LOCK); nothing started"; exit 1; fi
    E2E_CHILD=1 ARM_FROM="$ARM_FROM" setsid nohup bash "$0" --wave "$WAVE" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "e2e wave $WAVE started (pid $!). Watch: tail -f $LOG" ;;
esac
