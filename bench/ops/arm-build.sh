# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=bash
# build_arm and under_home, the konductor arm builder two ops scripts share (run-ctx-test.sh, run-v4-followups.sh).
# Sourced after lib.sh, never run. bash only. The caller sets KSHA (the konductor base commit) and CACHE before it calls build_arm.

# under_home PATH: true when PATH (resolved through its nearest existing parent) is under HOME.
under_home() {
  local real home
  home=$(realpath -m -- "$HOME"); real=$(realpath -m -- "$1")
  case "$real/" in "$home"/*) return 0 ;; esac
  return 1
}

# build_arm REPO DIR NAME [WITH [DRAFT]]: builds the candidate files from REPO's edits (WITH: an extra edit set of
# build-candidates.js; DRAFT: a konductor commit laid over it, build-candidates.js --draft) and their cap variant under DIR
# (with --verify, free); sets BUILT_ARM (NAME=dir:...) and BUILT_HASH.
build_arm() {
  local repo=$1 dir=$2 name=$3 with=${4:-} draft=${5:-} out json vargs
  local -a extra=()
  [ -n "$with" ] && extra=(--with "$with")
  [ -n "$draft" ] && extra+=(--draft "$draft")
  mkdir -p "$dir/candidates" "$dir/variants"
  json=$(node "$repo/bench/ops/prompt-fixes/build-candidates.js" --repo "$repo" --out "$dir/candidates" --json "${extra[@]}") || stop "the candidate edits did not apply to $KSHA"
  mapfile -t vargs < <(printf '%s' "$json" | node -e 'for (const a of JSON.parse(require("fs").readFileSync(0, "utf8")).variantArgs) console.log(a)')
  out=$(nice -n 10 node "$repo/bench/runner/bench.js" cap variant --scratch "$dir/variants" --base "$KSHA" "${vargs[@]}" \
    --agent-engine v3 --cache "$CACHE" --repo-root "$repo" --json --verify 2> "$dir/variants/variant.log") \
    || stop "cap variant or its verify failed; see $dir/variants/variant.log"
  read -r BUILT_ARM BUILT_HASH < <(printf '%s' "$out" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8")); if (!j.verify || !j.verify.ok) process.exit(1); console.log(process.argv[1] + "=dir:" + j.dir, j.meta.variantHash)' "$name") \
    || stop "verifyInstalled failed; see $dir/variants/variant.log"
  under_home "${BUILT_ARM#*=dir:}" && stop "the arm $name is under HOME"
  return 0
}

# build_live_arm REPO DIR NAME BASE [OVERLAY_REF SKILLS]: a live arm (a plan with "live": true): konductor at the commit BASE as it
# is, with each skill of SKILLS (comma list) taken whole from OVERLAY_REF (bench.js cap variant --overlay: SKILL.md replaced,
# references/ and scripts/ added). No pass 9 edit set. Sets BUILT_ARM and BUILT_HASH like build_arm; the caller sets CACHE.
build_live_arm() {
  local repo=$1 dir=$2 name=$3 base=$4 oref=${5:--} skills=${6:--} out s
  local -a ov=()
  mkdir -p "$dir/variants" "$dir/overlay"
  # The base arm has no overlay: cap variant --as-is builds the base commit as it is, the same way as the arm that overlays it.
  [ "$oref" = - ] && ov=(--as-is)
  if [ "$oref" != - ]; then
    for s in ${skills//,/ }; do
      case "$s" in *[!a-z0-9-]* | '') stop "arm $name: bad skill name $s" ;; esac
      git -C "$repo" cat-file -e "$oref:skills/$s/SKILL.md" 2> /dev/null || stop "arm $name: $oref has no skills/$s/SKILL.md"
      git -C "$repo" archive "$oref" "skills/$s" | tar -x -C "$dir/overlay" || stop "arm $name: cannot export skills/$s of $oref"
      ov+=(--overlay "skill:$s=$dir/overlay/skills/$s")
    done
  fi
  out=$(nice -n 10 node "${BENCH_JS:-$repo/bench/runner/bench.js}" cap variant --scratch "$dir/variants" --base "$base" "${ov[@]}" \
    --agent-engine v3 --cache "$CACHE" --repo-root "$repo" --json --verify 2> "$dir/variants/variant.log") \
    || stop "cap variant or its verify failed; see $dir/variants/variant.log"
  read -r BUILT_ARM BUILT_HASH < <(printf '%s' "$out" | node -e 'const j=JSON.parse(require("fs").readFileSync(0, "utf8")); if (!j.verify || !j.verify.ok) process.exit(1); console.log(process.argv[1] + "=dir:" + j.dir, j.meta.variantHash)' "$name") \
    || stop "verifyInstalled failed; see $dir/variants/variant.log"
  under_home "${BUILT_ARM#*=dir:}" && stop "the arm $name is under HOME"
  return 0
}

# build_cc_arm REPO DIR NAME BASE [OVERLAY_REF SKILLS]: the Claude Code arm cc-NAME of a live plan: the tree of konductor at BASE (git archive),
# each skill of SKILLS (comma list) replaced whole by the one at OVERLAY_REF. The runner builds and installs it for Claude Code at run time
# (bench.js run --arms cc-NAME=dir:TREE), where references/ files sit next to SKILL.md and the model reads them directly. Sets BUILT_ARM and
# BUILT_HASH (a hash of the three inputs; the tree itself is frozen by its own hash).
build_cc_arm() {
  local repo=$1 dir=$2 name=$3 base=$4 oref=${5:--} skills=${6:--} tree=$2/tree s
  rm -rf -- "$tree"; mkdir -p "$tree"
  git -C "$repo" archive "$base" | tar -x -C "$tree" || stop "arm $name: cannot export $base"
  if [ "$oref" != - ]; then
    for s in ${skills//,/ }; do
      case "$s" in *[!a-z0-9-]* | '') stop "arm $name: bad skill name $s" ;; esac
      git -C "$repo" cat-file -e "$oref:skills/$s/SKILL.md" 2> /dev/null || stop "arm $name: $oref has no skills/$s/SKILL.md"
      rm -rf -- "$tree/skills/$s"
      git -C "$repo" archive "$oref" "skills/$s" | tar -x -C "$tree" || stop "arm $name: cannot export skills/$s of $oref"
    done
  fi
  BUILT_ARM="cc-$name=dir:$tree"
  BUILT_HASH=$(printf '%s %s %s' "$base" "$oref" "$skills" | sha256sum | cut -d' ' -f1)
  export BUILT_HASH
  under_home "$tree" && stop "the arm $name is under HOME"
  return 0
}
