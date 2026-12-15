#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-judge-panel-test.sh: judge the 24 rating-sheet items again with candidate judges, to find judges that agree with the
# reference ratings (Fable's step 4, 2026-12-01; reports/judge-panel-test-2026-12-01.md, the second test 2026-12-02).
#
#   (each form also takes --pack quality|quality-strict first; quality, the sheet's pack, is the default)
#   bash run-judge-panel-test.sh [--judges A,B] [--cap USD] --plan   free: the items, the calls, the worst case, the cap, the
#                                               fit, the Bedrock access of each candidate and the checks; writes nothing
#   bash run-judge-panel-test.sh [--judges A,B] [--cap USD]          PAID (USD): detaches (setsid nohup); watch $LOG
#   bash run-judge-panel-test.sh [--judges A,B] [--cap USD] --foreground   the same in this terminal
#
# --pack quality-strict (owner approved 2026-12-02, reports/pack-strict-ready-2026-12-02.md): the rescore of the 24 items under
# the stricter pass wording, revision STRICT_REV, judged from worktrees/judge-strict-pin at STRICT_PIN into panel-test-STRICT_REV-
# A+B+C. No stored call fits new wording, so there is no cached third judge: three candidates of three families, every call live
# and counted. A start needs the pack's revision log to say Fable's AGREE FREEZE. The table reads the candidates on STRICT_REV
# and the stored panel on PACK_REV, so the same judges show before and after, with the 0.4 bar line against Fable.
# One fixed script for every panel test (Fable, 2026-12-02): --judges names the candidates (default glm-5,minimax-m2.5, the first
# test), each a panel id the opencode backend maps, none of the Claude family and no two of one family; --cap sets the cap: USD 2
# by default, at most USD 5 (the Ergo calibration, owner approved 2026-12-04 at USD 5; never above it). Each judge list writes its own folder: the first test's is
# panel-test-PACK_REV, any other panel-test-PACK_REV-A+B, so a second test never resumes the first one's items.
# No Anthropic model judges. One stored judge sits on each item's panel as the third family bench judge needs (SR-24): the first
# of luna, deepseek and qwen of a family no candidate holds whose stored call on that item is in the judge cache, so it is free.
# Same rubric, same bundles: the judging runs from JR, a clean checkout pinned at PIN, the last commit whose quality pack hashes
# to PACK_REV (the branch head moved to pack 7a4704facfda); it holds quote scorer 2, as does the re-scored stored panel the table
# compares with (pack-PACK_REV-q2, when it exists). Each item's run is copied from the pack rejudge's copy (stored judge cache
# kept, old records left out). Before each item, bench judge --plan on the stored copy must find the bundle blind ("arm cues:
# none") and the anchor's call cached, which holds only when the prompt is byte for byte the stored one.
# The judging checkout JR moves to PIN by fast-forward only when it is clean and behind it (PIN adds the second test's model ids
# to the opencode map; it changes no prompt, which the anchor's cache check proves item by item).
# Output: per-judge records in $OUT/<run>/judgments-quality.json (the rejudge's shape), then the table (score.js agreement and
# kappa against the reference ratings, Fable's 235, a Claude-family rater), saved as $DB/table.md. Logs name items, never runs.
# Spend: each live call of a candidate counts at the larger of its real cost and its worst case: the measured line
# (debt-paid/measured.txt, kind judge-usd, by model and stored-prompt size) or the largest charge it has made in this step,
# whichever is larger. An item starts only while counted spend plus its worst case fits the cap.
# Locks and timing: its own lock only. It may run beside the owner queue, studies R and T and the debt batches: it only judges
# (remote calls, one local opencode at a time), writes only under $DB, and so needs neither the queue lock nor the prompt-fix
# study lock that those hold. The owner's timing rule still holds: nice 19, and before each item it waits (db_quiet judge)
# while the heavy lock is held or the 1-minute load is 4 or more; each judge call also waits at load 4 (JUDGE_LOAD_MAX=4).
# It stops on a refused reference read (REFUSED), an expired AWS profile (before the first call and before each item), a
# checkout with local changes or a pack that does not hash to PACK_REV.
# Test overrides (each needs a test OWN_LOCK, D-332): S, JP_SHEET, JP_LOCK, JP_JR, JP_PIN, and lib.sh's (R, BENCH_JS, HOST_CHECK, LOADAVG,
# GIT_CHECK, WAIT_MAX, WAIT_STEP, HEAVY_LOCK, REFS_REFUSED_FILE).
set -u -o pipefail

BATCH=JP
NEEDS=aws
BENCH_JS_GIVEN=${BENCH_JS:-}   # lib.sh would default it to this checkout's bench; the judging runs from JR's
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = /var/tmp/konductor-prompt-fix.lock ]; then
  for v in S JP_SHEET JP_PASS_SET JP_LOCK JP_JR JP_PIN JP_KIRO_BIN JP_KIRO_SHA JP_AUTH_DB; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock (D-332)" >&2; exit 2; fi
  done
fi
# shellcheck source=debt-batch/lib.sh
. "$HERE/debt-batch/lib.sh"
: "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
CAP_MAX=5
CAP=2
PACK_REV=e1daa0ab7c06
FIRST=glm-5,minimax-m2.5
CANDIDATES=
PACK_NAME=quality
MODE=paid
PROBE=0
CAP_SET=0
CAP_CREDITS=
BACKEND=opencode
PASS=; PASS_TASKS=; PASS_PROBES=; PASS_SET=${JP_PASS_SET:-$KONDUCTOR_WS/plant-counted-set}
PROBE_CAP=0.25   # one Ergo call (0.18) plus the two cached third judges counted at their worst case (0.02 + 0.03)
# A judge opencode cannot price (it reports USD 0 for a model it does not know) is priced from its recorded tokens: the
# limits are IN:OUT:MAXUSD:MAXIN:MAXOUT, USD per 1M tokens in and out, then the ceiling of one call. Ergo's price is an
# assumption (owner and Fable, 2026-12-04); a step with such a judge starts with --probe, one item under USD 0.2, and
# the rest only after the probe's tokens stayed inside the ceiling ($DB/probe-ok).
ERGO_LIMITS=3:12:0.18:26000:8000
jp_limits_of() { [ "$BACKEND" = opencode ] || return 0; case "$1" in amazon-ergo) echo "$ERGO_LIMITS" ;; esac; }
# jp_probe_first_of J: 1 for a judge whose cost is read from a probe item before the rest starts (Ergo, on either backend).
jp_probe_first_of() { case "$1" in amazon-ergo) echo 1 ;; esac; }
# The arguments: --pack NAME, --judges A,B and --cap USD (each once, before the mode), then --plan or --foreground or nothing.
while [ $# -gt 0 ]; do
  case "$1" in
    --pack) [ $# -ge 2 ] || { echo "usage: --pack NAME"; exit 64; }; PACK_NAME=$2; shift 2 ;;
    --judges) [ $# -ge 2 ] || { echo "usage: --judges A,B"; exit 64; }; CANDIDATES=$2; shift 2 ;;
    --cap) [ $# -ge 2 ] || { echo "usage: --cap USD"; exit 64; }; CAP=$2; CAP_SET=1; shift 2 ;;
    --cap-credits) [ $# -ge 2 ] || { echo "usage: --cap-credits CREDITS"; exit 64; }; CAP_CREDITS=$2; shift 2 ;;
    --probe) PROBE=1; shift ;;
    --refs) PASS=refs; shift ;;
    --plant-variants) PASS=plant-variants; shift ;;
    --tasks) [ $# -ge 2 ] || { echo "usage: --tasks T1,T2"; exit 64; }; PASS_TASKS=$2; shift 2 ;;
    --probes) [ $# -ge 2 ] || { echo "usage: --probes P1,P2"; exit 64; }; PASS_PROBES=$2; shift 2 ;;
    --set) [ $# -ge 2 ] || { echo "usage: --set COUNTED_SET"; exit 64; }; PASS_SET=$2; shift 2 ;;
    --judge-backend) [ $# -ge 2 ] || { echo "usage: --judge-backend opencode|kiro"; exit 64; }; BACKEND=$2; shift 2 ;;
    --plan) MODE=plan; shift ;;
    --foreground) MODE='fg'; shift ;;
    *) echo "usage: bash $0 [--pack quality|quality-strict] [--judges A,B] [--judge-backend opencode|kiro] [--cap AMOUNT] [--cap-credits CREDITS] [--probe] [--plan | --foreground]  (the cap is USD $CAP_MAX at most, or credits with kiro)"; exit 64 ;;
  esac
