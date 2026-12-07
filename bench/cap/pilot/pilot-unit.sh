#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Sourced by author-baseline.sh and run-pilot.sh: the unit they work on (--kind and --unit) and its default folders.
# The default unit is the first pilot, context:k-orchestrator-shared, whose work dir and run id are the old ones.

PILOT_DEFAULT_KIND=context
PILOT_DEFAULT_UNIT=k-orchestrator-shared

# pilot_unit_pick: with the caller's `kind` and `unit` both empty, sets the default unit; with only one given, or a bad
# one, returns 64 (usage). Sets `kind` and `unit` in the caller (the scripts declare them local).
pilot_unit_pick() {
  if [ -z "$kind$unit" ]; then kind=$PILOT_DEFAULT_KIND; unit=$PILOT_DEFAULT_UNIT; fi
  if [ -z "$kind" ] || [ -z "$unit" ]; then echo "--kind and --unit go together (or neither, for $PILOT_DEFAULT_KIND:$PILOT_DEFAULT_UNIT)" >&2; return 64; fi
  pilot_unit_check "$kind" "$unit"
}

# pilot_unit_check KIND UNIT: returns 64 (usage) unless KIND is agent, sop or context and UNIT is one plain word.
pilot_unit_check() {
  case "$1" in agent|sop|context) ;; *) echo "--kind must be agent, sop or context (got '$1')" >&2; return 64 ;; esac
  case "$2" in ''|*[!A-Za-z0-9._-]*) echo "--unit must be one plain word of letters, digits, dot, dash or underscore (got '$2')" >&2; return 64 ;; esac
}

# pilot_unit_work KIND UNIT: the default work dir (KP_PILOT_WORK overrides it in the scripts).
pilot_unit_work() {
  if [ "$1:$2" = "$PILOT_DEFAULT_KIND:$PILOT_DEFAULT_UNIT" ]; then echo /var/tmp/konductor-kp-pilot; else echo "/var/tmp/konductor-kp-$1-$2"; fi
}

# pilot_unit_run KIND UNIT: the default run id (KP_PILOT_RUN overrides it in the scripts).
pilot_unit_run() {
  if [ "$1:$2" = "$PILOT_DEFAULT_KIND:$PILOT_DEFAULT_UNIT" ]; then echo kp-pilot-1; else echo "kp-$1-$2-1"; fi
}
