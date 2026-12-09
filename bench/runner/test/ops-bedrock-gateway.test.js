// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/bedrock-gateway.sh (B-017): the sourced gateway helpers. Tested here: gateway_feed_cmd, gateway_spent_usd and
// gateway_stop. gateway_start needs the real gateway and a feed; the gateway's own tests cover those.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const LIB = path.join(__dirname, '..', '..', 'ops', 'bedrock-gateway.sh');

function bash(body, env = {}) {
  return spawnSync('bash', ['-c', `. '${LIB}'; ${body}`], { encoding: 'utf8', env: { ...process.env, ...env } });
}

test('gateway_feed_cmd enterprise: the auth helper, QH_CC_AUTH_CMD split on spaces when set', () => {
  const dflt = bash('gateway_feed_cmd enterprise; printf "%s\\n" "${GW_FEED[@]}"', { HOME: '/h', QH_CC_AUTH_CMD: '' });
  assert.equal(dflt.stdout, '/h/.toolbox/bin/claude\ndefault-credential-export\n');
  const over = bash('gateway_feed_cmd enterprise; printf "%s\\n" "${GW_FEED[@]}"', { QH_CC_AUTH_CMD: 'my-helper --json' });
  assert.equal(over.stdout, 'my-helper\n--json\n');
});

test('gateway_feed_cmd bedrock-role: assume-role under the InvokeModel-only policy, the profile only when given', () => {
  const r = bash('gateway_feed_cmd bedrock-role arn:aws:iam::1:role/r; printf "%s\\n" "${GW_FEED[@]}"', { AWS: 'fake-aws' });
  const a = r.stdout.trim().split('\n');
  assert.deepEqual(a.slice(0, 5), ['fake-aws', 'sts', 'assume-role', '--role-arn', 'arn:aws:iam::1:role/r']);
  assert.ok(a.some((x) => /^bench-\d{8}T\d{6}$/.test(x)), 'session name');
  const policy = JSON.parse(a[a.indexOf('--policy') + 1]);
  assert.deepEqual(policy.Statement[0].Action, ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream']);
  assert.ok(!a.includes('--profile'));
  const withProfile = bash('gateway_feed_cmd bedrock-role arn:aws:iam::1:role/r prof; printf "%s\\n" "${GW_FEED[@]}"');
  const b = withProfile.stdout.trim().split('\n');
  assert.deepEqual(b.slice(-2), ['--profile', 'prof']);
});

test('gateway_feed_cmd: a missing role ARN fails, and an unknown mode returns 1 with a message', () => {
  const noRole = bash('gateway_feed_cmd bedrock-role');
  assert.notEqual(noRole.status, 0);
  assert.match(noRole.stderr, /bedrock-role needs a role ARN/);
  const unknown = bash('gateway_feed_cmd nope; echo rc=$?');
  assert.match(unknown.stdout, /rc=1/);
  assert.match(unknown.stderr, /unknown --cc-auth nope/);
});

test('gateway_spent_usd: the file value, and 0 for a missing or unreadable file', () => {
  const dir = mkScratch('gwlib-');
  fs.writeFileSync(path.join(dir, 'spend.json'), '{"spentUsd":1.25}');
  fs.writeFileSync(path.join(dir, 'bad.json'), 'not json');
  const r = bash(`for f in spend.json bad.json none.json; do gateway_spent_usd '${dir}'/$f; done`);
  assert.deepEqual(r.stdout.trim().split('\n'), ['1.25', '0', '0']);
});

test('gateway_stop: ends a started pid and clears the variables', () => {
  const r = bash('sleep 30 & GW_SERVE_PID=$!; GW_URL=u; GW_TOKEN=t; gateway_stop; kill -0 $! 2>/dev/null && echo alive || echo gone; echo "[$GW_SERVE_PID][$GW_URL][$GW_TOKEN]"');
  assert.deepEqual(r.stdout.trim().split('\n'), ['gone', '[][][]']);
});