done
# --refs and --plant-variants (Fable's rulings on D-141 and D-407, 2026-12-07): a judge pass that is not the rating-sheet test.
#   --refs --tasks T1,T2 --judges A,B,C --cap USD    the references of scenario tasks, judged by `bench judge` against each task's
#                                                    expert key (the cap is USD 0.5 at most); a plan lists, per task, how many
#                                                    criteria the judges would read (0 judged = the pack finds no artifact)
#   --plant-variants --probes P1,P2 --judges A,B,C --cap USD [--set COUNTED_SET]
#                                                    the plant variants no judge has seen (the key ids the probe's judge-results.json
#                                                    lacks), by bench/physical/review/judge-run.js (the cap is USD 0.1 at most, split evenly over the probes)
# There is no default panel: --judges and --cap are required. --plan is free and prints each judge's calibrated-panel.json state
# (a WARNING for a failed judge) and refuses a panel that is not three known families, none Claude. A paid pass needs --foreground.
pass_refuse() { echo "REFUSED: $*; nothing run"; exit 1; }
pass_usage() { echo "$*"; exit 64; }
# pass_route: where each judge of CANDIDATES goes (judge/panel-cli.js, from calibrated-panel.json's backend per judge). Prints the
# routing, sets PASS_BACKEND (opencode: every judge on Bedrock, USD only, as before; panel: a kiro-cli judge is on the panel, so
# `bench judge --judge-backend panel` with a USD cap (--cap) and a credit cap (--cap-credits)) and CAPARGS, the cap flags of bench judge.
# A paid start with no --cap-credits for a kiro-cli judge refuses here, before any call; a plan only says so.
pass_route() {
  local routed oc
  routed=$(node "$R/bench/judge/panel-cli.js" backends "$CANDIDATES" 2> /dev/null) || routed=opencode   # a judge with no backend on record: the old opencode-only path
  PASS_BACKEND=opencode; CAPARGS=(--budget-usd "$CAP")
  if [ "$routed" != opencode ]; then
    PASS_BACKEND=panel; CAPARGS=(--cap-usd "$CAP")
    echo "routing:"; node "$R/bench/judge/panel-cli.js" route "$CANDIDATES" | sed 's/^/  /'
    if [ -n "$CAP_CREDITS" ]; then
      node -e "const c = Number(process.argv[1]); process.exit(Number.isFinite(c) && c > 0 && c <= 100 ? 0 : 1)" "$CAP_CREDITS" || pass_usage "--cap-credits $CAP_CREDITS: a number above 0 and at most 100 credits for --$PASS"
      CAPARGS+=(--cap-credits "$CAP_CREDITS")
    elif [ "$MODE" = plan ]; then echo "check: --cap-credits CREDITS is missing: the kiro-cli judges spend credits (a paid start would stop)"
    else pass_refuse "--cap-credits CREDITS is required: the kiro-cli judges spend credits; nothing run"; fi
    case ",$routed," in *,opencode,*) ;; *) CAPARGS=(${CAP_CREDITS:+--cap-credits "$CAP_CREDITS"}) ;; esac   # no USD judge: no USD cap
  fi
  # opencode needs its Bedrock model map for the judges it answers; a judge it has none for cannot run here.
  oc=$(node "$R/bench/judge/panel-cli.js" judges opencode "$CANDIDATES" 2> /dev/null) || oc=$CANDIDATES
  x=$(node -e "try { require('$R/bench/plugins/opencode/judge.js').checkJudges(process.argv[1].split(',').filter(Boolean)) } catch (e) { console.log(e.message) }" "$oc")
  if [ -n "$x" ]; then if [ "$MODE" = plan ]; then echo "check: opencode: $x (a paid start would stop)"; else pass_refuse "$x"; fi; fi
}
pass_main() {
  local cap_max=0.5 p n=0 per rc=0 tmp x out plan high judgeargs lock
  [ "$PASS" = refs ] || cap_max=0.1
  [ "$BACKEND" = opencode ] || pass_usage "--$PASS sends each judge to the backend judge/calibrated-panel.json names; drop --judge-backend"
  [ -n "$CANDIDATES" ] || pass_usage "--$PASS needs --judges A,B,C: there is no default panel"
  [ "$CAP_SET" = 1 ] || pass_usage "--$PASS needs --cap USD (at most USD $cap_max)"
  node -e "const c = Number(process.argv[1]); process.exit(Number.isFinite(c) && c > 0 && c <= $cap_max ? 0 : 1)" "$CAP" || pass_usage "--cap $CAP: a number above 0 and at most USD $cap_max for --$PASS"
  if [ "$PASS" = refs ]; then [ -n "$PASS_TASKS" ] || pass_usage "--refs needs --tasks T1,T2 (scenario task ids)"
  else [ -n "$PASS_PROBES" ] || pass_usage "--plant-variants needs --probes P1,P2 (for example plant-p5-injected-text,plant-p7-jam-link-loss)"; fi
  echo "panel ($CANDIDATES):"
  node "$R/bench/judge/panel-status.js" "$CANDIDATES" | sed 's/^/  /'; rc=${PIPESTATUS[0]}
  if [ "$rc" != 0 ]; then [ "$MODE" = plan ] && echo "check: panel: REFUSED (a paid start would stop)" || pass_refuse "the panel may not judge"; fi
  pass_route
  x=$(node -p "require('$R/bench/packs/konductor/suites/pack.json').extraTasks.map((d) => '$R/bench/packs/konductor/' + d).join(',')")
  judgeargs=(--judges "$CANDIDATES" --judge-backend "$PASS_BACKEND" --aws-export-profile "$PROFILE" --aws-profile "$PROFILE" --criteria-pack quality --concurrency 1 --extra-tasks "$x")
  if [ "$MODE" != plan ]; then
    [ "$MODE" = fg ] || pass_refuse "a paid --$PASS pass runs in your terminal: add --foreground"
    aws_ok || pass_refuse "AWS profile $PROFILE is missing or expired: run mwinit"
    [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ] || pass_refuse "$R has local changes: use a clean checkout"
    lock=${JP_LOCK:-/var/tmp/konductor-judge-panel.lock}
    exec 8> "$lock"; flock -n 8 || pass_refuse "another panel test holds $lock"
  fi
  if [ "$PASS" = refs ]; then
    tmp=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/judge-refs.XXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT
    node -e "require('$R/bench/judge/reference-run.js').buildReferenceRuns({ scenariosDir: '$R/bench/packs/konductor/scenarios', tasks: process.argv[1].split(','), out: process.argv[2] })" "$PASS_TASKS" "$tmp/run" || pass_refuse "the reference runs do not build"
    if [ "$MODE" = plan ]; then
      plan=$(node "$R/bench/runner/bench.js" judge --run "$tmp/run" "${judgeargs[@]}" "${CAPARGS[@]}" --plan 2>&1) || { echo "$plan"; pass_refuse "bench judge --plan failed"; }
      echo "$plan" | grep -E "^(reference\||pack |estimated)" | cut -c1-260
      echo "$plan" | grep -E "^reference\|[^:]*: 0 judged" | sed 's/^\([^|]*|[^|]*\)|.*/WARNING: \1: 0 criteria judged (the pack finds no artifact; a pass would pay for nothing here)/'
      high=$(echo "$plan" | sed -n 's/.*high \$\([0-9.]*\) USD.*/\1/p' | head -n 1)
      if [ "$PASS_BACKEND" = panel ]; then echo "worst case: the estimated line above counts the panel's calls; the USD judges stop at USD $CAP and the kiro-cli judges at ${CAP_CREDITS:-no} credits (each call is held at its worst case first)"
      elif [ -n "$high" ] && node -e "process.exit($high <= $CAP ? 0 : 1)"; then echo "worst case USD $high of the USD $CAP cap: fits"; else echo "worst case USD ${high:-unknown} of the USD $CAP cap: DOES NOT FIT or is unknown"; fi
      echo "plan only: nothing started, no model call, nothing written outside $tmp (removed)"; exit 0
    fi
    out=$KONDUCTOR_WS/reports/judge-pass/refs-$(date -u +%Y%m%dT%H%MZ)
    mkdir -p "$out"; cp -r "$tmp/run" "$out/run"
    echo "judging the references under caps ${CAPARGS[*]}; results in $out/run (judgments-quality.json)"
    nice -n 19 node "$R/bench/runner/bench.js" judge --run "$out/run" "${judgeargs[@]}" "${CAPARGS[@]}" 2>&1 | tee "$out/judge.log"; exit "${PIPESTATUS[0]}"
  fi
  for p in ${PASS_PROBES//,/ }; do n=$((n + 1)); done
  per=$(node -p "Math.floor($CAP / $n * 1e4) / 1e4")
  creditsarg=()   # a kiro-cli judge on the panel: its credits are capped apart, split evenly over the probes like the USD
  [ "$PASS_BACKEND" != panel ] || [ -z "$CAP_CREDITS" ] || creditsarg=(--budget-credits "$(node -p "Math.floor($CAP_CREDITS / $n * 1e4) / 1e4")")
  for p in ${PASS_PROBES//,/ }; do
    if [ "$MODE" = plan ]; then node "$R/bench/physical/review/judge-run.js" --set "$PASS_SET" --probe "$p" --judges "$CANDIDATES" --budget-usd "$per" "${creditsarg[@]}" --unjudged --plan --no-panel || rc=1
    else nice -n 19 node "$R/bench/physical/review/judge-run.js" --set "$PASS_SET" --probe "$p" --judges "$CANDIDATES" --budget-usd "$per" "${creditsarg[@]}" --unjudged --aws-profile "$PROFILE" || rc=1; fi
  done
  [ "$MODE" != plan ] || echo "plan only: nothing started, no model call, nothing written"
  exit "$rc"
}
if [ -n "$PASS" ]; then pass_main; fi
# The backend sets the unit of every amount: opencode on Bedrock spends USD (cap USD 2 by default, 5 at most); kiro-cli spends
# credits, read from each call's own report (an unknown cost counts at 15), with no default cap: the owner's approved cap is passed.
case "$BACKEND" in
  opencode) UNIT=usd; KIND=judge-usd ;;
  kiro) UNIT=credits; KIND=judge-credits; CAP_MAX=400; PROBE_CAP=15 ;;   # 15: one candidate call; the third judges are the stored replies (0 credits)
  *) echo "--judge-backend $BACKEND: the backends are opencode and kiro"; exit 64 ;;
