// SPDX-License-Identifier: Apache-2.0
/**
 * `plan`: what a run of the selected skills would do, from files on disk.
 *
 * Offline by construction: it reads the repository and bench/out and writes nothing. It makes no
 * network call, no model call and no AWS call. It lists the stages, marks each done or pending by
 * which output files exist, and prices each pending call by its kind and model from the cost profile (cost-profile.js):
 * a mean, the estimated cost, and a p90, the upper estimate. The p90 total is the figure checked against `max_usd`.
 * A model with no measured cost is priced at `estimate_usd_per_call`, and one warning names those models.
 *
 * Per task: 2 subject runs (with, without); per seat, 1 judge call for each answer (each answer is judged
 * on its own) for reading B (the rules checklist, every task) and the same for reading A (the request-only
 * checklist, every task not excluded); 1 checklist-writer call per task read by A.
 *
 * Skill statuses: ready | rules stale | tasks stale | no baseline | no agent | invalid baseline |
 * invalid agent spec. Only the first three are planned. A skill with problems shows all of them,
 * whether or not an agent was found. Reading B is left out of the plan for a stale skill
 * or batch, because it waits for a refreshed baseline; reading A still runs. When none of the selected skills is
 * planned and no skill has a problem to report, the plan is refused with one line that names each skill and its status.
 *
 * The spend ledger (lib/ledger.js) is read, never written: its total and live reservations are shown, and a plan
 * whose pending p90 cost would take the ledger past total_cap_usd is refused. max_usd is counted
 * as the ledger counts it: the run's settled spend and live reservations (ledger rows with this run id) plus the
 * pending p90 cost. The p90 is what the plan checks, and the ledger reserves a subject call at its p90, but a judge or
 * checklist writer call with token prices in the cost profile at its ceiling (call-ceiling.js: the prompt and the
 * output limit at the model's prices), which is higher. Only the calls in flight hold that ceiling, so the plan does
 * not price every pending call at it (that would refuse runs the ledger accepts); instead it warns when the room left
 * below a limit is smaller than what one such call reserves above its p90, because the ledger can then stop the run near
 * its end while the spend is still below the limit.
 *
 * Not in the offline plan, and said so in its output: the credential check and the Bedrock model list.
 * They belong to stage 1 of a run.
 * A done call here means its output file exists; whether that file is stale is checked where
 * the file's format is defined. One exception: a judgment whose other arm's answer cannot be used (stored as not
 * loaded, or recorded as not eligible or refused) is not counted, because the judge job does not make it.
 * The sibling-arm skip reads the other arm's stored judgment status as is, without checking that it is current, so
 * after an input changes `plan` may count one call per seat too few until the judge job re-plans; the job's own
 * projection is exact.
 */
'use strict';

const fs = require('fs');
const { ARMS, LayoutError } = require('./layout');
const path = require('path');
const { seatsOf, rubricWriterModel, judgeBackend, judgeConcurrency } = require('./config');
const kiroJudge = require('./kiro-judge');
const hostMemory = require('./host-memory');
// What an opencode seat's prompt cache is (opencode.js judgeConfig gives each call its own nonce first). Kept here
// because plan may not load opencode.js, which spawns processes.
const PROMPT_CACHE = 'per-call start';
const { MIN_PANEL_FAMILIES, judgeSeats, panelRefusal } = require('../../../bench/judge/family');
const { WORST_PER_CALL } = require('../../../bench/cap/creditledger');
const { KIRO_LEDGER_FILE, MEASURED_SUBJECT_CREDITS } = kiroJudge;
const { callCeiling, judgeMaxOutputTokens } = require('./call-ceiling');
const {
  callCost,
  defaultProfile,
  COST_SOURCES,
  ESTIMATE_P90_FACTOR,
} = require('./cost-profile');
const { FormatError } = require('./formats');
const {
  loadBaseline,
  loadExclusions,
  exclusionsFor,
  knownTaskIds,
  unmatchedExclusions,
} = require('./baseline');
const { resolveAgent, AgentSpecError } = require('./skills');
const { readLedger, checkLimits, LedgerError } = require('./ledger');
const { readJsonFile } = require('./read-file');

/** Judgment statuses that leave the answer of that arm unusable for its seat (judge-job.js STATUS_INELIGIBLE, STATUS_REFUSED). */
const UNUSABLE_JUDGMENT_STATUSES = new Set(['ineligible', 'refused']);

const createTally = () => ({ done: 0, total: 0 });
const createCallTallies = () => ({
  subject: createTally(),
  judgeB: createTally(),
  writer: createTally(),
  judgeA: createTally(),
});
/** Pending calls of each kind by model id: { subject: { <model>: n }, judgeB: ..., writer: ..., judgeA: ... }. */
const createPendingByModel = () =>
  Object.fromEntries(
    Object.keys(createCallTallies()).map((kind) => [kind, {}]),
  );
/** Floating-point slack when a projected cost is compared with a limit: a cost equal to the limit is within it. */
const MONEY_EPSILON = 1e-9;
const CENT_DECIMALS = 2;
const MAX_MONEY_DECIMALS = 9;
const roundTo = (amount, decimals) => {
  const scale = 10 ** decimals;
  return Math.round(amount * scale + MONEY_EPSILON) / scale;
};
const roundToCents = (amount) => roundTo(amount, CENT_DECIMALS);
const formatMoney = (amount, decimals = CENT_DECIMALS) =>
  `$${roundTo(amount, decimals).toFixed(decimals)}`;
