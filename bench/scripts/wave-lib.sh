# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=bash
# Sourced by the wave entry scripts (pilot-wave.sh, plant-wave.sh): the two output helpers they both need (DEBT D-216).
#   stop MSG...   print "STOP: MSG" on stderr and exit 1
#   say MSG...    print MSG on stdout

stop() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