esac
# amt N: an amount with its unit, as the logs and the plan print it.
amt() { if [ "$UNIT" = usd ]; then echo "USD $1"; else echo "$1 credits"; fi; }
# capt N: the cap as the second number of "counted X of CAP": plain in USD (as before), with its unit in credits.
capt() { if [ "$UNIT" = usd ]; then echo "$1"; else echo "$1 credits"; fi; }
if [ "$UNIT" = credits ] && [ "$CAP_SET" = 0 ] && [ "$PROBE" = 0 ]; then
  if [ "$MODE" = plan ]; then CAP=$CAP_MAX; else echo "a kiro-cli run needs --cap CREDITS (at most $CAP_MAX): the cap the owner approved"; exit 64; fi
fi
# The pack the candidates are judged on. quality: the sheet's pack PACK_REV, from the pinned old checkout, with a cached stored
# judge as the third family. quality-strict (owner approved 2026-12-02): the stricter pass wording, revision STRICT_REV, from a
# checkout pinned at the commit that holds it; no cache fits new wording, so every call is live and three candidates of three
# families make the panel; a start needs the pack's log to say Fable's AGREE FREEZE.
# STRICT_PIN: dabea4f15, the commit that records Fable's AGREE FREEZE (2026-12-02) in the pack's log, on top of the build commit
# 95919dfa2, so the pinned checkout's log says frozen.
STRICT_REV=fa4c239a85a2
STRICT_PIN=dabea4f1582eb84cbeb77d191e916aa9e0fe7cfe
case "$PACK_NAME" in
  quality) JUDGE_REV=$PACK_REV; CANDIDATES=${CANDIDATES:-$FIRST} ;;
  quality-strict) JUDGE_REV=$STRICT_REV; CANDIDATES=${CANDIDATES:-gpt-5.6-luna,deepseek-3.2,qwen3-coder-next} ;;
  *) echo "--pack $PACK_NAME: the packs are quality and quality-strict"; exit 64 ;;
esac
if [ "$PROBE" = 1 ]; then
  [ "$CAP_SET" = 1 ] || CAP=$PROBE_CAP
  node -e "process.exit(Number(process.argv[1]) <= $PROBE_CAP ? 0 : 1)" "$CAP" || { echo "--probe: the cap is a number at most $(amt "$PROBE_CAP") (one item)"; exit 64; }
