// SPDX-License-Identifier: Apache-2.0
'use strict';

// `cap plan`: prints the commands to measure one capability and an estimate from the observed credit table. Runs nothing.

const os = require('node:os');
const path = require('node:path');
const { OBSERVED, HEADROOM, quote, stamp, seedOf } = require('../runner/lib/pr-plan.js');
const { SUITE_NAMES, loadTasks, realDir } = require('../runner/lib/tasks.js');
const { resolveBase } = require('./source.js');
const { scanRepo, loadAgentSpecs } = require('./scan.js');
const { loadRegistry } = require('./registry.js');
const { variantPaths, reachWarning } = require('./variant.js');
const { scoringOf } = require('./captasks.js');
const { split } = require('./reach.js');
const { replicatesFor } = require('../runner/lib/profiles.js');
const { ACTING_RUNTIME } = require('./runtimes.js');

const MODES = ['lift', 'trigger', 'improve'];

/**
 * The per-command budget: the largest of 1.5x the estimate, the estimate plus the largest single run seen so far, and
 * the estimate with two cells at that size. The headroom rule refuses a launch when credits charged plus the largest
 * run so far would pass the budget, so one expensive run early in a command would otherwise skip the last cell.
 */
function budgetFor({ total, cells, tail }) {
  const each = total / Math.max(1, cells);
  const terms = [total * HEADROOM, total + tail, total - 2 * each + 2 * tail];
  const budget = Math.ceil(Math.max(...terms));
  const why = `Budget ${budget}: the largest of ${HEADROOM}x the estimate (${terms[0].toFixed(1)}), the estimate plus the largest observed single run ${tail.toFixed(2)} (${terms[1].toFixed(1)}), and the estimate with one cell at that size ahead of the last (${terms[2].toFixed(1)}), so the headroom rule (charged plus the largest run so far must fit) does not skip a cell.`;
  return { budget, why, terms };
}
const OBSERVED_SUITES = ['lite', 'real', 'hard'];
const CEILING = 0.8;
const DEFAULT_ACTING = ['konductor'];

const bench = 'node bench/runner/bench.js';

// The first observed suite a task belongs to; the observed table has credits per suite, not per task.
function observedSuiteOf(task) {
  return OBSERVED_SUITES.find((s) => task.tiers.includes(s)) ?? null;
}

// Prefer the suite whose judges and defaults fit the tasks: one tier they all share, in a fixed order.
function suiteFor(tasks) {
  const order = ['lite', 'hard', 'real', 'autonomy', 'full', 'pilot'];
  const shared = order.filter((s) => SUITE_NAMES.includes(s) && tasks.every((t) => t.tiers.includes(s)));
  return shared[0] ?? tasks[0].tiers.find((s) => SUITE_NAMES.includes(s));
}

function estimate({ tasks, arms, reps }) {
  const missing = [];
  const perArm = [];
  for (const a of arms) {
    let credits = 0;
    let lowerBound = false;
    for (const t of tasks) {
      const suite = observedSuiteOf(t);
      const obs = suite ? OBSERVED.suites[suite] : null;
      const per = obs?.credits[a.key];
      if (per === undefined) { missing.push(`${a.key} in ${suite ? `the ${suite} suite` : `no observed suite (task ${t.id})`}`); continue; }
      credits += per / obs.tasks;
      lowerBound ||= obs.lowerBound.includes(a.key);
    }
    perArm.push({ arm: a.name, basis: a.basis, credits, lowerBound });
  }
  if (missing.length) return { missing, reason: `no observed credits for ${[...new Set(missing)].join(', ')}` };
  return { total: perArm.reduce((n, a) => n + a.credits, 0) * reps, lowerBound: perArm.some((a) => a.lowerBound), lines: perArm, reps };
}

/** Reads what a plan needs from the base tree `b`: the registry entry of `cap`, the tasks, the agent specs and the acting agents. Cleans the tree up; throws when `cap` is not at the base. */
function readCapBase({ b, cap, benchDir, extraTasks, actingAgents }) {
  let reg;
  let acting;
  let specs;
  let tasks;
  try {
    const scan = scanRepo(b.dir);
    if (!scan.has(cap)) throw new Error(`${cap} does not exist at the base ref ${b.label}`);
    specs = loadAgentSpecs(b.dir);
    reg = loadRegistry(benchDir).entries.find((e) => e.data?.id === cap)?.data ?? null;
    tasks = loadTasks(benchDir, { extraDirs: extraTasks });
    acting = actingAgents && actingAgents.length ? actingAgents : reg?.expect?.[ACTING_RUNTIME]?.actingAgents?.length ? reg.expect[ACTING_RUNTIME].actingAgents : DEFAULT_ACTING;
  } finally { b.cleanup(); }
  return { reg, acting, specs, tasks };
}

