#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# The Quickstart loop as a script, for a long run that nobody watches. It asks `next` for the next job, runs the
# command `next` prints, and repeats until `next` says done or stop, or a check below ends the loop. It then writes
# the report. It is PAID unless OPTS holds `--provider stub`.
#
#   SKILLS=a,b RUN=r1 MAX_USD=50 MAX_MINUTES=600 OPTS="--config /abs/path/my-settings.json" scripts/bench/run-loop.sh
#
# The script runs from the repository root, so a relative path in OPTS is read from there. Run it again to resume:
# finished work stays on disk. A restarted run starts a new MAX_MINUTES clock.
#
# A trusted label needs both controls, so convention-control and dose-ladder are added to a SKILLS that names a skill,
# as `plan` adds them. NO_CONTROLS=1 runs the named skills alone.
#
# Exit status, so a watcher can tell the outcomes apart:
#   0   done: every job finished and the report was written
#   1   a required setting (SKILLS, RUN, MAX_USD, MAX_MINUTES) is missing, or MAX_PASSES is not a whole number from
#       1 to 999999999; nothing ran
#   10  stop: `next` stopped on a spend or time limit, or refused the plan
#   11  `next` failed without a stop (for example a usage error), or printed nothing or a line that is not JSON
#   12  no progress: `next` named the same job twice
#   13  a job failed: it exited with a status other than 0 or 3, could not start or was killed, or `next` named a
#       job with no command
#   14  the script is not inside a benchmark checkout (no scripts/bench/job.js above it)
#   15  done, but partial: a judgment is blocked by the provider and no job can finish it; the report names it
#   16  the loop ended done or partial (0 or 15), but writing the report failed; any other status is kept
#   17  pass limit: MAX_PASSES passes were made and work is left; restart to continue
#
# Every status line the script writes starts with `=== run <id>`, the reason a job could not start included. The
# JSON lines of `next` and `report`, and a job's own output, are printed as they are.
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
  case "$max_passes" in
    # Ten digits or more is refused, so the value stays inside what `[ -ge ]` can compare.
    *[!0-9]* | 0* | ??????????*)
      echo "MAX_PASSES must be a whole number from 1 to 999999999, got '$max_passes'" >&2
      return 1
      ;;
  esac

  # The job commands `next` prints are relative to the repository root, so the loop runs from there. The root is
  # found from the script's real path, so a symlink to it works too.
  local script root
  script="$(readlink -f "${BASH_SOURCE[0]}")"
  root="$(cd "$(dirname "$script")/../.." && pwd)"
  if [ ! -f "$root/scripts/bench/job.js" ]; then
    echo "run-loop.sh must stay in scripts/bench of a benchmark checkout; no scripts/bench/job.js under $root" >&2
    return 14
  fi
  cd "$root" || return 14

  local start line previous="" code final=0 passes=0 why_file
  why_file=$(mktemp)
  # The path is expanded now, so the trap still has it after the function returns or when a signal ends the script.
  # shellcheck disable=SC2064
  trap "rm -f '$why_file'" EXIT
  start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  echo "=== run $run start $start"
  # A trusted label needs both controls, so they are added to a selection that names a skill, unless NO_CONTROLS=1.
  # A control is added only when the repository the run reads (--root in OPTS, else this checkout) has it, by the
  # same test `plan` makes: its baseline folder under scripts/bench/controls/, and the dose ladder file.
  if [ "${NO_CONTROLS:-0}" != 1 ]; then
    local name read_root="$root" take_root=0 has_skill=0 added=""
    # shellcheck disable=SC2086 # opts holds separate flags on purpose
    for name in $opts; do
      if [ "$take_root" = 1 ]; then
        read_root="$name"
        take_root=0
      elif [ "$name" = --root ]; then
        take_root=1
      else
        case "$name" in --root=*) read_root="${name#--root=}" ;; esac
      fi
    done
    for name in ${skills//,/ }; do
      case "$name" in convention-control | dose-ladder) ;; *) has_skill=1 ;; esac
    done
    if [ "$has_skill" = 1 ]; then
      for name in convention-control dose-ladder; do
        case ",$skills," in *",$name,"*) continue ;; esac
        if [ "$name" = dose-ladder ]; then
          [ -f "$read_root/scripts/bench/controls/dose-ladder-v1.json" ] || continue
        else
          [ -d "$read_root/scripts/bench/controls/$name" ] || continue
        fi
        skills="$skills,$name"
        added="$added $name"
      done
    fi
    if [ -n "$added" ]; then
      echo "=== run $run added the controls$added; NO_CONTROLS=1 leaves them out"
    fi
  fi
  while true; do
    if [ "$passes" -ge "$max_passes" ]; then
      echo "=== run $run pass limit: $max_passes passes made, restart to continue"
      final=17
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
    if [ -z "$line" ]; then
      echo "=== run $run next printed nothing"
      final=11
      break
    fi
    case "$line" in
      *'"next":"done"'*)
        case "$line" in *'"status":"partial"'*) final=15 ;; esac
        break
        ;;
    esac
    if [ "$line" = "$previous" ]; then
      echo "=== run $run no progress: next named the same job again"
      final=12
      break
    fi
    previous=$line
    # The reason a job does not run is written to a file of its own, so the job keeps stdout and the reason
    # becomes one `=== run <id>` line. The file is emptied first, so a job that exits 21 to 24 itself is not read as
    # one of these reasons.
    : >"$why_file"
    printf '%s' "$line" | WHY_FILE="$why_file" node -e 'const fs = require("fs");
const say = (text, code) => {
  fs.writeFileSync(process.env.WHY_FILE, text);
  process.exit(code);
};
let step;
try {
  step = JSON.parse(fs.readFileSync(0, "utf8"));
} catch {
  say("next printed a line that is not JSON", 21);
}
if (!Array.isArray(step?.command) || step.command.length === 0) say("next named a job with no command to run", 22);
const result = require("child_process").spawnSync(step.command[0], step.command.slice(1), { stdio: "inherit" });
if (result.error) say(`the job could not start: ${result.error.message}`, 23);
if (result.signal) say(`the job was killed by ${result.signal}`, 24);
process.exit(result.status ?? 1);'
    code=$?
    case "$code" in
      0) ;;
      # Exit 3 is "partial": the work made is kept and the next pass picks up the rest.
      3) echo "=== run $run job partial 3, continuing" ;;
      21)
        [ -s "$why_file" ] || {
          echo "=== run $run job exit $code"
          final=13
          break
        }
        echo "=== run $run $(cat "$why_file")"
        final=11
        break
        ;;
      22 | 23 | 24)
        [ -s "$why_file" ] || {
          echo "=== run $run job exit $code"
          final=13
          break
        }
        echo "=== run $run $(cat "$why_file")"
        final=13
        break
        ;;
      *)
        echo "=== run $run job exit $code"
        final=13
        break
        ;;
    esac
  done
  # shellcheck disable=SC2086
  if ! node scripts/bench/bench.js report --skills "$skills" --run "$run" $opts; then
    echo "=== run $run report failed"
    # A failed report must not hide why the loop ended, so 16 replaces only a done or partial ending.
    if [ "$final" = 0 ] || [ "$final" = 15 ]; then final=16; fi
  fi
  echo "=== run $run end $(date -u +%Y-%m-%dT%H:%M:%SZ) status $final"
  return "$final"
}

run_loop; exit $?