fi
node -e "const c = Number(process.argv[1]); process.exit(Number.isFinite(c) && c > 0 && c <= $CAP_MAX ? 0 : 1)" "$CAP" || { echo "--cap $CAP: the cap is a number above 0 and at most $(amt "$CAP_MAX") ($([ "$UNIT" = usd ] && echo 'the default is USD 2; ')$(amt "$CAP_MAX") is the most)"; exit 64; }
ANCHORS='gpt-5.6-luna deepseek-3.2 qwen3-coder-next'
[ "$PACK_NAME" = quality ] || ANCHORS=   # new wording: no stored call to take from the cache
# PIN: 777a5068d (the last commit on pack PACK_REV) plus the opencode ids of kimi-k2.5, mistral-large-3 and gpt-6-luna
# (crew/mate/panel-pin2), plus the amazon-ergo judge (family ergo, global.amazon.ergo-1.0 in us-west-2, us as fallback; crew/mate/panel-pin3).
PIN=acdc1927f0bc81f5d2b27e0a9f764aa3817833c7
PIN_BRANCH=crew/mate/panel-pin3
[ "$PACK_NAME" = quality ] || { PIN=$STRICT_PIN; PIN_BRANCH=feat/bench-pilot-nk; }
PIN=${JP_PIN:-$PIN}
REGION=us-east-1
# The kiro-cli judge is the pinned 3.7.0, the build the agent runs use (it lists amazon-ergo, rate 1.2 credits), checked by sha256;
# never the kiro-cli on PATH, which is not touched.
KIRO_BIN=${JP_KIRO_BIN:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
KIRO_SHA=${JP_KIRO_SHA:-0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874}
# The Ergo calibration table (Fable on cf1ad4eb1, 2026-12-04): item-01 was seen unblinded, so it runs (it is the probe) but is left out
# of the numbers and shown flagged; the result line records the system-prompt gap of the stored third judges.
TABLE_EXTRA=(); [ "$PACK_NAME" = quality ] || TABLE_EXTRA=(--pack-rev "$JUDGE_REV")   # a new wording's cells are read on its own revision
[ "$BACKEND" = kiro ] && TABLE_EXTRA+=(--exclude item-01 --note "system prompt: $CANDIDATES on kiro-cli has none; the stored third judges were made with the opencode one-line judge system prompt (the judge prompt, schema and checks are the same)")
CREDITS_CEILING=15   # one kiro-cli judge call: the owner's rule counts an unknown cost at 15 credits, and a known one over it stops the step
LARGE_KB=500
S=${S:-/var/tmp/konductor-prompt-fix-v4}
STORED=$S/followup/pack-$PACK_REV/runs
STORED_REF=$S/followup/pack-$PACK_REV-q2/runs
KEY=$S/followup/rating-sheet/key.json
SHEET=${JP_SHEET:-$KONDUCTOR_WS/reports/rating-sheet-2026-11-30}
DB=$S/followup/panel-test-$JUDGE_REV
[ "$CANDIDATES" = "$FIRST" ] && [ "$PACK_NAME" = quality ] || DB=$DB-${CANDIDATES//,/+}
[ "$BACKEND" = kiro ] && DB=$DB-kiro   # its own folder: the other backend's items and ledger are in another unit
OUT=$DB/runs
LOG=$DB/run.log
JP_LOCK=${JP_LOCK:-/var/tmp/konductor-judge-panel.lock}
JR_DEFAULT=$KONDUCTOR_WS/worktrees/judge-panel-pin
[ "$PACK_NAME" = quality ] || JR_DEFAULT=$KONDUCTOR_WS/worktrees/judge-strict-pin
JR=${JP_JR:-$JR_DEFAULT}
BENCH_JS=${BENCH_JS_GIVEN:-$JR/bench/runner/bench.js}
MEASURED=$HERE/debt-paid/measured.txt
PT_JS=$R/bench/ops/rating-sheet/panel-test.js
RJ_JS=$R/bench/ops/prompt-fixes/rejudge.js
TASKS_C=$S/tasks-c/tasks

jp_refuse() { echo "REFUSED: $*; nothing run"; exit 1; }
family_of() { node -p "require('$R/bench/judge/family.js').familyOf('$1') ?? 'unknown'"; }
# jp_judges_why: empty when every candidate is of a known family, none Claude and no two of one family; else why not.
jp_judges_why() {
  local j f seen=
  for j in ${CANDIDATES//,/ }; do
    f=$(family_of "$j")
    case "$f" in unknown) echo "$j: its model family is unknown"; return ;; claude) echo "$j: a Claude-family judge may not judge a Claude agent"; return ;; esac
    case " $seen " in *" $f "*) echo "two candidates of the $f family"; return ;; esac
    seen="$seen $f"
  done
  [ "$(echo "${CANDIDATES//,/ }" | wc -w)" -ge 1 ] || echo "no candidate judge"
  [ "$PACK_NAME" = quality ] || [ "$(echo "${CANDIDATES//,/ }" | wc -w)" -ge 3 ] || echo "the $PACK_NAME pack has no stored third judge: name 3 candidates of 3 families"
}
# jp_pack_rev DIR: the revision of pack PACK_NAME in the checkout DIR (PACK_NAME is one of the case above, never typed text).
jp_pack_rev() { (cd "$1/bench" && node -p "require('./judge/pack/load.js').loadPack('$PACK_NAME').revision"); }
# jp_frozen_by: who froze JUDGE_REV in JR's revision log of PACK_NAME, or empty while it is not frozen.
jp_frozen_by() { (cd "$JR/bench" && node -p "((require('./judge/pack/load.js').packRevisions('$PACK_NAME').find((x) => x.revision === '$JUDGE_REV') || {}).frozen || {}).by || ''") 2> /dev/null; }
FREEZE_BY='Fable, AGREE FREEZE'
# bedrock_id_of JUDGE: the Bedrock model id JR's opencode backend maps the panel id to, or empty when it maps none.
bedrock_id_of() { node -p "(require('$JR/bench/plugins/opencode/judge.js').OPENCODE_MODELS['$1'] || {}).bedrockId || ''" 2> /dev/null; }
# bedrock_region_of JUDGE: the region of the model's own config (Ergo: us-west-2), else REGION.
bedrock_region_of() { node -p "(require('$JR/bench/plugins/opencode/judge.js').OPENCODE_MODELS['$1'] || {}).region || '$REGION'" 2> /dev/null; }
# access_line JUDGE: free: whether this account sees the model on Bedrock in its region (aws bedrock get-foundation-model, or
# get-inference-profile for a global.* id, which is a cross-region profile; read only).
access_line() {
  local id region
  id=$(bedrock_id_of "$1"); region=$(bedrock_region_of "$1")
  [ -n "$id" ] || { echo "$1: not in the opencode map at $JR (a start would stop)"; return; }
  if [ "$HOST_CHECK" = 0 ]; then echo "$1: amazon-bedrock/$id (access not checked: HOST_CHECK=0)"; return; fi
  if is_profile_id "$id"; then
    if st=$(profile_status "$1" "$id" "$region"); then echo "$1: amazon-bedrock/$id: inference profile $st in $region"
    else echo "$1: amazon-bedrock/$id: NOT seen in $region ($st)"; fi
    return
  fi
  if aws bedrock get-foundation-model --model-identifier "$id" --region "$region" --profile "$PROFILE" > /dev/null 2>&1; then echo "$1: amazon-bedrock/$id: ok in $region"
  else echo "$1: amazon-bedrock/$id: NOT seen in $region (expired profile, no access, or another id)"; fi
}
# is_profile_id ID: true for an inference profile id (a geo or global prefix, as global.amazon.ergo-1.0) or its ARN; those are not
# foundation models, so get-foundation-model cannot see them.
is_profile_id() { case "$1" in global.* | us.* | eu.* | apac.* | jp.* | au.* | ca.* | arn:*:inference-profile/*) return 0 ;; *) return 1 ;; esac; }
# profile_arn_of JUDGE: the profile ARN the judge config (judge-models.json in JR) records for the judge, or empty.
profile_arn_of() { node -p "(require('$JR/bench/plugins/opencode/judge-models.json')['$1'] || {}).profileArn || ''" 2> /dev/null; }
# profile_status JUDGE ID REGION: prints the status of the inference profile (ACTIVE) and returns 0 when aws finds it, by id, then
# by ARN (get-inference-profile), then in the list of system-defined profiles; else prints aws's first error line and returns 1.
profile_status() {
  local ident out first='' arn
  arn=$(profile_arn_of "$1")
  out=$(aws bedrock list-inference-profiles --type-equals SYSTEM_DEFINED --region "$3" --profile "$PROFILE" --query "inferenceProfileSummaries[?inferenceProfileId=='$2'].status | [0]" --output text 2>&1) && [ -n "$out" ] && [ "$out" != None ] && { echo "$out"; return 0; }
  first=$(echo "$out" | tail -n 1)
  for ident in "$2" $arn; do
    out=$(aws bedrock get-inference-profile --inference-profile-identifier "$ident" --region "$3" --profile "$PROFILE" --query status --output text 2>&1) && { echo "$out"; return 0; }
  done
  echo "${first:-$(echo "$out" | tail -n 1)}" | sed 's/^An error occurred (\([A-Za-z]*\)).*/\1: &/'
  return 1
}
# jp_cost_why: empty when every candidate has a cost line of its own in measured.txt (kind $KIND, a number above 0); else the
# first that has none. A judge with no line is never priced from another model's line (owner, 2026-12-04).
jp_cost_why() {
  local j
  for j in ${CANDIDATES//,/ }; do
    awk -v m="$j" -v k="$KIND" '/^#/ { next } $1 == m && $2 == k && $4 + 0 > 0 { f = 1 } END { exit f ? 0 : 1 }' "$MEASURED" || { echo "$j: no cost line of its own in measured.txt"; return; }
  done
}
# jr_at_pin: moves JR to PIN by fast-forward when it is clean and behind PIN; never otherwise.
jr_at_pin() {
  [ "$(git -C "$JR" rev-parse HEAD 2> /dev/null)" = "$PIN" ] && return 0
  [ -z "$(git -C "$JR" status --porcelain)" ] || return 0
  git -C "$JR" cat-file -e "$PIN^{commit}" 2> /dev/null || git -C "$JR" fetch -q origin "$PIN_BRANCH" 2> /dev/null
  git -C "$JR" merge-base --is-ancestor HEAD "$PIN" 2> /dev/null && git -C "$JR" merge -q --ff-only "$PIN" && say "judging checkout $JR moved to ${PIN:0:9} by fast-forward"
  return 0
}
jp_judge_args() {   # sets JP_ARGS to the bench judge flags of this backend and pack, one array word per flag or value
  if [ "$BACKEND" = kiro ]; then JP_ARGS=(--judge-backend kiro --kiro-bin "$KIRO_BIN")   # kiro-cli: its own login, no AWS flag
  else JP_ARGS=(--judge-backend opencode --aws-export-profile "$PROFILE" --aws-profile "$PROFILE"); fi
  JP_ARGS+=(--extra-tasks "$(pack_extra_tasks "$JR" "$TASKS_C")" --criteria-pack "$PACK_NAME" --concurrency 1)
}
# jp_kiro_why: empty unless the kiro backend's pinned binary is missing or its sha256 differs from the pin; else why. The bench
# judges only with this binary, never the kiro-cli on PATH.
jp_kiro_why() {
  local have
  [ "$BACKEND" = kiro ] || return 0
  [ -x "$KIRO_BIN" ] || { echo "kiro-cli: the pinned binary $KIRO_BIN is missing"; return; }
  have=$(sha256sum "$KIRO_BIN" | cut -d' ' -f1)
  [ "$have" = "$KIRO_SHA" ] || echo "kiro-cli: $KIRO_BIN has sha256 $have, not the pinned $KIRO_SHA"
}
items() { node "$PT_JS" items "$KEY"; }
jp_size_of() { [ "$(node "$PT_JS" size "$STORED/$1")" -lt "$LARGE_KB" ] && echo small || echo large; }
# jp_worst_of JUDGE SIZE: one call's worst case: the measured line or the largest charge this step has seen, whichever is larger.
jp_worst_of() {
  local seen=0
  [ "$UNIT" = usd ] && [ -d "$OUT" ] && [ -s "$DB/started-at" ] && seen=$(node "$RJ_JS" max-call "$OUT" "$(cat "$DB/started-at")" "$1")
  node -p "Math.max($(measured_of "$MEASURED" "$1" "$KIND" "$2"), $seen)"
}
# item_worst RUN ANCHOR: the worst case of an item: one call of each candidate and of the stored third judge ANCHOR on its stored
# prompt's size. The anchor's call is cached when the plan checks it, but it is counted too, so the cap holds even if that
# cache missed at run time and the anchor were asked live (Fable, AGREE WITH A LIMIT on a3f231b8c).
item_worst() {
  local j w=0 z anchors=${2//,/ }; z=$(jp_size_of "$1")
  [ "$UNIT" = usd ] || anchors=   # credits: the stored replies cost 0 (the plan proves each one hits; a live one stops the step)
  for j in ${CANDIDATES//,/ } $anchors; do w=$(calc "$w + $(jp_worst_of "$j" "$z")"); done
  echo "$w"
}
# The line the plan and the table print: the run folders of the copy name the arms.
FOLDER_WARN="Do not open the folder ${DB##*/}/runs until the 30-cell blind sheet is rated: its folder names carry arm names."
# jp_prices_arg: J=IN:OUT for each candidate priced from its tokens (rejudge.js counted), comma-joined; empty when none is.
jp_prices_arg() {
  local j l out=
  for j in ${CANDIDATES//,/ }; do l=$(jp_limits_of "$j"); [ -z "$l" ] || out="$out${out:+,}$j=$(echo "$l" | cut -d: -f1,2)"; done
  echo "$out"
}
# jp_guard ID ANCHOR SINCE: after an item, stops the step when a live call of a token-priced candidate passed its ceiling (more
# than MAXIN or MAXOUT tokens, a price over MAXUSD, or no tokens at all on a call of cost 0). Only the calls logged at or after
# SINCE (the item's own call start) are checked: the ledger keeps an earlier run's failed call, which must not stop a rerun.
jp_guard() {
  local j l bad
  if [ "$UNIT" = credits ]; then
    # kiro-cli: a failed candidate call, a candidate call over 15 credits, or a stored judge asked live (its stored reply missed) stops the step.
    bad=$(node "$RJ_JS" cguard "$OUT" "$3" "$CANDIDATES" "$2" "$CREDITS_CEILING") || stop "$1: $bad; nothing more started"
    return 0
  fi
  for j in ${CANDIDATES//,/ }; do
    l=$(jp_limits_of "$j"); [ -n "$l" ] || continue
    bad=$(node "$RJ_JS" guard "$OUT" "$3" "$j" "$l") || stop "$1: $bad; nothing more started"
  done
}
# jp_probe_done: the probe is done: marks it and prints each token-priced candidate's highest call and the measured.txt line to add.
jp_probe_done() {
  local j l t tin tout price
  for j in ${CANDIDATES//,/ }; do
    if [ "$UNIT" = credits ] && [ -n "$(jp_probe_first_of "$j")" ]; then
      say "probe: $j cost $(counted) credits for its call (an unknown cost counts at $CREDITS_CEILING); measured.txt line to add: $j $KIND small $(counted) measured, 1 call ($(date +%F))"
      continue
    fi
    l=$(jp_limits_of "$j"); [ -n "$l" ] || continue
    t=$(node "$RJ_JS" tokens "$OUT" "$(cat "$DB/started-at")" "$j"); tin=${t% *}; tout=${t#* }
    price=$(node -p "const [i, o] = '$l'.split(':').map(Number); (($tin * i + $tout * o) / 1e6)")
    say "probe: $j tokens in $tin out $tout, USD $price at the assumed price; measured.txt line to add: $j $KIND small $(node -p "Math.ceil($price * 100) / 100") measured, 1 call, tokens in $tin out $tout ($(date +%F))"
  done
  touch "$DB/probe-ok"
}
# jp_probe_why: empty unless a token-priced candidate has no finished probe ($DB/probe-ok) and this is not the probe.
jp_probe_why() {
  local j
  [ "$PROBE" = 0 ] || return 0
  for j in ${CANDIDATES//,/ }; do
    [ -n "$(jp_probe_first_of "$j")" ] && [ ! -e "$DB/probe-ok" ] && { echo "$j: run the probe first (--probe: one item under $(amt "$PROBE_CAP")); its call confirms the cost ceiling before the rest"; return; }
  done
}
# jp_items: the items this start judges: all, or the first for the probe.
jp_items() { if [ "$PROBE" = 1 ]; then items | head -n 1; else items; fi; }
counted() {
  [ -d "$OUT" ] && [ -s "$DB/started-at" ] || { echo 0; return; }
  local j z=small pairs=
  if [ "$UNIT" = credits ]; then   # the stored judges' calls are cached and cost 0; a live one is caught by jp_guard and counts at its real cost
    node "$RJ_JS" ccounted "$OUT" "$(cat "$DB/started-at")"   # each call at the credits it reported, an unknown cost at 15
    return
  fi
  for j in ${CANDIDATES//,/ } $ANCHORS; do pairs="$pairs${pairs:+,}$j=$(jp_worst_of "$j" "$z")"; done
  node "$RJ_JS" counted "$OUT" "$(cat "$DB/started-at")" "$pairs" "$(jp_prices_arg)"
}
# anchor_of RUN: the stored judge whose call on RUN is cached (bench judge --plan on the stored copy, only read, finds the bundle
# blind, on PACK_REV, and one call cached of one per candidate plus the stored judge's), printed; else why not, and exit 1.
# The stored judge is of a family no candidate holds: gpt-6-luna as a candidate rules out the stored gpt-5.6-luna.
# jp_kiro_plan RUN SET: bench judge --plan on the kiro backend for the candidates and the stored judges SET, read on a scratch copy of
# the stored run whose cache also holds SET's stored replies under the kiro key; the copy is removed after. Prints the plan.
jp_kiro_plan() {
  local tmp out rc=0
  tmp=$(mktemp -d)
  copy_run_clean "$STORED/$1" "$tmp/run"
  node "$PT_JS" seed "$STORED/$1" "$tmp/run" "$2" > /dev/null || { rm -rf "$tmp"; return 1; }
  jp_judge_args; out=$(node "$BENCH_JS" judge --run "$tmp/run" --judges "$CANDIDATES,$2" "${JP_ARGS[@]}" --plan 2>&1) || rc=$?
  rm -rf "$tmp"
  echo "$out"
  return "$rc"
}
anchor_of() {
  local set need ncand out c t; jp_judge_args
  if [ "$PACK_NAME" != quality ]; then
    # New wording: no stored call fits, so there is no third judge to take from the cache; the bundle must still be blind.
    out=$(node "$BENCH_JS" judge --run "$STORED/$1" --judges "$CANDIDATES" "${JP_ARGS[@]}" --plan 2>&1) || { echo "bench judge --plan failed: $(echo "$out" | tail -n 1)"; return 1; }
    echo "$out" | grep -q '^arm cues: none' || { echo "arm cues in the bundle"; return 1; }
    echo "$out" | grep -q "revision $JUDGE_REV" || { echo "not judged on pack $JUDGE_REV"; return 1; }
    return 0
  fi
  ncand=$(echo "${CANDIDATES//,/ }" | wc -w)
  for set in $(anchor_sets); do
    need=$(echo "${set//,/ }" | wc -w)
    if [ "$BACKEND" = kiro ]; then
      # kiro-cli: the stored replies were cached under the opencode key, so the plan reads a scratch copy of the run whose cache
      # also holds them under the kiro key (seed). They hit only for the same judge id, prompt and view parts as stored.
      out=$(jp_kiro_plan "$1" "$set") || { echo "bench judge --plan failed: $(echo "$out" | tail -n 1)"; return 1; }
    else
      out=$(node "$BENCH_JS" judge --run "$STORED/$1" --judges "$CANDIDATES,$set" "${JP_ARGS[@]}" --plan 2>&1) || { echo "bench judge --plan failed: $(echo "$out" | tail -n 1)"; return 1; }
    fi
    echo "$out" | grep -q '^arm cues: none' || { echo "arm cues in the bundle"; return 1; }
    echo "$out" | grep -q "revision $PACK_REV" || { echo "not judged on pack $PACK_REV"; return 1; }
    c=$(echo "$out" | sed -n 's/.*already cached: \([0-9]*\) of \([0-9]*\).*/\1/p' | tail -n 1)
    t=$(echo "$out" | sed -n 's/.*already cached: \([0-9]*\) of \([0-9]*\).*/\2/p' | tail -n 1)
    [ -n "$c" ] && [ "${t:-0}" -gt 0 ] && [ "$c" = "$need" ] && [ "$t" = $((ncand + need)) ] && { echo "$set"; return 0; }
  done
  echo "no stored judge's call is cached: the prompt is not the stored one"; return 1
}
# anchor_sets: the stored third-judge sets to try, in order, each comma-joined. One stored judge when the candidates hold two
# families or more; with one candidate, two, so the panel reaches the 3 families SR-24 needs (never --allow-small-panel, which turns
# scores into NO DATA). A stored judge is of a family no candidate and no other stored judge of its set holds.
anchor_sets() {
  local a b j ok_a ok_b n
  n=$(echo "${CANDIDATES//,/ }" | wc -w)
  for a in $ANCHORS; do
    ok_a=1; for j in ${CANDIDATES//,/ }; do [ "$j" != "$a" ] && [ "$(family_of "$a")" != "$(family_of "$j")" ] || ok_a=0; done
    [ "$ok_a" = 1 ] || continue
    if [ "$n" -ge 2 ]; then echo "$a"; continue; fi
    for b in $ANCHORS; do
      [ "$b" != "$a" ] && [[ "$ANCHORS" == *"$a"*"$b"* ]] || continue
      ok_b=1; for j in ${CANDIDATES//,/ }; do [ "$(family_of "$b")" != "$(family_of "$j")" ] || ok_b=0; done
      [ "$ok_b" = 1 ] && [ "$(family_of "$a")" != "$(family_of "$b")" ] && echo "$a,$b"
    done
  done
}
# third_of ANCHORS: the log and plan words for the stored third judge(s) an item has, or for none.
third_of() {
  case "$1" in
    '') echo "no third judge: three candidates, every call live" ;;
    *,*) echo "cached third judges ${1//,/, }$([ "$BACKEND" = kiro ] && echo ' (stored replies, 0 credits)')" ;;
    *) echo "cached third judge $1$([ "$BACKEND" = kiro ] && echo ' (stored reply, 0 credits)')" ;;
  esac
}
# stored_ref: where the table reads the stored panel: the quote-scorer-2 copy when it exists, else the pack rejudge's copy.
stored_ref() { if [ -d "$STORED_REF" ]; then echo "$STORED_REF"; else echo "$STORED"; fi; }
jp_checks() {
  [ ! -e "$REFUSED" ] || stop "$REFUSED exists: a refused read stopped the studies; fix the install, then remove it by hand"
  [ "$BACKEND" = kiro ] || aws_ok || stop "AWS profile $PROFILE is missing or expired: run mwinit (and keep scripts/keep-creds-fresh.sh running), then this command again (it resumes)"
  [ -z "$(jp_kiro_why)" ] || stop "$(jp_kiro_why)"
  [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ] || stop "$R has local changes: use a clean checkout"
  [ -d "$JR" ] || stop "no judging checkout at $JR (a paid start adds it at ${PIN:0:9})"
  [ "$(git -C "$JR" rev-parse HEAD 2> /dev/null)" = "$PIN" ] || stop "$JR is not at the pin ${PIN:0:9}; nothing started"
  [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$JR" status --porcelain)" ] || stop "$JR has local changes: use a clean checkout"
  [ "$(jp_pack_rev "$JR")" = "$JUDGE_REV" ] || stop "the $PACK_NAME pack in $JR hashes to $(jp_pack_rev "$JR"), not $JUDGE_REV"
  [ "$PACK_NAME" = quality ] || [ "$(jp_frozen_by)" = "$FREEZE_BY" ] || stop "pack $PACK_NAME $JUDGE_REV is not frozen yet: its revision log in $JR needs '$FREEZE_BY' first; nothing started"
  [ -s "$KEY" ] && [ -s "$SHEET/sheet.json" ] && [ -s "$SHEET/sheet-fable.json" ] || stop "the key ($KEY) or the sheets ($SHEET) are missing"
}

# item_done RUN: the item's judged mark exists and counts. A mark of a token-priced candidate's item counts once its probe is done:
# an earlier run could mark an item whose call had failed.
item_done() { [ -e "$OUT/$1.judged" ] && { [ -e "$DB/probe-ok" ] || [ -z "$(jp_prices_arg)" ]; }; }

judge_item() {
  local id=$1 run=$2 U=$OUT/$2 w left anchor at t0 rc=0
  item_done "$2" && { say "$id: done before, skipped"; return 0; }
  db_quiet judge
  jp_checks
  anchor=$(anchor_of "$run") || stop "$id: $anchor; nothing more started"
  w=$(item_worst "$run" "$anchor")
  left=$(calc "$CAP - $(counted)")
  # A cap stop is a planned partial end (Fable, 2026-12-01): the items judged so far get their table, the rest are named.
  if ! node -e "process.exit($left >= $w ? 0 : 1)"; then cap_stop "cap: $(amt "$(counted)") counted of $CAP, and $id may cost up to $w; nothing more started"; return "$CAP_PARTIAL_EXIT"; fi
  copy_run_clean "$STORED/$run" "$U"
  # kiro-cli: the stored third judges' replies go into the copy's cache under the kiro key, so the judge reads them and calls only the candidate
  [ "$BACKEND" != kiro ] || node "$PT_JS" seed "$STORED/$run" "$U" "$anchor" > /dev/null || stop "$id: the stored replies of $anchor could not be copied; nothing more started"
  at=$(stat -c %s "$U.judge-quality.log" 2> /dev/null || echo 0)
  t0=$(date -u +%FT%T.%3NZ)
  say "$id: judge (counted $(amt "$(counted)") of $CAP, worst case $w; $(third_of "$anchor"))"
  jp_judge_args; db_clean_run KONDUCTOR_WS="$KONDUCTOR_WS" JUDGE_LOAD_MAX=4 JUDGE_PAUSE_LOG="$LOG" nice -n 19 node "$BENCH_JS" judge --run "$U" --judges "$CANDIDATES${anchor:+,$anchor}" "${JP_ARGS[@]}" --budget-"$UNIT" "$left" >> "$U.judge-quality.log" 2>&1 || rc=$?
  # bench judge exits 3 on its --budget-usd guard (a cap stop: the item is not marked judged, so the table leaves it out) and on a
  # stopped caller (repeated credential failures: a real error).
  # Only this run's part of the log counts: a guard line left by an earlier run must not turn a real exit 3 into a cap stop.
  if [ "$rc" = 3 ] && tail -c +$((at + 1)) "$U.judge-quality.log" | grep -Eq '(usd|credit) guard: HARD STOP'; then cap_stop "bench judge reached its --budget-$UNIT $left on $id; that item is not counted"; return "$CAP_PARTIAL_EXIT"; fi
  [ "$rc" = 0 ] || stop "$id: judge exit $rc (see the item's .judge-quality.log under $OUT); rerun to resume"
  jp_guard "$id" "$anchor" "$t0"
  touch "$U.judged"
}

jp_run_all() {
  local id run n left_items
  mkdir -p "$DB"
  exec 8> "$JP_LOCK"; flock -n 8 || jp_refuse "another panel test holds $JP_LOCK"
  jp_checks
  since > /dev/null
  say "panel test: start ($CANDIDATES on pack $PACK_NAME $JUDGE_REV, cap $(amt "$CAP"); R $(git -C "$R" rev-parse --short HEAD 2> /dev/null))"
  while read -r id run; do judge_item "$id" "$run" || break; done < <(jp_items)
  [ "$PROBE" = 0 ] || [ -n "$CAP_STOP" ] || jp_probe_done
  n=$(items | while read -r id run; do [ -e "$OUT/$run.judged" ] && echo "$id"; done | wc -l)
  left_items=$(items | while read -r id run; do [ -e "$OUT/$run.judged" ] || echo "$id"; done | paste -sd, - | sed 's/,/, /g')
  {
    [ -z "$CAP_STOP" ] || { echo "PARTIAL: $n of $(items | wc -l) items; not run: $left_items ($CAP_STOP)"; echo; }
    node "$PT_JS" table "$SHEET" "$KEY" "$OUT" "$CANDIDATES" "$(stored_ref)" "${TABLE_EXTRA[@]}" && echo && echo "$FOLDER_WARN"
  } > "$DB/table.md" || stop "the table failed"
  say "panel test: $n items judged; counted $(amt "$(counted)") of $(capt "$CAP")$([ "$UNIT" = usd ] && echo " (real $(node "$RJ_JS" spent "$OUT" "$(cat "$DB/started-at")"))"); table: $DB/table.md"
  cat "$DB/table.md"
  [ -z "$CAP_STOP" ] || partial_end "panel test: $n of $(items | wc -l) items judged, counted $(amt "$(counted)") of $(capt "$CAP"); not run: $left_items"
}

jp_plan() {
  local id run z w hit total=0 all=0 hits=0 calls=0 dropped='' panel_set='' j fams='' nfam
  echo "judge panel test (free plan: nothing written, no model called)"
  echo "judging checkout: $JR at the pin ${PIN:0:9} (pack $PACK_NAME $JUDGE_REV); now $(git -C "$JR" rev-parse --short HEAD 2> /dev/null || echo 'missing: a paid start adds it')$([ -d "$JR" ] && [ "$(git -C "$JR" rev-parse HEAD 2> /dev/null)" != "$PIN" ] && echo '; a paid start moves it by fast-forward when clean and behind')"
  echo "judges: $CANDIDATES (families $(for j in ${CANDIDATES//,/ }; do printf '%s ' "$(family_of "$j")"; done| sed 's/ $//; s/ /, /g')); $([ "$BACKEND" = kiro ] && echo 'two stored judges from the stored panel as the other families (their stored replies, read only, 0 credits, never called)' || { [ "$PACK_NAME" = quality ] && echo 'a stored judge from the cache as the third family (free)'; } || echo 'no stored third judge (new wording: every call live)'); no Anthropic model; output folder $DB"
  why=$(jp_judges_why); [ -z "$why" ] || echo "check: judges: $why (a start would stop)"
  why=$(jp_cost_why); [ -z "$why" ] || echo "check: $why (a start would stop)"
  if [ "$BACKEND" = kiro ]; then
    echo "backend: kiro-cli, spend in credits: $KIRO_BIN ($("$KIRO_BIN" --version 2> /dev/null | head -n 1)), $(why=$(jp_kiro_why); [ -z "$why" ] && echo 'sha256 ok (the pin)' || echo "$why (a start would stop)")"
    for j in ${CANDIDATES//,/ }; do echo "  $j in the kiro-cli model list: $(node "$PT_JS" listed "$KIRO_BIN" "$j" "${JP_AUTH_DB:-}" 2> /dev/null || echo 'not checked (the listing failed)')"; done
  else
    echo "Bedrock access (free, read only):"
    for j in ${CANDIDATES//,/ }; do echo "  $(access_line "$j")"; done
  fi
  echo "items: $(items | wc -l) of the sheet ($KEY), pack $PACK_REV, bundles from $STORED"
  [ "$PROBE" = 0 ] || echo "probe: $(jp_items | wc -l) of $(items | wc -l) items, cap $(amt "$CAP"); its cost must stay inside the ceiling before the rest starts"
  why=$(jp_probe_why); [ -z "$why" ] || echo "check: $why (a start would stop)"
  while read -r id run; do
    if ! why=$(anchor_of "$run"); then echo "  $id: STOP ($why; a paid start would stop here)"; continue; fi
    [ -n "$panel_set" ] || panel_set=$why
    z=$(jp_size_of "$run"); w=$(item_worst "$run" "$why"); hit=$(item_worst "$run" "")
    hits=$(calc "$hits + $hit"); all=$(calc "$all + $w"); calls=$((calls + 2))
    if [ "$z" = large ] && [ -z "$(awk -v k="$KIND" '$2 == k && $3 == "large"' "$MEASURED")" ]; then dropped="$dropped $id(no measured large line)"; continue; fi
    if node -e "process.exit($total + $w <= $CAP ? 0 : 1)"; then total=$(calc "$total + $w"); else dropped="$dropped $id(cap)"; fi
    echo "  $id: $z prompt ($(node "$PT_JS" size "$STORED/$run") KB), worst case $(amt "$w"), $(third_of "$why")$(item_done "$run" && echo ', done')"
  done < <(jp_items)
  for j in ${CANDIDATES//,/ } ${panel_set//,/ }; do case " $fams " in *" $(family_of "$j") "*) ;; *) fams="$fams $(family_of "$j")" ;; esac; done
  nfam=$(echo "$fams" | wc -w); fams=${fams# }
  echo "panel: $CANDIDATES${panel_set:+,$panel_set}: $nfam families (${fams// /, }); SR-24 needs at least 3: $([ "$nfam" -ge 3 ] && echo ok || echo 'NOT met, a start would stop')"
  calls=$((calls / 2 * $(echo "${CANDIDATES//,/ }" | wc -w)))
  if [ "$UNIT" = credits ]; then
    echo "calls: $calls live (one per candidate per item, on kiro-cli; the third judges are stored replies, 0 credits); worst case $(amt "$all") ($CREDITS_CEILING per call: what a call that reports no cost counts at; a call over it stops the step); cap $(amt "$CAP") ($(amt "$CAP_MAX") at most)"
    if [ -z "$dropped" ]; then echo "fit: all items fit under $(amt "$CAP")"; else echo "fit: NOT all; dropped:$dropped"; fi
  else
  if [ -z "$ANCHORS" ]; then echo "calls: $calls live (one per candidate per item, none cached); worst case USD $all, every call counted; cap USD $CAP (USD $CAP_MAX at most, never raised)"
  else echo "calls: $calls live (one per candidate per item); worst case USD $all, counting each stored third judge's call as if its cache missed (USD $hits with every stored call cached, as the plan found); cap USD $CAP (USD $CAP_MAX at most, never raised)"; fi
  if [ -z "$dropped" ]; then echo "fit: all items fit under USD $CAP$([ -z "$ANCHORS" ] || echo ', even if every stored call missed')"
  elif node -e "process.exit($hits <= $CAP ? 0 : 1)"; then echo "fit: all items start while the stored calls stay cached (USD $hits); if every stored call missed, these would not start:$dropped (the cap is not raised)"
  else echo "fit: NOT all; dropped:$dropped (the cap is not raised)"; fi
  fi
  echo "$FOLDER_WARN"
  echo "per-call worst case: $(for j in ${CANDIDATES//,/ } $([ "$UNIT" = usd ] && echo $ANCHORS); do printf '%s %s; ' "$j" "$(jp_worst_of "$j" small)"; done)(measured.txt kind $KIND, or the largest charge seen if larger; a judge with no line of its own is refused)"
  echo "spent so far: counted $(amt "$(counted)")$([ -s "$DB/started-at" ] || echo ' (not started)')"
  echo "beside the queue: yes; it needs neither $QUEUE_LOCK nor $OWN_LOCK (now $(held "$OWN_LOCK" && echo held || echo free)); it waits only on load 4 or the heavy lock (load now $(cut -d' ' -f1 "${LOADAVG:-/proc/loadavg}"))"
  if [ -e "$REFUSED" ]; then echo "check: $REFUSED: PRESENT (a start would stop)"; else echo "check: no refused read recorded: ok"; fi
  if [ "$BACKEND" = kiro ]; then :
  elif aws_ok; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (run mwinit; a start would stop before the first call)"; fi
  if [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ]; then echo "check: clean checkout: ok"; else echo "check: $R has local changes (a paid start would stop)"; fi
  if [ -d "$JR" ] && [ "$(jp_pack_rev "$JR")" = "$JUDGE_REV" ]; then echo "check: pack in $JR hashes to $JUDGE_REV: ok"; else echo "check: pack in $JR does not hash to $JUDGE_REV (a paid start would stop)"; fi
  if [ "$PACK_NAME" != quality ]; then
    if [ -d "$JR" ] && [ "$(jp_frozen_by)" = "$FREEZE_BY" ]; then echo "check: freeze: pack $PACK_NAME $JUDGE_REV frozen by $FREEZE_BY: ok"
    else echo "check: freeze: pack $PACK_NAME $JUDGE_REV is not frozen yet (a paid start would stop until its log says '$FREEZE_BY')"; fi
  fi
  echo "table: candidates against the owner and Fable; the stored panel read from $(stored_ref)"
  if held "$JP_LOCK"; then echo "check: $JP_LOCK: HELD (another panel test runs)"; else echo "check: $JP_LOCK: free"; fi
}

why=$(jp_judges_why); [ "$MODE" = plan ] || [ -z "$why" ] || { echo "--judges $CANDIDATES: $why"; exit 64; }
why=$(jp_cost_why); [ "$MODE" = plan ] || [ -z "$why" ] || jp_refuse "$why"
why=$(jp_probe_why); [ "$MODE" = plan ] || [ -z "$why" ] || jp_refuse "$why"
why=$(jp_kiro_why); [ "$MODE" = plan ] || [ -z "$why" ] || jp_refuse "$why"
case "$MODE" in
  plan) jp_plan ;;
  fg) DB_CHILD=${DB_CHILD:-0} jp_run_all ;;
  paid)
    (exec 8> "$JP_LOCK" && flock -n 8) || jp_refuse "another panel test holds $JP_LOCK"
    [ -d "$JR" ] || { git -C "$R" worktree add -q --detach "$JR" "$PIN" || stop "could not add the judging checkout $JR at ${PIN:0:9}"; }
    jr_at_pin
    jp_checks
    mkdir -p "$DB"; PROBE_ARG=''; [ "$PROBE" = 0 ] || PROBE_ARG=--probe
    DB_CHILD=1 setsid nohup bash "$0" --pack "$PACK_NAME" --judges "$CANDIDATES" --judge-backend "$BACKEND" --cap "$CAP" ${PROBE_ARG:+"$PROBE_ARG"} --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "judge panel test started (pid $!): $CANDIDATES on the 24 sheet items, cap $(amt "$CAP"). Watch: tail -f $LOG" ;;
esac
