// SPDX-License-Identifier: Apache-2.0
'use strict';

// The quality-pack judging pass. It reads finished runs and writes judgments-quality.json beside judgments.json. It never
// reads or writes judgments.json, so the default rubric, pairwise and graded results and every report built from them are unchanged.

const fs = require('node:fs');
const path = require('node:path');
const { loadTasks, requireTasks } = require('../runner/lib/tasks.js');
const { runPool } = require('../runner/lib/orchestrate.js');
const { loadRun } = require('../report/load.js');
const { checkJudgeModel, checkPanel, families, effectiveLimits, maxPromptBytes: promptBytesFor } = require('./config.js');
const { viewOf, chooseViewId, checkViewBackend, checkViewCaller, checkViewModes, viewCaller } = require('./view/index.js');
const { validateRubricReply, parseJsonReply } = require('./validate.js');
const { withCache, hasCachedReply } = require('./model.js');
const { taskRevision, readAnswerKey } = require('./revision.js');
const { openLedger } = require('../runner/lib/credit-ledger.js');
const { DEFAULT_BACKEND, checkBackend, planSalt } = require('./backends.js');
const { judgeOnce, notJudgedReason, runKey, estimateSpend, holdFor, bookCalls, REASK_WORST_CREDITS, REASK_WORST_USD } = require('./run.js');
const { mergeRecords, addSpend } = require('./merge.js');
const { isValidScore } = require('./valid-score.js');
const { writeAtomic } = require('../runner/lib/owned.js');
const pack = require('./pack/index.js');
const { assertBlind } = require('./markers.js');

const FILE = 'judgments-quality.json';

const readQuality = (runDir) => {
  const file = path.join(runDir, FILE);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};

/**
 * What a pass over a run would cost: per run, the criteria a judge is asked about. No model call.
 * Each task's judge view (`judgeView` flag, then the task, then bundle) must serve the pack mode, and the backend
 * registry part `part`, when given, must offer what it needs.
 * Returns { runs: [{ key, judged, auto, absent, na, calls }], calls, notJudged }.
 */
function planPack({ run, tasks, benchDir, limits, explicitLimits = {}, redactions, thePack, judges, judgeView = null, part = null }) {
  const plan = [];
  const notJudged = [];
  requireTasks(run.runs.filter((x) => x.result.status !== 'budget_skipped' && !notJudgedReason(x)).map((x) => x.taskId), tasks, benchDir);
  for (const r of run.runs.filter((x) => x.result.status !== 'budget_skipped')) {
    const why = notJudgedReason(r);
    if (why) { notJudged.push({ armId: r.armId, taskId: r.taskId, replicate: r.replicate, reason: why }); continue; }
    const task = tasks.get(r.taskId);
    const view = viewOf(chooseViewId({ flag: judgeView, task }));
    checkViewModes(view, ['pack']);
    if (part) checkViewBackend(view, part);
    const prepared = view.prepare({ runDir: r.dir, result: r.result, fixtureDir: task.fixtureDir, limits: effectiveLimits(task, limits, explicitLimits), redactions, finalText: 'hidden' });
    // D-344: the files the task points to, read from its starting folder (as the agent first saw them, not as it left them),
    // shown after the bundle, to the judge and to the quote check alike.
    const ctx = pack.taskContextText(task.fixtureDir, thePack.taskContext?.[task.id], redactions);
    const input = ctx ? { ...prepared, promptText: `${prepared.promptText}\n\n${ctx}`, bundle: { ...prepared.bundle, text: `${prepared.bundle.text}\n\n${ctx}` } } : prepared;
    const { bundle } = input;
    const app = pack.applicability(thePack, task, bundle.files, { deleted: bundle.deleted, answerKey: readAnswerKey(task.fixtureDir) });
    const count = (st) => app.criteria.filter((c) => c.status === st).length;
    plan.push({ run: r, task, view, input, bundle, app, judged: count('judged'), auto: count('auto'), absent: count('absent'), na: count('na'), calls: count('judged') ? judges.length : 0 });
  }
  return { plan, notJudged, calls: plan.reduce((n, p) => n + p.calls, 0) };
}

/** `{ armId, taskId, replicate, markers }` of every planned run: what its bundle still shows of its arm (markers.js). */
const cuesOf = (plan) => plan.map((p) => ({ armId: p.run.armId, taskId: p.run.taskId, replicate: p.run.replicate, markers: p.bundle.meta.armMarkers ?? [] }));

