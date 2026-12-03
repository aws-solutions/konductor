// SPDX-License-Identifier: Apache-2.0
/**
 * The text the reports are made of, in one place so report.md and report.html print a gap, an interval, a reading,
 * a guard result, a coverage line and the spend the same way: one line of free text that cannot break a table or load
 * anything, a signed gap, an interval, a reading with its task count, the controls line and table, and the fixed
 * sentences of the report head.
 */
'use strict';

/** The verdict of a control that has no usable judgments. */
const NOT_RUN = 'NOT RUN';

/**
 * Text read from a record or a name, on one line, with no character that could break a list or a table, and no link,
 * image or HTML tag: `<` becomes the entity `&lt;` (a backslash escape would fail on a text that already holds a
 * backslash before `<`) and the `](` of a link is escaped, so a viewer shows the text and loads nothing.
 */
const oneLine = (text) =>
  String(text)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[|`]/g, "'")
    .replace(/</g, '&lt;')
    .replace(/\]\(/g, ']\\(')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * A gap or interval end to 2 decimals with its sign, or to 2 significant digits when it is not 0 but would print as 0
 * (+0.00 or -0.00): a label read from such an end then shows the figure that decided it. `n/a` for no number.
 */
const formatGap = (value) => {
  if (typeof value !== 'number') return 'n/a';
  const shown =
    value !== 0 && Number(value.toFixed(2)) === 0
      ? value.toPrecision(2)
      : value.toFixed(2);
  return `${value >= 0 ? '+' : ''}${shown}`;
};

/** `[low, high]` with each end printed by `format` (default formatGap), or `n/a` when there is no interval. */
const formatInterval = (interval, format = formatGap) =>
  Array.isArray(interval)
    ? `[${format(interval[0])}, ${format(interval[1])}]`
    : 'n/a';

/** A reading ({ mean_gap, t_interval, tasks_counted }) as `gap [interval] (n=tasks)`, or `n/a` with no mean. */
const formatReading = (reading) =>
  reading && typeof reading.mean_gap === 'number'
    ? `${formatGap(reading.mean_gap)} ${formatInterval(reading.t_interval)} (n=${reading.tasks_counted})`
    : 'n/a';

/** The bold first words of the banner a stub run's report starts with, and the sentence after them. */
const STUB_HEADLINE = 'STUB DATA: not a measurement.';
const STUB_DETAIL =
  'This run used the stub provider, which makes up its answers, judgments and costs. Nothing below says anything about a skill.';

/** What a run with a failed control says after `controls: FAIL`. */
const CONTROLS_FAIL_DETAIL =
  'A control failed or was not run, so this run is not trusted and its labels are withheld below (`report.json` keeps them, with `labels_published` false). Look first at the judge prompt, the model IDs and the checklist writer, not at the skills.';

/** How to read a label, printed once near the top of a report. */
const HOW_TO_READ_LABEL =
  'How to read a label: it describes one run on generated tasks under one judge panel. It is not a keep or prune verdict. `teaches conventions` is a call for a person: the model follows the skill\'s rules, and a neutral judge cannot say whether the team wants them. `helps quality` has no positive control yet: read it as "A\'s interval is above 0 on these tasks" and nothing stronger.';

const formatRate = (value) =>
  typeof value === 'number' ? `${Math.round(value * 100)}%` : 'n/a';
const formatUsd = (value) => `$${value.toFixed(2)}`;
/**
 * `12 of 15`: the tasks A reads whose with answer loaded the skill, with `, 3 unknown` for those whose with answer is
 * missing or stale, or `n/a` for a skill that could not be read.
 */
const formatLoaded = (loaded) =>
  !loaded
    ? 'n/a'
    : `${loaded.loaded} of ${loaded.attempted}${loaded.unknown ? `, ${loaded.unknown} unknown` : ''}`;
const formatAgree = (value) =>
  value === null ? 'n/a (one batch)' : value ? 'yes' : 'no';

/** The guard cell of the label table: the pooled guard gap and the loss, or "no guard data". */
function guardCell(guard) {
  if (!guard) return 'n/a';
  if (!guard.data) return guard.note;
  const loss = guard.loss
    ? `GUARD LOSS in ${guard.loss_batches.map(oneLine).join(', ')}`
    : 'no loss';
  return `${formatGap(guard.gap.mean_gap)} ${formatInterval(guard.gap.t_interval)}, ${loss}`;
}

/** The guard cell of one batch of a skill's table, from its guard report entry (or none). */
function guardBatchCell(entry) {
  if (!entry) return 'n/a';
  if (!entry.data) return oneLine(entry.note);
  return `${formatRate(entry.with_rate)} with / ${formatRate(entry.without_rate)} without${entry.loss ? ' (GUARD LOSS)' : ''}`;
}

/** The judgment states of one reading: `4 of 4 tasks counted; judgments 24 of 24 done, 0 pending (0 stale), ...`. */
const coverageText = (coverage) =>
  `${coverage.tasks_counted} of ${coverage.tasks} tasks counted; judgments ${coverage.done} of ${coverage.expected} done, ${coverage.pending} pending (${coverage.stale} stale), ${coverage.waiting} waiting, ${coverage.not_loaded} not loaded, ${coverage.ineligible} not eligible, ${coverage.other_arm_unusable} other arm unusable.`;

/**
 * The sentences of the spend part, from the spend of a report: this run's spend, then one sentence for each of the
 * calls charged at their mean, the calls charged 0 and the shared ledger's own estimated calls, when there are any.
 */
function spendSentences(spend) {
  const sentences = [
    `This run: ${formatUsd(spend.run_spent_usd)} spent, ${formatUsd(spend.run_reserved_usd)} reserved. The ledger: ${formatUsd(spend.ledger_total_usd)} over ${spend.ledger_calls} calls.`,
  ];
  if (spend.estimated_calls)
    sentences.push(
      `${spend.estimated_calls} call(s) of this run reported no usable cost and are charged at their mean (${formatUsd(spend.estimated_usd)}).`,
    );
  if (spend.unstarted_calls)
    sentences.push(
      `${spend.unstarted_calls} call(s) of this run ended before a model step started and are charged ${formatUsd(0)}.`,
    );
  if (spend.ledger_estimated_calls > spend.estimated_calls)
    sentences.push(
      `The whole ledger, shared with other runs, holds ${spend.ledger_estimated_calls} call(s) charged at their mean (${formatUsd(spend.ledger_estimated_usd)}).`,
    );
  return sentences;
}

/** What each controls status says about the readings, after `Controls: **<status>**`. */
const CONTROLS_LINE = Object.freeze({
  PASS: 'every control the run includes passes',
  FAIL: 'a control failed or was not run, so the readings are not trusted',
  NONE: 'no control was read in this report, so the readings are not trusted',
});

/**
 * The lines of the controls table for `controls`, a list of [name, evaluation]: the name, the verdict and the checks. A
 * control that is not run has no verdict to explain, so only what is missing is shown, as its checks read readings
 * that are not there. No control gives one line that says so.
 */
function controlsTable(controls) {
  if (!controls.length) return ['No control was read in this report.'];
  const lines = ['| Control | Verdict | Checks |', '| --- | --- | --- |'];
  for (const [name, evaluation] of controls) {
    const checks =
      evaluation.status === NOT_RUN
        ? []
        : evaluation.checks.map(
            (entry) =>
              `${entry.ok ? 'ok' : 'NO'}: ${oneLine(entry.name)} (${oneLine(entry.detail)})`,
          );
    const missing = evaluation.missing.length
      ? [`missing: ${evaluation.missing.map(oneLine).join('; ')}`]
      : [];
    lines.push(
      `| \`${oneLine(name)}\` | **${evaluation.status}** | ${[...checks, ...missing].join('<br>')} |`,
    );
  }
  return lines;
}

module.exports = {
  NOT_RUN,
  CONTROLS_LINE,
  STUB_HEADLINE,
  STUB_DETAIL,
  CONTROLS_FAIL_DETAIL,
  HOW_TO_READ_LABEL,
  oneLine,
  formatGap,
  formatInterval,
  formatReading,
  formatRate,
  formatUsd,
  formatLoaded,
  formatAgree,
  guardCell,
  guardBatchCell,
  coverageText,
  spendSentences,
  controlsTable,
};
