// SPDX-License-Identifier: Apache-2.0
/**
 * The kiro judge call of one seat: which seats go through the pinned kiro-cli (kiro-judge.js) and how its caller is
 * built. Moved out of judge-job.js (D-443 part 5, D-406); judge-job.js and job.js use it from here.
 */
'use strict';

const os = require('os');
const path = require('path');

const { judgeBackend } = require('./config');
const kiroJudge = require('./kiro-judge');
const { KIRO_LEDGER_FILE } = kiroJudge;
const { makeKiroCaller } = require('../../../bench/judge/model');
const { defaultAuthDb } = require('../../../bench/runner/lib/sandbox');

/**
 * The call one judge seat makes. A seat whose backend is `kiro` (judge_backend_by_seat) goes through the pinned
 * kiro-cli (kiro-judge.js), with the run's credit ledger `<outDir>/kiro-ledger.jsonl` and the kiro_cap_credits cap;
 * every other seat keeps `judgeCall` (OpenCode on Bedrock). The kiro call carries `backend`, `ledgerFile` and
 * `capCredits` so the plan and the tests can read where it goes. `kiroCaller` replaces kiro-cli in tests.
 */
function judgeCallFor({ seat, config, layout, judgeCall, kiroCaller = null }) {
  if (judgeBackend(config, seat) !== 'kiro') return judgeCall;
  const ledgerFile = path.join(layout.outDir, KIRO_LEDGER_FILE);
  const capCredits = config.kiro_cap_credits;
  const call = async ({ modelId, prompt, label, timeoutMs = kiroJudge.DEFAULT_TIMEOUT_MS }) =>
    kiroJudge.judgeCall({ ledgerFile, capCredits, modelId, prompt, label, timeoutMs, caller: kiroCaller ?? pinnedKiroCaller(timeoutMs) });
  return Object.assign(call, { backend: 'kiro', ledgerFile, capCredits });
}

/**
 * The caller of one kiro judge call: the pinned kiro-cli (checked by sha256 first, kiro-judge.js checkedKiroBin)
 * through the bench judge caller, which gives each call its own scratch HOME and a new conversation, with no resume
 * flag and no stored reply read back. Built per call, so no session is shared.
 * `kiroBin`, `authDb` and `scratchRoot` default to the pinned binary, the auth db and the OS temp dir; tests override them.
 */
function pinnedKiroCaller(timeoutMs, { kiroBin = kiroJudge.checkedKiroBin().bin, authDb = defaultAuthDb(), scratchRoot = os.tmpdir() } = {}) {
  return makeKiroCaller({ authDb, timeoutMs, scratchRoot, kiroBin });
}

module.exports = { judgeCallFor, pinnedKiroCaller };
