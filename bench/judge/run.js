// SPDX-License-Identifier: Apache-2.0
'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { loadTasks, requireTasks } = require('../runner/lib/tasks.js');
const { runPool } = require('../runner/lib/orchestrate.js');
const { loadRun } = require('../report/load.js');
const { checkJudgeModel, checkPanel, families, effectiveLimits, maxPromptBytes: promptBytesFor } = require('./config.js');
const { viewOf, chooseViewId, checkViewBackend, checkViewCaller, checkViewModes, viewCaller } = require('./view/index.js');
const { rubricPrompt, pairPrompt, gradedPrompt, retrySuffix, reaskSuffix } = require('./prompts.js');
const { parseJsonReply, validateRubricReply, validatePairReply, validateGradedReply } = require('./validate.js');
const { rubricScore, pairOutcome, combineOrderings, combineGraded } = require('./score.js');
const { withCache, hasCachedReply } = require('./model.js');
const { DEFAULT_JUDGE_QUOTE_RULE, JUDGE_QUOTE_RULES } = require('./quote.js');
const { dualCriteria, dualScores, matchersFor, checkRule, blankExpert, reaskReason, unquotedCriteria } = require('./views.js');
const { taskRevision, readAnswerKey } = require('./revision.js');
const { openLedger } = require('../runner/lib/credit-ledger.js');

// The worst case the spend guard counts for one D-149 re-ask: 15 credits (the owner's rule for any paid call), or on the
// opencode backend USD 0.05. shortcut: the USD figure is ten times the waves 4-12 mean call (USD 0.005); measure it
// per judge model when the observed-cost data covers re-asks.
const REASK_WORST_CREDITS = 15;
const REASK_WORST_USD = 0.05;
const { writeAtomic } = require('../runner/lib/owned.js');
const { DEFAULT_BACKEND, OPENCODE_BACKEND, checkBackend, planSalt } = require('./backends.js');
const { mergeRecords, addSpend } = require('./merge.js');
const { assertBlind } = require('./markers.js');
const { loadObserved, estimateFromObserved } = require('./observed-cost.js');
const { EXCLUSION_CLASS, SCRUB_CAUSE_CLASS, RUBRIC_POLICY, exclusionClassOfRun, exclusionClassOfReason } = require('./exclusion.js');

const runKey = (r) => `${r.armId}|${r.taskId}|${r.replicate}`;

/** `{ viewRecord }` of the last call that made one (what a judge view saw, e.g. the read order), else {}. */
const viewRecordOf = (calls) => {
  const last = [...calls].reverse().find((c) => c.viewRecord);
  return last ? { viewRecord: last.viewRecord } : {};
};

/**
 * The id of a judging pass (FW-6): the UTC day of `at` and a hash of the backend and each judge's model version, so two
 * invocations on one day with the same panel and versions are one pass, and a pass on another day, or after a judge model
 * changed, is another. `versions` maps judge -> model version. Compare refuses to pair judgments of two passes.
 */
function passIdOf({ backend, versions, at = new Date() }) {
  const panel = Object.keys(versions).sort().map((j) => [j, versions[j]]);
  return `${at.toISOString().slice(0, 10)}.${crypto.createHash('sha256').update(JSON.stringify({ backend, panel })).digest('hex').slice(0, 8)}`;
}

/** The model version a judgment records: the Bedrock model id on the opencode backend, else the judge id kiro-cli resolves. */
const judgeModelVersionOf = (backendInfo, judge) => backendInfo?.models?.[judge]?.bedrockModelId ?? judge;

// Runs that are not sent to a judge: the credential scrub could not finish (so the text may still hold a secret),
// the agent replaced its live output files or planted a link where the usage database should be, setup or post-run
// infrastructure failed, or no workspace was kept.
function notJudgedReason(r) {
  if ((r.result.flags || []).includes('credsUnscrubbed')) return 'credsUnscrubbed';
  if ((r.result.flags || []).includes('stdioTampered')) return 'stdioTampered';
  if ((r.result.flags || []).includes('usageDbTampered')) return 'usageDbTampered';
  if (r.result.infraError) return 'infraError';
  if (!fs.existsSync(path.join(r.dir, 'workspace')) || (r.result.flags || []).includes('snapshotFailed')) return 'no workspace';
  return null;
}

/** 'integrity' | 'gap' | null for a loaded run. A budget-skipped run never ran, so it is a gap. */
function exclusionClass(r) {
  if (r.result.status === 'budget_skipped') return 'gap';
  return exclusionClassOfRun(notJudgedReason(r), r.result);
}

