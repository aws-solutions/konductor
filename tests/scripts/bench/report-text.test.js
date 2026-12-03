// SPDX-License-Identifier: Apache-2.0
// Tests for the text the markdown reports share (scripts/bench/lib/report-text.js).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  CONTROLS_LINE,
  NOT_RUN,
  controlsTable,
  coverageText,
  formatAgree,
  formatGap,
  formatInterval,
  formatLoaded,
  formatRate,
  formatReading,
  formatUsd,
  guardBatchCell,
  guardCell,
  oneLine,
  spendSentences,
} = require('../../../scripts/bench/lib/report-text');

test('oneLine: one line, no table or list break, and no link, image or tag', () => {
  assert.equal(oneLine('a\r\nb\tc'), 'a b c');
  assert.equal(oneLine('x | `y`'), "x ' 'y'");
  assert.equal(oneLine('  many   spaces  '), 'many spaces');
  assert.equal(
    oneLine('<img src=x> [t](http://example.test)'),
    '&lt;img src=x> [t]\\(http://example.test)',
  );
  // A backslash before `<` must not cancel the escape: no `<` is left in the output, whatever comes before it.
  for (const text of ['\\<img src=x>', '\\\\<img src=x>', '\\\\\\<b>']) {
    const shown = oneLine(text);
    assert.ok(!shown.includes('<'), shown);
    assert.ok(
      shown.endsWith(text.slice(text.indexOf('<')).replace('<', '&lt;')),
      shown,
    );
  }
  assert.equal(oneLine(42), '42');
  assert.equal(oneLine(null), 'null');
});

test('formatGap: two decimals with a sign, two significant digits for a figure that would print as zero, n/a for no number', () => {
  assert.equal(formatGap(1.234), '+1.23');
  assert.equal(formatGap(0), '+0.00');
  assert.equal(formatGap(-0.5), '-0.50');
  assert.equal(formatGap(0.004), '+0.0040');
  assert.equal(formatGap(-0.004), '-0.0040');
  for (const value of [null, undefined, '1'])
    assert.equal(formatGap(value), 'n/a');
});

test('formatInterval: both ends in the given format, n/a when it is not a pair', () => {
  assert.equal(formatInterval([-0.25, 1.5]), '[-0.25, +1.50]');
  assert.equal(
    formatInterval([0.1, 0.2], (value) => `${value * 100}%`),
    '[10%, 20%]',
  );
  for (const value of [null, undefined, 'x', {}, 3])
    assert.equal(formatInterval(value), 'n/a');
});

test('formatReading: the gap, its interval and the task count, n/a without a mean', () => {
  assert.equal(
    formatReading({ mean_gap: 0.5, t_interval: [0.1, 0.9], tasks_counted: 7 }),
    '+0.50 [+0.10, +0.90] (n=7)',
  );
  assert.equal(
    formatReading({ mean_gap: 0.5, t_interval: null, tasks_counted: 2 }),
    '+0.50 n/a (n=2)',
  );
  for (const value of [null, undefined, {}, { mean_gap: null }])
    assert.equal(formatReading(value), 'n/a');
});

test('CONTROLS_LINE says what every controls status means for the readings', () => {
  assert.deepEqual(Object.keys(CONTROLS_LINE), ['PASS', 'FAIL', 'NONE']);
  assert.match(CONTROLS_LINE.FAIL, /not trusted/);
  assert.match(CONTROLS_LINE.NONE, /no control/);
});

test('controlsTable: a row per control with its checks and what is missing; a control that is not run shows only what is missing', () => {
  assert.deepEqual(controlsTable([]), ['No control was read in this report.']);
  const lines = controlsTable([
    [
      'convention-control',
      {
        status: 'PASS',
        checks: [
          { ok: true, name: 'B gap above 0', detail: '+2.78' },
          { ok: false, name: 'A | gap', detail: '`x`' },
        ],
        missing: [],
      },
    ],
    [
      'ladder',
      {
        status: NOT_RUN,
        checks: [{ ok: true, name: 'never shown', detail: 'x' }],
        missing: ['the D0 judgments', 'the <D4> judgments'],
      },
    ],
  ]);
  assert.deepEqual(lines, [
    '| Control | Verdict | Checks |',
    '| --- | --- | --- |',
    "| `convention-control` | **PASS** | ok: B gap above 0 (+2.78)<br>NO: A ' gap ('x') |",
    '| `ladder` | **NOT RUN** | missing: the D0 judgments; the &lt;D4> judgments |',
  ]);
});

test('the small cell formatters: a rate, dollars, the loaded count and the batch agreement', () => {
  assert.equal(formatRate(0.456), '46%');
  assert.equal(formatRate(null), 'n/a');
  assert.equal(formatUsd(3), '$3.00');
  assert.equal(formatLoaded({ loaded: 12, attempted: 15 }), '12 of 15');
  assert.equal(formatLoaded(null), 'n/a');
  assert.equal(
    formatLoaded({ loaded: 12, attempted: 15, unknown: 3 }),
    '12 of 15, 3 unknown',
  );
  assert.equal(formatAgree(null), 'n/a (one batch)');
  assert.equal(formatAgree(true), 'yes');
  assert.equal(formatAgree(false), 'no');
});

test('the guard cells: pooled with its loss, a note when there is no data, and one batch', () => {
  assert.equal(guardCell(null), 'n/a');
  assert.equal(
    guardCell({ data: false, note: 'no guard data' }),
    'no guard data',
  );
  const guard = {
    data: true,
    gap: { mean_gap: 1, t_interval: [0.5, 1.5] },
    loss: true,
    loss_batches: ['b1', 'b|2'],
  };
  assert.equal(guardCell(guard), "+1.00 [+0.50, +1.50], GUARD LOSS in b1, b'2");
  assert.equal(
    guardCell({ ...guard, loss: false }),
    '+1.00 [+0.50, +1.50], no loss',
  );
  assert.equal(guardBatchCell(undefined), 'n/a');
  assert.equal(guardBatchCell({ data: false, note: 'a | note' }), "a ' note");
  assert.equal(
    guardBatchCell({
      data: true,
      with_rate: 1,
      without_rate: 0.25,
      loss: true,
    }),
    '100% with / 25% without (GUARD LOSS)',
  );
});

test('the coverage text lists every judgment state, and the spend sentences add one for each kind of charged call', () => {
  assert.equal(
    coverageText({
      tasks: 5,
      tasks_counted: 4,
      done: 24,
      expected: 30,
      pending: 3,
      stale: 1,
      waiting: 1,
      not_loaded: 1,
      ineligible: 0,
      other_arm_unusable: 1,
    }),
    '4 of 5 tasks counted; judgments 24 of 30 done, 3 pending (1 stale), 1 waiting, 1 not loaded, 0 not eligible, 1 other arm unusable.',
  );
  const spend = {
    run_spent_usd: 1.5,
    run_reserved_usd: 0.25,
    ledger_total_usd: 9,
    ledger_calls: 12,
    estimated_calls: 0,
    estimated_usd: 0,
    unstarted_calls: 0,
    ledger_estimated_calls: 0,
    ledger_estimated_usd: 0,
  };
  assert.deepEqual(spendSentences(spend), [
    'This run: $1.50 spent, $0.25 reserved. The ledger: $9.00 over 12 calls.',
  ]);
  assert.equal(
    spendSentences({
      ...spend,
      estimated_calls: 2,
      estimated_usd: 0.5,
      unstarted_calls: 1,
      ledger_estimated_calls: 5,
      ledger_estimated_usd: 1.25,
    }).length,
    4,
  );
});
