// SPDX-License-Identifier: Apache-2.0
'use strict';

// A kiro-cli preflight call (the model list, the login check) that fails with a transient service error is tried again a few
// times before the run stops. Study R stopped on one such error at 15:17 UTC on 2026-12-02 (`chat --list-models: error: service
// error`) though the same command worked minutes later. Only that service error is retried: a refused login, a missing model or
// a wrong binary fails at once, as before.

const { authFailureText } = require('./auth-failure.js');

/** The waits before the 2nd and 3rd try (three tries in all). */
const RETRY_DELAYS_MS = [30000, 60000];

/** True when a failed call's text is the CLI's transient service error and not an auth failure. */
function isTransient(text) {
  const t = String(text ?? '');
  return /\bservice error\b/i.test(t) && !authFailureText(t);
}

/** The text a failed execFile(Sync) call left: its stderr, stdout and message. */
const failText = (e) => `${e?.stderr ?? ''}\n${e?.stdout ?? ''}\n${e?.message ?? ''}`;

/** Blocks the thread for `ms` (a sync caller between tries). */
function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Runs `fn` (sync) and returns its value; on a transient service error waits `delays[i]` and tries again, saying so through `log`.
 * Any other error, or the last try's, is thrown unchanged.
 */
function retrySync(label, fn, { delays = RETRY_DELAYS_MS, log = (s) => process.stderr.write(`${s}\n`) } = {}) {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (e) {
      if (i >= delays.length || !isTransient(failText(e))) throw e;
      log(`bench: ${label}: transient service error (try ${i + 1} of ${delays.length + 1}); trying again in ${Math.round(delays[i] / 1000)} s`);
      sleepSync(delays[i]);
    }
  }
}

module.exports = { RETRY_DELAYS_MS, isTransient, failText, sleepSync, retrySync };