/**
 * A projected cost and a limit, written to cents unless that would make two different amounts look
 * equal ("$2.52, above max_usd $2.52"). Then both get as many decimals as it takes to tell them apart.
 */
function formatMoneyPair(projected, limit) {
  let decimals = CENT_DECIMALS;
  while (
    decimals < MAX_MONEY_DECIMALS &&
    Math.abs(projected - limit) > MONEY_EPSILON &&
    formatMoney(projected, decimals) === formatMoney(limit, decimals)
  )
    decimals += 1;
  return [formatMoney(projected, decimals), formatMoney(limit, decimals)];
}
/** An amount that is above 0 but rounds to $0.00 gets as many decimals as it takes to show it is not 0. */
function formatMoneyShown(amount) {
  let decimals = CENT_DECIMALS;
  while (
    decimals < MAX_MONEY_DECIMALS &&
    amount > 0 &&
    roundTo(amount, decimals) === 0
  )
    decimals += 1;
  return formatMoney(amount, decimals);
}
const CALL_LABEL = {
  subject: 'subject',
  judgeB: 'judge',
  writer: 'writer',
  judgeA: 'judge',
};
/**
 * The cost of a skill's whole baseline work, as a margin: about twice the upper estimate (p90) of one skill read over
 * two batches of 8 tasks with the 3 default judge seats, rounded up to a multiple of 5.
 */
const BUDGET_PER_SKILL_USD = 35;

/** The statuses of a skill that `plan` counts calls for. Every other status is a skill that cannot run. */
const PLANNED_STATUSES = new Set(['ready', 'rules stale', 'tasks stale']);

/**
 * What every helper below reads or fills: the layout, settings and cost profile, and the lists the plan collects as
 * it goes.
 */
const createContext = (layout, config, costProfile) => ({
  layout,
  config,
  costProfile,
  seats: seatsOf(config),
  problems: [],
  calls: createCallTallies(),
  pendingByModel: createPendingByModel(),
  noHistory: new Set(),
  batchesPlanned: new Set(),
  exclusions: { batches: {} },
});

/** bench/exclusions.json. A file that breaks its format is a problem of the plan, and no task is then excluded. */
function readExclusions({ layout, problems }) {
  try {
    return loadExclusions(layout);
  } catch (error) {
    if (!(error instanceof FormatError)) throw error;
    problems.push(
      ...error.errors.map((message) => `exclusions.json: ${message}`),
    );
    return { batches: {} };
  }
}

/** The agent for `skill`. A spec that cannot be used adds its message to `skillProblems` and no agent is chosen. */
function selectAgent({ layout, config }, skill, skillProblems) {
  try {
    return resolveAgent(skill, { agentsDir: layout.agentsDir, subjectBackend: config.subject_backend });
  } catch (error) {
    if (!(error instanceof AgentSpecError)) throw error;
    skillProblems.push(error.message);
    return { agent: null, why: '' };
  }
}

const statusOfBaseline = (baseline) =>
  baseline.rulesStale
    ? 'rules stale'
    : baseline.batches.some((batchEntry) => batchEntry.stale)
      ? 'tasks stale'
      : 'ready';

/**
 * A function that counts one expected output file in `tallies`: always a total, and done when the file exists. A
 * pending call is also counted in `pendingByModel` under the model it would be made with.
 */
const createCounter = (tallies, pendingByModel) => (kind, file, model) => {
  tallies[kind].total += 1;
  if (fs.existsSync(file)) tallies[kind].done += 1;
  else pendingByModel[kind][model] = (pendingByModel[kind][model] || 0) + 1;
};

/** The `status` of the JSON record in `file`, or null when there is none or it cannot be read. */
function storedStatus(file) {
  try {
    const record = readJsonFile(file);
    return record !== null && typeof record === 'object' ? record.status : null;
  } catch {
    return null;
  }
}

/**
 * True when the answer of `arm` cannot be used for one seat's judgments of a reading: the answer is stored as not
 * loaded (pairs.js), or that arm's judgment is recorded as not eligible or refused (judge-job.js). The judge job then
 * makes no judgment of the other arm for that seat, because the seat could never count, so it is no call here either.
 */
const armUnusable = ({ layout, skill, batch, id }, arm, judgmentFile) =>
  storedStatus(layout.answerFile(skill, batch, id, arm)) === 'not_loaded' ||
  UNUSABLE_JUDGMENT_STATUSES.has(storedStatus(judgmentFile));

/**
 * Counts the calls of one task: two subject runs, a judge call per seat and answer for each reading, one checklist.
 * A judgment is no call, unless its file is already there, when its own answer is stored as not loaded (the judge job
 * never judges it) or its other arm cannot be used (armUnusable).
 */
function countTaskCalls(
  { layout, seats, config },
  { skill, batch, id },
  { readB, readA },
  countCall,
) {
  for (const arm of ARMS)
    countCall(
      'subject',
      layout.answerFile(skill, batch, id, arm),
      config.models.subject,
    );
  const where = { layout, skill, batch, id };
  // Each answer is judged on its own: one call per seat and arm.
  for (const seat of seats) {
    for (const [kind, scale, read] of [
      ['judgeB', 'items', readB],
      ['judgeA', 'outcome', readA],
    ]) {
      if (!read) continue;
      const files = Object.fromEntries(
        ARMS.map((arm) => [
          arm,
          layout.judgmentFile(scale, skill, batch, id, seat, arm),
        ]),
      );
      for (const arm of ARMS) {
        const other = ARMS.find((entry) => entry !== arm);
        if (
          !fs.existsSync(files[arm]) &&
          (storedStatus(layout.answerFile(skill, batch, id, arm)) ===
            'not_loaded' ||
            armUnusable(where, other, files[other]))
        )
          continue;
        countCall(kind, files[arm], config.models.judges[seat]);
      }
    }
  }
  if (readA)
    countCall(
      'writer',
      layout.checklistFile(skill, batch, id),
      rubricWriterModel(config),
    );
}

