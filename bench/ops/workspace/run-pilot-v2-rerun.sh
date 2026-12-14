#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# run-pilot-v2-rerun.sh -- the keep-or-prune pilot rerun on baseline v2 (PAID, owner approved 2026-11-23: option A,
# cap 3,240 counted credits): context:k-orchestrator-shared at quick depth, with the FW-36 role line ("You orchestrate a
# team of specialist agents.") at the start of both arms of every unit task. Control prompts do not change.
#
#   bash $KONDUCTOR_WS/scripts/run-pilot-v2-rerun.sh --plan   # free: the gates and the calls by section, cached and new
#   bash $KONDUCTOR_WS/scripts/run-pilot-v2-rerun.sh          # PAID; safe under setsid nohup, the same command resumes
#
# Run id kp-pilot-3, its own ledger (v2-rerun-ledger.jsonl), and the saved calls of kp-pilot-2 copied in first (never
# overwriting), so the convention control (120 calls) and the dose ladder (120 calls) cost nothing and so do the 10
# kept tasks' checklists. Expected: 215 new calls, 3,225 counted, about 33 real.
# It refuses to start unless: (1) baseline v2 exists (reports/kp-pilot/unit-baselines-v2/.../baseline.json, not a
# draft) and is signed off; (2) Fable's review passed it: reports/kp-pilot-v2/fable-review-passed holds the line
# "tasks-sha256 <hash of the v2 tasks>" (reports/kp-pilot-v2/fable-review-brief.md says how), or the owner passes
# --skip-fable-review; (3) three judge families sit; (4) the controls are all cached; (5) the step fits its cap.
# The first paid run pins the feat/bench-pilot-nk head in reports/kp-pilot-v2/rerun-pinned-commit (logged); a --plan
# reads the head and pins nothing. Own checkout (konductor-plant/.worktrees/kp-v2-rerun); the pilot's checkout and pin
# are not touched. Holds the heavy lock while it spends.
# Env overrides: UNIT_CAP (default 3240; raise only with the owner's approval, 15 per killed call on a resume);
# KP_* as in kp-pilot-lib.sh; V2_BASELINES (the v2 baselines dir); V2_REVIEW_MARK (the review marker file).
#
# Mode `rewrite` (DEBT D-447: run-pilot-v2-rewrite.sh folded in; its launcher name stays in make-launchers.sh FOLDED, so
# `run-pilot-v2-rewrite.sh ARGS` runs `run-pilot-v2-rerun.sh rewrite ARGS` unchanged): the pilot baseline v2 (PAID,
# approved: cap 120 counted credits). It writes again the five tasks both reviews rated BAD (t01, t07, t09, t12, t16;
# workspace reports/pilot-baseline-review-combined-2026-11-23.md) from
# bench/cap/unit-baselines/context-k-orchestrator-shared/rewrite-v2.json. deepseek-3.2 writes and glm-5 reviews (glm-5
# wrote the first tasks), in one batch: write, review, one fix, recheck; a task that still fails is dropped and recorded,
# never fixed by hand. At most 4 calls, each counted at 15 credits or its real cost, whichever is larger (worst case 60);
# the ledger is read before each call and a call that could pass the cap is refused.
#
#   bash $KONDUCTOR_WS/scripts/run-pilot-v2-rewrite.sh --dry-run               # free: the steps, their models, the worst case
#   bash $KONDUCTOR_WS/scripts/run-pilot-v2-rewrite.sh                         # PAID
#   bash $KONDUCTOR_WS/scripts/run-pilot-v2-rewrite.sh --redo t09 [--dry-run]  # PAID: one last try at one v2 task
#   bash $KONDUCTOR_WS/scripts/run-pilot-v2-rewrite.sh --sign-off NAME         # free: signs v2 off (or its draft)
#
# The ten other tasks (t02 to t06, t08, t10, t11, t13, t15) are copied byte for byte, and the mode checks that after the
# run. It reads the signed-off pilot baseline (reports/kp-pilot/unit-baselines/...; never changed) and writes
# reports/kp-pilot/unit-baselines-v2/context-k-orchestrator-shared/baseline.json (or .draft.json when a rewrite was
# dropped), with no sign-off. Own checkout (konductor-plant/.worktrees/kp-v2, pinned in reports/kp-pilot-v2/pinned-commit
# at the first run), own work dir (/var/tmp/konductor-kp-v2; a rerun resumes after the last saved call). Holds the heavy
# lock while it spends. --redo ID writes that task again from rewrite-v2-redo-ID.json: deepseek-3.2 writes, glm-5
# reviews, no fix; a fail drops the task and records it. Two calls (30 counted worst), on the same ledger, so the 120 cap
# covers both runs. It moves v2 aside to baseline.before-redo-ID.json, rewrites from there, and keeps the version (v2 was
# never signed off). The first paid redo pins the feat/bench-pilot-nk head (logged). --sign-off NAME freezes v2 with
# source.signedOffBy; after a drop it freezes the draft (14 tasks). Env overrides: V2_FROM (the baseline to rewrite);
# V2_CAP (at most 120).
set -euo pipefail
# The last header line, which -h prints.
HELP_END=48
: "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"

