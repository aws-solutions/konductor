// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench.js cap list|audit|variant|plan|...`. Everything here is free: no model call, no credits, no network.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BENCH_DIR, realDir } = require('../runner/lib/tasks.js');
const { repoRootOf } = require('../runner/lib/flag-values.js');
const { resolveArm } = require('../runner/lib/arms.js');
const { prepareAll } = require('../runner/lib/orchestrate.js');
const { DEFAULT_ENGINE, AGENT_ENGINES, DEFAULT_RUNTIME, descriptorOf } = require('../runner/lib/harness/runtime.js');
const { CAP_RUNTIMES, ACTING_RUNTIME, capRuntime, budgetFlagOf, capHarness } = require('./runtimes.js');
const sandbox = require('../runner/lib/sandbox.js');
const procs = require('../runner/lib/procs.js');
const { resolveBase } = require('./source.js');
const { scanRepo, loadAgentSpecs } = require('./scan.js');
const { loadRegistry } = require('./registry.js');
const { kiroReachers } = require('./reach.js');
const { runAudit, renderAudit } = require('./audit.js');
const { baselineUpdate } = require('./baseline.js');
const { buildVariant, verifyInstalled, reachWarning, checkScratch } = require('./variant.js');
const { planCap } = require('./plan.js');
const { guardInstalls } = require('./guard.js');
const { ID_RE } = require('./registry.js');
const { makeCapCaller, pinLine, DEFAULT_MODEL } = require('./model.js');
const { draftCapability, importQueries, writeDraft } = require('./draft.js');
const trig = require('./trigger.js');
const { runProxy, summarizeProxy, proxySupported } = require('./proxy.js');
const { kiroSurface, opencodeSurface } = require('./surface.js');
const { scoreTrigger, crossCheck } = require('./score.js');
const { cmdRun } = require('../runner/lib/run-cmd.js');
const { loadRun } = require('../report/load.js');
const { seedOf } = require('../runner/lib/pr-plan.js');
const { buildPruneReport, renderPrune, DEFAULT_MIN_EXPOSURE, MIN_EXPOSURE_FLOOR, HIGH_MIN_EXPOSED } = require('./prune.js');
const { buildPruneDocument } = require('../report/prunedoc.js');
const { buildSkillCards } = require('../report/skillcard.js');
const { writeOutputs, detailOf, formatOf } = require('../report/generate.js');
const { loadEvidence } = require('./evidence.js');
const { expandGlob } = require('./usage.js');
const { analyze } = require('../report/generate.js');
const { loadTasks } = require('../runner/lib/tasks.js');
const { optionalProfile, replicatesFor } = require('../runner/lib/profiles.js');
const { generateScenarios, checkCount, generateTriggerScenarios, checkTriggerCount, parseSeed } = require('./scenarios.js');
const { WORST_PER_CALL } = require('./paidcall.js');
const { forcedPrefix, prefixHash, HARNESSES, KINDS: FORCED_KINDS } = require('./forced.js');
const { writeControls, controlPlan, evaluateControls } = require('./controls.js');
const { cmdSkillPlan, cmdSkillStudy, cmdDecide, cmdCriteria } = require('./skillcli.js');
const { cmdKeepPrune } = require('./kprun.js');
const { cmdUnits, cmdUnitStage } = require('./unitstage.js');
const { cmdDelegation } = require('./delegationrun.js');
const { cmdUnitBaselines } = require('./unitbaselines.js');
const { cmdUnitAuthor } = require('./unitauthor.js');
const { cmdSkillAuthor } = require('./skillauthor.js');
const { cmdSelect } = require('./selectrun.js');
const { cmdBaselineSign, cmdBaselineFreeze, cmdBaselineStatus } = require('./baselinefreeze.js');
const { cmdNudgePreview, cmdNudgeCheck } = require('./nudgecli.js');
const { writeReview, importRatings } = require('./review.js');
const { DEFAULTS } = require('../judge/config.js');
const { loadRedactions } = require('../judge/redact.js');
const { formatCalibration, formatRaterKappas } = require('../judge/calibrate.js');

const DEFAULT_BASE = 'v1.2.0';

class Refusal extends Error {}

const list = (v) => (v === undefined || v === true || v === '' ? [] : String(v).split(',').filter(Boolean));
const pathOpt = (v) => (v && v !== true ? path.resolve(v) : null);

function common(opts) {
  const repo = repoRootOf(opts);
  const benchDir = pathOpt(opts['bench-dir']) ?? BENCH_DIR;
  const base = opts.base && opts.base !== true ? String(opts.base) : DEFAULT_BASE;
  return { repo, benchDir, base, extraTasks: list(opts['extra-tasks']).map(realDir) };
}

function engineOf(opts) {
  const v = opts['agent-engine'];
  if (v === undefined) return DEFAULT_ENGINE;
  if (!AGENT_ENGINES.includes(v)) throw new Error(`--agent-engine must be ${AGENT_ENGINES.join(' or ')}`);
  return v;
}

const pad = (rows) => {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((c, i) => String(c).padEnd(w[i])).join('  ').trimEnd()).join('\n');
};

function selector(opts) {
  const ids = list(opts.cap);
  const kinds = list(opts.kind);
  return (c) => (!ids.length || ids.includes(c.id)) && (!kinds.length || kinds.includes(c.kind));
}

// ---- list ----

function skeletonFor(c, specs) {
  const acting = kiroReachers(c.id, specs);
  return {
    id: c.id, kind: c.kind, path: c.path, owner: '', class: 'uplift',
    tasks: { lift: [], trigger: [], headroom: {} },
    trigger: { gen: 1, queries: [] },
    expect: Object.fromEntries(CAP_RUNTIMES.map((d) => [d.id, { tool: d.capabilities.tools[c.kind], ...(d.capabilities.actingAgents && acting.length ? { actingAgents: acting } : {}) }])),
    notes: '',
  };
}

