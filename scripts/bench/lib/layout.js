// SPDX-License-Identifier: Apache-2.0
/**
 * Where everything lives, in one place:
 *
 *   skills/<skill>/SKILL.md                       the skill under test (read only)
 *   agents/*.agent-spec.json                      agents that declare skills (read only)
 *   bench/config.json                             the settings, copied from bench/config.example.json (git-ignored)
 *   bench/exclusions.json                         committed exclusion decisions
 *   bench/baselines/MANIFEST.json                 hash of every baseline file
 *   bench/baselines/<skill>/rules.json            frozen rules
 *   bench/baselines/<skill>/tasks-<batch>.json    frozen tasks, one file per batch
 *   bench/baselines/<skill>/tasks-<batch>.buckets.json
 *   bench/out/ledger.jsonl                        spend ledger, shared by every run (git-ignored); a stub run
 *                                                 keeps its own in bench/out/<run-id>/ (stub-provider.js)
 *   bench/out/<run-id>/report.json, report.md     run output (git-ignored)
 *   bench/out/<run-id>/answers/<skill>/<batch>/<task>.<with|without>.json
 *   bench/out/<run-id>/raw/<skill>/<batch>/<task>.<with|without>/raw.jsonl     subject event log
 *   bench/out/<run-id>/checklists/<skill>/<batch>/<task>.json              request-only checklist
 *   bench/out/<run-id>/judgments/<items|outcome>/<skill>/<batch>/<task>.<seat>.<with|without>.json
 *   bench/out/<run-id>/jobs/<job>.<skills>.log, .pid               job logs and pid files (job-dir.js)
 *
 * The controls belong to the benchmark, not to the skills folder, so no installer ships them:
 *
 *   scripts/bench/skills/<control>/SKILL.md            a control skill (CONTROL_SKILLS)
 *   scripts/bench/controls/<control>/rules.json, tasks-<batch>.json, tasks-<batch>.buckets.json
 *                                                       its baseline, in the same formats as any baseline
 *   scripts/bench/controls/dose-ladder-v1.json          the dose ladder (dose-ladder.js)
 *
 * For a control skill, skillDir, skillMd and baselineDir point there; every other path is the same as for a skill.
 * Both folders are under `root`, so a copy of the repository carries its own controls.
 *
 * The baseline, exclusions, ledger and report paths are fixed. The layout under
 * bench/out/<run-id>/ for answers, checklists and judgments is chosen here; code that writes those
 * files must use these helpers. Each answer is judged on its own, so a judgment file belongs to one arm: its
 * name holds the arm of the answer it scored. A seat name holds no "." and is lowercase (names.js),
 * so the file name of a judgment (<task>.<seat>.<arm>.json) belongs to exactly one (task, seat, arm), also
 * on a file system that ignores case. No name built here is longer than the 255-byte file name limit.
 *
 * Every name that becomes a path segment is checked, so a task id or run id cannot climb out of its folder.
 * The run id `ledger.jsonl` is refused: bench/out/ledger.jsonl is the spend ledger, so a run folder of that
 * name would be the ledger file itself.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { SAFE_SEGMENT, SEAT_NAME, BATCH_NAME } = require('./names');

/** A name or value the layout cannot turn into a path. `plan` reports it as a problem instead of crashing. */
class LayoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LayoutError';
  }
}

/** The checkout that holds scripts/bench/ (three levels above this file). */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_RUN_ID = 'default';
// Names in bench/out/ that belong to the layout, not to a run. Compared in lower case, because a file system
// that ignores case (macOS, Windows) would make "Ledger.jsonl" the ledger file as well.
const RESERVED_RUN_IDS = Object.freeze(['ledger.jsonl', 'ledger.jsonl.lock']);
const ARMS = Object.freeze(['with', 'without']);
/** `items` is reading B (the rules checklist), `outcome` is reading A (the request-only checklist). */
const SCALES = Object.freeze(['items', 'outcome']);
/**
 * The control skills and the agent each one runs under. A control skill is selected with --skills by name, like a
 * skill; no agent declares it, so the arms add it to the agent's `with` arm (arms.js). The list is fixed here, not
 * read from disk: every path below follows it, and the arm builder (arms.js isControlSkill) installs only a folder
 * with one of these names. A folder in scripts/bench/skills/ under any other name is ignored there and refused by
 * task assembly (tasks.js loadTaskSet), because the hashes and the staleness checks read skills/<name>/SKILL.md and
 * not the stray folder.
 */
