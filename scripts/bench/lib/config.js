// SPDX-License-Identifier: Apache-2.0
/**
 * Benchmark settings, read from a settings file:
 *
 *   1. a settings file: bench/config.json (`defaultFile`, usually layout.configFile), or the file named by `file`
 *   2. `overrides`, an object of the same shape (the command line passes --max-usd this way); later wins
 *
 * The committed bench/config.example.json holds every setting at its default value. A person copies it to
 * bench/config.json (git-ignored) and edits it. With no settings file the load is refused with the `cp` command.
 *
 * The known settings are the key structure of this package's own bench/config.example.json, not of the `--root`
 * repository. The settings file must have every known setting: a missing one is refused by name, and so is a
 * setting the example does not have, so a typo cannot pass silently. In overrides, objects merge key by key and
 * arrays replace. `models.judges`, `judge_timeout_ms_by_seat`, `judge_max_output_tokens_by_seat` and
 * `judge_concurrency_by_seat` are open maps: they may hold any key, and in overrides a key set to null is removed.
 * `judge_max_output_tokens` is one number for every judge; `judge_max_output_tokens_by_seat` gives the seats that
 * need another number.
 */
'use strict';

const path = require('path');
const { readJsonFile, JsonFileError } = require('./read-file');
const { SEAT_NAME } = require('./names');
const { profileIds } = require('./runner');
const { REPO_ROOT } = require('./layout');

/** The committed example: every setting at its default. Its key structure is the list of known settings. */
const EXAMPLE_CONFIG_FILE = path.join(
  REPO_ROOT,
  'bench',
  'config.example.json',
);
/** One POSIX shell word: single-quoted, with each embedded `'` written as `'\''`. */
const shellQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
/**
 * The refusal when the settings file is not there: it names the full path of the file that was looked for, which
 * with `--root` is not the current folder, and the `cp` command that makes it from this package's example. Both
 * paths in the command are shell-quoted, so it can be pasted as is when a path holds a space or a quote.
 */
const missingConfigMessage = (file, example = EXAMPLE_CONFIG_FILE) =>
  `${file} not found: run cp ${shellQuote(example)} ${shellQuote(file)}, then edit it`;

const OPEN_MAPS = new Set([
  'models.judges',
  'judge_timeout_ms_by_seat',
  'judge_max_output_tokens_by_seat',
  'judge_concurrency_by_seat',
  'judge_backend_by_seat',
]);
/** The programs a judge seat may run through: OpenCode on Bedrock (USD), or the pinned kiro-cli (credits). */
const JUDGE_BACKENDS = Object.freeze(['opencode', 'kiro']);
/** Who answers the tasks: Claude Code on Bedrock (claude-run.js) or the pinned kiro-cli (kiro-subject.js). */
const SUBJECT_BACKENDS = Object.freeze(['claude', 'kiro']);
/**
 * Top-level settings a file may leave out, with the value it then has. Only settings added after a committed run's
 * settings files were frozen go here (subject_backend, row 55: the row-54 files stay byte-identical and still load).
 */
const DEFAULTED = Object.freeze({ subject_backend: 'claude', report_label: null, baselines_root: null, context_files: null, read_b_stale_rules: false, checklist_concurrency: 4, checklist_prompt_version: 2 });
// The output limit of a judge call, in tokens: opencode.js writes it into the model entry and prices the reservation
// with it. Below 256 a reply cannot hold a verdict; 128000 is the largest output limit a pinned model has.
const MIN_OUTPUT_TOKENS = 256;
const MAX_OUTPUT_TOKENS = 128000;
// Top-level settings this version does not have, each with the message a settings file that sets one gets in place
// of the generic "unknown setting".
const REPLACED_SETTINGS = Object.freeze({
  stop_usd: 'replaced by total_cap_usd',
  hard_cap_usd: 'replaced by total_cap_usd',
  orders_per_pair: 'removed: each answer is scored on its own',
  model_prices: 'removed: calls are charged at the cost the CLI reports',
  agent_for: 'removed: the agent comes from the agent specs',
  needs_tools: 'removed: not in the MVP',
});
// More parallel subject runs than this would mostly meet provider throttling, and each holds a claude process.
const MAX_SUBJECT_CONCURRENCY = 32;
// The same ceiling for the judge calls of one seat: each call holds an opencode process.
const MAX_JUDGE_CONCURRENCY = 32;
// And for the checklist writer calls of one job (konductor #547 by michaelin-96): each holds an opencode process too.
const MAX_CHECKLIST_CONCURRENCY = 32;
const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * A settings problem: a missing, unreadable or invalid settings file, or settings that name no checklist writer. A
 * caller can tell it from a bug in the benchmark by its type, as with LayoutError and JsonFileError.
 */
