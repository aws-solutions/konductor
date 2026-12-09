// SPDX-License-Identifier: Apache-2.0
'use strict';

const { loadSchema, validate } = require('./schema.js');
const { resultFields, capInvocationOf } = require('./skills.js');
const { aggregateHidden, aggregateRegression, aggregateGroup } = require('./check-matcher.js');
const { autonomyFields } = require('./autonomy.js');
const { provenanceOf } = require('./runconfig.js');
const { kiroInstallHarness, costUnitOf, DEFAULT_RUNTIME, RUNTIMES } = require('./harness/runtime.js');
const { isComparableMode } = require('./isolate.js');
const { oracleResult } = require('./oracle.js');
const { forcedLoadResult } = require('./forced-must-load.js');

const isolationOf = (mode) => (typeof mode === 'string' && mode && mode !== 'auto' ? mode : 'none');

function classifyStatus({ timedOut, exitCode, runFinishedStatus }) {
  if (timedOut) return 'timeout';
  if (exitCode !== 0 || runFinishedStatus !== 'success') return 'error';
  return 'success';
}

const CREDIT_TOLERANCE = 0.02;

// Compares the stream's credits with the per-session metering in the session files.
// Subagent sessions carry no turn metadata, so a full comparison needs every session
// to have it; otherwise the session total can only be a lower bound of the stream total.
function crossCheckCredits(streamCredits, sessions) {
  const withTurns = sessions.filter((s) => s && s.turns > 0);
  const total = withTurns.reduce((n, s) => n + s.meteringTotal, 0);
  const full = sessions.length > 0 && withTurns.length === sessions.length;
  const tol = Math.max(0.001, CREDIT_TOLERANCE * Math.max(total, streamCredits));
  const mismatch = withTurns.length > 0 && (full ? Math.abs(total - streamCredits) > tol : total > streamCredits + tol);
  return { total: withTurns.length ? total : null, mismatch };
}

// The result fields read straight from the parsed stream. `bench.js backfill` rewrites exactly these from a saved stream.
function streamFields(agg, orch = null) {
  return {
    turnDurationMs: agg?.turnDurationMs ?? null,
    credits: agg && agg.meteringEntries > 0 ? agg.credits : null,
    meteringEntries: agg ? agg.meteringEntries : null,
    toolCalls: agg ? agg.toolCalls : null,
    workToolCalls: agg ? agg.workToolCalls : null,
    toolNames: agg ? agg.toolNames : null,
    subagentCalls: agg ? agg.subagentCalls : null,
    orch,
    flags: agg?.nonCreditUnits?.length ? ['meteringUnit'] : [],
  };
}

/**
 * Builds a result.json object.
 * agg: aggregateStream output (null if the run died before any parsing).
 * session: summarizeSessionJson of the parent session, or null.
 * transcript: {chars, bytes, partial}, summed over the parent and subagent sessions.
 * usage: USD runtimes only (costUnit usd), {tokens, costUsd, modelCalls, sessions} summed over the parent and all subagent sessions.
 * skills: {extraction, info} from the harness (see skills.js), or null.
 * orch: spawns, depth, review flow and phase documents (see orch-metrics.js), or null.
 * planCall: the Plan, Skills and Review gate lines and writer spawns (see plan-call.js), or null.
 * conv: the autonomy conversation (see autonomy.newConversation), for tasks with an autonomy block.
 * meta: runner-side facts {agentStarted, flags, infraError, runError, modelNormalized, rewrittenAgents, mcpSha256,
 *   isolation, homeTripwireHits, inFlightAtStart, creditsSessionTotal, plant (the scored plant field of a plant run)}.
 */
// A turn the model service cancelled on its own: stopReason "cancelled", no error text, no infra cause already named,
// and not the bench's own stop (credit limit, early stop). It is infra, not an agent failure (Fable review 2026-11-23).
const BENCH_STOPS = ['creditLimit', 'creditLimitExceeded', 'earlyStopped'];
function serviceCancelled(r) {
  if (!r || r.stopReason !== 'cancelled' || r.error || r.infraError) return false;
  return !(r.flags || []).some((f) => BENCH_STOPS.includes(f));
}
const CANCELLED_MSG = 'the model service cancelled the turn (stopReason cancelled, no error text)';

