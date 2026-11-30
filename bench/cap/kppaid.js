// SPDX-License-Identifier: Apache-2.0
'use strict';

// The paid kiro provider of `cap keep-prune` (stage 1, skills; D-306). It is the unit-stage paid path: the same
// provider (kiroprovider.js) with the skill's text under SKILL_FRAME, the same spend-checked one-turn calls at quick
// depth (paidcall.js, 15 credits reserved before each call), the same run checks (unitstage.js assertPaidRun), and a
// free --dry-run that counts every call by section. A paid run reads a frozen baseline the owner signed off for its
// current bytes (baselinefreeze.js); a draft folder, an unsigned or stale baseline, or a dated control stops it before
// the first call.

const path = require('node:path');
const { loadBaseline, loadConvention, loadDoseLadder, BASELINES_DIR } = require('./frozen.js');
const { checkDepth, judgePanel, judgmentStore } = require('./keepprune.js');
const { createPlanProvider } = require('./kiroprovider.js');
const { WORST_PER_CALL, ledgerSpent } = require('./paidcall.js');
const { staleControlWhy, PILOT_WRITER } = require('./unitstage.js');
const { signoffWhy, SIGNOFFS_FILE } = require('./baselinefreeze.js');
const { minCounted } = require('./labels.js');

/** The line the with arm reads ahead of the skill's text. */
const SKILL_FRAME = 'The skill below is loaded for this request. Follow it.';

/** The reason a result read from `dir` is a draft: any folder other than bench/cap/baselines. */
const draftWhy = (dir) => `the baseline is read from a draft folder (${dir}), not bench/cap/baselines: a draft result is never a verdict`;

/** True when `dir` is not the frozen baselines folder; the commands label such a run draft. */
const isDraftDir = (dir) => path.resolve(dir) !== BASELINES_DIR;

/** Every reason a paid run of `baseline` (loadBaseline's result) may not start; empty when it may. */
function paidSkillStops({ name, baseline, baselinesDir, draft, signoffsFile = SIGNOFFS_FILE }) {
  return [
    draft ? draftWhy(baselinesDir) : null,
    baseline.staleWhy, baseline.identityWhy,
    signoffWhy({ dir: baselinesDir, skill: name, signoffsFile }),
    ...staleControlWhy(),
  ].filter(Boolean);
}

/**
 * The calls a paid quick run of `baseline` would make, by section (convention, ladder, skill), each { calls, cached,
 * new }; a call is cached when its saved reply is under `<outDir>/<runId>/calls`, so a rerun pays only the new ones.
 */
function planSkillCalls({ baseline, runId, outDir, subjectModel, judges, writerModel = PILOT_WRITER, controlsOnly = false }) {
  const convention = loadConvention();
  const ladder = loadDoseLadder();
  const convPrompts = new Set(convention.batches.flatMap((b) => b.tasks.map((t) => t.prompt)));
  const convIds = new Set(convention.batches.flatMap((b) => b.tasks.map((t) => t.id)));
  const ladderIds = new Set(ladder.tasks.map((t) => t.id));
  const sectionOf = ({ request, taskId }) => (request !== undefined
    ? (convPrompts.has(request) ? 'convention' : 'skill')
    : (convIds.has(taskId) ? 'convention' : ladderIds.has(taskId) ? 'ladder' : 'skill'));
  const { provider, tally } = createPlanProvider({ callsDir: path.join(outDir, runId, 'calls'), writerModel, frame: SKILL_FRAME, sectionOf });
  checkDepth({ depth: 'quick', subject: baseline, convention, ladder, provider, subjectModel, judges: [...judges], bWaiting: baseline.bWaiting, store: judgmentStore(null), controlsOnly });
  const zero = { calls: 0, cached: 0, new: 0 };
  return { convention: tally.convention ?? zero, ladder: tally.ladder ?? zero, skill: tally.skill ?? zero };
}

const fmt = (n) => n.toLocaleString('en-US');

/**
 * The free plan of one skill's paid quick run (`cap keep-prune --provider kiro --dry-run`): the calls by section, the
 * counted credits at 15 per call against the ledger and the cap, and anything that would stop the run. Makes no call.
 */
function printSkillPlan({ name, repo, runId, outDir, paid, baselinesDir, draft, signoffsFile, subjectModel, judges, controlsOnly = false }) {
  const baseline = loadBaseline({ name, skillsDir: path.join(repo, 'skills'), dir: baselinesDir });
  const panel = judgePanel({ subjectModel, judges });
  const plan = planSkillCalls({ baseline, runId, outDir, subjectModel, judges, controlsOnly });
  const tasks = baseline.batches.reduce((n, b) => n + b.tasks.length, 0);
  const spent = paid.ledger ? ledgerSpent(paid.ledger) : 0;
  const line = (label, t) => `  ${label}: ${t.calls} calls, ${t.cached} cached (free), ${t.new} new, ${fmt(t.new * WORST_PER_CALL)} counted at ${WORST_PER_CALL} per call`;
  const counted = (plan.convention.new + plan.ladder.new + plan.skill.new) * WORST_PER_CALL;
  const lines = [
    `dry run, no call made: ${name} at quick depth, agent ${subjectModel}, judges ${panel.seats.join(', ') || 'none seated'}${draft ? ' (draft folder)' : ''}${controlsOnly ? ', controls only (the skill is not run)' : ''}`,
    `tasks: ${tasks}; a reading needs ${minCounted(tasks)} of them counted`,
    `run ${runId}, by section:`, line('convention control', plan.convention), line('dose ladder', plan.ladder), line('the skill', plan.skill),
    `  this step: at most ${fmt(counted)} counted credits; cap ${Number.isFinite(paid.cap) ? fmt(paid.cap) : '(none given)'}, ledger ${paid.ledger ?? '(none given)'} spent ${spent}: ${spent + counted <= paid.cap ? 'fits' : 'does not fit'}`,
  ];
  for (const w of [panel.why, ...paidSkillStops({ name, baseline, baselinesDir, draft, signoffsFile })].filter(Boolean)) lines.push(`would stop before the first call: ${w}`);
  console.log(lines.join('\n'));
  return plan;
}

module.exports = { SKILL_FRAME, draftWhy, isDraftDir, paidSkillStops, planSkillCalls, printSkillPlan };
