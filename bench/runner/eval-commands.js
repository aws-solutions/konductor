// SPDX-License-Identifier: Apache-2.0
'use strict';

// Command handlers for judge, report, compare and calibrate. bench.js dispatches here.

const fs = require('node:fs');
const path = require('node:path');
const { loadTasks, loadSuite, suiteExtraDirs, mergeExtraDirs, realDir, BENCH_DIR } = require('./lib/tasks.js');
const { DEFAULTS, MIN_PANEL_FAMILIES, checkPanel, checkJudgeModel, families } = require('../judge/config.js');
const { familyOf, judgeSeats } = require('../judge/family.js');
const { pendingNote, CALIBRATED, PENDING } = require('../judge/suite-panel.js');
const procs = require('./lib/procs.js');
const { loadRedactions } = require('../judge/redact.js');
const { makeCmdCaller } = require('../judge/model.js');
const { DEFAULT_BACKEND, backendHook, checkBackend, makeBackendCaller } = require('../judge/backends.js');
const { runJudging, planJudging } = require('../judge/run.js');
const { isPanel, panelOpts, checkRoutedPanel, checkPanelMappings, panelPlanLines, panelSpendLine, makePanelFor } = require('../judge/panel-cli.js');
const { routePanel } = require('../judge/panel-route.js');
const { kiroCallerFor } = require('../judge/kiro-caller.js');
const { rescoreQuotes, formatRescore } = require('../judge/rescore.js');
const { checkRule } = require('../judge/views.js');
const { DEFAULT_JUDGE_QUOTE_RULE, JUDGE_QUOTE_RULES, RULE_TEXT } = require('../judge/quote.js');
const { loadPack } = require('../judge/pack/index.js');
const { runPackJudging, describePackPlan, cuesOf, FILE } = require('../judge/packrun.js');
const { exportSheet, scoreLabels, scorePackLabels, formatCalibration, formatPackCalibration } = require('../judge/calibrate.js');
const { exportReferenceSheet } = require('../judge/calibrate-reference.js');
const { loadRun, loadRuns } = require('./lib/load-run.js');
const { sayFor, emitJson } = require('./lib/json-out.js');
const { generateRunReport, generateContrast, useScoringQuoteRule } = require('../report/generate.js');
const { generateVerdict, KINDS } = require('../report/verdictgen.js');
const { buildReport, defaultBaseline } = require('../report/aggregate.js');
const { loadScoring } = require('../report/scores.js');
const { renderMarkdown } = require('../report/render.js');
const { explainRuns } = require('../report/explain.js');
const { buildTrace, renderMarkdown: renderTrace, locateRun } = require('./lib/trace.js');
const { recheckAll, interpreterDrift, describeDrift } = require('./lib/recheck.js');
const { backfillAll } = require('./lib/backfill.js');
const { backfillSkills, summarizeSkillsBackfill, renderSkillsBackfill } = require('./lib/backfill-skills.js');
const { requirePrereg } = require('../authoring/prereg.js');
const { collectRows, summarizeSkills, renderSkillsMarkdown } = require('../report/skills.js');
const { compareRuns, formatCompare } = require('../report/compare.js');
const { contrastRun, renderContrast } = require('../report/contrast.js');
const { optionalProfile, profileCheck, writeCalibrationSample } = require('./lib/profiles.js');
const { buildFactorial, renderFactorial, factorialCharts, SPECS: FACTORIAL_CELLS } = require('../report/factorial.js');
const { toMarkdown } = require('../report/doc.js');
const { MODES: JUDGE_MODES } = require('../judge/config.js');

// The judges that passed the calibration bar, one per model family (judge/calibrated-panel.json, the one list; D-354). While a
// seat is pending the default is a small panel and is refused until the third judge passes. Override with --judges.
const DEFAULT_JUDGES = CALIBRATED;

function need(opts, name) {
  if (!opts[name] || opts[name] === true) throw new Error(`--${name} is required`);
  return opts[name];
}

function numOpt(opts, name, fallback, { int = false, min = 0 } = {}) {
  if (opts[name] === undefined) return fallback;
  const n = Number(opts[name]);
  if (!Number.isFinite(n) || n <= min || (int && !Number.isInteger(n))) throw new Error(`--${name} must be a${int ? ' positive integer' : ' positive number'}`);
  return n;
}

function seedOf(opts) {
  const n = opts.seed === undefined ? 1 : Number(opts.seed);
  if (!Number.isInteger(n)) throw new Error('--seed must be an integer');
  return n;
}

const benchDirOf = (opts) => (opts['bench-dir'] ? path.resolve(opts['bench-dir']) : BENCH_DIR);
// Extra task directories (--extra-tasks), resolved; empty when the flag is absent.
const extraDirsOf = (opts) => (opts['extra-tasks'] && opts['extra-tasks'] !== true ? String(opts['extra-tasks']).split(',').filter(Boolean).map(realDir) : []);

function limitsOf(opts) {
  return {
    maxFileChars: numOpt(opts, 'max-file-chars', DEFAULTS.limits.maxFileChars, { int: true }),
    maxBundleChars: numOpt(opts, 'max-bundle-chars', DEFAULTS.limits.maxBundleChars, { int: true }),
  };
}

// Which limits the user set on the command line; those beat a task's own bundleLimits.
function explicitLimitsOf(opts) {
  return { maxFileChars: opts['max-file-chars'] !== undefined, maxBundleChars: opts['max-bundle-chars'] !== undefined };
}

// Taken in this order to replace a judge dropped for sharing the subject's family: only calibrated judges, so a default panel
// never gains a judge that failed the bar (D-354). With none left the panel stays small and is refused (SR-24).
const SUBSTITUTE_JUDGES = CALIBRATED;

// A default or suite panel never keeps a judge from the subject's own family: it is dropped and replaced from SUBSTITUTE_JUDGES
// (one per family, never Claude), so the default panel for a GPT subject keeps ergo and is refused as too small until a third calibrated judge exists. Judges named with --judges are not changed.
function adaptPanel(judges, subjectModel) {
  const subject = subjectModel ? familyOf(subjectModel) : null;
  if (!subject) return { judges };
  const kept = judges.filter((j) => familyOf(j) !== subject);
  const dropped = judges.filter((j) => familyOf(j) === subject);
  if (!dropped.length) return { judges };
  const added = [];
  for (const cand of SUBSTITUTE_JUDGES) {
    if (kept.length + added.length >= judges.length) break;
    const fam = familyOf(cand);
    if (fam === subject || fam === 'claude' || [...kept, ...added].some((j) => familyOf(j) === fam)) continue;
    added.push(cand);
  }
  return { judges: [...kept, ...added], substituted: { dropped, added } };
}

