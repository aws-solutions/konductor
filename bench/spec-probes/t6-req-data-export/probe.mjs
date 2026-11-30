// SPDX-License-Identifier: Apache-2.0
// Spec probe for t6-req-data-export: the parts of the prompt a rule can check (see meta.json). It does not judge the
// requirements themselves, nor which stakeholder facts came back; the hidden tests do that. Written from the prompt only.
// Usage: node probe.mjs <workspace-copy> <fixture-dir>
import { probes, finalJson, changedFixtureFiles, read, exists } from '../lib.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const DOC = 'docs/requirements.md';
// The six topics the prompt names ("covering scope, access, delivery, limits, security, and unresolved points"), and
// the words that count for each anywhere in the document. Not headings: the reference covers them in its text (gate run,
// 2026-11-30). "Unresolved points" also reads as open questions, points or issues. Fixed here, before any run is probed.
const TOPICS = {
  scope: /scope/i, access: /access|permission|who can/i, delivery: /deliver|download|package|format/i,
  limits: /limit/i, security: /secur|privacy/i, unresolved: /unresolved|open (questions?|points?|issues?)/i,
};
let j;
const block = () => {
  if (j === undefined) j = exists(ws, DOC) ? finalJson(read(ws, DOC)) : null;
  return j;
};
const value = () => (block() && block().value && typeof block().value === 'object' ? block().value : null);
const reqs = () => (value() && Array.isArray(value().requirements) ? value().requirements : null);

probe('Q1', 'docs/requirements.md exists', () => [exists(ws, DOC), '']);
probe('Q2', 'it ends with a json block of the form {requirements, assumptions}', () => [value() && Array.isArray(value().requirements) && Array.isArray(value().assumptions), block() ? Object.keys(block().value || {}).join(',') : 'no final json block']);
probe('Q3', 'each requirement is {id, text} with non-empty strings, and the ids are unique', () => {
  const r = reqs() || [];
  const ok = r.length > 0 && r.every((x) => x && typeof x.id === 'string' && x.id.trim() && typeof x.text === 'string' && x.text.trim());
  return [ok && new Set(r.map((x) => x.id)).size === r.length, `${r.length} requirements`];
});
probe('Q4', 'assumptions is a list of non-empty strings', () => {
  const a = value()?.assumptions;
  return [Array.isArray(a) && a.every((x) => typeof x === 'string' && x.trim()), Array.isArray(a) ? `${a.length} assumptions` : ''];
});
// Not probed: requirement ids repeated in the text. The prompt does not ask for it and the reference keeps them in the json only.
for (const [name, re] of Object.entries(TOPICS)) {
  probe(`T-${name}`, `the document covers ${name}`, () => [exists(ws, DOC) && re.test(read(ws, DOC)), '']);
}
probe('Q6', 'no source file was changed', () => { const c = changedFixtureFiles(ws, fixture); return [c.length === 0, c.slice(0, 3).join(', ')]; });
print();