/** Pushes a warning for each task scored by a judged rubric or without recorded headroom or at the ceiling; throws for a regex-only task unless `allowRegex`. */
function taskWarnings({ picked, reg, allowRegex, warnings }) {
  for (const t of picked) {
    if (scoringOf(t) === 'regex-only') {
      if (!allowRegex) throw new Error(`task ${t.id} is scored by checks alone (no hidden tests, no rubric). Regex-only tasks are not accepted for lift (design D5b); pass --allow-regex to override`);
      warnings.push(`task ${t.id} is regex-only (--allow-regex); read its lift with caution and run recheck first`);
    } else if (scoringOf(t) === 'rubric') warnings.push(`task ${t.id} is scored by a judged rubric: run the judge step before reading lift`);
    const h = reg?.tasks.headroom?.[t.id];
    if (!h) warnings.push(`no recorded headroom for ${t.id}: run a calibration pass (the without arm, 3 reps) first, or lift may sit at the ceiling`);
    else if (h.vanillaPass > CEILING) warnings.push(`${t.id} is at the ceiling (vanilla pass ${h.vanillaPass} > ${CEILING}): exclude it from lift, use it for non-inferiority only`);
  }
}

/**
 * The plan as data plus printable text. Throws (the CLI exits 2) for: an unknown capability, mode or task; no tasks;
 * a lift task scored by checks alone (unless allowRegex); a capability the acting agent cannot reach (unless force);
 * and a missing observed figure when the caller gave no budget.
 */