class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** A refusal shared by the settings file and the overrides, or null when `key` may be looked up as a setting. */
function refusedName(key, settingPath, parentPath) {
  if (key === '__proto__') return `${settingPath}: not a valid setting name`;
  if (!parentPath && Object.hasOwn(REPLACED_SETTINGS, key))
    return `${settingPath}: ${REPLACED_SETTINGS[key]}`;
  return null;
}

/**
 * Checks that the settings file `value` has exactly the key structure of `known` (the example): every known setting,
 * nothing else. An open map must be an object and may hold any key.
 */
function checkStructure(known, value, parentPath, errors) {
  if (!isPlainObject(value)) {
    errors.push(`${parentPath || 'config'}: must be an object`);
    return;
  }
  for (const [key, setting] of Object.entries(value)) {
    const settingPath = parentPath ? `${parentPath}.${key}` : key;
    const refusal = refusedName(key, settingPath, parentPath);
    if (refusal) errors.push(refusal);
    else if (!Object.hasOwn(known, key))
      errors.push(`${settingPath}: unknown setting`);
    else if (OPEN_MAPS.has(settingPath)) {
      if (!isPlainObject(setting))
        errors.push(`${settingPath}: must be an object`);
      else if (Object.hasOwn(setting, '__proto__'))
        errors.push(`${settingPath}.__proto__: not a valid setting name`);
    } else if (isPlainObject(known[key]))
      checkStructure(known[key], setting, settingPath, errors);
  }
  for (const key of Object.keys(known))
    if (!Object.hasOwn(value, key) && !(parentPath === '' && Object.hasOwn(DEFAULTED, key)))
      errors.push(
        `${parentPath ? `${parentPath}.${key}` : key}: missing; copy it from bench/config.example.json`,
      );
}

function mergeInto(base, overrides, parentPath, errors) {
  if (!isPlainObject(overrides)) {
    errors.push(`${parentPath || 'config'}: must be an object`);
    return base;
  }
  const merged = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    const settingPath = parentPath ? `${parentPath}.${key}` : key;
    const refusal = refusedName(key, settingPath, parentPath);
    if (refusal) errors.push(refusal);
    else if (OPEN_MAPS.has(parentPath)) {
      // An entry is added or replaced by value, and removed by null.
      if (value === null) delete merged[key];
      else merged[key] = value;
    } else if (!Object.hasOwn(base, key))
      errors.push(`${settingPath}: unknown setting`);
    else
      merged[key] = isPlainObject(base[key])
        ? mergeInto(base[key], value, settingPath, errors)
        : value;
  }
  return merged;
}

/** Adds a message to `errors` unless `value` is a non-empty string. */
function checkNonEmptyString(value, settingPath, errors) {
  if (typeof value !== 'string' || !value.trim())
    errors.push(`${settingPath}: must be a non-empty string`);
}

/**
 * Checks a per-seat map `bySeat` (named `name`): every seat must be one of models.judges, and every value passes
 * `check(value, settingPath)`.
 */
function checkBySeat(config, name, bySeat, check, errors) {
  for (const [seat, value] of Object.entries(bySeat)) {
    // A seat that is not in models.judges is a typo or a leftover; it would be ignored without a word.
    if (!Object.hasOwn(config.models.judges, seat))
      errors.push(`${name}.${seat}: no such judge seat in models.judges (remove the entry)`);
    check(value, `${name}.${seat}`);
  }
}

/** The models block: the subject, the judge seats and the checklist writer. */
function validateModels(config, errors) {
  checkNonEmptyString(config.models.subject, 'models.subject', errors);
  const seats = Object.entries(config.models.judges);
  if (!seats.length)
    errors.push('models.judges: needs at least one judge seat');
  for (const [seat, id] of seats) {
    if (!SEAT_NAME.test(seat))
      errors.push(
        `models.judges.${seat}: not a valid seat name; use lowercase letters, digits, "_" and "-", starting with a letter or digit, at most 64 characters (no ".")`,
      );
    checkNonEmptyString(id, `models.judges.${seat}`, errors);
  }
  if (config.models.rubric_writer !== null)
    checkNonEmptyString(config.models.rubric_writer, 'models.rubric_writer', errors);
  // The checklist writer is rubric_writer, else the `anthropic` seat's model (rubricWriterModel). With neither, no
  // checklist could be written, so this is a settings error that names the field.
  else if (!Object.hasOwn(config.models.judges, 'anthropic'))
    errors.push(
      'models.rubric_writer: set it, or keep an "anthropic" judge seat (the checklist writer uses that seat\'s model)',
    );
}

