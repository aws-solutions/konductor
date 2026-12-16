// SPDX-License-Identifier: Apache-2.0
/**
 * The rules writer's three paid jobs, `rules`, `vote` and `tasks`, around rules-extract.js, rules-vote.js and
 * rules-tasks.js.
 *
 *   rules   one writer call per skill (the checklist writer's model, rubricWriterModel), plus up to 2 repair or
 *           retry calls, writes bench/out/writer/<skill>/rules.json
 *   vote    one judge call per rule and judge seat, writes the votes, vote.json and rule-list.md beside it
 *   tasks   one writer call per batch of tasks (two batches per skill), plus up to 2 repair or retry calls, writes
 *           tasks/<batch>.json; before the first call it writes the owner's approval list (rules-approval.js) and
 *           waits until the owner approves it
 *
 * All three are PAID unless --dry-run or the stub provider is used. The writer folder is shared by every run id: a skill's
 * rules and votes do not belong to one run, and the ledger still books each call under the run that made it.
 *
 * Order of work, the same for all three:
 *   1. Control skills are refused: their rules are written by hand and committed with the bench.
 *   2. Every selected skill's SKILL.md is read. A skill whose SKILL.md makes the extract prompt, with its largest
 *      repair, too long for one call is refused. For `vote`, the settings must hold exactly 3 judge seats, because the
 *      kept rule counts 2 of 3, and each rules.json is read and checked (rules-vote.js loadForVote): a rules file that
 *      fails a check, or was made from another SKILL.md, refuses the job before any call, because a seat would be
 *      shown a text that could reveal the skill. For `tasks`, each skill must have a finished vote of its current
 *      rules, enough kept rules and sections for a valid set, readable batches made from these rules, and a current
 *      approval (rules-approval.js); a missing approval is written and the job waits for the owner.
 *   3. The projection must fit under max_usd with what the run has already spent or reserved. It prices every
 *      pending call at the ceiling the ledger reserves for it (call-ceiling.js): for `rules` all 3 calls of every
 *      pending skill, the repairs at the largest repair prompt; for `vote` one try of every pending vote; for `tasks` all 3
 *      calls of every pending batch, the same way. A vote that
 *      needs a retry can go past it, and the ledger then stops the job at max_usd. The ledger refuses each call that
 *      would pass a limit.
 *   4. Fresh credentials are exported once, and every call checks they are more than 3 minutes from expiry.
 *
 * Results. `done`: every skill has its rules (rules), every rule has a finished vote from every seat (vote), or every
 * skill has both batches (tasks). `partial`: a skill or a batch has no passing reply after its attempts, or a vote
 * failed; a rerun tries them again. `stopped`:
 * credentials, a spend stop, a ledger that cannot be used, a writer file that cannot be written (`io`), or a systemic
 * failure; finished files are kept.
 *
 * One writer job per skill at a time: the writer folder is shared by every run id and has no lock of its own, so two
 * jobs on the same skill under different run ids would both pay for the same calls.
 */
'use strict';

const fs = require('fs');

const awsCredentials = require('./aws-credentials');
const { rubricWriterModel } = require('./config');
const { callCeiling, judgeMaxOutputTokens } = require('./call-ceiling');
const { estimatedCallsLine, trackEstimatedCalls } = require('./jobs');
const { isControlName } = require('./layout');
const { createLedger, readLedger } = require('./ledger');
const opencode = require('./opencode');
const { createRedactor, redact } = require('./redact');
const { bookedUsd } = require('./request-checklist');
const approval = require('./rules-approval');
const extract = require('./rules-extract');
const tasksStep = require('./rules-tasks');
const vote = require('./rules-vote');
const { stopFor } = require('./checklist-job');

/** Skills whose rules are extracted at once. Each holds one opencode process. */
const EXTRACT_CONCURRENCY = 2;
/**
 * The timeout of an extract call: a writer reply of 12 rules on a long SKILL.md can take minutes, so the call gets at
 * least 10 minutes, or judge_timeout_ms when that is longer.
 */
const EXTRACT_MIN_TIMEOUT_MS = 600000;
/** The vote's kept rule (rules-vote.js keptFrom) counts 2 of 3, so the job needs exactly 3 judge seats. */
const VOTE_SEATS = 3;
const LISTED_PROBLEMS = 10;

const roundUsd = (usd) => Number(Number(usd || 0).toFixed(4));

