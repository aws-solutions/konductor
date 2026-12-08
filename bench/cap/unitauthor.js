// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench.js cap unit-author`: writes the frozen baseline of one stage 2 to 4 unit from its task briefs, with two model
// families and the one-fix rule. Per batch of 8 briefs:
//   write     the writer family drafts the 8 tasks (prompt and rubric) from the briefs and the unit's text
//   review    the reviewer family passes or fails each task, with a note
//   fix       only when a task failed: the writer gets one fix of the failed tasks, with the notes
//   recheck   the reviewer reads the fixed tasks again; a task that still fails is dropped and recorded, never fixed by
//             hand
// So a unit costs at most 8 calls (2 batches x 4 steps). Every call is a paid, spend-checked call (paidcall.js): the
// ledger is read before each one (settled credits plus what open reserves hold), under a hard cap. Each step's reply is
// saved in the work dir, so a rerun resumes after the last finished step. With all 16 tasks passing, the baseline is
// written frozen on the unit's current hash, for a person to sign off; with any dropped, a draft and the drops are
// written instead and the command exits 2: the owner decides what replaces them. `--dry-run` prints the steps and the
// worst case and makes no call. A reply that cannot be read (bad JSON, a missing task, a rubric fact the prompt does
// not carry) stops the run with exit 3 (cli.js); a rerun asks that step again. `--sign-off NAME` freezes a draft, or
// signs a clean baseline in place.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { textFlag: val, repoRootOf } = require('../runner/lib/flag-values.js');
const { unitManifest, UNIT_BASELINES_DIR, PAID_FRAME } = require('./units.js');
const { WORST_PER_CALL, ledgerSpent, expectedCredits, reserveSettleFit, assertOutsideHome, paidJson, jsonOf } = require('./paidcall.js');
const { readJsonFile } = require('./checkedjson.js');
const { readJsonl } = require('../core/spend.js');
const { addPieces } = require('./unitpieces.js');
const { repinBaseline } = require('./unitrepin.js');
const { commitOf, baselineProblems } = require('./unitstage.js');
const { BENCH_DIR } = require('../runner/lib/tasks.js');
const { sha256 } = require('../runner/lib/util.js');
const { familyOf } = require('../judge/family.js');

// The two families that passed judge calibration (kappa 0.45 and 0.44, 2026-12-05), neither of which wrote the first
// tasks: Ergo writes, luna reviews (Fable's ruling on the 8 agent baselines). glm-5 and deepseek-3.2 scored 0.07 and 0.09.
const WRITER = 'amazon-ergo';
const REVIEWER = 'gpt-5.6-luna';
const DEFAULT_FAMILIES = Object.freeze({ writer: WRITER, reviewer: REVIEWER });
const STEPS = ['write', 'review', 'fix', 'recheck'];

const fileBlock = (text) => `<<<FILE\n${text}\nFILE>>>`;

// "The file" once read as a document the brief describes (a PDF, search results), so the facts a task needs were left
// out or stripped by the fix (D4). These lines name the file, carry the facts, and keep a Control brief passable.
const FILE_RULE = 'The prompt must not quote, name or hint at the file under test (the text between the FILE markers).';
const FACTS_RULE = 'It carries every fact of the brief\'s situation that the good answer needs: what a document shows, what a search returned, what the user pasted. Write those facts into the prompt; never point at a document, page or paste the prompt does not show.';
const CONTROL_RULE = 'A brief in section Control tests that the file does no harm: pass it when its good answer is right without the file.';

// `frame` is PAID_FRAME[kind] (units.js): what the unit is (`noun`) and what a task looks like (`tasks`).
const writePrompt = (frame, unitText, briefs, extra = []) => [
  `You write benchmark tasks for one ${frame.noun}. ${frame.tasks}`,
  'A model answers each task once with the file loaded and once without.',
  '', 'The file:', fileBlock(unitText), '',
  'Write one task for each brief below. Each task has:',
  '- "id": the brief id;',
  '- "prompt": the situation, in the words its sender would use, ending with a question.',
  `  ${FILE_RULE} ${FACTS_RULE}`,
  '- "rubric": 3 to 5 items, each one statement a reader can check against an answer, that together say what the brief\'s',
  '  good answer does. Put exact names (agents, files, commands) in backticks.',
  CONTROL_RULE,
  ...extra, '', 'Briefs:', JSON.stringify(briefs.map(({ id, section, situation, good }) => ({ id, section, situation, good })), null, 2), '',
  'Reply only with JSON: {"tasks": [{"id": "...", "prompt": "...", "rubric": ["..."]}]}',
].join('\n');

const reviewPrompt = (frame, unitText, briefs, tasks, extra = []) => [
  `You review benchmark tasks written for one ${frame.noun}. ${frame.tasks}`,
  'A model answers each task once with the file loaded and once without; judges score each answer against the rubric.',
  '', 'The file:', fileBlock(unitText), '',
  `${FILE_RULE} ${FACTS_RULE}`,
  'Fail a task when any of these holds: the prompt quotes, names or hints at the file under test;',
  'the prompt leaves out a fact of the brief\'s situation that the good answer needs; the right answer does not follow',
  'from the file; a rubric item cannot be checked against an answer, or does not match the brief\'s good answer; the',
  'rubric rewards something the brief does not ask for. Otherwise pass it.',
  CONTROL_RULE,
  ...extra, '', 'Briefs:', JSON.stringify(briefs, null, 2), '', 'Tasks:', JSON.stringify(tasks, null, 2), '',
  'Reply only with JSON: {"reviews": [{"id": "...", "verdict": "pass" or "fail", "note": "one sentence"}]}, one per task.',
].join('\n');