function cmdList(opts) {
  const { repo, benchDir, base, extraTasks } = common(opts);
  const { report } = runAudit({ repo, base, harness: 'both', benchDir, extraTasks });
  const pick = selector(opts);
  const caps = report.capabilities.filter(pick);
  if (opts.init) {
    const b = resolveBase(base, repo);
    try {
      const scan = scanRepo(b.dir);
      const specs = loadAgentSpecs(b.dir);
      const entries = caps.filter((c) => !c.registered).map((c) => ({ file: `capabilities/${c.kind}/${c.name}.json`, entry: skeletonFor(scan.get(c.id), specs) }));
      if (opts.json) console.log(JSON.stringify(entries, null, 2));
      else for (const e of entries) console.log(`# ${e.file}  (owner must be filled in; nothing was written)\n${JSON.stringify(e.entry, null, 2)}\n`);
      console.error(`${entries.length} unregistered capabilit${entries.length === 1 ? 'y' : 'ies'}; skeletons printed, no file written`);
    } finally { b.cleanup(); }
    process.exitCode = report.registry.findings.some((f) => f.level === 'error') ? 1 : 0;
    return;
  }
  if (opts.json) { console.log(JSON.stringify({ base: report.base, capabilities: caps, registry: report.registry }, null, 2)); }
  else {
    const rows = [['id', 'registered', 'owner', 'class', 'kiro agents', 'tasks', 'queries', 'gap']];
    for (const c of caps) {
      rows.push([c.id, c.registered ? 'yes' : '-', c.owner ?? '-', c.registered ? c.class : '-', c.reach.kiro ? c.reach.kiro.agents.length : '-', c.tasks.linked.length + c.tasks.byTarget.length, c.registered ? c.triggerQueries : '-', c.tasks.gap ?? '-']);
    }
    console.log(`Base ${report.base.label}; ${caps.length} capabilit${caps.length === 1 ? 'y' : 'ies'} (${report.summary.registered} registered in the repo)\n`);
    console.log(pad(rows));
    for (const c of caps.filter((x) => x.registered)) {
      console.log(`\n${c.id}: reached by ${c.reach.kiro.agents.join(', ') || 'no agent'} on kiro-cli; linked tasks ${c.tasks.linked.join(', ') || 'none'}; target-only tasks ${c.tasks.byTarget.join(', ') || 'none'}`);
    }
  }
  const regErrors = report.registry.findings.filter((f) => f.level === 'error');
  for (const f of report.registry.findings) console.error(`${f.level.toUpperCase()} ${f.where}: ${f.msg}`);
  process.exitCode = regErrors.length ? 1 : 0;
}

// ---- audit ----