const judgedItemsOf = (p) => p.app.criteria.filter((c) => c.status === 'judged').map((c) => c.criterion);

/** The judge prompt of planned run `p` under `thePack`, with the pack's own rules and reason text when it has them. */
function packPromptOf(p, redactions, askReason = false, thePack = {}) {
  return pack.packPrompt({ task: p.task, answerKey: readAnswerKey(p.task.fixtureDir), bundleText: p.input.promptText, changesText: pack.redactedChanges(p.app.stats, redactions), criteria: judgedItemsOf(p), askReason, rules: thePack.judgeRules ?? [], reason: thePack.reason ?? null });
}

// A pack with its own reason text asks for the reason on every pass, as judge --pack-reason does.
const askReasonOf = (o, thePack) => Boolean(o.askReason) || Boolean(thePack.reason);

/** The reply check of a pack call: the rubric shape, and with askReason a reason on every entry. */
const packCheck = (items, askReason) => (v) => {
  const r = validateRubricReply(v, items);
  return r.ok && askReason ? { ...pack.checkReason(r.criteria), criteria: r.criteria } : r;
};

/** planPack plus what the CLI needs to show before a pass: backend, calls served by the cache, and the estimated spend. */
function describePackPlan(o) {
  const { run, judges, redactions, thePack } = o;
  const { backend, usdMode, part } = checkBackend({ backend: o.backend }, o.backendRegistry);
  const base = planPack({ ...o, part });
  const salt = o.cacheSalt ?? (usdMode ? planSalt(backend, o.backendRegistry) : null);
  const cacheDir = path.join(run.dir, 'judge', 'cache');
  const maxPromptBytes = promptBytesFor(backend);
  let cached = 0;
  let tooLarge = 0;
  let largestPrompt = 0;
  const liveBy = new Map(judges.map((judge) => [judge, { judge, kind: 'pack', live: 0, promptChars: 0 }]));
  for (const p of base.plan.filter((x) => x.calls)) {
    const items = judgedItemsOf(p);
    const prompt = packPromptOf(p, redactions, askReasonOf(o, thePack), thePack);
    largestPrompt = Math.max(largestPrompt, Buffer.byteLength(prompt));
    const accept = (text) => { const parsed = parseJsonReply(text); return parsed.ok && packCheck(items, askReasonOf(o, thePack))(parsed.value).ok; };
    for (const judge of judges) {
      if (Buffer.byteLength(prompt) > maxPromptBytes) tooLarge++;
      else if (!o.noCache && hasCachedReply(cacheDir, { model: judge, prompt, salt, accept, parts: p.view.cacheParts(p.input) })) cached++;
      else { liveBy.get(judge).live++; liveBy.get(judge).promptChars += prompt.length; }
    }
  }
  const live = base.calls - cached - tooLarge;
  return { ...base, backend, thePack, judges, cached, tooLarge, largestPrompt, promptLimit: maxPromptBytes, live, estimate: estimateSpend({ judgments: readQuality(run.dir), usdMode, backend, liveCalls: live, liveUnits: [...liveBy.values()] }) };
}