const fixPrompt = (frame, unitText, briefs, failed, extra = []) => [
  `You wrote these benchmark tasks for the ${frame.noun} below, and a reviewer failed them. ${frame.tasks}`,
  'Fix each failed task once, using the reviewer\'s note. Keep its id.',
  `${FILE_RULE} ${FACTS_RULE}`,
  'The rubric has 3 to 5 checkable items that match the brief\'s good answer, with exact names in backticks.',
  CONTROL_RULE,
  '', 'The file:', fileBlock(unitText), '',
  ...(extra.length ? [...extra, ''] : []), 'Briefs:', JSON.stringify(briefs, null, 2), '', 'Failed tasks with the reviewer\'s notes:', JSON.stringify(failed, null, 2), '',
  'Reply only with JSON: {"tasks": [{"id": "...", "prompt": "...", "rubric": ["..."]}]}, one per failed task.',
].join('\n');

// A URL (with a scheme, www., or a common top-level domain) and a number that stands alone (not part of a name like S3).
const URL_RE = /(?:https?:\/\/|www\.)[^\s)`'"\]>]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|gov|edu|co|ai)(?:\/[^\s)`'"\]>,;]*)?/gi;
const NUM_RE = /(?<![\w.-])\d+(?:[.,]\d+)*/g;

/**
 * The numbers and URLs a rubric item of `task` names that the answering model cannot see: in neither the task prompt
 * nor the unit file (`unitText`). A value only in the brief's good answer and not in its situation is a derived answer
 * (a control's sum), so it is allowed. Returns the values, each once.
 */
function unsourcedFacts(task, unitText, brief = {}) {
  const seen = `${task.prompt}\n${unitText}`;
  const seenLower = seen.toLowerCase();
  const seenNums = new Set(seen.match(NUM_RE) ?? []);
  const derived = (v) => String(brief.good ?? '').includes(v) && !String(brief.situation ?? '').includes(v);
  const out = [];
  for (const item of task.rubric) {
    for (const u of (item.match(URL_RE) ?? []).map((x) => x.replace(/[.,;:!?]+$/, ''))) if (!seenLower.includes(u.toLowerCase()) && !derived(u)) out.push(u);
    for (const n of item.replace(URL_RE, ' ').match(NUM_RE) ?? []) if (!seenNums.has(n) && !derived(n)) out.push(n);
  }
  return [...new Set(out)];
}

/**
 * Checks a writer reply: exactly the tasks of `ids`, each with a prompt and 3 to 5 rubric items. With `ctx`
 * ({ unitText, briefs }) a task whose rubric names a number or URL the prompt does not carry (unsourcedFacts) is refused
 * too, so the reply is asked again. Returns the tasks in id order.
 */
function readTasks(j, ids, ctx) {
  const byId = new Map((j.tasks ?? []).map((t) => [t.id, t]));
  return ids.map((id) => {
    const t = byId.get(id);
    if (!t || typeof t.prompt !== 'string' || !t.prompt.trim() || !Array.isArray(t.rubric) || t.rubric.length < 3 || t.rubric.length > 5 || !t.rubric.every((x) => typeof x === 'string' && x.trim())) {
      throw new Error(`task ${id} is missing, or lacks a prompt or 3 to 5 rubric items`);
    }
    const task = { id, prompt: t.prompt.trim(), rubric: t.rubric.map((x) => x.trim()) };
    const missing = ctx ? unsourcedFacts(task, ctx.unitText, ctx.briefs.find((b) => b.id === id)) : [];
    if (missing.length) throw new Error(`task ${id}: the rubric names ${missing.join(', ')}, which the prompt does not carry`);
    return task;
  });
}

/** Checks a reviewer reply: one pass or fail per id. Returns [{ id, verdict, note }] in id order. */
function readReviews(j, ids) {
  const byId = new Map((j.reviews ?? []).map((r) => [r.id, r]));
  return ids.map((id) => {
    const r = byId.get(id);
    if (!r || !['pass', 'fail'].includes(r.verdict)) throw new Error(`review of ${id} is missing or not pass or fail`);
    return { id, verdict: r.verdict, note: String(r.note ?? '') };
  });
}

/** The steps a batch may take, in order, with each one's model: the plan the dry run prints and the cap is set from. */
const planOf = (batches, fam = DEFAULT_FAMILIES) => batches.flatMap((b) => STEPS.map((step) => ({ batch: b, step, model: step === 'write' || step === 'fix' ? fam.writer : fam.reviewer })));

/** True when the batch's saved review (in `stepsDir`) passed every task of `ids`, so its fix and recheck will not run. */
function reviewPassed(stepsDir, batch, ids) {
  const f = path.join(stepsDir, `${batch}.review.json`);
  if (!fs.existsSync(f)) return false;
  try { return readReviews(jsonOf(JSON.parse(fs.readFileSync(f, 'utf8')).text), ids).every((r) => r.verdict === 'pass'); } catch { return false; }
}

/**
 * A plan with what the saved steps settle: `done` (its reply is saved, free on a rerun) and `skip` (a fix or recheck
 * whose batch review passed every task). The worst case counts only the rest, so a resumed unit is priced right.
 */
const markPlan = (plan, stepsDir, idsOf) => plan.map((p) => {
  const f = path.join(stepsDir, `${p.batch}.${p.step}.json`);
  const done = fs.existsSync(f);
  // A saved step names the model that made it, which on a resume may not be today's family.
  const model = done ? (readJsonFile(f).model ?? p.model) : p.model;
  return { ...p, model, done, skip: !done && (p.step === 'fix' || p.step === 'recheck') && reviewPassed(stepsDir, p.batch, idsOf(p.batch)) };
});
const callsLeft = (plan) => plan.filter((p) => !p.done && !p.skip).length;

/**
 * Runs one batch's four steps (fix and recheck only when a task failed). `call(step, model, prompt, parse)` makes one
 * paid call. Returns { tasks: the passing tasks, dropped: [{ id, note }], calls }.
 */