/**
 * The status, error, flags and stream fields of one run, before the result record is built. No file read.
 * config gives the expected model; meta.flags seeds the flags; the returned meta carries the service-cancelled
 * infra cause when one was found (DEBT D-339 split from buildResult).
 */
function runOutcome({ config, exec, agg, session, orch, transcript, meta }) {
  const flags = [...(meta.flags || [])];
  let status = classifyStatus({
    timedOut: exec.timedOut,
    exitCode: exec.exitCode,
    runFinishedStatus: agg?.runFinishedStatus ?? null,
  });
  let error = exec.error ?? null;
  if (meta.runError) error = [error, meta.runError].filter(Boolean).join(' | ');
  const sessionModel = session?.model ?? null;
  // A resumed conversation has one model entry per turn; any turn on another model invalidates the run.
  const expectedModel = config.canonicalModel ?? config.model;
  const wrongModel = [...new Set([...(session?.models ?? []), sessionModel].filter((m) => m && m !== expectedModel))];
  if (wrongModel.length) {
    flags.push('modelMismatch');
    if (status === 'success') status = 'error';
    error = [error, `parent session ran on ${wrongModel.join(', ')}, expected ${expectedModel}`].filter(Boolean).join(' | ');
  }
  const fromStream = streamFields(agg, orch);
  flags.push(...fromStream.flags);
  if (transcript?.partial) flags.push('transcriptPartial');
  if (serviceCancelled({ stopReason: agg?.stopReason, error, infraError: meta.infraError, flags })) {
    flags.push('serviceCancelled');
    meta = { ...meta, infraError: CANCELLED_MSG };
  }
  if (meta.infraError && status === 'success') status = 'error';
  // A run the bench killed at its own hard per-run credit limit ended as planned: a result, status 'limit', charged at
  // the kill (orchestrate.js CREDITS killedAt), never an infra failure (DEBT D-347). An infra cause found as well wins.
  if (status === 'error' && flags.includes('creditLimit') && !meta.infraError) status = 'limit';
  return { status, error, flags, meta, fromStream, sessionModel };
}

/**
 * The spend and usage fields of a result, in the order the result file has always had them: credits and their censoring, the per-run
 * credit limit, model calls, tokens, cost, region. `usd` is true for a harness billed in dollars; `censored` marks a run killed before its metering finished.
 */
function spendFields({ usd, credits, censored, creditsCensored, meta, usage, agg, session, fromStream, env }) {
  return {
    credits,
    creditsCensored,
    creditsLowerBound: creditsCensored ? credits ?? 0 : null,
    creditsCharged: null,
    creditsSessionTotal: meta.creditsSessionTotal ?? null,
    ...(meta.creditLimit != null ? { creditLimit: meta.creditLimit, creditOvershoot: meta.creditOvershoot ?? null } : {}),
    // The engine v3 estimate (credit-watch.js) at which the per-run limit killed the run; never metered credits.
    ...(meta.creditEstimate != null ? { creditEstimate: meta.creditEstimate } : {}),
    ...(meta.creditMeasured != null ? { creditMeasured: meta.creditMeasured } : {}),
    ...(meta.creditLimitMode ? { creditLimitMode: meta.creditLimitMode } : {}),
    ...(meta.creditLimitWarning ? { creditLimitWarning: meta.creditLimitWarning } : {}),
    modelCalls: usd
      ? (usage ? { meteringEntries: usage.modelCalls, totalRequestCount: usage.modelCalls } : null)
      : agg
        ? { meteringEntries: fromStream.meteringEntries, totalRequestCount: session?.totalRequestCount ?? null }
        : null,
    // kiro-cli runs have no `usage`; their counts come from the stream when kiro-cli reports them (null when it does not).
    tokens: usage?.tokens ?? agg?.tokens ?? null,
    costUsd: usage?.costUsd ?? null,
    costCensored: usd ? censored : null,
    costUsdCharged: null,
    sessionsRolledUp: usage?.sessions ?? null,
    region: usd ? env?.region ?? null : null,
  };
}