/** The spend limits, the confirm threshold and the AWS profile and region. The limit order is checked only on a clean slate. */
function validateSpendAndAws(config, errors) {
  for (const key of ['max_usd', 'total_cap_usd']) {
    const value = config[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
      errors.push(`${key}: must be a number above 0`);
  }
  if (!errors.length && !(config.max_usd <= config.total_cap_usd)) {
    errors.push(
      `limits: need max_usd <= total_cap_usd, got ${config.max_usd}, ${config.total_cap_usd}`,
    );
  }
  if (
    typeof config.confirm_above_usd !== 'number' ||
    !Number.isFinite(config.confirm_above_usd) ||
    config.confirm_above_usd < 0
  )
    errors.push('confirm_above_usd: must be a number, 0 or more');
  if (config.aws_profile !== null)
    checkNonEmptyString(config.aws_profile, 'aws_profile', errors);
  checkNonEmptyString(config.aws_region, 'aws_region', errors);
}

/** The judge call limits: timeout, output tokens and concurrency, each with its per-seat map. */
function validateJudgeLimits(config, errors) {
  const checkTimeout = (value, settingPath) => {
    if (!Number.isInteger(value) || value < 1000 || value > 3600000)
      errors.push(
        `${settingPath}: must be a whole number of milliseconds from 1000 to 3600000`,
      );
  };
  checkTimeout(config.judge_timeout_ms, 'judge_timeout_ms');
  checkBySeat(config, 'judge_timeout_ms_by_seat', config.judge_timeout_ms_by_seat, checkTimeout, errors);
  const checkOutputTokens = (value, settingPath) => {
    if (!Number.isInteger(value) || value < MIN_OUTPUT_TOKENS || value > MAX_OUTPUT_TOKENS)
      errors.push(
        `${settingPath}: must be a whole number of tokens from ${MIN_OUTPUT_TOKENS} to ${MAX_OUTPUT_TOKENS}`,
      );
  };
  checkOutputTokens(config.judge_max_output_tokens, 'judge_max_output_tokens');
  checkBySeat(config, 'judge_max_output_tokens_by_seat', config.judge_max_output_tokens_by_seat, checkOutputTokens, errors);
  const checkJudgeConcurrency = (value, settingPath) => {
    if (!Number.isInteger(value) || value < 1 || value > MAX_JUDGE_CONCURRENCY)
      errors.push(
        `${settingPath}: must be a whole number from 1 to ${MAX_JUDGE_CONCURRENCY}`,
      );
  };
  checkJudgeConcurrency(config.judge_concurrency, 'judge_concurrency');
  if (!isPlainObject(config.judge_concurrency_by_seat))
    errors.push(
      'judge_concurrency_by_seat: must be an object of seat concurrencies',
    );
  else checkBySeat(config, 'judge_concurrency_by_seat', config.judge_concurrency_by_seat, checkJudgeConcurrency, errors);
}

/** Every value check after the key structure, in a fixed order: each step appends its messages to `errors`. */
function validateSettings(config, errors) {
  validateModels(config, errors);
  validateSpendAndAws(config, errors);
  validateJudgeLimits(config, errors);
  validateRunnerSettings(config, errors);
  validateRerunSettings(config, errors);
}

/** The price estimates, the runner profile and the subject and checklist concurrency. */
function validateRunnerSettings(config, errors) {
  for (const [callKind, price] of Object.entries(
    config.estimate_usd_per_call,
  )) {
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0)
      errors.push(
        `estimate_usd_per_call.${callKind}: must be a number, 0 or more`,
      );
  }
  if (!profileIds().includes(config.runner_profile))
    errors.push(
      `runner_profile: must be one of ${profileIds().join(', ')}, got ${JSON.stringify(config.runner_profile)}`,
    );
  if (
    !Number.isInteger(config.subject_concurrency) ||
    config.subject_concurrency < 1 ||
    config.subject_concurrency > MAX_SUBJECT_CONCURRENCY
  )
    errors.push(
      `subject_concurrency: must be a whole number from 1 to ${MAX_SUBJECT_CONCURRENCY}`,
    );
  const width = config.checklist_concurrency;
  if (!Number.isInteger(width) || width < 1 || width > MAX_CHECKLIST_CONCURRENCY)
    errors.push(`checklist_concurrency: must be a whole number from 1 to ${MAX_CHECKLIST_CONCURRENCY}`);
}