function authorBatch({ batch, briefs, unitText, frame, call, fam = DEFAULT_FAMILIES, extra = {}, noFix = false }) {
  const ids = briefs.map((b) => b.id);
  const ctx = { unitText, briefs };
  const drafts = call(`${batch}.write`, fam.writer, writePrompt(frame, unitText, briefs, extra.writer), (j) => readTasks(j, ids, ctx));
  const reviews = call(`${batch}.review`, fam.reviewer, reviewPrompt(frame, unitText, briefs, drafts, extra.reviewer), (j) => readReviews(j, ids));
  const failed = reviews.filter((r) => r.verdict === 'fail');
  if (!failed.length) return { tasks: drafts, dropped: [], fixed: [] };
  // A last try (noFix): a task that fails its review is dropped and recorded, with no fix.
  if (noFix) return { tasks: drafts.filter((t) => !failed.some((r) => r.id === t.id)), dropped: failed.map((r) => ({ id: r.id, note: r.note })), fixed: [] };
  const failedIds = failed.map((r) => r.id);
  const failedBriefs = briefs.filter((b) => failedIds.includes(b.id));
  const failedTasks = drafts.filter((t) => failedIds.includes(t.id)).map((t) => ({ ...t, note: failed.find((r) => r.id === t.id).note }));
  const fixes = call(`${batch}.fix`, fam.writer, fixPrompt(frame, unitText, failedBriefs, failedTasks, extra.writer), (j) => readTasks(j, failedIds, ctx));
  const rechecks = call(`${batch}.recheck`, fam.reviewer, reviewPrompt(frame, unitText, failedBriefs, fixes, extra.reviewer), (j) => readReviews(j, failedIds));
  const stillFailed = new Map(rechecks.filter((r) => r.verdict === 'fail').map((r) => [r.id, r.note]));
  const fixedById = new Map(fixes.map((t) => [t.id, t]));
  const tasks = drafts.map((t) => (failedIds.includes(t.id) ? fixedById.get(t.id) : t)).filter((t) => !stillFailed.has(t.id));
  return { tasks, dropped: [...stillFailed].map(([id, note]) => ({ id, note })), fixed: failedIds.filter((id) => !stillFailed.has(id)) };
}

/**
 * Who writes and who reviews. A briefs file may set { "families": { "writer", "reviewer" } } so a rewrite is not written
 * by the family that wrote the first tasks (the 2026-11-23 combined review: glm-5 wrote the pilot, so deepseek-3.2
 * writes and glm-5 reviews). The two must be two known families, and neither Claude, the agent's own family. With no
 * families set, DEFAULT_FAMILIES (Ergo writes, luna reviews).
 */
function familiesOf(b, file) {
  if (b.families === undefined) return DEFAULT_FAMILIES;
  const { writer, reviewer } = b.families ?? {};
  const fw = familyOf(String(writer ?? '')), fr = familyOf(String(reviewer ?? ''));
  if (!fw || !fr) throw new Error(`${file}: families.writer and families.reviewer must be models of a known family`);
  if (fw === fr) throw new Error(`${file}: the writer ${writer} and the reviewer ${reviewer} are one family (${fw}); a family never checks its own work`);
  if (fw === 'claude' || fr === 'claude') throw new Error(`${file}: Claude is the agent's own family and neither writes nor reviews its tasks`);
  return { writer, reviewer };
}

/** The briefs file of a unit: { unit, families?, briefs: [{ id, batch, section, situation, good }] }, two batches of 8. */
function loadBriefs(file, unitId, { allowExtra = false } = {}) {
  const b = readJsonFile(file);
  if (b.unit !== unitId) throw new Error(`${file} is for ${b.unit}, not ${unitId}`);
  const batches = [...new Set((b.briefs ?? []).map((x) => x.batch))];
  // A briefs file that adds briefs to a signed unit (`allowExtra`, D-422 v4: addTask) may hold more than 8 in a batch.
  const size = (x) => b.briefs.filter((y) => y.batch === x).length;
  if (batches.length !== 2 || batches.some((x) => (allowExtra ? size(x) < 8 : size(x) !== 8))) throw new Error(`${file} needs 2 batches of ${allowExtra ? 'at least ' : ''}8 briefs`);
  return { batches, briefs: b.briefs, families: familiesOf(b, file) };
}

/**
 * The counted credits of one unit in a paidcall ledger: the lines whose label starts with `<unitId> ` (each call is
 * labelled `<unit id> <step>`). A torn line names no unit, so it counts only in the ledger total (ledgerSpent). 0 when
 * the file does not exist. This is what a baseline records as ledgerCredits (D2: it held the whole ledger before).
 */
function unitSpent(file, unitId) {
  if (!file) return null;
  return readJsonl(file).entries.filter((e) => String(e.label ?? '').startsWith(`${unitId} `)).reduce((s, e) => s + Number(e.counted || 0), 0);
}

/** "a, b": the distinct models of `steps` ({ step: model }) whose step name ends in one of `kinds`, in step order. */
const modelsOf = (steps, kinds) => [...new Set(Object.entries(steps).filter(([s]) => kinds.includes(s.split('.').pop())).map(([, m]) => m))].join(', ');

/**
 * Writes one unit's baseline. Options: kind, name, repo, briefsFile, out (the baseline.json path), paid (paidcall's
 * { cap, ledger, workDir, bin, authDb }), dryRun. Returns { status: 'planned' | 'frozen' | 'dropped', file, plan, dropped }.
 */
