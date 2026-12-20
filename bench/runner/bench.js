#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * bench.js - benchmark runner for Konductor on kiro-cli or opencode (run, judge, recheck, backfill, report, compare, calibrate).
 *
 *   node bench/runner/bench.js run --suite lite|full|hard|real|autonomy|pilot|cap|requirements|rootcause|references-read|references-read-split|references-tail|constraints-probe|canary-layers|pack [--arms a,b] [--tasks id,id]
 *        [--replicates N] [--parallel N] [--budget-credits X] [--out DIR]
 *   node bench/runner/bench.js list-arms [--arms a,b] [--repo-root DIR]
 *   node bench/runner/bench.js contrast --run DIR [--base ARM] [--head a,b]
 *   node bench/runner/bench.js pr-plan --ref name=ref|name=dir:path [--ref ...] [--base v1.2.0] [--suite lite|real|hard|autonomy|pilot]
 *   node bench/runner/bench.js gc [--apply] | archive --run DIR [--apply]   (reclaim what the bench made; dry run by default)
 *   node bench/runner/bench.js scenarios lint|coverage|prereg|pilot-table|ready|spot-review|emit ...   (the scenario pack's authoring tools; free, no credits)
 *   node bench/runner/bench.js cap list|audit|variant|plan|draft|import|trigger|prune-report|scenarios|controls|skill-plan|skill-study|decide|review|review-import|criteria|forced-prefix|keep-prune|select|units|unit-stage|unit-author|skill-author|baseline-sign|baseline-freeze|baseline-status|delegation|unit-baselines ...   (capability benchmarking; draft, trigger and live runs cost credits)
 *
 * Every run executes in a scratch HOME and a fresh cwd with an allowlisted
 * environment, optionally inside a read-only mount namespace. See bench/docs/reference.md.
 */
'use strict';

// --pack DIR names the task pack for the whole process; it is applied here, before the modules that read pack paths when they load.
process.argv = [...process.argv.slice(0, 2), ...require('./lib/paths.js').applyPackFlag(process.argv.slice(2))];

// B-038: an outside agent arm (name=plugin:<dir> or name=agent:<manifest>) is staged as a plugin before the registry loads.
try {
  const outside = require('./lib/outside-arm.js');
  const benchDir = require('node:path').join(__dirname, '..');
  process.argv = outside.applyToArgv(process.argv, process.env, benchDir);
  outside.restageFromRun(process.argv, process.env, benchDir);
} catch (e) {
  process.stderr.write(`error: ${e.message}\n`);
  process.exit(64);
}

const { listArms, KNOWN_ARMS, resolveArms, formatArmRows, ARM_SYNTAX } = require('./lib/arms.js');
const { cmdRun, repoRootOf } = require('./lib/run-cmd.js');
const { planPr } = require('./lib/pr-plan.js');
const evalCommands = require('./eval-commands.js');
const { cmdCap } = require('../cap/cli.js');
const { cmdScenarios } = require('../authoring/cli.js');
const { BOOLEAN_FLAGS, COMMANDS: COMMAND_NAMES, checkArgs } = require('./lib/cli-flags.js');
const cleanup = require('./lib/cleanup-cmd.js');
const { cmdPack } = require('./lib/pack-cmd.js');
const { buildUsage, commandUsage } = require('./lib/usage/index.js');

const USAGE = buildUsage(ARM_SYNTAX);
// Commands whose help also prints the arm syntax: they take an arm list.
const ARM_COMMANDS = new Set(['run', 'list-arms', 'pr-plan']);

/** What `<cmd> --help` prints: "Usage:", the command's block, and the arm syntax for the commands that take arms. */
function commandHelp(cmd) {
  const block = commandUsage(USAGE, cmd);
  if (block === null) return USAGE;
  return `Usage:\n${block}${ARM_COMMANDS.has(cmd) ? `\n\n${ARM_SYNTAX}` : ''}`;
}

// Flags that may be given more than once; a repeated one becomes an array.
const REPEATABLE_FLAGS = new Set(['root', 'cell', 'ref', 'call', 'release']);
// Comma-list flags of cap variant: a repeated one keeps every value, comma-joined, as the parser reads one list (D-294).
// cap skill-author's --redo-batch too: one per batch of a skill (12-16: row 46b redoes mux-dispatch a and b).
const LIST_FLAGS = new Set(['drop', 'replace', 'add', 'overlay', 'to-agent', 'redo-batch']);

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { opts.help = true; continue; }
    if (!a.startsWith('--')) { opts._.push(a); continue; }
    const key = a.slice(2);
    if (BOOLEAN_FLAGS.has(key)) { opts[key] = true; continue; }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--') || next === '-h') opts[key] = true;
    else if (REPEATABLE_FLAGS.has(key) && opts[key] !== undefined) { opts[key] = [].concat(opts[key], next); i++; }
    else if (LIST_FLAGS.has(key) && typeof opts[key] === 'string') { opts[key] = `${opts[key]},${next}`; i++; }
    else { opts[key] = next; i++; }
  }
  return opts;
}