/**
 * The judges of `judges` that SR-24 seats for an agent running `subjectModel` (judge/family.js): known family, not the
 * agent's, one per family. With no subject model recorded, every judge of a known family that no earlier judge has.
 * Returns `{ eligible, refused: ['judge: why'] }`.
 */
function eligibleJudges(judges, subjectModel) {
  if (subjectModel && familyOf(subjectModel)) {
    const { seats } = judgeSeats({ subjectModel, judges });
    return { eligible: seats.filter((s) => s.seated).map((s) => s.model), refused: seats.filter((s) => !s.seated).map((s) => `${s.model}: ${s.why}`) };
  }
  const seen = new Set();
  const eligible = [];
  const refused = [];
  for (const j of judges) {
    const fam = familyOf(j);
    if (!fam) refused.push(`${j}: its model family is unknown`);
    else if (seen.has(fam)) refused.push(`${j}: another seat already has the ${fam} family`);
    else { seen.add(fam); eligible.push(j); }
  }
  return { eligible, refused };
}

// --judges wins, then the suite file, then the default three-family panel. A panel with fewer than three eligible
// families (SR-24: distinct, none the agent's) is refused unless --allow-small-panel is passed; every run judged by such
// a panel is then NO DATA in the reports, which take the median of three or more judges.
function resolveJudges({ cliJudges, suiteJudges, suitePending = [], subjectModel = null, allowSmallPanel = false }) {
  let judges = cliJudges ? String(cliJudges).split(',').filter(Boolean) : null;
  let substituted;
  if (!judges) {
    const adapted = adaptPanel(suiteJudges && suiteJudges.length ? suiteJudges : DEFAULT_JUDGES, subjectModel);
    judges = adapted.judges;
    substituted = adapted.substituted;
  }
  judges.forEach((j) => checkJudgeModel(j, subjectModel));
  checkPanel(judges, { minFamilies: 0 }); // one judge per known family; the eligible count is checked below
  const { eligible, refused } = eligibleJudges(judges, subjectModel);
  const openSeats = suiteJudges && suiteJudges.length ? suitePending : PENDING; // a suite's own panel names its own open seats
  if (eligible.length < MIN_PANEL_FAMILIES && !allowSmallPanel) {
    throw new Error(`the judge panel has ${eligible.length} eligible model family(ies) (${eligible.join(', ') || 'none'}); SR-24 needs at least ${MIN_PANEL_FAMILIES} distinct families other than the agent's (${subjectModel ?? 'model not recorded'})${refused.length ? `; not eligible: ${refused.join('; ')}` : ''}. Add judges, or pass --allow-small-panel (every score is then NO DATA)${!cliJudges && openSeats.length ? `; ${pendingNote(openSeats)}` : ''}`);
  }
  return { judges, small: eligible.length < MIN_PANEL_FAMILIES, ...(substituted ? { substituted } : {}) };
}

const SMALL_PANEL_WARNING = `warning: panel has fewer than ${MIN_PANEL_FAMILIES} eligible model families (--allow-small-panel); the reports give NO DATA for every run it judged, since they take the median of ${MIN_PANEL_FAMILIES} or more judges (SR-24)`;

const flagValue = (opts, name) => (opts[name] !== undefined && opts[name] !== true ? String(opts[name]) : null);

// The run and the judge panel for a judge command (rubric pass or quality pack).
function judgePanelFor(opts) {
  const runDir = path.resolve(need(opts, 'run'));
  const benchDir = benchDirOf(opts);
  const run = loadRun(runDir);
  let suiteJudges = [];
  let suitePending = [];
  try {
    const suite = loadSuite(run.config.suite, loadTasks(benchDir, { extraDirs: mergeExtraDirs(suiteExtraDirs(run.config.suite, benchDir), extraDirsOf(opts)) }), benchDir);
    ({ judges: suiteJudges, judgePending: suitePending } = suite);
  } catch { /* run without a known suite */ }
  const { judges, small, substituted } = resolveJudges({ cliJudges: opts.judges, suiteJudges, suitePending, subjectModel: run.config.model ?? null, allowSmallPanel: Boolean(opts['allow-small-panel']) });
  if (substituted) console.log(`subject ${run.config.model}: judge panel dropped ${substituted.dropped.join(', ')}, added ${substituted.added.join(', ') || 'nothing'} (a judge from the subject's own family is not used)`);
  return { runDir, benchDir, run, judges, small };
}

// The backend a judge command uses, after checking the flags that go with it. Builds no caller and reads no credentials.
function judgeBackendOf(opts, judges) {
  const { backend, part } = checkBackend({
    backend: opts['judge-backend'] === undefined ? DEFAULT_BACKEND : String(opts['judge-backend']),
    budgetCredits: opts['budget-credits'] ?? null, budgetUsd: opts['budget-usd'] ?? null,
  });
  if (backend !== DEFAULT_BACKEND && opts['judge-cmd']) throw new Error(`--judge-cmd and --judge-backend ${backend} cannot be used together`);
  if (isPanel(opts)) return { backend, part, rows: checkPanelMappings(judges) };   // each judge checked on the backend the record names, in a plan too
  backendHook(part, 'checkJudges')?.(judges);
  return { backend, part };
}

// One line naming where the calls go and who answers them, printed before any call (and in a plan).
function backendLine(opts, { backend, part, rows }, judges) {
  const how = backend === DEFAULT_BACKEND && (opts['judge-cmd'] || process.env.BENCH_JUDGE_CMD) ? 'a --judge-cmd command, spend as the command reports it' : part.meta.label;
  const head = `backend: ${backend} (${how}); panel: ${judges.join(', ')} (${families(judges).length} model families)`;
  return rows ? [head, ...panelPlanLines(rows)].join('\n') : head;
}



