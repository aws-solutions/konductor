// SPDX-License-Identifier: Apache-2.0
'use strict';

// With a gateway named in the bench process env, the agent under test (Claude Code, OpenCode) gets the gateway address and token and
// no AWS key, no profile variable, no credentials file, even when the bench process itself holds keys. No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const cc = require('../../plugins/claude-code/harness.js');
const oc = require('../../plugins/opencode/harness.js');
const { gatewayOf } = require('../../sdk').bedrockGateway;

const GW = { BENCH_GATEWAY_URL: 'http://127.0.0.1:41234', BENCH_GATEWAY_TOKEN: 'abcdef0123456789abcdef0123456789' };
const SECRET = 'fakeSecretValue/0123456789abcdefghijklmnop';
const KEY_ID = 'ASIAFAKEFAKEFAKEFAKE';
const SESSION = 'fakeSessionTokenValue0123456789';
// Keys in the bench process: they must not reach the agent.
const KEYS = { AWS_ACCESS_KEY_ID: KEY_ID, AWS_SECRET_ACCESS_KEY: SECRET, AWS_SESSION_TOKEN: SESSION, AWS_PROFILE: 'p', AWS_SHARED_CREDENTIALS_FILE: '/s', AWS_CONFIG_FILE: '/c', AWS_BEARER_TOKEN_BEDROCK: 'bearer-x' };
const ARM = { id: 'cc-x', vanilla: false };

const looksLikeKey = (v) => /ASIA[A-Z0-9]{16}|AKIA[A-Z0-9]{16}/.test(v) || v.includes(SECRET) || v.includes(SESSION);

test('gatewayOf: none, both, one without the other, a non-loopback URL, a malformed token', () => {
  assert.equal(gatewayOf({}), null);
  assert.deepEqual(gatewayOf(GW), { url: GW.BENCH_GATEWAY_URL, token: GW.BENCH_GATEWAY_TOKEN });
  assert.throws(() => gatewayOf({ BENCH_GATEWAY_URL: GW.BENCH_GATEWAY_URL }), /go together/);
  assert.throws(() => gatewayOf({ ...GW, BENCH_GATEWAY_URL: 'http://10.0.0.5:80' }), /127\.0\.0\.1/);
  assert.throws(() => gatewayOf({ ...GW, BENCH_GATEWAY_URL: 'https://127.0.0.1:80' }), /127\.0\.0\.1/);
  assert.throws(() => gatewayOf({ ...GW, BENCH_GATEWAY_TOKEN: 'x y' }), /not a gateway token/);
});

test('Claude Code with a gateway: base URL, skip-auth and the token header; no AWS key or profile variable, whatever the bench holds', () => {
  const { env, unset } = cc.envSetup({ arm: ARM, ctx: {}, home: '/h', tmpdir: '/t', baseEnv: { PATH: '/bin', ...KEYS, ...GW } });
  assert.equal(env.ANTHROPIC_BEDROCK_BASE_URL, GW.BENCH_GATEWAY_URL);
  assert.equal(env.CLAUDE_CODE_SKIP_BEDROCK_AUTH, '1');
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, '1');
  assert.equal(env.ANTHROPIC_CUSTOM_HEADERS, `x-bench-token: ${GW.BENCH_GATEWAY_TOKEN}`);
  for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE', 'AWS_BEARER_TOKEN_BEDROCK', 'BENCH_GATEWAY_URL', 'BENCH_GATEWAY_TOKEN']) assert.equal(k in env, false, k);
  for (const [k, v] of Object.entries(env)) assert.equal(looksLikeKey(String(v)), false, `${k} holds a key`);
  assert.ok(unset.includes('AWS_PROFILE'));
  // The only AWS_ names left are the region and the instance-metadata switch; none is a credential.
  assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('AWS_')).sort(), ['AWS_DEFAULT_REGION', 'AWS_EC2_METADATA_DISABLED', 'AWS_REGION']);
});

test('Claude Code with a gateway needs no keys in the bench process; without one it still does', () => {
  assert.doesNotThrow(() => cc.runCredentials({ opts: {}, env: { ...GW } }));
  assert.throws(() => cc.runCredentials({ opts: {}, env: {} }), /missing AWS_ACCESS_KEY_ID/);
});

test('Claude Code without a gateway keeps passing the exported keys (the --aws-profile and environment modes)', () => {
  const { env } = cc.envSetup({ arm: ARM, ctx: {}, home: '/h', tmpdir: '/t', baseEnv: { PATH: '/bin', ...KEYS } });
  assert.equal(env.AWS_ACCESS_KEY_ID, KEY_ID);
  assert.equal('ANTHROPIC_BEDROCK_BASE_URL' in env, false);
});

test('OpenCode with a gateway: its config names the gateway as the provider endpoint, the env holds the token as its bearer token, no credentials file, no profile', () => {
  const home = tmp();
  try {
    const prev = { ...process.env };
    Object.assign(process.env, KEYS, GW);
    let env; let cfg; let meta;
    try {
      ({ env } = oc.envSetup({ arm: ARM, config: { model: 'x' }, ctx: { awsProfile: 'bench' }, home, tmpdir: path.join(home, 't') }));
      meta = oc.installInto(home, { arm: { id: 'oc-x', vanilla: true }, prepared: {}, ctx: { awsProfile: 'bench', awsCredsFile: '/nowhere' }, config: { model: 'us.anthropic.claude-sonnet-5-5', effort: 'high' }, outDir: null });
      cfg = JSON.parse(fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8'));
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
      Object.assign(process.env, prev);
    }
    assert.ok(meta);
    assert.equal(cfg.provider['amazon-bedrock'].options.endpoint, GW.BENCH_GATEWAY_URL);
    assert.equal(env.AWS_BEARER_TOKEN_BEDROCK, GW.BENCH_GATEWAY_TOKEN);
    for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE', 'BENCH_GATEWAY_URL', 'BENCH_GATEWAY_TOKEN']) assert.equal(k in env, false, k);
    for (const [k, v] of Object.entries(env)) assert.equal(looksLikeKey(String(v)), false, `${k} holds a key`);
    assert.equal(fs.existsSync(path.join(home, '.aws')), false, 'no credentials file in the agent HOME');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('OpenCode needs no --aws-creds-file when a gateway is named', () => {
  const prev = { ...process.env };
  Object.assign(process.env, GW);
  try { assert.deepEqual(oc.credentialsFile({ opts: {} }), { awsCredsFile: null, awsProfile: null }); } finally {
    for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
  }
  assert.throws(() => oc.credentialsFile({ opts: {} }), /--aws-creds-file is required/);
});
