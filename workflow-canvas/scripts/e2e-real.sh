#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
#
# Runs the Playwright tests against the real server, `konductor flow view`, on the temporary project that
# scripts/real-server.sh makes.
#
# Usage: scripts/e2e-real.sh <path to the konductor binary> [playwright arguments]
#
# The launch code of the server works once and for 60 seconds, so Playwright starts as soon as the server prints its
# address, and gets the code from WC_LAUNCH_CODE. The project is thrown away, so WC_SCRATCH_PROJECT=1 lets the
# `editing` project save to it, after `functional`, as it does to the stub.
set -euo pipefail

bin=$(realpath "${1:?usage: scripts/e2e-real.sh <path to the konductor binary> [playwright arguments]}")
shift
here=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=SCRIPTDIR/real-server.sh
. "$here/scripts/real-server.sh"

cd "$here"
npm run build >/dev/null
make_project
start_server

# The cases below are left out, each for a feature the real server does not have yet. One whole title per entry,
# checked against the sources below: a half title split over two shell lines once went on skipping a test that had
# been renamed, and nothing said so. The list goes to Playwright in WC_E2E_SKIP, one title per line, and
# playwright.shared.ts turns it into the config's grepInvert: --grep-invert would not reach `functional` when it runs
# as the dependency of `editing`.
# The text and the greyed controls a person reads in place of the library are asserted here by
# e2e/tests/capabilities.spec.ts, axe in both themes included, which answers POST /api/session with fewer operations
# than the run's own session, so it reads the same against either server. The accessibility of a served library is not
# covered against the real server and cannot be until it serves one.
# In `editing`, the server cannot read some keys yet. It refuses to save one with 422 and the diagnostic
# NOT_SUPPORTED_BY_THIS_BUILD, which names the slice that adds it, and its check of such a draft says it is not
# valid. So a test that saves such a key cannot pass. "outputs, references" is stages[].outputs and
# {stage.output} in a prompt. Each of these failed in three runs out of three, except where its line says otherwise.
skips=(
  # functional (e2e/tests)
  'shows what the server says about a param it refuses' # slice 2: the server answers "Only a goal is allowed."
  'lists and opens a ready library workflow read-only' # library: not served yet
  'keeps a planned workflow unavailable with its reason' # library: not served yet
  'keeps Start from unavailable while a run is active' # library: not served yet
  'shows a copy refusal when a run starts after the dialog opens' # library: not served yet
  'reports a workflow name clash without closing the dialog' # library: not served yet
  'has no accessibility violations in the Library in both themes' # library: not served yet
  'keeps the tray on a read-only preview, greyed, with the way on' # library: not served yet
  # editing (e2e/editing)
  # slice 2: stages[].outputs. It passes only when the check answer lands after the assertion, so its result
  # depends on timing.
  'leaves a refusal beside its own arrow and no other'
  'validates, edits and cascades intent checks and done_when' # slice 3a: stages[].done_when
  'leaves an empty argument to the YAML tab' # slice 3a: intent.accept[].run
  'draws and deletes only generated reference lines' # slice 2: outputs, references
  'preserves trailing prompt newlines when deleting a generated link' # slice 2: outputs, references
  'deletes generated links with Backspace' # slice 2: outputs, references
  'keeps Link removed over the valid check of the draft it made' # slice 2: outputs, references
  'keeps a picked link when Backspace lands on a run-order arrow' # slice 2: outputs, references
  'keeps a picked link when Backspace lands on a floor-bar button' # slice 2: outputs, references
  'opens the edge menu from the keyboard and deletes the link' # slice 2: outputs, references
  'blocks deletion when the target prompt writer refuses it' # slice 2: outputs, references
  'draws a same-stage reference decoded from an escaped scalar' # slice 2: outputs, references
  'keeps deletion blocked while raw YAML is pending' # slice 2: outputs, references
  'keeps deletion blocked for a server read-only workflow' # slice 2: outputs, references
  'keeps authored references and opens their stage' # slice 2: outputs, references
  'drag with no output can be cancelled or confirmed in the dialog' # slice 2: outputs, references
  'drag with several outputs links the chosen output' # slice 2: outputs, references
  'edge deletion removes generated lines but keeps authored references' # slice 2: outputs, references
  'the keyboard path links, saves and reloads' # slice 2: outputs, references
  'keeps Linked over the valid check of the draft it made' # slice 2: outputs, references
  'adds, validates, saves, reloads and removes a stage output' # slice 2: outputs, references
  'shows every bad output reference on the stage card and accessible name' # slice 2: outputs, references
  'edits, adds, saves and removes workflow parameters' # slice 2: params.<name>
  'creates the starter that passes a file between stages' # slice 2: outputs, references
  'copies a library workflow, edits it, and saves the copy' # library: not served yet
)
for title in "${skips[@]}"; do
  if ! grep -rqF "test('$title'" e2e; then
    echo "scripts/e2e-real.sh skips a test that no spec declares: $title" >&2
    exit 1
  fi
done
WC_API_TARGET="$origin" WC_LAUNCH_CODE="$code" WC_SCRATCH_PROJECT=1 WC_E2E_SKIP="$(printf '%s\n' "${skips[@]}")" \
  npx playwright test "$@"