// The model caller for a judge command: a plugin backend (opencode on Bedrock), a --judge-cmd, or kiro-cli. Checks the
// backend flags first. `backendInfo`: what a plugin caller says about itself (`caller.info`, its `models(judges)`
// filled in) with its cache salt, for the judgments file; null when the caller says nothing.
function judgeCallerFor(opts, { runDir, judges }) {
  const timeoutMs = numOpt(opts, 'judge-timeout-sec', DEFAULTS.timeoutSec) * 1000;
  const { backend, part } = judgeBackendOf(opts, judges);
  const judgeCmd = backend === DEFAULT_BACKEND ? opts['judge-cmd'] || process.env.BENCH_JUDGE_CMD : undefined;
  if (opts.plan) throw new Error('--plan was given but this judge path would make model calls; nothing was run (this is a bench bug, please report it)');
  const log = (m) => console.error(`[judge ${new Date().toISOString().slice(11, 19)}] ${m}`);
  log(backendLine(opts, { backend, part }, judges));
  let caller;
  if (isPanel(opts)) {
    const rows = checkRoutedPanel(opts, judges);
    caller = makePanelFor({ rows, flags: opts, timeoutMs, runDir, log });
  } else if (part.source === 'plugin') {
    caller = makeBackendCaller(part, { timeoutMs, rawDir: path.join(runDir, 'judge', 'raw'), log, flags: opts });
  } else if (judgeCmd) {
    caller = makeCmdCaller(String(judgeCmd), { timeoutMs });
  } else {
    caller = kiroCallerFor(opts, { runDir, timeoutMs, log });
  }
  const usd = part.meta.costUnit === 'usd';
  const backendInfo = caller.info ? { ...caller.info, ...(typeof caller.info.models === 'function' ? { models: caller.info.models(judges) } : {}) } : null;
  return { caller, backend, usd, backendInfo, log };
}

// The pack named by --criteria-pack, or null when the flag is absent.
const packOf = (opts) => (opts['criteria-pack'] === undefined ? null : loadPack(opts['criteria-pack']));

async function cmdJudge(rawOpts) {
  const opts = panelOpts(rawOpts);
  if (opts['rescore-quotes']) return cmdRescoreQuotes(opts);
  const quoteRule = checkRule(flagValue(opts, 'quote-match') ?? DEFAULT_JUDGE_QUOTE_RULE, '--quote-match', JUDGE_QUOTE_RULES);
  const { runDir, benchDir, run, judges, small } = judgePanelFor(opts);
  const packName = opts['criteria-pack'];
  if (packName !== undefined) {
    if (opts['quote-match'] !== undefined) throw new Error('--quote-match does not apply with --criteria-pack: the pack pass always matches quotes strictly');
    return cmdJudgePack(opts, { runDir, benchDir, run, judges, small });
  }
  if (opts['pack-reason']) throw new Error('--pack-reason applies with --criteria-pack only');
  const profile = optionalProfile(opts.profile);
  const modes = String(opts.mode || (profile ? profile.judging.modes.join(',') : 'rubric,pairwise')).split(',');
  if (modes.some((m) => !JUDGE_MODES.includes(m))) throw new Error(`--mode takes ${JUDGE_MODES.join(', ')}`);
  const baseline = opts.baseline && opts.baseline !== true ? opts.baseline : defaultBaseline(run);
  const arms = [...new Set(run.runs.map((r) => r.armId))];
  if ((modes.includes('pairwise') || modes.includes('graded')) && !arms.includes(baseline)) throw new Error(`baseline arm "${baseline}" has no runs in ${runDir} (arms present: ${arms.join(', ')}); pass --baseline ARM or --mode rubric`);
  if (opts.plan) return printJudgePlan(opts, { runDir, benchDir, judges, modes, baseline });
  const { caller, backend, usd, backendInfo, log } = judgeCallerFor(opts, { runDir, judges });
  // Calls that finished are cached on disk, so an interrupted judge phase loses only the calls in flight.
  const removeHandlers = procs.installSignalHandlers({ flush: () => {}, log });
  let j;
  try {
    j = await runJudging({
      runDir, benchDir, extraDirs: extraDirsOf(opts), judges, modes, baseline, caller, smallPanel: small, judgeView: judgeViewOf(opts),
      concurrency: numOpt(opts, 'concurrency', DEFAULTS.concurrency, { int: true }),
      budgetCredits: opts['budget-credits'] === undefined ? null : numOpt(opts, 'budget-credits', null),
      budgetUsd: opts['budget-usd'] === undefined ? null : numOpt(opts, 'budget-usd', null),
      backend, quoteRule, reaskUnquoted: Boolean(opts['reask-unquoted']), ...(backendInfo ? { backendInfo } : {}), ...(caller.cacheSalt ? { cacheSalt: caller.cacheSalt } : {}),
      limits: limitsOf(opts), explicitLimits: explicitLimitsOf(opts), redactions: loadRedactions(opts['redact-file']), log,
    });
  } finally {
    removeHandlers();
    procs.removeAllScratch();
  }
  const recs = [...j.rubric, ...j.pairwise];
  const errors = recs.filter((r) => r.judgeError);
  const last = j.invocations[j.invocations.length - 1];
  const spend = usd ? `live spend $${last.spentUsd.toFixed(4)} USD (all invocations: $${j.spentUsd.toFixed(4)}), 0 credits` : `live spend ${last.spentCredits.toFixed(3)} credits (all invocations: ${j.spentCredits.toFixed(3)})`;
  console.log(`judged ${j.rubric.length} rubric, ${j.pairwise.length} pairwise and ${j.graded.length} graded record(s); ${errors.length + j.graded.filter((r) => r.judgeError).length} with judgeError; ${spend}; ${j.notJudged.length} run(s) not judged`);
  if (small) console.log(SMALL_PANEL_WARNING);
  console.log(j.ledgerLine);
  if (j.guardState === 'hard') {
    console.error(usd
      ? 'usd guard: HARD STOP, this command spent past 100% of --budget-usd; calls in flight were counted, and no further call started'
      : 'credit guard: HARD STOP, this command spent past 100% of --budget-credits; calls in flight were counted, and no further call started');
    process.exitCode = 3;
  }
  reportCallerStop(caller);
  console.log(`evidence-quote rule recorded as the default: ${RULE_TEXT[quoteRule]}; the other rule's verdicts are recorded beside it; reports score with the paraphrase rule unless their scoring file names another`);
  console.log(`wrote ${path.join(runDir, 'judgments.json')}`);
}

// `judge --criteria-pack NAME`: the quality-dimensions pass. It reads the run and writes judgments-quality.json only.
const money = (e, v) => (e.unit === 'usd' ? `$${v.toFixed(4)} USD` : `${v.toFixed(2)} credits`);

// The last lines of every plan: cache hits, the estimate and the statement that nothing ran.
function planTail(d) {
  const lines = [];
  lines.push(`already cached: ${d.cached} of ${d.calls} (free); live calls: ${d.live}${d.tooLarge ? `; ${d.tooLarge} prompt(s) too large to send (they would be recorded as errors)` : ''}`);
  const e = d.estimate;
  if (e.total === null) lines.push(`estimated spend: ${e.basis}`);
  else if (d.live === 0) lines.push('estimated spend: none, there are no live calls to pay for');
  else if (e.high === null || e.high <= e.low) lines.push(`estimated spend: about ${money(e, e.low)} for ${d.live} live call(s) at ${money(e, e.perCall)} each, from ${e.basis}; no spread is known; a reply that fails validation is asked once more`);
  else lines.push(`estimated spend: low ${money(e, e.low)} (mean), high ${money(e, e.high)} (every call at its p90, an upper bound) for ${d.live} live call(s), from ${e.basis}; a reply that fails validation is asked once more, and observed figures include those asks`);
  lines.push('nothing was called and nothing was written');
  return lines.join('\n');
}

