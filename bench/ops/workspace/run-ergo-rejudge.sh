#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Ergo's judging of a finished study, after the study's own judge step (luna on opencode, in USD) is done. Ergo is parked on
# opencode (bench/plugins/opencode/judge-models.json) and judges on kiro-cli, whose spend is in credits, and one results folder keeps
# one backend. One judge is a small panel for the bench (it needs three families), so the pass takes --allow-small-panel and its
# scores are NO DATA on their own; the report merges them with the study's luna replies later. So every finished run is copied, judged by amazon-ergo alone on the pinned kiro-cli 3.7.0, and only the copy's judge
# folder is kept, under OUT. The study's own runs and judge results are never written.
#   STUDY=<the rerun folder, e.g. /var/tmp/konductor-bench-<sha12>/rerun> bash run-ergo-rejudge.sh [--plan]
#   ERGO_CAP=<credits> STUDY=... bash run-ergo-rejudge.sh --foreground      (PAID; owner terminal; needs the owner's own cap)
# One call a run. Measured price of an Ergo call: 0.94 to 5.11 credits (panel test 2026-12-05); the cap check counts every call at 15
# (its worst case) before it starts, so the job stops while 15 credits of cap are left to a call. Resumable: a judged run is skipped.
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
CALL_WORST=15; CALL_LOW=0.94; CALL_HIGH=5.11
MODE=--plan
[ "${1:-}" = --foreground ] && MODE=--foreground
{ [ $# -eq 0 ] || [ "$1" = --plan ] || [ "$1" = --foreground ]; } || { echo "usage: bash $0 [--plan | --foreground]"; exit 64; }

[ -n "$STUDY" ] && [ -d "$STUDY" ] || stop "STUDY must be the study's rerun folder (it holds the finished runs, r*.done)"
# runs: every finished run as BATCH/TASK/ARM/rN relative to STUDY, one a line.
study_runs() { find "$STUDY" -name 'r*.done' 2> /dev/null | sed "s#^$STUDY/##; s#\\.done\$##" | sort; }
# extra_tasks: the task folders of the pack, as the study's own judge step passes them.
extra_tasks() { node -p "require('$R/bench/suites/pack.json').extraTasks.map((d) => '$R/bench/' + d).join(',')"; }
# spent: credits counted so far in OUT, an unknown or missing cost at CALL_WORST.
ergo_spent() {
  [ -d "$OUT/judged" ] || { echo 0; return; }
  find "$OUT/judged" -name credit-ledger.jsonl -print0 | xargs -0 -r cat | node -e '
    let t = 0; for (const l of require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean)) { const e = JSON.parse(l); if (e.kind !== "judge") continue; t += Number(e.credits) > 0 ? Number(e.credits) : '"$CALL_WORST"'; } console.log(t)'
}
kbin_why() { { [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; } || echo "$KBIN is not the pinned kiro-cli 3.7.0 (sha256 ${KBIN_PIN:0:12})"; }

n=$(study_runs | wc -l)
[ "$n" -gt 0 ] || stop "no finished run under $STUDY"
done_n=$(find "$OUT/judged" -name '.ergo-judged' 2> /dev/null | wc -l)
left_n=$((n - done_n))

if [ "$MODE" = --plan ]; then
  echo "ergo rejudge of $STUDY: $n finished runs, $done_n judged, $left_n to judge, one amazon-ergo call each, on kiro-cli 3.7.0 (credits), results under $OUT"
  echo "price: $(calc "Math.round($left_n * $CALL_LOW)") to $(calc "Math.round($left_n * $CALL_HIGH)") credits at the measured 0.94 to 5.11 a call; counted at $CALL_WORST a call for the cap: $(calc "$left_n * $CALL_WORST") credits; ERGO_CAP ${ERGO_CAP:-not set}"
  [ -n "$ERGO_CAP" ] || echo "no Ergo cap approved: set ERGO_CAP (credits)"
  why=$(kbin_why); [ -z "$why" ] || echo "$why"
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
  node -e "process.exit($sp + $CALL_WORST <= $ERGO_CAP ? 0 : 1)" || stop "cap: $sp of $ERGO_CAP credits counted, and one more call may cost up to $CALL_WORST; nothing more started"
  work=$OUT/work/run
  [ ! -e "$work" ] || rm -r "$work"
  mkdir -p "$work"
  cp -r "$STUDY/$rel/." "$work/"
  [ ! -e "$work/judge" ] || rm -r "$work/judge"   # the study's own (opencode) judge results stay out of the Ergo pass
  say "judge $rel: $sp of $ERGO_CAP credits counted"
  rc=0
  nice -n 10 node "$BENCH_JS" judge --run "$work" --judges amazon-ergo --judge-backend kiro --kiro-bin "$KBIN" --allow-small-panel --extra-tasks "$EXTRA" \
    --criteria-pack quality --concurrency 1 --budget-credits "$(calc "$ERGO_CAP - $sp")" >> "$OUT/judge.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "judge exit $rc on $rel (see $OUT/judge.log); rerun to resume"
  mkdir -p "$dst"; mv "$work/judge" "$dst/judge"; : > "$dst/.ergo-judged"
  rm -r "$work"
done
say "ergo rejudge done: $(study_runs | wc -l) runs, $(ergo_spent) credits counted"
