// SPDX-License-Identifier: Apache-2.0
'use strict';

// When the AWS keys of a row's jobs end, beside the row's expected hours (D-463). A job.js job writes
// <root>/bench/out/<run>/signin.json ({expires_at, written_at, job}, time only, scripts/bench/lib/aws-credentials.js) each
// time it exports or renews keys; this reads the newest one across the row's run folders. No credential file is read.
// shortcut: it shows what the last job saw, so after a new sign-in it reads old until the next job exports keys; a
// job-free sign-in check would need an AWS call.

const path = require('node:path');
const { readJsonOrNull } = require('../util.js');
const { checkoutDir, expand } = require('./registry.js');

/** The value after `flag` in an arg list, or null. */
const valueOf = (args, flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};

/** The run folders a row's job.js entries write: <root>/bench/out/<run>, root from --root (else the checkout). */
function runDirs(row, ws) {
  const tokens = (row.args || []).filter((t) => t !== '{each}');
  const dirs = new Set();
  for (const each of row.each || [[]]) {
    const args = [...each, ...tokens];
    const run = valueOf(args, '--run');
    if (!run) continue;
    const root = valueOf(args, '--root');
    dirs.add(path.join(root ? expand(root, row, ws) : checkoutDir(row, ws), 'bench', 'out', run));
  }
  return [...dirs];
}

/** The newest sign-in record of the row's run folders, or null. */
function latestSignin(row, ws) {
  const recs = runDirs(row, ws).map((d) => readJsonOrNull(path.join(d, 'signin.json'))).filter((r) => r && r.written_at);
  return recs.sort((a, b) => String(b.written_at).localeCompare(String(a.written_at)))[0] || null;
}

const stamp = (ms) => new Date(ms).toISOString().replace(/^\d{4}-(\d\d)-(\d\d)T(\d\d:\d\d).*$/, '$1-$2 $3 UTC');

/**
 * One line for a row: "sign-in ends MM-DD HH:MM UTC, row needs ~N h", with a WARNING when the hours left are fewer than
 * the row's `hours`; null when neither is known.
 */
function signinLine(row, ws, now = Date.now()) {
  const rec = latestSignin(row, ws);
  const ends = rec && rec.expires_at ? Date.parse(rec.expires_at) : NaN;
  const needs = Number.isFinite(row.hours) ? `row needs ~${row.hours} h` : null;
  if (!Number.isFinite(ends)) return needs ? `sign-in end not known yet (a job records it when it exports AWS keys), ${needs}` : null;
  const head = `sign-in ${ends > now ? 'ends' : 'ended'} ${stamp(ends)}`;
  if (!needs) return head;
  const left = Math.max(0, (ends - now) / 3600000);
  return `${head}, ${needs}${left < row.hours ? `; WARNING: ${left.toFixed(1)} h left, sign in again right before the start` : ''}`;
}

module.exports = { runDirs, latestSignin, signinLine };
