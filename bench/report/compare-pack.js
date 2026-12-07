// SPDX-License-Identifier: Apache-2.0
'use strict';

// What makes two runs comparable on the task side (docs/method.md, "Comparing runs across pack versions"): the per-task
// input hashes (run-config taskInputHashes: fixture, hidden dir, shared hidden helpers) of the tasks both runs used.
// The whole-tree contentHash and the pack hash (packSha256) only change when something in the pack changed; they gate
// nothing when both runs carry per-task hashes. A pack hash difference is a warning.

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** True when both run configs carry per-task input hashes, so the whole contentHash need not match. */
const bothHaveTaskInputs = (a, b) => Boolean(a?.taskInputHashes && b?.taskInputHashes);

/** The refusal text naming the shared tasks whose inputs differ, or null. */
function taskInputRefusal(baseCfg, headCfg) {
  if (!bothHaveTaskInputs(baseCfg, headCfg)) return null;
  const differ = Object.keys(baseCfg.taskInputHashes).filter((id) => id in headCfg.taskInputHashes && !same(baseCfg.taskInputHashes[id], headCfg.taskInputHashes[id])).sort();
  return differ.length ? `task inputs differ for ${differ.join(', ')} (fixture, hidden tests or shared helpers changed between the runs)` : null;
}

const packLabel = (c) => `${c.packName ?? 'unnamed pack'} ${c.packVersion ?? '(no version)'}`;

/** A warning when the two runs recorded different pack hashes, or null (also null when either run recorded none). */
function packWarning(baseCfg, headCfg) {
  if (!baseCfg?.packSha256 || !headCfg?.packSha256 || baseCfg.packSha256 === headCfg.packSha256) return null;
  return `pack hash differs: base ${packLabel(baseCfg)} vs head ${packLabel(headCfg)}; the tasks both runs used still have equal inputs, so the runs compare`;
}

module.exports = { taskInputRefusal, packWarning, bothHaveTaskInputs };