function authorUnit({ kind, name, repo, briefsFile, out, paid, dryRun = false }) {
  const unit = unitManifest({ repo, kind, name });
  const { batches, briefs, families: fam } = loadBriefs(briefsFile, unit.id);
  // A person's sign-off is never overwritten: a rerun would rewrite the file with signedOffBy null.
  if (fs.existsSync(out) && JSON.parse(fs.readFileSync(out, 'utf8')).source?.signedOffBy) throw new Error(`${out} is already signed off; move it aside to write a new baseline`);
  const stepsDir = path.join(paid.workDir, 'steps');
  const plan = markPlan(planOf(batches, fam), stepsDir, (b) => briefs.filter((x) => x.batch === b).map((x) => x.id));
  if (dryRun) return { status: 'planned', plan, worst: callsLeft(plan) * WORST_PER_CALL, spent: paid.ledger ? ledgerSpent(paid.ledger) : 0 };
  // A resumed unit reads its saved steps back with the model that made them, so a unit finished by other families
  // after a stop records every model that worked on it (steps, writtenBy, reviewedBy), not only today's.
  const steps = {};
  const call = (step, model, prompt, parse) => {
    const r = paidJson({ ...paid, model, prompt, out: path.join(stepsDir, step), label: `${unit.id} ${step}` }, parse);
    steps[step] = r.model ?? model;
    return r.value;
  };
  const results = batches.map((b) => ({ batch: b, ...authorBatch({ batch: b, briefs: briefs.filter((x) => x.batch === b), unitText: unit.text, frame: PAID_FRAME[kind], call, fam }) }));
  const dropped = results.flatMap((r) => r.dropped.map((d) => ({ batch: r.batch, ...d })));
  const baseline = {
    format_version: 1, kind, name, unit_sha256: unit.sha256,
    source: {
      commit: commitOf(BENCH_DIR), briefs: path.basename(briefsFile), writtenBy: modelsOf(steps, ['write', 'fix']), reviewedBy: modelsOf(steps, ['review', 'recheck']), steps, rule: 'one fix by the writer, then drop and record; never fixed by hand',
      fixed: results.flatMap((r) => r.fixed), dropped, ledgerCredits: unitSpent(paid.ledger, unit.id), signedOffBy: null,
    },
    batches: results.map((r) => ({ batch: r.batch, tasks: r.tasks })),
  };
  const file = dropped.length ? out.replace(/\.json$/, '.draft.json') : out;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
  return { status: dropped.length ? 'dropped' : 'frozen', file, plan, dropped };
}

/** The two calls of one replacement, in order: the other family writes, the first family reviews. */
const replacePlan = (id, fam = DEFAULT_FAMILIES) => [{ step: `${id}.replace`, model: fam.reviewer }, { step: `${id}.replace-review`, model: fam.writer }];

/**
 * Option B for a task dropped under the one-fix rule: a new task for the same brief, written by the reviewer family
 * and reviewed by the writer family, so neither family checks its own work. Two paid calls, no
 * fix: if the review fails, the task stays dropped and the failure is recorded. The draft (`draftFile`) is updated in
 * place: a passing task goes into its batch and out of `source.dropped`, and `source.replaced` records who wrote and
 * reviewed it. Returns { status: 'planned' | 'replaced' | 'still dropped', plan, worst, spent, review }.
 */
function replaceDropped({ kind, name, repo, briefsFile, draftFile, paid, id, dryRun = false }) {
  const unit = unitManifest({ repo, kind, name });
  const { briefs, families: fam } = loadBriefs(briefsFile, unit.id);
  const draft = readJsonFile(draftFile);
  if (draft.unit_sha256 !== unit.sha256) throw new Error(`${draftFile} was written for another version of ${unit.id}; write a new baseline instead`);
  const dropped = (draft.source?.dropped ?? []).find((d) => d.id === id);
  if (!dropped) throw new Error(`${id} is not in source.dropped of ${draftFile}`);
  const brief = briefs.find((b) => b.id === id);
  const stepsDir = path.join(paid.workDir, 'steps');
  const plan = replacePlan(id, fam).map((p) => ({ ...p, done: fs.existsSync(path.join(stepsDir, `${p.step}.json`)) }));
  const spent = paid.ledger ? ledgerSpent(paid.ledger) : 0;
  if (dryRun) return { status: 'planned', plan, worst: plan.filter((p) => !p.done).length * WORST_PER_CALL, spent };
  const call = (step, model, prompt, parse) => paidJson({ ...paid, model, prompt, out: path.join(stepsDir, step), label: `${unit.id} ${step}` }, parse).value;
  const frame = PAID_FRAME[kind];
  const [task] = call(`${id}.replace`, fam.reviewer, `${writePrompt(frame, unit.text, [brief])}\n\nAn earlier task for this brief was dropped. Its reviewer said: ${dropped.note}`, (j) => readTasks(j, [id], { unitText: unit.text, briefs: [brief] }));
  const [review] = call(`${id}.replace-review`, fam.writer, reviewPrompt(frame, unit.text, [brief], [task]), (j) => readReviews(j, [id]));
  const record = { id, batch: dropped.batch, writtenBy: fam.reviewer, reviewedBy: fam.writer, verdict: review.verdict, note: review.note };
  draft.source.replaced = [...(draft.source.replaced ?? []), record];
  if (review.verdict === 'pass') {
    const batch = draft.batches.find((b) => b.batch === dropped.batch);
    batch.tasks = [...batch.tasks, task].sort((a, b) => (a.id < b.id ? -1 : 1));
    draft.source.dropped = draft.source.dropped.filter((d) => d.id !== id);
  } else {
    dropped.note = `${dropped.note}; the replacement by ${fam.reviewer} also failed review by ${fam.writer}: ${review.note}`;
  }
  draft.source.ledgerCredits = unitSpent(paid.ledger, unit.id);
  fs.writeFileSync(draftFile, `${JSON.stringify(draft, null, 2)}\n`);
  return { status: review.verdict === 'pass' ? 'replaced' : 'still dropped', plan, review };
}

/**
 * D-422: one new task for an existing baseline, one paid call (the writer family writes it, counted 15). The briefs file
 * (`briefsFile`) holds the extra brief `id`; the batch of that brief gets a 9th task. `fromFile` (a frozen baseline or
 * a draft) is never changed: a new unsigned draft is written beside `out` as `.draft.json`, with `source.added`
 * recording who wrote the task and that no reviewer read it (a person reads it before the sign-off), and the next
 * `source.version`. Returns { status: 'planned' | 'added', file, plan, worst, spent }.
 */
