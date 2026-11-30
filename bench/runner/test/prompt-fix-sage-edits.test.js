// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const sage = require('../../ops/prompt-fixes/sage-from-report.js');

const REPORT = [
  '# Sage edits', '', '## The edits, per PR', '', '### PR #414', '',
  '**S414.1** (#414 S1), `agents/konductor.agent-spec.json#systemPrompt` (the JSON-decoded prompt string)', '', 'Before:', '', '```text', 'Then write your Plan line.', '```', '', 'After:', '', '```text', 'Then write your Plan line when asked.', '```', '',
  '**S414.2** (#414 S2), `context/k-direct-work.md`', '', 'Before:', '', '```text', 'one', 'two', '```', '', 'After:', '', '```text', 'one', 'three', '```', '',
  '**S420.1** (#420 M1), `agents/konductor-mux-orchestrator.agent-spec.json#systemPrompt` (the JSON-decoded prompt string)', '', 'Before:', '', '```text', 'x', '```', '', 'After:', '', '```text', 'y', '```', '',
  '## v5q edits whose before text changed', '', 'none', '',
].join('\n');

test('parseReport: edits in order, the prompt file as #systemPrompt, multi-line texts whole, the mux and cmux edits left out', () => {
  const edits = sage.parseReport(REPORT);
  assert.deepEqual(edits.map((e) => e.fix), ['S414.1', 'S414.2']);
  assert.equal(edits[0].file, 'agents/konductor.agent-spec.json#systemPrompt');
  assert.deepEqual([edits[1].before, edits[1].after], ['one\ntwo', 'one\nthree']);
});

test('parseReport refuses a heading with no Before and After pair', () => {
  assert.throws(() => sage.parseReport('## The edits, per PR\n\n**S1.1** (x), `a.md`\n\nno blocks\n\n## v5q edits whose before text changed\n'), /S1\.1/);
});

test('compare: names an edit that is new, gone or changed against the edits in edits.js, ignoring the doubt flag', () => {
  const have = [{ fix: 'S1', file: 'a', before: 'b', after: 'c' }, { fix: 'S2', file: 'a', before: 'b', after: 'c', doubt: 'keep' }, { fix: 'S3', file: 'a', before: 'b', after: 'c' }];
  const want = [{ fix: 'S1', file: 'a', before: 'b', after: 'c' }, { fix: 'S2', file: 'a', before: 'b', after: 'c' }, { fix: 'S3', file: 'a', before: 'b', after: 'CHANGED' }, { fix: 'S4', file: 'a', before: 'b', after: 'c' }];
  assert.deepEqual(sage.compare(have, want), ['S3: changed', 'S4: new']);
  assert.deepEqual(sage.compare(want.slice(0, 2), want.slice(0, 1)), ['S2: gone']);
});

test('the edits in edits.js match the report when the report is in the workspace', () => {
  const report = path.join(__dirname, '..', '..', '..', '..', 'reports', 'sage-edits-for-v5q-2026-11-30.md');
  if (!fs.existsSync(report)) return;
  const { SAGE_EDITS } = require('../../ops/prompt-fixes/edits.js');
  assert.deepEqual(sage.compare(SAGE_EDITS, sage.parseReport(fs.readFileSync(report, 'utf8'))), []);
});

test('render then main --write: the block in a copy of edits.js is replaced and the doubt flags stay', () => {
  const d = mkScratch('sage-');
  const file = path.join(d, 'edits.js');
  fs.writeFileSync(file, `const x = 1;\n${sage.START}\nconst SAGE_EDITS = [\n];\n\n${sage.END}\nconst y = 2;\n`);
  const edits = sage.parseReport(REPORT);
  const text = sage.render(edits, new Set(['S414.2']));
  assert.match(text, /fix: 'S414\.2',\n    file: DW,\n    doubt: 'keep',/);
  assert.match(text, /file: PROMPT,/);
  fs.writeFileSync(file, sage.replaceBlock(fs.readFileSync(file, 'utf8'), text));
  const out = fs.readFileSync(file, 'utf8');
  assert.ok(out.startsWith('const x = 1;') && out.endsWith('const y = 2;\n') && out.includes("fix: 'S414.1'"));
});
