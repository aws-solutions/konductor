#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# The Quickstart loop as a script, for a long run that nobody watches. It asks `next` for the next job, runs the
# command `next` prints, and repeats until `next` says done or stop, or a check below ends the loop. It then writes
# the report. It is PAID unless OPTS holds `--provider stub`.
#
#   SKILLS=a,b RUN=r1 MAX_USD=30 MAX_MINUTES=600 OPTS="--config my-settings.json" scripts/bench/run-loop.sh
#
# Run it again to resume: finished work stays on disk. A restarted run starts a new MAX_MINUTES clock.
#
# Exit status, so a watcher can tell the outcomes apart:
#   0   done: every job finished
#   1   a required setting (SKILLS, RUN, MAX_USD, MAX_MINUTES) is missing; nothing ran
#   10  stop: `next` stopped on a spend or time limit, or refused the plan
#   11  `next` failed without a stop, for example a usage error
#   12  no progress: `next` named the same job twice, or MAX_PASSES passes were made
#   13  a job failed: it exited with a status other than 0 or 3, or `next` named a job with no command
#   14  the script is not inside a benchmark checkout (no scripts/bench/job.js above it)
#
# Bash reads a script as it runs it, so an edit to this file during a run would change what the run reads next. The
# whole body is one function, and the call and the `exit` share the last line, so bash has read every line before
# the run starts and an edit made during a run cannot reach it.

run_loop() {
  set -u
  # OPTS is split into words below; no word is ever meant as a file pattern.
  set -f
  local skills="${SKILLS:?set SKILLS, for example SKILLS=convention-control}"
  local run="${RUN:?set RUN, the run id}"
  local max_usd="${MAX_USD:?set MAX_USD, the spend limit of this run}"
  local max_minutes="${MAX_MINUTES:?set MAX_MINUTES, the time limit of this run}"
  local opts="${OPTS:-}"
  local max_passes="${MAX_PASSES:-12}"

  # The job commands `next` prints are relative to the repository root, so the loop runs from there.
  local root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
  if [ ! -f "$root/scripts/bench/job.js" ]; then
    echo "run-loop.sh must stay in scripts/bench of a benchmark checkout; no scripts/bench/job.js under $root" >&2
    return 14
  fi
  cd "$root" || return 14

  local start line previous="" code final=0 passes=0
  start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  echo "=== run $run start $start"
  while true; do
    if [ "$passes" -ge "$max_passes" ]; then
      echo "=== run $run no progress: $max_passes passes made"
      final=12
      break
    fi
    passes=$((passes + 1))
    # shellcheck disable=SC2086 # opts holds separate flags on purpose
    line=$(node scripts/bench/bench.js next --skills "$skills" --run "$run" --max-usd "$max_usd" \
      --max-minutes "$max_minutes" --started-at "$start" $opts)
    code=$?
    echo "$line"
    # `next` exits 1 on a stop, so the stop is read before the exit status.
    case "$line" in
      *'"next":"stop"'*)
        echo "=== run $run STOP $line"
        final=10
        break
        ;;
    esac
    if [ "$code" != 0 ]; then
      echo "=== run $run next exit $code"
      final=11
      break
    fi
    case "$line" in *'"next":"done"'*) break ;; esac
    if [ "$line" = "$previous" ]; then
      echo "=== run $run no progress: next named the same job again"
      final=12
      break
    fi
    previous=$line
    printf '%s' "$line" | node -e 'const step = JSON.parse(require("fs").readFileSync(0, "utf8"));
if (!Array.isArray(step.command) || step.command.length === 0) {
  console.error("next named a job with no command to run");
  process.exit(2);
}
const result = require("child_process").spawnSync(step.command[0], step.command.slice(1), { stdio: "inherit" });
if (result.error) console.error(`the job could not start: ${result.error.message}`);
else if (result.signal) console.error(`the job was killed by ${result.signal}`);
process.exit(result.status ?? 1);'
    code=$?
    # Exit 3 is "partial": the work made is kept and the next pass picks up the rest.
    if [ "$code" = 3 ]; then
      echo "=== run $run job partial 3, continuing"
    elif [ "$code" != 0 ]; then
      echo "=== run $run job exit $code"
      final=13
      break
    fi
  done
  # shellcheck disable=SC2086
  node scripts/bench/bench.js report --skills "$skills" --run "$run" $opts
  echo "=== run $run end $(date -u +%Y-%m-%dT%H:%M:%SZ) status $final"
  return "$final"
}

run_loop; exit $?
