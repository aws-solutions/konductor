// SPDX-License-Identifier: Apache-2.0
/**
 * A judge seat that runs through the pinned kiro-cli instead of OpenCode (run-sheet row 54: Amazon Ergo has no
 * Bedrock model id for OpenCode, so the calibrated panel luna, Ergo, grok needs this for its Ergo seat). It answers
 * with the result shape of opencode.js judgeCall, so judge-job.js treats both alike, and it spends credits, never USD:
 *
 *   - the kiro-cli build is the bench pin (bench/ops/lib.sh KIRO_PIN_BIN, KIRO_PIN_SHA), checked by sha256 before any
 *     call (bench/cap/creditledger.js assertPinned);
 *   - each call is a fresh session: the bench judge caller (bench/judge/model.js makeKiroCaller) gives it its own
 *     scratch HOME, a new conversation, no resume flag, and no stored reply is ever read back;
 *   - each call reserves 15 credits in the run's credit ledger before it starts and settles to its real credits
 *     after (creditledger.js reserveCredits, settleCredits), and a call whose reserve would pass the cap never starts.
 */
'use strict';

const fs = require('fs');
const { UNAVAILABLE_ERROR } = require('../../../bench/judge/outage');
const { WORST_PER_CALL, PaidCallRefused, kiroPin, assertPinned, ledgerSpent, reserveCredits, settleCredits } = require('../../../bench/cap/creditledger');

/** Each call runs in a new kiro-cli session (own scratch HOME, no resume); the plan prints this. */
const FRESH_SESSION = true;
/**
 * Measured credits of one Amazon Ergo judge call: the mean and the highest of the clean-study judge pass (run-sheet
 * row 48, 12-09, whole-run prompts). A benchmark answer is shorter, so these price high.
 * The p90 is the mean times 1.60, the p90-to-mean ratio of 912 Ergo calls of the same study (2.58).
 * shortcut: one measured judge; replace with this benchmark's own figures after the row-54 pilot (its first 6 calls,
 * 12-11: mean 0.81, highest 1.07, so these price about twice high).
 */
const MEASURED_JUDGE_CREDITS = Object.freeze({ mean: 1.61, p90: 2.58, high: 3.46 });
/**
 * Measured credits of one one-turn Kiro subject answer (kiro-subject.js, row 55): 62 claude-sonnet-5.5 answers of the
 * keep-or-prune pilot ledgers (/var/tmp/konductor-kp-pilot, 11-23, quick depth: one turn, no tools, the unit's text
 * inlined in the keep arm). Kept here beside the judge figures so the plan prices both without loading the runner.
 * shortcut: those tasks, not this benchmark's; replace with row 55's own figures after its first run.
 */
const MEASURED_SUBJECT_CREDITS = Object.freeze({ mean: 0.16, p90: 0.236, high: 0.331 });
/** The credit ledger of a run's kiro judge seats, beside the USD ledger in bench/out. */
const KIRO_LEDGER_FILE = 'kiro-ledger.jsonl';
/** The default call timeout: a judge reply on a whole answer, as the bench judge allows. */
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

/** A stop that must not be retried as a provider failure: the cap, or a pin that does not match (judge-job.js). */
class KiroJudgeStop extends Error {
  constructor(message) {
    super(message);
    this.name = 'KiroJudgeStop';
    this.fatal = true;
  }
}

/** The pre-check of a kiro seat (owner 12-11): this many last calls, all failed unavailable, within this window. */
const OUTAGE_CALLS = 3;
const OUTAGE_WINDOW_MS = 30 * 60 * 1000;

/**
 * True when the last OUTAGE_CALLS settled calls of `model` in the credit ledger all failed with a provider-unavailable
 * error (bench/judge/outage.js UNAVAILABLE_ERROR) within OUTAGE_WINDOW_MS of `now`. A row with no error (a success,
 * or one written before the error was recorded) is no outage. The judge job then asks the seat once before its pool.
 * @param {string} ledgerFile the credit ledger
 * @param {string} model the seat's model id
 * @param {number} now the time in ms
 */
