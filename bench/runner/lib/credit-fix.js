// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-432 / D-436: reads a run's credits as they really were. Results recorded before 9cfd9e55b hold a kiro-cli 3.7 turn twice;
// stream.js singleCountCredits finds those from the run's own stream. The result file is never rewritten (frozen studies stay as
// recorded); the run loader and the readers that open result.json themselves call this on what they read.
const fs = require('node:fs');
const path = require('node:path');
const { parseStream, singleCountCredits } = require('./stream.js');

const close = (a, b) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));

/**
 * `result` with credits (and creditsCharged when it equals them) corrected, plus creditsCorrected { from, rule }, when its stream
 * in `dir` shows the double count. The same object comes back for every other run: no stream, an unreadable stream, a right figure.
 */
function fixRunCredits(result, dir) {
  if (!result || typeof result.credits !== 'number' || !(result.credits > 0)) return result;
  let credits;
  try { credits = singleCountCredits(result.credits, parseStream(fs.readFileSync(path.join(dir, 'stream.jsonl'), 'utf8')).events); } catch { return result; }
  if (credits === result.credits) return result;
  const fixed = { ...result, credits, creditsCorrected: { from: result.credits, rule: 'D-432' } };
  if (close(result.creditsCharged, result.credits)) fixed.creditsCharged = credits;
  return fixed;
}

module.exports = { fixRunCredits };
