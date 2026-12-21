// SPDX-License-Identifier: Apache-2.0
'use strict';

// The exact process(es) a row starts: the interpreter, the script of the row's checkout with its args, and the env. It mirrors the
// workspace launchers (scripts/run-rerun-v5.sh): KONDUCTOR_WS is the workspace and KONDUCTOR_OPS the checkout the script is read from.

const path = require('node:path');
const { checkoutDir, expand } = require('./registry.js');

/** The args the caps add: `--flag value` for each arg cap. Env caps go to the env, fixed caps (set inside the script) add nothing. */
function capArgs(row) {
  return (row.caps || []).filter((c) => c.via === 'arg').flatMap((c) => [c.flag, String(c.value)]);
}

function expandArgs(tokens, row, ws, each) {
  return tokens.flatMap((t) => {
    if (t === '{caps}') return capArgs(row);
    if (t === '{each}') return each;
    return [expand(t, row, ws)];
  });
}

function rowEnv(row, ws, overrides) {
  const env = { KONDUCTOR_WS: ws, KONDUCTOR_OPS: checkoutDir(row, ws) };
  for (const [k, v] of Object.entries(row.env || {})) env[k] = expand(v, row, ws);
  for (const c of row.caps || []) if (c.via === 'env') env[c.name] = String(c.value);
  for (const [flag, value] of Object.entries(overrides || {})) {
    if (!/^\d+$/.test(String(value))) throw new Error(`${flag} must be a whole number`);
    env[row.overrides[flag]] = String(value);
  }
  return env;
}

/**
 * The invocations of a row, in order: one, or one per `each` entry. plan picks planArgs (the free check) over args;
 * again adds againArgs.
 * overrides: {flag: value}, each flag named in the row's `overrides` table (a whole number, given to the script as that env var).
 */
function buildCommands(row, { ws, plan, prep, overrides, again }) {
  const script = path.join(checkoutDir(row, ws), row.script);
  const cmd = script.endsWith('.js') ? process.execPath : 'bash';
  const env = rowEnv(row, ws, overrides);
  // A prep step (row field prep) runs once, not per `each` entry.
  if (prep) return [{ cmd, args: [script, ...expandArgs((plan ? row.prep.planArgs : row.prep.args) || [], row, ws, [])], env }];
  // run-row --again adds the row's againArgs (row 70: --again, a fresh round instead of a resume), to the plan too.
  const tokens = [...((plan ? row.planArgs : row.args) || []), ...(again ? row.againArgs || [] : [])];
  return (row.each || [[]]).map((each) => ({ cmd, args: [script, ...expandArgs(tokens, row, ws, each)], env }));
}

/** The job.js stages that call Bedrock (the checklist writer and the judges); `pairs` answers through Kiro CLI only. */
const BEDROCK_STAGES = ['checklists', 'judge'];

/**
 * Why a row's Bedrock stages would have no AWS profile, or null. A job.js row with a checklists or judge entry names its
 * profile in its env (`AWS_PROFILE`), so it does not depend on the shell that starts it: 12-15, row 56-b1 started from the
 * overnight queue with no AWS_PROFILE and stopped at its checklists after 546 answers, where 56a, started from a shell
 * that had one, ran through.
 */
function awsProfileProblem(row) {
  const bedrock = /(^|\/)job\.js$/.test(row.script || '') && (row.each || []).some((e) => BEDROCK_STAGES.includes(e[0]));
  return bedrock && !(row.env || {}).AWS_PROFILE ? `row ${row.id} names no AWS profile for its ${BEDROCK_STAGES.join(' and ')} stages: set "AWS_PROFILE" in its env in rows.json` : null;
}

module.exports = { buildCommands, awsProfileProblem };