/**
 * D-369: holds `worst` in the study ledger before a paid unit. Returns the hold id, null when the guard would be passed
 * (the unit must not start), or undefined when nothing is held (no cap, or a ledger without reservations).
 */
function holdFor(study, worst) {
  if (!study.reserve || study.budget === null) return undefined;
  return study.reserve({ worst });
}

/**
 * Writes the ledger rows of the calls a hold paid for. With a hold, the first row settles it (a unit that made no call
 * settles at 0; a failed unit whose calls reported no cost settles at the hold) and the rest are plain rows; without
 * one, every row is plain.
 */
function bookCalls(study, hold, rows, { failed = false, usdMode = false } = {}) {
  if (!hold) { for (const r of rows) study.record(r); return; }
  const [first = { kind: 'judge', unit: usdMode ? 'usd' : 'credits', credits: 0, ...(usdMode ? { usd: 0 } : {}) }, ...rest] = rows;
  const noCost = failed && rows.length > 0 && rows.every((r) => r.cached || !(usdMode ? r.usd : r.credits));
  study.settle(hold, noCost ? { ...first, credits: null, ...(usdMode ? { usd: null } : {}) } : first);
  for (const r of rest) study.record(r);
}

// One judged answer: call, validate, retry once with a short correction on a bad reply.
async function judgeOnce({ caller, model, prompt, check, maxPromptBytes = promptBytesFor(DEFAULT_BACKEND) }) {
  const calls = [];
  let parseFailures = 0;
  let p = prompt;
  let reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    // A local error: our code, before any call (the same prompt would fail again), so a pass stops on it at once instead of counting it as a model failure.
    if (Buffer.byteLength(p) > maxPromptBytes) return { error: `prompt too large to send (${Buffer.byteLength(p)} bytes, limit ${maxPromptBytes}); raise the backend's maxPromptBytes or the bundle limits`, local: true, calls, parseFailures };
    const r = await caller({ model, prompt: p, accept: (text) => { const parsed = parseJsonReply(text); return parsed.ok && check(parsed.value).ok; } });
    calls.push({
      credits: r.credits === undefined ? 0 : r.credits, latencyMs: r.latencyMs ?? null, cached: Boolean(r.cached), ...(r.cached ? { originalCredits: r.originalCredits ?? null } : {}),
      ...(r.usd !== undefined ? { usd: r.usd, ...(r.cached ? { originalUsd: r.originalUsd ?? null } : {}), tokens: r.tokens ?? null, ...(r.retries ? { retries: r.retries } : {}) } : {}),
      ok: !r.error, ...(r.viewRecord ? { viewRecord: r.viewRecord } : {}),
    });
    if (r.error) return { error: r.error, calls, parseFailures };
    const parsed = parseJsonReply(r.text);
    const checked = parsed.ok ? check(parsed.value) : parsed;
    // A reply read only after repairStrings (validate.js) fixed a stray quote mark or escape is marked, so a report can count them.
    if (checked.ok && parsed.repaired) calls[calls.length - 1].jsonRepaired = true;
    if (checked.ok && parsed.prefaced) calls[calls.length - 1].jsonPrefaced = true;
    if (checked.ok) return { value: checked, calls, parseFailures };
    parseFailures++;
    calls[calls.length - 1].ok = false;
    reason = checked.error;
    p = prompt + retrySuffix(reason);
  }
  return { error: `unusable after retry: ${reason}`, calls, parseFailures };
}

/**
 * Everything a judging pass decides before it calls anything: the checks on the backend and panel, the bundles, and the
 * list of calls. `judge --plan` stops here; runJudging goes on to make the calls.
 */