/** Counts the calls of one batch and returns the batch's row. Reading B waits when the rules or the batch are stale. */
function planBatch(context, skill, baseline, batchEntry, countCall) {
  const { batch } = batchEntry;
  const taskIds = batchEntry.tasks.scenarios.map((scenario) => scenario.id);
  const { excluded } = exclusionsFor(context.exclusions, batch, taskIds);
  // baseline.js read_b (read_b_stale_rules lets B run on stale rules); a hand-built baseline has none.
  const readB = batchEntry.read_b ?? (!baseline.rulesStale && !batchEntry.stale);
  for (const id of taskIds)
    countTaskCalls(
      context,
      { skill, batch, id },
      { readB, readA: !excluded.has(id) },
      countCall,
    );
  return {
    batch,
    tasks: taskIds.length,
    tasks_a: taskIds.length - excluded.size,
    read_b: readB,
    excluded: [...excluded].sort(),
  };
}

/**
 * Fills `row` for one skill and counts its calls in `skillCalls`. A skill that cannot be planned gets a status
 * and no batches. A LayoutError from a name that is not a path segment is left for planSkill.
 */
function describeSkill(context, row, skillCalls, skillPending) {
  const { skill } = row;
  const baseline = loadBaseline(context.layout, skill);
  if (!baseline.hasBaseline) {
    row.status = 'no baseline';
    return;
  }
  // Every problem of the skill is collected before the status is chosen, so a skill that also has no
  // agent still lists them.
  const skillProblems = [...baseline.problems];
  const { agent, why } = selectAgent(context, skill, skillProblems);
  Object.assign(row, { agent, agent_why: why, warnings: baseline.warnings });
  if (skillProblems.length) {
    context.problems.push(
      ...skillProblems.map((message) => `${skill}: ${message}`),
    );
    row.status = baseline.problems.length
      ? 'invalid baseline'
      : 'invalid agent spec';
    row.problems = skillProblems;
    return;
  }
  if (!agent) {
    row.status = 'no agent';
    return;
  }
  row.status = statusOfBaseline(baseline);
  const countCall = createCounter(skillCalls, skillPending);
  for (const batchEntry of baseline.batches)
    row.batches.push(
      planBatch(context, skill, baseline, batchEntry, countCall),
    );
}

/** One skill's row. Its calls are added to the plan only when the skill was planned in full. */
function planSkill(context, skill) {
  const row = {
    skill,
    status: '',
    agent: null,
    agent_why: '',
    batches: [],
    problems: [],
    warnings: [],
  };
  const skillCalls = createCallTallies();
  const skillPending = createPendingByModel();
  try {
    describeSkill(context, row, skillCalls, skillPending);
  } catch (error) {
    // A name the layout cannot turn into a path is a problem with this skill's files, not a crash.
    if (!(error instanceof LayoutError)) throw error;
    context.problems.push(`${skill}: ${error.message}`);
    return Object.assign(row, {
      status: 'invalid baseline',
      problems: [error.message],
      batches: [],
    });
  }
  if (PLANNED_STATUSES.has(row.status)) {
    // The skill's own pending calls, for the rerun block's price per skill (rerunPlan); not part of the JSON plan.
    Object.defineProperty(row, 'pending', { value: skillPending, enumerable: false });
    for (const kind of Object.keys(context.calls)) {
      context.calls[kind].total += skillCalls[kind].total;
      context.calls[kind].done += skillCalls[kind].done;
      for (const [model, count] of Object.entries(skillPending[kind]))
        context.pendingByModel[kind][model] =
          (context.pendingByModel[kind][model] || 0) + count;
    }
    row.batches.forEach((batchEntry) =>
      context.batchesPlanned.add(batchEntry.batch),
    );
  }
  return row;
}

/** Warnings for exclusion records that name no task. Batch names are shared by every skill, so a record is unmatched only when no skill with a baseline has that task. */
function warnAboutUnmatchedExclusions({ layout, exclusions, batchesPlanned }) {
  const known = knownTaskIds(layout);
  return [...batchesPlanned]
    .sort()
    .flatMap((batch) =>
      unmatchedExclusions(exclusions, batch, known).map(
        (id) =>
          `exclusions.json: batch ${batch}: "${id}" names no task of any skill with a baseline, so it excludes nothing`,
      ),
    );
}

/**
 * The mean and p90 cost of the pending calls of `kinds`, each priced by its kind and model (cost-profile.js). A model
 * priced at estimate_usd_per_call, because the profile has no entry for it, is added to `noHistory`.
 */
