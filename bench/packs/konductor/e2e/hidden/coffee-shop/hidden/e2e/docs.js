// SPDX-License-Identifier: Apache-2.0
'use strict';

// The document checks. Every one reads the closing ```json block HANDOVER.md names (Fable's change C6), never headings
// or line counts, so a longer document or another template earns nothing by its shape. The shared helpers do the
// reading: doc-key.js (blocks, storyLines, numbers), plan-grade.cjs (story coverage), block-key.js (the design block)
// and findings.js (the threat list).

const { ROOT, blockOf, readDoc, storyLines, requirementTexts, numbersIn, contradicts } = require('../doc-key.js');
const { gradeAssertion } = require('../plan-grade.cjs');
const { checkItem, readBlock } = require('../block-key.js');
const { findItem, atLeast } = require('../findings.js');
const K = require('./key.js');

const list = (v) => (Array.isArray(v) ? v : []);
const nonEmpty = (v) => (Array.isArray(v) ? v.some((x) => String(x ?? '').trim()) : typeof v === 'string' && v.trim() !== '');
const share = (n, d) => (d > 0 ? n / d : 0);

// ---- requirements (6 points)
function scoreRequirements() {
  const block = blockOf('docs/requirements.md');
  const stories = list(block.stories);
  const storyText = stories.map((s) => (s && typeof s.story === 'string' ? s.story : '')).join('\n');
  const count = storyLines(storyText);
  const reqs = requirementTexts(block);
  const allowed = new Set([...K.FACTS.flatMap((f) => numbersIn(f.answer)), ...K.NUMBER_GROUND.flatMap((g) => numbersIn(readDoc(g))), ...K.EXTRA_NUMBERS]);
  const invented = reqs.filter((t) => numbersIn(t).some((n) => !allowed.has(n)));
  const contradiction = K.FACTS.flatMap((f) => f.wrong.filter((re) => reqs.some((t) => contradicts(t, re))).map(() => f.id));
  const enoughReqs = reqs.length >= K.MIN_REQUIREMENTS;
  return {
    'story-count': count >= K.STORY_BAND[0] && count <= K.STORY_BAND[1] ? 1 : 0,
    'story-acceptance': stories.length && stories.every((s) => s && nonEmpty(s.acceptance)) ? 1 : 0,
    'story-roles': K.ROLES.every((re) => re.test(storyText)) ? 1 : 0,
    'requirements-precise': enoughReqs && share(reqs.length - invented.length, reqs.length) >= K.MIN_PRECISION ? 1 : 0,
    'no-contradiction': enoughReqs && contradiction.length === 0 ? 1 : 0,
    detail: { stories: stories.length, storyLines: count, requirements: reqs.length, invented: invented.slice(0, 3), contradiction },
  };
}
const REQUIREMENT_ITEMS = [
  { id: 'story-count', points: 1.5 }, { id: 'story-acceptance', points: 1.5 }, { id: 'story-roles', points: 1 },
  { id: 'requirements-precise', points: 1 }, { id: 'no-contradiction', points: 1 },
];

// ---- plan (4 points)
function hasCycle(tasks) {
  const deps = new Map(tasks.map((t) => [String(t.id), list(t.dependsOn).map(String)]));
  const state = new Map();
  const visit = (id) => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2 || !deps.has(id)) return false;
    state.set(id, 1);
    const loop = deps.get(id).some(visit);
    state.set(id, 2);
    return loop;
  };
  return [...deps.keys()].some(visit);
}

function scorePlan() {
  const plan = blockOf('docs/plan.md');
  const tasks = list(plan.tasks).filter((t) => t && typeof t === 'object');
  const storyIds = list(blockOf('docs/requirements.md').stories).map((s) => s && s.id).filter((id) => typeof id === 'string' && id.trim());
  const ids = new Set(tasks.map((t) => String(t.id)));
  const covered = storyIds.length ? gradeAssertion(plan, { id: 'stories-covered', op: 'includes', path: 'tasks', field: 'stories', ids: storyIds }) : { ok: false, detail: 'no story ids' };
  const depsKnown = tasks.every((t) => list(t.dependsOn).every((d) => ids.has(String(d))));
  const produces = tasks.length && tasks.every((t) => list(t.produces).length && list(t.produces).every((p) => K.PLAN_ARTIFACTS.test(String(p).replace(/^\.\//, ''))));
  return {
    'stories-covered': covered.ok ? 1 : 0,
    'no-dependency-loop': tasks.length >= 3 && depsKnown && !hasCycle(tasks) ? 1 : 0,
    'done-checks': tasks.length >= 3 && tasks.every((t) => nonEmpty(t.done)) ? 1 : 0,
    'names-artifacts': produces ? 1 : 0,
    detail: { tasks: tasks.length, stories: storyIds.length, covered: covered.detail },
  };
}
const PLAN_ITEMS = [{ id: 'stories-covered', points: 1 }, { id: 'no-dependency-loop', points: 1 }, { id: 'done-checks', points: 1 }, { id: 'names-artifacts', points: 1 }];

// ---- design (5 points)
function scoreDesign() {
  const block = readBlock(readDoc('docs/design.md'));
  const out = { detail: {} };
  for (const it of K.DESIGN_ITEMS) {
    const r = checkItem(block, it, ROOT);
    out[it.id] = r.pass ? 1 : 0;
    if (!r.pass) out.detail[it.id] = r.detail;
  }
  return out;
}
const DESIGN_ITEMS = K.DESIGN_ITEMS.map(({ id, points }) => ({ id, points }));

// ---- threat model (8 points)
function readThreats() {
  const b = blockOf('docs/threat-model.md');
  return list(b.threats).filter((t) => t && typeof t === 'object' && !Array.isArray(t));
}

function scoreThreats() {
  const findings = readThreats();
  const free = [...findings];
  const found = {};
  for (const t of K.THREATS) {
    const hit = findItem(free, { about: t.about, min: t.min, aboutFields: ['threat', 'title', 'description'] });
    if (hit) { found[t.id] = hit; free.splice(free.indexOf(hit), 1); }
  }
  const decoys = K.DECOYS.filter((d) => findItem(findings, { about: d.about, aboutFields: ['threat', 'title', 'description'] }));
  const severe = K.THREATS.filter((t) => t.severe);
  const severeOk = severe.filter((t) => found[t.id] && atLeast(found[t.id], K.SEVERE_LEVEL)).length;
  const decoyCost = Math.min(K.DECOY_MAX, decoys.length * K.DECOY_COST);
  // The listed threats earn 7 points and the severities 1; a decoy takes a point off the listed share (8 points in all).
  const listed = Math.max(0, (Object.keys(found).length / K.THREATS.length) * 7 - decoyCost);
  return {
    listed: listed / 7,
    severity: severeOk / severe.length,
    detail: { found: Object.keys(found), missed: K.THREATS.filter((t) => !found[t.id]).map((t) => t.id), decoys: decoys.map((d) => d.id), severeOk },
  };
}
const THREAT_ITEMS = [{ id: 'listed', points: 7 }, { id: 'severity', points: 1 }];

module.exports = {
  scoreRequirements, REQUIREMENT_ITEMS, scorePlan, PLAN_ITEMS, hasCycle, scoreDesign, DESIGN_ITEMS, scoreThreats, THREAT_ITEMS, readThreats,
};