/** The result fields present only when the run produced them, so every other result keeps exactly the fields it always had. */
function optionalFields(meta, exec) {
  return {
    ...(meta.claudeCode ? { claudeCode: meta.claudeCode } : {}),
    ...(meta.unscrubbed?.length ? { unscrubbedFiles: meta.unscrubbed } : {}),
    ...(meta.tamperedFiles?.length ? { tamperedFiles: meta.tamperedFiles } : {}),
    ...(meta.lostHomePaths?.length ? { lostHomePaths: meta.lostHomePaths } : {}),
    ...(meta.engineKillCommand ? { engineKillCommand: meta.engineKillCommand } : {}),
    ...(meta.usageUnavailableReason ? { usageUnavailableReason: meta.usageUnavailableReason } : {}),
    ...(meta.plant ? { plant: meta.plant } : {}),
    ...(exec.sessions ? { sessions: exec.sessions, sessionsPlanned: exec.sessionsPlanned } : {}),
  };
}

function buildResult({ arm, task, replicate, config, exec, agg, session, usage = null, skills = null, orch = null, planCall = null, checks, transcript, env, meta: metaIn = {}, conv = null }) {
  const runtime = arm.runtime ?? DEFAULT_RUNTIME;
  const usd = costUnitOf(runtime) === 'usd';
  const { status, error, flags, meta, fromStream, sessionModel } = runOutcome({ config, exec, agg, session, orch, transcript, meta: metaIn });
  const { credits } = fromStream;
  const finished = (agg?.runFinishedStatus ?? null) !== null;
  const agentStarted = meta.agentStarted !== false;
  // A run that failed to log in never ran a turn, so nothing was spent and there is no lower bound to estimate.
  const authFailure = meta.authFailure ?? null;
  // The same holds for a run whose agent binary could not be launched.
  const launchFailure = meta.launchFailure ?? null;
  // A timeout is censored even when runFinished was seen: the kill can land before a late turn's metering event.
  const censored = agentStarted && !authFailure && !launchFailure && (status === 'timeout' || status === 'limit' || (status === 'error' && !finished));
  const creditsCensored = censored && !usd;

  return {
    schemaVersion: RESULT_SCHEMA_VERSION,
    armId: arm.id,
    armLabel: arm.label,
    ref: arm.ref,
    commitSha: arm.commitSha,
    ...provenanceOf(arm),
    harness: runtime,
    // The arm's konductor install kind (arms.js armKind: none, plant, claude, kiro-cli-v2). Arm records built before FW-28 call it harness.
    installHarness: usd || arm.vanilla || !config.agentEngine ? arm.armKind ?? arm.harness : kiroInstallHarness(config.agentEngine),
    harnessVersion: env?.harnessVersion ?? env?.kiroCliVersion ?? null,
    model: config.model,
    effort: config.effort,
    taskId: task.id,
    replicate,
    status,
    exitCode: exec.exitCode,
    runFinishedStatus: agg?.runFinishedStatus ?? null,
    stopReason: agg?.stopReason ?? null,
    runStartedAt: exec.startedAt ?? null,
    wallClockMs: exec.wallClockMs,
    turnDurationMs: fromStream.turnDurationMs,
    ...spendFields({ usd, credits, censored, creditsCensored, meta, usage, agg, session, fromStream, env }),
    toolCalls: fromStream.toolCalls,
    workToolCalls: fromStream.workToolCalls,
    toolNames: fromStream.toolNames,
    subagentCalls: fromStream.subagentCalls,
    orch: fromStream.orch,
    contextUsagePercentage: agg?.contextUsagePercentage ?? null,
    transcriptBytes: transcript?.bytes ?? null,
    transcriptPartial: transcript ? Boolean(transcript.partial) : null,
    estTokens: usd
      ? (usage ? { value: usage.tokens.total, isEstimate: false } : null)
      : transcript?.chars == null ? null : { value: Math.round(transcript.chars / 4), isEstimate: true },
    finalText: agg?.finalText ?? null,
    finalTextTruncated: agg?.finalTextTruncated ?? null,
    askedUser: agg?.askedUser ?? null,
    skillsMcpOk: agg?.skillsMcpOk ?? null,
    checks: checks || [],
    hiddenTests: aggregateHidden(checks),
    regressionTests: aggregateRegression(checks),
    contamination: meta.contamination ?? null,
    kiroCliVersion: env?.kiroCliVersion ?? null,
    modelListSnapshotPath: env?.modelListSnapshotPath ?? null,
    sessionModel,
    ...(agg?.configuredModel ? { streamModel: agg.configuredModel } : {}),
    sessionId: agg?.sessionId ?? null,
    agent: arm.agent,
    agentEngine: config.agentEngine ?? null,
    modelNormalized: meta.modelNormalized ?? false,
    rewrittenAgents: meta.rewrittenAgents ?? [],
    mcpSha256: meta.mcpSha256 ?? null,
    isolation: isolationOf(meta.isolation),
    comparable: isComparableMode(meta.isolation),
    homeTripwireHits: meta.homeTripwireHits ?? null,
    inFlightAtStart: meta.inFlightAtStart ?? null,
    flags: [...new Set(flags)],
    infraError: meta.infraError ?? null,
    authFailure,
    launchFailure,
    error,
    ...resultFields({ extraction: skills?.extraction ?? null, info: skills?.info ?? null, task, arm, extras: skills?.extras ?? null, order: skills?.order ?? null }),
    capInvocation: capInvocationOf({ agg, extraction: skills?.extraction ?? null, sops: skills?.info?.catalog?.sops ?? [] }),
    triggerQuery: task.triggerQuery ? { ...task.triggerQuery, rep: replicate } : null,
    variant: arm.variant ?? null,
    armPrefix: arm.prefixInfo ? { ...arm.prefixInfo } : null,
    oracle: oracleResult(arm, task),
    // Only on a forced arm's runs, so every other result keeps exactly the fields it always had.
    ...(forcedLoadResult(arm, task) ? { forcedLoad: forcedLoadResult(arm, task) } : {}),
    armAgentModels: arm.agentModels ?? null,
    armConfig: arm.armConfig ?? null,
    // Only on a pre-registered prompt-fix task or a run that wrote a Plan line (plan-call.js).
    ...require('./plan-call.js').planCallFields(planCall, task.id),
    ...optionalFields(meta, exec),
    ...(autonomyFields({ task, conv, checks: checks || [], finalText: agg?.finalText ?? null, aggregateGroup }) ?? {}),
  };
}