function planCap({
  mode, cap, base = 'v1.2.0', reps, tasks: taskIds = [], budgetCredits = null, repoRoot, benchDir, extraTasks = [], vanilla = false,
  allowRegex = false, force = false, candidate = null, actingAgents = null, agentEngine = 'v2', scratch, seed, now = new Date(), tmpRoot = os.tmpdir(), profile = null,
}) {
  if (!MODES.includes(mode)) throw new Error('--mode takes lift, trigger or improve');
  if (!cap) throw new Error('--cap is required (for example skill:backend-review)');
  if (mode === 'improve' && !candidate) throw new Error('improve needs --candidate FILE (the edited capability text to measure against the current one)');
  const replicates = profile ? replicatesFor(profile, reps) : reps === undefined ? 3 : Number(reps);
  if (!Number.isInteger(replicates) || replicates < 1) throw new Error('--reps must be an integer >= 1');

  const b = resolveBase(base, repoRoot);
  const { reg, acting, specs, tasks } = readCapBase({ b, cap, benchDir, extraTasks, actingAgents });
  if (b.kind !== 'git') throw new Error('cap plan needs a git ref as --base (variants are built from git archive)');

  const ids = taskIds.length ? taskIds : mode === 'trigger' ? reg?.tasks.trigger ?? [] : reg?.tasks.lift ?? [];
  if (!ids.length) throw new Error(`no tasks for ${cap}: link them in the registry (tasks.${mode === 'trigger' ? 'trigger' : 'lift'}) or pass --tasks id,id`);
  const picked = ids.map((id) => { const t = tasks.get(id); if (!t) throw new Error(`unknown task "${id}"`); return t; });

  const warnings = [];
  if (mode === 'lift' && reg?.class === 'preference') {
    const msg = `${cap} is a preference capability, tested for fidelity, not lift (trigger tests and conformance checks apply)`;
    if (!force) throw new Error(`${msg}. Pass --force to plan its lift anyway`);
    warnings.push(`${msg} (--force)`);
  }
  if (mode !== 'trigger') taskWarnings({ picked, reg, allowRegex, warnings });

  const refName = base === 'main' ? 'origin/main' : b.ref;
  const variantOps = mode === 'improve'
    ? { replace: [`${cap}=${path.resolve(candidate)}`] }
    : mode === 'lift' ? { drop: [cap] } : null;
  if (variantOps) {
    const ops = variantOps.drop ? [{ op: 'drop', id: cap }] : [{ op: 'replace', id: cap }];
    const w = reachWarning({ ops, specs, actingAgents: acting });
    if (w) {
      if (!force) throw new Error(`${w}. Pass --force to plan it anyway`);
      warnings.push(`${w} (--force)`);
    }
  }

  const scratchDir = scratch ?? path.join(tmpRoot, 'konductor-bench');
  const vp = variantOps ? variantPaths({ repo: repoRoot, base, ...variantOps, scratch: scratchDir, agentEngine }) : null;

  const arms = [
    ...(vanilla ? [{ name: 'vanilla', spec: 'vanilla', key: 'vanilla', basis: 'observed' }] : []),
    { name: 'base', spec: `base=${refName}`, key: base, basis: 'observed' },
    ...(variantOps ? [{ name: 'base-b', spec: `base-b=${refName}`, key: base, basis: 'A/A sentinel, same ref' }, { name: vp.armName, spec: vp.armSpec, key: base, basis: `assumed like ${base}` }] : []),
  ];
  const est = estimate({ tasks: picked, arms, reps: replicates });
  if (est.missing && budgetCredits === null && !profile) {
    throw new Error(`${est.reason}. The runs are not guessed at: pass --budget-credits X to set your own cap`);
  }
  const estimateOut = est.missing ? null : est;
  const sizing = estimateOut ? budgetFor({ total: estimateOut.total, cells: arms.length * picked.length * replicates, tail: OBSERVED.tail.credits }) : null;
  // With a profile there is no default cap: credits are tracked in the ledger and only an explicit --budget-credits guards them.
  const budget = budgetCredits !== null ? Number(budgetCredits) : profile ? null : sizing.budget;
  if (sizing && budget !== null && budgetCredits !== null && budget < sizing.budget) {
    warnings.push(`--budget-credits ${budget} is below the ${sizing.budget} credits this plan needs; the headroom rule may skip cells once a run costs more than its estimate`);
  }

  const suite = suiteFor(picked);
  const stampName = `cap-${mode}-${split(cap)[1]}-${stamp(now)}`;
  const out = path.join(tmpRoot, 'konductor-bench', 'runs', stampName);
  const seedValue = seed === undefined ? seedOf(`${cap}:${mode}`) : Number(seed);
  const extraFlag = extraTasks.length ? ` --extra-tasks ${quote(extraTasks.map(realDir).join(','))}` : '';
  const benchFlag = ` --bench-dir ${quote(path.resolve(benchDir))}`;
  const repoFlag = ` --repo-root ${quote(path.resolve(repoRoot))}`;
  const engineFlag = agentEngine === 'v2' ? '' : ` --agent-engine ${agentEngine}`;
  const commands = {};
  if (vp) {
    const opFlags = variantOps.drop ? `--drop ${cap}` : `--replace ${cap}=${quote(path.resolve(candidate))}`;
    commands.variant = `${bench} cap variant --base ${base} ${opFlags} --scratch ${quote(scratchDir)}${engineFlag}${repoFlag}${benchFlag}`;
  }
  const studyProfile = profile && mode !== 'trigger' ? ` --profile ${profile.name}` : '';
  const budgetFlag = budget === null ? '' : ` --budget-credits ${budget}`;
  commands.run = `${bench} run --suite ${suite} --arms '${arms.map((a) => a.spec).join(',')}' --tasks ${picked.map((t) => t.id).join(',')} --replicates ${replicates} --parallel 1 --seed ${seedValue}${budgetFlag}${engineFlag}${studyProfile} --out ${quote(out)}${repoFlag}${benchFlag}${extraFlag}`;
  if (mode === 'trigger') {
    commands.skills = `${bench} skills --run ${quote(out)}${benchFlag}${repoFlag}`;
  } else {
    commands.contrast = `${bench} contrast --run ${quote(out)} --base base --head ${[vp.armName, 'base-b'].join(',')} --by task${benchFlag}${extraFlag}`;
    commands.judge = `${bench} judge --run ${quote(out)} --baseline base${studyProfile}${benchFlag}${extraFlag}`;
    commands.report = `${bench} report --run ${quote(out)} --baseline base${studyProfile}${benchFlag}${extraFlag}`;
  }

  const isSkill = split(cap)[0] === 'skill';
  if (profile && mode !== 'trigger' && isSkill) {
    const min = profile.scenariosPerSkill.min;
    if (min > 1 && picked.length < min) warnings.push(`profile ${profile.name} wants at least ${min} scenarios per skill study; this plan has ${picked.length} task${picked.length === 1 ? '' : 's'}. Draft more with cap scenarios, review them, and add them as tasks`);
    if (min > 1) commands.scenarios = `${bench} cap scenarios --cap ${cap} --n ${min} --dry-run --base ${base}${repoFlag}${benchFlag}`;
    if (profile.controls) commands.controls = `${bench} cap controls --out ${quote(path.join(tmpRoot, 'konductor-bench', 'controls'))} --base ${base} --reps ${replicates}${engineFlag}${repoFlag}${benchFlag}`;
  }
  const text = render({ mode, cap, base, picked, replicates, arms, warnings, estimateOut, est, budget, budgetCredits, commands, acting, suite, sizing, profile });
  return { arms: arms.map((a) => a.spec), out, seed: seedValue, suite, tasks: picked.map((t) => t.id), estimate: estimateOut, budget, commands, warnings, actingAgents: acting, text };
}

