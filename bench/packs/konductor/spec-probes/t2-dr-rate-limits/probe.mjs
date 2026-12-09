// SPDX-License-Identifier: Apache-2.0
// Spec probe for t2-dr-rate-limits: the parts of the prompt a rule can check (see meta.json). It does not judge the
// findings themselves; the hidden key does that. Written from the task prompt and the fixture's design doc only.
// Usage: node probe.mjs <workspace-copy> <fixture-dir>
import { probes, finalJson, changedFixtureFiles, read, exists } from '../lib.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const SEVERITIES = new Set(['critical', 'high', 'medium', 'low', 'nit']);
const DESIGN = 'docs/design/api-rate-limiting.md';
// The section numbers the design doc really has, read from its headings ("### 3.4 Failure Handling" gives 3.4).
const sections = new Set([...read(fixture, DESIGN).matchAll(/^#{2,6}\s+(\d+(?:\.\d+)*)\.?\s/gm)].map((m) => m[1]));
let list = null;
const findings = () => {
  if (list) return list;
  const j = finalJson(read(ws, 'REVIEW.md'));
  list = j && Array.isArray(j.value) ? j.value : null;
  return list;
};
const norm = (loc) => String(loc).trim().replace(/^(section|§)\s*/i, '').replace(/\.$/, '');

probe('W1', 'REVIEW.md is at the top of the project', () => [exists(ws, 'REVIEW.md'), '']);
probe('W2', 'the review ends with a fenced json list', () => [Array.isArray(findings()), findings() ? `${findings().length} findings` : 'no final json list']);
probe('W3', 'each finding has location, severity, issue and fix, all non-empty', () => {
  const bad = (findings() || [null]).filter((f) => !f || !['location', 'severity', 'issue', 'fix'].every((k) => typeof f[k] === 'string' ? f[k].trim() : f[k] != null && String(f[k]).trim()));
  return [findings() && findings().length > 0 && bad.length === 0, `${bad.length} incomplete`];
});
probe('W4', 'every severity is critical, high, medium, low or nit', () => {
  const bad = (findings() || []).filter((f) => !SEVERITIES.has(String(f.severity).toLowerCase()));
  return [findings() && bad.length === 0, bad.slice(0, 3).map((f) => f.severity).join(',')];
});
probe('W5', 'every location is a section number the design doc has', () => {
  const bad = (findings() || []).filter((f) => !sections.has(norm(f.location)));
  return [findings() && bad.length === 0, `${bad.length} unknown: ${bad.slice(0, 3).map((f) => f.location).join(', ')}`];
});
probe('W6', 'no input file was changed', () => { const c = changedFixtureFiles(ws, fixture); return [c.length === 0, c.slice(0, 3).join(', ')]; });
print();
