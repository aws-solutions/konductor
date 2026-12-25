# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=bash
#
# The setup that scripts/e2e-real.sh and scripts/dev-real.sh share: a temporary project with the sample workflow and the gates workflow, and
# the real server, `konductor flow view`, started on it with a stand-in `kiro-cli` first on the PATH, as
# cli/konductor-rs/tests/flow_kiro_e2e.rs does. The stand-in waits two seconds and reports success, so a run shows a
# stage that is `Running`. The harness is `kiro-cli`, which is what the stub reports too.
#
# Source it with `bin`, the konductor binary, and `here`, the workflow-canvas folder, set. It sets `work` and `gates_ready`,
# and `start_server` sets `server`, `origin` and `code`. On exit the server is stopped and the folder removed.
# On its own, shellcheck cannot see that the caller sets `bin` and `here` and reads `origin` and `code`.
# shellcheck disable=SC2154,SC2034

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

# Makes the project, the home folder and the stand-in in `work`, and trusts the workflow.
make_project() {
  mkdir -p "$work/project/.konductor/workflows" "$work/project/.kiro/agents" "$work/home" "$work/fake-bin"
  # A git folder bounds the search for agent files at the project, so a folder above the temporary one, wherever
  # TMPDIR is, cannot change what the trust record covers.
  mkdir "$work/project/.git"
  (cd "$here" && node -e "import('./stub-api/core/sample.ts').then((m) => process.stdout.write(m.SAMPLE_FILES.hello))") \
    >"$work/project/.konductor/workflows/hello.yml"
  for agent in k-developer k-quality-assurance; do
    # Kiro finds an agent by the `name` in its JSON, so each file names its own agent.
    echo "{\"name\":\"$agent\",\"allowedTools\":[\"fs_read\",\"fs_write\"]}" >"$work/project/.kiro/agents/$agent.json"
  done
  # The user folder has the stub's user recipe, so the start screen lists a recipe of each scope. With a gate-reading build the project also has `gates`.
  mkdir -p "$work/home/.konductor/workflows"
  (cd "$here" && node -e "import('./stub-api/core/sample.ts').then((m) => process.stdout.write(m.SAMPLE_USER_FILES['weekly-notes']))") \
    >"$work/home/.konductor/workflows/weekly-notes.yml"
  # A test of the editing project saves a stage with `prompt_file: review.md`, which the real server checks is there.
  echo 'Check that the greeting is clear and correct.' >"$work/project/.konductor/workflows/review.md"
  cat >"$work/fake-bin/kiro-cli" <<'SCRIPT'
#!/bin/sh
sleep 2
echo 'KONDUCTOR_RESULT {"status": "success", "outputs": []}'
SCRIPT
  chmod +x "$work/fake-bin/kiro-cli"
  (cd "$work/project" && env HOME="$work/home" PATH="$work/fake-bin:$PATH" KONDUCTOR_CANVAS_DIR="$here/dist" \
    "$bin" flow trust hello --yes) >/dev/null
  # The gates workflow of the end-to-end cases that run a person through a gate. A build that does not read the gate keys
  # (a release build) refuses the file, so the workflow is trusted, and the cases are switched on, only when `flow check`
  # takes it.
  cp "$here/e2e/real/gates.yml" "$work/project/.konductor/workflows/gates.yml"
  gates_ready=0
  # What the check says is kept in `gates-check.log`, so a job that expects the cases can show why they are off.
  if (cd "$work/project" && env HOME="$work/home" PATH="$work/fake-bin:$PATH" "$bin" flow check gates) >"$work/gates-check.log" 2>&1; then
    (cd "$work/project" && env HOME="$work/home" PATH="$work/fake-bin:$PATH" KONDUCTOR_CANVAS_DIR="$here/dist" \
      "$bin" flow trust gates --yes) >/dev/null
    gates_ready=1
  else
    # The server refuses the file, so the Library of the project does not list a recipe that it will not open.
    rm -f "$work/project/.konductor/workflows/gates.yml"
  fi
}

# Says what to do when the gates workflow was not taken: the gate cases are left out, and a job that expects them
# (WC_REQUIRE_GATES=1) fails here, with what `flow check` said, so a build that stopped reading the gate keys is an error and
# not a silent gap. Returns 1 for that failure.
require_gates() {
  [ "$gates_ready" = 1 ] && return 0
  if [ "${WC_REQUIRE_GATES:-}" = 1 ]; then
    echo "scripts/e2e-real.sh: WC_REQUIRE_GATES is 1, but \`flow check gates\` did not take e2e/real/gates.yml" >&2
    cat "$work/gates-check.log" >&2
    return 1
  fi
  echo "scripts/e2e-real.sh: the gate cases are left out, because the server does not take e2e/real/gates.yml" >&2
}

# Starts `flow view` on the project and waits for the launch address it prints. The launch code works once and for
# 60 seconds, so whatever uses it starts at once.
start_server() {
  # The subshell ends in `exec`, so `$!` is the PID of konductor itself.
  (cd "$work/project" && exec env HOME="$work/home" PATH="$work/fake-bin:$PATH" KONDUCTOR_CANVAS_DIR="$here/dist" \
    "$bin" flow view hello --harness kiro-cli) >"$work/address" </dev/null &
  server=$!
  for _ in $(seq 1 100); do
    [ -s "$work/address" ] && break
    sleep 0.1
  done
  local address
  address=$(head -1 "$work/address")
  case "$address" in
    http://127.0.0.1:*/#*) ;;
    *)
      echo "flow view printed no launch address" >&2
      exit 1
      ;;
  esac
  origin=${address%%/#*}
  code=${address##*/#}
}