function pricePending(
  { config, costProfile, pendingByModel, noHistory },
  kinds,
) {
  const cost = { mean: 0, p90: 0 };
  const kiroModels = kiroSeatModels(config);
  for (const kind of kinds)
    for (const [model, count] of Object.entries(pendingByModel[kind])) {
      // A kiro judge seat spends credits under kiro_cap_credits (kiro-judge.js); rerunPlan prices it.
      if (kind.startsWith('judge') && kiroModels.has(model)) continue;
      // A kiro subject (subject_backend kiro, kiro-subject.js) spends credits too.
      if (kind === 'subject' && config.subject_backend === 'kiro') continue;
      const price = callCost(config, CALL_LABEL[kind], model, costProfile);
      cost.mean += count * price.mean;
      cost.p90 += count * price.p90;
      if (price.source === COST_SOURCES.estimate)
        noHistory.add(`${CALL_LABEL[kind]} ${model}`);
    }
  return cost;
}
/**
 * The largest amount one pending judge or checklist writer call reserves in the ledger above its p90, as
 * { usd, label, model, ceilingUsd, p90Usd }, or null when no pending call has token prices (it is then reserved at
 * its p90). The ceiling is figured for an empty prompt, so it is a floor: a real prompt reserves more.
 */
function largestReservationMargin({ config, costProfile, pendingByModel }) {
  let largest = null;
  for (const kind of ['judgeB', 'judgeA', 'writer'])
    for (const model of Object.keys(pendingByModel[kind])) {
      const label = CALL_LABEL[kind];
      const reserved = callCeiling({
        config,
        callKind: label,
        modelId: model,
        prompt: '',
        maxOutputTokens: judgeMaxOutputTokens(config, { modelId: model }),
        costProfile,
      });
      if (!reserved.ceiling) continue;
      const p90Usd = callCost(config, label, model, costProfile).p90;
      const usd = reserved.usd - p90Usd;
      if (usd > MONEY_EPSILON && (largest === null || usd > largest.usd))
        largest = { usd, label, model, ceilingUsd: reserved.usd, p90Usd };
    }
  return largest;
}

/**
 * The warning for a plan that passes its limits at the p90 but leaves less room than one call reserves above its p90,
 * or null. `rooms` holds the room below each limit, `max` below max_usd and `total` below total_cap_usd (Infinity when
 * the ledger cannot say). The smaller room is the one the ledger meets first, so the text names that limit, and only
 * raising that one helps. For N calls at once the room must be N x the margin, so the raise needed is the margin less
 * the room for the first call and one more margin for each further call.
 */
function describeReservationMargin(margin, rooms) {
  const room = Math.min(rooms.max, rooms.total);
  if (margin === null || room + MONEY_EPSILON >= margin.usd) return null;
  const limit =
    Math.abs(rooms.max - rooms.total) <= MONEY_EPSILON
      ? 'max_usd and total_cap_usd'
      : rooms.total < rooms.max
        ? 'total_cap_usd'
        : 'max_usd';
  return `cost: the ledger reserves a ${margin.label} call at its ceiling, not its p90 (${margin.model}: at least ${formatMoney(margin.ceilingUsd, 3)} against a p90 of ${formatMoney(margin.p90Usd, 3)}); this plan leaves ${formatMoney(room, 3)} below ${limit}, so the ledger can stop the run near its end while the spend is still below it; raise ${limit} by at least ${formatMoney(margin.usd - room, 3)} to run one call at a time, and by ${formatMoney(margin.usd, 3)} more for each further call that runs at once`;
}

const sumCalls = (calls, kinds) =>
  kinds.reduce(
    (sums, kind) => ({
      done: sums.done + calls[kind].done,
      total: sums.total + calls[kind].total,
    }),
    { done: 0, total: 0 },
  );
const buildStage = (context, id, name, kinds) => {
  const { calls } = context;
  const { done, total } = sumCalls(calls, kinds);
  const cost = pricePending(context, kinds);
  return {
    id,
    name,
    state: !total ? 'n/a' : done === total ? 'done' : 'pending',
    done,
    total,
    usd: cost.mean,
    usd_p90: cost.p90,
    calls: Object.fromEntries(kinds.map((kind) => [kind, { ...calls[kind] }])),
  };
};

/** The four stages of a run with their state and pending cost. Stages 1 and 4 have no calls to count. */
function buildStages(context) {
  const { layout } = context;
  return [
    {
      id: 1,
      name: 'prep',
      state: 'pending',
      done: null,
      total: null,
      usd: 0,
      usd_p90: 0,
      calls: {},
      note: 'runs at the start of every run, leaves no file',
    },
    buildStage(context, 2, 'rules reading', ['subject', 'judgeB']),
    buildStage(context, 3, 'request-only reading', ['writer', 'judgeA']),
    {
      id: 4,
      name: 'report',
      state: fs.existsSync(layout.reportJson) ? 'done' : 'pending',
      done: null,
      total: null,
      usd: 0,
      usd_p90: 0,
      calls: {},
    },
  ];
}

/**
 * What the spend ledger holds, for this plan. The ledger is shared by every run and is cumulative, so the pending
 * p90 cost is added to what it holds. max_usd is checked the way the ledger checks it: this run's settled spend plus
 * its live reservations (rows with this run id) plus the pending p90 cost. A resumed run that plan passes is
 * therefore not refused later by the ledger. A ledger that cannot be used is a problem of the plan.
 */
