#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-explain-probe.sh: the paid explain probe of reports/judge-disagreement-2026-11-30.md. Owner terminal only; the owner
# approves the cap before the paid step.
#
#   bash run-explain-probe.sh --plan   free: the 21 calls (7 runs x 3 judges, 10 disputed items), the USD estimate from the
#                                      runs' own ledgers, the checks; no write
#   bash run-explain-probe.sh          PAID (USD, cap EXPLAIN_CAP 1.00): each judge answers its items again on the exact bundle
#                                      it saw in the blind rejudge, with a short reason per verdict; about 7 minutes, foreground
#
# The blind runs under ROOT are only read. Replies, the ledger and explain.md go to OUT; a rerun resumes and repeats no
# finished call. Before every call (a retry included) the USD spent in OUT plus RESERVE must stay within EXPLAIN_CAP.
# The step holds OWN_LOCK, the lock of the other prompt-fix steps, so it never runs beside them.
# Test overrides: R, ROOT, OUT, ITEMS (an item list file), OWN_LOCK, HOST_CHECK=0 (no AWS check), EXPLAIN_JUDGE_CMD (a stub judge).
set -u -o pipefail

# A test override needs a test OWN_LOCK, so a stub run never takes the owner's real study lock (DEBT D-332).
REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in R ROOT OUT ITEMS EXPLAIN_JUDGE_CMD; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock; set OWN_LOCK too (D-332)" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 (a test override) without a test OWN_LOCK (D-332)" >&2; exit 2; fi
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
ROOT=${ROOT:-/var/tmp/konductor-prompt-fix-v4/followup/blind/runs}
OUT=${OUT:-/var/tmp/konductor-prompt-fix-v4/followup/explain}
EXPLAIN_CAP=${EXPLAIN_CAP:-1.00}
RESERVE=${RESERVE:-0.03}
PROFILE=${AWS_PROFILE_NAME:-default}
OWN_LOCK=${OWN_LOCK:-$REAL_LOCK}
HOST_CHECK=${HOST_CHECK:-1}
JS=$R/bench/ops/judge-explain/explain.js
ITEMS=${ITEMS:-$R/bench/ops/judge-explain/items-2026-11-30.json}

stop() { echo "explain probe: STOP: $*" >&2; exit 1; }
usage() { echo "usage: bash $0 [--plan]"; exit 64; }
lock_free() { [ ! -e "$OWN_LOCK" ] || (exec 8> "$OWN_LOCK" && flock -n 8); }

MODE=paid
case "${1:-}" in --plan) MODE=plan ;; "") ;; *) usage ;; esac
[ -d "$ROOT" ] || stop "no blind runs at $ROOT"
case "$OUT/" in "$ROOT"/*) stop "OUT must not be under the blind runs ($ROOT)" ;; esac

if [ "$MODE" = plan ]; then
  node "$JS" plan "$ROOT" "$ITEMS" || stop "the plan failed"
  echo "cap: USD $EXPLAIN_CAP, reserve USD $RESERVE before each call; output $OUT"
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (a paid start would refuse)"; fi
  [ "$HOST_CHECK" = 0 ] && exit 0
  if aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (refresh it)"; fi
  exit 0
fi

if [ "$HOST_CHECK" != 0 ]; then
  aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || stop "AWS profile $PROFILE is missing or expired; refresh it and rerun"
fi
exec 9> "$OWN_LOCK"
flock -n 9 || stop "another prompt-fix step holds $OWN_LOCK; nothing started"
mkdir -p "$OUT"
EXPLAIN_PROFILE=$PROFILE node "$JS" run "$ROOT" "$OUT" "$EXPLAIN_CAP" "$RESERVE" "$ITEMS"