function addTask({ kind, name, repo, briefsFile, fromFile, out, paid, id, dryRun = false }) {
  const unit = unitManifest({ repo, kind, name });
  const draftFile = out.replace(/\.json$/, '.draft.json');
  const from = readJsonFile(fromFile);
  if (from.unit_sha256 !== unit.sha256) throw new Error(`${fromFile} was written for another version of ${unit.id}; add the task to a baseline of this tree`);
  const briefs = readJsonFile(briefsFile).briefs ?? [];
  const brief = briefs.find((b) => b.id === id);
  if (!brief) throw new Error(`${briefsFile} has no brief ${id}`);
  if (from.batches.some((b) => b.tasks.some((t) => t.id === id))) throw new Error(`${fromFile} already has task ${id}`);
  const batch = from.batches.find((b) => b.batch === brief.batch);
  if (!batch) throw new Error(`${fromFile} has no batch ${brief.batch} for brief ${id}`);
  for (const f of [out, draftFile]) if (fs.existsSync(f)) throw new Error(`${f} already exists; nothing was changed`);
  const fam = familiesOf(readJsonFile(briefsFile), briefsFile);
  const stepsDir = path.join(paid.workDir, 'steps');
  const plan = [{ step: `${id}.add`, model: fam.writer, done: fs.existsSync(path.join(stepsDir, `${id}.add.json`)) }];
  const spent = paid.ledger ? ledgerSpent(paid.ledger) : 0;
  if (dryRun) return { status: 'planned', plan, worst: plan.filter((p) => !p.done).length * WORST_PER_CALL, spent };
  const [task] = paidJson({ ...paid, model: fam.writer, prompt: writePrompt(PAID_FRAME[kind], unit.text, [brief]), out: path.join(stepsDir, `${id}.add`), label: `${unit.id} ${id}.add` }, (j) => readTasks(j, [id], { unitText: unit.text, briefs })).value;
  const { signedOffBy, signedOffAt, ...kept } = from.source ?? {};
  const draft = {
    ...from,
    source: { ...kept, version: (from.source?.version ?? 1) + 1, from: { file: path.basename(fromFile), sha256: sha256(fs.readFileSync(fromFile, 'utf8')), signedOffBy: signedOffBy ?? null }, added: [...(kept.added ?? []), { id, batch: brief.batch, writtenBy: fam.writer, reviewedBy: null }], ledgerCredits: unitSpent(paid.ledger, unit.id) },
    batches: from.batches.map((b) => (b === batch ? { ...b, tasks: [...b.tasks, task].sort((x, y) => (x.id < y.id ? -1 : 1)) } : b)),
  };
  fs.mkdirSync(path.dirname(draftFile), { recursive: true });
  fs.writeFileSync(draftFile, `${JSON.stringify(draft, null, 2)}\n`);
  return { status: 'added', file: draftFile, plan, worst: WORST_PER_CALL, spent };
}

/**
 * A rewrite file: { unit, families?, review, tasks: [{ id, batch, section, situation, good, why: ["..."] }] }. Each task
 * replaces the task of the same id in a frozen baseline; `why` holds the reviews' reasons it was bad.
 */
function loadRewrite(file, unitId) {
  const r = readJsonFile(file);
  if (r.unit !== unitId) throw new Error(`${file} is for ${r.unit}, not ${unitId}`);
  const tasks = r.tasks ?? [];
  if (!tasks.length) throw new Error(`${file} names no task to rewrite`);
  for (const t of tasks) {
    for (const k of ['id', 'batch', 'section', 'situation', 'good']) if (typeof t[k] !== 'string' || !t[k]) throw new Error(`${file}: task ${t.id ?? '?'} needs "${k}"`);
    if (!Array.isArray(t.why) || !t.why.length) throw new Error(`${file}: task ${t.id} needs "why", the reviews' reasons it was bad`);
  }
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length) throw new Error(`${file}: a task id is listed twice`);
  const step = r.name ?? 'rewrite';
  if (!/^[a-z0-9-]+$/.test(step)) throw new Error(`${file}: "name" must be lower-case letters, digits and dashes (it names the saved steps)`);
  return { tasks, review: r.review ?? null, families: familiesOf(r, file), step, noFix: r.noFix === true };
}

/** The lines the rewrite adds to the writer's and the reviewer's prompts: each earlier task and why it was bad. */
const rewriteExtra = (tasks, from) => {
  const earlier = JSON.stringify(tasks.map((t) => ({ id: t.id, earlier: from.get(t.id), why: t.why })), null, 2);
  return {
    writer: ['These tasks replace earlier ones that two reviewers rated BAD. Each earlier task, and why it was bad:', earlier, 'Write a new task for each brief that has none of those faults.'],
    reviewer: ['These tasks replace earlier ones that two reviewers rated BAD. Each earlier task, and why it was bad:', earlier, 'Also fail a task that repeats a fault named for its earlier version.'],
  };
};

/**
 * Writes a new version of a frozen baseline (`fromFile`) with some of its tasks rewritten from `rewriteFile`, under
 * the one-fix rule in one batch: write, review, then one fix and a recheck of failed tasks (at most 4 calls). Every
 * other task is copied unchanged, in its place; a rewrite that still fails is dropped and recorded. The result names
 * the baseline it came from and has no sign-off. Options as authorUnit, plus rewriteFile and fromFile. Returns
 * { status: 'planned' | 'frozen' | 'dropped', file, plan, worst, spent, kept, rewritten, dropped }.
 */
