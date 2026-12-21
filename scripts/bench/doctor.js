// SPDX-License-Identifier: Apache-2.0
/**
 * Checks that this host can run the benchmark, before anything is spent:
 *
 *   node scripts/bench/doctor.js [--config <file>] [--root <dir>] [--skills a,b] [--call]
 *
 * One line per check, `ok`, `WARN` or `FAIL`, and a `fix:` line under each WARN and FAIL:
 *
 *   node        Node 22 or newer
 *   claude      the `claude` CLI answers `--version`
 *   opencode    the `opencode` CLI answers `--version`
 *   settings    the settings file is there and valid (config.js loadConfig)
 *   aws         the AWS profile gives short-lived credentials, and how long they last; under SHORT_SESSION_HOURS
 *               is a warning, because a long run stops when they end
 *   models      each judge seat's model and the checklist writer's model is open to the account in aws_region:
 *               `aws bedrock get-inference-profile` for an inference profile id (`us.`, `global.`, ...), else
 *               `aws bedrock get-foundation-model`. The subject model is a name the `claude` CLI resolves, so it is
 *               not checked here; the first run of stage 1 does
 *   memory      the free memory holds the widest OpenCode job of the settings (checkMemory); under it is a warning
 *   out folder  bench/out can be written
 *   skills      with --skills: every name has a SKILL.md or is a control
 *
 * The model check reads metadata only and is free. A model can be listed and still be closed to the role, so `--call`
 * also sends each model one `converse` request with a 16-token reply limit. That is PAID (well under one cent a
 * model) and is not booked in the spend ledger.
 *
 * Credential values are never printed: the export is read for its expiry only (aws-credentials.js), and the stderr
 * of an `aws` call is redacted before it is shown.
 *
 * Exit codes: 0 every check is ok or WARN, 1 a check FAILed, 64 usage error, 70 internal error.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { describeFailure } = require('./bench');
const {
  UsageError,
  parseFlags,
  parseSkillSelection,
} = require('./lib/cli-args');
const {
  ConfigError,
  judgeConcurrency,
  loadConfig,
  rubricWriterModel,
} = require('./lib/config');
const { createLayout } = require('./lib/layout');
const {
  CredentialError,
  exportCredentials,
  resolveProfile,
} = require('./lib/aws-credentials');
const { childEnv } = require('./lib/child-env');
const { listControlSkills, listSkills } = require('./lib/skills');
const { DOSE_LADDER } = require('./lib/controls');
const { redact } = require('./lib/redact');
const proc = require('./lib/proc');

const MIN_NODE_MAJOR = 22;
const VERSION_TIMEOUT_MS = 30000;
const AWS_TIMEOUT_MS = 60000;
/** A session shorter than this is a warning: a run of many skills takes hours. */
const SHORT_SESSION_HOURS = 4;
const ERROR_CHARS = 300;
/** The largest resident memory measured for one OpenCode judge or checklist call (its whole process tree). */
const OPENCODE_CALL_GB = 2.2;
/** Memory left for the system and the job itself on top of the OpenCode calls. */
const MEMORY_HEADROOM_GB = 4;
/** A Bedrock inference profile: an id with a region prefix (`us.anthropic.claude-...`) or an inference profile ARN. */
const INFERENCE_PROFILE =
  /^(?:(?:us|eu|apac|jp|au|ca|global|us-gov)\.|arn:[^:]+:bedrock:[^:]*:[^:]*:(?:application-)?inference-profile\/)/;
/** The request a `--call` check sends: one short question, a reply of at most 16 tokens. */
const CALL_MESSAGES = JSON.stringify([
  { role: 'user', content: [{ text: 'Reply with the word ok.' }] },
]);
const CALL_CONFIG = JSON.stringify({ maxTokens: 16 });

