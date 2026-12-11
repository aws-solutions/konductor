// SPDX-License-Identifier: Apache-2.0
/**
 * The host-memory guard of a job start (owner 12-11): a job's peak memory is how many calls run at once times the
 * memory one call holds, and job.js refuses to start when the host's available memory (MemAvailable) cannot hold
 * that peak plus HEADROOM_MB. The plan prints the same peak. Pure apart from reading /proc/meminfo.
 */
'use strict';

const fs = require('fs');

const { judgeBackend, judgeConcurrency, seatsOf } = require('./config');

/**
 * Memory one call holds, in MB, by the process that makes it. opencode: the owner's reading of the row-54 grok
 * calls, 1.2 to 1.5 GB each (12-11), at the top. shortcut: kiro-cli and Claude Code are not measured yet; these are
 * guesses on the safe side, to replace with a ps reading of a live call.
 */
const CALL_RSS_MB = Object.freeze({ opencode: 1500, kiro: 600, claude: 800 });
/** What the host keeps free on top of the peak: the gateway, the agent sessions and the page cache. */
const HEADROOM_MB = 4096;
/** Checklist writer calls at once (checklist-job.js CHECKLIST_CONCURRENCY; a test keeps the two equal). */
const CHECKLIST_CALLS = 4;

/**
 * The peak memory of one job: { mb, parts: [{ what, calls, mb }] }.
 * @param {string} job pairs, checklists or judge
 * @param {object} config the loaded settings (concurrency, backends)
 */
function peakRssMb(job, config) {
  let parts;
  if (job === 'judge')
    parts = seatsOf(config).map((seat) => {
      const calls = judgeConcurrency(config, seat);
      return { what: `judge ${seat}`, calls, mb: calls * CALL_RSS_MB[judgeBackend(config, seat)] };
    });
  else if (job === 'pairs') {
    const calls = config.subject_concurrency;
    parts = [{ what: 'answers', calls, mb: calls * CALL_RSS_MB[config.subject_backend === 'kiro' ? 'kiro' : 'claude'] }];
  } else parts = [{ what: 'checklists', calls: CHECKLIST_CALLS, mb: CHECKLIST_CALLS * CALL_RSS_MB.opencode }];
  return { mb: parts.reduce((sum, part) => sum + part.mb, 0), parts };
}

/** MemAvailable of `file` in MB, or null when it cannot be read (not Linux). */
function availableMb(file = '/proc/meminfo') {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const kb = /^MemAvailable:\s+(\d+) kB$/m.exec(text)?.[1];
  return kb === undefined ? null : Math.floor(Number(kb) / 1024);
}

module.exports = { CALL_RSS_MB, HEADROOM_MB, CHECKLIST_CALLS, peakRssMb, availableMb };
