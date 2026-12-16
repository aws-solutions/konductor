// SPDX-License-Identifier: Apache-2.0
'use strict';

// Judgments a seat made from a provider prompt cache, and setting them aside so the judge job asks them again.
//
// Every judge call must be a fresh session (D-466). Before the nonce fix (da394cfa2) grok read a cache on part of its
// calls; the ledger keeps each call's tokens, so those judgments can be found again. `judge --redo-cached SEAT` moves
// them to `<run>/judgments-cached-aside/` (kept, never deleted); the job then sees them as missing and asks only those.
// The call that replaces one settles again in the ledger with no cache read, so a rerun finds nothing more to redo.

const fs = require('fs');
const path = require('path');

const ASIDE_DIR = 'judgments-cached-aside';

/**
 * The judgments of `seat` on `scale` in run `runId` whose LAST judge settle in the ledger read a provider prompt cache.
 * A ledger label is `<skill>/<batch>/<task>:<scale>:<seat>:<arm>` (judge-job.js jobLabel).
 * @param {object} args { ledgerFile, runId, seat, scale, skills } where `skills` limits the skills (a list).
 * @returns {Array<{ label, skill, batch, taskId, arm }>} sorted by label.
 */
function cachedJudgments({ ledgerFile, runId, seat, scale, skills }) {
  if (!fs.existsSync(ledgerFile)) return [];
  const wanted = new Set(skills);
  const last = new Map();
  for (const line of fs.readFileSync(ledgerFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // shortcut: a torn last line is skipped here; the ledger reader itself reports it on the paid path
    }
    // `kind` is optional in a settle (ledger.js); the `:scale:seat:arm` label is a judgment's alone.
    if (entry.type !== 'settle' || entry.run !== runId) continue;
    const [where, entryScale, entrySeat, arm] = String(entry.label).split(':');
    const [skill, batch, taskId] = String(where).split('/');
    if (entryScale !== scale || entrySeat !== seat || !wanted.has(skill) || !batch || !taskId || !arm) continue;
    last.set(entry.label, { label: entry.label, skill, batch, taskId, arm, cached: (entry.tokens?.cache_read_tokens || 0) > 0 });
  }
  return [...last.values()].filter((x) => x.cached).map(({ cached, ...x }) => x).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Moves the cached judgments of `seat` (cachedJudgments) out of the run's judgments folder, or only counts them on a
 * dry run. A judgment file already gone (asked again, or never stored) is skipped. An older copy in the aside folder is
 * kept: the new one gets a `.<n>` suffix.
 * @param {object} args { layout, seat, scale, skills, dryRun, only } where `only` (a Set of labels, or null) keeps the
 *   judgments the job's plan would ask: one it leaves out (stale rules, say) would be moved and never asked again.
 * @returns {{ seat, found: number, moved: number, labels: string[] }} `labels` the judgments that will be asked again.
 */
function setAsideCached({ layout, seat, scale, skills, dryRun = false, only = null }) {
  const found = cachedJudgments({ ledgerFile: layout.ledgerFile, runId: layout.runId, seat, scale, skills });
  const labels = [];
  let moved = 0;
  for (const x of found) {
    if (only && !only.has(x.label)) continue;
    const file = layout.judgmentFile(scale, x.skill, x.batch, x.taskId, seat, x.arm);
    if (!fs.existsSync(file)) continue;
    labels.push(x.label);
    if (dryRun) continue;
    // The run folder the file sits in: a shared control run keeps the `without` arm in another run (layout.js).
    const cut = file.lastIndexOf(`${path.sep}judgments${path.sep}`);
    const runDir = file.slice(0, cut);
    const rel = file.slice(cut + 1);
    let dest = path.join(runDir, ASIDE_DIR, rel);
    for (let n = 1; fs.existsSync(dest); n += 1) dest = path.join(runDir, ASIDE_DIR, `${rel}.${n}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(file, dest);
    moved += 1;
  }
  return { seat, found: found.length, moved, labels };
}

module.exports = { ASIDE_DIR, cachedJudgments, setAsideCached };