/**
 * The settings of a rerun on another checkout's text with a mixed judge panel (run-sheet row 54): judge_backend_by_seat
 * (seat -> opencode or kiro), kiro_cap_credits (the credit cap every kiro seat shares, needed when one is set),
 * skills_root (where the arms read skills/ and agents/, relative to the repository root), only_tasks (the task ids a
 * pilot keeps), shared_control_run (the run whose without arm and checklists this run reuses) and subject_bin with
 * subject_bin_sha256 (the pinned Claude Code file). All are off at their defaults.
 */
function validateRerunSettings(config, errors) {
  const backends = config.judge_backend_by_seat;
  let kiroSeats = 0;
  if (!isPlainObject(backends)) errors.push('judge_backend_by_seat: must be an object of seat backends');
  else
    for (const [seat, backend] of Object.entries(backends)) {
      if (!Object.hasOwn(config.models.judges, seat))
        errors.push(`judge_backend_by_seat.${seat}: no such judge seat in models.judges (remove the entry)`);
      if (!JUDGE_BACKENDS.includes(backend))
        errors.push(`judge_backend_by_seat.${seat}: must be "opencode" or "kiro", got ${JSON.stringify(backend)}`);
      if (backend === 'kiro') kiroSeats += 1;
    }
  const cap = config.kiro_cap_credits;
  if (cap !== null && (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0))
    errors.push('kiro_cap_credits: must be null or a number above 0');
  else if (kiroSeats && cap === null)
    errors.push('kiro_cap_credits: a kiro judge seat needs a credit cap above 0');
  // report_label (row 54e): a second reading of the same run writes report-<label>.* beside report.*.
  if (config.report_label !== null && (typeof config.report_label !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(config.report_label)))
    errors.push('report_label: must be null or a name of lowercase letters, digits and "-"');
  // subject_backend (row 55): kiro runs the subject on the pinned kiro-cli, in credits under the same cap.
  if (!SUBJECT_BACKENDS.includes(config.subject_backend))
    errors.push(`subject_backend: must be "claude" or "kiro", got ${JSON.stringify(config.subject_backend)}`);
  else if (config.subject_backend === 'kiro') {
    if (cap === null) errors.push('kiro_cap_credits: a kiro subject needs a credit cap above 0');
    if (config.subject_bin !== null) errors.push('subject_bin: pins Claude Code; leave it null with subject_backend "kiro"');
  }
  if (config.skills_root !== null && (typeof config.skills_root !== 'string' || !config.skills_root.trim()))
    errors.push('skills_root: must be null or a non-empty path');
  // Row 57: held-out tasks in their own folder, context files in both arms' prompts, reading B on older rules.
  if (config.baselines_root !== null && (typeof config.baselines_root !== 'string' || !config.baselines_root.trim()))
    errors.push('baselines_root: must be null or a non-empty path');
  const ctx = config.context_files;
  if (ctx !== null && (!Array.isArray(ctx) || !ctx.length || !ctx.every((name) => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name))))
    errors.push('context_files: must be null or a non-empty list of file names in the skills checkout\'s context/ folder');
  if (typeof config.read_b_stale_rules !== 'boolean') errors.push('read_b_stale_rules: must be true or false');
  if (![2, 3].includes(config.checklist_prompt_version)) errors.push('checklist_prompt_version: must be 2 or 3');
  const only = config.only_tasks;
  if (only !== null && (!Array.isArray(only) || !only.length || !only.every((id) => typeof id === 'string' && id)))
    errors.push('only_tasks: must be null or a non-empty list of task ids');
  // The layout checks the name itself (layout.js requireRunId) when the run opens.
  if (config.shared_control_run !== null && (typeof config.shared_control_run !== 'string' || !config.shared_control_run.trim()))
    errors.push('shared_control_run: must be null or a run id');
  const { subject_bin: bin, subject_bin_sha256: sha } = config;
  if ((bin === null) !== (sha === null))
    errors.push(bin === null ? 'subject_bin: set it with subject_bin_sha256' : 'subject_bin_sha256: set it with subject_bin');
  else if (bin !== null) {
    if (typeof bin !== 'string' || !path.isAbsolute(bin))
      errors.push('subject_bin: must be an absolute path to the pinned Claude Code file');
    if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha))
      errors.push('subject_bin_sha256: must be 64 lowercase hex characters');
  }
}