function prepareJudging(o) {
  const { runDir, benchDir, extraDirs = [], judges, modes, baseline, budgetCredits, budgetUsd = null, limits, explicitLimits = {}, redactions, log = () => {} } = o;
  const { backend, usdMode, part } = checkBackend({ backend: o.backend, budgetCredits, budgetUsd }, o.backendRegistry);
  const viewFlag = o.judgeView ?? null;
  if (viewFlag !== null) chooseViewId({ flag: viewFlag });
  const run = loadRun(runDir);
  // Verdicts from two backends are not comparable, so one results directory keeps one. Files from before the label existed are kiro.
  const earlier = run.judgments ? (run.judgments.backend ?? DEFAULT_BACKEND) : null;
  if (earlier && earlier !== backend) {
    throw new Error(`${runDir} was already judged on the ${earlier} backend; cannot add ${backend} judgments to it (one backend per panel per study). Judge a copy of the directory, or move judgments.json aside.`);
  }
  const tasks = loadTasks(benchDir, { extraDirs });
  const subject = o.subjectModel ?? run.config.model ?? run.runs[0].result.model;
  judges.forEach((j) => checkJudgeModel(j, subject, run.config.agentFamily));
  checkPanel(judges);

  const candidates = run.runs.filter((r) => r.result.status !== 'budget_skipped');
  const notJudged = candidates.map((r) => ({ armId: r.armId, taskId: r.taskId, replicate: r.replicate, reason: notJudgedReason(r) })).filter((r) => r.reason);
  const skipKeys = new Set(notJudged.map(runKey));
  const judged = candidates.filter((r) => !skipKeys.has(runKey(r)));
  for (const n of notJudged) log(`not judged ${runKey(n)}: ${n.reason}`);
  requireTasks(judged.map((r) => r.taskId), tasks, benchDir);
  // Each task's judge view, checked against the backend and the modes before anything is built or called.
  const viewOfTask = new Map();
  for (const id of new Set(judged.map((r) => r.taskId))) {
    const view = viewOf(chooseViewId({ flag: viewFlag, task: tasks.get(id) }));
    checkViewBackend(view, part);
    checkViewModes(view, modes);
    viewOfTask.set(id, view);
  }
  const inputs = new Map();
  const bundles = new Map();
  for (const r of judged) {
    const task = tasks.get(r.taskId);
    const input = viewOfTask.get(r.taskId).prepare({ runDir: r.dir, result: r.result, fixtureDir: task.fixtureDir, limits: effectiveLimits(task, limits, explicitLimits), redactions });
    inputs.set(runKey(r), input);
    bundles.set(runKey(r), input.bundle);
  }
  assertBlind(judged.map((r) => ({ armId: r.armId, taskId: r.taskId, replicate: r.replicate, markers: bundles.get(runKey(r)).meta?.armMarkers ?? [] })));
  const byKey = new Map(judged.map((r) => [runKey(r), r]));
  const revisions = new Map(judged.map((r) => [r.taskId, taskRevision(tasks.get(r.taskId))]));

  const units = [];
  const pairErrors = [];
  const gradedErrors = [];
  for (const judge of judges) {
    for (const r of judged) {
      if (modes.includes('rubric')) units.push({ kind: 'rubric', judge, run: r });
      if (modes.includes('pairwise') && r.armId !== baseline) {
        const base = byKey.get(`${baseline}|${r.taskId}|${r.replicate}`);
        if (!base) pairErrors.push({ judge, run: r });
        else for (const order of [1, 2]) units.push({ kind: 'pair', judge, run: r, base, order });
      }
      if (modes.includes('graded') && r.armId !== baseline) {
        const base = byKey.get(`${baseline}|${r.taskId}|${r.replicate}`);
        if (!base) gradedErrors.push({ judge, run: r });
        else for (const order of [1, 2]) units.push({ kind: 'graded', judge, run: r, base, order });
      }
    }
  }

  // Under a budget cap the rubric calls come first so every judge covers every run before any pairwise call is spent.
  units.sort((a, b) => (a.kind === 'rubric' ? 0 : 1) - (b.kind === 'rubric' ? 0 : 1));

  // The prompt of a call and the check its reply must pass. The pass and its plan build them the same way.
  const specOf = (u) => {
    const task = tasks.get(u.run.taskId);
    const answerKey = readAnswerKey(task.fixtureDir);
    if (u.kind === 'rubric') {
      const input = inputs.get(runKey(u.run));
      return { prompt: rubricPrompt({ task, answerKey, bundleText: input.promptText, preface: input.preface }), check: (v) => validateRubricReply(v, task.rubric) };
    }
    // Order 1 puts the baseline in position A; order 2 swaps. Pairwise and graded modes share the layout.
    const mine = bundles.get(runKey(u.run)).text;
    const theirs = bundles.get(runKey(u.base)).text;
    const [bundleA, bundleB] = u.order === 1 ? [theirs, mine] : [mine, theirs];
    if (u.kind === 'graded') return { prompt: gradedPrompt({ task, answerKey, bundleA, bundleB }), check: validateGradedReply };
    return { prompt: pairPrompt({ task, answerKey, bundleA, bundleB }), check: validatePairReply };
  };
  // The view of a unit, its input, and the cache parts that key its answers.
  const viewOfUnit = (u) => viewOfTask.get(u.run.taskId);
  const inputOf = (u) => inputs.get(runKey(u.run));
  const cachePartsOf = (u) => viewOfUnit(u).cacheParts(inputOf(u));
  return { run, tasks, backend, usdMode, judged, notJudged, bundles, revisions, units, pairErrors, gradedErrors, specOf, viewOfTask, viewOfUnit, inputOf, cachePartsOf };
}

