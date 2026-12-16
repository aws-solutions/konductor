// SPDX-License-Identifier: Apache-2.0
'use strict';

// Ops growth lint (DEBT D-352): the number of shell scripts under bench/ops, counted by bench/scripts/count-ops.js (the
// rule the nightly grade uses too: `find bench/ops -name '*.sh' | wc -l`), may not pass the limit in ops-growth-baseline.json.
// The limit only goes down: when scripts are merged or retired, lower it to the new count. Raise it only on purpose,
// with the reason in the baseline's _comment and the D-352 row.
// Total shell lines (`lineLimit`) are capped the same way, since the script limit has no slack and growth shows only in
// lines. shortcut: unlike the script limit, the line count may sit under lineLimit without failing; lower it by hand.

const test = require('node:test');
const assert = require('node:assert/strict');
// The counting rule lives in one place, shared with the nightly grade; its own tests are in count-ops.test.js.
const { countOps } = require('../../scripts/count-ops.js');

test('ops growth: bench/ops shell lines stay at or under lineLimit in ops-growth-baseline.json', () => {
  const { lineLimit, lines } = countOps();
  assert.ok(Number.isInteger(lineLimit) && lineLimit > 0, 'ops-growth-baseline.json needs an integer lineLimit');
  assert.ok(lines <= lineLimit, `bench/ops has ${lines} shell lines, over the line limit of ${lineLimit}. The script limit has `
    + 'no slack, so growth shows only in lines: shorten a script or fold one into a parameterized script. Raise lineLimit '
    + 'in ops-growth-baseline.json only on purpose, with the reason there and in DEBT D-352.');
});

test('ops growth: bench/ops holds no more shell scripts than ops-growth-baseline.json allows, and the limit is the count', () => {
  const { limit, scripts: count } = countOps();
  assert.ok(count <= limit, `bench/ops has ${count} shell scripts, over the limit of ${limit}. Fold the new launcher into a `
    + 'parameterized script that already exists (pass the study or batch name), or retire a finished one-off script. Raise the '
    + 'limit in ops-growth-baseline.json only on purpose, with the reason there and in DEBT D-352.');
  assert.equal(count, limit, `bench/ops has ${count} shell scripts, under the limit of ${limit}: lower limit in `
    + 'ops-growth-baseline.json to ' + count + ' so it cannot grow back');
});
