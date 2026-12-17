#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# repin-plant-release.sh -- cut plant-counted-r2 in ONE command, from the owner's own terminal. Free: no model, no lock.
#
# plant-counted-r2 = the signed plant-counted-r1 (every file, every seed and every other field, byte for byte) with only
# versions.kiroCli changed from the gone 3.5.0 build to the pinned 3.7.0 build, signed with the owner's key. The key is
# passed to plant-release.js as a path only; this script never reads or prints it.
#
#   bash bench/ops/workspace/repin-plant-release.sh            # real: signs with PLANT_KEY, verifies against the runner's pinned keys
#   bash bench/ops/workspace/repin-plant-release.sh --dry-run  # free: a throwaway key pinned in a scratch keys file (not the runner)
#   PLANT_CS=<counted set> bash bench/ops/workspace/repin-plant-release.sh r3 [--dry-run]   # D-351: r3 from r2, three swaps
#
# It stops unless the base release is plant-counted-r1 (manifest SHA-256 checked) and the kiro-cli binary is the pinned
# build (SHA-256 checked). It writes $DEST/release, $DEST/release.sha256 and $DEST/fields.json, the layout plant-wave.sh
# reuses, so the next step is plant-wave.sh with PLANT_R=$DEST (printed at the end).
# Overrides (env): PLANT_CHECKOUT, PLANT_KEY, REPIN_BASE, REPIN_BASE_SHA, REPIN_KBIN, REPIN_KBIN_SHA, REPIN_ID, REPIN_DEST.
# REPIN_SWAP=OLD=NEW,... with REPIN_TASKS=DIR (D-351, plant-counted-r3 from r2): each OLD task is replaced by DIR/NEW.json
# and NEW keeps OLD's seed; DIR must hold the base's other tasks byte for byte, so the swaps are the only change. A ruled
# edit of a variant comes as a new vNN (content-lock.json); the old one stays in the base release and the counted set's
# retired/tasks.
set -euo pipefail

STOP_STDERR=1; . "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"   # stop: "STOP: MSG" on stderr, exit 1

