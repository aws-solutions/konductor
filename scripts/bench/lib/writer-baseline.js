// SPDX-License-Identifier: Apache-2.0
/**
 * The last step of the rules writer: turns a skill's writer files into its committed baseline. Offline: no model, AWS
 * or network call, nothing spent.
 *
 * For each skill it reads the writer files under bench/out/writer/<skill>/ (rules.json, vote.json, the approval and the
 * two task batches) and checks them as the tasks job does: a vote of these exact rules, a current approval, and both
 * batches written from these rules and this vote. It then builds the baseline with rules-baseline.js emitBaseline,
 * which runs the rule and task checks again and the readers' own validators, and refuses anything they reject.
 *
 * The files go to bench/baselines/<skill>/:
 *
 *   rules.json                                 the rules
 *   tasks-rules-w1.json, tasks-rules-w1.buckets.json   the first batch
 *   tasks-rules-w2.json, tasks-rules-w2.buckets.json   the second batch
 *
 * A skill that already has a baseline is refused unless `replace` is set; then the files of its old batches are
 * removed. The files are tracked by git, so a replaced baseline can be restored from git. Nothing is written when any
 * skill has a problem, or when the baselines do not match MANIFEST.json before the step (a file edited by hand would
 * otherwise be approved in the new manifest without review). After the files, MANIFEST.json is rewritten and the
 * baselines are checked again. The step never commits: a person reviews the diff and commits the baseline files and
 * MANIFEST.json together.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { verifyBaselines, writeManifest } = require('./baseline-manifest');
const { isControlName } = require('./layout');
const approval = require('./rules-approval');
const { EmitError, emitBaseline } = require('./rules-baseline');
const tasksStep = require('./rules-tasks');

/** The baseline batch name of each writer batch. */
const BASELINE_BATCH = Object.freeze({ w1: 'rules-w1', w2: 'rules-w2' });
const LISTED_PROBLEMS = 10;

/** The files a skill's baseline folder holds now (rules.json and the task files), sorted. */
function baselineFilesOf(layout, skill) {
  const dir = layout.baselineDir(skill);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name === 'rules.json' || /^tasks-.+\.json$/.test(name))
    .sort();
}

/**
 * The baseline of one skill, built and checked but not written: { skill, files: [{ name, text }], remove: [name],
 * replaced }. Throws a list of problems as { problems } when the skill cannot get one.
 */
function prepareSkill({
  layout,
  skill,
  replace,
  skillsVersion,
  targetSections,
}) {
  const fail = (problems) => {
    const error = new Error(problems.join('; '));
    error.problems = problems.slice(0, LISTED_PROBLEMS);
    throw error;
  };
  if (isControlName(skill))
    fail([
      "a control skill's baseline is written by hand and committed; the writer does not make it",
    ]);
  const skillMdFile = layout.skillMd(skill);
  if (!fs.existsSync(skillMdFile)) fail([`no SKILL.md at ${skillMdFile}`]);
  const skillMd = fs.readFileSync(skillMdFile, 'utf8');
  let input;
  try {
    input = tasksStep.loadForTasks({ layout, skill, skillMd, targetSections });
    approval.assertApproved({ layout, skill, summary: input.votes });
  } catch (error) {
    if (
      !(error instanceof tasksStep.TaskInputError) &&
      !(error instanceof approval.ApprovalError)
    )
      throw error;
    fail(error.problems);
  }
  const problems = [];
  for (const batch of tasksStep.BATCHES) {
    if (tasksStep.batchState(layout, skill, batch) !== 'done')
      problems.push(`tasks/${batch}.json is not written; run the tasks job`);
    else {
      const problem = tasksStep.batchProblem(layout, input, batch);
      if (problem) problems.push(problem);
    }
  }
  if (problems.length) fail(problems);
  const batches = tasksStep.BATCHES.map((batch) => {
    const written = tasksStep.readBatch(layout, skill, batch);
    return {
      batch: BASELINE_BATCH[batch],
      tasks: written.tasks,
      model: written.model,
      skillsVersion,
      generatedAt: written.generated_at,
    };
  });
  let emitted;
  try {
    emitted = emitBaseline({
      skill,
      skillMd,
      rules: input.rules,
      votes: input.votes,
      batches,
      policy: input.policy,
    });
  } catch (error) {
    if (!(error instanceof EmitError)) throw error;
    fail(error.problems);
  }
  const existing = baselineFilesOf(layout, skill);
  if (existing.length && !replace)
    fail([
      `bench/baselines/${skill}/ already has a baseline (${existing.length} files); pass --replace to replace it`,
    ]);
  const names = new Set(emitted.files.map((file) => file.name));
  return {
    skill,
    files: emitted.files,
    remove: existing.filter((name) => !names.has(name)),
    replaced: existing.length > 0,
    dropped: emitted.dropped,
  };
}