// judge --rescore-quotes: the evidence check of stored rubric verdicts, matched again with no model call.
async function cmdRescoreQuotes(opts) {
  const mode = flagValue(opts, 'quote-match') ?? 'lenient';
  for (const f of ['plan', 'judges', 'mode', 'baseline', 'profile', 'criteria-pack', 'judge-backend', 'judge-cmd', 'budget-credits', 'budget-usd']) {
    if (opts[f] !== undefined) throw new Error(`--${f} does not apply with --rescore-quotes: it calls no model and writes judgments-lenient.json only`);
  }
  const runDir = path.resolve(need(opts, 'run'));
  const r = rescoreQuotes({ runDir, benchDir: benchDirOf(opts), extraDirs: extraDirsOf(opts), redactions: loadRedactions(opts['redact-file']), mode });
  console.log(formatRescore(r));
  console.log('');
  console.log(`${r.changed} rubric record(s) changed under ${mode} matching${r.skipped.length ? `; ${r.skipped.length} record(s) kept as stored (run or task not found)` : ''}`);
  console.log(r.file ? `wrote ${r.file}; judgments.json was not changed. Report with a scoring file that sets "quotes": "lenient" (profiles/scoring-lenient-quotes.json)` : 'strict check only: nothing written');
}

// --judge-view: the judge view for every task of the pass (it wins over a task's judgeView); null when absent.
const judgeViewOf = (opts) => (opts['judge-view'] === undefined ? null : String(opts['judge-view']));

// judge --plan for the rubric, pairwise and graded modes: the same preparation as the pass, no caller.
function printJudgePlan(opts, { runDir, benchDir, judges, modes, baseline }) {
  const chosen = judgeBackendOf(opts, judges);
  const d = planJudging({
    runDir, benchDir, extraDirs: extraDirsOf(opts), judges, modes, baseline, backend: chosen.backend, judgeView: judgeViewOf(opts),
    limits: limitsOf(opts), explicitLimits: explicitLimitsOf(opts), redactions: loadRedactions(opts['redact-file']),
    budgetCredits: opts['budget-credits'] === undefined ? null : numOpt(opts, 'budget-credits', null),
    budgetUsd: opts['budget-usd'] === undefined ? null : numOpt(opts, 'budget-usd', null),
  });
  console.log(`judge plan for ${runDir}`);
  console.log(backendLine(opts, chosen, judges));
  console.log(`modes: ${modes.join(', ')}${modes.some((m) => m !== 'rubric') ? `; baseline arm: ${baseline}` : ''}`);
  console.log(`runs: ${d.runs} to judge, ${d.notJudged.length} not judged${d.notJudged.length ? ` (${d.notJudged.map((n) => `${n.armId}|${n.taskId}|${n.replicate}: ${n.reason}`).join('; ')})` : ''}`);
  if (d.unpaired) console.log(`${d.unpaired} comparison(s) have no baseline run and would be recorded as errors`);
  console.log(`calls: ${d.calls} (rubric ${d.byMode.rubric}, pairwise ${d.byMode.pairwise}, graded ${d.byMode.graded}) = ${judges.length} judge(s) x the runs and modes above`);
  console.log(d.cuts.length ? `bundle cuts: ${d.cuts.length} of ${d.runs} run(s)` : 'bundle cuts: none');
  for (const c of d.cuts) console.log(`  ${c.key}: truncatedFiles ${c.truncatedFiles.join(', ') || '-'}; omittedFiles ${c.omittedFiles.join(', ') || '-'}`);
  // planJudging builds every bundle and refuses (assertBlind) when one still names its arm, so reaching here means none does. The
  // line is the same one the pack plan prints; the paid pairwise step reads it before it spends (D-324).
  console.log('arm cues: none (every bundle is blind)');
  console.log(planTail(d));
}

async function cmdJudgePack(opts, { runDir, benchDir, run, judges, small }) {
  for (const f of ['mode', 'baseline', 'profile']) if (opts[f] !== undefined) throw new Error(`--${f} does not apply with --criteria-pack: the pack pass has its own prompt and no pairwise or graded mode`);
  const thePack = loadPack(opts['criteria-pack']);
  const limits = limitsOf(opts);
  const explicitLimits = explicitLimitsOf(opts);
  const redactions = loadRedactions(opts['redact-file']);
  if (opts.plan) {
    const chosen = judgeBackendOf(opts, judges);
    const d = describePackPlan({ run, tasks: loadTasks(benchDir, { extraDirs: extraDirsOf(opts) }), benchDir, limits, explicitLimits, redactions, thePack, judges, backend: chosen.backend, judgeView: judgeViewOf(opts), askReason: Boolean(opts['pack-reason']), noCache: Boolean(opts['no-cache']) });
    console.log(`judge plan for ${runDir}: quality pack ${thePack.id}, revision ${thePack.revision}${opts['pack-reason'] ? ', with a reason per verdict (--pack-reason)' : ''}`);
    console.log(backendLine(opts, chosen, judges));
    for (const p of d.plan) console.log(`${p.run.armId}|${p.run.taskId}|${p.run.replicate}: ${p.judged} judged, ${p.auto} counted by program, ${p.absent} scored fail (artifact not produced), ${p.na} n/a`);
    for (const n of d.notJudged) console.log(`${n.armId}|${n.taskId}|${n.replicate}: not judged (${n.reason})`);
    const cued = cuesOf(d.plan).filter((c) => c.markers.length);
    console.log(cued.length ? `arm cues: ${cued.length} bundle(s) still name their arm (${cued.slice(0, 3).map((c) => `${c.armId}|${c.taskId}|${c.replicate}: ${c.markers[0]}`).join('; ')}); a paid pass would refuse to start` : 'arm cues: none (every bundle is blind)');
    console.log(`pack ${thePack.id} revision ${thePack.revision}: ${d.calls} judge call(s) for ${d.plan.filter((p) => p.calls).length} run(s) x ${judges.length} judge(s) (${judges.join(', ')})`);
    console.log(`largest prompt: ${d.largestPrompt} bytes (limit ${d.promptLimit})`);
    if (d.tooLarge) { console.log(`REFUSED: ${d.tooLarge} prompt(s) are over the ${d.promptLimit}-byte limit and cannot be sent; no paid pass would start`); process.exitCode = 1; }
    console.log(planTail(d));
    return;
  }
  const { caller, backend, usd, backendInfo, log } = judgeCallerFor(opts, { runDir, judges });
  const removeHandlers = procs.installSignalHandlers({ flush: () => {}, log });
  let j;
  try {
    j = await runPackJudging({
      runDir, benchDir, extraDirs: extraDirsOf(opts), judges, caller, pack: thePack, judgeView: judgeViewOf(opts),
      concurrency: numOpt(opts, 'concurrency', DEFAULTS.concurrency, { int: true }),
      budgetCredits: opts['budget-credits'] === undefined ? null : numOpt(opts, 'budget-credits', null),
      budgetUsd: opts['budget-usd'] === undefined ? null : numOpt(opts, 'budget-usd', null),
      backend, ...(backendInfo ? { backendInfo } : {}), ...(caller.cacheSalt ? { cacheSalt: caller.cacheSalt } : {}),
      limits, explicitLimits, redactions, log, askReason: Boolean(opts['pack-reason']), noCache: Boolean(opts['no-cache']),
    });
  } finally {
    removeHandlers();
    procs.removeAllScratch();
  }
  const last = j.invocations[j.invocations.length - 1];
  const spend = usd ? `live spend $${last.spentUsd.toFixed(4)} USD (all invocations: $${j.spentUsd.toFixed(4)}), 0 credits` : `live spend ${last.spentCredits.toFixed(3)} credits (all invocations: ${j.spentCredits.toFixed(3)})`;
  console.log(`quality pack ${thePack.id}: ${j.records.length} record(s), ${j.records.filter((r) => r.judgeError).length} with judgeError; ${spend}; ${j.notJudged.length} run(s) not judged`);
  if (small) console.log(SMALL_PANEL_WARNING);
  console.log(j.ledgerLine);
  if (isPanel(opts)) console.log(panelSpendLine(runDir));
  if (j.guardState === 'hard') {
    console.error(usd ? 'usd guard: HARD STOP, this command spent past 100% of --budget-usd; no further call started' : 'credit guard: HARD STOP, this command spent past 100% of --budget-credits; no further call started');
    process.exitCode = 3;
  }
  reportCallerStop(caller);
  console.log(`wrote ${path.join(runDir, FILE)}`);
}