const CONTROL_AGENTS = Object.freeze({ 'convention-control': 'k-developer' });
const CONTROL_SKILLS = Object.freeze(Object.keys(CONTROL_AGENTS));
const isControlName = (skill) => CONTROL_SKILLS.includes(skill);
const LADDER_FILE_NAME = 'dose-ladder-v1.json';

// The name rule is shared with the file-format validators (names.js), so a task id or batch name
// they accept is one this layout accepts.
function requireSafeSegment(description, value) {
  if (typeof value !== 'string' || !SAFE_SEGMENT.test(value)) {
    throw new LayoutError(
      `unsafe ${description} for a file name: ${JSON.stringify(value)}`,
    );
  }
  return value;
}
// A seat is also a path segment, but it may not hold "." (names.js): the judgment file name joins task, seat and
// arm with dots, and a dotted seat would let two different (task, seat) pairs build one file. It is also
// lowercase and short, so seats cannot collide by case and the file name stays under the length limit.
function requireSeat(value) {
  if (typeof value !== 'string' || !SEAT_NAME.test(value)) {
    throw new LayoutError(
      `unsafe seat for a file name: ${JSON.stringify(value)}`,
    );
  }
  return value;
}
function requireRunId(value) {
  requireSafeSegment('run id', value);
  const reserved = RESERVED_RUN_IDS.find(
    (name) => name === value.toLowerCase(),
  );
  if (reserved)
    throw new LayoutError(
      `run id ${JSON.stringify(value)} is reserved: bench/out/${reserved} is ${reserved.endsWith('.lock') ? "the spend ledger's lock file" : 'the spend ledger'}`,
    );
  return value;
}
function requireOneOf(description, value, allowed) {
  if (!allowed.includes(value))
    throw new LayoutError(
      `${description} must be one of ${allowed.join(', ')}, got ${JSON.stringify(value)}`,
    );
  return value;
}

/**
 * Paths for one repository root and one run. Nothing is read or created here except batches(). `skillsRoot` (default
 * `root`) is the checkout whose skills/ and agents/ the arms read, so a run can measure another commit's skill text
 * against the baselines and the bench code of `root` (run-sheet row 54). `onlyTasks`, when given, is the set of task
 * ids a run keeps (baseline.js loadBaseline drops the rest), for a pilot of a few tasks. `sharedRunId`, when given,
 * is the run whose `without` arm (answers, raw logs, judgments) and checklists this run reads and writes, so two runs
 * that differ only in the skill text share one control and one checklist per task, and the control is not paid twice.
 */
function createLayout({ root = REPO_ROOT, runId = DEFAULT_RUN_ID, skillsRoot = root, onlyTasks = null, sharedRunId = null, reportLabel = null, baselinesDir: baselinesOverride = null, contextFiles = null, readStaleRules = false } = {}) {
  // A labelled reading (config report_label, row 54e) writes report-<label>.json and .md beside the plain report.
  const reportStem = reportLabel === null ? 'report' : `report-${requireSafeSegment('report label', reportLabel)}`;
  const benchDir = path.join(root, 'bench');
  const baselinesDir = baselinesOverride === null ? path.join(benchDir, 'baselines') : baselinesOverride; // row 57: held-out
  const outDir = path.join(benchDir, 'out');
  const runDir = path.join(outDir, requireRunId(runId));
  if (sharedRunId !== null && requireRunId(sharedRunId) === runId)
    throw new LayoutError(`the shared run must be another run than ${JSON.stringify(runId)}`);
  const sharedDir = sharedRunId === null ? runDir : path.join(outDir, sharedRunId);
  // The folder an arm's files live in: the shared run's for the control (without), this run's for the skill arm.
  // The arm name itself is checked where the file name is built, after the other names, as before.
  const armRunDir = (arm) => (arm === 'without' ? sharedDir : runDir);
  const controlSkillsDir = path.join(root, 'scripts', 'bench', 'skills');
  const controlsDir = path.join(root, 'scripts', 'bench', 'controls');
  const baselineDir = (skill) =>
    path.join(
      isControlName(skill) ? controlsDir : baselinesDir,
      requireSafeSegment('skill', skill),
    );
  const skillDir = (skill) =>
    path.join(
      isControlName(skill) ? controlSkillsDir : path.join(skillsRoot, 'skills'),
      requireSafeSegment('skill', skill),
    );
  return Object.freeze({
    root,
    runId,
    skillsRoot,
    onlyTasks: onlyTasks ? Object.freeze([...onlyTasks]) : null,
    sharedRunId,
    // Row 57: context files for both arms' prompts (arms.js), and reading B on older rules (baseline.js read_b).
    contextFiles: contextFiles ? Object.freeze([...contextFiles]) : null, readStaleRules,
    skillsDir: path.join(skillsRoot, 'skills'),
    agentsDir: path.join(skillsRoot, 'agents'),
    benchDir,
    configFile: path.join(benchDir, 'config.json'),
    exclusionsFile: path.join(benchDir, 'exclusions.json'),
    baselinesDir,
    manifestFile: path.join(baselinesDir, 'MANIFEST.json'),
    outDir,
    ledgerFile: path.join(outDir, 'ledger.jsonl'),
    runDir,
    reportJson: path.join(runDir, `${reportStem}.json`),
    reportMd: path.join(runDir, `${reportStem}.md`),
    /** The private job folder: the logs and pid files of the jobs started for this run (job-dir.js). */
    jobsDir: path.join(runDir, 'jobs'),

    /** The benchmark's own control skills (arms.js controlSkillsDir) and their baselines, and the dose ladder. */
    controlSkillsDir,
    controlsDir,
    ladderFile: path.join(controlsDir, LADDER_FILE_NAME),

    skillDir,
    skillMd: (skill) => path.join(skillDir(skill), 'SKILL.md'),
    baselineDir,
    ...baselinePaths(baselineDir),
    ...runTaskPaths({ sharedDir, armRunDir }),
  });
}