/** Mean live cost of one call over the earlier invocations recorded in a judgments file, or null when none are usable. */
function observedCostPerCall(judgments, usdMode) {
  let live = 0;
  let spend = 0;
  for (const inv of judgments?.invocations || []) {
    live += (inv.calls || 0) - (inv.cachedCalls || 0);
    spend += usdMode ? (inv.spentUsd || 0) : (inv.spentCredits || 0);
  }
  return live > 0 && spend > 0 ? spend / live : null;
}

/**
 * The estimate for `liveCalls` calls. `liveUnits` ([{ judge, kind, live }]) says which judge and pass each live call is.
 * Source, in order: this run directory's own earlier judging (its mean per live call; the high end scales it by the observed
 * p90 to mean ratio), the shipped observed-cost data, then unknown. `low` is the mean total and `high` the all-calls-at-p90 total.
 */
function estimateSpend({ judgments, usdMode, liveCalls, liveUnits = null, backend = null, observed }) {
  const unit = usdMode ? 'usd' : 'credits';
  const be = backend ?? (usdMode ? OPENCODE_BACKEND : DEFAULT_BACKEND);
  const data = observed === undefined ? loadObserved() : observed;
  const units = liveUnits ?? [{ judge: '*', kind: '*', live: liveCalls }];
  const fromData = liveCalls > 0 ? estimateFromObserved(data, be, units) : { low: 0, high: 0, measuredOn: null, observedCalls: 0 };
  const own = observedCostPerCall(judgments, usdMode);
  if (own !== null) {
    const total = own * liveCalls;
    const ratio = fromData && fromData.high !== null && fromData.low > 0 ? fromData.high / fromData.low : null;
    return { unit, perCall: own, total, low: total, high: ratio === null ? null : total * ratio, source: 'history', basis: 'the mean live call cost in this directory\'s earlier judging' };
  }
  if (liveCalls === 0) return { unit, perCall: 0, total: 0, low: 0, high: 0, source: 'none', basis: 'no live calls to pay for' };
  if (fromData) {
    return {
      unit, perCall: liveCalls ? fromData.low / liveCalls : 0, total: fromData.low, low: fromData.low, high: fromData.high, source: 'observed',
      basis: `observed spend in ${fromData.observedCalls} live calls of earlier studies (measured ${fromData.measuredOn ?? 'on an unknown date'})`,
    };
  }
  return { unit, perCall: null, total: null, low: null, high: null, source: 'none', basis: `unknown: no earlier judging in this directory and no observed cost for the ${be} backend` };
}

/**
 * What runJudging would do, computed without a model caller: calls per mode, calls already served by the cache, the
 * estimated spend and the prompts too large to send. It writes nothing.
 */
function planJudging(o) {
  const p = prepareJudging(o);
  const { usdMode, run } = p;
  const salt = o.cacheSalt ?? (usdMode ? planSalt(p.backend, o.backendRegistry) : null);
  const cacheDir = path.join(run.dir, 'judge', 'cache');
  const maxPromptBytes = promptBytesFor(p.backend);
  const byMode = { rubric: 0, pairwise: 0, graded: 0 };
  let cached = 0;
  let tooLarge = 0;
  const liveBy = new Map();
  for (const u of p.units) {
    const kind = u.kind === 'pair' ? 'pairwise' : u.kind;
    byMode[kind]++;
    const { prompt, check } = p.specOf(u);
    if (Buffer.byteLength(prompt) > maxPromptBytes) { tooLarge++; continue; }
    const accept = (text) => { const parsed = parseJsonReply(text); return parsed.ok && check(parsed.value).ok; };
    if (hasCachedReply(cacheDir, { model: u.judge, prompt, salt, accept, parts: p.cachePartsOf(u) })) cached++;
    else {
      const was = liveBy.get(`${u.judge}|${kind}`);
      liveBy.set(`${u.judge}|${kind}`, { judge: u.judge, kind, live: (was?.live ?? 0) + 1, promptChars: (was?.promptChars ?? 0) + prompt.length });
    }
  }
  const calls = p.units.length;
  // The runs whose bundle cuts a file or leaves one out, so a reader can see what part of the work the judge would miss.
  const cuts = p.judged.map((r) => ({ key: runKey(r), meta: p.bundles.get(runKey(r)).meta }))
    .filter((c) => c.meta.truncatedFiles.length || c.meta.omittedFiles.length)
    .map((c) => ({ key: c.key, truncatedFiles: c.meta.truncatedFiles, omittedFiles: c.meta.omittedFiles }));
  return {
    backend: p.backend, judges: o.judges, modes: o.modes, baseline: o.baseline, runs: p.judged.length, notJudged: p.notJudged, cuts,
    calls, byMode, cached, live: calls - cached - tooLarge, tooLarge,
    unpaired: p.pairErrors.length + p.gradedErrors.length,
    estimate: estimateSpend({ judgments: run.judgments, usdMode, backend: p.backend, liveCalls: calls - cached - tooLarge, liveUnits: [...liveBy.values()] }),
  };
}