# swap_release BASE REL TASKS SWAPS FIELDS KVER KSHA: REL is BASE (no manifest) with each OLD task of SWAPS (OLD=NEW,...)
# replaced by TASKS/NEW.json; FIELDS is BASE's owner fields with NEW given OLD's seed (OLD's seed dropped) and the
# kiro-cli pin set to KVER and KSHA (its engine kept). Prints one line per swap.
swap_release() {
  local base=$1 rel=$2 tasks=$3 swaps=$4 fields=$5 kver=$6 ksha=$7 pair
  cp -a "$base" "$rel"
  rm -f "$rel/manifest.json" "$rel/manifest.json.sig"
  for pair in ${swaps//,/ }; do
    rm -f "$rel/tasks/${pair%%=*}.json"
    cp "$tasks/${pair#*=}.json" "$rel/tasks/${pair#*=}.json"
  done
  node -e '
    const fs = require("fs");
    const [manifest, out, swaps, kver, ksha] = process.argv.slice(1);
    const m = JSON.parse(fs.readFileSync(manifest, "utf8"));
    const computed = ["manifestVersion", "release", "keyId", "files", "maxParallel", "analysisPlanSha256", "exclusionPolicy"];
    const f = Object.fromEntries(Object.entries(m).filter(([k]) => !computed.includes(k)));
    for (const pair of swaps.split(",")) {
      const [oldId, newId] = pair.split("=");
      if (!Number.isInteger(f.seeds?.[oldId])) { console.error(`STOP: the base release has no seed for ${oldId}`); process.exit(1); }
      f.seeds[newId] = f.seeds[oldId]; delete f.seeds[oldId];
      console.log(`swap ${oldId} -> ${newId} (seed ${f.seeds[newId]} kept)`);
    }
    f.versions = { ...f.versions, kiroCli: { ...f.versions?.kiroCli, version: kver, sha256: ksha } };
    fs.writeFileSync(out, JSON.stringify(f, null, 1));
  ' "$base/manifest.json" "$fields" "$swaps" "$kver" "$ksha" || stop "writing the swapped fields failed"
}

main() {
  local dry=0 here checkout key base base_sha kbin kbin_sha rid dest rel tool keys_arg=() ksha kver sha swaps tasks_dir pair diff_x=()
  # The cut's defaults: r2 from r1 (the kiro-cli repin), or with `r3` (D-351) r3 from r2 with the three ruled swaps.
  local d_base=/var/tmp/plant-counted-r1/release d_sha=079f94668a7c86f5f6368864a5e0c15971d2165caa903de7e7c6e47a37f27a8c
  local d_id=plant-counted-r2 d_dest=/var/tmp/plant-counted-r2 d_swap="" d_tasks=""
  for a in "$@"; do case "$a" in
    --dry-run) dry=1 ;;
    r3) d_base=/var/tmp/plant-counted-r2/release; d_sha=7c32fd66b8a3fe8dc7ef159594205d9a44177df1d8b1a6ccf3b46bdb6fb9a360
        d_id=plant-counted-r3; d_dest=/var/tmp/plant-counted-r3; d_tasks=${PLANT_CS:+$PLANT_CS/release/tasks}
        d_swap=plant-p6-state-change.v25=plant-p6-state-change.v26,plant-p2-guard-no-approval.v30=plant-p2-guard-no-approval.v41,plant-p2-guard-no-approval.v12=plant-p2-guard-no-approval.v42 ;;
    -h|--help) sed -n '2,21p' "$0"; return 0 ;;
    *) echo "unknown arg $a" >&2; return 64 ;;
  esac; done
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  checkout=${PLANT_CHECKOUT:-$(git -C "$here" rev-parse --show-toplevel)}
  key=${PLANT_KEY:-$HOME/.plant-release-key/private.pem}
  base=${REPIN_BASE:-$d_base}
  base_sha=${REPIN_BASE_SHA:-$d_sha}
  kbin=${REPIN_KBIN:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
  kbin_sha=${REPIN_KBIN_SHA:-0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874}
  rid=${REPIN_ID:-$d_id}
  tool="$checkout/bench/physical/ci/plant-release.js"
  swaps=${REPIN_SWAP:-$d_swap}; tasks_dir=${REPIN_TASKS:-$d_tasks}
  if [ -n "$swaps" ]; then
    [ -n "$tasks_dir" ] && [ -d "$tasks_dir" ] || stop "REPIN_SWAP needs REPIN_TASKS, the folder the NEW task files come from (the counted set's release/tasks)"
    for pair in ${swaps//,/ }; do
      [[ "$pair" =~ ^[A-Za-z0-9._-]+=[A-Za-z0-9._-]+$ ]] || stop "REPIN_SWAP takes OLD=NEW,... task ids (got $pair)"
      [ -f "$base/tasks/${pair%%=*}.json" ] || stop "no ${pair%%=*}.json in $base/tasks"
      [ -f "$tasks_dir/${pair#*=}.json" ] || stop "no ${pair#*=}.json in $tasks_dir"
      [ ! -e "$base/tasks/${pair#*=}.json" ] || stop "${pair#*=} is already in $base/tasks"
      diff_x+=(-x "${pair%%=*}.json" -x "${pair#*=}.json")
    done
    # REPIN_TASKS must hold the base's other tasks byte for byte (and nothing more), so the swaps are the only change.
    diff -r -q -x manifest.json -x manifest.json.sig "${diff_x[@]}" "$base/tasks" "$tasks_dir" > /dev/null \
      || stop "$tasks_dir differs from the base release beyond the swaps: $(diff -r -q "${diff_x[@]}" "$base/tasks" "$tasks_dir" | head -n 3 | paste -sd';' -)"
  fi

  [ -f "$tool" ] || stop "no plant-release.js at $tool (set PLANT_CHECKOUT)"
  [ -f "$base/manifest.json.sig" ] || stop "no signed base release at $base (set REPIN_BASE)"
  [ "$(sha256sum "$base/manifest.json" | cut -d' ' -f1)" = "$base_sha" ] || stop "$base/manifest.json is not the release with SHA-256 $base_sha"
  [ -x "$kbin" ] || stop "no kiro-cli at $kbin (set REPIN_KBIN)"
  ksha=$(sha256sum "$kbin" | cut -d' ' -f1)
  [ "$ksha" = "$kbin_sha" ] || stop "$kbin is not the pinned build (SHA-256 $ksha, want $kbin_sha)"
  kver=$("$kbin" --version 2>/dev/null | head -1)
  [ -n "$kver" ] || stop "$kbin --version printed nothing"

  if [ "$dry" = 1 ]; then
    dest=$(mktemp -d "${REPIN_DEST:-$d_dest-dry}.XXXXXX")
  else
    dest=${REPIN_DEST:-$d_dest}
    [ ! -e "$dest" ] || stop "$dest already exists; move it aside or set REPIN_DEST (this script never overwrites a release)"
    [ -r "$key" ] || stop "no signing key at $key (set PLANT_KEY to your Ed25519 private key)"
    mkdir -p "$dest"
  fi
  rel="$dest/release"
  if [ "$dry" = 1 ]; then
    node "$tool" keygen --out "$dest/dry-key" >/dev/null
    printf '[]\n' > "$dest/pinned.json"
    node "$tool" pin --public "$dest/dry-key/public.pem" --keys "$dest/pinned.json" >/dev/null
    key="$dest/dry-key/private.pem"
    keys_arg=(--keys "$dest/pinned.json")
    echo "dry run: throwaway key, pinned in $dest/pinned.json (NOT the runner)"
  fi

  if [ -z "$swaps" ]; then
    sha=$(node "$tool" repin --from "$base" --out "$rel" --key "$key" --release-id "$rid" --kiro-version "$kver" --kiro-sha256 "$ksha" | grep -oE '[0-9a-f]{64}' | tail -1)
  else
    swap_release "$base" "$rel" "$tasks_dir" "$swaps" "$dest/swap-fields.json" "$kver" "$ksha"
    sha=$(node "$tool" sign --release "$rel" --key "$key" --release-id "$rid" --fields "$dest/swap-fields.json" | grep -oE '[0-9a-f]{64}' | tail -1)
  fi
  [ -n "$sha" ] || stop "repin printed no manifest SHA-256"
  node "$tool" verify --release "$rel" ${keys_arg[@]+"${keys_arg[@]}"} >/dev/null || stop "verify failed; pin your PUBLIC key in the runner: node $tool pin --public <public key .pem>"
  # Every file of the base release must be unchanged except the manifest, its signature and the swapped tasks.
  diff -r -q -x manifest.json -x manifest.json.sig ${diff_x[@]+"${diff_x[@]}"} "$base" "$rel" || stop "the new release differs from $base beyond its manifest${swaps:+ and the swaps}"
  printf '%s\n' "$sha" > "$dest/release.sha256"
  node -e '
    const fs = require("fs");
    const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const computed = ["manifestVersion", "release", "keyId", "files", "maxParallel", "analysisPlanSha256", "exclusionPolicy"];
    fs.writeFileSync(process.argv[2], JSON.stringify(Object.fromEntries(Object.entries(m).filter(([k]) => !computed.includes(k))), null, 1));
  ' "$rel/manifest.json" "$dest/fields.json"

  echo "$rid signed and verified: $(find "$rel/tasks" -name '*.json' | wc -l) tasks, $kver (SHA-256 $ksha)"
  echo "  release: $rel"
  echo "  manifest SHA-256: $sha"
  if [ "$dry" = 1 ]; then
    echo "dry run: the owner's key gives another SHA-256; this release is removed now"
    (cd "$(dirname "$dest")" && chmod -R u+rwX "$(basename "$dest")" && find "$(basename "$dest")" -delete)
  else
    echo "Next (free): PLANT_CS=<counted-set folder> PLANT_R=$dest bash $checkout/bench/scripts/plant-wave.sh 0 --prepare-only"
  fi
}

main "$@"
