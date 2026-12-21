// SPDX-License-Identifier: Apache-2.0
/**
 * Writes the committed baseline of skills from the rules writer's files (lib/writer-baseline.js):
 *
 *   node scripts/bench/finish-baseline.js --skills a,b [--replace] [--dry-run] [--root <dir>] [--config <file>]
 *
 * Offline: no network, model or AWS call, nothing spent. It writes bench/baselines/<skill>/ and MANIFEST.json, and
 * never commits. `--replace` replaces a skill's existing baseline; `--dry-run` checks everything and writes nothing.
 * It prints one JSON line on stdout: { ok, dry_run, skills: [{ skill, files, removed, replaced }], manifest }. Warnings
 * go to stderr as `warning:` lines.
 *
 * Exit codes are the driver's (bench.js): 0 written (or a dry run that would write), 1 refused (each problem is
 * printed as an `error:` line on stderr), 64 usage error, 66 a file or folder is missing, 70 internal error, 74 I/O
 * error.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { describeFailure } = require('./bench');
const {
  UsageError,
  parseFlags,
  parseSkillSelection,
} = require('./lib/cli-args');
const { ConfigError, loadConfig } = require('./lib/config');
const { createLayout } = require('./lib/layout');
const { SAFE_SEGMENT } = require('./lib/names');
const { readSkillsVersion } = require('./lib/pairs');
const proc = require('./lib/proc');
const { finishBaselines } = require('./lib/writer-baseline');

const GIT_TIMEOUT_MS = 10000;

const USAGE = `Usage: node scripts/bench/finish-baseline.js --skills <a,b> [--replace] [--dry-run] [--root <dir>] [--config <file>]

Writes bench/baselines/<skill>/ and MANIFEST.json from the rules writer's files under bench/out/writer/<skill>/:
rules.json, vote.json, an approved approval.json and the task batches w1 and w2. Offline; nothing is spent and
nothing is committed. Review the diff, then commit the baseline files and MANIFEST.json together.

  --replace        replace a skill's existing baseline (its old batches are removed; git keeps them if they were committed)
  --dry-run        check everything and write nothing
  --config <file>  the settings the tasks job used, for their target_sections (default: bench/config.json when the
                   checkout has one; without it every skill uses its own headings)
`;

/**
 * The `target_sections` setting the tasks job used: from `--config`, else from bench/config.json when the checkout
 * has one. With neither, every skill uses its own headings. A settings problem is a usage error (exit 64).
 */
function targetSectionsOf(layout, configFile) {
  if (!configFile && !fs.existsSync(layout.configFile)) return {};
  try {
    return loadConfig({
      defaultFile: layout.configFile,
      file: configFile && path.resolve(configFile),
    }).target_sections;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // A file from an older version lacks settings this one has; upgrade-config.js adds them.
    const hint = /: missing; copy it from/.test(error.message)
      ? `\nnode scripts/bench/upgrade-config.js${configFile ? ` --config ${configFile}` : ''} --write adds the missing settings`
      : '';
    throw new UsageError(`${error.message}${hint}`);
  }
}

/** True when git reports a change under any of `dirs`, or cannot say. */
async function hasUncommittedChanges(root, dirs, { run = proc.run } = {}) {
  const result = await run(
    'git',
    ['-C', root, 'status', '--porcelain', '--', ...dirs],
    { timeoutMs: GIT_TIMEOUT_MS },
  );
  return result.code !== 0 || String(result.stdout).trim() !== '';
}

/**
 * The skills_version of the new task files: the last commit that touched skills/, or "uncommitted" when a selected
 * skill's folder has changes git has not committed (that commit's SKILL.md is then not the one the rules were made
 * from) or git cannot say.
 */
async function skillsVersionOf(layout, skills, { readVersion, readDirty }) {
  const dirs = skills.map((skill) => path.dirname(layout.skillMd(skill)));
  if (await readDirty(layout.root, dirs)) return 'uncommitted';
  return (await readVersion(layout.root)) || 'uncommitted';
}

/**
 * Runs the command. `io` is { out(text), err(text) }. Returns a promise of the exit code; never throws. The last
 * argument replaces the git reads and the writes (tests).
 */
async function main(
  argv,
  io,
  env = process.env,
  {
    readVersion = readSkillsVersion,
    readDirty = hasUncommittedChanges,
    writeSet,
    writeManifestFile,
  } = {},
) {
  try {
    const options = parseFlags(argv, {
      valueFlags: {
        '--skills': 'skills',
        '--root': 'root',
        '--config': 'config',
      },
      boolFlags: {
        '--replace': 'replace',
        '--dry-run': 'dryRun',
        '--help': 'help',
        '-h': 'help',
      },
    });
    if (options.help) {
      io.out(USAGE);
      return 0;
    }
    if (!options.skills)
      throw new UsageError('--skills is required: name the skills to write');
    const skills = parseSkillSelection(options.skills);
    const unsafe = skills.filter((skill) => !SAFE_SEGMENT.test(skill));
    if (unsafe.length)
      throw new UsageError(
        `--skills: not a skill name: ${unsafe.map((skill) => JSON.stringify(skill)).join(', ')}`,
      );
    let layout;
    try {
      layout = createLayout({
        root: options.root && path.resolve(options.root),
      });
    } catch (error) {
      throw new UsageError(error.message);
    }
    // The tasks job checked each set against the target_sections of its settings, so this checks against the same.
    const result = finishBaselines({
      layout,
      skills,
      targetSections: targetSectionsOf(layout, options.config),
      replace: options.replace === true,
      dryRun: options.dryRun === true,
      skillsVersion: await skillsVersionOf(layout, skills, {
        readVersion,
        readDirty,
      }),
      ...(writeSet && { writeSet }),
      ...(writeManifestFile && { writeManifestFile }),
    });
    for (const warning of result.warnings) io.err(`warning: ${warning}\n`);
    for (const problem of result.problems) io.err(`error: ${problem}\n`);
    io.out(
      `${JSON.stringify({ ok: result.ok, dry_run: options.dryRun === true, skills: result.skills, manifest: result.manifest })}\n`,
    );
    return result.ok ? 0 : 1;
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

module.exports = { main, USAGE, hasUncommittedChanges };
