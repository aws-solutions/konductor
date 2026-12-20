// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of bench.js, one module per command (B-016). BLOCKS is the table, in print order; buildUsage joins it with the
// arm syntax and the closing sentence. Add a command's usage as lib/usage/<name>.js and one line here.

const BLOCKS = [
  ['run', require('./run.js')],
  ['judge', require('./judge.js')],
  ['explain', require('./explain.js')],
  ['trace', require('./trace.js')],
  ['entry-tools', require('./entry-tools.js')],
  ['plant-policy-test', require('./plant-policy-test.js')],
  ['plant-host-check', require('./plant-host-check.js')],
  ['plant-report', require('./plant-report.js')],
  ['rows', require('./rows.js')],
  ['report', require('./report.js')],
  ['report-2x2', require('./report-2x2.js')],
  ['contrast', require('./contrast.js')],
  ['pr-plan', require('./pr-plan.js')],
  ['recheck', require('./recheck.js')],
  ['regrade', require('./regrade.js')],
  ['gc', require('./gc.js')],
  ['archive', require('./archive.js')],
  ['backfill', require('./backfill.js')],
  ['compare', require('./compare.js')],
  ['pack', require('./pack.js')],
  ['tasks', require('./tasks.js')],
  ['runs', require('./runs.js')],
  ['skills', require('./skills.js')],
  ['scenarios', require('./scenarios.js')],
  ['cap', require('./cap.js')],
  ['calibrate', require('./calibrate.js')],
  ['plugins', require('./plugins.js')],
  ['quickstart', require('./quickstart.js')],
  ['init-agent', require('./init-agent.js')],
  // list-arms stays last: the arm syntax printed after the blocks belongs to it (cli-args.test.js reads the flags per block).
  ['list-arms', require('./list-arms.js')],
];

const CLOSING = 'An unknown flag is an error (exit 2) and nothing runs. --help and -h print this text.';

/** The whole usage text: "Usage:", every block, the arm syntax (armSyntax) and the closing sentence. */
function buildUsage(armSyntax) {
  return ['Usage:', ...BLOCKS.map(([, text]) => text), '', armSyntax, '', CLOSING].join('\n');
}

const COMMAND_HEAD = /^ {2}node bench\/(?:runner\/)?bench\.js ([a-z0-9-]+)/;

/**
 * The block of one command in `usage` (the text buildUsage returns): from its first "node ... <cmd>" line up to the next line
 * that opens another command or is blank. Null when no line opens `cmd`.
 */
function commandUsage(usage, cmd) {
  const lines = usage.split('\n');
  const first = lines.findIndex((l) => (l.match(COMMAND_HEAD) || [])[1] === cmd);
  if (first < 0) return null;
  let end = first + 1;
  while (end < lines.length && lines[end] !== '' && !(COMMAND_HEAD.test(lines[end]) && lines[end].match(COMMAND_HEAD)[1] !== cmd)) end++;
  return lines.slice(first, end).join('\n');
}

module.exports = { BLOCKS, buildUsage, commandUsage };
