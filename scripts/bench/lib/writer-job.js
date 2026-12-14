// SPDX-License-Identifier: Apache-2.0
/**
 * The rules writer's two paid jobs, `rules` and `vote`, around rules-extract.js and rules-vote.js.
 *
 *   rules   one writer call per skill (the checklist writer's model, rubricWriterModel), plus up to 2 repair or
 *           retry calls, writes bench/out/writer/<skill>/rules.json
 *   vote    one judge call per rule and judge seat, writes the votes, vote.json and rule-list.md beside it
 *
 * Both are PAID unless --dry-run or the stub provider is used. The writer folder is shared by every run id: a skill's
 * rules and votes do not belong to one run, and the ledger still books each call under the run that made it.
 *
 * Order of work, the same for both:
 *   1. Control skills are refused: their rules are written by hand and committed with the bench.
 *   2. Every selected skill's SKILL.md is read. For `vote`, each rules.json is read and checked (rules-vote.js
 *      loadForVote): a rules file that fails a check, or was made from another SKILL.md, refuses the job before any
 *      call, because a seat would be shown a text that could reveal the skill.
 *   3. The projection (every pending call at the upper estimate, the p90, of its kind and model in the cost profile;
 *      for `rules` the worst case of all 3 calls per skill) must fit under max_usd with what the run has already spent
 *      or reserved. The ledger also refuses each call that would pass a limit.
 *   4. Fresh credentials are exported once, and every call checks they are more than 3 minutes from expiry.
 *
 * Results. `done`: every skill has its rules (rules), or every rule has a finished vote from every seat (vote).
 * `partial`: a skill has no passing reply after its attempts, or a vote failed; a rerun tries them again. `stopped`:
 * credentials, a spend stop, a ledger that cannot be used, or a systemic failure; finished files are kept.
 */
'use strict';

const fs = require('fs');

const awsCredentials = require('./aws-credentials');
const { rubricWriterModel } = require('./config');
const { callCost } = require('./cost-profile');
const { estimatedCallsLine, trackEstimatedCalls } = require('./jobs');
const { isControlName } = require('./layout');
const { createLedger, readLedger } = require('./ledger');
const opencode = require('./opencode');
const { createRedactor, redact } = require('./redact');
const { bookedUsd } = require('./request-checklist');
const extract = require('./rules-extract');
const vote = require('./rules-vote');
const { stopFor } = require('./checklist-job');

/** Skills whose rules are extracted at once. Each holds one opencode process. */
const EXTRACT_CONCURRENCY = 2;
const LISTED_PROBLEMS = 10;

const roundUsd = (usd) => Number(Number(usd || 0).toFixed(4));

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
    if (!skillMd.trim()) problems.push(`${skill}: no SKILL.md text at ${file}`);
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
}) {
  return async (job, attempt, prompt, meta) => {
    const modelId = job.model;
    const result = await judgeCall({
      ledger,
      config,
      modelId,
      prompt,
      label: `${stage} ${job.skill}${job.rule ? ` ${job.rule.id} ${job.seat}` : ''} #${attempt}${meta && meta.repair ? ' repair' : ''}`,
      timeoutMs: config.judge_timeout_ms,
      callKind,
      ...(job.seat ? { seat: job.seat } : {}),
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
 * Runs a writer job. Options: layout, config, skills, step ('rules' or 'vote'), dryRun, log, judgeCall,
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
  if (step !== 'rules' && step !== 'vote')
    throw new TypeError(
      `runWriter: step must be rules or vote, got ${JSON.stringify(step)}`,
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

  // ---- what is pending, and what it costs at the upper estimate
  let plan;
  if (step === 'rules') {
    const model = rubricWriterModel(config);
    const p90 = callCost(config, 'writer', model).p90;
    const jobs = inputs.map((input) => ({ ...input, model }));
    const pending = jobs.filter(
      (job) => extract.skillState(layout, job.skill) === 'pending',
    );
    plan = {
      jobs: pending,
      done: jobs.length - pending.length,
      calls: pending.length * extract.ATTEMPTS,
      projected: pending.length * extract.ATTEMPTS * p90,
    };
    summary.skills = jobs.map((job) => ({
      skill: job.skill,
      state: extract.skillState(layout, job.skill),
    }));
  } else {
    const seats = vote.seatsOf(config);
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
    plan = {
      jobs,
      loaded,
      seats,
      done: jobs.length - pending.length,
      calls: pending.length,
      projected: pending.reduce(
        (sum, job) => sum + callCost(config, 'judge', job.model).p90,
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
    `${step}: skills ${inputs.map((input) => input.skill).join(', ')}; ${plan.done} done, ${plan.calls} call(s) pending${step === 'rules' ? ' at most (3 per skill)' : ''}; upper estimate USD ${summary.projected_usd.toFixed(2)}`,
  );
  if (dryRun) {
    summary.status = 'dry-run';
    return summary;
  }
  if (!plan.calls) {
    if (step === 'vote')
      for (const entry of plan.loaded)
        vote.writeSummary({
          layout,
          skill: entry.skill,
          loaded: entry.loaded,
          seats: plan.seats,
        });
    summary.status = 'done';
    return summary;
  }

  let estimatedCalls = () => null;
  let runRedactor = redact;
  try {
    const spentSoFar = runUsdSoFar(layout);
    if (spentSoFar + plan.projected > config.max_usd) {
      summary.refused.push(
        `the upper estimate USD ${plan.projected.toFixed(2)} on top of USD ${spentSoFar.toFixed(2)} already spent or reserved in run ${layout.runId} is above max_usd ${config.max_usd}; raise it to approve, or select fewer skills`,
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
    if (step === 'rules') {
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
      const totals = plan.loaded.map(
        (entry) =>
          vote.writeSummary({
            layout,
            skill: entry.skill,
            loaded: entry.loaded,
            seats: plan.seats,
          }).totals,
      );
      summary.results = {
        ...results,
        kept: totals.reduce((sum, total) => sum + total.kept, 0),
        dropped: totals.reduce((sum, total) => sum + total.dropped, 0),
        pending: totals.reduce((sum, total) => sum + total.pending, 0),
      };
      summary.usd = roundUsd(results.usd);
      summary.status = summary.results.pending ? 'partial' : 'done';
    }
  } catch (error) {
    const stop = stopFor(error, runRedactor);
    if (!stop) throw error;
    summary.stop = stop;
    summary.status = 'stopped';
    if (error.partial) {
      summary.results = error.partial;
      summary.usd = roundUsd(error.partial.usd);
    }
    // Votes made before the stop still count: the summary files show them.
    if (step === 'vote')
      for (const entry of plan.loaded)
        vote.writeSummary({
          layout,
          skill: entry.skill,
          loaded: entry.loaded,
          seats: plan.seats,
        });
  }
  summary.estimated = estimatedCalls();
  if (summary.estimated)
    log(`${step}: ${estimatedCallsLine(summary.estimated)}`);
  return summary;
}

module.exports = { EXTRACT_CONCURRENCY, readSkills, runWriter };
