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
 * removed. A committed baseline can be restored from git. Nothing is written when any skill has a problem, or when the
 * baselines do not match MANIFEST.json before the step (a file edited by hand would otherwise be approved in the new
 * manifest without review). After the files, MANIFEST.json is rewritten and the baselines are checked again. When a
 * write fails part way, every file is put back as it was (see writeAll). The step never commits: a person reviews the
 * diff and commits the baseline files and MANIFEST.json together.
 *
 * Records in bench/exclusions.json are keyed by batch name and task id, and task ids repeat across batches. A record
 * for a batch this step removes, or for rules-w1 or rules-w2 that names a task of this skill, may now point at no task
 * or at a different one, so the step warns about it; the owner decides whether the record still applies.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { loadExclusions } = require('./baseline');
const { verifyBaselines, writeManifest } = require('./baseline-manifest');
const { FormatError } = require('./formats');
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

/** The task ids of a task file's text, or [] when it is not a task file this step can read. */
function taskIdsOf(text) {
  try {
    const scenarios = JSON.parse(text).scenarios;
    return Array.isArray(scenarios)
      ? scenarios.map((scenario) => scenario && scenario.id)
      : [];
  } catch {
    return [];
  }
}

/**
 * Warnings about exclusion records that this step makes stale: a record for a removed batch, or for a batch it writes,
 * that names a task id this skill had or now has in that batch.
 */
function exclusionWarnings({ exclusions, dir, existing, files, remove }) {
  const idsByBatch = new Map();
  const addIds = (name, text, removed) => {
    const match = /^tasks-(.+)\.json$/.exec(name);
    if (!match || name.endsWith('.buckets.json')) return;
    const entry = idsByBatch.get(match[1]) || { ids: new Set(), removed };
    for (const id of taskIdsOf(text)) entry.ids.add(id);
    idsByBatch.set(match[1], entry);
  };
  for (const name of existing)
    addIds(
      name,
      fs.readFileSync(path.join(dir, name), 'utf8'),
      remove.includes(name),
    );
  for (const file of files) addIds(file.name, file.text, false);
  const warnings = [];
  for (const [batch, { ids, removed }] of idsByBatch)
    for (const record of exclusions.batches[batch]?.scenarios || [])
      if (ids.has(record.id))
        warnings.push(
          removed
            ? `bench/exclusions.json leaves out ${record.id} of batch ${batch}, which this step removes; remove the record`
            : `bench/exclusions.json leaves out ${record.id} of batch ${batch}, and this step writes new tasks there; check that the record still applies`,
        );
  return warnings;
}

/**
 * The baseline of one skill, built and checked but not written: { skill, files: [{ name, text }], remove: [name],
 * replaced, warnings }. Throws a list of problems as { problems } when the skill cannot get one.
 */