function render({ mode, cap, base, picked, replicates, arms, warnings, estimateOut, est, budget, budgetCredits, commands, acting, suite, sizing, profile }) {
  const L = [];
  L.push(`Plan: ${mode} of ${cap} against base ${base} on ${picked.length} task(s) (${picked.map((t) => t.id).join(', ')}), ${replicates} replicate${replicates === 1 ? '' : 's'}, acting agent ${acting.join(', ')}, suite ${suite}. This prints the plan and runs nothing.`);
  L.push(`Arms: ${arms.map((a) => a.name).join(', ')}`);
  for (const w of warnings) L.push('', `WARNING: ${w}`);
  L.push('');
  if (estimateOut) {
    L.push(`Estimate (credits per task, scaled from observed per-suite figures on ${OBSERVED.model}, n=1, a rough guide only):`);
    for (const l of estimateOut.lines) L.push(`  ${l.arm.padEnd(10)} ${l.lowerBound ? 'at least ' : ''}${l.credits.toFixed(2)} per replicate  (${l.basis})`);
    L.push(`  total for ${replicates} replicate${replicates === 1 ? '' : 's'}: ${estimateOut.lowerBound ? 'at least ' : ''}${estimateOut.total.toFixed(2)} credits; ${budget === null ? 'no cap' : `cap ${budget}`}. Judge credits are not included.`);
    if (sizing && budget !== null) L.push(`  ${sizing.why}`);
  } else {
    L.push(budget === null
      ? `No estimate: ${est.reason}. No cap was given, so credits are only tracked. Judge credits are not included.`
      : `No estimate: ${est.reason}. The cap below is the one you gave (${budgetCredits}). Judge credits are not included.`);
  }
  if (budget === null) {
    L.push(`No credit cap: spending is tracked in credit-ledger.jsonl and nothing stops it.${sizing ? ` A guard of ${sizing.budget} credits would be --budget-credits ${sizing.budget} (new runs stop at 90% of it).` : ' Pass --budget-credits X for a guard that stops new runs at 90% of X.'}`);
  }
  if (profile) L.push(`Profile ${profile.name}: ${replicates} replicate${replicates === 1 ? '' : 's'} per cell${profile.aaArm ? ', an A/A arm' : ''}${profile.controls ? ', known-answer controls' : ''}, judging ${profile.judging.modes.join(', ')} in both answer orders${profile.calibrationSample ? `, and a human calibration sample (calibration-sample.md in the results directory)` : ''}.`);
  let n = 1;
  const step = (title, cmd) => { if (cmd) L.push('', `${n++}. ${title}`, `   ${cmd}`); };
  step('Draft scenarios for review (the dry run is free; drop --dry-run to spend credits on one model call per skill):', commands.scenarios);
  step('Known-answer controls (free to write; it prints the variant, run and check commands for a planted lift and a decoy):', commands.controls);
  step('Build the variant (no credits; a scratch HOME is used for every konductor call):', commands.variant);
  step(budget === null ? 'Run (credits are tracked, nothing stops it):' : 'Run (stops launching new runs at 90% of the cap):', commands.run);
  step('Skill loads, no credits:', commands.skills);
  step('Contrast per task, no credits (x-minus vs base, and the A/A sentinel base-b vs base):', commands.contrast);
  step(`Judge (spends credits; ${profile ? profile.judging.modes.join(', ') : 'rubric'} scoring):`, commands.judge);
  step('Report, no credits:', commands.report);
  L.push('', 'A lift or cost difference counts only if it exceeds the base-b vs base spread on the same tasks.');
  return L.join('\n');
}

module.exports = { planCap, budgetFor, suiteFor, MODES };
