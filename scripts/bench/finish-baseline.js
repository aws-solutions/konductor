// SPDX-License-Identifier: Apache-2.0
/**
 * Writes the committed baseline of skills from the rules writer's files (lib/writer-baseline.js):
 *
 *   node scripts/bench/finish-baseline.js --skills a,b [--replace] [--dry-run] [--config <file>] [--root <dir>]
 *
 * Offline: no network, model or AWS call, nothing spent. It writes bench/baselines/<skill>/ and MANIFEST.json, and
 * never commits. `--replace` replaces a skill's existing baseline; `--dry-run` checks everything and writes nothing.
 * It prints one JSON line: { ok, skills: [{ skill, files, removed, replaced }], manifest, warnings }.
 *
 * Exit codes are the driver's (bench.js): 0 written (or a dry run that would write), 1 refused (each problem is
 * printed as an `error:` line on stderr), 64 usage error, 66 a file or folder is missing, 70 internal error, 74 I/O
 * error.
 */
'use strict';

const path = require('path');

const { describeFailure } = require('./bench');
const {
  UsageError,
  parseFlags,
  parseSkillSelection,
} = require('./lib/cli-args');
const { ConfigError, loadConfig } = require('./lib/config');
const { createLayout } = require('./lib/layout');
const { readSkillsVersion } = require('./lib/pairs');
const { finishBaselines } = require('./lib/writer-baseline');

const USAGE = `Usage: node scripts/bench/finish-baseline.js --skills <a,b> [--replace] [--dry-run] [--config <file>] [--root <dir>]

Writes bench/baselines/<skill>/ and MANIFEST.json from the rules writer's files under bench/out/writer/<skill>/:
rules.json, vote.json, an approved approval.json and the task batches w1 and w2. Offline; nothing is spent and
nothing is committed. Review the diff, then commit the baseline files and MANIFEST.json together.

  --replace   replace a skill's existing baseline (its old batches are removed; git keeps them)
  --dry-run   check everything and write nothing
`;

/** Runs the command. `io` is { out(text), err(text) }. Returns a promise of the exit code; never throws. */
async function main(
  argv,
  io,
  env = process.env,
  { readVersion = readSkillsVersion } = {},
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
    let layout;
    try {
      layout = createLayout({
        root: options.root && path.resolve(options.root),
      });
    } catch (error) {
      throw new UsageError(error.message);
    }
    // The settings are read only for target_sections; a missing settings file means none.
    let targetSections = {};
    if (options.config) {
      try {
        targetSections =
          loadConfig({
            defaultFile: layout.configFile,
            file: path.resolve(options.config),
          }).target_sections || {};
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        throw new UsageError(error.message);
      }
    }
    const skillsVersion = (await readVersion(layout.root)) || 'uncommitted';
    const result = finishBaselines({
      layout,
      skills: parseSkillSelection(options.skills),
      replace: options.replace === true,
      dryRun: options.dryRun === true,
      skillsVersion,
      targetSections,
    });
    for (const warning of result.warnings) io.out(`warning: ${warning}\n`);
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

module.exports = { main, USAGE };