// A caller that stopped on repeated credential failures (opencode backend) makes the command fail, so a driver script stops.
function reportCallerStop(caller) {
  const why = caller.stopReason?.();
  if (!why) return;
  console.error(`${why}; the remaining calls were not made and are recorded as skipped`);
  process.exitCode = 3;
}

function cmdRecheck(opts) {
  const runDir = path.resolve(need(opts, 'run'));
  const dryRun = Boolean(opts['dry-run']);
  const strictEnv = Boolean(opts['strict-env']);
  const envDrift = interpreterDrift(runDir);
  if (envDrift.length) console.error(`warning: ${describeDrift(envDrift)}; checks may score differently${strictEnv ? '' : ' (--strict-env skips the recheck)'}`);
  const out = recheckAll({ runDir, benchDir: benchDirOf(opts), extraDirs: extraDirsOf(opts), dryRun, strictEnv, envDrift });
  const tally = (checks) => (checks ? `${checks.filter((c) => c.passed).length}/${checks.length}` : '-');
  for (const r of out) {
    const note = r.status === 'skipped' ? ` (${r.reason})` : '';
    console.log(`${r.armId}/${r.taskId}/${r.replicate}: ${r.status}${note}; checks ${tally(r.before)} -> ${tally(r.after)}`);
  }
  const n = (s) => out.filter((r) => r.status === s).length;
  console.log(`${dryRun ? 'would recheck' : 'rechecked'} ${n('rechecked')}, unchanged ${n('unchanged')}, skipped ${n('skipped')}`);
}

function backfillCredits(runDir, write) {
  const out = backfillAll({ runDir, write });
  for (const r of out) {
    const label = `${r.armId}/${r.taskId}/${r.replicate}`;
    if (r.status === 'recovered') console.log(`${label}: recovered; credits ${r.before == null ? 'n/a' : r.before} -> ${r.credits.toFixed(4)}`);
    else if (r.status === 'unrecoverable') console.log(`${label}: unrecoverable (${r.reason})${r.note ? `; ${r.note}` : ''}`);
    else if (r.status === 'skipped') console.log(`${label}: skipped (${r.reason})`);
  }
  const of = (status) => out.filter((r) => r.status === status);
  const total = of('recovered').reduce((n, r) => n + r.credits, 0).toFixed(4);
  const tail = `already complete ${of('complete').length}, unrecoverable ${of('unrecoverable').length}, skipped ${of('skipped').length}`;
  if (write) console.log(`recovered ${of('recovered').length} (${total} credits), ${tail}`);
  else console.log(`dry run, nothing written: would recover ${of('recovered').length} (${total} credits), ${tail}. Pass --write to apply.`);
}

function backfillSkillFields(opts, runDir, write) {
  const benchDir = benchDirOf(opts);
  const guess = path.resolve(benchDir, '..');
  const repoRoot = opts['repo-root'] && opts['repo-root'] !== true ? path.resolve(opts['repo-root']) : fs.existsSync(path.join(guess, 'agent-sops')) ? guess : null;
  const out = backfillSkills({ runDir, write, tasks: loadTasks(benchDir, { extraDirs: extraDirsOf(opts) }), repoRoot });
  for (const r of out) {
    const label = `${r.armId}/${r.taskId}/${r.replicate}`;
    if (r.status === 'changed') console.log(`${label}: ${write ? 'changed' : 'would change'} skill fields${r.killed ? ' (killed or timed out; credits untouched)' : ''}`);
    else if (r.status === 'unrecoverable') console.log(`${label}: unrecoverable (${r.reason})`);
    else if (r.status === 'skipped') console.log(`${label}: skipped (${r.reason})`);
  }
  const of = (status) => out.filter((r) => r.status === status);
  const summary = summarizeSkillsBackfill(out);
  console.log(`\nSkill loads per arm, before -> after (listing for SOP and skill names: ${repoRoot ?? 'none, naming convention'})\n${renderSkillsBackfill(summary)}\n`);
  const killed = summary.killed ? ` (${summary.killed} of them killed or timed out)` : '';
  const tail = `unchanged ${of('unchanged').length}, unrecoverable ${of('unrecoverable').length}, skipped ${of('skipped').length}`;
  if (write) console.log(`changed ${of('changed').length}${killed}, ${tail}`);
  else console.log(`dry run, nothing written: would change ${of('changed').length} runs${killed}, ${tail}. Pass --write to apply.`);
}