RUN_ID=kp-pilot-3
FROM_RUN=kp-pilot-2
UNIT_CAP=${UNIT_CAP:-3240}
PIN_MARK="v2 rerun: role line (FW-36)"

# tasks_sha FILE: sha256 of the baseline's tasks (its batches), which a sign-off does not change.
tasks_sha() { node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(require("crypto").createHash("sha256").update(JSON.stringify(b.batches)).digest("hex"))' "$1"; }

# rewrite_main ARGS: the `rewrite` mode, the baseline v2 rewrite (see the header).
rewrite_main() {
  local self dry rc cap lock rewrite from out redo signer dir before
  self=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  dry=0
  rc=0
  cap=${V2_CAP:-120}
  lock=${V2_LOCK:-/var/tmp/konductor-kp-v2.lock}
  from=${V2_FROM:-$KONDUCTOR_WS/reports/kp-pilot/unit-baselines/context-k-orchestrator-shared/baseline.json}
  rewrite=""
  out=""
  redo=""
  signer=""
  dir=""
  before=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1 ;;
      --redo) redo=${2:?--redo needs a task id}; shift ;;
      --sign-off) signer=${2:?--sign-off needs the name of the person who read the tasks}; shift ;;
      -h|--help) sed -n "2,${HELP_END}p" "$0"; return 0 ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  case "$redo" in ''|t[0-9][0-9]) ;; *) echo "--redo takes a task id like t09" >&2; return 64 ;; esac
  case "$cap" in ''|*[!0-9]*) echo "V2_CAP must be a whole number" >&2; return 64 ;; esac
  [ "$cap" -le 120 ] || { echo "V2_CAP $cap is over the 120 the owner approved for the rewrite" >&2; return 64; }
  export KP_WT_NAME=${KP_WT_NAME:-kp-v2}
  export KP_PIN_FILE=${KP_PIN_FILE:-$KONDUCTOR_WS/reports/kp-pilot-v2/pinned-commit}
  export KP_PILOT_WORK=${KP_PILOT_WORK:-/var/tmp/konductor-kp-v2}
  export KP_BASELINES=${KP_BASELINES:-$KONDUCTOR_WS/reports/kp-pilot/unit-baselines-v2}
  # shellcheck source=kp-pilot-lib.sh
  . "$self/kp-pilot-lib.sh"
  kp_setup "v2-rewrite${redo:+-redo-$redo}${signer:+-sign-off}$([ "$dry" = 1 ] && echo -dry || true)"
  dir=$(dirname "$KP_BASELINE")
  # A redo needs code newer than the first rewrite's pin: a dry run reads the head, the first paid redo pins it once.
  if [ -n "$redo" ] && ! grep -qF "v2 redo $redo" "$KP_PIN_FILE.log" 2>/dev/null; then
    if [ "$dry" = 1 ]; then export KP_REF=${KP_REF:-origin/feat/bench-pilot-nk}; echo "dry run: reading the feat/bench-pilot-nk head; the paid redo pins it"
    else kp_repin "v2 redo $redo"; fi
  fi
  kp_refresh
  if [ -n "$signer" ]; then
    # Free: freeze v2 with the reader's name. An unsigned baseline.json becomes the draft first, so one path checks it.
    if [ ! -f "${KP_BASELINE%.json}.draft.json" ]; then
      [ -f "$KP_BASELINE" ] || kp_stop "no v2 at $KP_BASELINE"
      node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).source.signedOffBy?1:0)' "$KP_BASELINE" || kp_stop "$KP_BASELINE is already signed off"
      mv "$KP_BASELINE" "${KP_BASELINE%.json}.draft.json"
    fi
    node "$KP_WT/bench/runner/bench.js" cap unit-author --kind context --unit k-orchestrator-shared --sign-off "$signer" \
      --out "$KP_BASELINE" --work "$KP_WORK/author" --repo-root "$KP_WT" < /dev/null || kp_stop "the sign-off failed (see above); nothing was changed"
    return 0
  fi
  rewrite=$KP_WT/bench/cap/unit-baselines/context-k-orchestrator-shared/rewrite-v2${redo:+-redo-$redo}.json
  [ -f "$rewrite" ] || kp_stop "$rewrite is missing at the pinned commit: delete $KP_PIN_FILE to pin a newer head"
  if [ -n "$redo" ]; then
    before=$dir/baseline.before-redo-$redo.json
    if [ ! -f "$before" ]; then
      [ -f "$KP_BASELINE" ] || kp_stop "no v2 at $KP_BASELINE to redo $redo in"
      node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).source.signedOffBy?1:0)' "$KP_BASELINE" || kp_stop "$KP_BASELINE is signed off; a redo needs a new version instead"
      # The dry run reads v2 where it is; the paid run moves it aside first, so the rerun never reads the old task.
      if [ "$dry" = 1 ]; then before=$KP_BASELINE; else mv "$KP_BASELINE" "$before"; echo "moved v2 aside: $before"; fi
    fi
    from=$before
  fi
  [ -f "$from" ] || kp_stop "no baseline to rewrite at $from"
  [ "$dry" = 1 ] || kp_creds
  local -a cmd=(node "$KP_WT/bench/runner/bench.js" cap unit-author --kind context --unit k-orchestrator-shared
    --rewrite "$rewrite" --from "$from" --out "$KP_BASELINE" --work "$KP_WORK/author" --ledger "$KP_WORK/author-ledger.jsonl"
    --kiro-bin "$KP_BIN" --repo-root "$KP_WT" --cap "$cap")
  [ -n "${KP_AUTH_DB:-}" ] && cmd+=(--auth-db "$KP_AUTH_DB")
  # KP_KIRO_SHA: only a test sets it (the fake kiro-cli's sha256); unset, cap unit-author checks the lib.sh pin (D-312).
  [ -n "${KP_KIRO_SHA:-}" ] && cmd+=(--kiro-sha "$KP_KIRO_SHA")
  if [ "$dry" = 1 ]; then
    "${cmd[@]}" --dry-run < /dev/null
    echo "dry run done; the paid command is: bash $KONDUCTOR_WS/scripts/run-pilot-v2-rewrite.sh${redo:+ --redo $redo}"
    return 0
  fi
  kp_heavy_lock
  exec 9>"$lock"
  flock -x 9
  # Under this lock no call of ours runs, so a scratch HOME left in the work dir is from a killed run and still holds a
  # sign-in copy: remove it before the first call.
  kp_sweep "$KP_WORK/author"
  echo "PAID: the pilot baseline v2 ${redo:+redo of $redo}${redo:-rewrite}, cap $cap counted credits on the shared ledger"
  "${cmd[@]}" < /dev/null || rc=$?
  # Exit 2 is also bench's exit for an error, so a drop is read from the draft file, not from the code alone.
  out=$KP_BASELINE
  if [ "$rc" = 2 ]; then
    out=${KP_BASELINE%.json}.draft.json
    [ -f "$out" ] || rc=1
  fi
  if [ "$rc" = 0 ] || [ "$rc" = 2 ]; then
    # The kept tasks must be the same bytes as in the signed-off baseline.
    node -e '
      const fs = require("fs"); const [from, to] = process.argv.slice(1).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
      const by = (b) => new Map(b.batches.flatMap((x) => x.tasks.map((t) => [t.id, JSON.stringify(t, null, 2)])));
      const [a, b] = [by(from), by(to)]; const bad = to.source.kept.filter((id) => a.get(id) !== b.get(id));
      if (bad.length) { console.error(`STOP: kept tasks differ from the signed-off baseline: ${bad.join(", ")}`); process.exit(1); }
      console.log(`kept ${to.source.kept.length} tasks byte for byte; rewritten: ${to.source.rewritten.join(", ") || "none"}; dropped now: ${to.source.dropped.map((d) => d.id).join(", ")}`);
    ' "$from" "$out" || rc=1
  fi
  if [ "$rc" = 0 ] && [ -n "$redo" ]; then echo "next (free): Fable reads $redo again in $out, then the review mark and the sign-off (--sign-off NAME)"
  elif [ "$rc" = 0 ]; then echo "next (free): Fable reads $out with reports/kp-pilot-v2/fable-review-brief.md, then a person who did not write the tasks signs it off"
  elif [ "$rc" = 2 ] && [ -n "$redo" ]; then echo "$redo failed its last try and is dropped (source.dropped): v2 has 14 tasks in $out; next: the review mark and --sign-off NAME"
  elif [ "$rc" = 2 ]; then echo "a rewrite was dropped: read $out (source.dropped); the owner decides what replaces it"
  else echo "stopped (exit $rc); the same command resumes it"; fi
  echo "ledger: $KP_WORK/author-ledger.jsonl; log: $KP_LOGDIR/run.log"
  return "$rc"
}