const USAGE = `Usage: node scripts/bench/doctor.js [--config <file>] [--root <dir>] [--skills <a,b>] [--call]

Checks that this host can run the benchmark: Node, the claude and opencode CLIs, the settings file, the AWS
profile and how long its session lasts, the Bedrock models, the free memory and the bench/out folder. Free unless
--call is given.

  --config <file>  settings file to check instead of bench/config.json
  --root <dir>     repository root to read (default: this checkout)
  --skills <a,b>   also check that these skills exist
  --call           also send each judge and writer model one tiny request (PAID, well under one cent a model,
                   not booked in the spend ledger); proves the role may call it, not only that it is listed
`;

/** One check's result. */
const result = (status, name, detail, fix = null) => ({
  status,
  name,
  detail,
  fix,
});
const firstLine = (text) =>
  String(text || '')
    .trim()
    .split('\n')[0]
    .trim();
// An AccessDenied line names the caller's ARN, with its account id, role and session; doctor output is pasted into
// bug reports, so the ARN and any 12-digit account id are masked.
const ARN = /\barn:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:\d{12}:\S+/g;
const ACCOUNT_ID = /\b\d{12}\b/g;
const maskAccount = (text) =>
  text.replace(ARN, '<arn>').replace(ACCOUNT_ID, '<account>');
const awsError = (outcome) =>
  outcome.timedOut
    ? 'timed out'
    : maskAccount(
        redact(firstLine(outcome.stderr) || `exit ${outcome.code}`, {
          maxChars: ERROR_CHARS,
        }),
      );

function checkNode(version) {
  const major = Number(String(version).split('.')[0]);
  return major >= MIN_NODE_MAJOR
    ? result('ok', 'node', version)
    : result(
        'FAIL',
        'node',
        `${version} is older than ${MIN_NODE_MAJOR}`,
        `install Node ${MIN_NODE_MAJOR} or newer`,
      );
}

async function checkCli({ name, run, env }) {
  const outcome = await run(name, ['--version'], {
    env: childEnv({ base: env }),
    timeoutMs: VERSION_TIMEOUT_MS,
  });
  if (outcome.code === 0 && !outcome.timedOut && firstLine(outcome.stdout))
    return result('ok', name, firstLine(outcome.stdout));
  return result(
    'FAIL',
    name,
    `\`${name} --version\` did not answer (${awsError(outcome)})`,
    `install the ${name} CLI and put it on PATH`,
  );
}

function checkSettings(layout, configFile) {
  try {
    const config = loadConfig({
      defaultFile: layout.configFile,
      file: configFile,
    });
    return {
      config,
      check: result('ok', 'settings', configFile || layout.configFile),
    };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return {
      config: null,
      check: result(
        'FAIL',
        'settings',
        // The first line names the file; the lines after it are the problems, "  - <problem>".
        error.message
          .split('\n')
          .slice(1, 6)
          .map((line) => line.replace(/^\s*-\s*/, ''))
          .join('; ') || error.message,
        'node scripts/bench/upgrade-config.js --write adds missing settings; see the README for the others',
      ),
    };
  }
}