/** The results of a vote that stopped: the rule counts are unknown, so they are null, and every key is there. */
const stoppedVoteResults = (results = {}) => ({
  written: 0,
  failed: [],
  usd: 0,
  ...results,
  kept: null,
  dropped: null,
  pending: null,
});

/** The default credential source: a fresh `aws configure export-credentials` for the configured profile. */
const exportForConfig = (config) =>
  awsCredentials.exportCredentials({
    profile: awsCredentials.resolveProfile(config),
    region: config.aws_region,
  });

function runUsdSoFar(layout) {
  const totals = readLedger(layout.ledgerFile).runs.get(layout.runId);
  return totals ? totals.spent + totals.reserved : 0;
}

/** { skill, skillMd } for each skill, or the problems that refuse the job. */
function readSkills(layout, skills) {
  const problems = [];
  const inputs = [];
  for (const skill of skills) {
    if (isControlName(skill)) {
      problems.push(
        `${skill}: a control skill's rules are written by hand and committed; the writer does not make them`,
      );
      continue;
    }
    const file = layout.skillMd(skill);
    const skillMd = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (!skillMd.trim()) {
      problems.push(`${skill}: no SKILL.md text at ${file}`);
      continue;
    }
    // Checked before any call: a skill whose repair prompt could not be sent would stop the job after others were paid.
    const bytes =
      Buffer.byteLength(extract.buildPrompt({ skill, skillMd }), 'utf8') +
      extract.REPAIR_ALLOWANCE_BYTES;
    if (bytes > opencode.MAX_PROMPT_BYTES)
      problems.push(
        `${skill}: SKILL.md is too long for the extract prompt (${bytes} bytes with the repair allowance, above the ${opencode.MAX_PROMPT_BYTES}-byte limit of a call)`,
      );
    else inputs.push({ skill, skillMd });
  }
  return { inputs, problems };
}