function recentOutage(ledgerFile, model, now) {
  let text;
  try {
    text = fs.readFileSync(ledgerFile, 'utf8');
  } catch {
    return false;
  }
  const settles = [];
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (row.type === 'settle' && row.model === model) settles.push(row);
    } catch {
      // A torn line is no call.
    }
  }
  const last = settles.slice(-OUTAGE_CALLS);
  return last.length === OUTAGE_CALLS && last.every((row) => row.real == null && UNAVAILABLE_ERROR.test(row.error || '') && now - Date.parse(row.at) <= OUTAGE_WINDOW_MS);
}

/** Credits the ledger counts so far (settled, plus open and expired reserves). */
const creditsSpent = (ledgerFile) => ledgerSpent(ledgerFile);

/**
 * The pinned kiro-cli build, checked by sha256: { bin }. Throws KiroJudgeStop for a missing file or another build.
 * The caller that runs it (bench/judge/model.js makeKiroCaller) is built in judge-job.js, which may spawn; this file
 * is also loaded by the plan, a dry run, so it starts nothing.
 */
function checkedKiroBin() {
  const { bin, sha } = kiroPin();
  try {
    assertPinned(bin, sha);
  } catch (error) {
    throw new KiroJudgeStop(error.message);
  }
  return { bin };
}

/**
 * One judge call through kiro-cli. Returns { ok, text, credits, costUnit: 'credits', reportedUsd: 0, usage: null,
 * usageSource, modelStarted, ms, toolCalls: 0, timedOut, cutOff: false, error, stderr }.
 * @param {object} o
 * @param {string} o.ledgerFile the run's credit ledger (layout.outDir/kiro-ledger.jsonl)
 * @param {number} o.capCredits the credit cap all kiro seats share (kiro_cap_credits)
 * @param {string} o.modelId the kiro-cli model id of the seat
 * @param {string} o.prompt the judge prompt; @param {string} o.label the ledger label
 * @param {number} [o.timeoutMs] the call timeout
 * @param {Function} o.caller async ({model, prompt}) => {text, credits, error?, latencyMs}: the pinned kiro-cli
 *   (kiro-judge-call.js pinnedKiroCaller), or a stub in tests
 * @throws {KiroJudgeStop} when the cap or the pin refuses the call (nothing was called)
 */
async function judgeCall({ ledgerFile, capCredits, modelId, prompt, label, timeoutMs = DEFAULT_TIMEOUT_MS, caller }) {
  if (typeof caller !== 'function') throw new TypeError('kiro judge: caller must be a function');
  const call = caller;
  let held;
  try {
    held = reserveCredits({ ledger: ledgerFile, cap: capCredits, reserve: WORST_PER_CALL, label, model: modelId, timeoutMs });
  } catch (error) {
    if (!(error instanceof PaidCallRefused)) throw error;
    throw new KiroJudgeStop(`${label}: spent ${creditsSpent(ledgerFile)} + reserve ${WORST_PER_CALL} would pass the ${capCredits}-credit cap; nothing called`);
  }
  let reply;
  try {
    reply = await call({ model: modelId, prompt });
  } catch (error) {
    reply = { text: '', credits: null, error: String(error?.message ?? error) };
  }
  const real = Number.isFinite(reply.credits) ? reply.credits : null;
  const counted = real ?? WORST_PER_CALL;
  // The error goes in the settle row, so a later start can see that the seat's model is down (recentOutage).
  settleCredits({ ledger: ledgerFile, id: held.id, at: held.at, label, model: modelId, counted, extra: { real, error: reply.error ? String(reply.error).slice(0, 300) : null } });
  const text = reply.text ?? '';
  const timedOut = /timed out/.test(reply.error ?? '');
  const ok = !reply.error && text.trim().length > 0;
  return {
    ok,
    text,
    credits: counted,
    costUnit: 'credits',
    reportedUsd: 0,
    usage: null,
    usageSource: real === null ? 'none' : 'kiro-metering',
    modelStarted: true,
    ms: reply.latencyMs ?? 0,
    toolCalls: 0,
    timedOut,
    cutOff: false,
    error: ok ? null : (reply.error ?? 'empty reply'),
    stderr: '',
  };
}

module.exports = { FRESH_SESSION, MEASURED_JUDGE_CREDITS, MEASURED_SUBJECT_CREDITS, KIRO_LEDGER_FILE, DEFAULT_TIMEOUT_MS, KiroJudgeStop, checkedKiroBin, judgeCall, creditsSpent, recentOutage, OUTAGE_CALLS, OUTAGE_WINDOW_MS };