// No mode flag means --credits, as before --skills existed.
function cmdBackfill(opts) {
  const runDir = path.resolve(need(opts, 'run'));
  const write = Boolean(opts.write);
  const skillsMode = Boolean(opts.skills);
  if (opts.credits || !skillsMode) backfillCredits(runDir, write);
  if (skillsMode) backfillSkillFields(opts, runDir, write);
}

// --run takes one directory, or several separated by commas that are merged into one run.
const runDirsOf = (opts) => String(need(opts, 'run')).split(',').filter(Boolean).map((d) => path.resolve(d));
// --phases takes phase ids, comma separated, or "all"; absent means the phase-document rows are left out.
function phasesOf(opts) {
  if (opts.phases === undefined) return null;
  if (opts.phases === true) throw new Error('--phases takes phase ids separated by commas, or all');
  return opts.phases === 'all' ? 'all' : String(opts.phases).split(',').filter(Boolean);
}
const scoringOf = (opts) => (opts.scoring && opts.scoring !== true ? path.resolve(opts.scoring) : undefined);

/** Prints one `wrote` line per file with `say` (console.log, or console.error in --json mode). */
function printWritten(written, say = console.log) {
  const charts = written.filter((w) => w.endsWith('.svg'));
  for (const w of written.filter((x) => !x.endsWith('.svg'))) say(`wrote ${w}`);
  if (charts.length) say(`wrote ${charts.length} chart(s) in ${path.dirname(charts[0])}`);
}

// One page per verdict kind. platform: a keep, discard or not-enough-evidence call per arm. orchestrator-pass: a pass, fail or
// not-enough-evidence call per arm and (harness, model) cell. Each run directory keeps its own refs and its own A/A pairs, so
// directories are pooled by exact ref, never merged into one run.
function cmdVerdict(opts) {
  if (!KINDS.includes(opts.verdict)) throw new Error(`--verdict takes ${KINDS.join(' or ')}`);
  const dirs = runDirsOf(opts);
  const given = opts.out && opts.out !== true;
  if (dirs.length > 1 && !given) throw new Error('several run directories feed one verdict; pass --out to say where the page goes');
  const baseline = opts.baseline && opts.baseline !== true ? opts.baseline : 'vanilla';
  const list = (v) => (v === undefined ? null : String(v === true ? '' : v).split(',').filter(Boolean));
  const res = generateVerdict({
    kind: opts.verdict, dirs, benchDir: benchDirOf(opts), extraDirs: extraDirsOf(opts), baseline, out: opts.out, format: opts.format, scoringFile: scoringOf(opts),
    profile: optionalProfile(opts.profile), testArms: list(opts['test-arms']), changedSkills: list(opts['changed-skills']), phases: phasesOf(opts), qualityPack: packOf(opts),
  });
  const say = sayFor(opts);
  if (opts.json) emitJson(res.v);
  if (opts.verdict === 'orchestrator-pass') {
    say(`Orchestrator pass rule against ${baseline} (cost at most 2.0x, paired quality interval within vanilla's spread on one task):`);
    for (const c of res.v.cells) {
      say(`  ${c.key}`);
      const w = Math.max(...c.arms.map((a) => a.label.length));
      for (const a of c.arms) {
        const nums = a.aaRepeatOf ? `repeat of ${a.aaRepeatOf}` : `cost ${a.cost.ratioPerRun === null ? 'n/a' : `${a.cost.ratioPerRun.toFixed(2)}x`} per run, quality ${a.quality.delta === null ? 'n/a' : `${a.quality.delta > 0 ? '+' : ''}${a.quality.delta.toFixed(1)}`} points; ${a.reasons.join('; ')}`;
        say(`    ${a.label.padEnd(w)}  ${(a.call ?? 'A/A repeat').padEnd(20)}  ${nums}`);
      }
      for (const r of c.ratioComparison ?? []) say(`    ${r.armId}: ${c.model} ratio ${r.gpt.perRun === null ? 'n/a' : `${r.gpt.perRun.toFixed(2)}x`} vs Claude ratio ${r.claude.perRun === null ? 'n/a' : `${r.claude.perRun.toFixed(2)}x`} (per run)`);
    }
    for (const n of res.v.notes) say(`  note: ${n}`);
    printWritten(res.written, say);
    return;
  }
  const w = Math.max(...res.v.arms.map((a) => a.label.length));
  say(`Platform verdict against ${res.v.baselineLabel}:`);
  for (const a of res.v.arms) say(`  ${a.label.padEnd(w)}  ${(a.verdict ?? 'A/A repeat').padEnd(20)}  ${a.aaRepeatOf ? `repeat of ${a.aaRepeatOf}` : a.reason}`);
  printWritten(res.written, say);
}

function cmdReport(opts) {
  if (opts.verdict !== undefined) {
    if (opts['allow-stale-pack']) throw new Error('--allow-stale-pack applies to the plain report only; the verdict pages stay strict about stale pack judgments');
    if (opts['criteria-pack'] !== undefined && !(loadScoring(scoringOf(opts), { allowPack: true }).pack > 0)) {
      throw new Error('--criteria-pack with --verdict needs a scoring file that gives the pack a weight (--scoring profiles/scoring-quality-fractional.json): the verdict page has no pack table of its own, so the pack counts only through the quality score');
    }
    return cmdVerdict(opts);
  }
  const dirs = runDirsOf(opts);
  const given = opts.out && opts.out !== true;
  if (dirs.length > 1 && !given) throw new Error('several run directories are merged read-only; pass --out to say where the report goes');
  const run = loadRuns(dirs);
  const baseline = opts.baseline && opts.baseline !== true ? opts.baseline : defaultBaseline(run);
  if (!run.runs.some((r) => r.armId === baseline)) console.error(`warning: baseline arm "${baseline}" has no runs; pairwise columns will be empty`);
  const profile = optionalProfile(opts.profile);
  const res = generateRunReport({
    run, tasks: loadTasks(benchDirOf(opts), { extraDirs: extraDirsOf(opts) }), baseline, out: opts.out, detail: opts.detail ?? profile?.report.detail, format: opts.format, scoringFile: scoringOf(opts), defaultDir: dirs[0], profile, phases: phasesOf(opts), qualityPack: packOf(opts), allowStalePack: Boolean(opts['allow-stale-pack']), completePairs: Boolean(opts['complete-pairs']),
    judgeCalibration: opts['judge-calibration'] && opts['judge-calibration'] !== true ? opts['judge-calibration'] : null,
  });
  const say = sayFor(opts);
  if (opts.json) emitJson(res.json);
  printWritten(res.written, say);
  if (profile?.calibrationSample) {
    if (run.merged) say('calibration sample: not written for merged run directories; run report --profile detailed on one directory');
    else {
      const sample = writeCalibrationSample({ run, n: profile.calibrationSample, seed: 1 });
      say(`wrote ${sample.json}\nwrote ${sample.md}`);
    }
  }
  say(`diligence rating: ${res.card.rating} (${res.card.counts.PASS} PASS, ${res.card.counts.WARN} WARN, ${res.card.counts.FAIL} FAIL)`);
}