function readLedgerView({ layout, config, problems }, pendingUsd) {
  const view = {
    ledger: null,
    ledgerHit: null,
    runUsd: 0,
  };
  try {
    const ledgerState = readLedger(layout.ledgerFile);
    const runTotals = ledgerState.runs.get(layout.runId) || {
      spent: 0,
      reserved: 0,
    };
    view.runUsd = runTotals.spent + runTotals.reserved;
    view.ledger = {
      total_usd: roundToCents(ledgerState.total),
      reserved_usd: roundToCents(ledgerState.reserved),
      calls: ledgerState.calls,
      unstarted_calls: ledgerState.unstarted.calls,
      expired: {
        count: ledgerState.expired.count,
        usd: roundToCents(ledgerState.expired.usd),
      },
      projected_usd: roundToCents(
        ledgerState.total + ledgerState.reserved + pendingUsd,
      ),
    };
    view.ledgerHit = checkLimits(
      { ...config, max_usd: Infinity },
      {
        runUsd: 0,
        totalUsd: ledgerState.total + ledgerState.reserved,
        callUsd: pendingUsd,
      },
    );
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    problems.push(`ledger: ${error.message}`);
  }
  return view;
}

/** Why a plan with no skill to run is refused, in one line: each selected skill with the status that keeps it out. */
const describeNothingRunnable = (rows) =>
  `no selected skill can be run: ${rows.map((row) => `${row.skill} (${row.status})`).join(', ')}`;

/** The refusal for a plan that takes the run past max_usd. Both amounts get enough decimals to read as different. */
function describeMaxRefusal(config, maxHit, { pendingUsd, runUsd }) {
  const [projected, limitText] = formatMoneyPair(
    maxHit.projected_usd,
    config.max_usd,
  );
  // A limit above 0 that rounds to $0.00 is shown with the decimals it needs, so it does not read as no limit.
  const limit =
    limitText === formatMoney(0) ? formatMoneyShown(config.max_usd) : limitText;
  const projectionIntro =
    runUsd > 0
      ? `this run has already spent or reserved ${formatMoney(runUsd)}; the plan adds ${formatMoney(pendingUsd)} (upper estimate, p90), which takes it to ${projected}, `
      : `the plan's upper estimate (p90) is ${projected}, `;
  return `${projectionIntro}above max_usd ${limit}; raise max_usd (it cannot pass total_cap_usd ${formatMoney(config.total_cap_usd)})`;
}

/** The refusal for a plan that takes the ledger past total_cap_usd. */
function describeLedgerRefusal(ledger, ledgerHit) {
  const [projected, limit] = formatMoneyPair(
    ledgerHit.projected_usd,
    ledgerHit.limit_usd,
  );
  return `the ledger holds ${formatMoney(ledger.total_usd)} spent and ${formatMoney(ledger.reserved_usd)} reserved; this plan would take it to ${projected}, above ${ledgerHit.limit} ${limit}; raise total_cap_usd in bench/config.json, or move the ledger file aside to start a new count`;
}

/**
 * Everything that refuses the plan: the problems collected on the way, then (only when nothing else
 * refuses it) a selection with no skill to run, then a run past max_usd, then a ledger past a limit.
 */
function buildRefusals({ problems, config }, rows, cost) {
  const refused = [...problems];
  if (!refused.length && !rows.some((row) => PLANNED_STATUSES.has(row.status)))
    refused.push(describeNothingRunnable(rows));
  if (cost.maxHit) refused.push(describeMaxRefusal(config, cost.maxHit, cost));
  if (cost.ledgerHit)
    refused.push(describeLedgerRefusal(cost.ledger, cost.ledgerHit));
  return refused;
}

/** The one warning for pending calls priced at estimate_usd_per_call, naming each kind and model, or null. */
const describeNoHistory = (noHistory) =>
  noHistory.size
    ? `cost: no measured cost for ${[...noHistory].sort().join(', ')}; priced at estimate_usd_per_call, with a p90 of that x ${ESTIMATE_P90_FACTOR}`
    : null;

/**
 * The plan for `skills`. `costProfile` is cost-profile.js loadProfile(...); the committed profile unless a caller
 * (a test) passes another.
 */
function buildPlan({ layout, config, skills, costProfile = defaultProfile() }) {
  const context = createContext(layout, config, costProfile);
  context.exclusions = readExclusions(context);
  const rows = skills.map((skill) => planSkill(context, skill));
  const warnings = warnAboutUnmatchedExclusions(context);
  const stages = buildStages(context);
  const pendingUsd = stages.reduce((total, stage) => total + stage.usd, 0);
  const pendingP90Usd = stages.reduce(
    (total, stage) => total + stage.usd_p90,
    0,
  );
  const { ledger, ledgerHit, runUsd } = readLedgerView(context, pendingP90Usd);
  const maxHit = checkLimits(
    { ...config, total_cap_usd: Infinity },
    { runUsd, totalUsd: 0, callUsd: pendingP90Usd },
  );
  const refused = buildRefusals(context, rows, {
    pendingUsd: pendingP90Usd,
    runUsd,
    maxHit,
    ledger,
    ledgerHit,
  });
  const noHistoryWarning = describeNoHistory(context.noHistory);
  const marginWarning =
    refused.length === 0
      ? describeReservationMargin(largestReservationMargin(context), {
          max: config.max_usd - (runUsd + pendingP90Usd),
          total: ledger
            ? config.total_cap_usd -
              (ledger.total_usd + ledger.reserved_usd + pendingP90Usd)
            : Infinity,
        })
      : null;
  const rerun = rerunPlan(context, rows);
  // A rerun (rows 54, 55) must pass the three-family rule before any call; the example's own panel is not checked.
  if (rerun?.families.refusal) refused.push(`judge panel: ${rerun.families.refusal}`);
  return {
    ...(rerun ? { rerun } : {}),
    run_id: layout.runId,
    max_usd: config.max_usd,
    run_usd: roundToCents(runUsd),
    total_cap_usd: config.total_cap_usd,
    ledger,
    seats: context.seats,
    skills: rows,
    stages: stages.map((stage) => ({
      ...stage,
      usd: roundToCents(stage.usd),
      usd_p90: roundToCents(stage.usd_p90),
    })),
    pending_usd: roundToCents(pendingUsd),
    pending_usd_unrounded: pendingUsd,
    pending_usd_p90: roundToCents(pendingP90Usd),
    pending_usd_p90_unrounded: pendingP90Usd,
    worst_case_usd: roundToCents(pendingP90Usd),
    within_max: !maxHit,
    // null when the ledger could not be read (that is a problem, so the plan is refused).
    within_total_cap: ledger ? !ledgerHit : null,
    warnings: [
      ...rows.flatMap((row) =>
        row.warnings.map((warning) => `${row.skill}: ${warning}`),
      ),
      ...warnings,
      ...(noHistoryWarning ? [noHistoryWarning] : []),
      ...(marginWarning ? [marginWarning] : []),
    ],
    refused,
    ok: refused.length === 0,
  };
}