/** `<base>/<kind>/<skill>/<batch>`, each name checked: the folder of one batch's files of one kind in a run. */
function taskTree(base, kind, skill, batch) {
  return path.join(base, kind, requireSafeSegment('skill', skill), requireSafeSegment('batch', batch));
}

/**
 * The files of a skill's baseline folder (`baselineDir(skill)`): its rules, a batch's tasks, buckets and kept trims,
 * and the list of its batches.
 */
function baselinePaths(baselineDir) {
  const batchFile = (skill, batch, stem, ext) => path.join(baselineDir(skill), `${stem}-${requireSafeSegment('batch', batch)}${ext}`);
  return {
    rulesFile: (skill) => path.join(baselineDir(skill), 'rules.json'),
    tasksFile: (skill, batch) => batchFile(skill, batch, 'tasks', '.json'),
    bucketsFile: (skill, batch) => batchFile(skill, batch, 'tasks', '.buckets.json'),
    // The trims of a batch (shared store): the task ids each kept. Absent when the batch was never trimmed.
    keptFile: (skill, batch) => batchFile(skill, batch, 'kept', '.json'),
    /** Batch names that have a task file in the skill's baseline folder, sorted. [] when there is no folder. A file whose name is not a valid batch name (`tasks--x.json`) is not a batch. */
    batches(skill) {
      let names;
      try {
        names = fs.readdirSync(baselineDir(skill));
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
      return names
        .map((fileName) => /^tasks-(.+)\.json$/.exec(fileName))
        .filter((match) => match && BATCH_NAME.test(match[1]))
        .map((match) => match[1])
        .sort();
    },
  };
}

/**
 * The per-task files of a run: answers, raw subject runs and judgments live in `armRunDir(arm)` (the shared run's folder
 * for the control arm), checklists in `sharedDir`.
 */
function runTaskPaths({ sharedDir, armRunDir }) {
  const taskFile = (taskId, arm, ext) => `${requireSafeSegment('task id', taskId)}.${requireOneOf('arm', arm, ARMS)}${ext}`;
  return {
    answerFile: (skill, batch, taskId, arm) => path.join(taskTree(armRunDir(arm), 'answers', skill, batch), taskFile(taskId, arm, '.json')),
    checklistFile: (skill, batch, taskId) => path.join(taskTree(sharedDir, 'checklists', skill, batch), `${requireSafeSegment('task id', taskId)}.json`),
    /** The folder of one subject run: its raw event log, and nothing else, so the secret sweep scans only that run. */
    subjectRunDir: (skill, batch, taskId, arm) => path.join(taskTree(armRunDir(arm), 'raw', skill, batch), taskFile(taskId, arm, '')),
    judgmentFile: (scale, skill, batch, taskId, seat, arm) => {
      const dir = path.join(armRunDir(arm), 'judgments', requireOneOf('scale', scale, SCALES), requireSafeSegment('skill', skill), requireSafeSegment('batch', batch));
      return path.join(dir, `${requireSafeSegment('task id', taskId)}.${requireSeat(seat)}.${requireOneOf('arm', arm, ARMS)}.json`);
    },
  };
}

module.exports = {
  REPO_ROOT,
  DEFAULT_RUN_ID,
  ARMS,
  SCALES,
  CONTROL_AGENTS,
  CONTROL_SKILLS,
  isControlName,
  LayoutError,
  createLayout,
};
