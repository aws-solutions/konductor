// SPDX-License-Identifier: Apache-2.0
/**
 * Brings a settings file up to the settings this version knows:
 *
 *   node scripts/bench/upgrade-config.js [--config <file>] [--root <dir>] [--write]
 *
 * A settings file must hold every setting of bench/config.example.json (config.js), so a file from an older version
 * is refused once a setting is added. This command adds each missing setting with its default from the example and
 * changes nothing else: a value already set stays, and an open map (models.judges, the *_by_seat maps and
 * target_sections) is never filled in key by key, because its keys are the user's. A setting this version does not
 * have is listed with what to do and left in place, since only a person can say where its value should go.
 *
 * Without --write it prints what it would add and writes nothing. With --write it writes the file through a temporary
 * file, after a copy of the old file at `<file>.bak-<time>`. A missing settings file is made from the example with
 * --write (the `cp` the README gives). Then the file is checked as every command checks it.
 *
 * It prints one line per change and a last line that says whether the file is valid. Exit codes: 0 valid (or valid
 * once written, in a dry run), 1 settings remain that only a person can fix, 64 usage error, 70 internal error, 74 a
 * file that cannot be read or written.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { describeFailure } = require('./bench');
const { UsageError, parseFlags } = require('./lib/cli-args');
const {
  ConfigError,
  EXAMPLE_CONFIG_FILE,
  OPEN_MAPS,
  REPLACED_SETTINGS,
  loadConfig,
  readKnownSettings,
} = require('./lib/config');
const { createLayout } = require('./lib/layout');
const { parseJson } = require('./lib/read-file');

const USAGE = `Usage: node scripts/bench/upgrade-config.js [--config <file>] [--root <dir>] [--write]

Adds the settings a settings file is missing, each with its default from bench/config.example.json, and changes
nothing else. Without --write it prints what it would add and writes nothing.

  --config <file>  the settings file (default: bench/config.json)
  --root <dir>     repository root to read (default: this checkout)
  --write          write the file; the old one is kept as <file>.bak-<time>
`;

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The settings `current` lacks, filled in from `known`: { upgraded, added: [path], unknown: [{ path, why }] }.
 * `current` is not changed.
 */
function upgradeSettings(known, current, parentPath = '') {
  const upgraded = {};
  const added = [];
  const unknown = [];
  for (const [key, value] of Object.entries(current)) {
    const settingPath = parentPath ? `${parentPath}.${key}` : key;
    if (!Object.hasOwn(known, key)) {
      unknown.push({
        path: settingPath,
        why:
          !parentPath && Object.hasOwn(REPLACED_SETTINGS, key)
            ? REPLACED_SETTINGS[key]
            : 'not a setting of this version',
      });
      upgraded[key] = value;
    } else if (
      isPlainObject(known[key]) &&
      isPlainObject(value) &&
      !OPEN_MAPS.has(settingPath)
    ) {
      const inner = upgradeSettings(known[key], value, settingPath);
      upgraded[key] = inner.upgraded;
      added.push(...inner.added);
      unknown.push(...inner.unknown);
    } else upgraded[key] = value;
  }
  for (const [key, value] of Object.entries(known))
    if (!Object.hasOwn(current, key)) {
      upgraded[key] = value;
      added.push(parentPath ? `${parentPath}.${key}` : key);
    }
  return { upgraded, added, unknown };
}

/**
 * Writes `text` to `file` through a temporary file in the same folder, keeping the mode of a file that is there
 * (0600 for a new one). A system error carries `writing`.
 */
function writeAtomic(file, text) {
  const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600;
  try {
    fs.writeFileSync(temporary, text, { flag: 'wx', mode });
    fs.chmodSync(temporary, mode);
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    error.writing = true;
    error.path = file;
    throw error;
  }
}

/** The settings check every command makes, as a list of problems ([] when the file is valid). */
function problemsOf(layout, file) {
  try {
    loadConfig({ defaultFile: layout.configFile, file });
    return [];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.message
      .split('\n')
      .slice(1)
      .map((line) => line.replace(/^\s*-\s*/, ''))
      .filter(Boolean);
  }
}

/**
 * Runs the command. `io` is { out(text), err(text) }. `now` is the clock (tests). Returns the exit code; never
 * throws.
 */
function main(argv, io, env = process.env, { now = () => new Date() } = {}) {
  try {
    const options = parseFlags(argv, {
      valueFlags: { '--config': 'config', '--root': 'root' },
      boolFlags: { '--write': 'write', '--help': 'help', '-h': 'help' },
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
    const named = options.config
      ? path.resolve(options.config)
      : layout.configFile;
    // A settings file that is a symbolic link is written where it points, so the link stays a link.
    const file = fs.existsSync(named) ? fs.realpathSync(named) : named;
    const write = options.write === true;
    const example = fs.readFileSync(EXAMPLE_CONFIG_FILE, 'utf8');
    if (!fs.existsSync(file)) {
      if (!write) {
        io.out(
          `${file} is not there; --write makes it from bench/config.example.json\n`,
        );
        return 0;
      }
      writeAtomic(file, example);
      io.out(
        `made ${file} from bench/config.example.json; edit aws_profile in it\n`,
      );
      return 0;
    }
    const text = fs.readFileSync(file, 'utf8');
    let current;
    try {
      current = parseJson(text, file);
    } catch (error) {
      throw new UsageError(`${file}: ${error.message}`);
    }
    if (!isPlainObject(current))
      throw new UsageError(`${file}: the settings must be a JSON object`);
    const { upgraded, added, unknown } = upgradeSettings(
      readKnownSettings(),
      current,
    );
    for (const setting of added)
      io.out(
        `${write ? 'added' : 'would add'} ${setting} (the example's default)\n`,
      );
    for (const entry of unknown)
      io.out(
        `left as is: ${entry.path}: ${entry.why}; remove it or move its value by hand\n`,
      );
    if (write && added.length) {
      const stamp = now().toISOString().replace(/[:.]/g, '-');
      const backup = `${file}.bak-${stamp}`;
      fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
      writeAtomic(file, `${JSON.stringify(upgraded, null, 2)}\n`);
      io.out(`wrote ${file}; the old file is ${backup}\n`);
    }
    // A dry run checks the file as it would be written, through a private copy in the system temp folder that is
    // removed again, so nothing is written beside the settings file.
    let problems;
    if (write || !added.length) problems = problemsOf(layout, file);
    else {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-settings-'));
      const preview = path.join(folder, 'settings.json');
      try {
        fs.writeFileSync(preview, `${JSON.stringify(upgraded, null, 2)}\n`, {
          flag: 'wx',
          mode: 0o600,
        });
        problems = problemsOf(layout, preview).map((problem) =>
          problem.split(preview).join(file),
        );
      } finally {
        fs.rmSync(preview, { force: true });
        fs.rmdirSync(folder);
      }
    }
    if (problems.length) {
      for (const problem of problems) io.out(`problem: ${problem}\n`);
      io.out(`${file} is not valid yet: fix the problems above by hand\n`);
      return 1;
    }
    io.out(
      added.length && !write
        ? `${file} would be valid; run again with --write\n`
        : `${file} is valid\n`,
    );
    return 0;
  } catch (error) {
    const { code, text } = describeFailure(error, {
      debug: env.BENCH_DEBUG === '1',
    });
    io.err(text);
    return code;
  }
}

if (require.main === module)
  process.exitCode = main(process.argv.slice(2), {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });

module.exports = { main, USAGE, upgradeSettings };