async function runPackJudging(o) {
  if (o.plan) throw new Error('runPackJudging makes model calls and cannot honor --plan; call describePackPlan instead');
  const { runDir, benchDir, extraDirs = [], judges, concurrency, budgetCredits, budgetUsd = null, limits, explicitLimits = {}, redactions, log = () => {} } = o;
  const thePack = o.pack;
  // F8: the reason field is off unless the pass asks for it (judge --pack-reason) or the pack sets its reason text; records say whether it was asked.
  const askReason = askReasonOf(o, thePack);
  const { backend, usdMode, part } = checkBackend({ backend: o.backend, budgetCredits, budgetUsd }, o.backendRegistry);
  const run = loadRun(runDir);
  const earlier = readQuality(run.dir);
  if (earlier && (earlier.backend ?? DEFAULT_BACKEND) !== backend) {
    throw new Error(`${runDir} already holds quality-pack judgments from the ${earlier.backend} backend; one backend per panel per study. Move ${FILE} aside or judge a copy.`);
  }
  if (earlier && earlier.pack.id !== thePack.id) throw new Error(`${FILE} holds pack "${earlier.pack.id}", not "${thePack.id}"`);
  const tasks = loadTasks(benchDir, { extraDirs });
  const subject = o.subjectModel ?? run.config.model ?? run.runs[0].result.model;
  judges.forEach((j) => checkJudgeModel(j, subject, run.config.agentFamily));
  checkPanel(judges);
  const salt = o.cacheSalt ?? (usdMode ? (model) => `${backend}\n${model}` : null);
  const cacheDir = path.join(run.dir, 'judge', 'cache');
  // One cached caller per run: the view calls and audits, and its cache parts join the key (none for the bundle view).
  // noCache (owner rule 12-09, "we don't want to cache sessions"): no earlier verdict is served and none is stored, so every call is live and new.
  const callerOf = (p) => (o.noCache ? viewCaller(p.view, o.caller, p.input) : withCache(viewCaller(p.view, o.caller, p.input), cacheDir, { salt, parts: p.view.cacheParts(p.input) }));
  // A ledger of its own: the study ledger in the results directory feeds the default report, which must not change.
  const study = o.ledger ?? openLedger({ dir: path.join(run.dir, 'judge', 'quality-pack'), budget: usdMode ? budgetUsd : budgetCredits, budgetUnit: usdMode ? 'usd' : 'credits' });

  const { plan, notJudged, calls: plannedCalls } = planPack({ run, tasks, benchDir, limits, explicitLimits, redactions, thePack, judges, judgeView: o.judgeView ?? null, part });
  assertBlind(cuesOf(plan));
  for (const view of new Set(plan.map((p) => p.view))) checkViewCaller(view, o.caller);
  for (const n of notJudged) log(`not judged ${runKey(n)}: ${n.reason}`);
  log(`quality pack ${thePack.id} (revision ${thePack.revision}): ${plan.length} run(s), ${plannedCalls} judge call(s) planned (${plan.filter((p) => p.calls).length} run(s) x ${judges.length} judge(s)); the other criteria are scored without a call`);

  // A judge that already has a valid score for this run under this pack and task revision is not called again: a restart
  // pays only for the judges that failed (a budget stop, a crash), and the merge keeps the earlier record.
  const scored = (judge, p) => (earlier?.records ?? []).some((r) => r.judge === judge && r.armId === p.run.armId && r.taskId === p.run.taskId
    && r.replicate === p.run.replicate && isValidScore(r, thePack.revision) && r.taskRevision === taskRevision(p.task));
  const units = [];
  for (const judge of judges) for (const p of plan) if (!scored(judge, p)) units.push({ judge, p });
  const maxPromptBytes = promptBytesFor(backend);
  const callWorst = o.callWorst ?? (usdMode ? REASK_WORST_USD : REASK_WORST_CREDITS);
  let spent = 0;
  let spentUsd = 0;
  const spentByJudge = {};
  const spentUsdByJudge = {};

  const worker = async ({ judge, p }) => {
    const judgedItems = judgedItemsOf(p);
    if (!judgedItems.length) return { skipped: true, calls: [], parseFailures: 0 };
    const prompt = packPromptOf(p, redactions, askReason, thePack);
    // D-369: the unit holds the worst case of its calls (up to two) before the first and settles it with the first row.
    const hold = holdFor(study, 2 * callWorst);
    if (hold === null) return onSkip();
    // A caller that throws fails this judge's unit only: the pool's other lanes finish and their records are written.
    const out = await judgeOnce({ caller: callerOf(p), model: judge, prompt, maxPromptBytes, check: packCheck(judgedItems, askReason) })
      .catch((e) => ({ error: e.message, calls: [], parseFailures: 0 }));
    const live = out.calls.filter((c) => !c.cached).reduce((s, c) => s + (c.credits ?? 0), 0);
    const liveUsd = out.calls.filter((c) => !c.cached).reduce((s, c) => s + (c.usd || 0), 0);
    spent += live; spentUsd += liveUsd;
    spentByJudge[judge] = (spentByJudge[judge] || 0) + live;
    spentUsdByJudge[judge] = (spentUsdByJudge[judge] || 0) + liveUsd;
    const rowOf = (c) => ({ kind: 'judge', unit: usdMode ? 'usd' : 'credits', judge, mode: 'quality-pack', arm: p.run.armId, task: p.run.taskId, replicate: p.run.replicate, credits: c.cached ? 0 : c.credits, ...(usdMode ? { usd: c.cached ? 0 : (c.usd ?? null), tokens: c.cached ? null : (c.tokens ?? null) } : {}), cached: Boolean(c.cached), ok: c.ok });
    bookCalls(study, hold, out.calls.map(rowOf), { failed: Boolean(out.error), usdMode });
    log(`judged quality ${judge} ${runKey(p.run)}: ${out.error ? `ERROR ${out.error}` : 'ok'}; ${study.line()}`);
    return out;
  };
  // A caller that stopped (the opencode backend after repeated credential failures) ends the pass the way a budget does.
  const callerStop = () => o.caller?.stopReason?.() ?? null;
  const onSkip = () => ({ error: callerStop() ?? `budget reached (${study.stopReason() ?? (usdMode ? `$${budgetUsd}` : `${budgetCredits} credits`)})`, calls: [], parseFailures: 0 });
  const outs = await runPool(units, concurrency, worker, () => study.shouldStop() || Boolean(callerStop()), onSkip);

  const records = units.map(({ judge, p }, i) => {
    const out = outs[i];
    const items = p.app.criteria;
    const judgedItems = items.filter((c) => c.status === 'judged').map((c) => c.criterion);
    const replied = out.error || out.skipped ? [] : pack.scoreReply(out.value.criteria, judgedItems, p.bundle.text, readAnswerKey(p.task.fixtureDir), { askReason, changesText: pack.redactedChanges(p.app.stats, redactions) });
    const criteria = [...replied, ...pack.absentCriteria(items), ...pack.autoCriteria(thePack, items)];
    const failed = Boolean(out.error);
    return {
      judge, armId: p.run.armId, taskId: p.run.taskId, replicate: p.run.replicate, judgeView: p.view.id, ...(askReason ? { reasonAsked: true } : {}),
      taskRevision: taskRevision(p.task), packRevision: thePack.revision,
      artifacts: { declared: p.app.declared, present: Object.entries(p.app.state).filter(([, v]) => v.s === 'present').map(([k]) => k) },
      criteria: failed ? [...pack.absentCriteria(items), ...pack.autoCriteria(thePack, items)] : criteria,
      na: items.filter((c) => c.status === 'na').map((c) => ({ id: c.criterion.id, dimension: c.criterion.dimension, reason: c.reason })),
      dimensions: failed ? null : pack.dimensionScores(thePack, criteria),
      judgeError: out.error ?? null, ...(out.local ? { localError: true } : {}), parseFailures: out.parseFailures, calls: out.calls,
      redactionsFired: p.bundle.fired, truncatedFiles: p.bundle.meta.truncatedFiles,
    };
  });

  const merged = mergeAndWrite(run, earlier, { thePack, judges, backend, usdMode, limits, spent, spentUsd, spentByJudge, spentUsdByJudge, records, notJudged, calls: outs.flatMap((x) => x.calls || []), subjectModel: o.subjectModel ?? null, backendInfo: o.backendInfo ?? null });
  return { ...merged, plannedCalls, ledgerLine: study.line(), guardState: study.state() };
}