/** The model ids of the judge seats that run through kiro-cli (judge_backend_by_seat). */
function kiroSeatModels(config) {
  return new Set(seatsOf(config).filter((seat) => judgeBackend(config, seat) === 'kiro').map((seat) => config.models.judges[seat]));
}

/**
 * The rerun settings block of a plan (run-sheet row 54), or null when none is on: where the skill text comes from,
 * the pilot's tasks, the Claude Code pin, each judge seat with its model and backend, whether every judge call is a
 * fresh session, and the credit fit of the kiro seats under reserve and settle (each call reserves 15, the run goes
 * on while spent + expected + one reserve per call in flight, subject_concurrency plus each kiro seat's judge
 * concurrency, is within kiro_cap_credits; kiro-judge.js MEASURED_JUDGE_CREDITS).
 */
function rerunPlan(context, rows) {
  const { config, layout, pendingByModel } = context;
  const kiroModels = kiroSeatModels(config);
  const kiroSubject = config.subject_backend === 'kiro';
  const on = kiroModels.size || kiroSubject || config.skills_root !== null || config.only_tasks !== null || config.subject_bin !== null || config.shared_control_run !== null;
  if (!on) return null;
  const price = kiroPrice(config, kiroModels, pendingByModel);
  const spent = kiroModels.size || kiroSubject ? kiroJudge.creditsSpent(path.join(layout.outDir, KIRO_LEDGER_FILE)) : 0;
  const { judgeCalls: kiroCalls, subjectCalls, expected, p90, worst } = price;
  const cap = config.kiro_cap_credits;
  // Each kiro call that runs at once holds its own reserve (12-13, row 59: one reserve fit at --plan, three in flight stopped it).
  const pendingJudge = (model) => (pendingByModel.judgeA[model] || 0) + (pendingByModel.judgeB[model] || 0);
  const judgeInFlight = seatsOf(config)
    .filter((seat) => judgeBackend(config, seat) === 'kiro' && pendingJudge(config.models.judges[seat]) > 0)
    .reduce((n, seat) => n + judgeConcurrency(config, seat), 0);
  const reserves = (subjectCalls ? config.subject_concurrency : 0) + judgeInFlight;
  const need = roundToCents(spent + expected + reserves * WORST_PER_CALL);
  const perSkill = rows
    .filter((row) => row.pending)
    .map((row) => ({ skill: row.skill, ...kiroPrice(config, kiroModels, row.pending), usd: roundToCents(pricePending({ ...context, pendingByModel: row.pending, noHistory: new Set() }, Object.keys(CALL_LABEL)).mean) }));
  // The three-family rule (SR-24): at least 3 seats of distinct families, none the agent's (bench/judge/family.js).
  const judgeModels = seatsOf(config).map((seat) => config.models.judges[seat]);
  const panel = judgeSeats({ subjectModel: config.models.subject, judges: judgeModels });
  return {
    families: {
      subject: panel.subject.family,
      seats: seatsOf(config).map((seat, i) => ({ seat, family: panel.seats[i].family })),
      seated: panel.seats.filter((s) => s.seated).length,
      refusal: panelRefusal({ subjectModel: config.models.subject, judges: judgeModels }),
    },
    memory: { judge: hostMemory.peakRssMb('judge', config), pairs: hostMemory.peakRssMb('pairs', config) },
    subject: { model: config.models.subject, backend: config.subject_backend },
    per_skill: perSkill,
    skills_root: layout.skillsRoot,
    only_tasks: config.only_tasks,
    shared_control_run: config.shared_control_run,
    subject_bin: config.subject_bin,
    subject_bin_sha256: config.subject_bin_sha256,
    rubric_writer: rubricWriterModel(config),
    // An opencode call opens its system prompt with its own nonce (opencode.js judgeConfig), so no provider prefix cache
    // can serve it; a kiro-cli seat's start is kiro-cli's own (12-16: grok's Bedrock prefix cache in rows 54, 56a, 56-b1).
    seats: seatsOf(config).map((seat) => {
      const backend = judgeBackend(config, seat);
      return { seat, model: config.models.judges[seat], backend, prompt_cache: backend === 'kiro' ? 'kiro-cli session, start not set by the bench' : PROMPT_CACHE };
    }),
    fresh_session: kiroJudge.FRESH_SESSION,
    kiro: kiroModels.size || kiroSubject
      ? { calls: kiroCalls, subject_calls: subjectCalls, cap_credits: cap, spent_credits: spent, expected_credits: expected, p90_credits: p90, worst_credits: worst, reserves, need_credits: need, fits: cap !== null && need <= cap }
      : null,
  };
}

