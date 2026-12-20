// SPDX-License-Identifier: Apache-2.0
'use strict';

// Reads a skill study run folder (answers/, judgments/, checklists/, report.json: the keep-or-prune studies such as k56-r1)
// into run records. One answer is one record: the skill's task answered with the skill loaded ("with") or not ("without"),
// with every judge seat's score and reasons read from judgments/<scale>/<skill>/<batch>/<task>.<seat>.<arm>.json.
// Files a redo set aside (judgments-cached-aside/) are never read. The answer text itself is not copied into a record.

const path = require('node:path');
const { familyOf } = require('../../../judge/family.js');
const { listFiles, readJson, readJsonLines, exists, int, num } = require('./read.js');
const rec = require('./record.js');

const key = (skill, batch, task, arm) => `${skill}/${batch}/${task}/${arm}`;

/** The judgment record of one judgment file, or null when the file is not a judgment. */
function judgmentOf(j, file) {
  if (!j || j.kind !== 'judgment' || !j.seat || !j.scale) return null;
  const hits = Array.isArray(j.labels) ? j.labels.map(String) : [];
  return {
    scale: j.scale, reading: j.reading ?? null, seat: j.seat, family: familyOf(j.judge_model) || null, model: j.judge_model ?? null, status: String(j.status ?? 'unknown'),
    score: num(j.score), max: rec.SCORE_MAX, reason: rec.scrubText(j.reason), hits, tally: tallyOf(hits), usd: num(j.usd), file,
  };
}

/** The judgments of a study folder, grouped by answer key. */
function readJudgments(dir) {
  const groups = new Map();
  for (const rel of listFiles(dir).filter((f) => f.startsWith('judgments/') && f.endsWith('.json'))) {
    const j = readJson(path.join(dir, rel));
    const judgment = judgmentOf(j, rel);
    if (!judgment) continue;
    const k = key(j.skill, j.batch, j.task_id, j.arm);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(judgment);
  }
  for (const list of groups.values()) list.sort((a, b) => `${a.scale}/${a.seat}`.localeCompare(`${b.scale}/${b.seat}`));
  return groups;
}

/** The Kiro credits of every attempt at an answer, from raw/<skill>/<batch>/<task>.<arm>/raw.jsonl. Null when there is no such file or no credit figure. */
function creditsOf(a, dir) {
  const lines = readJsonLines(path.join(dir, 'raw', a.skill, a.batch, `${a.task_id}.${a.arm}`, 'raw.jsonl')).filter((l) => num(l.credits) !== null);
  return lines.length ? rec.round(lines.reduce((n, l) => n + l.credits, 0)) : null;
}

/** The cost of an answer: its measured credits, and the dollar figure the runner reported, else its estimate, else nothing. */
function costOf(a, dir) {
  const credits = creditsOf(a, dir);
  if (num(a.reported_usd) > 0) return { credits, usd: rec.round(a.reported_usd), usd_source: 'reported' };
  if (num(a.est_usd) !== null) return { credits, usd: rec.round(a.est_usd), usd_source: 'estimated' };
  return { credits, usd: null, usd_source: 'not-recorded' };
}

const MARKS = ['MET', 'PARTIAL', 'MISSING'];

/** How many items a seat marked met, partial and missing; null when the seat used any other mark or marked nothing. */
function tallyOf(labels) {
  if (!labels.length || labels.some((l) => !MARKS.includes(l))) return null;
  const n = (mark) => labels.filter((l) => l === mark).length;
  return { met: n('MET'), partial: n('PARTIAL'), missing: n('MISSING') };
}

/** The skills this answer loaded, from its skill_load telemetry. */
function skillsOf(a) {
  const sl = a.skill_load;
  if (!sl || typeof sl !== 'object') return { recorded: false, loaded: [] };
  const loaded = sl.loaded && a.skill_present ? [{ name: a.skill, via: String(a.load_mode ?? 'unknown'), count: 1 }] : [];
  for (const o of sl.otherSkillLoads || []) loaded.push({ name: String(o.name ?? o), via: 'other', count: 1 });
  return { recorded: true, loaded };
}

/** The tool error count: a number, or a list of errors. */
const toolErrors = (a) => (Array.isArray(a.tool_errors) ? a.tool_errors.length : int(a.tool_errors));

function recordOf(a, ctx, file) {
  const checklist = `checklists/${a.skill}/${a.batch}/${a.task_id}.json`;
  const judgments = ctx.judgments.get(key(a.skill, a.batch, a.task_id, a.arm)) || [];
  const notes = [];
  if (a.sweep_warning) notes.push(`sweep warning: ${rec.scrubText(String(a.sweep_warning), 300)}`);
  if (a.error) notes.push(`answer error: ${rec.scrubText(String(a.error), 300)}`);
  return rec.newRecord({
    id: `${ctx.study}:${key(a.skill, a.batch, a.task_id, a.arm)}${ctx.rep ? `/r${ctx.rep}` : ''}`, study: ctx.study, source: 'skill-study',
    task: { id: a.task_id, group: a.skill }, arm: a.arm, rep: ctx.rep,
    status: a.valid === false ? 'invalid' : a.status === 'ok' ? 'ok' : 'failed', model: (a.models_used && a.models_used[0]) || a.expected_model || null,
    time_ms: int(a.ms), cost: costOf(a, ctx.dir), tools: { calls: int(a.tool_call_count), errors: toolErrors(a) }, skills: skillsOf(a),
    judgments, agreement: rec.agreementOf(judgments), files: { answer: file, ...(exists(path.join(ctx.dir, checklist)) ? { checklist } : {}) }, notes,
  });
}

/** What report.json says about the whole folder: controls, trust, spend and the judge panel. Nulls when it has no report. */
function infoOf(dir) {
  const r = readJson(path.join(dir, 'report.json')) || {};
  const seats = (r.panel && r.panel.seats) || [];
  return {
    controls: r.controls_status ?? null, trusted: typeof r.trusted === 'boolean' ? r.trusted : null,
    labels_published: typeof r.labels_published === 'boolean' ? r.labels_published : null,
    spend: r.spend ? { usd: num(r.spend.run_spent_usd), credits: null, calls: int(r.spend.ledger_calls), open_reserves: null } : null,
    panel: seats.map((s) => ({ seat: String(s.seat), model: s.model ?? null, family: s.family ?? null, calibrated: typeof s.calibrated === 'boolean' ? s.calibrated : null })),
  };
}

/**
 * The run records of one skill study folder.
 * @param {string} dir the folder (k56-r1)
 * @param {{study: string, rep?: number|null, skills?: string[]|null}} opts rep is this folder's repeat number; skills limits the skills read
 */
function readSkillStudy(dir, { study, rep = null, skills = null }) {
  const ctx = { dir, study, rep, judgments: readJudgments(dir) };
  const records = [];
  for (const file of listFiles(dir).filter((f) => f.startsWith('answers/') && f.endsWith('.json'))) {
    const a = readJson(path.join(dir, file));
    if (!a || a.kind !== 'answer' || !a.task_id || !a.arm || (skills && !skills.includes(a.skill))) continue;
    records.push(recordOf(a, ctx, file));
  }
  return { records: records.sort(rec.byId), info: infoOf(dir) };
}

module.exports = { readSkillStudy };