/** Writes `text` to `file` through a temporary file in the same folder, so a reader never sees half a file. */
function writeFileAtomic(file, text) {
  const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(temporary, text, { flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    error.writing = true;
    error.path = file;
    throw error;
  }
}

/**
 * Builds and writes the baselines of `skills`. Options: layout, skills, replace, dryRun, skillsVersion (the skills
 * commit, or a label), targetSections. Returns { ok, problems, warnings, skills: [{ skill, files, removed, replaced }],
 * manifest } where manifest is "refreshed", "not written" (dry run) or "unchanged" (refused).
 */
function finishBaselines({
  layout,
  skills,
  replace = false,
  dryRun = false,
  skillsVersion,
  targetSections = {},
}) {
  const result = {
    ok: false,
    problems: [],
    warnings: [],
    skills: [],
    manifest: 'unchanged',
  };
  if (typeof skillsVersion !== 'string' || !skillsVersion.trim())
    throw new TypeError(
      'finishBaselines: skillsVersion must name the skills checkout',
    );
  const before = verifyBaselines(layout);
  if (before.problems.length) {
    result.problems.push(
      'the baselines do not match MANIFEST.json before this step; run baseline-manifest.js check and fix that first',
      ...before.problems.slice(0, LISTED_PROBLEMS),
    );
    return result;
  }
  const prepared = [];
  for (const skill of skills)
    try {
      prepared.push(
        prepareSkill({ layout, skill, replace, skillsVersion, targetSections }),
      );
    } catch (error) {
      if (!error.problems) throw error;
      result.problems.push(
        ...error.problems.map((problem) => `${skill}: ${problem}`),
      );
    }
  result.skills = prepared.map((entry) => ({
    skill: entry.skill,
    files: entry.files.map((file) => file.name),
    removed: entry.remove,
    replaced: entry.replaced,
  }));
  if (result.problems.length) return result;
  if (dryRun) {
    result.ok = true;
    result.manifest = 'not written';
    return result;
  }
  for (const entry of prepared) {
    const dir = layout.baselineDir(entry.skill);
    fs.mkdirSync(dir, { recursive: true });
    for (const file of entry.files)
      writeFileAtomic(path.join(dir, file.name), file.text);
    for (const name of entry.remove) fs.rmSync(path.join(dir, name));
  }
  writeManifest(layout);
  result.manifest = 'refreshed';
  const after = verifyBaselines(layout);
  // The check covers every baseline; only the warnings about the skills this step wrote are its own.
  result.warnings.push(
    ...after.warnings.filter((warning) =>
      skills.some((skill) => warning.startsWith(`${skill}:`)),
    ),
  );
  if (after.problems.length) {
    result.problems.push(
      'the baselines were written but do not pass the check; review the diff before committing',
      ...after.problems.slice(0, LISTED_PROBLEMS),
    );
    return result;
  }
  result.ok = true;
  return result;
}

module.exports = {
  BASELINE_BATCH,
  baselineFilesOf,
  prepareSkill,
  finishBaselines,
};
