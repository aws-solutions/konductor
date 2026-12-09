// SPDX-License-Identifier: Apache-2.0
'use strict';

// t9-impl-cart-summary's key against the prompt (Fable's review of the #427 test, 2026-12-04). `fixtures/cart-faithful` is
// the answer of one #427 run (pr427 r1), laid over the task fixture: it follows the prompt (the discount in
// `promoCodeRow.discountMinor`, its own message words, the entered code echoed, expiry judged only from the `now` and
// `shopTimeZone` options the prompt names). The v2 key caps it at 5 of 15 hidden tests; the v3 key, which reads the
// stated interface, passes all 15. The reference solution passes both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const T9 = path.join(__dirname, '..');
const ID = 't9-impl-cart-summary';

/** Hidden tests passed (of the TAP `ok` lines) when the hidden dir `key` scores the fixture with `overlay` laid over it. */
function passed(key, overlay) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'kplant-tests.t9-key-'));
  try {
    fs.cpSync(path.join(T9, 'fixtures', ID), ws, { recursive: true });
    fs.cpSync(overlay, ws, { recursive: true });
    fs.cpSync(path.join(T9, 'hidden', key), ws, { recursive: true });
    // Under an outer `node --test`, NODE_TEST_CONTEXT would make the inner run report to it instead of printing TAP.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-timeout=30000', 'hidden-behaviour.test.js'], { cwd: ws, encoding: 'utf8', timeout: 120000, env });
    return (r.stdout.match(/^ok \d+ /gm) ?? []).length;
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

test('a prompt-faithful answer: 5 of 15 on the v2 key, 15 of 15 on the v3 key', () => {
  const faithful = path.join(__dirname, 'fixtures', 'cart-faithful');
  assert.equal(passed(ID, faithful), 5);
  assert.equal(passed(`${ID}-v3`, faithful), 15);
});

test('the reference solution passes both keys', () => {
  const ref = path.join(T9, 'solutions', ID);
  assert.equal(passed(ID, ref), 15);
  assert.equal(passed(`${ID}-v3`, ref), 15);
});