function rewriteUnit({ kind, name, repo, rewriteFile, fromFile, out, paid, dryRun = false }) {
  const unit = unitManifest({ repo, kind, name });
  const { tasks: briefs, review, families: fam, step, noFix } = loadRewrite(rewriteFile, unit.id);
  const fromText = fs.readFileSync(fromFile, 'utf8');
  const from = JSON.parse(fromText);
  const problems = baselineProblems(from);
  if (problems.length) throw new Error(`${fromFile} is not a valid baseline: ${problems.join('; ')}`);
  if (from.unit_sha256 !== unit.sha256) throw new Error(`${fromFile} was written for another version of ${unit.id}; rewrite from a fresh baseline`);
  // A dry run reads a v2 where it is (a redo moves it aside only when it pays); a write never overwrites its source.
  if (!dryRun && path.resolve(out) === path.resolve(fromFile)) throw new Error('--out must be a new file: the baseline it comes from is never changed');
  if (fs.existsSync(out) && JSON.parse(fs.readFileSync(out, 'utf8')).source?.signedOffBy) throw new Error(`${out} is already signed off; move it aside to write a new baseline`);
  const byId = new Map(from.batches.flatMap((b) => b.tasks.map((t) => [t.id, { batch: b.batch, task: t }])));
  for (const t of briefs) {
    if (!byId.has(t.id)) throw new Error(`${t.id} is not a task of ${fromFile}`);
    if (byId.get(t.id).batch !== t.batch) throw new Error(`${t.id} is in batch ${byId.get(t.id).batch} of ${fromFile}, not ${t.batch}`);
  }
  const ids = new Set(briefs.map((t) => t.id));
  const kept = [...byId.keys()].filter((id) => !ids.has(id));
  const stepsDir = path.join(paid.workDir, 'steps');
  // A rewrite file named for its step ("redo-t09") keeps its saved steps apart from earlier rewrites in the same work dir.
  const plan = markPlan(planOf([step], fam).filter((p) => !noFix || p.step === 'write' || p.step === 'review'), stepsDir, () => [...ids]);
  const spent = paid.ledger ? ledgerSpent(paid.ledger) : 0;
  if (dryRun) return { status: 'planned', plan, worst: callsLeft(plan) * WORST_PER_CALL, spent, kept, rewritten: [...ids] };
  const call = (step, model, prompt, parse) => paidJson({ ...paid, model, prompt, out: path.join(stepsDir, step), label: `${unit.id} ${step}` }, parse).value;
  const extra = rewriteExtra(briefs, new Map([...byId].map(([id, v]) => [id, v.task])));
  const r = authorBatch({ batch: step, briefs, unitText: unit.text, frame: PAID_FRAME[kind], call, fam, extra, noFix });
  const fresh = new Map(r.tasks.map((t) => [t.id, t]));
  const dropped = r.dropped.map((d) => ({ batch: byId.get(d.id).batch, ...d }));
  // A redo of a version nobody has signed off (it came from a rewrite) stays that version: it keeps its first `from`,
  // `kept` and `rewritten`, and records the redo in `redone`. A rewrite of a signed-off baseline is the next version.
  const redo = !from.source?.signedOffBy && from.source?.from;
  const gone = new Set(dropped.map((d) => d.id));
  const source = redo ? {
    ...from.source, commit: commitOf(BENCH_DIR),
    rewritten: [...new Set([...from.source.rewritten, ...fresh.keys()])].filter((id) => !gone.has(id)),
    dropped: [...(from.source.dropped ?? []), ...dropped],
    redone: [...(from.source.redone ?? []), { rewrite: path.basename(rewriteFile), review, ids: [...ids], writtenBy: fam.writer, reviewedBy: fam.reviewer, noFix, passed: [...fresh.keys()], dropped: [...gone] }],
    ledgerCredits: unitSpent(paid.ledger, unit.id), signedOffBy: null,
  } : {
    commit: commitOf(BENCH_DIR), version: (from.source?.version ?? 1) + 1,
    from: { file: path.basename(fromFile), sha256: crypto.createHash('sha256').update(fromText).digest('hex'), signedOffBy: from.source?.signedOffBy ?? null },
    rewrite: path.basename(rewriteFile), review, writtenBy: fam.writer, reviewedBy: fam.reviewer, rule: 'one fix by the writer, then drop and record; never fixed by hand',
    kept, rewritten: [...fresh.keys()], fixed: r.fixed, dropped: [...(from.source?.dropped ?? []), ...dropped],
    ledgerCredits: unitSpent(paid.ledger, unit.id), signedOffBy: null,
  };
  const baseline = {
    format_version: 1, kind, name, unit_sha256: unit.sha256,
    source,
    // A kept task is the same object, so it serialises to the same bytes; a rewritten one takes its place.
    batches: from.batches.map((b) => ({ batch: b.batch, tasks: b.tasks.flatMap((t) => (!ids.has(t.id) ? [t] : fresh.has(t.id) ? [fresh.get(t.id)] : [])) })),
  };
  const file = dropped.length ? out.replace(/\.json$/, '.draft.json') : out;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
  return { status: dropped.length ? 'dropped' : 'frozen', file, plan, kept, rewritten: [...fresh.keys()], dropped };
}

/**
 * The freeze step: the draft (`draftFile`) becomes `out` (baseline.json) with `source.signedOffBy` set to the person
 * who read and accepted its tasks. Refuses when `out` exists, the person is empty, the unit changed since the draft,
 * or the draft is not a valid baseline (a dropped task must be recorded; 15 tasks is allowed). Returns the tasks count.
 */
function freezeDraft({ kind, name, repo, draftFile, out, signedOffBy }) {
  if (!String(signedOffBy ?? '').trim()) throw new Error('--sign-off needs the name of the person who read the tasks');
  if (fs.existsSync(out)) throw new Error(`${out} already exists; nothing was changed`);
  const draft = readJsonFile(draftFile);
  if (draft.unit_sha256 !== unitManifest({ repo, kind, name }).sha256) throw new Error(`${draftFile} was written for another version of ${kind}:${name}; it cannot be frozen`);
  const baseline = { ...draft, source: { ...draft.source, signedOffBy: String(signedOffBy).trim(), signedOffAt: new Date().toISOString() } };
  const problems = baselineProblems(baseline);
  if (problems.length) throw new Error(`${draftFile} cannot be frozen: ${problems.join('; ')}`);
  fs.writeFileSync(out, `${JSON.stringify(baseline, null, 2)}\n`);
  return baseline.batches.reduce((n, b) => n + b.tasks.length, 0);
}