// Recomputes the skill table from stream.jsonl; reads the run directory and writes nothing.
function cmdSkills(opts) {
  const runDir = path.resolve(need(opts, 'run'));
  const benchDir = benchDirOf(opts);
  const guess = path.resolve(benchDir, '..');
  const repoRoot = opts['repo-root'] && opts['repo-root'] !== true ? path.resolve(opts['repo-root']) : fs.existsSync(path.join(guess, 'agent-sops')) ? guess : null;
  const { rows, startup, armOrder } = collectRows(runDir, { tasks: loadTasks(benchDir, { extraDirs: extraDirsOf(opts) }), repoRoot });
  const done = rows.filter((r) => r.complete);
  const open = rows.length - done.length;
  const sum = summarizeSkills(done, { armOrder, startup });
  if (opts.json) { console.log(JSON.stringify({ runDir, repoRoot, inProgress: open, ...sum }, null, 2)); return; }
  console.log([`Run: ${runDir} (recomputed from stream.jsonl; nothing is written)`, `Repo listing for SOP and skill names: ${repoRoot ?? 'none, using naming convention'}`, `${done.length} finished run(s)${open ? `, ${open} without result.json (in progress) left out` : ''}`, '', renderSkillsMarkdown(sum, { title: '## Skills actually used' })].join('\n'));
}

function cmdCompare(opts) {
  try {
    const rule = opts.rule || 'both';
    if (!['both', 'any'].includes(rule)) throw new Error('--rule takes both or any');
    const r = compareRuns({
      baseDir: need(opts, 'base'), headDir: need(opts, 'head'), benchDir: benchDirOf(opts),
      minRel: numOpt(opts, 'min-rel', 0.15), rule, force: Boolean(opts.force), allowMixedPass: Boolean(opts['allow-mixed-pass']),
      aa: opts.aa === undefined ? null : need(opts, 'aa'),
    });
    (r.exitCode === 2 ? console.error : console.log)(formatCompare(r));
    process.exitCode = r.exitCode;
  } catch (e) {
    console.error(`compare: ${e.message}`);
    process.exitCode = 2;
  }
}

// One base arm against one or more head arms of a single run. Writes contrast.md, contrast.json, contrast.html and charts/ beside the results (or in --out).
function cmdContrast(opts) {
  const dirs = runDirsOf(opts);
  const given = opts.out && opts.out !== true;
  if (dirs.length > 1 && !given) throw new Error('several run directories are merged read-only; pass --out to say where the contrast goes');
  const rule = opts.rule || 'both';
  if (!['both', 'any'].includes(rule)) throw new Error('--rule takes both or any');
  const heads = opts.head === undefined ? null : String(opts.head === true ? '' : opts.head).split(',').filter(Boolean);
  if (heads && !heads.length) throw new Error('--head needs one or more arm names, comma separated');
  if (opts.base !== undefined && opts.base === true) throw new Error('--base needs an arm name');
  const run = loadRuns(dirs);
  const tasks = loadTasks(benchDirOf(opts), { extraDirs: extraDirsOf(opts) });
  useScoringQuoteRule(run, tasks, scoringOf(opts));
  const c = contrastRun({
    run, tasks, base: opts.base, heads,
    minRel: numOpt(opts, 'min-rel', 0.15), rule, by: opts.by === undefined ? 'class' : String(opts.by), phases: phasesOf(opts),
  });
  const res = generateContrast({ run, tasks, c, out: opts.out, detail: opts.detail, format: opts.format, scoringFile: scoringOf(opts), defaultDir: dirs[0] });
  const mdFile = res.written.find((w) => w.endsWith('contrast.md'));
  console.log(mdFile ? fs.readFileSync(mdFile, 'utf8') : renderContrast(c));
  printWritten(res.written);
  console.log(`diligence rating: ${res.card.rating}`);
}

function cmdCalibrate(opts) {
  const sub = opts._[0];
  if (sub === 'export') {
    const r = exportSheet({
      runDir: path.resolve(need(opts, 'run')), benchDir: benchDirOf(opts),
      n: numOpt(opts, 'n', 25, { int: true }), seed: seedOf(opts),
      limits: limitsOf(opts), explicitLimits: explicitLimitsOf(opts), redactions: loadRedactions(opts['redact-file']), outDir: opts.out, criteriaPack: packOf(opts),
      extraDirs: extraDirsOf(opts),
    });
    console.log(`wrote ${r.n} item(s) to ${r.dir} (sheet.json, sheet.md, key.json). Label sheet.json, then run: calibrate score --labels ${r.sheetPath}`);
  } else if (sub === 'export-reference') {
    const list = (name) => String(need(opts, name)).split(',').map((s) => s.trim()).filter(Boolean);
    const r = exportReferenceSheet({ benchDir: benchDirOf(opts), taskIds: list('tasks'), criteriaIds: list('criteria'), outDir: need(opts, 'out'), seed: seedOf(opts), extraDirs: extraDirsOf(opts) });
    console.log(`wrote ${r.n} item(s) to ${r.dir} (sheet.json, sheet.md, key.json). No model was called.`);
  } else if (sub === 'score') {
    const t = DEFAULTS.thresholds;
    const score = opts['criteria-pack'] === undefined ? scoreLabels : scorePackLabels;
    const res = score({
      labelsFile: path.resolve(need(opts, 'labels')), keyFile: opts.key && path.resolve(opts.key),
      thresholds: {
        kappaMin: numOpt(opts, 'kappa-min', t.kappaMin), agreementMin: numOpt(opts, 'agreement-min', t.agreementMin),
        spearmanMin: numOpt(opts, 'spearman-min', t.spearmanMin),
      },
    });
    console.log(opts['criteria-pack'] === undefined ? formatCalibration(res) : formatPackCalibration(res));
    if (opts.save && opts.save !== true) {
      fs.mkdirSync(path.dirname(path.resolve(opts.save)), { recursive: true });
      fs.writeFileSync(path.resolve(opts.save), `${JSON.stringify(res, null, 2)}\n`);
      console.log(`wrote ${path.resolve(opts.save)}`);
    }
  } else {
    throw new Error('calibrate takes export, export-reference or score');
  }
}