function prepareSkill({
  layout,
  skill,
  replace,
  skillsVersion,
  targetSections,
  exclusions = { batches: {} },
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
  const remove = existing.filter((name) => !names.has(name));
  return {
    skill,
    files: emitted.files,
    remove,
    replaced: existing.length > 0,
    warnings: exclusionWarnings({
      exclusions,
      dir: layout.baselineDir(skill),
      existing,
      files: emitted.files,
      remove,
    }),
  };
}

/** Marks a system error from a write so the driver says "cannot write" and names `file`. */
function markWriting(error, file) {
  if (
    error instanceof Error &&
    typeof error.code === 'string' &&
    typeof error.syscall === 'string'
  ) {
    error.writing = true;
    error.path = file;
  }
  return error;
}

/**
 * Writes `files` ([{ file, text }]) as a set: each text goes to a temporary file beside its target, and only then are
 * all renamed into place, so a full disk leaves every file as it was.
 */
function writeFiles(files) {
  const temporaries = [];
  let target = null;
  try {
    for (const { file, text } of files) {
      target = file;
      const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
      temporaries.push(temporary);
      fs.writeFileSync(temporary, text, { flag: 'wx' });
    }
    files.forEach(({ file }, index) => {
      target = file;
      fs.renameSync(temporaries[index], file);
    });
  } catch (error) {
    for (const temporary of temporaries) fs.rmSync(temporary, { force: true });
    throw markWriting(error, target);
  }
}

/**
 * Writes the prepared baselines and the manifest. Renames cannot be one transaction, so when any step fails every
 * file is put back from its old text (a file that did not exist is removed, and so is a folder this step made), one at
 * a time, so one that cannot be put back does not keep the others from it. The error thrown is the first failure; when
 * a file could not be put back, its `hint` names it and the repair, which the driver prints (describeFailure).
 * `writeSet` is writeFiles and `writeManifestFile` is writeManifest (tests replace them).
 */
function writeAll({ layout, prepared, writeSet, writeManifestFile }) {
  const readOld = (file) =>
    fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const newFiles = [];
  const removals = [];
  const madeDirs = [];
  for (const entry of prepared) {
    const dir = layout.baselineDir(entry.skill);
    if (!fs.existsSync(dir)) madeDirs.push(dir);
    for (const file of entry.files)
      newFiles.push({ file: path.join(dir, file.name), text: file.text });
    for (const name of entry.remove) removals.push(path.join(dir, name));
  }
  const originals = [
    ...newFiles.map(({ file }) => file),
    ...removals,
    layout.manifestFile,
  ].map((file) => ({ file, text: readOld(file) }));
  try {
    for (const dir of madeDirs)
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (error) {
        throw markWriting(error, dir);
      }
    writeSet(newFiles);
    for (const file of removals)
      try {
        fs.rmSync(file);
      } catch (error) {
        throw markWriting(error, file);
      }
    writeManifestFile(layout);
  } catch (error) {
    // Every step above writes, so a system error from any of them is a write failure.
    if (error instanceof Error && !error.writing)
      markWriting(error, error.path);
    const notRestored = [];
    for (const original of originals)
      try {
        if (original.text === null) fs.rmSync(original.file, { force: true });
        else if (readOld(original.file) !== original.text) writeSet([original]);
      } catch {
        notRestored.push(original.file);
      }
    for (const dir of madeDirs)
      try {
        fs.rmdirSync(dir);
      } catch {
        if (fs.existsSync(dir)) notRestored.push(dir);
      }
    if (notRestored.length && error instanceof Error)
      error.hint = `these files could not be put back: ${notRestored.join(', ')}; run git checkout -- bench/baselines (delete the folder of a new skill), then baseline-manifest.js check`;
    throw error;
  }
}

/**
 * Builds and writes the baselines of `skills`. Options: layout, skills, replace, dryRun, skillsVersion (the skills
 * commit, or a label), targetSections, and writeSet and writeManifestFile (see writeAll). Returns { ok, problems,
 * warnings, skills: [{ skill, files, removed, replaced }], manifest } where manifest is "refreshed", "not written" (dry
 * run) or "unchanged" (refused). `skills` lists only the skills written, or those a dry run would write.
 */
function finishBaselines({
  layout,
  skills,
  replace = false,
  dryRun = false,
  skillsVersion,
  targetSections = {},
  writeSet = writeFiles,
  writeManifestFile = writeManifest,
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
  // A malformed exclusions file is a problem here, as it is in plan, so its warnings are never silently skipped.
  let exclusions;
  try {
    exclusions = loadExclusions(layout);
  } catch (error) {
    if (!(error instanceof FormatError)) throw error;
    result.problems.push(
      ...error.errors
        .slice(0, LISTED_PROBLEMS)
        .map((message) => `exclusions.json: ${message}`),
    );
    return result;
  }
  const prepared = [];
  for (const skill of skills)
    try {
      prepared.push(
        prepareSkill({
          layout,
          skill,
          replace,
          skillsVersion,
          targetSections,
          exclusions,
        }),
      );
    } catch (error) {
      if (!error.problems) throw error;
      result.problems.push(
        ...error.problems.map((problem) => `${skill}: ${problem}`),
      );
    }
  if (result.problems.length) return result;
  const listed = prepared.map((entry) => ({
    skill: entry.skill,
    files: entry.files.map((file) => file.name),
    removed: entry.remove,
    replaced: entry.replaced,
  }));
  const exclusionNotes = prepared.flatMap((entry) =>
    entry.warnings.map((warning) => `${entry.skill}: ${warning}`),
  );
  if (dryRun) {
    result.ok = true;
    result.skills = listed;
    result.warnings.push(...exclusionNotes);
    result.manifest = 'not written';
    return result;
  }
  writeAll({ layout, prepared, writeSet, writeManifestFile });
  result.skills = listed;
  result.warnings.push(...exclusionNotes);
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
  writeFiles,
};