/** The backend a judge seat runs through: judge_backend_by_seat[seat], else opencode. */
const judgeBackend = (config, seat) => (config.judge_backend_by_seat || {})[seat] || 'opencode';

const deepFreeze = (object) => {
  if (object && typeof object === 'object')
    Object.values(object).forEach(deepFreeze);
  return Object.freeze(object);
};

/**
 * Reads a settings file. Bad content and a failed system call are both a ConfigError that names the file: bad
 * content keeps the reader's message, and a failed call flattens the system error (its code) into the message.
 * `missing`, when given, is the whole message for a file that is not there (ENOENT). Anything else thrown is a bug
 * and is rethrown as is.
 */
function readConfigFile(file, { missing = null } = {}) {
  try {
    return readJsonFile(file);
  } catch (error) {
    if (error instanceof JsonFileError) throw new ConfigError(error.message);
    // Only a failed system call is a settings problem; anything else thrown while reading is a bug.
    if (typeof error?.code !== 'string') throw error;
    if (missing && error.code === 'ENOENT') throw new ConfigError(missing);
    throw new ConfigError(
      `${file}: cannot read the config file (${error.code})`,
    );
  }
}

let knownSettings = null;
/** The key structure of the committed example, read once. */
function readKnownSettings() {
  if (!knownSettings) knownSettings = readConfigFile(EXAMPLE_CONFIG_FILE);
  return knownSettings;
}

/**
 * The settings in force, frozen. `file` is an explicit choice; otherwise `defaultFile` (usually layout.configFile)
 * is read. Either must exist: a missing default file is refused with its full path and the `cp` command. Throws one
 * ConfigError that lists every problem of the first stage that finds any: unknown, missing or misplaced settings in
 * the file, then unknown or misplaced settings in the overrides, then invalid values, then the order of the two spend
 * limits.
 */
function loadConfig({ defaultFile, file, overrides } = {}) {
  const source =
    file || defaultFile || path.join(REPO_ROOT, 'bench', 'config.json');
  const errors = [];
  // Read once: a default file that is not there gets the `cp` line, whenever the read finds it missing.
  let config = readConfigFile(source, {
    missing: file ? null : missingConfigMessage(path.resolve(source)),
  });
  checkStructure(readKnownSettings(), config, '', errors);
  if (!errors.length && isPlainObject(config))
    for (const [key, value] of Object.entries(DEFAULTED)) if (!Object.hasOwn(config, key)) config = { ...config, [key]: value };
  if (!errors.length && overrides)
    config = mergeInto(config, overrides, '', errors);
  if (!errors.length) validateSettings(config, errors);
  if (errors.length)
    throw new ConfigError(
      `invalid benchmark settings (${source}):\n${errors.map((message) => `  - ${message}`).join('\n')}`,
    );
  return deepFreeze(JSON.parse(JSON.stringify(config)));
}

/** The model that writes the request-only checklists: models.rubric_writer, else the `anthropic` seat's model. */
function rubricWriterModel(config) {
  const modelId = config.models.rubric_writer ?? config.models.judges.anthropic;
  if (!modelId)
    throw new ConfigError(
      'no checklist writer: set models.rubric_writer or keep an "anthropic" judge seat',
    );
  return modelId;
}

/** Judge seat names in config order. */
const seatsOf = (config) => Object.keys(config.models.judges);

/** Judge calls one seat may have running at once: judge_concurrency_by_seat[seat], else judge_concurrency. */
function judgeConcurrency(config, seat) {
  const bySeat = config.judge_concurrency_by_seat || {};
  return Object.hasOwn(bySeat, seat) ? bySeat[seat] : config.judge_concurrency;
}

module.exports = {
  EXAMPLE_CONFIG_FILE,
  ConfigError,
  missingConfigMessage,
  loadConfig,
  rubricWriterModel,
  seatsOf,
  judgeConcurrency,
  judgeBackend,
  JUDGE_BACKENDS,
  SUBJECT_BACKENDS,
};
