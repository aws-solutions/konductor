// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench.js pack check|hash|write|path: the task pack manifest commands (bench/runner/lib/pack-cmd.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runPack } = require('../lib/pack-cmd.js');

const scratch = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mate-packcmd-'));
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('write, check, hash and path on a small pack', () => {
  const root = scratch();
  try {
    put(path.join(root, 'tasks', 'a.json'), '{}');
    put(path.join(root, 'suites', 's.json'), '{}');
    const w = runPack(['write'], { pack: root, version: '1.0.0', name: 'toy', include: 'tasks,suites' });
    assert.equal(w.code, 0);
    assert.match(w.lines.join('\n'), /wrote .*bench-pack\.json: toy 1\.0\.0/);
    assert.deepEqual(runPack(['check'], { pack: root }), { code: 0, lines: [`ok: ${root} matches its bench-pack.json (toy 1.0.0)`] });
    const h = runPack(['hash'], { pack: root });
    assert.deepEqual(JSON.parse(h.lines[0]).packName, 'toy');
    assert.deepEqual(runPack(['path'], { pack: root }), { code: 0, lines: [root] });
    put(path.join(root, 'tasks', 'a.json'), '{"x":1}');
    const bad = runPack(['check'], { pack: root });
    assert.equal(bad.code, 1);
    assert.match(bad.lines.join('\n'), /differs from the folders/);
    const refused = runPack(['write'], { pack: root, version: '1.0.0' });
    assert.equal(refused.code, 1);
    assert.match(refused.lines.join('\n'), /moved but the version did not/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('usage errors: a missing sub-command, a missing --version and a first write without a name and folders', () => {
  const root = scratch();
  try {
    assert.equal(runPack([], { pack: root }).code, 64);
    assert.equal(runPack(['frobnicate'], { pack: root }).code, 64);
    assert.match(runPack(['write'], { pack: root }).lines.join('\n'), /--version/);
    assert.equal(runPack(['write'], { pack: root }).code, 64);
    const first = runPack(['write'], { pack: root, version: '1.0.0' });
    assert.equal(first.code, 64);
    assert.match(first.lines.join('\n'), /--name and --include/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
