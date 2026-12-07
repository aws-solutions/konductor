#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs the bench's node tests on the harness alone (B-035 step 4): a copy of the committed tree (git archive HEAD) without
# the konductor corpus, so a test that needs the corpus and does not skip itself (runner/test/corpus.js) shows up as a failure.
# Free: no model call. One test file at a time, niced.
#   bench/scripts/harness-test.sh [--with-toy] [FILE...]
#     --with-toy  also put the toy packs of docs/examples/task-packs/ under bench/packs/ of the copy
#     FILE...     test files relative to the repo root (default: every file bench/test-base-set.txt names: bench/runner/test, skilleval/test, agenteval/test)
# HARNESS_TEST_MAX_LOAD=3  waits before each file until the 1-minute load is under that number (the owner's rule while a paid run is on).
# Exit 0 when every file passed (a skipped test is a pass), 1 when one failed.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=${R:-$(cd "$HERE/../.." && pwd -P)}
TOY=0
if [ "${1:-}" = "--with-toy" ]; then TOY=1; shift; fi

COPY=$(mktemp -d "${TMPDIR:-/tmp}/bench-harness-test.XXXXXX")
trap 'rm -rf "$COPY"' EXIT
# The whole repository, because bench tests also read skills/, agents/, scripts/bench and the licence, and some run git on the tree.
git -C "$R" archive HEAD | tar -x -C "$COPY"

# The corpus folders and the pack manifest, as paths.js lists them.
for d in $(node -e "console.log(require('$R/bench/runner/lib/paths.js').CORPUS_DIRS.join(' '))"); do rm -rf "${COPY:?}/bench/$d"; done
rm -f "$COPY/bench/bench-pack.json"
# A copy made by git archive has no repository; give it one with a commit (the copy only, in the temp dir).
git -C "$COPY" init -q && git -C "$COPY" add -A >/dev/null 2>&1 && git -C "$COPY" -c user.name=harness-test -c user.email=harness-test@example.invalid commit -q -m harness-test >/dev/null 2>&1
if [ "$TOY" = 1 ]; then
  mkdir -p "$COPY/bench/packs"
  for p in "$R"/bench/docs/examples/task-packs/*/; do cp -R "$p" "$COPY/bench/packs/$(basename "$p")"; done
fi

# Test files that read the konductor corpus (or its second pack) are listed in bench/runner/test/needs-corpus.txt and skipped here.
SKIP=$(sed 's/[[:space:]]*#.*//; /^$/d' "$R/bench/runner/test/needs-corpus.txt" | sed 's#^#bench/#')
if [ "$#" -gt 0 ]; then FILES=("$@"); else mapfile -t FILES < <(cd "$R" && ls bench/runner/test/*.test.js bench/skilleval/test/*.test.js bench/agenteval/test/*.test.js); fi

waited_for_load() {
  [ -n "${HARNESS_TEST_MAX_LOAD:-}" ] || return 0
  until awk -v l="$(cut -d' ' -f1 /proc/loadavg)" -v m="$HARNESS_TEST_MAX_LOAD" 'BEGIN{exit !(l<m)}'; do sleep 20; done
}

failed=()
for f in "${FILES[@]}"; do
  [ -f "$COPY/$f" ] || continue
  if grep -qxF "$f" <<<"$SKIP"; then echo "skip $f (needs the corpus)"; continue; fi
  waited_for_load
  if (cd "$COPY" && nice -n 19 node --test --test-concurrency=1 "$f" > "$COPY/out.log" 2>&1); then echo "ok   $f"; else echo "FAIL $f"; failed+=("$f"); tail -n 25 "$COPY/out.log" | sed 's/^/     /'; fi
done
if [ "${#failed[@]}" -gt 0 ]; then echo "harness-test: ${#failed[@]} file(s) failed without the corpus: ${failed[*]}" >&2; exit 1; fi
echo "harness-test: ${#FILES[@]} file(s) passed without the corpus"