function cmdListArms(opts) {
  for (const a of listArms()) console.log(`${a.id.padEnd(11)} ${a.condition}${a.note ? `  (${a.note})` : ''}`);
  console.log(`\n${ARM_SYNTAX}`);
  if (opts.arms && opts.arms !== true) {
    const repo = repoRootOf(opts);
    console.log(`\nResolved against ${repo} (local refs only, nothing is fetched or built):\n${formatArmRows(resolveArms(String(opts.arms).split(',').filter(Boolean), repo))}`);
  }
}

function cmdPrPlan(opts) {
  try {
    const p = planPr({
      ref: opts.ref, base: opts.base === undefined ? undefined : opts.base, suite: opts.suite === undefined ? undefined : opts.suite,
      replicates: opts.replicates, noVanilla: Boolean(opts['no-vanilla']), budgetCredits: opts['budget-credits'] === undefined ? null : Number(opts['budget-credits']),
      budgetUsd: opts['budget-usd'] === undefined ? null : Number(opts['budget-usd']), out: opts.out && opts.out !== true ? opts.out : null,
      seed: opts.seed, benchDir: opts['bench-dir'] ? require('node:path').resolve(opts['bench-dir']) : undefined,
      repoRoot: opts['repo-root'] && opts['repo-root'] !== true ? opts['repo-root'] : null,
    });
    console.log(p.text);
  } catch (e) {
    console.error(`pr-plan: ${e.message}`);
    process.exitCode = 2;
  }
}

// Every command the flag table (runner/lib/cli-flags.js) accepts, and the function that runs it. Heavy modules load when the command runs.
const DISPATCH = {
  run: (opts) => cmdRun(opts),
  'list-arms': (opts) => cmdListArms(opts),
  plugins: (opts) => require('./lib/plugins-cmd.js').cmdPlugins(opts),
  quickstart: (opts) => { process.exitCode = require('./lib/onboard/quickstart.js').cmdQuickstart(opts); },
  'init-agent': (opts) => require('./lib/onboard/init-agent.js').cmdInitAgent(opts),
  'pr-plan': (opts) => cmdPrPlan(opts),
  contrast: (opts) => evalCommands.cmdContrast(opts),
  judge: (opts) => evalCommands.cmdJudge(opts),
  report: (opts) => evalCommands.cmdReport(opts),
  'report-2x2': (opts) => evalCommands.cmdReport2x2(opts),
  recheck: (opts) => evalCommands.cmdRecheck(opts),
  regrade: (opts) => require('./lib/regrade.js').cmdRegrade(opts),
  explain: (opts) => evalCommands.cmdExplain(opts),
  trace: (opts) => evalCommands.cmdTrace(opts),
  'plant-policy-test': (opts) => require('./lib/plant/policy-test.js').cmdPlantPolicyTest(opts),
  'plant-host-check': (opts) => require('./lib/plant/host-check.js').cmdPlantHostCheck(opts),
  rows: (opts) => { process.exitCode = require('./lib/rows/cmd.js').cmdRows(opts); },
  'run-row': (opts) => { process.exitCode = require('./lib/rows/cmd.js').cmdRunRow(opts); },
  'run-queue': (opts) => { process.exitCode = require('./lib/rows/queue.js').cmdRunQueue(opts); },
  backfill: (opts) => evalCommands.cmdBackfill(opts),
  compare: (opts) => evalCommands.cmdCompare(opts),
  skills: (opts) => evalCommands.cmdSkills(opts),
  calibrate: (opts) => evalCommands.cmdCalibrate(opts),
  cap: (opts) => cmdCap(opts),
  scenarios: (opts) => cmdScenarios(opts),
  pack: (opts) => cmdPack(opts),
  tasks: (opts) => require('./lib/harbor-export.js').cmdTasks(opts),
  runs: (opts) => { process.exitCode = require('./lib/runs/cmd.js').cmdRuns(opts); },
  gc: (opts) => cleanup.cmdGc(opts),
  archive: (opts) => cleanup.cmdArchive(opts),
};

/**
 * Runs one bench command. `dispatch` is the name-to-function table: this file's own DISPATCH by default, or the
 * merged table of bench/bench.js, which adds the report-side commands a runner file may not load (D-342).
 * An accepted command missing from `dispatch` exits 2 with the entry that runs it.
 */
async function main(argv, dispatch = DISPATCH) {
  const [cmd, ...rest] = argv;
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(USAGE); return; }
  const opts = parseArgs(rest);
  if (opts.help !== undefined && COMMAND_NAMES.includes(cmd)) { console.log(commandHelp(cmd)); return; }
  const problem = COMMAND_NAMES.includes(cmd) ? checkArgs(cmd, opts) : null;
  if (problem) { console.error(`bench: ${problem}`); process.exitCode = 2; return; }
  if (Object.hasOwn(dispatch, cmd)) return dispatch[cmd](opts);
  if (COMMAND_NAMES.includes(cmd)) {
    console.error(`bench: ${cmd} runs from the top entry: node bench/bench.js ${cmd} ...`);
    process.exitCode = 2;
    return;
  }
  console.error(USAGE);
  process.exitCode = cmd ? 2 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`bench: ${e.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, main, KNOWN_ARMS, DISPATCH, USAGE };
