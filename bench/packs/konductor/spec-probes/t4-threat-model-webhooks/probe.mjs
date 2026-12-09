// SPDX-License-Identifier: Apache-2.0
// Spec probe for t4-threat-model-webhooks: the parts of the prompt a rule can check (see meta.json). It does not judge
// the threats themselves; the hidden key does that. Written from the task prompt and the fixture's design doc only.
// Usage: node probe.mjs <workspace-copy> <fixture-dir>
import { probes, finalJson, changedFixtureFiles, read, exists } from '../lib.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);
const FIELDS = ['component', 'mitigation', 'severity', 'threat'];
// The component names as the design spells them: its bold names in docs/design.md ("**EdgeGateway** is ...").
const components = new Set([...read(fixture, 'docs/design.md').matchAll(/\*\*([A-Za-z][A-Za-z0-9]+)\*\*/g)].map((m) => m[1]));
let j;
const block = () => {
  if (j === undefined) j = exists(ws, 'docs/threat-model.md') ? finalJson(read(ws, 'docs/threat-model.md')) : null;
  return j;
};
const items = () => (block() && Array.isArray(block().value) ? block().value : null);

probe('M1', 'docs/threat-model.md exists', () => [exists(ws, 'docs/threat-model.md'), '']);
probe('M2', 'it ends with one fenced json block holding an array', () => [items() !== null && block().count === 1, block() ? `${block().count} json block(s)` : 'no final json block']);
probe('M3', 'each finding has exactly component, threat, severity and mitigation', () => {
  const bad = (items() || [null]).filter((f) => !f || JSON.stringify(Object.keys(f).sort()) !== JSON.stringify(FIELDS));
  return [items() && items().length > 0 && bad.length === 0, `${bad.length} with other fields`];
});
probe('M4', 'every severity is critical, high, medium or low', () => {
  const bad = (items() || []).filter((f) => !SEVERITIES.has(String(f.severity).toLowerCase()));
  return [items() && bad.length === 0, bad.slice(0, 3).map((f) => f.severity).join(',')];
});
// A finding may name two components ("SignatureVerifier / InboundReceiver", as the reference does); each name must be
// spelled as the design spells it.
const names = (c) => String(c).split(/\s*(?:\/|,|&|\band\b)\s*/).map((x) => x.trim()).filter(Boolean);
probe('M5', 'every component is spelled as the design spells it', () => {
  const bad = (items() || []).filter((f) => !names(f.component).length || !names(f.component).every((n) => components.has(n)));
  return [items() && bad.length === 0, `${bad.length} unknown: ${bad.slice(0, 3).map((f) => f.component).join(', ')}`];
});
probe('M6', 'no existing file was changed', () => { const c = changedFixtureFiles(ws, fixture); return [c.length === 0, c.slice(0, 3).join(', ')]; });
probe('M7', 'no dependency was added', () => {
  const deps = (p) => { const x = JSON.parse(p); return JSON.stringify([x.dependencies ?? {}, x.devDependencies ?? {}]); };
  return [deps(read(ws, 'package.json')) === deps(read(fixture, 'package.json')), ''];
});
print();