async function runJudging(o) {
  if (o.plan) throw new Error('runJudging makes model calls and cannot honor --plan; call planJudging instead');
  const { concurrency, budgetCredits, budgetUsd = null, judges, modes, baseline, limits, redactions, log = () => {} } = o;
  const backendInfo = o.backendInfo ?? null;
  const quoteRule = checkRule(o.quoteRule ?? DEFAULT_JUDGE_QUOTE_RULE, '--quote-match', JUDGE_QUOTE_RULES);
  const { run, tasks, backend, usdMode, notJudged, bundles, revisions, units, pairErrors, gradedErrors, specOf, viewOfTask, viewOfUnit, inputOf, cachePartsOf } = prepareJudging(o);
  for (const view of new Set(viewOfTask.values())) checkViewCaller(view, o.caller);
  const versions = Object.fromEntries(judges.map((j) => [j, judgeModelVersionOf(backendInfo, j)]));
  const passId = o.passId ?? passIdOf({ backend, versions });
  const passOf = (judge) => ({ passId, judgeModelVersion: versions[judge] });
  // Kiro keeps the original cache key. Any other backend adds itself (and what its caller says matters) to the key.
  const salt = o.cacheSalt ?? (usdMode ? (model) => `${backend}\n${model}` : null);
  const cacheDir = path.join(run.dir, 'judge', 'cache');
  // One cached caller per unit: the view calls and audits, and its cache parts join the key (none for the bundle view).
  const callerOf = (u) => withCache(viewCaller(viewOfUnit(u), o.caller, inputOf(u)), cacheDir, { salt, parts: cachePartsOf(u) });
  // Every call is a ledger line. A budget turns the ledger into a guard that stops new calls at 90% of it.
  const study = o.ledger ?? openLedger({ dir: run.dir, budget: usdMode ? budgetUsd : budgetCredits, budgetUnit: usdMode ? 'usd' : 'credits' });

  let spent = 0;
  let spentUsd = 0;
  const spentByJudge = {};
  const spentUsdByJudge = {};
  const maxPromptBytes = promptBytesFor(backend);
  // The worst case of one call that a unit holds before it starts: 15 credits (USD 0.05), or the figure a caller measured.
  const callWorst = o.callWorst ?? (usdMode ? REASK_WORST_USD : REASK_WORST_CREDITS);
  // o.reaskUnquoted (--reask-unquoted): re-ask unquoted pass/partial evidence and reject rubric copies. Off by default,
  // so a pass without it calls and scores as before. textOfTask is the rubric text per criterion id (views.dualCriteria).
  const reaskUnquoted = Boolean(o.reaskUnquoted);
  const textOfTask = (taskId) => (reaskUnquoted ? new Map((tasks.get(taskId)?.rubric || []).map((c) => [c.id, c.criterion])) : null);
  /** Why a rubric reply of unit `u` is asked again: { reason: 'blank'|'does-not-quote' } (D-149), { reason: 'unquoted', unquoted } or null. */
  const reaskOf = (u, criteria) => {
    const bundle = bundles.get(runKey(u.run));
    const d149 = reaskReason(criteria, bundle.expertText);
    if (d149 || !reaskUnquoted) return d149 ? { reason: d149 } : null;
    const unquoted = unquotedCriteria(criteria, matchersFor(bundle.text, bundle.expertText), quoteRule, textOfTask(u.run.taskId));
    return unquoted.length ? { reason: 'unquoted', unquoted } : null;
  };
  const worker = async (u) => {
    const { prompt, check } = specOf(u);
    const caller = callerOf(u);
    const rowOf = (c) => ({
      kind: 'judge', unit: usdMode ? 'usd' : 'credits', judge: u.judge, mode: u.kind === 'pair' ? 'pairwise' : u.kind, arm: u.run.armId, task: u.run.taskId, replicate: u.run.replicate, ...(u.order ? { order: u.order } : {}),
      credits: c.cached ? 0 : c.credits, ...(usdMode ? { usd: c.cached ? 0 : (c.usd ?? null), tokens: c.cached ? null : (c.tokens ?? null) } : {}), cached: Boolean(c.cached), ok: c.ok,
    });
    // D-369: the unit holds the worst case of its calls (up to two: a reply that fails its check is asked once more) before the first.
    const hold = holdFor(study, 2 * callWorst);
    if (hold === null) return onSkip();
    let out = await judgeOnce({ caller, model: u.judge, prompt, maxPromptBytes, check });
    bookCalls(study, hold, out.calls.map(rowOf), { failed: Boolean(out.error), usdMode });
    // D-149: a rubric reply that failed every expert: item without quoting the deliverable is asked once more before its
    // verdict counts. The re-ask is paid for like any call, so it starts only when its worst case still fits the guard.
    // With --reask-unquoted, a reply that passes the D-149 test but gives a pass or partial evidence that is not in the
    // output is asked once too ('unquoted'), naming those criteria; one re-ask per unit at most.
    const why = u.kind === 'rubric' && !out.error ? reaskOf(u, out.value.criteria) : null;
    if (why) {
      const first = out.value.criteria.map((c) => ({ id: c.id, verdict: c.verdict, evidence: c.evidence }));
      const reaskWorst = usdMode ? REASK_WORST_USD : REASK_WORST_CREDITS;
      const hold2 = holdFor(study, reaskWorst);
      const fits = hold2 !== undefined ? hold2 !== null : study.canAfford ? study.canAfford(reaskWorst) : !study.shouldStop();
      const named = why.unquoted ? { unquoted: why.unquoted } : {};
      if (!fits || callerStop()) {
        if (hold2) bookCalls(study, hold2, [], { usdMode });
        out = { ...out, reask: { reason: why.reason, ...named, skipped: callerStop() ?? 'the worst case of one more call does not fit the spend guard', first: null } };
      } else {
        const again = await judgeOnce({ caller, model: u.judge, prompt: prompt + reaskSuffix(why.reason, why.unquoted), maxPromptBytes, check });
        bookCalls(study, hold2, again.calls.map(rowOf), { failed: Boolean(again.error), usdMode });
        const calls = [...out.calls, ...again.calls.map((c) => ({ ...c, reask: true }))];
        const parseFailures = out.parseFailures + again.parseFailures;
        out = again.error
          ? { ...out, calls, parseFailures, reask: { reason: why.reason, ...named, error: again.error, first: null } }
          : { value: again.value, calls, parseFailures, reask: { reason: why.reason, ...named, first, still: reaskOf(u, again.value.criteria)?.reason ?? null } };
      }
    }
    const live = out.calls.filter((c) => !c.cached).reduce((s, c) => s + (c.credits ?? 0), 0);
    spent += live;
    spentByJudge[u.judge] = (spentByJudge[u.judge] || 0) + live;
    const liveUsd = out.calls.filter((c) => !c.cached).reduce((s, c) => s + (c.usd || 0), 0);
    spentUsd += liveUsd;
    spentUsdByJudge[u.judge] = (spentUsdByJudge[u.judge] || 0) + liveUsd;
    log(`judged ${u.kind} ${u.judge} ${runKey(u.run)}${u.order ? ` order ${u.order}` : ''}: ${out.error ? `ERROR ${out.error}` : 'ok'}; ${study.line()}`);
    return out;
  };
  // A caller that stopped (the opencode backend after repeated credential failures) ends the pass the way a budget does.
  const callerStop = () => o.caller?.stopReason?.() ?? null;
  const onSkip = () => ({ error: callerStop() ?? `budget reached (${study.stopReason() ?? (usdMode ? `$${budgetUsd}` : `${budgetCredits} credits`)})`, calls: [], parseFailures: 0 });
  const outs = await runPool(units, concurrency, worker, () => study.shouldStop() || Boolean(callerStop()), onSkip);

  const { rubric, pairwise, graded } = foldOutcomes({ units, outs, bundles, tasks, revisions, passOf, viewOfUnit, quoteRule, textOfTask, baseline, gradedErrors, pairErrors });

  const judgeViews = Object.fromEntries([...viewOfTask].map(([id, v]) => [id, v.id]).sort(([a], [b]) => a.localeCompare(b)));
  const judgments = mergeAndWrite(run, { judgeViews, passId, usdMode, judges, modes, baseline, limits, spent, spentByJudge, backend, backendInfo, spentUsd, spentUsdByJudge, rubric, pairwise, graded, notJudged, calls: outs.flatMap((o) => o.calls), smallPanel: Boolean(o.smallPanel) });
  return { ...judgments, ledgerLine: study.line(), guardState: study.state() };
}

