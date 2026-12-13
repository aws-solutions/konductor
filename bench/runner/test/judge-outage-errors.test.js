// SPDX-License-Identifier: Apache-2.0
'use strict';

// Which provider errors a judge waits out (bench/judge/outage.js): the clean-study pool (SERVICE_ERROR, run-rerun-v5)
// and the skill benchmark (UNAVAILABLE_ERROR, scripts/bench judge-job and the kiro pre-check). Owner 12-11: Ergo's
// "experiencing high traffic" ModelThrottleError is the same transient outage as "temporarily unavailable".

const test = require('node:test');
const assert = require('node:assert/strict');
const { SERVICE_ERROR, UNAVAILABLE_ERROR } = require('../../judge/outage.js');

const HIGH_TRAFFIC = 'kiro-cli exit 1, status null: Error: amazon-ergo is experiencing high traffic. Try again, or select another model. (code -32000): {"errorType":"ModelThrottleError","retryErrorType":"THROTTLING"} - it is throttling requests';
const UNAVAILABLE = "kiro-cli exit 1, status null: an error in the response stream: The model you've selected is temporarily unavailable.";

test('both outage errors of Ergo are waited out by the clean-study pool and the skill benchmark', () => {
  for (const message of [HIGH_TRAFFIC, UNAVAILABLE, 'amazon-ergo is experiencing high traffic', '{"errorType":"ModelThrottleError"}', '"retryErrorType":"THROTTLING"']) {
    assert.ok(SERVICE_ERROR.test(message), `pool: ${message}`);
    assert.ok(UNAVAILABLE_ERROR.test(message), `skill bench: ${message}`);
  }
});

test('Ergo\'s "throttled by the service" stream error (row 54e, 12-13) is an outage for the skill benchmark, any case', () => {
  const THROTTLED = 'kiro-cli exit 1, status null: Internal error (code -32603): Encountered an error in the response stream: The request was throttled by the service (request_id: e404b63a-6689-4126-90a9-61b0b4fd1f81)';
  for (const message of [THROTTLED, 'The request was THROTTLED by the service']) {
    assert.ok(UNAVAILABLE_ERROR.test(message), `skill bench: ${message}`);
    assert.ok(SERVICE_ERROR.test(message), `pool: ${message}`);
  }
});

test('every other error stays a failure; a plain throttle keeps its quick retries in the skill benchmark', () => {
  for (const message of ['exit 7: boom', 'invalid reply (not_json)', 'AccessDeniedException: not authorized', 'timed out after 600000 ms'])
    assert.ok(!SERVICE_ERROR.test(message) && !UNAVAILABLE_ERROR.test(message), message);
  assert.ok(!UNAVAILABLE_ERROR.test('ThrottlingException: rate exceeded'), 'a Bedrock throttle is retried at once (retry.js)');
});