/**
 * The credits of the pending kiro calls in `pending` (a pendingByModel): the kiro judge seats at
 * kiro-judge.js MEASURED_JUDGE_CREDITS and, with subject_backend kiro, the subject runs at kiro-subject.js
 * MEASURED_SUBJECT_CREDITS. Returns { judgeCalls, subjectCalls, expected, p90, worst }.
 */
function kiroPrice(config, kiroModels, pending) {
  const judgeCalls = [...kiroModels].reduce((n, model) => n + (pending.judgeA[model] || 0) + (pending.judgeB[model] || 0), 0);
  const subjectCalls = config.subject_backend === 'kiro' ? Object.values(pending.subject).reduce((a, b) => a + b, 0) : 0;
  const j = kiroJudge.MEASURED_JUDGE_CREDITS;
  const s = MEASURED_SUBJECT_CREDITS;
  const of = (key) => roundToCents(judgeCalls * j[key] + subjectCalls * s[key]);
  return { judgeCalls, subjectCalls, expected: of('mean'), p90: of('p90'), worst: of('high') };
}

/** The text lines of the rerun block. */
function renderRerun(rerun) {
  const lines = ['', 'Rerun settings (run-sheet row 54)', `  skill text from: ${rerun.skills_root}`];
  if (rerun.only_tasks) lines.push(`  pilot tasks: ${rerun.only_tasks.join(', ')}`);
  if (rerun.shared_control_run) lines.push(`  without arm and checklists from run: ${rerun.shared_control_run} (made there once, not paid again)`);
  if (rerun.subject.backend === 'kiro')
    lines.push(`  subject: ${rerun.subject.model} on kiro-cli (pinned, credits, one turn, no tools, own scratch HOME, no resume)`);
  else
    lines.push(rerun.subject_bin
      ? `  Claude Code: ${rerun.subject_bin} (sha256 ${rerun.subject_bin_sha256.slice(0, 12)}, checked before the pairs job)`
      : '  Claude Code: claude on PATH (no pin set)');
  lines.push(`  checklist writer: ${rerun.rubric_writer}`);
  for (const s of rerun.seats) {
    lines.push(`  judge seat ${s.seat}: ${s.model} on ${s.backend === 'kiro' ? 'kiro-cli (pinned, credits)' : 'opencode (Bedrock, USD)'}`);
    lines.push(`    judge prompt cache: ${s.prompt_cache}`);
  }
  const f = rerun.families;
  lines.push(`  judge families: ${f.seats.map((s) => `${s.seat} ${s.family ?? 'unknown'}`).join(', ')} (${f.seated} of ${MIN_PANEL_FAMILIES} seated, none the agent's ${f.subject ?? 'unknown'}): ${f.refusal ? `REFUSED: ${f.refusal}` : 'ok (SR-24)'}`);
  lines.push(`fresh session per judge call: ${rerun.fresh_session ? 'yes' : 'NO'} (opencode: a private sandbox per call; kiro-cli: own scratch HOME, new conversation, no resume flag, no stored reply read back)`);
  lines.push('  prompt size: kiro-cli calls read the prompt on stdin (no argument limit); an opencode judge prompt above one command-line argument (128 KiB) is never sent (judge-job.js marks it ineligible)');
  const { judge, pairs } = rerun.memory;
  const seats = judge.parts.map((part) => `${part.what.replace(/^judge /, '')} ${part.calls} x ${part.mb / part.calls}`).join(', ');
  const answers = pairs.parts[0];
  lines.push(`  peak memory: judges ${judge.mb} MB (${seats}), answers ${pairs.mb} MB (${answers.calls} x ${answers.mb / answers.calls}); a start needs the job's peak plus ${hostMemory.HEADROOM_MB} MB available`);
  if (rerun.kiro) {
    const k = rerun.kiro;
    const m = kiroJudge.MEASURED_JUDGE_CREDITS;
    const s = MEASURED_SUBJECT_CREDITS;
    lines.push(`  kiro calls: ${k.calls + k.subject_calls} (${k.subject_calls} subject, ${k.calls} judge), expected ${k.expected_credits}, p90 ${k.p90_credits}, worst ${k.worst_credits} credits (measured per call: judge ${m.mean}/${m.p90}/${m.high}${k.subject_calls ? `, subject ${s.mean}/${s.p90}/${s.high}` : ''} mean/p90/high)`);
    for (const row of rerun.per_skill)
      lines.push(`  per skill: ${row.skill}: ${row.subjectCalls} subject + ${row.judgeCalls} kiro judge calls, expected ${row.expected}, p90 ${row.p90}, worst ${row.worst} credits; USD mean ${row.usd}`);
    lines.push(`  credit fit (reserve and settle): spent ${k.spent_credits} + expected ${k.expected_credits} + ${k.reserves} reserve${k.reserves === 1 ? '' : 's'} of ${WORST_PER_CALL} = ${k.need_credits} ${k.fits ? '<=' : '>'} cap ${k.cap_credits}: ${k.fits ? 'fits' : 'does not fit'}`);
  }
  return lines;
}