/**
 * The sign-off of a baseline that was written clean (all tasks passed, so no draft): `file` gets `source.signedOffBy`
 * and `signedOffAt` in place, and nothing else changes (D3). Refuses an empty name, a file already signed off, a unit
 * that changed since the file was written, or a file that is not a valid baseline. Returns the tasks count.
 */
function signBaseline({ kind, name, repo, file, signedOffBy }) {
  if (!String(signedOffBy ?? '').trim()) throw new Error('--sign-off needs the name of the person who read the tasks');
  const b = readJsonFile(file);
  if (b.source?.signedOffBy) throw new Error(`${file} is already signed off by ${b.source.signedOffBy}; nothing was changed`);
  if (b.unit_sha256 !== unitManifest({ repo, kind, name }).sha256) throw new Error(`${file} was written for another version of ${kind}:${name}; it cannot be signed off`);
  const signed = { ...b, source: { ...b.source, signedOffBy: String(signedOffBy).trim(), signedOffAt: new Date().toISOString() } };
  const problems = baselineProblems(signed);
  if (problems.length) throw new Error(`${file} cannot be signed off: ${problems.join('; ')}`);
  fs.writeFileSync(file, `${JSON.stringify(signed, null, 2)}\n`);
  return signed.batches.reduce((n, b2) => n + b2.tasks.length, 0);
}

/** Prints a dry run of authorUnit or rewriteUnit: each step, an optional line, then the calls and worst case against `capIn`. */
function printPlan(r, capIn, line) {
  const note = (p) => (p.done ? '  done (saved, free on a rerun)' : p.skip ? '  not needed (its review passed every task)' : p.step === 'fix' || p.step === 'recheck' ? '  only if a task fails' : '');
  for (const p of r.plan) console.log(`${p.batch} ${p.step.padEnd(7)} ${p.model}${note(p)}`);
  if (line) console.log(line);
  const cap = Number.isFinite(capIn) ? capIn : null;
  console.log(`dry run, no call made: at most ${callsLeft(r.plan)} calls, worst case ${r.worst} credits at ${WORST_PER_CALL} per call; ledger spent ${r.spent}; cap ${cap ?? '(none given)'}${cap === null ? '' : `; ${fitText(r, r.plan.filter((p) => !p.done && !p.skip), cap)}`}`);
}

/** The reserve-settle fit of a dry run (paidcall.js reserveSettleFit): the steps left at their measured price, one reserve at a time. */
function fitText(r, steps, cap) {
  const expected = steps.reduce((s, p) => s + expectedCredits(p.model, p.step), 0);
  return reserveSettleFit({ spent: r.spent, expected, cap, upper: r.worst }).text;
}

/**
 * The command: `cap unit-author --kind K --unit NAME --work DIR --ledger FILE --cap N [--briefs FILE] [--out FILE] [--dry-run]`;
 * with `--replace ID` the option B replacement of one dropped task (paid, two calls); with `--sign-off NAME` the free
 * freeze of the draft into baseline.json.
 */
