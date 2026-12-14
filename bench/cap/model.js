// SPDX-License-Identifier: Apache-2.0
'use strict';

// The tool-less model call behind `cap draft` and the trigger proxy. It is the judge call: a headless kiro-cli in a
// scratch HOME with no agents or skills, an empty working directory, no tools trusted, and the credential copy removed
// after the call. `--model-cmd CMD` swaps in a command that reads the prompt on stdin (for tests and offline use).

const fs = require('node:fs');
const path = require('node:path');
const { makeKiroCaller, makeCmdCaller } = require('../judge/model.js');
const { resolveIsolation } = require('../runner/lib/isolate.js');
const sandbox = require('../runner/lib/sandbox.js');
const procs = require('../runner/lib/procs.js');
const { kiroPin, assertPinned } = require('./creditledger.js');

const DEFAULT_MODEL = 'claude-sonnet-5.5';
const TIMEOUT_MS = 300000;

const list = (v) => (v === undefined || v === true || v === '' ? [] : String(v).split(',').filter(Boolean));

/**
 * The kiro-cli file and the sha256 it must have (D-451): --kiro-bin, else the pinned build; --kiro-sha, else the pinned sha256
 * (both from bench/ops/lib.sh through kiroPin, the pin every paid path uses). A bare name is kept as it is, so assertPinned refuses it.
 */
function pinOfOpts(opts) {
  const pin = kiroPin();
  const given = opts['kiro-bin'] && opts['kiro-bin'] !== true ? String(opts['kiro-bin']) : null;
  const sha = opts['kiro-sha'] === undefined ? pin.sha : String(opts['kiro-sha']);
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('--kiro-sha takes 64 lowercase hex characters');
  return { bin: given === null ? pin.bin : given.includes('/') ? path.resolve(given) : given, sha };
}

/** The plan's line for the pin check: ok, NO (a paid start would stop), or not needed for a --model-cmd run. */
function pinLine(opts) {
  if (opts['model-cmd'] || process.env.BENCH_JUDGE_CMD) return 'check: kiro-cli pin: not needed (--model-cmd)';
  const { bin, sha } = pinOfOpts(opts);
  try {
    assertPinned(bin, sha);
    return `check: kiro-cli pin: ok (sha256 ${sha.slice(0, 12)})`;
  } catch (e) {
    return `check: kiro-cli pin: NO (${e.message}; a paid start would stop)`;
  }
}

/** { caller, cleanup }. `rawDir` keeps each call's raw stream for audit (kiro only). The kiro-cli file must be the pinned build. */
function makeCapCaller(opts, { rawDir = null, log = () => {} } = {}) {
  const cmd = opts['model-cmd'] || process.env.BENCH_JUDGE_CMD;
  if (cmd) return { caller: makeCmdCaller(String(cmd), { timeoutMs: TIMEOUT_MS }), cleanup: () => {} };
  const pin = pinOfOpts(opts);
  assertPinned(pin.bin, pin.sha);
  const authDb = opts['auth-db'] ? path.resolve(opts['auth-db']) : sandbox.defaultAuthDb();
  if (!fs.existsSync(authDb)) throw new Error(`kiro-cli auth database not found: ${authDb} (log in with kiro-cli first)`);
  const isolation = resolveIsolation(opts.isolate || 'auto');
  log(`isolation: ${isolation.mode} (${isolation.reason})`);
  const hide = [...list(opts.hide), ...list(process.env.BENCH_HIDE_EXTRA)];
  const removeHandlers = procs.installSignalHandlers({ flush: () => {}, log });
  const caller = makeKiroCaller({
    authDb, timeoutMs: TIMEOUT_MS, isolation: { mode: isolation.mode, hide }, rawDir,
    kiroBin: pin.bin,
  });
  return { caller, cleanup: () => { removeHandlers(); procs.removeAllScratch(); } };
}

module.exports = { makeCapCaller, pinOfOpts, pinLine, DEFAULT_MODEL };