function errorResult({ arm, task, replicate, config, env, message, meta, conv = null }) {
  return buildResult({
    arm, task, replicate, config,
    exec: { timedOut: false, exitCode: null, wallClockMs: null, error: message },
    agg: null, session: null, checks: [], transcript: null, env, meta, conv,
  });
}

function skippedResult({ arm, task, replicate, config, env, reason = 'budget reached' }) {
  return { ...errorResult({ arm, task, replicate, config, env, message: reason }), status: 'budget_skipped', creditsCensored: false, creditsLowerBound: null, ...(costUnitOf(arm.runtime) === 'usd' ? { costCensored: false } : {}) };
}

// The result.json format version. Bump it when a reader must tell two shapes apart; results written before the field
// existed have none and read as 1.
const RESULT_SCHEMA_VERSION = 1;
/** The format version of a result read back from result.json: its `schemaVersion`, or 1 when it has none. */
const schemaVersionOf = (result) => result?.schemaVersion ?? 1;

/** Schema errors of `result`, plus one when its `harness` is not a registered runtime. */
function validateResult(result) {
  const errors = validate(loadSchema('result'), result);
  if (typeof result?.harness === 'string' && !RUNTIMES.includes(result.harness)) errors.push(`$.harness: "${result.harness}" is not a registered harness (${RUNTIMES.join(', ')})`);
  return errors;
}

module.exports = { serviceCancelled, streamFields, buildResult, errorResult, skippedResult, classifyStatus, validateResult, crossCheckCredits, RESULT_SCHEMA_VERSION, schemaVersionOf };
