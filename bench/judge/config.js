// SPDX-License-Identifier: Apache-2.0
'use strict';

// Defaults for the judge phase. Every value can be overridden by a bench.js flag.
const DEFAULTS = {
  concurrency: 2,
  timeoutSec: 300,
  // A cut keeps the head of a file and drops the tail, so later sections never reach the judges and quotes from them
  // become "not found" downgrades. 16000 cut 52 of 84 long deliverables in one study; 60000 leaves room for them.
  limits: { maxFileChars: 60000, maxBundleChars: 150000 },
  // Judge-vs-human targets used by `calibrate score`.
  thresholds: { kappaMin: 0.6, agreementMin: 0.7, spearmanMin: 0.6 },
  // Cell flag when judges differ by more than this on a normalized 0..1 score.
  disagreeScore: 0.2,
};

const VERDICT_VALUE = { pass: 1, partial: 0.5, fail: 0 };

// rubric grades each criterion; pairwise picks a winner; graded gives each response of the pair a 1 to 5 grade.
const MODES = ['rubric', 'pairwise', 'graded'];

// The one family rule is judge/family.js familyOf; every check here reads it.
const { familyOf } = require('./family.js');
const { backendRegistry } = require('./backends.js');

// A Claude model by name anywhere in the id, whatever the prefix.
const namesClaude = (id) => /(^|[^a-z])(claude|anthropic)(?![a-z])/.test(String(id).toLowerCase());

/**
 * Throws when `judge` is "auto", a Claude model, or in the same known family as `subjectModel`. A judge of unknown
 * family passes here but never counts as a family (checkPanel) and is never seated (family.js judgeSeats).
 */
function checkJudgeModel(judge, subjectModel, agentFamily = null) {
  if (judge === 'auto') throw new Error('judge must be pinned, not "auto"');
  if (namesClaude(judge)) throw new Error(`judge "${judge}" is a Claude model; pick another provider`);
  const fam = familyOf(judge);
  // An outside agent states its family in its manifest (run-config agentFamily); that wins over the model id.
  if (fam && agentFamily === fam) throw new Error(`judge "${judge}" is in the same family (${fam}) as the agent under test`);
  if (fam && subjectModel && familyOf(subjectModel) === fam) {
    throw new Error(`judge "${judge}" is in the same family as the subject model "${subjectModel}"`);
  }
}

const MIN_PANEL_FAMILIES = 3;

/** The distinct known families of `judges`, in order. A judge of unknown family adds none. */
function families(judges) {
  return [...new Set(judges.map(familyOf).filter(Boolean))];
}

// A panel is only independent if no two judges share a model family. A judge of unknown family counts as none.
// `minFamilies` is the smallest panel the caller accepts (the judge command uses MIN_PANEL_FAMILIES unless overridden).
function checkPanel(judges, { minFamilies = 1 } = {}) {
  const seen = new Map();
  for (const j of judges) {
    const fam = familyOf(j);
    if (!fam) continue;
    if (seen.has(fam)) throw new Error(`judges "${seen.get(fam)}" and "${j}" are both ${fam} models; a panel needs one judge per family`);
    seen.set(fam, j);
  }
  if (seen.size < minFamilies) {
    throw new Error(`the judge panel has ${seen.size} known model family(ies) (${judges.join(', ') || 'none'}); at least ${minFamilies} are required. Add judges or pass --allow-small-panel.`);
  }
}

/**
 * The bundle limits for one task: an explicit flag value (`explicit.maxFileChars` / `maxBundleChars` true) wins, then the
 * task's own `bundleLimits`, then the default or flag value in `limits`.
 */
function effectiveLimits(task, limits, explicit = {}) {
  const own = task?.bundleLimits ?? {};
  const pick = (k) => (explicit[k] || own[k] === undefined ? limits[k] : own[k]);
  return { maxFileChars: pick('maxFileChars'), maxBundleChars: pick('maxBundleChars') };
}

const ARGV_PROMPT_BYTES = 120000;
let registry = null;

/**
 * The largest prompt, in bytes, the backend named `backendName` takes: its descriptor's `maxPromptBytes`, else
 * 120000, the safe size of one argv string (Linux caps it near 128 KiB) for a plugin backend that does not say.
 */
function maxPromptBytes(backendName) {
  return (registry ??= backendRegistry()).part(backendName)?.meta.maxPromptBytes ?? ARGV_PROMPT_BYTES;
}

module.exports = { effectiveLimits, maxPromptBytes, DEFAULTS, VERDICT_VALUE, MODES, MIN_PANEL_FAMILIES, families, checkJudgeModel, checkPanel };