// The 2x2 pilot table from four judged run directories. Reads only; --out writes factorial-2x2.md and .json.
// An arm id as the runner writes it: cc-/oc- prefixed or not, never containing '/', ',' or ':'.
const CELL_ARM_RE = /^[a-z0-9][a-z0-9._-]{0,48}$/;

/**
 * One cell value: DIR[,DIR...] with an optional :ARM after the last directory, naming the one arm the cell reads.
 * A value that exists as a path as written is a path, so a directory whose name holds a colon still works.
 */
function parseCellValue(value, label) {
  const v = String(value);
  const at = v.lastIndexOf(':');
  let dirsPart = v;
  let arm = null;
  if (at > 0 && !fs.existsSync(v)) {
    const tail = v.slice(at + 1);
    if (!CELL_ARM_RE.test(tail)) throw new Error(`${label}: "${tail}" after the last ":" is not an arm id`);
    dirsPart = v.slice(0, at);
    arm = tail;
  }
  const dirs = dirsPart.split(',').filter(Boolean);
  if (!dirs.length) throw new Error(`${label}: no run directory given`);
  return { dirs, arm };
}

/** The cell directories and arms from --kiro-vanilla style flags and repeated --cell ID=DIR[,DIR...][:ARM]. */
function factorialCellsOf(opts) {
  const dirs = {};
  const arms = {};
  const byName = new Map(FACTORIAL_CELLS.flatMap((c) => [[c.id, c], [c.flag, c]]));
  const cellFlags = opts.cell === undefined ? [] : [].concat(opts.cell);
  for (const raw of cellFlags) {
    if (raw === true) throw new Error('--cell needs ID=DIR[,DIR...][:ARM], for example --cell kiroVanilla=/runs/a:vanilla');
    const eq = String(raw).indexOf('=');
    const c = eq > 0 ? byName.get(String(raw).slice(0, eq)) : undefined;
    if (!c) throw new Error(`--cell ${raw}: the cell id before "=" is one of ${FACTORIAL_CELLS.map((x) => x.id).join(', ')} (or ${FACTORIAL_CELLS.map((x) => x.flag).join(', ')})`);
    if (dirs[c.id]) throw new Error(`cell ${c.id} is given more than once`);
    const p = parseCellValue(String(raw).slice(eq + 1), `--cell ${c.id}`);
    dirs[c.id] = p.dirs;
    if (p.arm) arms[c.id] = p.arm;
  }
  for (const c of FACTORIAL_CELLS) {
    const v = opts[c.flag];
    if (v === undefined && dirs[c.id]) continue;
    if (dirs[c.id]) throw new Error(`cell ${c.id} is given by both --${c.flag} and --cell`);
    if (!v || v === true) throw new Error(`--${c.flag} is required (one or more judged run directories, comma separated, optionally :ARM), or --cell ${c.id}=DIR[:ARM]`);
    const p = parseCellValue(v, `--${c.flag}`);
    dirs[c.id] = p.dirs;
    if (p.arm) arms[c.id] = p.arm;
  }
  return { dirs, arms };
}

function cmdReport2x2(opts) {
  try {
    const { dirs, arms } = factorialCellsOf(opts);
    const res = buildFactorial({ dirs, arms, benchDir: benchDirOf(opts), extraDirs: extraDirsOf(opts), scoringFile: scoringOf(opts), qualityPack: packOf(opts), withStats: Boolean(opts.stats) });
    if (opts.prereg !== undefined) requirePrereg(opts, { taskIds: res.tasks, extraDirs: extraDirsOf(opts) });
    const writing = Boolean(opts.out && opts.out !== true);
    const charts = writing ? factorialCharts(res) : null;
    const md = toMarkdown(renderFactorial(res, { charts }));
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else console.log(md);
    if (writing) {
      const dir = path.resolve(opts.out);
      fs.mkdirSync(path.join(dir, 'charts'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'factorial-2x2.md'), md);
      fs.writeFileSync(path.join(dir, 'factorial-2x2.json'), `${JSON.stringify(res, null, 2)}\n`);
      for (const [name, svg] of charts) fs.writeFileSync(path.join(dir, 'charts', `${name}.svg`), `${svg}\n`);
      console.error(`wrote ${path.join(dir, 'factorial-2x2.md')}\nwrote ${path.join(dir, 'factorial-2x2.json')}\nwrote ${charts.size} chart(s) in ${path.join(dir, 'charts')}`);
    }
  } catch (e) {
    console.error(`report-2x2: ${e.message}`);
    process.exitCode = 2;
  }
}

// explain: the arithmetic behind the quality number of saved runs. Reads files only.
async function cmdExplain(opts) {
  const dir = need(opts, 'run');
  const benchDir = benchDirOf(opts);
  const tasks = loadTasks(benchDir, { extraDirs: extraDirsOf(opts) });
  const rep = opts.rep === undefined ? undefined : numOpt(opts, 'rep', null, { int: true });
  console.log(explainRuns({
    dir, tasks, brief: Boolean(opts.brief), scoringFile: opts.scoring && opts.scoring !== true ? path.resolve(opts.scoring) : undefined,
    filter: { arm: flagValue(opts, 'arm') ?? undefined, task: flagValue(opts, 'task') ?? undefined, rep },
  }));
}

// trace: the ordered timeline of one saved run. Reads files only.
async function cmdTrace(opts) {
  const dir = need(opts, 'run');
  const format = flagValue(opts, 'format') ?? 'md';
  if (!['md', 'json', 'atif'].includes(format)) throw new Error('--format takes md, json or atif');
  for (const f of ['arm', 'task', 'rep']) if (opts[f] === undefined) throw new Error(`trace needs --${f} (one run: --arm A --task T --rep N)`);
  const runDir = locateRun(dir, { arm: flagValue(opts, 'arm'), task: flagValue(opts, 'task'), rep: numOpt(opts, 'rep', null, { int: true }) });
  const trace = buildTrace(runDir, { instructions: Boolean(opts.instructions), repoRoot: opts['repo-root'] ? path.resolve(opts['repo-root']) : path.resolve(__dirname, '..', '..') });
  if (format === 'atif') {
    const result = require('./lib/util.js').readJsonOrNull(path.join(runDir, 'result.json')) ?? {};
    console.log(JSON.stringify(require('./lib/atif.js').toAtif(trace, result), null, 2));
    return;
  }
  console.log(format === 'json' ? JSON.stringify(trace, null, 2) : renderTrace(trace, { full: Boolean(opts.full) }).trimEnd());
}

module.exports = { cmdExplain, cmdTrace, cmdReport2x2, factorialCellsOf, cmdJudge, cmdRecheck, cmdBackfill, cmdReport, cmdCompare, cmdContrast, cmdCalibrate, cmdSkills, resolveJudges, DEFAULT_JUDGES };