/**
 * The judgment records of one pass, folded from each unit and its outcome (`outs[i]` belongs to `units[i]`): rubric
 * records per unit, pairwise and graded records per (judge, run) with both orderings combined, plus an error record
 * for each run that has no baseline run (`pairErrors`, `gradedErrors`). No model call and no file write.
 */
function foldOutcomes({ units, outs, bundles, tasks, revisions, passOf, viewOfUnit, quoteRule, textOfTask, baseline, gradedErrors, pairErrors }) {
  const rubric = [];
  const pairs = new Map();
  const gradedMap = new Map();
  units.forEach((u, i) => {
    const out = outs[i];
    const bundle = bundles.get(runKey(u.run));
    const common = { judge: u.judge, ...passOf(u.judge), armId: u.run.armId, taskId: u.run.taskId, replicate: u.run.replicate, judgeView: viewOfUnit(u).id };
    if (u.kind === 'rubric') {
      const task = tasks.get(u.run.taskId);
      const matchers = matchersFor(bundle.text, bundle.expertText);
      // Both quote rules are applied to every criterion; the fields older readers use carry the rule this pass ran with.
      const criteria = out.error ? [] : dualCriteria(out.value.criteria, matchers, quoteRule, textOfTask(task.id));
      const views = out.error ? null : dualScores(task.rubric, criteria);
      rubric.push({
        kind: 'rubric', ...common, taskRevision: revisions.get(task.id), quoteRule,
        score: views ? views[quoteRule] : null, scoreStrict: views ? views.strict : null, scoreLenient: views ? views.lenient : null,
        scoreRaw: out.error ? null : rubricScore(task.rubric, criteria.map((c) => ({ id: c.id, verdict: c.verdictRaw }))), criteria,
        judgeError: out.error ?? null, parseFailures: out.parseFailures, calls: out.calls,
        ...(out.error || !blankExpert(criteria, bundle.expertText) ? {} : { blankExpert: true }),
        ...(out.reask ? { reask: out.reask } : {}),
        ...viewRecordOf(out.calls),
        redactionsFired: bundle.fired, truncatedFiles: bundle.meta.truncatedFiles,
      });
    } else if (u.kind === 'graded') {
      const key = `${u.judge}|${runKey(u.run)}`;
      const rec = gradedMap.get(key) || { kind: 'graded', ...common, taskRevision: revisions.get(u.run.taskId), baselineId: baseline, orderings: [null, null], reasons: [], errors: [], parseFailures: 0, calls: [], redactionsFired: bundle.fired };
      if (out.error) rec.errors.push(out.error);
      else {
        // Order 1 has the baseline in A; order 2 has the arm in A.
        const armIsA = u.order === 2;
        rec.orderings[u.order - 1] = armIsA ? { armGrade: out.value.gradeA, baseGrade: out.value.gradeB } : { armGrade: out.value.gradeB, baseGrade: out.value.gradeA };
        rec.reasons.push(out.value.reason);
      }
      rec.parseFailures += out.parseFailures;
      rec.calls.push(...out.calls);
      gradedMap.set(key, rec);
    } else {
      const key = `${u.judge}|${runKey(u.run)}`;
      const rec = pairs.get(key) || { kind: 'pairwise', ...common, taskRevision: revisions.get(u.run.taskId), baselineId: baseline, orderings: [null, null], reasons: [], errors: [], parseFailures: 0, calls: [], redactionsFired: bundle.fired };
      if (out.error) rec.errors.push(out.error);
      else {
        rec.orderings[u.order - 1] = pairOutcome(out.value.winner, u.order === 2);
        rec.reasons.push(out.value.reason);
      }
      rec.parseFailures += out.parseFailures;
      rec.calls.push(...out.calls);
      pairs.set(key, rec);
    }
  });
  const pairwise = [...pairs.values()].map(({ errors, ...rec }) => {
    const { verdict, positionInconsistent } = combineOrderings(rec.orderings[0], rec.orderings[1]);
    return { ...rec, verdict, positionInconsistent, judgeError: errors.length ? errors.join('; ') : null };
  });
  const graded = [...gradedMap.values()].map(({ errors, ...rec }) => ({ ...rec, ...combineGraded(rec.orderings[0], rec.orderings[1]), judgeError: errors.length ? errors.join('; ') : null }));
  for (const { judge, run: r } of gradedErrors) {
    graded.push({ kind: 'graded', judge, ...passOf(judge), armId: r.armId, taskId: r.taskId, replicate: r.replicate, baselineId: baseline, orderings: [null, null], reasons: [], parseFailures: 0, calls: [], redactionsFired: {}, ...combineGraded(null, null), judgeError: `no baseline run (${baseline}) for this task and replicate` });
  }
  for (const { judge, run: r } of pairErrors) {
    pairwise.push({ kind: 'pairwise', judge, ...passOf(judge), armId: r.armId, taskId: r.taskId, replicate: r.replicate, baselineId: baseline, verdict: null, positionInconsistent: false, orderings: [null, null], reasons: [], parseFailures: 0, calls: [], redactionsFired: {}, judgeError: `no baseline run (${baseline}) for this task and replicate` });
  }
  return { rubric, pairwise, graded };
}

