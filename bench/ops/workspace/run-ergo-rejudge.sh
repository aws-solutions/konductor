#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Ergo's judging of a finished study, after the study's own judge step (luna on opencode, in USD) is done. Ergo is parked on
# opencode (bench/plugins/opencode/judge-models.json) and judges on kiro-cli, whose spend is in credits, and one results folder keeps
# one backend. One judge is a small panel for the bench (it needs three families), so the pass takes --allow-small-panel and its
# scores are NO DATA on their own. So every finished run is copied whole (with its own luna judge folder), luna's stored replies are
# seeded into the copy's cache under the kiro key (ops/rating-sheet/panel-test.js seed: served at 0 credits, never called), and the
# copy is judged by gpt-5.6-luna and amazon-ergo on the pinned kiro-cli 3.7.0: luna from the cache, Ergo live. The merged copy is
# kept under OUT/judged. The study's own runs and judge results are never written. `--report` builds the study's report over the
# merged copies (free, no model call): two judges, and the bench's agreement figures for the pair.
#   STUDY=<the rerun folder, e.g. /var/tmp/konductor-bench-<sha12>/rerun> bash run-ergo-rejudge.sh [--plan]
#   ERGO_CAP=<credits> STUDY=... bash run-ergo-rejudge.sh --foreground      (PAID; owner terminal; needs the owner's own cap)
#   STUDY=... bash run-ergo-rejudge.sh --report                              (free; the report over the merged copies, in OUT/report)
# One logical call a run (the bench asks once more when a reply fails its checks). Measured price of an Ergo call, per call, on the
# 26k-token prompts of the 2026-12-04 panel test (27 live rows over 24 runs): 0.94 to 5.11 credits, mean 2.73, p90 5.04, and 1.17
# calls a run. Spend check: before a run, settled spend plus its reserve must fit ERGO_CAP; the reserve is 11 credits (the highest
# measured call, 5.11, twice: one call and its one re-ask). After the run its real credits (the sum of its judge ledger rows) are
# settled, with a line appended to OUT/spend.log (reserve REL N, settle REL REAL; never edited), also after a failed call. A call
# dearer than its reserve is settled and stops the job. An open reserve (a crash) counts. Resumable: a judged run is skipped.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
STUDY=${STUDY:-}
OUT=${OUT:-${STUDY%/}-ergo}
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
. "$HERE/../lib.sh"   # say, stop, calc, and the kiro-cli pin
KBIN=${KBIN:-$KIRO_PIN_BIN}
KBIN_PIN=${KBIN_PIN:-$KIRO_PIN_SHA}
ERGO_CAP=${ERGO_CAP:-}
CALL_LOW=0.94; CALL_EXP=3.2; CALL_HIGH=5.9; RESERVE=11   # a run's credits: low, expected (2.73 x 1.17), high (p90 5.04 x 1.17); the reserve
SPEND=$OUT/spend.log
MODE=--plan
case "${1:-}" in --foreground|--report) MODE=$1 ;; esac
{ [ $# -eq 0 ] || [ "$1" = --plan ] || [ "$1" = --foreground ] || [ "$1" = --report ]; } || { echo "usage: bash $0 [--plan | --foreground | --report]"; exit 64; }
SEED_JS=${SEED_JS:-$R/bench/ops/rating-sheet/panel-test.js}
PANEL=gpt-5.6-luna,amazon-ergo
# Both judges must be marked as passed in the calibration record, so a record change that fails one stops this job (D-354).
node "$HERE/../../judge/suite-panel.js" --pass "$PANEL" || stop "the panel $PANEL holds a judge that did not pass calibration (bench/judge/calibrated-panel.json)"

[ -n "$STUDY" ] && [ -d "$STUDY" ] || stop "STUDY must be the study's rerun folder (it holds the finished runs, r*.done)"
# runs: every finished run as BATCH/TASK/ARM/rN relative to STUDY, one a line.
study_runs() { find "$STUDY" -name 'r*.done' 2> /dev/null | sed "s#^$STUDY/##; s#\\.done\$##" | sort; }
# extra_tasks: the task folders of the pack, as the study's own judge step passes them.
extra_tasks() { node -p "require('$R/bench/suites/pack.json').extraTasks.map((d) => '$R/bench/' + d).join(',')"; }
# ergo_spent: credits counted in SPEND: per run its settle line, else its open reserve.
ergo_spent() {
  [ -s "$SPEND" ] || { echo 0; return; }
  node -e '
    const m = new Map(); for (const l of require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean)) { const [k, rel, n] = l.split(" "); if (k === "settle" || !m.has(rel)) m.set(rel, Number(n)); }
    console.log(Math.round([...m.values()].reduce((a, b) => a + b, 0) * 10000) / 10000)' "$SPEND"
}
# settle REL WORK: append the real credits of the run's amazon-ergo ledger rows (an unpriced row counts at RESERVE); echoes them.
# Luna's rows (opencode USD, or cached at 0) are not Ergo's spend.
settle() {
  local real
  real=$(cat "$2"/judge/*/credit-ledger.jsonl 2> /dev/null | node -e '
    let t = 0; for (const l of require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean)) { const e = JSON.parse(l); if (e.kind !== "judge" || e.judge !== "amazon-ergo") continue; t += Number(e.credits) > 0 ? Number(e.credits) : '"$RESERVE"'; } console.log(Math.round(t * 10000) / 10000)')
  [ -n "$real" ] || real=$RESERVE
  echo "settle $1 $real" >> "$SPEND"
  echo "$real"
}
kbin_why() { { [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; } || echo "$KBIN is not the pinned kiro-cli 3.7.0 (sha256 ${KBIN_PIN:0:12})"; }

n=$(study_runs | wc -l)
[ "$n" -gt 0 ] || stop "no finished run under $STUDY"
done_n=$(find "$OUT/judged" -name '.ergo-judged' 2> /dev/null | wc -l)
left_n=$((n - done_n))

if [ "$MODE" = --plan ]; then
  echo "ergo rejudge of $STUDY: $n finished runs, $done_n judged, $left_n to judge, one amazon-ergo call each, on kiro-cli 3.7.0 (credits), results under $OUT"
  echo "price: expected $(calc "$left_n * $CALL_EXP") credits ($CALL_EXP a run), high $(calc "$left_n * $CALL_HIGH") ($CALL_HIGH a run), low $(calc "$left_n * $CALL_LOW") ($CALL_LOW a run); every run is reserved at $RESERVE and settled to its real credits; ERGO_CAP ${ERGO_CAP:-not set}"
  [ -z "$ERGO_CAP" ] || echo "the cap covers about $(node -p "Math.floor($ERGO_CAP / $CALL_EXP)") runs at the expected price and $(node -p "Math.floor($ERGO_CAP / $CALL_HIGH)") at the high price, of $left_n to judge (at most $(node -p "Math.floor($ERGO_CAP / $RESERVE)") if every run cost its reserve)"
  [ -n "$ERGO_CAP" ] || echo "no Ergo cap approved: set ERGO_CAP (credits)"
  why=$(kbin_why); [ -z "$why" ] || echo "$why"
  exit 0
fi

if [ "$MODE" = --report ]; then
  [ "$done_n" -gt 0 ] || stop "no merged copy under $OUT/judged; run --foreground first"
  runs=$(find "$OUT/judged" -name .ergo-judged -printf '%h\n' | sort | paste -sd, -)
  mkdir -p "$OUT/report"
  node "$BENCH_JS" report --run "$runs" --baseline vanilla --extra-tasks "$(extra_tasks)" --criteria-pack quality --out "$OUT/report/kiro" > "$OUT/report/kiro.log" 2>&1 || stop "report failed (see $OUT/report/kiro.log)"
  say "report over $done_n merged copies (luna and ergo): $OUT/report/kiro"
  exit 0
fi

[ -n "$ERGO_CAP" ] || stop "no Ergo cap approved: set ERGO_CAP (credits); nothing started"
why=$(kbin_why); [ -z "$why" ] || stop "$why; nothing started"
mkdir -p "$OUT/judged" "$OUT/work"
exec 9> "$OUT/lock"; flock -n 9 || stop "another Ergo rejudge of this study is running ($OUT/lock)"
EXTRA=$(extra_tasks)
for rel in $(study_runs); do
  dst=$OUT/judged/$rel
  [ -e "$dst/.ergo-judged" ] && continue
  sp=$(ergo_spent)
  node -e "process.exit($sp + $RESERVE <= $ERGO_CAP ? 0 : 1)" || stop "cap: $sp of $ERGO_CAP credits settled, and one more run is reserved at $RESERVE; nothing more started"
  work=$OUT/work/run
  [ ! -e "$work" ] || rm -r "$work"
  mkdir -p "$work"
  cp -r "$STUDY/$rel/." "$work/"
  node "$SEED_JS" seed "$STUDY/$rel" "$work" gpt-5.6-luna >> "$OUT/judge.log" 2>&1 || stop "seeding luna's replies into the copy of $rel failed (see $OUT/judge.log); nothing more started"
  echo "reserve $rel $RESERVE" >> "$SPEND"
  say "judge $rel: $sp of $ERGO_CAP credits settled"
  rc=0
  nice -n 10 node "$BENCH_JS" judge --run "$work" --judges "$PANEL" --judge-backend kiro --kiro-bin "$KBIN" --allow-small-panel --extra-tasks "$EXTRA" \
    --criteria-pack quality --concurrency 1 --budget-credits "$(calc "$ERGO_CAP - $sp")" >> "$OUT/judge.log" 2>&1 || rc=$?
  real=$(settle "$rel" "$work")
  [ "$rc" = 0 ] || stop "judge exit $rc on $rel, settled at $real credits (see $OUT/judge.log); rerun to resume"
  mkdir -p "$(dirname "$dst")"; mv "$work" "$dst"; : > "$dst/.ergo-judged"
  ! grep -h '"judge":"gpt-5.6-luna"' "$dst"/judge/*/credit-ledger.jsonl 2> /dev/null | grep -q '"cached":false' || stop "luna was called live on $rel (the seeded replies missed the cache), at credits no cap counts; nothing more started"
  node -e "process.exit($real > $RESERVE ? 1 : 0)" || stop "the call on $rel cost $real credits, more than its reserve $RESERVE; settled; nothing more started"
done
say "ergo rejudge done: $(study_runs | wc -l) runs, $(ergo_spent) credits settled"