main() {
  local self dry skip rc plan ledger pin rec mark want got
  self=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  dry=0
  skip=0
  rc=0
  plan=""
  want=""
  got=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --plan|--dry-run) dry=1 ;;
      --skip-fable-review) skip=1 ;;
      -h|--help) sed -n "2,${HELP_END}p" "$0"; return 0 ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  case "$UNIT_CAP" in ''|*[!0-9]*) echo "UNIT_CAP must be a whole number" >&2; return 64 ;; esac
  export KP_WT_NAME=${KP_WT_NAME:-kp-v2-rerun}
  export KP_PIN_FILE=${KP_PIN_FILE:-$KONDUCTOR_WS/reports/kp-pilot-v2/rerun-pinned-commit}
  export KP_BASELINES=${V2_BASELINES:-$KONDUCTOR_WS/reports/kp-pilot/unit-baselines-v2}
  mark=${V2_REVIEW_MARK:-$KONDUCTOR_WS/reports/kp-pilot-v2/fable-review-passed}
  # shellcheck source=kp-pilot-lib.sh
  . "$self/kp-pilot-lib.sh"
  kp_setup "v2-rerun$([ "$dry" = 1 ] && echo -plan || true)"
  pin=$KP_PIN_FILE
  ledger=$KP_WORK/v2-rerun-ledger.jsonl
  rec=$KP_WORK/runs/$RUN_ID/stage-4/context-k-orchestrator-shared.json

  # --- gate 0: the v2 baseline and Fable's review, before any checkout or call ---
  [ -f "$KP_BASELINE" ] || kp_stop "no baseline v2 at $KP_BASELINE: run scripts/run-pilot-v2-rewrite.sh first$([ -f "${KP_BASELINE%.json}.draft.json" ] && echo " (only a draft exists: a rewrite was dropped)" || true)"
  want=$(tasks_sha "$KP_BASELINE")
  if [ "$skip" = 1 ]; then
    echo "gate 0, Fable review: SKIPPED by --skip-fable-review (the owner's call)"
  else
    got=$( [ -f "$mark" ] && sed -n 's/^tasks-sha256 \([0-9a-f]\{64\}\)$/\1/p' "$mark" | head -n 1 || true)
    [ -n "$got" ] || kp_stop "no Fable review mark at $mark: run the review in reports/kp-pilot-v2/fable-review-brief.md, or pass --skip-fable-review"
    [ "$got" = "$want" ] || kp_stop "the Fable review mark is for other tasks ($got), not this v2 ($want): review the current v2"
    echo "gate 0, Fable review passed these tasks: PASS"
  fi

  # The role-line code is on the branch head. A --plan reads the head and pins nothing; the first paid run pins it.
  if ! grep -qF "$PIN_MARK" "$pin.log" 2>/dev/null; then
    if [ "$dry" = 1 ]; then
      export KP_REF=${KP_REF:-origin/feat/bench-pilot-nk}
      echo "plan: reading the feat/bench-pilot-nk head; the paid run pins it"
    else
      kp_repin "$PIN_MARK"
    fi
  fi
  kp_refresh
  grep -q "'role-line'" "$KP_WT/bench/runner/lib/cli-flags.js" || kp_stop "the commit in $KP_WT has no --role-line; delete $pin and its log to pin a newer head"
  [ "$dry" = 1 ] || kp_creds
  # The saved calls of the last run: controls and kept tasks are read back, never paid again. Judgments are made again
  # from the saved judge replies, so none is copied.
  if [ -d "$KP_WORK/runs/$FROM_RUN/calls" ]; then
    mkdir -p "$KP_WORK/runs/$RUN_ID"
    cp -a -n "$KP_WORK/runs/$FROM_RUN/calls" "$KP_WORK/runs/$RUN_ID/" 2>/dev/null || cp -a --update=none "$KP_WORK/runs/$FROM_RUN/calls" "$KP_WORK/runs/$RUN_ID/"
    echo "cache: the saved calls of $FROM_RUN copied into $RUN_ID (no file overwritten)"
  else
    echo "cache: no $KP_WORK/runs/$FROM_RUN/calls, so every call is new (gate 4 fails)"
  fi
  local -a vars=(KP_PILOT_WORK="$KP_WORK" KP_KIRO_BIN="$KP_BIN" KP_BASELINES="$KP_BASE_DIR" KP_PILOT_RUN="$RUN_ID" KP_PILOT_LEDGER="$ledger" KP_ROLE_LINE=1)

  # --- gates 1 to 5, from the run's own dry run (no call made) ---
  plan=$(env "${vars[@]}" bash "$KP_WT/bench/cap/pilot/run-pilot.sh" --dry-run --cap "$UNIT_CAP" < /dev/null) || kp_stop "the run's dry run failed; no call was made"
  printf '%s\n' "$plan"
  local signed=FAIL panel=FAIL cached=FAIL fits=FAIL role=FAIL
  if printf '%s\n' "$plan" | grep -q '^baseline fresh, signed off by ' && ! printf '%s\n' "$plan" | grep -q 'signed off by nobody yet'; then signed=PASS; fi
  if printf '%s\n' "$plan" | grep -q 'judges qwen3-coder-next, gpt-5.6-luna, grok-4.7$'; then panel=PASS; fi
  if printf '%s\n' "$plan" | grep -q '^  convention control: .* 0 new' && printf '%s\n' "$plan" | grep -q '^  dose ladder: .* 0 new'; then cached=PASS; fi
  if printf '%s\n' "$plan" | grep -q '^  this step: .*: fits$'; then fits=PASS; fi
  if printf '%s\n' "$plan" | grep -q '^  role line for both arms of each unit task: '; then role=PASS; fi
  echo "gate 1, baseline v2 fresh and signed off: $signed"
  echo "gate 2, three judge families seated:      $panel"
  echo "gate 3, role line on both unit arms:      $role"
  echo "gate 4, controls all cached:              $cached"
  echo "gate 5, this step fits its cap:           $fits"
  if [ "$signed$panel$role$cached$fits" != PASSPASSPASSPASSPASS ] || printf '%s\n' "$plan" | grep -q '^would stop before the first call'; then
    kp_stop "not started: a gate failed (see the lines above); no call was made"
  fi
  if [ "$dry" = 1 ]; then
    echo "plan done; the paid command is: bash $KONDUCTOR_WS/scripts/run-pilot-v2-rerun.sh$([ "$skip" = 1 ] && echo ' --skip-fable-review' || true)"
    return 0
  fi
  kp_heavy_lock
  echo "PAID: the pilot rerun on baseline v2, cap $UNIT_CAP counted credits"
  env "${vars[@]}" bash "$KP_WT/bench/cap/pilot/run-pilot.sh" --cap "$UNIT_CAP" < /dev/null || rc=$?
  echo "ledger: $ledger; log: $KP_LOGDIR/run.log"
  [ "$rc" = 0 ] || { echo "the run stopped (exit $rc); the same command resumes it (a killed call needs UNIT_CAP 15 higher)"; return "$rc"; }
  cp "$rec" "$KP_LOGDIR/record.json"
  cp "${rec%.json}.md" "$KP_LOGDIR/record.md"
  echo "done: the record is $rec (copy in $KP_LOGDIR); next: a person reads it and signs the verdict off"
}

if [ "${1:-}" = rewrite ]; then
  shift
  rewrite_main "$@"
else
  main "$@"
fi
