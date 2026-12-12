# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=bash
# bedrock-gateway.sh: how a paid Claude Code or opencode run reaches Bedrock without the agent holding an AWS key. Shared by
# quiet-host.sh (the plant waves) and run-ctx-test.sh (a Claude Code plan). Sourced, never run. bash only.
#
# A small gateway (bench/runner/lib/bedrock-gateway) listens on 127.0.0.1, random port, and signs each request with the keys it holds.
# The agent gets its address and a per-run token (BENCH_GATEWAY_URL, BENCH_GATEWAY_TOKEN) and no key. The keys come from a "feed"
# process (the Claude Code auth helper, or aws sts assume-role under a session policy) through a fifo into the gateway's stdin, so no
# key is in an environment variable, an argument or a file, and the gateway exits when its feed ends. Key values are never printed.

BEDROCK_POLICY='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["bedrock:InvokeModel","bedrock:InvokeModelWithResponseStream"],"Resource":["arn:aws:bedrock:*::foundation-model/*","arn:aws:bedrock:*:*:inference-profile/*"]}]}'
GW_LIB=${GW_LIB:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../runner/lib/bedrock-gateway" && pwd)}
GW_SERVE_PID=""; GW_FEED_PID=""; GW_URL=""; GW_TOKEN=""
[ -n "${GW_SERVE+x}" ] || GW_SERVE=()

# gateway_feed_cmd MODE [ROLE_ARN] [PROFILE]: sets GW_FEED, the command that prints assume-role-shaped JSON. enterprise: the Claude Code auth
# helper (QH_CC_AUTH_CMD overrides, split on spaces); its keys carry the helper's own role and cannot be narrowed. bedrock-role: one hour
# of ROLE_ARN under a session policy that allows InvokeModel and its streaming form only (aws command: $AWS, default aws).
gateway_feed_cmd() {
  case "$1" in
    enterprise) read -r -a GW_FEED <<< "${QH_CC_AUTH_CMD:-$HOME/.toolbox/bin/claude default-credential-export}" ;;
    bedrock-role)
      GW_FEED=("${AWS:-aws}" sts assume-role --role-arn "${2:?bedrock-role needs a role ARN}" --role-session-name "bench-$(date -u +%Y%m%dT%H%M%S)"
        --duration-seconds 3600 --policy "$BEDROCK_POLICY" --output json)
      [ -z "${3:-}" ] || GW_FEED+=(--profile "$3") ;;
    *) echo "unknown --cc-auth $1 (enterprise or bedrock-role)" >&2; return 1 ;;
  esac
}

# gateway_start DIR CAP_USD: starts the feed (GW_FEED) and the gateway, files under DIR (a private dir the caller removes), and waits until
# the gateway has its first keys. Sets GW_URL, GW_TOKEN and the two pids. USD CAP_USD is the spend at which the gateway refuses every
# request. GW_SERVE (an array) replaces `node cli.js` to start the gateway elsewhere (inside the quiet-host container, with GW_PRICES
# and GW_SPEND_FILE named as that side sees them). Returns 1, with everything started stopped again, when it cannot.
gateway_start() {
  local dir=$1 cap=$2
  local -a serve=(node "$GW_LIB/cli.js")
  [ "${#GW_SERVE[@]}" -eq 0 ] || serve=("${GW_SERVE[@]}")
  mkfifo -m 600 "$dir/keys"
  : > "$dir/info"; chmod 600 "$dir/info"
  "${serve[@]}" serve --prices "${GW_PRICES:-$GW_LIB/prices.json}" --cap-usd "$cap" --region "${GW_REGION:-us-east-1}" ${GW_SPEND_FILE:+--spend-file "$GW_SPEND_FILE"} \
    ${GW_UPSTREAM:+--upstream "$GW_UPSTREAM"} < "$dir/keys" > "$dir/info" 2> "$dir/gateway.log" &
  GW_SERVE_PID=$!
  node "$GW_LIB/cli.js" feed -- "${GW_FEED[@]}" > "$dir/keys" 2> /dev/null &
  GW_FEED_PID=$!
  # Two lines: {port, token} when it listens, {"keys":"ok"} when the feed's first keys are accepted. A feed that ends first failed.
  for _ in $(seq 1 1200); do   # up to 120 s: the helper may refresh a sign-in
    [ "$(wc -l < "$dir/info")" -ge 2 ] && break
    kill -0 "$GW_FEED_PID" 2> /dev/null || break
    sleep 0.1
  done
  if [ "$(wc -l < "$dir/info")" -lt 2 ]; then gateway_stop; return 1; fi
  GW_URL="http://127.0.0.1:$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8").split("\n")[0]).port' "$dir/info")"
  GW_TOKEN=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8").split("\n")[0]).token' "$dir/info")
}

# GW_URL and GW_TOKEN are read by the sourcing script. They are not exported on purpose: no child process may inherit the token.
# shellcheck disable=SC2034
# gateway_stop: ends the feed and the gateway by pid. The gateway also ends by itself when the feed does.
gateway_stop() {
  local p
  for p in "$GW_FEED_PID" "$GW_SERVE_PID"; do
    [ -z "$p" ] || { kill "$p" 2> /dev/null || true; wait "$p" 2> /dev/null || true; }
  done
  GW_FEED_PID=""; GW_SERVE_PID=""; GW_URL=""; GW_TOKEN=""
}

# gateway_spent_usd SPEND_FILE: USD the gateway counted from the replies' usage (0 when it counted none).
gateway_spent_usd() {
  node -p 'try { JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).spentUsd } catch { 0 }' "$1" 2> /dev/null || echo 0
}
