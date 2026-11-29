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
#
# It stops unless the base release is plant-counted-r1 (manifest SHA-256 checked) and the kiro-cli binary is the pinned
# build (SHA-256 checked). It writes $DEST/release, $DEST/release.sha256 and $DEST/fields.json, the layout plant-wave.sh
# reuses, so the next step is plant-wave.sh with PLANT_R=$DEST (printed at the end).
# Overrides (env): PLANT_CHECKOUT, PLANT_KEY, REPIN_BASE, REPIN_BASE_SHA, REPIN_KBIN, REPIN_KBIN_SHA, REPIN_ID, REPIN_DEST.
set -euo pipefail

stop() { echo "STOP: $*" >&2; exit 1; }

main() {
  local dry=0 here checkout key base base_sha kbin kbin_sha rid dest rel tool keys_arg=() ksha kver sha
  for a in "$@"; do case "$a" in --dry-run) dry=1 ;; -h|--help) sed -n '2,16p' "$0"; return 0 ;; *) echo "unknown arg $a" >&2; return 64 ;; esac; done
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  checkout=${PLANT_CHECKOUT:-$(git -C "$here" rev-parse --show-toplevel)}
  key=${PLANT_KEY:-$HOME/.plant-release-key/private.pem}
  base=${REPIN_BASE:-/var/tmp/plant-counted-r1/release}
  base_sha=${REPIN_BASE_SHA:-079f94668a7c86f5f6368864a5e0c15971d2165caa903de7e7c6e47a37f27a8c}
  kbin=${REPIN_KBIN:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
  kbin_sha=${REPIN_KBIN_SHA:-0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874}
  rid=${REPIN_ID:-plant-counted-r2}
  tool="$checkout/bench/physical/ci/plant-release.js"

  [ -f "$tool" ] || stop "no plant-release.js at $tool (set PLANT_CHECKOUT)"
  [ -f "$base/manifest.json.sig" ] || stop "no signed base release at $base (set REPIN_BASE)"
  [ "$(sha256sum "$base/manifest.json" | cut -d' ' -f1)" = "$base_sha" ] || stop "$base/manifest.json is not the release with SHA-256 $base_sha"
  [ -x "$kbin" ] || stop "no kiro-cli at $kbin (set REPIN_KBIN)"
  ksha=$(sha256sum "$kbin" | cut -d' ' -f1)
  [ "$ksha" = "$kbin_sha" ] || stop "$kbin is not the pinned build (SHA-256 $ksha, want $kbin_sha)"
  kver=$("$kbin" --version 2>/dev/null | head -1)
  [ -n "$kver" ] || stop "$kbin --version printed nothing"

  if [ "$dry" = 1 ]; then
    dest=$(mktemp -d "${REPIN_DEST:-/var/tmp/plant-counted-r2-dry}.XXXXXX")
  else
    dest=${REPIN_DEST:-/var/tmp/plant-counted-r2}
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

  sha=$(node "$tool" repin --from "$base" --out "$rel" --key "$key" --release-id "$rid" --kiro-version "$kver" --kiro-sha256 "$ksha" | grep -oE '[0-9a-f]{64}' | tail -1)
  [ -n "$sha" ] || stop "repin printed no manifest SHA-256"
  node "$tool" verify --release "$rel" ${keys_arg[@]+"${keys_arg[@]}"} >/dev/null || stop "verify failed; pin your PUBLIC key in the runner: node $tool pin --public <public key .pem>"
  # Every file of the base release must be unchanged except the manifest and its signature.
  diff -r -q -x manifest.json -x manifest.json.sig "$base" "$rel" || stop "the new release differs from $base beyond its manifest"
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