/** A model call through OpenCode for one writer job, in the shape rules-extract.js and rules-vote.js take. */
function createCall({
  judgeCall,
  ledger,
  config,
  credentialGuard,
  credentials,
  callKind,
  stage,
  minTimeoutMs = EXTRACT_MIN_TIMEOUT_MS,
  maxOutputTokens,
}) {
  return async (job, attempt, prompt, meta) => {
    const modelId = job.model;
    const result = await judgeCall({
      ledger,
      config,
      modelId,
      prompt,
      label: `${stage} ${job.skill}${job.batch ? ` ${job.batch}` : ''}${job.rule ? ` ${job.rule.id} ${job.seat}` : ''} #${attempt}${meta && meta.repair ? ' repair' : ''}`,
      timeoutMs: job.seat
        ? opencode.judgeTimeoutMs(config, job.seat)
        : Math.max(config.judge_timeout_ms, minTimeoutMs),
      callKind,
      ...(job.seat ? { seat: job.seat } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      credentialGuard,
      credentials,
    });
    return {
      ok: result.ok,
      text: result.text,
      usd: bookedUsd(result, config, callKind, modelId),
      ms: result.ms ?? null,
      cutOff: result.cutOff === true,
      error: result.ok
        ? null
        : [result.error, result.stderr].filter(Boolean).join(' | ') ||
          'call failed',
    };
  };
}

/**
 * Writes a skill's vote.json and rule-list.md and returns the summary, unless the owner's approval.json was made from
 * the vote.json on disk and the new summary differs from it. Rewriting it then would make that approval stale without
 * a word, so the file is kept and a warning says how to vote again.
 */
function writeVoteSummary({ layout, entry, plan, summary }) {
  const options = {
    layout,
    skill: entry.skill,
    loaded: entry.loaded,
    seats: plan.seats,
    writerModel: plan.writerModel,
  };
  const paths = extract.writerPaths(layout, entry.skill);
  const voteFile = vote.summaryFile(paths);
  if (
    fs.existsSync(approval.approvalFiles(paths).json) &&
    fs.existsSync(voteFile)
  ) {
    const next = vote.summarize(options);
    if (
      `${JSON.stringify(next, null, 2)}\n` !== fs.readFileSync(voteFile, 'utf8')
    ) {
      summary.warnings.push(
        `${entry.skill}: vote.json was not rewritten: the owner's approval was made from it, and the new summary differs; to vote again, move approval.json and approval.md aside`,
      );
      return next;
    }
  }
  return vote.writeSummary(options);
}

/**
 * Runs a writer job. Options: layout, config, skills, step ('rules', 'vote' or 'tasks'), dryRun, log, judgeCall,
 * getCredentials, now, writer (extra options for the step: sleep, delayMs). Returns
 * { status, refused, stop, warnings, step, skills, done, pending, calls, projected_usd, results, usd, estimated }.
 */
async function runWriter({
  layout,
  config,
  skills,
  step,
  dryRun = false,
  log = () => {},
  judgeCall = opencode.judgeCall,
  getCredentials = exportForConfig,
  now = Date.now,
  writer = {},
}) {
  if (!['rules', 'vote', 'tasks'].includes(step))
    throw new TypeError(
      `runWriter: step must be rules, vote or tasks, got ${JSON.stringify(step)}`,
    );
  const summary = {
    status: 'refused',
    refused: [],
    stop: null,
    warnings: [],
    step,
    skills: [],
    done: 0,
    pending: 0,
    calls: 0,
    projected_usd: 0,
    results: {},
    usd: 0,
    estimated: null,
  };
  const { inputs, problems } = readSkills(layout, skills);
  if (problems.length) {
    summary.refused.push(...problems);
    return summary;
  }

  // ---- what is pending, and what it costs at the ledger's ceiling: the amount the ledger reserves for each call
  // (call-ceiling.js), so a job that passes this check is not stopped by its own reservations.
  const ceilingOf = (callKind, modelId, prompt, seat, maxOutputTokens) =>
    callCeiling({
      config,
      callKind,
      modelId,
      prompt,
      maxOutputTokens:
        maxOutputTokens ?? judgeMaxOutputTokens(config, { seat, modelId }),
    }).usd;
  let plan;
  if (step === 'tasks') {
    plan = planTasks({ layout, config, inputs, dryRun, ceilingOf, summary });
    if (!plan) return summary;
  } else if (step === 'rules') {
    const model = rubricWriterModel(config);
    const jobs = inputs.map((input) => ({ ...input, model }));
    const pending = jobs.filter(
      (job) => extract.skillState(layout, job.skill, job.skillMd) === 'pending',
    );
    // Every pending skill at its worst: the first call and ATTEMPTS - 1 repairs at the largest repair prompt.
    const worstOf = (job) => {
      const first = extract.buildPrompt(job);
      const repair = `${first}${'x'.repeat(extract.REPAIR_ALLOWANCE_BYTES)}`;
      return (
        ceilingOf('writer', model, first) +
        (extract.ATTEMPTS - 1) * ceilingOf('writer', model, repair)
      );
    };
    plan = {
      jobs: pending,
      done: jobs.length - pending.length,
      calls: pending.length * extract.ATTEMPTS,
      projected: pending.reduce((sum, job) => sum + worstOf(job), 0),
    };
    summary.skills = jobs.map((job) => ({
      skill: job.skill,
      state: extract.skillState(layout, job.skill, job.skillMd),
    }));
    for (const entry of summary.skills)
      if (entry.state === 'stale')
        summary.warnings.push(
          `${entry.skill}: rules.json was made from another SKILL.md and is not replaced; move it aside to extract again`,
        );
  } else {
    const seats = vote.seatsOf(config);
    if (seats.length !== VOTE_SEATS) {
      summary.refused.push(
        `the vote needs exactly ${VOTE_SEATS} judge seats, because a rule is kept on 2 of 3; the settings have ${seats.length} (${seats.map(({ seat }) => seat).join(', ') || 'none'})`,
      );
      return summary;
    }
    const loadProblems = [];
    const loaded = [];
    for (const input of inputs) {
      try {
        loaded.push({
          ...input,
          loaded: vote.loadForVote({ layout, ...input }),
        });
      } catch (error) {
        if (!(error instanceof vote.VoteInputError)) throw error;
        loadProblems.push(
          ...error.problems
            .slice(0, LISTED_PROBLEMS)
            .map((problem) => `${input.skill}: ${problem}`),
        );
      }
    }
    if (loadProblems.length) {
      summary.refused.push(
        'a rules file cannot be voted on; no call was made',
        ...loadProblems,
      );
      return summary;
    }
    const jobs = loaded.flatMap((entry) =>
      vote.planVotes({
        layout,
        skill: entry.skill,
        loaded: entry.loaded,
        seats,
      }),
    );
    const pending = jobs.filter((job) => !job.done);
    // A skill the owner has an approval for would get new votes that change the list the owner approved, so the
    // approval goes stale; refused before any call, so no vote is paid for and then set aside.
    const approved = loaded
      .filter(
        (entry) =>
          pending.some((job) => job.skill === entry.skill) &&
          fs.existsSync(
            approval.approvalFiles(extract.writerPaths(layout, entry.skill))
              .json,
          ),
      )
      .map((entry) => entry.skill);
    if (approved.length) {
      summary.refused.push(
        'a skill with an approval file would be voted again, which would make its approval stale; no call was made',
        ...approved.map(
          (skill) =>
            `${skill}: approval.json exists; to vote again, move approval.json and approval.md aside`,
        ),
      );
      return summary;
    }
    plan = {
      jobs,
      loaded,
      seats,
      writerModel: rubricWriterModel(config),
      done: jobs.length - pending.length,
      calls: pending.length,
      // One try per vote at its ceiling; a retry is booked by the ledger, which stops the job at max_usd.
      projected: pending.reduce(
        (sum, job) =>
          sum +
          ceilingOf(
            'judge',
            job.model,
            vote.buildPrompt({
              requestContext: job.requestContext,
              scenarioHint: job.rule.scenario_hint,
              outcome: job.rule.outcome,
            }),
            job.seat,
          ),
        0,
      ),
    };
    summary.skills = loaded.map((entry) => ({
      skill: entry.skill,
      rules: entry.loaded.data.rules.length,
    }));
  }
  Object.assign(summary, {
    done: plan.done,
    pending: plan.calls,
    calls: plan.calls,
    projected_usd: roundUsd(plan.projected),
  });
  log(
    `${step}: skills ${inputs.map((input) => input.skill).join(', ')}; ${plan.done} done, ${plan.calls} call(s) pending${step === 'vote' ? '' : ` at most (3 per ${step === 'rules' ? 'skill' : 'batch'})`}; reserved at most USD ${summary.projected_usd.toFixed(2)}`,
  );
  if (dryRun) {
    summary.status = 'dry-run';
    return summary;
  }
  if (!plan.calls) {
    try {
      if (step === 'vote')
        for (const entry of plan.loaded)
          writeVoteSummary({ layout, entry, plan, summary });
    } catch (error) {
      if (!(error instanceof extract.WriterWriteError)) throw error;
      summary.stop = {
        kind: 'io',
        message: redact(String(error.message), { maxChars: 400 }),
      };
      summary.status = 'stopped';
      summary.results = stoppedVoteResults();
      return summary;
    }
    summary.status = 'done';
    return summary;
  }

  let estimatedCalls = () => null;
  let runRedactor = redact;
  try {
    const spentSoFar = runUsdSoFar(layout);
    if (spentSoFar + plan.projected > config.max_usd) {
      summary.refused.push(
        `the projection USD ${plan.projected.toFixed(2)} (every pending call at the ledger's ceiling) on top of USD ${spentSoFar.toFixed(2)} already spent or reserved in run ${layout.runId} is above max_usd ${config.max_usd}; raise it to approve, or select fewer skills`,
      );
      return summary;
    }
    const credentials = await getCredentials(config);
    awsCredentials.assertFresh(credentials, { now, label: `the ${step} job` });
    const credentialGuard = {
      assertFresh: (label) =>
        awsCredentials.assertFresh(credentials, { now, label }),
    };
    runRedactor = createRedactor({
      literals: opencode.exportedSecrets(credentials),
    });
    const tracker = trackEstimatedCalls(
      createLedger({
        file: layout.ledgerFile,
        limits: {
          max_usd: config.max_usd,
          total_cap_usd: config.total_cap_usd,
        },
        runId: layout.runId,
        redact: runRedactor,
      }),
    );
    estimatedCalls = tracker.estimated;
    const callOptions = {
      judgeCall,
      ledger: tracker.ledger,
      config,
      credentialGuard,
      credentials,
    };
    const stamp = () => new Date(now());
    if (step === 'tasks') {
      const call = createCall({
        ...callOptions,
        callKind: 'writer',
        stage: tasksStep.STAGE,
        minTimeoutMs: tasksStep.TASKS_MIN_TIMEOUT_MS,
        maxOutputTokens: tasksStep.TASKS_MAX_OUTPUT_TOKENS,
      });
      const results = await tasksStep.runTasks({
        skills: plan.jobs,
        layout,
        call,
        concurrency: EXTRACT_CONCURRENCY,
        log: (line) => log(`  ${line}`),
        redactor: runRedactor,
        now: stamp,
        ...writer,
      });
      summary.results = results;
      summary.usd = roundUsd(results.usd);
      summary.status = results.failed.length ? 'partial' : 'done';
    } else if (step === 'rules') {
      const call = createCall({
        ...callOptions,
        callKind: 'writer',
        stage: extract.STAGE,
      });
      const results = await extract.runExtract({
        jobs: plan.jobs,
        layout,
        call,
        concurrency: EXTRACT_CONCURRENCY,
        log: (line) => log(`  ${line}`),
        redactor: runRedactor,
        now: stamp,
        ...writer,
      });
      summary.results = results;
      summary.usd = roundUsd(results.usd);
      summary.status = results.failed.length ? 'partial' : 'done';
    } else {
      const call = createCall({
        ...callOptions,
        callKind: 'judge',
        stage: vote.STAGE,
      });
      const results = await vote.runVotes({
        jobs: plan.jobs,
        call,
        widths: config.judge_concurrency_by_seat || {},
        defaultWidth: config.judge_concurrency,
        log: (line) => log(`  ${line}`),
        redactor: runRedactor,
        now: stamp,
        ...writer,
      });
      // Recorded before the summary files are written, so a failed write still reports what was paid.
      summary.results = results;
      summary.usd = roundUsd(results.usd);
      const totals = plan.loaded.map(
        (entry) => writeVoteSummary({ layout, entry, plan, summary }).totals,
      );
      summary.results = {
        ...results,
        kept: totals.reduce((sum, total) => sum + total.kept, 0),
        dropped: totals.reduce((sum, total) => sum + total.dropped, 0),
        pending: totals.reduce((sum, total) => sum + total.pending, 0),
      };
      summary.usd = roundUsd(results.usd);
      summary.status =
        summary.results.pending || results.failed.length ? 'partial' : 'done';
    }
  } catch (error) {
    const stop =
      error instanceof extract.WriterWriteError
        ? {
            kind: 'io',
            message: runRedactor(String(error.message), { maxChars: 400 }),
          }
        : stopFor(error, runRedactor);
    if (!stop) throw error;
    summary.stop = stop;
    summary.status = 'stopped';
    if (error.partial) {
      summary.results = error.partial;
      summary.usd = roundUsd(error.partial.usd);
    }
    // A stop leaves the rule counts unknown; the keys stay, so every last line of `vote` has the same shape.
    if (step === 'vote') summary.results = stoppedVoteResults(summary.results);
    // Votes made before the stop still count: the summary files show them. When the stop is a write that failed,
    // these writes may fail too; the stop is still reported.
    if (step === 'vote')
      for (const entry of plan.loaded)
        try {
          writeVoteSummary({ layout, entry, plan, summary });
        } catch (writeError) {
          if (!(writeError instanceof extract.WriterWriteError))
            throw writeError;
          summary.warnings.push(
            `${entry.skill}: vote.json was not written: ${writeError.message}`,
          );
        }
  }
  summary.estimated = estimatedCalls();
  if (summary.estimated)
    log(`${step}: ${estimatedCallsLine(summary.estimated)}`);
  return summary;
}

/**
 * The plan of the tasks step, or null when the job is refused (the reasons are in `summary.refused`). Each skill must
 * load (rules-tasks.js loadForTasks) and be approved; the approval files are written for a skill that has none, then
 * the job waits for the owner. A dry run writes nothing, so it reports a missing approval and goes on.
 */
function planTasks({ layout, config, inputs, dryRun, ceilingOf, summary }) {
  const model = rubricWriterModel(config);
  const problems = [];
  const waiting = [];
  const entries = [];
  for (const { skill, skillMd } of inputs) {
    let input;
    try {
      input = tasksStep.loadForTasks({
        layout,
        skill,
        skillMd,
        targetSections: config.target_sections || {},
      });
    } catch (error) {
      if (!(error instanceof tasksStep.TaskInputError)) throw error;
      problems.push(
        ...error.problems
          .slice(0, LISTED_PROBLEMS)
          .map((problem) => `${skill}: ${problem}`),
      );
      continue;
    }
    const pendingBatches = tasksStep.BATCHES.filter(
      (batch) => tasksStep.batchState(layout, skill, batch) === 'pending',
    );
    // A written batch must be readable and made from these rules: a later batch reads it, and a run trusts it as done.
    const batchProblems = tasksStep.BATCHES.filter(
      (batch) => !pendingBatches.includes(batch),
    )
      .map((batch) => tasksStep.batchProblem(layout, input, batch))
      .filter(Boolean);
    if (batchProblems.length) {
      problems.push(...batchProblems.map((problem) => `${skill}: ${problem}`));
      continue;
    }
    if (pendingBatches.length) {
      try {
        if (!dryRun)
          approval.ensureApproval({ layout, skill, summary: input.votes });
        approval.assertApproved({ layout, skill, summary: input.votes });
      } catch (error) {
        if (error instanceof extract.WriterWriteError) {
          summary.stop = {
            kind: 'io',
            message: redact(String(error.message), { maxChars: 400 }),
          };
          summary.status = 'stopped';
          return null;
        }
        if (!(error instanceof approval.ApprovalError)) throw error;
        // A dry run writes nothing, so a missing or unapproved list is only a warning there; any other problem is
        // refused as a real run would refuse it.
        if (
          error.pending ||
          (dryRun && /no approval\.json/.test(error.message))
        )
          waiting.push(error.message);
        else problems.push(error.message);
        if (!dryRun) continue;
      }
    }
    entries.push({ skill, input, model, pendingBatches });
  }
  if (problems.length) {
    summary.refused.push(
      'a skill cannot get tasks; no call was made',
      ...problems,
    );
    return null;
  }
  // A skill that waits for the owner is left out; the others run. With nothing else to write, the job is refused.
  if (
    waiting.length &&
    !dryRun &&
    !entries.some((entry) => entry.pendingBatches.length)
  ) {
    summary.refused.push(
      'the owner must approve the flagged rules first; no call was made',
      ...waiting,
    );
    return null;
  }
  for (const message of waiting)
    summary.warnings.push(dryRun ? message : `left out: ${message}`);
  // Every pending batch at its worst: ATTEMPTS calls at the largest repair prompt. A second batch's list of first-batch
  // situations is not known yet, so it is priced at its largest size.
  const avoidAllowance = 'x'.repeat(tasksStep.AVOID_LIST_MAX_BYTES);
  const worstOf = (entry, batch) => {
    const prompt = `${tasksStep.buildPrompt(entry.input, { batch })}${batch === tasksStep.BATCHES[0] ? '' : avoidAllowance}`;
    const repair = `${prompt}${'x'.repeat(tasksStep.REPAIR_ALLOWANCE_BYTES)}`;
    return (
      ceilingOf(
        'writer',
        model,
        prompt,
        undefined,
        tasksStep.TASKS_MAX_OUTPUT_TOKENS,
      ) +
      (tasksStep.ATTEMPTS - 1) *
        ceilingOf(
          'writer',
          model,
          repair,
          undefined,
          tasksStep.TASKS_MAX_OUTPUT_TOKENS,
        )
    );
  };
  const tooLong = [];
  for (const entry of entries) {
    const bytes =
      Buffer.byteLength(
        tasksStep.buildPrompt(entry.input, { batch: tasksStep.BATCHES[0] }),
        'utf8',
      ) +
      tasksStep.AVOID_LIST_MAX_BYTES +
      tasksStep.REPAIR_ALLOWANCE_BYTES;
    if (bytes > opencode.MAX_PROMPT_BYTES)
      tooLong.push(
        `${entry.skill}: the task prompt is too long for a call (${bytes} bytes with the repair allowance, above the ${opencode.MAX_PROMPT_BYTES}-byte limit)`,
      );
  }
  if (tooLong.length) {
    summary.refused.push(...tooLong);
    return null;
  }
  const pending = entries.flatMap((entry) =>
    entry.pendingBatches.map((batch) => ({ entry, batch })),
  );
  summary.skills = entries.map((entry) => ({
    skill: entry.skill,
    pending: entry.pendingBatches,
  }));
  return {
    jobs: entries.filter((entry) => entry.pendingBatches.length),
    done: entries.length * tasksStep.BATCHES.length - pending.length,
    calls: pending.length * tasksStep.ATTEMPTS,
    projected: pending.reduce(
      (sum, { entry, batch }) => sum + worstOf(entry, batch),
      0,
    ),
  };
}

module.exports = {
  EXTRACT_CONCURRENCY,
  EXTRACT_MIN_TIMEOUT_MS,
  VOTE_SEATS,
  readSkills,
  runWriter,
};
