// SPDX-License-Identifier: Apache-2.0
'use strict';

// How a harness learns that the run goes through the Bedrock gateway: the shell that starts the bench sets BENCH_GATEWAY_URL and
// BENCH_GATEWAY_TOKEN (see bench/ops/bedrock-gateway.sh) in the bench process instead of any key. The harness then gives the agent the
// gateway address and token and no key, whatever keys the bench process may also hold.

const URL_VAR = 'BENCH_GATEWAY_URL';
const TOKEN_VAR = 'BENCH_GATEWAY_TOKEN';
const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

/** { url, token } when `env` names a gateway, else null. Throws when only one variable is set or the URL is not http://127.0.0.1:PORT. */
function gatewayOf(env = process.env) {
  const url = env[URL_VAR];
  const token = env[TOKEN_VAR];
  if (!url && !token) return null;
  if (!url || !token) throw new Error(`${URL_VAR} and ${TOKEN_VAR} go together`);
  if (!LOOPBACK_URL.test(url)) throw new Error(`${URL_VAR} must be http://127.0.0.1:PORT (the agent never talks to another address)`);
  if (!/^[0-9a-f]{16,}$/.test(token)) throw new Error(`${TOKEN_VAR} is not a gateway token`);
  return { url, token };
}

module.exports = { gatewayOf, URL_VAR, TOKEN_VAR };
