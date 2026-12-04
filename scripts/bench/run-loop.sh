#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# The Quickstart loop as a script, for a long run that nobody watches. It asks `next` for the next job, runs the
# command `next` prints, and stops at `done`, at a `stop`, at a job that does not exit 0 or 3, or when `next` names
# the same job twice with no progress. It then writes the report. It is PAID unless OPTS holds `--provider stub`.
#
#   SKILLS=a,b RUN=r1 MAX_USD=30 MAX_MINUTES=600 OPTS="--config my-settings.json" scripts/bench/run-loop.sh
#
# Run it again to resume: finished work stays on disk. A restarted run starts a new MAX_MINUTES clock.
#
# Bash reads a script as it runs it, so an edit to this file during a run would change what the run reads next.
# The whole body is one function, read in full before it starts, and `exit` ends the file there, so an edit made
# during a run cannot reach that run.

run_loop() {
  set -u
  local skills="${SKILLS:?set SKILLS, for example SKILLS=convention-control}"
  local run="${RUN:?set RUN, the run id}"
  local max_usd="${MAX_USD:?set MAX_USD, the spend limit of this run}"
  local max_minutes="${MAX_MINUTES:?set MAX_MINUTES, the time limit of this run}"
  local opts="${OPTS:-}"
  local bench
  bench="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bench.js"

  local start line previous="" code
  start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  echo "=== run $run start $start"
  while true; do
    # shellcheck disable=SC2086 # opts holds separate flags on purpose
    line=$(node "$bench" next --skills "$skills" --run "$run" --max-usd "$max_usd" \
      --max-minutes "$max_minutes" --started-at "$start" $opts)
    code=$?
    echo "$line"
    if [ "$code" != 0 ]; then
      echo "NEXT EXIT $code"
      break
    fi
    case "$line" in
      *'"next":"done"'*) break ;;
      *'"next":"stop"'*)
        echo "STOP $line"
        break
        ;;
    esac
    if [ "$line" = "$previous" ]; then
      echo "NO PROGRESS: next named the same job again"
      break
    fi
    previous=$line
    printf '%s' "$line" | node -e 'const step = JSON.parse(require("fs").readFileSync(0, "utf8"));
if (!Array.isArray(step.command) || step.command.length === 0) {
  console.error("next named a job with no command to run");
  process.exit(2);
}
process.exit(require("child_process").spawnSync(step.command[0], step.command.slice(1), { stdio: "inherit" }).status ?? 1);'
    code=$?
    # Exit 3 is "partial": the work made is kept and the next pass picks up the rest.
    if [ "$code" = 3 ]; then
      echo "JOB PARTIAL 3, continuing"
    elif [ "$code" != 0 ]; then
      echo "JOB EXIT $code"
      break
    fi
  done
  # shellcheck disable=SC2086
  node "$bench" report --skills "$skills" --run "$run" $opts
  echo "=== run $run end $(date -u +%Y-%m-%dT%H:%M:%SZ)"
}

run_loop
exit $?
