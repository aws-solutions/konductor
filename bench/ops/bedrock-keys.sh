# SPDX-License-Identifier: Apache-2.0
# bedrock-keys.sh: the short-lived Bedrock keys of a paid Claude Code or opencode run, shared by quiet-host.sh (the plant waves) and
# run-ctx-test.sh (a Claude Code plan). Sourced, never run. bash only. No key is stored: the owner's profile assumes a role the owner names
# for one hour, with a session policy that allows only bedrock:InvokeModel and its streaming form (whatever the role itself allows).
# Key values are never printed.

BEDROCK_POLICY='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["bedrock:InvokeModel","bedrock:InvokeModelWithResponseStream"],"Resource":["arn:aws:bedrock:*::foundation-model/*","arn:aws:bedrock:*:*:inference-profile/*"]}]}'
# Reads assume-role JSON on stdin and prints the env file; refuses anything but a temporary key set, naming no value.
KEYS_JS='let s="";process.stdin.on("data",(d)=>{s+=d;}).on("end",()=>{let c={};try{c=JSON.parse(s).Credentials||{};}catch{}
if(!/^ASIA/.test(c.AccessKeyId||"")||!c.SecretAccessKey||!c.SessionToken||!c.Expiration){console.error("assume-role gave no temporary key set");process.exit(1);}
process.stdout.write(`AWS_ACCESS_KEY_ID=${c.AccessKeyId}\nAWS_SECRET_ACCESS_KEY=${c.SecretAccessKey}\nAWS_SESSION_TOKEN=${c.SessionToken}\nPLANT_AWS_EXPIRES=${c.Expiration}\n`);});'

# mint_bedrock_keys ROLE_ARN ENV_FILE [PROFILE]: assumes ROLE_ARN for one hour (aws command: $AWS, default aws) and writes the mode-600
# env file ENV_FILE (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN, PLANT_AWS_EXPIRES). Returns 1 on any failure.
mint_bedrock_keys() {
  local role=$1 out=$2 prof=()
  [ -n "${3:-}" ] && prof=(--profile "$3")
  "${AWS:-aws}" sts assume-role --role-arn "$role" --role-session-name "bench-$(date -u +%Y%m%dT%H%M%S)" --duration-seconds 3600 \
    --policy "$BEDROCK_POLICY" --output json "${prof[@]}" | (umask 077; node -e "$KEYS_JS" > "$out")
}

# mint_enterprise_keys ENV_FILE: the enterprise Claude Code setup (settings awsCredentialExport). Runs the auth helper (default
# `$HOME/.toolbox/bin/claude default-credential-export`; QH_CC_AUTH_CMD overrides, split on spaces), which prints assume-role-shaped JSON, and writes the
# same mode-600 env file as mint_bedrock_keys. Nothing is stored and no value is printed. These keys carry the helper's own role: they cannot be narrowed
# to InvokeModel. Returns 1 on any failure.
mint_enterprise_keys() {
  local -a cmd
  read -r -a cmd <<< "${QH_CC_AUTH_CMD:-$HOME/.toolbox/bin/claude default-credential-export}"
  "${cmd[@]}" 2> /dev/null | (umask 077; node -e "$KEYS_JS" > "$1")
}

# mint_keys MODE ENV_FILE [ROLE_ARN] [PROFILE]: MODE enterprise (mint_enterprise_keys) or bedrock-role (mint_bedrock_keys, needs ROLE_ARN).
mint_keys() {
  case "$1" in
    enterprise) mint_enterprise_keys "$2" ;;
    bedrock-role) mint_bedrock_keys "${3:?bedrock-role needs a role ARN}" "$2" "${4:-}" ;;
    *) echo "unknown --cc-auth $1 (enterprise or bedrock-role)" >&2; return 1 ;;
  esac
}

# keys_minutes_left ENV_FILE: whole minutes until the keys in ENV_FILE expire (0 when unreadable or expired).
keys_minutes_left() {
  local exp
  exp=$(sed -n 's/^PLANT_AWS_EXPIRES=//p' "$1" 2> /dev/null)
  node -e 'const t = Date.parse(process.argv[1]); console.log(Number.isFinite(t) ? Math.max(0, Math.floor((t - Date.now()) / 60000)) : 0)' "$exp"
}