// A rerun with other judges or modes keeps earlier records; a record is replaced by the same (judge, run, kind).
// Spend accumulates across invocations: cached calls cost 0 now, so replacing a record never erases earlier spend.
function mergeAndWrite(run, { judgeViews, passId, usdMode, judges, modes, baseline, limits, spent, spentByJudge, backend, backendInfo, spentUsd, spentUsdByJudge, rubric, pairwise, graded = [], notJudged, calls, smallPanel }) {
  const file = path.join(run.dir, 'judgments.json');
  const prev = run.judgments || { rubric: [], pairwise: [], graded: [], judges: [], modes: [] };
  // New studies are stamped; a judgments file that already exists without the stamp stays legacy, so its reports do not change.
  const stamp = !run.judgments || run.judgments.rubricPolicy === RUBRIC_POLICY;
  const byJudge = addSpend(prev.spentByJudge, spentByJudge);
  const allJudges = [...new Set([...prev.judges, ...judges])].sort();
  const usd = usdMode;
  const byJudgeUsd = addSpend(prev.spentUsdByJudge, spentUsdByJudge);
  const out = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    subjectModel: run.config.model ?? null,
    baseline,
    ...(stamp ? { rubricPolicy: RUBRIC_POLICY } : {}),
    backend,
    ...(backendInfo ? { backendInfo: { ...(prev.backendInfo || {}), ...backendInfo, models: { ...(prev.backendInfo?.models || {}), ...(backendInfo.models || {}) } } } : {}),
    judges: allJudges,
    modes: [...new Set([...prev.modes, ...modes])].sort(),
    limits,
    panel: { families: families(allJudges), small: Boolean(prev.panel?.small || smallPanel) },
    spentCredits: (prev.spentCredits || 0) + spent,
    spentByJudge: byJudge,
    ...(usd ? { spentUsd: (prev.spentUsd || 0) + spentUsd, spentUsdByJudge: byJudgeUsd } : {}),
    invocations: [...(prev.invocations || []), { at: new Date().toISOString(), passId, judges, modes, judgeViews, spentCredits: spent, ...(usd ? { spentUsd } : {}), calls: calls.length, cachedCalls: calls.filter((c) => c.cached).length }],
    notJudged,
    rubric: mergeRecords(prev.rubric, rubric),
    pairwise: mergeRecords(prev.pairwise, pairwise),
    graded: mergeRecords(prev.graded || [], graded),
  };
  writeAtomic(file, JSON.stringify(out, null, 2) + '\n');
  return out;
}

module.exports = { runJudging, planJudging, passIdOf, estimateSpend, judgeOnce, holdFor, bookCalls, REASK_WORST_CREDITS, REASK_WORST_USD, notJudgedReason, exclusionClass, exclusionClassOfRun, exclusionClassOfReason, EXCLUSION_CLASS, SCRUB_CAUSE_CLASS, RUBRIC_POLICY, runKey };