function renderPlan(plan) {
  const lines = [
    'Skill benchmark plan (offline: no network, no model call, nothing spent)',
  ];
  lines.push(
    `run: ${plan.run_id} | max_usd: ${formatMoneyShown(plan.max_usd)} | judge seats: ${plan.seats.join(', ')}`,
    '',
    'Skills',
  );
  const skillWidth = Math.max(
    ...plan.skills.map((skillRow) => skillRow.skill.length),
  );
  const statusWidth = Math.max(
    ...plan.skills.map((skillRow) => skillRow.status.length),
  );
  for (const skillRow of plan.skills) {
    // A skill with no agent on this subject (D-465) prints why; a plain "no agent declares it" stays as before.
    const agent = skillRow.agent
      ? `agent ${skillRow.agent} (${skillRow.agent_why})`
      : (skillRow.agent_why || '').startsWith('no agent on this subject') ? skillRow.agent_why : '';
    lines.push(
      `  ${skillRow.skill.padEnd(skillWidth)}  ${skillRow.status.padEnd(statusWidth)}  ${agent}`.trimEnd(),
    );
    for (const batchEntry of skillRow.batches) {
      const readingA = `${batchEntry.tasks_a} in the request-only reading${batchEntry.tasks_a === batchEntry.tasks ? '' : `, ${batchEntry.tasks - batchEntry.tasks_a} excluded`}`;
      lines.push(
        `  ${''.padEnd(skillWidth)}  ${''.padEnd(statusWidth)}  batch ${batchEntry.batch}: ${batchEntry.tasks} tasks, ${readingA}${batchEntry.read_b ? '' : ', B waits for a baseline refresh'}`,
      );
    }
  }
  lines.push('', 'Stages');
  const nameWidth = Math.max(...plan.stages.map((stage) => stage.name.length));
  const stateWidth = Math.max(
    ...plan.stages.map((stage) => stage.state.length),
  );
  for (const stage of plan.stages) {
    const kinds = Object.entries(stage.calls).map(
      ([kind, tally]) => `${tally.total} ${CALL_LABEL[kind]}`,
    );
    const detail =
      stage.total === null
        ? stage.note || ''
        : `${stage.done}/${stage.total} calls done${kinds.length ? ` (${kinds.join(', ')})` : ''}`;
    lines.push(
      `  ${stage.id}  ${stage.name.padEnd(nameWidth)}  ${stage.state.padEnd(stateWidth)}  ${formatMoney(stage.usd).padStart(7)}  ${detail}`.trimEnd(),
    );
  }
  const priorSpendText =
    plan.run_usd > 0
      ? `, after ${formatMoney(plan.run_usd)} already spent or reserved by this run,`
      : '';
  const [pendingText, maxText] = formatMoneyPair(
    plan.pending_usd_p90_unrounded,
    plan.max_usd,
  );
  // A limit above 0 that rounds to $0.00 is shown with the decimals it needs, so it does not read as no limit.
  const maxShown =
    maxText === formatMoney(0) ? formatMoneyShown(plan.max_usd) : maxText;
  lines.push(
    '',
    `Estimated cost (mean) of pending work: ${formatMoney(plan.pending_usd)}`,
    `Upper estimate (p90) of pending work: ${pendingText}${priorSpendText} of max_usd ${maxShown}: ${plan.within_max ? 'within the limit' : 'OVER the limit'}`,
  );
  lines.push(
    `The per-call costs were measured on earlier runs and can differ on this one. Budget about $${BUDGET_PER_SKILL_USD} per skill.`,
  );
  if (plan.ledger) {
    const ledger = plan.ledger;
    const callWord = ledger.calls === 1 ? 'call' : 'calls';
    const expiredText = ledger.expired.count
      ? ` The spent figure includes ${ledger.expired.count} expired ${ledger.expired.count === 1 ? 'reservation' : 'reservations'} that never settled (${formatMoney(ledger.expired.usd)}), counted as spent.`
      : '';
    const unstartedText = ledger.unstarted_calls
      ? ` ${ledger.unstarted_calls} ${ledger.unstarted_calls === 1 ? 'call' : 'calls'} ended before a model step started and ${ledger.unstarted_calls === 1 ? 'was' : 'were'} charged ${formatMoney(0)}.`
      : '';
    lines.push(
      `Spend ledger: ${formatMoney(ledger.total_usd)} spent in ${ledger.calls} ${callWord}, ${formatMoney(ledger.reserved_usd)} reserved. With this plan: ${formatMoney(ledger.projected_usd)} of total_cap_usd ${formatMoney(plan.total_cap_usd)}.${expiredText}${unstartedText}`,
    );
  }
  lines.push(
    'Not checked offline: AWS credentials and Bedrock model availability. Stage 1 of a run checks them.',
  );
  if (plan.rerun) lines.push(...renderRerun(plan.rerun));
  if (plan.warnings.length)
    lines.push(
      '',
      'Warnings',
      ...plan.warnings.map((message) => `  ${message}`),
    );
  if (plan.refused.length)
    lines.push('', 'Refused', ...plan.refused.map((message) => `  ${message}`));
  return `${lines.join('\n')}\n`;
}

module.exports = { buildPlan, renderPlan, renderRerun };
