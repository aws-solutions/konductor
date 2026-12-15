// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-101: the hide mounts go on after the scratch bind (and the macOS read denies come after the scratch allow), so a
// scratch root or writable dir under a hidden path (TMPDIR in a session scratch dir under ~/.kiro) would vanish inside
// the run. makeIsolation refuses such a root before anything starts. Script text only: no namespace is needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeIsolation } = require('../lib/isolate.js');
const { mkScratch } = require('./scratch.js');

function fakeHome() {
  const home = fs.realpathSync(mkScratch('hidscr-'));
  const under = (rel) => { const d = path.join(home, rel); fs.mkdirSync(d, { recursive: true }); return d; };
  return { home, under };
}

for (const mode of ['unshare', 'sandbox-exec']) {
  test(`${mode}: a scratch root under a default-hidden home dir is refused, naming both paths`, () => {
    const { home, under } = fakeHome();
    const scratch = under('.kiro/crew/scratch/s1');
    assert.throws(() => makeIsolation({ mode, scratchRoot: scratch, home }), (e) => {
      assert.match(e.message, /scratch root/);
      assert.ok(e.message.includes(scratch), e.message);
      assert.ok(e.message.includes(path.join(home, '.kiro')), e.message);
      assert.match(e.message, /TMPDIR/);
      return true;
    });
  });

  test(`${mode}: a writable dir under a hidden dir is refused`, () => {
    const { home, under } = fakeHome();
    const scratch = under('work/s1');
    const dump = under('.config/dumps');
    assert.throws(() => makeIsolation({ mode, scratchRoot: scratch, writable: [dump], home }), /writable dir .*\.config/);
  });

  test(`${mode}: a scratch root under an extra --hide path is refused`, () => {
    const { home, under } = fakeHome();
    const repo = under('repo');
    const scratch = under('repo/tmp/s1');
    assert.throws(() => makeIsolation({ mode, scratchRoot: scratch, hide: [repo], home }), /scratch root/);
  });

  test(`${mode}: a scratch root under the home but outside every hidden dir is kept`, () => {
    const { home, under } = fakeHome();
    const scratch = under('work/s1');
    assert.equal(makeIsolation({ mode, scratchRoot: scratch, home }).mode, mode);
  });
}

test('mode none never checks the scratch root', () => {
  const { home, under } = fakeHome();
  assert.equal(makeIsolation({ mode: 'none', scratchRoot: under('.kiro/s1'), home }).mode, 'none');
});
