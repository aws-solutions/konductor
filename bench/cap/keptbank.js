// SPDX-License-Identifier: Apache-2.0
'use strict';

// The task bank of one batch, full or trimmed, rebuilt from the frozen files. The frozen tasks-<batch>.json always
// holds the full set; kept-<batch>.json (baselineformats.js validateKept) records each trim as the ids it kept.

/**
 * The scenarios of a batch after its latest trim.
 * @param {{scenarios: {id: string}[]}} tasks the parsed tasks-<batch>.json (the full set)
 * @param {{trims: {kept: string[]}[]}|null} kept the parsed kept-<batch>.json, or null when no trim was recorded
 * @returns {object[]} the full scenarios when `kept` is null, else those the latest trim kept, in file order
 */
function scenariosOf(tasks, kept) {
  if (!kept) return tasks.scenarios;
  const keep = new Set(kept.trims[kept.trims.length - 1].kept);
  return tasks.scenarios.filter((s) => keep.has(s.id));
}

/**
 * The trims of a batch in the form his `trims` field has: { run_id, threshold, min_per_batch, date, dropped }, where
 * `dropped` is the tasks that trim removed from the bank the one before it left. The report reads this form.
 * @returns {object[]} empty when `kept` is null
 */
function droppedTrims(tasks, kept) {
  if (!kept) return [];
  let bank = tasks.scenarios.map((s) => s.id);
  return kept.trims.map(({ kept: ids, ...rest }) => {
    const stay = new Set(ids);
    const dropped = bank.filter((id) => !stay.has(id));
    bank = bank.filter((id) => stay.has(id));
    return { ...rest, dropped };
  });
}

// D-370 (Fable 2026-12-05, Option 1): cap reads the full signed bank; his `plan` and `next` run the kept set. Every cap
// record and every report of his names the bank it used, and two readings on different banks are never compared.

/** The bank as words: `full 16` when every task is used, else `kept 11 of 16`. */
const bankLabel = (used, total) => (used === total ? `full ${total}` : `kept ${used} of ${total}`);

/**
 * The bank of a skill over its batches, each { tasks (the full tasks-<batch>.json), kept (its kept file or null) }.
 * @returns {{ used: number, total: number, label: string }}
 */
function bankOf(batches) {
  const used = batches.reduce((n, b) => n + scenariosOf(b.tasks, b.kept).length, 0);
  const total = batches.reduce((n, b) => n + b.tasks.scenarios.length, 0);
  return { used, total, label: bankLabel(used, total) };
}

/** The arms a trim may name: the run it read ran under a konductor agent, or with none. */
const TRIM_ARMS = ['konductor', 'vanilla'];

/**
 * Which arm's run did a trim: { arm, recorded }. A trim written before the `arm` field reads as konductor, recorded
 * false: his runner (scripts/bench/lib/runner.js) runs every arm under a konductor agent and refuses one with none.
 */
const trimArm = (trim) => (trim.arm ? { arm: trim.arm, recorded: true } : { arm: 'konductor', recorded: false });

/**
 * The bank shared by readings of one skill that are about to be compared, each { name, bank }. Throws when one names
 * no bank or two name different banks: a gap read on 16 tasks and one read on 11 are not the same measurement.
 * @returns {string} the bank
 */
function sameBank(readings) {
  const none = readings.filter((r) => !r.bank);
  if (none.length) throw new Error(`${none.map((r) => r.name).join(', ')} names no bank, so it cannot be compared`);
  if (new Set(readings.map((r) => r.bank)).size > 1) {
    throw new Error(`mixed task banks: ${readings.map((r) => `${r.name} on ${r.bank}`).join(', ')}; compare readings made on one bank`);
  }
  return readings[0].bank;
}

module.exports = { scenariosOf, droppedTrims, bankLabel, bankOf, TRIM_ARMS, trimArm, sameBank };