function mergeAndWrite(run, prev, { thePack, judges, backend, usdMode, limits, spent, spentUsd, spentByJudge, spentUsdByJudge, records, notJudged, calls, backendInfo }) {
  const usd = usdMode;
  const allJudges = [...new Set([...(prev?.judges || []), ...judges])].sort();
  const out = {
    schemaVersion: 1,
    kind: 'quality-pack',
    pack: { id: thePack.id, revision: thePack.revision },
    createdAt: new Date().toISOString(),
    backend,
    ...(backendInfo ? { backendInfo: { ...(prev?.backendInfo || {}), ...backendInfo, models: { ...(prev?.backendInfo?.models || {}), ...(backendInfo.models || {}) } } } : {}),
    judges: allJudges,
    panel: { families: families(allJudges) },
    limits,
    spentCredits: (prev?.spentCredits || 0) + spent,
    spentByJudge: addSpend(prev?.spentByJudge, spentByJudge),
    ...(usd ? { spentUsd: (prev?.spentUsd || 0) + spentUsd, spentUsdByJudge: addSpend(prev?.spentUsdByJudge, spentUsdByJudge) } : {}),
    invocations: [...(prev?.invocations || []), { at: new Date().toISOString(), judges, spentCredits: spent, ...(usd ? { spentUsd } : {}), calls: calls.length, cachedCalls: calls.filter((c) => c.cached).length }],
    notJudged,
    records: mergeRecords(prev?.records || [], records, (r) => isValidScore(r, thePack.revision)),
  };
  writeAtomic(path.join(run.dir, FILE), JSON.stringify(out, null, 2) + '\n');
  return out;
}

module.exports = { runPackJudging, planPack, describePackPlan, readQuality, cuesOf, packPromptOf, FILE };