async function checkAws({ config, run, env, now }) {
  let profile;
  try {
    profile = resolveProfile(config, env);
    const credentials = await exportCredentials({
      profile,
      region: config.aws_region,
      run,
      baseEnv: env,
    });
    if (credentials.expiration === null)
      return {
        profile,
        check: result(
          'ok',
          'aws',
          `profile ${profile} gives credentials with no expiry`,
        ),
      };
    const minutes = Math.floor(
      (Date.parse(credentials.expiration) - now()) / 60000,
    );
    if (!Number.isFinite(minutes) || minutes <= 0)
      return {
        profile: null,
        check: result(
          'FAIL',
          'aws',
          `profile ${profile} gives a session that has ended`,
          'sign in again, then rerun doctor',
        ),
      };
    const left = `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
    return {
      profile,
      check:
        minutes < SHORT_SESSION_HOURS * 60
          ? result(
              'WARN',
              'aws',
              `profile ${profile} signs in; the session ends in ${left}`,
              `a run of many skills takes hours and stops when the session ends; sign in again for a longer session first`,
            )
          : result(
              'ok',
              'aws',
              `profile ${profile} signs in; the session ends in ${left}`,
            ),
    };
  } catch (error) {
    if (!(error instanceof CredentialError)) throw error;
    return {
      profile: null,
      check: result(
        'FAIL',
        'aws',
        error.message,
        'set aws_profile in the settings file (or AWS_PROFILE) to a profile that signs in',
      ),
    };
  }
}

/** The judge and writer models, each once, in settings order: [{ model, uses }]. */
function modelsToCheck(config) {
  const byModel = new Map();
  const add = (model, use) => {
    if (!byModel.has(model)) byModel.set(model, []);
    byModel.get(model).push(use);
  };
  for (const [seat, model] of Object.entries(config.models.judges))
    add(model, `judge ${seat}`);
  add(rubricWriterModel(config), 'writer');
  return [...byModel].map(([model, uses]) => ({ model, uses }));
}

async function checkModel({ model, uses, config, profile, run, env, call }) {
  const awsEnv = childEnv({ profile, region: config.aws_region, base: env });
  const region = ['--region', config.aws_region, '--output', 'json'];
  const listed = await run(
    'aws',
    INFERENCE_PROFILE.test(model)
      ? [
          'bedrock',
          'get-inference-profile',
          '--inference-profile-identifier',
          model,
          ...region,
        ]
      : [
          'bedrock',
          'get-foundation-model',
          '--model-identifier',
          model,
          ...region,
        ],
    { env: awsEnv, timeoutMs: AWS_TIMEOUT_MS },
  );
  const name = `model ${model}`;
  const usedAs = `(${uses.join(', ')})`;
  if (listed.code !== 0 || listed.timedOut)
    return result(
      'FAIL',
      name,
      `${usedAs} is not open in ${config.aws_region}: ${awsError(listed)}`,
      `enable the model in the Bedrock console for ${config.aws_region}, or set another model in the settings`,
    );
  if (!call) return result('ok', name, `${usedAs} listed`);
  const answered = await run(
    'aws',
    [
      'bedrock-runtime',
      'converse',
      '--model-id',
      model,
      '--messages',
      CALL_MESSAGES,
      '--inference-config',
      CALL_CONFIG,
      ...region,
    ],
    { env: awsEnv, timeoutMs: AWS_TIMEOUT_MS },
  );
  return answered.code === 0 && !answered.timedOut
    ? result('ok', name, `${usedAs} listed and answered a call`)
    : result(
        'FAIL',
        name,
        `${usedAs} is listed but a call failed: ${awsError(answered)}`,
        'give the role bedrock:InvokeModel (and Converse) on this model',
      );
}

/**
 * Whether the free memory holds the widest OpenCode job of these settings. The judge job runs one OpenCode call per
 * slot of each seat's pool at once, and the checklists job one per slot of its pool; the check counts the wider of
 * the two, at OPENCODE_CALL_GB a call, the largest measured. It does not count:
 *   - the subject runs of the pairs job, which are Claude Code sessions;
 *   - two jobs running at once, on different skills or of different kinds (launch.js refuses only a job of the same
 *     kind that shares a skill with a live one), which add up;
 *   - memory the system would free on demand: os.freemem() is MemAvailable on Linux but free pages only on macOS,
 *     so a Mac can read lower than it has.
 */
function checkMemory(config, freeBytes) {
  const seats = Object.keys(config.models.judges);
  const judgeCalls = seats.reduce(
    (sum, seat) => sum + judgeConcurrency(config, seat),
    0,
  );
  const calls = Math.max(judgeCalls, config.checklist_concurrency);
  const needGb = calls * OPENCODE_CALL_GB + MEMORY_HEADROOM_GB;
  const freeGb = freeBytes / 1024 ** 3;
  const detail = `${freeGb.toFixed(0)} GB free; the widest job runs ${calls} OpenCode calls at once, about ${needGb.toFixed(0)} GB (judge and checklist calls only, not the subject runs)`;
  return freeGb >= needGb
    ? result('ok', 'memory', detail)
    : result(
        'WARN',
        'memory',
        detail,
        'lower judge_concurrency, judge_concurrency_by_seat and checklist_concurrency in the settings file, or free memory; a host that swaps runs slower than one with narrower pools',
      );
}

function checkOutFolder(layout) {
  // The nearest folder that exists is what a run would create bench/out under.
  let folder = layout.outDir;
  while (!fs.existsSync(folder) && path.dirname(folder) !== folder)
    folder = path.dirname(folder);
  try {
    fs.accessSync(folder, fs.constants.W_OK);
    return result('ok', 'out folder', `${layout.outDir} can be written`);
  } catch {
    return result(
      'FAIL',
      'out folder',
      `${folder} cannot be written`,
      'run from a checkout you can write to, or pass --root',
    );
  }
}

function checkSkills(layout, skills) {
  const known = [
    ...listSkills(layout.skillsDir),
    ...listControlSkills(layout),
    ...(fs.existsSync(layout.ladderFile) ? [DOSE_LADDER] : []),
  ];
  const unknown = skills.filter((skill) => !known.includes(skill));
  return unknown.length
    ? result(
        'FAIL',
        'skills',
        `not found: ${unknown.join(', ')}`,
        'name skills that have skills/<name>/SKILL.md, or a control',
      )
    : result('ok', 'skills', skills.join(', '));
}

function render(checks) {
  const lines = [];
  for (const check of checks) {
    lines.push(
      `${check.status.padEnd(5)} ${check.name}: ${check.detail}`.trimEnd(),
    );
    if (check.fix) lines.push(`      fix: ${check.fix}`);
  }
  const failed = checks.filter((check) => check.status === 'FAIL').length;
  const warned = checks.filter((check) => check.status === 'WARN').length;
  lines.push(
    '',
    failed
      ? `${failed} check(s) failed: fix them before a run.`
      : `ready to run${warned ? `, with ${warned} warning(s)` : ''}.`,
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Runs the checks. `io` is { out(text), err(text) }. The last argument replaces the process runner, the Node version
 * and the clock (tests). Returns a promise of the exit code; never throws.
 */
async function main(
  argv,
  io,
  env = process.env,
  {
    run = proc.run,
    nodeVersion = process.versions.node,
    now = Date.now,
    freeMemory = os.freemem,
  } = {},
) {
  try {
    const options = parseFlags(argv, {
      valueFlags: {
        '--config': 'config',
        '--root': 'root',
        '--skills': 'skills',
      },
      boolFlags: { '--call': 'call', '--help': 'help', '-h': 'help' },
    });
    if (options.help) {
      io.out(USAGE);
      return 0;
    }
    let layout;
    try {
      layout = createLayout({
        root: options.root && path.resolve(options.root),
      });
    } catch (error) {
      throw new UsageError(error.message);
    }
    const skills = options.skills ? parseSkillSelection(options.skills) : null;
    const checks = [checkNode(nodeVersion)];
    for (const name of ['claude', 'opencode'])
      checks.push(await checkCli({ name, run, env }));
    const { config, check } = checkSettings(
      layout,
      options.config && path.resolve(options.config),
    );
    checks.push(check);
    if (!config)
      checks.push(
        result(
          'WARN',
          'aws',
          'not checked: fix the settings first, they name the profile and the models',
        ),
      );
    else {
      const aws = await checkAws({ config, run, env, now });
      checks.push(aws.check);
      if (aws.profile)
        for (const entry of modelsToCheck(config))
          checks.push(
            await checkModel({
              ...entry,
              config,
              profile: aws.profile,
              run,
              env,
              call: options.call === true,
            }),
          );
    }
    // After the models, as the header and the usage text list it; it needs valid settings only.
    if (config) checks.push(checkMemory(config, freeMemory()));
    checks.push(checkOutFolder(layout));
    if (skills) checks.push(checkSkills(layout, skills));
    io.out(render(checks));
    return checks.some((entry) => entry.status === 'FAIL') ? 1 : 0;
  } catch (error) {
    const { code, text } = describeFailure(error, {
      debug: env.BENCH_DEBUG === '1',
    });
    io.err(text);
    return code;
  }
}

if (require.main === module) {
  main(process.argv.slice(2), {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  }).then((code) => {
    process.exitCode = code;
  });
}

module.exports = { main, USAGE, SHORT_SESSION_HOURS, OPENCODE_CALL_GB };