function cmdAudit(opts) {
  const { repo, benchDir, base, extraTasks } = common(opts);
  const harness = opts.harness && opts.harness !== true ? opts.harness : 'both';
  const { report, exitCode } = runAudit({ repo, base, harness, benchDir, extraTasks, pub: Boolean(opts.public) });
  const outDir = pathOpt(opts.out) ?? path.join(os.tmpdir(), 'konductor-bench', 'cap', new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'));
  const outReal = checkScratch(outDir, repo);
  fs.writeFileSync(path.join(outReal, 'cap-audit.md'), renderAudit(report));
  fs.writeFileSync(path.join(outReal, 'cap-audit.json'), `${JSON.stringify(report, null, 2)}\n`);
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else {
    const pick = selector(opts);
    const rows = [['capability', 'desc', 'chars', 'style', 'cue', 'bytes', 'tok~', 'kiro agents', 'nearest']];
    for (const c of report.capabilities.filter(pick)) {
      const n = c.neighbours[0];
      rows.push([c.id, c.description.present ? 'yes' : (c.kind === 'skill' ? 'NO' : '-'), c.description.length || '-', c.kind === 'skill' ? c.description.style : '-', c.kind === 'skill' ? (c.description.useWhen ? 'yes' : 'no') : '-', c.bytes, c.estTokens, c.reach.kiro ? c.reach.kiro.agents.length : '-', n ? `${n.id} ${n.score}` : '-']);
    }
    console.log(`Base ${report.base.label}${report.base.commitSha ? ` ${report.base.commitSha.slice(0, 10)}` : ''}; harness ${report.harness}; tokens are bytes/4, an estimate\n`);
    console.log(pad(rows));
    const counts = report.findings.reduce((m, f) => ({ ...m, [f.level]: (m[f.level] ?? 0) + 1 }), {});
    const byRule = report.findings.reduce((m, f) => ({ ...m, [`${f.level} ${f.rule}`]: (m[`${f.level} ${f.rule}`] ?? 0) + 1 }), {});
    console.log(`\nFindings: ${counts.error ?? 0} error, ${counts.warn ?? 0} warn`);
    for (const [k, v] of Object.entries(byRule).sort()) console.log(`  ${k}: ${v}`);
    for (const f of report.findings.filter((x) => x.level === 'error')) console.log(`ERROR ${f.rule}: ${f.msg}`);
    console.log(`\nwrote ${path.join(outReal, 'cap-audit.md')}\nwrote ${path.join(outReal, 'cap-audit.json')}`);
  }
  process.exitCode = exitCode;
  if (opts['update-baseline']) {
    const u = baselineUpdate({ report, benchDir, force: Boolean(opts.force) });
    if (u.written) console.log(`baseline: wrote ${u.file} (${u.count} waived${u.removed.length ? `, removed ${u.removed.length} stale` : ''}${u.added.length ? `, added ${u.added.length}` : ''})`);
    else { console.log(`baseline: NOT written; ${u.added.length} finding(s) are not in ${u.file} and a baseline only shrinks (pass --force to accept them):\n  ${u.added.join('\n  ')}`); process.exitCode = 2; }
  }
}

// ---- variant ----

function pseudoOps(opts) {
  const ops = [];
  if (opts.preset) ops.push({ op: 'preset', id: opts.preset });
  for (const id of list(opts.drop)) ops.push({ op: 'drop', id });
  for (const a of list(opts.replace)) ops.push({ op: 'replace', id: a.slice(0, Math.max(a.indexOf('='), 0)) });
  for (const a of list(opts.add)) ops.push({ op: 'add', id: a.slice(0, Math.max(a.indexOf('='), 0)), agents: list(opts['to-agent']) });
  for (const a of list(opts.overlay)) ops.push({ op: 'overlay', id: a.slice(0, Math.max(a.indexOf('='), 0)) });
  return ops;
}

function checkReach(opts, repo, benchDir, base) {
  const ops = pseudoOps(opts);
  const first = ops.find((o) => o.op !== 'preset');
  if (!first) return null;
  const b = resolveBase(base, repo);
  try {
    const specs = loadAgentSpecs(b.dir);
    const reg = loadRegistry(benchDir).entries.find((e) => e.data?.id === first.id)?.data;
    const acting = list(opts['acting-agent']).length ? list(opts['acting-agent']) : reg?.expect?.[ACTING_RUNTIME]?.actingAgents?.length ? reg.expect[ACTING_RUNTIME].actingAgents : ['konductor'];
    return reachWarning({ ops, specs, actingAgents: acting });
  } finally { b.cleanup(); }
}

function verifyVariant(v, opts, repo) {
  const cacheDir = path.resolve(pathOpt(opts.cache) ?? path.join(os.tmpdir(), 'b-cache'));
  const cargoTarget = path.resolve(pathOpt(opts['cargo-target']) ?? process.env.CARGO_TARGET_DIR ?? path.join(cacheDir, 'cargo-target'));
  fs.mkdirSync(cacheDir, { recursive: true });
  const scratchDir = sandbox.makeScratchRoot();
  procs.trackScratch(scratchDir);
  const log = (m) => console.error(`[cap ${new Date().toISOString().slice(11, 19)}] ${m}`);
  try {
    const arm = resolveArm(v.armSpec, repo);
    const ctx = { repo, cacheDir, cargoTarget, cargoOnline: Boolean(opts['cargo-online']), scratchDir, authDb: null, config: { model: 'claude-sonnet-5.5', effort: 'high', agentEngine: v.meta.agentEngine }, envKeep: [] };
    let prepared;
    try {
      ({ prepared } = prepareAll({ arms: [arm], ctx, log, allowPartial: false }));
    } catch (e) {
      return { ok: false, prepareFailed: true, problems: [`the prepare-only path could not run: ${e.message.split('\n').slice(0, 6).join(' | ')}`] };
    }
    return verifyInstalled({ variant: v, prepared: prepared.get(arm.id), tmpRoot: scratchDir });
  } finally {
    procs.removeAllScratch();
  }
}

function cmdVariant(opts) {
  const { repo, benchDir, base } = common(opts);
  const scratch = pathOpt(opts.scratch) ?? path.join(os.tmpdir(), 'konductor-bench');
  const warn = checkReach(opts, repo, benchDir, base);
  if (warn && !opts.force) throw new Refusal(`${warn}. Pass --force to build it anyway`);
  if (warn) console.error(`WARNING: ${warn} (--force)`);
  const run = () => {
    const v = buildVariant({
      repo, base, drop: list(opts.drop), replace: list(opts.replace), add: list(opts.add), overlay: list(opts.overlay), toAgent: list(opts['to-agent']),
      preset: opts.preset && opts.preset !== true ? opts.preset : null, hook: opts.hook && opts.hook !== true ? opts.hook : null, asIs: Boolean(opts['as-is']), scratch, agentEngine: engineOf(opts),
    });
    const verify = opts.verify ? verifyVariant(v, opts, repo) : null;
    return { v, verify };
  };
  const { v, verify } = guardInstalls(run);
  if (opts.json) console.log(JSON.stringify({ armSpec: v.armSpec, dir: v.dir, root: v.root, meta: v.meta, verify }, null, 2));
  else {
    console.log(`variant ${v.variantId} (arm ${v.armName}) from ${v.meta.base.ref}@${v.meta.base.commitSha.slice(0, 7)}, engine ${v.meta.agentEngine}`);
    console.log(`  tree:         ${v.dir}\n  variant.json: ${path.join(v.root, 'variant.json')}\n  variantHash:  ${v.meta.variantHash}`);
    for (const o of v.meta.ops) {
      const detail = o.removedFrom ? `removed from ${o.removedFrom.map((r) => `${r.agent}.${r.list}`).join(', ') || 'no list'}` : o.agents ? `added to ${o.agents.join(', ')}` : '';
      console.log(`  op ${o.op} ${o.id}${detail ? `: ${detail}` : ''}`);
    }
    for (const r of v.meta.inboundRefs) console.log(`  ${r.id} ${r.refs.length ? `referenced by: ${r.refs.map((x) => x.from).sort().join(', ')} (a dangling reference is a confound for the lift, not an error)` : 'has no inbound references'}`);
    console.log(`\nUse this arm:\n  --arms ${v.armSpec}`);
    if (verify) {
      console.log(verify.ok ? `\nverify: ok, installed filters match the ops for ${verify.checked.join(', ')}` : `\nverify: FAILED\n${verify.problems.map((p) => `  ${p}`).join('\n')}`);
    } else console.log('\nverify: not requested (add --verify to build and trial-install it with a scratch HOME; no credits)');
  }
  if (verify && !verify.ok) process.exitCode = 1;
}

// ---- plan ----

function cmdPlan(opts) {
  const { repo, benchDir, base, extraTasks } = common(opts);
  const p = planCap({
    mode: opts.mode, cap: opts.cap && opts.cap !== true ? opts.cap : undefined, base, reps: opts.reps === undefined ? undefined : opts.reps,
    tasks: list(opts.tasks), budgetCredits: opts['budget-credits'] === undefined ? null : Number(opts['budget-credits']),
    repoRoot: repo, benchDir, extraTasks, vanilla: Boolean(opts.vanilla), allowRegex: Boolean(opts['allow-regex']), force: Boolean(opts.force),
    candidate: pathOpt(opts.candidate), actingAgents: list(opts['acting-agent']), agentEngine: engineOf(opts), scratch: pathOpt(opts.scratch) ?? undefined,
    seed: opts.seed, profile: optionalProfile(opts.profile),
  });
  console.log(opts.json ? JSON.stringify(p, null, 2) : p.text);
}

// ---- draft and import ----

function intIn(v, name, min, max, dflt) {
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  return n;
}

const stampDir = () => path.join(os.tmpdir(), 'konductor-bench', 'cap', new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'));
// shortcut: one rough figure for every model (0.09 to 0.11 seen on kiro-cli); each proxy report records the measured creditsPerCall.
const PROXY_CREDITS_PER_CALL = 0.1;
const outDirOf = (opts, repo) => checkScratch(pathOpt(opts.out) ?? stampDir(), repo, '--out');
const logger = (tag) => (m) => console.error(`[${tag} ${new Date().toISOString().slice(11, 19)}] ${m}`);

async function cmdDraft(opts) {
  const { repo, base } = common(opts);
  const ids = list(opts.cap);
  if (!ids.length) throw new Error('--cap is required (for example skill:backend-review, comma separated)');
  const n = intIn(opts.n, 'n', 12, 60, 24);
  const model = opts.model && opts.model !== true ? opts.model : DEFAULT_MODEL;
  const outDir = outDirOf(opts, repo);
  const b = resolveBase(base, repo);
  const log = logger('cap draft');
  let failed = 0;
  let credits = 0;
  try {
    const scan = scanRepo(b.dir);
    for (const id of ids) {
      if (!scan.has(id)) throw new Error(`unknown capability ${id} at ${b.label}`);
      if (id.startsWith('context:')) throw new Error(`${id} cannot be triggered: context files are always loaded`);
    }
    const { caller, cleanup } = makeCapCaller(opts, { rawDir: path.join(outDir, 'model-raw'), log });
    try {
      for (const id of ids) {
        const r = await draftCapability({ capId: id, scan, caller, model, n, outDir });
        credits += r.credits;
        if (r.ok) console.log(`${id}: wrote ${r.file} and ${path.basename(r.mdFile)} (${r.draft.queries.length} queries, attempts ${r.attempts}, ${r.credits.toFixed(3)} credits)`);
        else { failed++; console.log(`${id}: FAILED ${r.error} (attempts ${r.attempts}, ${r.credits.toFixed(3)} credits); nothing written`); }
      }
    } finally { cleanup(); }
  } finally { b.cleanup(); }
  console.log(`model ${model}; ${credits.toFixed(3)} credits in total; drafts are in ${path.join(outDir, 'drafts')}; nothing was written into the repository`);
  process.exitCode = failed ? 1 : 0;
}

function cmdImport(opts) {
  const { repo } = common(opts);
  const capId = opts.cap && opts.cap !== true ? opts.cap : null;
  if (!capId) throw new Error('--cap is required (the capability the queries are for, for example skill:backend-review)');
  if (!ID_RE.test(capId) || capId.startsWith('context:')) throw new Error(`--cap "${capId}" is not a capability id that can be triggered`);
  const from = opts.from && opts.from !== true ? path.resolve(opts.from) : null;
  if (!from) throw new Error('--from FILE is required (a JSON array of { query, should_trigger })');
  let items;
  try { items = JSON.parse(fs.readFileSync(from, 'utf8')); } catch (e) { throw new Error(`cannot read ${from}: ${e.code || e.message}`); }
  const draft = importQueries(items, { capId, source: path.basename(from), n: intIn(opts.n, 'n', 12, 60, 24) });
  const outDir = outDirOf(opts, repo);
  const w = writeDraft(outDir, capId, draft);
  console.log(`${capId}: imported ${draft.queries.length} queries (${draft.queries.filter((q) => q.expect === 'load').length} load, ${draft.queries.filter((q) => q.expect === 'none').length} none) into ${w.file}; review it before use, nothing was written into the repository`);
}

// ---- trigger ----

const RUN_PASSTHROUGH = ['run-credit-limit', 'run-credit-limit-mode', 'auth-db', 'model', 'effort', 'kiro-bin', 'cache', 'cargo-target', 'cargo-online', 'isolate', 'agent-engine', 'aws-creds-file', 'aws-profile', 'opencode-bin', 'rg-bin', 'hide'];

// The options of a `run` that executes the trigger tasks of one capability on one arm, stopped at the first capability decision.
function liveRunOpts({ opts, harness, base, tasksDir, taskIds, reps, out, seed, repo, benchDir, extraTasks }) {
  const refName = base === 'main' ? 'origin/main' : base;
  const o = {
    _: [], suite: 'cap', arms: `${descriptorOf(harness).armPrefix}base=${refName}`, tasks: taskIds.join(','), replicates: String(reps), parallel: '1', out, seed: String(seed),
    'extra-tasks': [tasksDir, ...extraTasks].join(','), 'bench-dir': benchDir, 'repo-root': repo,
    'stop-on': opts['stop-on'] && opts['stop-on'] !== true ? opts['stop-on'] : 'first-load',
    'max-tool-calls': opts['max-tool-calls'] && opts['max-tool-calls'] !== true ? opts['max-tool-calls'] : '4',
    'censored-floor': opts['censored-floor'] && opts['censored-floor'] !== true ? opts['censored-floor'] : '0.5',
  };
  for (const k of RUN_PASSTHROUGH) if (opts[k] !== undefined) o[k] = opts[k];
  o[budgetFlagOf(harness)] = opts[budgetFlagOf(harness)];
  return o;
}

async function liveRun({ opts, cap, queries, reps, harness, base, outDir, repo, benchDir, extraTasks, seed, log, profile = null }) {
  const budgetFlag = budgetFlagOf(harness);
  // A profile means credits are tracked in the ledger without a cap; without one a live run still needs a guard.
  if (!profile && (opts[budgetFlag] === undefined || opts[budgetFlag] === true)) throw new Error(`--${budgetFlag} is required for live mode: every query is a real agent run`);
  const slug = cap.id.replace(':', '-');
  const tasksDir = path.join(outDir, 'trigger-tasks', slug);
  fs.rmSync(tasksDir, { recursive: true, force: true });
  const made = trig.materializeTasks({ cap, queries, dir: tasksDir });
  const runOut = path.join(outDir, 'runs', `${slug}-${harness}-live-${Date.now()}`);
  const runOpts = liveRunOpts({ opts, harness, base, tasksDir, taskIds: made.map((m) => m.taskId), reps, out: runOut, seed, repo, benchDir, extraTasks });
  log(`live: ${made.length} trigger task(s) x ${reps} rep(s) in ${tasksDir}; run output ${runOut}`);
  if (opts['dry-run']) {
    console.log(`node bench/runner/bench.js run ${Object.entries(runOpts).filter(([k]) => k !== '_').map(([k, v]) => `--${k} ${/^[\w@%+=:,./-]+$/.test(String(v)) ? v : `'${v}'`}`).join(' ')}`);
    return null;
  }
  await cmdRun(runOpts);
  const run = loadRun(runOut);
  return { runOut, results: run.runs.map((r) => r.result) };
}

function liveScore(results, cap) {
  const { rows, dropped } = trig.liveRows(results, cap);
  const credits = results.reduce((n, r) => n + (r.credits || 0), 0);
  return { rows, dropped, score: scoreTrigger(rows), credits, censored: results.filter((r) => r.creditsCensored).length, first: trig.firstDecisions(results.filter((r) => r.capInvocation)) };
}

/**
 * `cap trigger --mode runs`: the selection check of a skill, SOP or agent read from finished task runs (their result.json
 * loadCheck), not from trigger queries. Free: no model call, no run.
 */
function runsMode({ opts, cap, outDir, benchDir, extraTasks, base }) {
  const dirs = list(opts['from-runs']);
  if (!dirs.length) throw new Error('--mode runs needs --from-runs DIR[,DIR]: finished run directories whose results carry a loadCheck');
  const arm = opts['from-arm'] && opts['from-arm'] !== true ? opts['from-arm'] : null;
  const results = dirs.flatMap((d) => loadRun(path.resolve(d)).runs.map((r) => r.result)).filter((r) => !arm || r.armId === arm);
  const { rows, dropped } = trig.loadCheckRows(results, cap, loadTasks(benchDir, { extraDirs: extraTasks }));
  if (!rows.length) throw new Error(`no run in ${dirs.join(', ')} counts for ${cap.id}: a run needs a loadCheck (a konductor arm) and a task that lists ${cap.name} in loadCheck.mustLoad or mustNotLoad, or has it as a target (dropped: ${Object.entries(dropped).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'})`);
  const score = scoreTrigger(rows);
  const shares = trig.loadShares(rows);
  const harness = results.find((r) => r.harness)?.harness ?? DEFAULT_RUNTIME;
  const reps = Math.max(...score.queries.map((q) => q.reps));
  const pct = (a, b) => (b ? `${a} of ${b} (${Math.round((100 * a) / b)}%)` : 'n/a');
  const report = `${trig.renderTriggerReport({ cap, harness, mode: 'runs', split: 'task runs', reps, score, credits: 0 }).trimEnd()}\n\n## From the runs' load check\n\n- should-load runs that loaded ${cap.name}: ${pct(shares.loaded, shares.shouldRuns)}\n- of those, loaded before the first file write: ${pct(shares.beforeWrite, shares.loaded)}\n- false loads (runs of twins and controls that list it in mustNotLoad): ${pct(shares.falseLoads, shares.falseRuns)}\n- dropped runs: ${Object.entries(dropped).map(([k, n]) => `${k} ${n}`).join(', ')}\n`;
  fs.mkdirSync(outDir, { recursive: true });
  const name = `trigger-${cap.id.replace(':', '-')}-${harness}-runs`;
  fs.writeFileSync(path.join(outDir, `${name}.md`), report);
  fs.writeFileSync(path.join(outDir, `${name}.json`), `${JSON.stringify({ cap, harness, mode: 'runs', base, runs: dirs, score, shares, rows, dropped }, null, 2)}\n`);
  console.log(opts.json ? JSON.stringify({ score, shares, rows }, null, 2) : report);
  console.log(`wrote ${path.join(outDir, `${name}.md`)}`);
}

/**
 * The cross-check of a proxy trigger run: live results for a sample (`--crosscheck`) or for a finished live run (`--crosscheck-run`), compared
 * with the predictions of the proxy in `score`. Returns { cross, liveCredits }; cross is null when no live results were asked for.
 */
async function trigCrossCheck({ crossFraction, score, liveArgs }) {
  const { opts, cap, queries, seed, log } = liveArgs;
  let cross = null;
  let liveCredits = 0;
  let liveResults = null;
  if (opts['crosscheck-run'] && opts['crosscheck-run'] !== true) {
    liveResults = loadRun(path.resolve(opts['crosscheck-run'])).runs.map((r) => r.result);
  } else if (crossFraction > 0) {
    const sample = trig.crossCheckSample(queries, crossFraction, seed);
    log(`cross-check: ${sample.length} of ${queries.length} queries run live`);
    const live = await liveRun({ ...liveArgs, queries: sample });
    liveResults = live ? live.results : null;
  }
  if (liveResults) {
    const ls = liveScore(liveResults, cap);
    liveCredits = ls.credits;
    cross = crossCheck(trig.crossPairs(score, ls.score));
  }
  return { cross, liveCredits };
}

async function cmdTrigger(opts) {
  const { repo, benchDir, base, extraTasks } = common(opts);
  const capId = opts.cap && opts.cap !== true ? opts.cap : null;
  if (!capId) throw new Error('--cap is required (for example skill:backend-review)');
  const mode = opts.mode;
  if (mode !== 'proxy' && mode !== 'live' && mode !== 'runs') throw new Error('--mode takes proxy, live or runs');
  const harness = capHarness(opts.harness);
  const split = opts.split && opts.split !== true ? opts.split : 'all';
  const profile = optionalProfile(opts.profile);
  const reps = profile ? replicatesFor(profile, opts.reps) : intIn(opts.reps, 'reps', 1, 20, 3);
  const crossFraction = opts.crosscheck === undefined ? 0 : Number(opts.crosscheck);
  if (mode === 'live' && (crossFraction > 0 || opts['crosscheck-run'])) throw new Error('--crosscheck applies to proxy mode: it runs live on a sample and compares');
  if (mode === 'proxy') { const ok = proxySupported(capId, harness); if (!ok.ok) throw new Error(ok.reason); }
  const outDir = outDirOf(opts, repo);
  const log = logger('cap trigger');
  const b = resolveBase(base, repo);
  let cap;
  let entry = null;
  let surface = null;
  try {
    const scan = scanRepo(b.dir);
    const c = scan.get(capId);
    if (!c) throw new Error(`unknown capability ${capId} at ${b.label}`);
    if (c.kind === 'context') throw new Error(`${capId} cannot be triggered: context files are always loaded`);
    cap = { id: c.id, kind: c.kind, name: c.name };
    if (mode === 'runs') return runsMode({ opts, cap, outDir, benchDir, extraTasks, base });
    entry = loadRegistry(benchDir).entries.find((e) => e.data?.id === capId)?.data ?? null;
    const queries = opts.queries && opts.queries !== true ? trig.queriesFromDraft(path.resolve(opts.queries), capId) : trig.queriesFromRegistry(entry ?? { id: capId, trigger: { queries: [] } }, split);
    const fromRun = opts['from-run'] && opts['from-run'] !== true ? path.resolve(opts['from-run']) : null;
    const fromArm = opts['from-arm'] && opts['from-arm'] !== true ? opts['from-arm'] : null;
    const acting = opts['acting-agent'] && opts['acting-agent'] !== true ? opts['acting-agent'] : entry?.expect?.[ACTING_RUNTIME]?.actingAgents?.[0] ?? 'konductor';
    const seed = opts.seed === undefined ? seedOf(`${capId}:trigger`) : Number(opts.seed);
    const model = opts.model && opts.model !== true ? opts.model : DEFAULT_MODEL;
    const splitLabel = opts.queries ? 'draft (no splits)' : split;
    const write = (name, report, json) => {
      fs.writeFileSync(path.join(outDir, `${name}.md`), report);
      fs.writeFileSync(path.join(outDir, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
      return path.join(outDir, `${name}.md`);
    };
    const nameOf = `trigger-${capId.replace(':', '-')}-${harness}-${mode}`;

    if (mode === 'live') {
      const live = await liveRun({ opts, cap, queries, reps, harness, base, outDir, repo, benchDir, extraTasks, seed, log, profile });
      if (!live) return;
      const s = liveScore(live.results, cap);
      const report = trig.renderTriggerReport({ cap, harness, mode, split: splitLabel, reps, score: s.score, credits: s.credits, censored: s.censored, firstDecisions: s.first, model: live.results[0]?.model ?? null });
      const file = write(nameOf, report, { cap, harness, mode, split: splitLabel, reps, base, score: s.score, rows: s.rows, dropped: s.dropped, credits: s.credits, censored: s.censored, firstDecisions: s.first, runDir: live.runOut });
      console.log(opts.json ? JSON.stringify({ score: s.score, rows: s.rows }, null, 2) : report);
      console.log(`wrote ${file}`);
      return;
    }

    surface = capRuntime(harness).capabilities.surface === 'skill-index'
      ? opencodeSurface({ baseDir: b.dir, fromRun, armName: fromArm })
      : kiroSurface({ baseDir: b.dir, actingAgent: acting, fromRun, armName: fromArm });
    if (surface.missing?.length) log(`warning: the filter lists ${surface.missing.length} name(s) with no file in the tree: ${surface.missing.join(', ')}`);
    if (opts['dry-run']) {
      // kiro-cli asks twice per query and repeat (search words, then the pick); opencode once, with the index in the prompt.
      const calls = queries.length * reps * capRuntime(harness).capabilities.proxyCallsPerQuery;
      const cross = crossFraction > 0 ? ' The --crosscheck sample would also run live.' : '';
      console.log(pinLine(opts));
      console.log(`dry run: proxy mode would make up to ${calls} model call(s) (${queries.length} queries x ${reps} rep(s)), about ${(calls * PROXY_CREDITS_PER_CALL).toFixed(1)} credits at about ${PROXY_CREDITS_PER_CALL} per call.${cross} No model call was made.`);
      return;
    }
    const { caller, cleanup } = makeCapCaller(opts, { rawDir: path.join(outDir, 'model-raw'), log });
    let proxy;
    try {
      proxy = await runProxy({
        harness, capName: cap.name, queries, reps, surface, caller, model, log,
        concurrency: intIn(opts.concurrency, 'concurrency', 1, 8, 3), budgetCredits: opts['budget-credits'] === undefined ? null : Number(opts['budget-credits']),
      });
    } finally { cleanup(); }
    const score = scoreTrigger(proxy.rows);
    const summary = summarizeProxy(proxy.rows);

    const { cross, liveCredits } = await trigCrossCheck({ crossFraction, score, liveArgs: { opts, cap, queries, reps, harness, base, outDir, repo, benchDir, extraTasks, seed, log, profile } });
    const report = trig.renderTriggerReport({
      cap, harness, mode, split: splitLabel, reps, score, proxy: summary, credits: proxy.spent, calls: proxy.calls.length, label: cross ? cross.label : null, model, surface: surface.source,
      crossCheck: cross, skipped: proxy.skipped.length,
    });
    const perCall = proxy.calls.length ? proxy.spent / proxy.calls.length : 0;
    const file = write(nameOf, report, { cap, harness, mode, split: splitLabel, reps, base, model, surface: { source: surface.source, actingAgent: surface.actingAgent ?? null, filter: surface.skillFilter ?? null }, score, summary, rows: proxy.rows, skipped: proxy.skipped, credits: proxy.spent, liveCredits, calls: proxy.calls.length, creditsPerCall: perCall, crossCheck: cross });
    console.log(opts.json ? JSON.stringify({ score, summary, crossCheck: cross }, null, 2) : report);
    console.log(`wrote ${file} (${perCall.toFixed(3)} credits per model call)`);
  } finally { b.cleanup(); }
}

// ---- prune-report ----

function cmdPruneReport(opts) {
  const { repo, benchDir } = common(opts);
  if (!opts.base || opts.base === true) throw new Error('prune-report needs --base REF, so reachability and usage refer to a known tree');
  const harness = capHarness(opts.harness, { both: true });
  const minRaw = opts['min-exposure'] === undefined ? String(DEFAULT_MIN_EXPOSURE) : String(opts['min-exposure']);
  if (!/^\d+$/.test(minRaw) || Number(minRaw) < MIN_EXPOSURE_FLOOR) throw new Error(`--min-exposure takes a whole number of at least ${MIN_EXPOSURE_FLOOR}: a load rate from fewer runs says nothing`);
  if (Number(minRaw) < DEFAULT_MIN_EXPOSURE) console.error(`note: --min-exposure ${minRaw} is under the default of ${DEFAULT_MIN_EXPOSURE}; confidence is never high below ${HIGH_MIN_EXPOSED} exposed runs`);
  const runDirs = list(opts.runs).map((d) => path.resolve(d));
  for (const d of runDirs) if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw new Error(`run directory not found: ${d}`);
  if (opts['runs-glob'] !== undefined) {
    if (opts['runs-glob'] === true || !opts['runs-glob']) throw new Error('--runs-glob needs a pattern');
    const found = expandGlob(opts['runs-glob']);
    if (!found.length) throw new Error(`--runs-glob ${opts['runs-glob']} matched no directory (quote the pattern so the shell does not expand it)`);
    runDirs.push(...found);
  }
  const evidence = opts.evidence === undefined ? null : loadEvidence(opts.evidence === true ? '' : path.resolve(opts.evidence));
  const report = buildPruneReport({ repo, base: String(opts.base), harness, benchDir, runDirs: [...new Set(runDirs)], evidence, minExposure: Number(minRaw) });
  const outDir = pathOpt(opts.out) ?? path.join(os.tmpdir(), 'konductor-bench', 'cap', new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'));
  const outReal = checkScratch(outDir, repo, '--out');
  const detail = detailOf(opts.detail);
  const format = formatOf(opts.format);
  const doc = buildPruneDocument(report, { detail });
  const written = writeOutputs({ dir: outReal, name: 'prune-report', blocks: doc.blocks, charts: doc.charts, title: doc.title, format, json: { ...report, detail, decisionCards: doc.cards ?? buildSkillCards(report), scorecard: { rating: doc.rating, criteria: doc.criteria } } });
  if (format === 'html') fs.writeFileSync(path.join(outReal, 'prune-report.md'), renderPrune(report));
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    console.error(`wrote ${path.join(outReal, 'prune-report.md')} and prune-report.json`);
  } else {
    process.stdout.write(renderPrune(report, { compact: true }));
    console.log(`\n${written.filter((w) => !w.endsWith('.svg')).map((w) => `wrote ${w}`).join('\n')}`);
  }
}

// ---- scenarios ----

/**
 * The --budget-credits cap of a paid `cap scenarios` run. `maxCalls` is the most calls the run can make; each is
 * counted at WORST_PER_CALL (the owner's rule), so the run is refused before its first call when that could pass the cap.
 */
function budgetOf(v, maxCalls) {
  if (v === undefined || v === true) throw new Error('--budget-credits is required unless --dry-run: every call is a paid model call');
  const cap = Number(v);
  if (!Number.isFinite(cap) || cap <= 0) throw new Error(`--budget-credits must be a positive number, got ${v}`);
  const worst = maxCalls * WORST_PER_CALL;
  if (worst > cap) throw new Error(`up to ${maxCalls} call(s) counted at ${WORST_PER_CALL} credits each, ${worst} credits, is over --budget-credits ${cap}; raise the cap or pass fewer --cap ids`);
  return cap;
}

async function cmdScenarios(opts) {
  const { repo, base } = common(opts);
  const ids = list(opts.cap);
  if (!ids.length) throw new Error('--cap is required (for example skill:backend-review, comma separated)');
  const mode = opts.mode === undefined ? 'lift' : String(opts.mode);
  if (!['lift', 'trigger'].includes(mode)) throw new Error('--mode takes lift (tasks where the skill should help, the default) or trigger (tasks that should load it and near misses that should not)');
  const trigger = mode === 'trigger';
  const n = trigger ? checkTriggerCount(opts.n) : checkCount(opts.n);
  const seedFile = opts['seed-queries'] && opts['seed-queries'] !== true ? path.resolve(String(opts['seed-queries'])) : null;
  if (opts['seed-queries'] !== undefined && !seedFile) throw new Error('--seed-queries takes a file');
  if (seedFile && !trigger) throw new Error('--seed-queries applies to --mode trigger only');
  if (seedFile && ids.length > 1) throw new Error('--seed-queries holds the queries of one skill; pass one --cap with it');
  let seedData = null;
  if (seedFile) { try { seedData = JSON.parse(fs.readFileSync(seedFile, 'utf8')); } catch (e) { throw new Error(`cannot read the seed file ${seedFile}: ${e.code || e.message}`); } }
  const seeds = seedData ? parseSeed(seedData, { capId: ids[0] }) : [];
  const dryRun = Boolean(opts['dry-run']);
  // Up to two calls per skill (judgeOnce retries once), each counted at 15 credits under the owner's spend rule.
  const budget = dryRun ? null : budgetOf(opts['budget-credits'], ids.length * 2);
  const model = opts.model && opts.model !== true ? opts.model : DEFAULT_MODEL;
  const outDir = outDirOf(opts, repo);
  const b = resolveBase(base, repo);
  const log = logger('cap scenarios');
  let failed = 0;
  let credits = 0;
  let calls = 0;
  let counted = 0;
  try {
    const scan = scanRepo(b.dir);
    for (const id of ids) {
      if (!scan.has(id)) throw new Error(`unknown capability ${id} at ${b.label}`);
      if (!id.startsWith('skill:')) throw new Error(`${id} is not a skill: scenarios are drafted for skills only`);
    }
    // A dry run needs no login and builds no model caller at all.
    const made = dryRun ? { caller: async () => { throw new Error('a dry run never calls a model'); }, cleanup: () => {} } : makeCapCaller(opts, { rawDir: path.join(outDir, 'model-raw'), log });
    try {
      for (const id of ids) {
        if (budget !== null && counted + 2 * WORST_PER_CALL > budget) { failed++; console.log(`${id}: SKIPPED, ${counted} credits counted so far plus up to 2 more calls would pass --budget-credits ${budget}`); continue; }
        const r = trigger
          ? await generateTriggerScenarios({ capId: id, scan, caller: made.caller, model, n, outDir, seeds, seedFile, dryRun })
          : await generateScenarios({ capId: id, scan, caller: made.caller, model, n, outDir, dryRun });
        credits += r.credits;
        calls += r.calls;
        counted += Math.max(r.calls * WORST_PER_CALL, r.credits);
        if (r.dryRun) console.log(`${id}: wrote the prompt to ${r.file}`);
        else if (r.ok && trigger) console.log(`${id}: wrote ${r.file} and ${path.basename(r.mdFile)} (${r.draft.scenarios.filter((x) => x.expect === 'trigger').length} should-trigger and ${r.draft.scenarios.filter((x) => x.expect === 'near-miss').length} near-miss tasks, attempts ${r.calls}, ${r.credits.toFixed(3)} credits)`);
        else if (r.ok) console.log(`${id}: wrote ${r.file} and ${path.basename(r.mdFile)} (${r.draft.scenarios.length} scenarios, attempts ${r.calls}, ${r.credits.toFixed(3)} credits)`);
        else { failed++; console.log(`${id}: FAILED ${r.error} (attempts ${r.calls}, ${r.credits.toFixed(3)} credits); nothing written`); }
      }
    } finally { made.cleanup(); }
  } finally { b.cleanup(); }
  if (dryRun) console.log(pinLine(opts));
  if (dryRun) console.log(`dry run: no model call was made and no credits were spent; ${ids.length} call(s) would be made for ${trigger ? `${n} should-trigger and ${n} near-miss tasks` : `${n} scenarios`} per skill. Prompts are in ${path.join(outDir, 'scenarios')}`);
  else console.log(`model ${model}; ${calls} call(s), ${credits.toFixed(3)} credits in total; review files are in ${path.join(outDir, 'scenarios')}; nothing was written into the repository`);
  process.exitCode = failed ? 1 : 0;
}

// ---- forced-prefix ----

/** Writes the forced-load instruction for one skill, SOP or agent and one harness, for a hand-built `run --arm-prefix`. Free. */
function cmdForcedPrefix(opts) {
  const { repo, base } = common(opts);
  const ids = list(opts.cap);
  if (ids.length !== 1) throw new Error('--cap takes one unit (for example skill:backend-review, sop:k-plan or agent:k-architect)');
  const capId = ids[0];
  const kind = capId.slice(0, capId.indexOf(':'));
  if (!FORCED_KINDS.includes(kind)) throw new Error(`${capId} is not a skill, SOP or agent: only those can be forced`);
  const harness = opts.harness === undefined ? DEFAULT_RUNTIME : String(opts.harness);
  if (!HARNESSES.includes(harness)) throw new Error(`--harness takes ${HARNESSES.join(' or ')}`);
  const b = resolveBase(base, repo);
  try { if (!scanRepo(b.dir).has(capId)) throw new Error(`unknown capability ${capId} at ${b.label}`); } finally { b.cleanup(); }
  const name = capId.slice(kind.length + 1);
  const text = `${forcedPrefix({ name, harness, kind })}\n`;
  const outDir = outDirOf(opts, repo);
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, kind === 'skill' ? `forced-prefix-${name}-${harness}.txt` : `forced-prefix-${kind}-${name}-${harness}.txt`);
  fs.writeFileSync(file, text);
  const arm = `${descriptorOf(harness).armPrefix}frc`;
  console.log([
    `wrote ${file} (sha256 ${prefixHash(text)})`,
    `Use it on a forced arm and on its A/A repeat, in a run of their own: --arms ${arm}=REF,${arm}-b=REF,... --arm-prefix ${arm}=${file},${arm}-b=${file}`,
    'Read the result apart from the organic arms. The prefix hash is part of an arm\'s A/A identity, so only arms with the same prefix pair as repeats.',
  ].join('\n'));
}

// ---- controls ----

function printControlCheck(r) {
  const row = (name, c) => `${name.padEnd(14)} ${c.status.padEnd(12)} ${c.delta === null ? 'n/a' : `${c.delta >= 0 ? '+' : ''}${c.delta.toFixed(1)} points`}  n ${c.nHead} vs ${c.nBase}  ${c.reason ?? ''}`;
  console.log(`${row('keep control', r.keep)}\n${row('prune control', r.prune)}\nnoise band ${r.band.toFixed(1)} points${r.aaGiven ? ` (A/A spread ${r.aaSpread.toFixed(1)})` : ' (no A/A arm given, so the minimum band)'}\n${r.summary}`);
}

function cmdControls(opts) {
  const { repo, benchDir, base, extraTasks } = common(opts);
  if (opts.check !== undefined) {
    if (opts.check === true) throw new Error('--check takes the run directory');
    const need = (name) => { if (!opts[name] || opts[name] === true) throw new Error(`--${name} is required with --check`); return String(opts[name]); };
    const arms = { base: need('base-arm'), keep: need('keep'), prune: need('prune'), aa: opts.aa && opts.aa !== true ? String(opts.aa) : null };
    const runDir = path.resolve(String(opts.check));
    const run = loadRun(runDir);
    const tasks = loadTasks(benchDir, { extraDirs: extraTasks });
    for (const t of ['control-keep', 'control-prune']) if (!tasks.has(t)) throw new Error(`task ${t} is not loaded: pass --extra-tasks with the controls/tasks directory that cap controls wrote`);
    const present = new Set(run.runs.map((r) => r.armId));
    for (const a of [arms.base, arms.keep, arms.prune, ...(arms.aa ? [arms.aa] : [])]) if (!present.has(a)) throw new Error(`arm "${a}" has no runs in ${runDir} (arms present: ${[...present].join(', ')})`);
    const { rows } = analyze({ run, tasks, baseline: arms.base });
    const result = evaluateControls({ rows, ...arms });
    fs.writeFileSync(path.join(runDir, 'controls-check.json'), `${JSON.stringify({ schemaVersion: 1, checkedAt: new Date().toISOString(), arms, ...result }, null, 2)}\n`);
    if (opts.json) console.log(JSON.stringify(result, null, 2)); else printControlCheck(result);
    console.log(`wrote ${path.join(runDir, 'controls-check.json')}`);
    process.exitCode = result.trusted ? 0 : 1;
    return;
  }
  if (!opts.out || opts.out === true) throw new Error('--out DIR is required (where the control skills and tasks are written), or --check RUN to judge a finished controls run');
  const outDir = outDirOf(opts, repo);
  const reps = intIn(opts.reps, 'reps', 3, 20, 5);
  const scratch = pathOpt(opts.scratch) ?? path.join(outDir, 'scratch');
  checkScratch(scratch, repo);
  const writes = writeControls({ outDir });
  const plan = controlPlan({ repo, base, writes, scratch, replicates: reps, agentEngine: engineOf(opts) });
  if (opts.json) { console.log(JSON.stringify({ writes, ...plan }, null, 2)); return; }
  console.log([
    `Wrote the known-answer controls to ${writes.root}: a skill holding a codename nobody can guess (keep) and a skill about sourdough starters (prune), with one task for each.`,
    'Nothing was written into the repository and no credits were spent. Run the steps below yourself.',
    '', `1. Build the two variants (free). Each adds one control skill to the konductor agent of ${base}:`, `   ${plan.commands.variantKeep}`, `   ${plan.commands.variantPrune}`,
    '', `2. Run (${plan.runs} runs: 2 tasks x ${plan.arms.length} arms x ${reps} replicates; the tasks write one small file each, so expect a few credits per run, not measured):`, `   ${plan.commands.run}`,
    '', '3. Check the controls (free). Exit 0 when the planted lift is found and the decoy shows no effect:', `   ${plan.commands.check}`,
    '', 'Read skill verdicts from a study only if its controls pass. The check writes controls-check.json beside the run; the platform verdict report shows it.',
  ].join('\n'));
}

// ---- review ----

function posNum(opts, name, { int = false } = {}) {
  if (opts[name] === undefined) return undefined;
  const n = Number(opts[name]);
  if (!Number.isFinite(n) || n <= 0 || (int && !Number.isInteger(n))) throw new Error(`--${name} must be a positive ${int ? 'integer' : 'number'}`);
  return n;
}

function cmdReview(opts) {
  const { benchDir, extraTasks } = common(opts);
  const runDir = pathOpt(opts.run);
  if (!runDir) throw new Error('--run DIR is required (a results directory, for example a study wave)');
  let seed;
  if (opts.seed !== undefined) {
    seed = Number(opts.seed);
    if (!Number.isInteger(seed)) throw new Error('--seed must be an integer');
  }
  const r = writeReview({
    runDir, benchDir, extraTasks, n: posNum(opts, 'n', { int: true }), seed, sampleOnly: Boolean(opts['sample-only']),
    limits: { maxFileChars: posNum(opts, 'max-file-chars', { int: true }) ?? DEFAULTS.limits.maxFileChars, maxBundleChars: posNum(opts, 'max-bundle-chars', { int: true }) ?? DEFAULTS.limits.maxBundleChars },
    explicitLimits: { maxFileChars: opts['max-file-chars'] !== undefined, maxBundleChars: opts['max-bundle-chars'] !== undefined },
    redactions: loadRedactions(opts['redact-file'] && opts['redact-file'] !== true ? opts['redact-file'] : null),
    outDir: pathOpt(opts.out), keyOutDir: pathOpt(opts['key-out']), force: Boolean(opts.force),
  });
  console.log([
    `wrote ${r.pagePath} (${r.groups} task(s), ${r.outputs} output(s) to rate; n ${r.params.n}, seed ${r.params.seed} from ${r.params.from}; viewer ${r.viewerId})`,
    `and ${r.keyPath}, in its own directory because it names the arm behind each letter: give the rater ${r.dir} only.`,
    'Open the page in a browser (it loads nothing and needs no server), rate, choose Download ratings, then run:',
    `  node bench/runner/bench.js cap review-import --ratings FILE --key ${r.keyPath}`,
  ].join('\n'));
}

function cmdReviewImport(opts) {
  const ratingsFile = pathOpt(opts.ratings);
  if (!ratingsFile) throw new Error('--ratings FILE is required (the JSON file the review page downloaded)');
  if (!pathOpt(opts.key)) throw new Error('--key FILE is required: the review-key.json that cap review wrote to its own directory (review-key/ by default); it is never looked for next to the page');
  const t = DEFAULTS.thresholds;
  const r = importRatings({
    ratingsFile, keyFile: pathOpt(opts.key), run: pathOpt(opts.run), rater: opts.rater && opts.rater !== true ? String(opts.rater) : undefined, outDir: pathOpt(opts.out), save: pathOpt(opts.save), force: Boolean(opts.force),
    thresholds: { kappaMin: posNum(opts, 'kappa-min') ?? t.kappaMin, agreementMin: posNum(opts, 'agreement-min') ?? t.agreementMin, spearmanMin: posNum(opts, 'spearman-min') ?? t.spearmanMin },
  });
  if (opts.json) { console.log(JSON.stringify(r.res, null, 2)); return; }
  const q = r.quotes;
  console.log([
    formatCalibration(r.res), '',
    `Evidence quotes: ${q.checked ? `${q.found} of ${q.checked} found in the output${q.notFound.length ? `; not found: ${q.notFound.join(', ')}` : ''}` : 'none given'}`,
    `Per rater (lowest judge kappa each, bar ${r.res.raterKappa.kappaMin}): ${formatRaterKappas(r.res.raterKappa.raters, r.res.raterKappa.kappaMin).replace(/\*\*/g, '')}`,
    `rater "${r.raterId}" kept in ${r.raterFile}; raters on file: ${r.raters.join(', ')} (the table pools them; each rater's own figures are in raters/<id>/result.json and under byRater)`,
    `wrote ${r.sheetPath} and ${r.sheetKeyPath} (calibrate score reads these) and ${r.savePath} (the report reads this)`,
    ...(r.backupPath ? [`the previous pooled result was kept as ${r.backupPath}`] : []),
  ].join('\n'));
}

/** Subcommand name to handler; the one list `cap` accepts. `checkArgs` keeps its own copy, which a cli-args test pins to this one. */
const SUB_DISPATCH = {
  list: cmdList, audit: cmdAudit, variant: cmdVariant, plan: cmdPlan, draft: cmdDraft, import: cmdImport,
  trigger: cmdTrigger, 'prune-report': cmdPruneReport, scenarios: cmdScenarios, controls: cmdControls,
  'skill-plan': cmdSkillPlan, 'skill-study': cmdSkillStudy, decide: cmdDecide, review: cmdReview,
  'review-import': cmdReviewImport, criteria: cmdCriteria, 'forced-prefix': cmdForcedPrefix, 'keep-prune': cmdKeepPrune,
  select: cmdSelect, units: cmdUnits, 'unit-stage': cmdUnitStage, 'unit-author': cmdUnitAuthor, 'skill-author': cmdSkillAuthor,
  'baseline-sign': cmdBaselineSign, 'baseline-freeze': cmdBaselineFreeze, 'baseline-status': cmdBaselineStatus,
  delegation: cmdDelegation, 'unit-baselines': cmdUnitBaselines, 'nudge-preview': cmdNudgePreview, 'nudge-check': cmdNudgeCheck,
};
const SUBCOMMANDS = Object.keys(SUB_DISPATCH);

function cmdCap(opts) {
  const sub = opts._[0];
  if (!SUBCOMMANDS.includes(sub)) { console.error(`bench: cap takes ${SUBCOMMANDS.join(', ')}`); process.exitCode = 2; return; }
  const run = () => SUB_DISPATCH[sub](opts);
  const fail = (e) => {
    console.error(`cap ${sub}: ${e.message}`);
    // 3: a paid reply that could not be read, so the step is asked again on a rerun. 2 also means "a task was
    // dropped" (unitauthor.js), so an unreadable reply must not share it (D1).
    process.exitCode = { InstallsChanged: 1, ReplyUnreadable: 3 }[e.constructor.name] ?? 2;
  };
  try {
    const out = run();
    if (out && typeof out.then === 'function') return out.catch(fail);
  } catch (e) { fail(e); }
  return undefined;
}

module.exports = { cmdCap, SUBCOMMANDS, SUB_DISPATCH };