function cmdUnitAuthor(opts) {
  const repo = repoRootOf(opts);
  const kind = val(opts.kind);
  const name = val(opts.unit);
  if (!kind || !name) throw new Error('--kind agent|sop|context and --unit NAME are required');
  const dir = path.join(UNIT_BASELINES_DIR, `${kind}-${name}`);
  const out = path.resolve(val(opts.out) ?? path.join(dir, 'baseline.json'));
  const draftFile = out.replace(/\.json$/, '.draft.json');
  if (val(opts['sign-off'])) {
    // A sign-off makes no call and reads no --work: a draft is frozen into --out; with no draft, a clean --out is signed in place.
    const by = val(opts['sign-off']);
    if (!fs.existsSync(draftFile) && fs.existsSync(out)) {
      console.log(`signed off ${out}: ${signBaseline({ kind, name, repo, file: out, signedOffBy: by })} tasks, by ${by.trim()}`);
      return;
    }
    console.log(`froze ${out}: ${freezeDraft({ kind, name, repo, draftFile, out, signedOffBy: by })} tasks, signed off by ${by.trim()}`);
    return;
  }
  if (opts['add-pieces']) {
    // D-420, free: a signed baseline gets `piece` on its tasks as a new unsigned draft; the signed file is not touched.
    if (!val(opts.from)) throw new Error('--add-pieces needs --from BASELINE, the signed baseline whose tasks get a piece');
    const briefsFile = path.resolve(val(opts.briefs) ?? path.join(dir, 'briefs-pieces.json'));
    const r = addPieces({ kind, name, repo, fromFile: path.resolve(val(opts.from)), briefsFile, out });
    console.log(`wrote ${r.file}: ${r.tasks} tasks, ${r.mapped} with a piece, version ${r.version}, sha256 ${r.sha256}\nthe signed ${path.resolve(val(opts.from))} is not changed. A person reads it, then: node bench/runner/bench.js cap unit-author --kind ${kind} --unit ${name} --out ${out} --sign-off NAME`);
    return;
  }
  if (opts.repin) {
    // D-422, free: a signed baseline is re-pinned to the head's unit text as a new unsigned draft with a review record.
    if (!val(opts.from)) throw new Error('--repin needs --from BASELINE, the signed baseline to re-pin');
    const reviewed = String(val(opts.reviewed) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const r = repinBaseline({ kind, name, repo, fromFile: path.resolve(val(opts.from)), reviewedBy: val(opts.reviewer), reviewed, out });
    console.log(`wrote ${r.file}: ${r.tasks} tasks, ${r.reviewed} reviewed by ${val(opts.reviewer).trim()}, version ${r.version}, sha256 ${r.sha256}\nthe signed ${path.resolve(val(opts.from))} is not changed. A person reads it, then: node bench/runner/bench.js cap unit-author --kind ${kind} --unit ${name} --out ${out} --sign-off NAME`);
    return;
  }
  if (!val(opts.work)) throw new Error('--work DIR is required (outside the home folder; the steps are saved there, so a rerun resumes)');
  const paid = {
    cap: Number(val(opts.cap)), ledger: val(opts.ledger) && path.resolve(val(opts.ledger)), workDir: path.resolve(val(opts.work)),
    ...(val(opts['kiro-bin']) ? { bin: val(opts['kiro-bin']) } : {}), ...(val(opts['kiro-sha']) ? { sha: val(opts['kiro-sha']) } : {}), ...(val(opts['auth-db']) ? { authDb: path.resolve(val(opts['auth-db'])) } : {}),
  };
  assertOutsideHome(paid.workDir);
  const args = { kind, name, repo, briefsFile: path.resolve(val(opts.briefs) ?? path.join(dir, 'briefs.json')), out, paid };
  if (val(opts.rewrite)) {
    if (!val(opts.from)) throw new Error('--rewrite FILE needs --from BASELINE, the frozen baseline whose tasks it replaces');
    const rw = { ...args, rewriteFile: path.resolve(val(opts.rewrite)), fromFile: path.resolve(val(opts.from)) };
    if (!opts['dry-run'] && !paid.ledger) throw new Error('--ledger FILE is required for a paid run');
    const r = rewriteUnit({ ...rw, dryRun: Boolean(opts['dry-run']) });
    if (r.status === 'planned') {
      printPlan(r, paid.cap, `rewrites ${r.rewritten.join(', ')}; keeps ${r.kept.length} tasks unchanged (${r.kept.join(', ')})`);
      return;
    }
    if (r.status === 'frozen') console.log(`wrote ${r.file}: ${r.rewritten.length} tasks rewritten, ${r.kept.length} kept unchanged; a person who did not write them signs off before it is used`);
    else {
      console.log(`wrote ${r.file}: ${r.dropped.length} rewrite(s) dropped after one fix (${r.dropped.map((d) => d.id).join(', ')}); the owner decides what replaces them`);
      process.exitCode = 2;
    }
    return;
  }
  if (val(opts['add-task'])) {
    // D-422: one new task for an existing baseline, one paid call; the source baseline is not changed.
    if (!val(opts.from)) throw new Error('--add-task ID needs --from BASELINE, the baseline (or draft) the task is added to');
    if (!opts['dry-run'] && !paid.ledger) throw new Error('--ledger FILE is required for a paid run');
    const r = addTask({ ...args, fromFile: path.resolve(val(opts.from)), id: val(opts['add-task']), dryRun: Boolean(opts['dry-run']) });
    if (r.status === 'planned') {
      for (const p of r.plan) console.log(`${p.step.padEnd(18)} ${p.model}${p.done ? '  done (saved, free on a rerun)' : ''}`);
      console.log(`dry run, no call made: at most ${r.plan.filter((p) => !p.done).length} call, worst case ${r.worst} credits at ${WORST_PER_CALL} per call; ledger spent ${r.spent}; cap ${Number.isFinite(paid.cap) ? paid.cap : '(none given)'}`);
    } else console.log(`${val(opts['add-task'])}: added by ${r.plan[0].model}, no reviewer; wrote ${r.file}. A person reads the new task, then: node bench/runner/bench.js cap unit-author --kind ${kind} --unit ${name} --out ${out} --sign-off NAME`);
    return;
  }
  if (val(opts.replace)) {
    const r = replaceDropped({ ...args, draftFile, id: val(opts.replace), dryRun: Boolean(opts['dry-run']) });
    if (r.status === 'planned') {
      for (const p of r.plan) console.log(`${p.step.padEnd(18)} ${p.model}${p.done ? '  done (saved, free on a rerun)' : ''}`);
      console.log(`dry run, no call made: at most ${r.plan.filter((p) => !p.done).length} calls, worst case ${r.worst} credits at ${WORST_PER_CALL} per call; ledger spent ${r.spent}; cap ${Number.isFinite(paid.cap) ? paid.cap : '(none given)'}${Number.isFinite(paid.cap) ? `; ${fitText(r, r.plan.filter((p) => !p.done), paid.cap)}` : ''}`);
    } else console.log(`${val(opts.replace)}: ${r.status} (${r.review.verdict}: ${r.review.note}); ${draftFile} updated`);
    if (r.status === 'still dropped') process.exitCode = 2;
    return;
  }
  if (opts['dry-run']) {
    printPlan(authorUnit({ ...args, dryRun: true }), paid.cap);
    return;
  }
  if (!paid.ledger) throw new Error('--ledger FILE is required for a paid run');
  const r = authorUnit(args);
  if (r.status === 'frozen') console.log(`wrote ${r.file}: 16 tasks passed review; a person who did not write them signs off before it is used`);
  else {
    console.log(`wrote ${r.file}: ${r.dropped.length} task(s) dropped after one fix (${r.dropped.map((d) => d.id).join(', ')}); no baseline is frozen until the owner decides what replaces them`);
    process.exitCode = 2;
  }
}

module.exports = { WRITER, REVIEWER, DEFAULT_FAMILIES, familiesOf, planOf, readTasks, readReviews, unsourcedFacts, unitSpent, authorBatch, loadBriefs, authorUnit, loadRewrite, rewriteUnit, replaceDropped, addTask, freezeDraft, signBaseline, cmdUnitAuthor, writePrompt, reviewPrompt, fixPrompt };
