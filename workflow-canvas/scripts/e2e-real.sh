#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
#
# Runs the Playwright tests against the real server, `konductor flow view`, with a stand-in `kiro-cli` first on the
# PATH, as cli/konductor-rs/tests/flow_kiro_e2e.rs does. The stand-in waits two seconds and reports success, so a run
# shows a stage that is `Running`. The harness is `kiro-cli`, which is what the stub reports too.
#
# Usage: scripts/e2e-real.sh <path to the konductor binary> [playwright arguments]
#
# The project, the home folder and the stand-in are made in a temporary folder that is removed at the end. The launch
# code of the server works once and for 60 seconds, so Playwright starts as soon as the server prints its address, and
# gets the code from WC_LAUNCH_CODE. The project is thrown away, so WC_SCRATCH_PROJECT=1 lets the `editing` project
# save to it, after `functional`, as it does to the stub.
set -euo pipefail

bin=$(realpath "${1:?usage: scripts/e2e-real.sh <path to the konductor binary> [playwright arguments]}")
shift
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
server=""
cleanup() {
  if [ -n "$server" ]; then
    kill -TERM "$server" 2>/dev/null || true
    # `flow view` ends its sessions before it exits, so wait for it before the folder it uses is removed.
    wait "$server" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

cd "$here"
npm run build >/dev/null

mkdir -p "$work/project/.konductor/workflows" "$work/project/.kiro/agents" "$work/home" "$work/fake-bin"
# A git folder bounds the search for agent files at the project, so a folder above the temporary one, wherever TMPDIR is,
# cannot change what the trust record covers.
mkdir "$work/project/.git"
node -e "import('./stub-api/core/sample.ts').then((m) => process.stdout.write(m.SAMPLE_FILES.hello))" \
  >"$work/project/.konductor/workflows/hello.yml"
for agent in k-developer k-quality-assurance; do
  # Kiro finds an agent by the `name` in its JSON, so each file names its own agent.
  echo "{\"name\":\"$agent\",\"allowedTools\":[\"fs_read\",\"fs_write\"]}" >"$work/project/.kiro/agents/$agent.json"
done
# A test of the editing project saves a stage with `prompt_file: review.md`, which the real server checks is there.
echo 'Check that the greeting is clear and correct.' >"$work/project/.konductor/workflows/review.md"
cat >"$work/fake-bin/kiro-cli" <<'SCRIPT'
#!/bin/sh
sleep 2
echo 'KONDUCTOR_RESULT {"status": "success", "outputs": []}'
SCRIPT
chmod +x "$work/fake-bin/kiro-cli"

# The subshell ends in `exec`, so `$!` of the server below is the PID of konductor itself.
konductor_env() {
  env HOME="$work/home" PATH="$work/fake-bin:$PATH" KONDUCTOR_CANVAS_DIR="$here/dist" "$bin" "$@"
}

(cd "$work/project" && konductor_env flow trust hello --yes) >/dev/null
(cd "$work/project" && exec env HOME="$work/home" PATH="$work/fake-bin:$PATH" KONDUCTOR_CANVAS_DIR="$here/dist" \
  "$bin" flow view hello --harness kiro-cli) >"$work/address" </dev/null &
server=$!
for _ in $(seq 1 100); do
  [ -s "$work/address" ] && break
  sleep 0.1
done
address=$(head -1 "$work/address")
case "$address" in
  http://127.0.0.1:*/#*) ;;
  *) echo "flow view printed no launch address" >&2; exit 1 ;;
esac
origin=${address%%/#*}
code=${address##*/#}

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
