// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench.js cap skill-author` (BACKLOG B-027; design: bench/docs/history/skill-author-design-2026-11-28.md): writes a
// skill's draft baseline from a source file, free (`--from-source`), or with two model families, paid:
//   rules     the writer reads SKILL.md and returns rules with verbatim quotes (a quote not in SKILL.md is dropped free)
//   per batch write, review, then fix and recheck only for failed tasks; a task that fails the recheck is dropped
//             and recorded, never fixed by hand (the one-fix rule of unitauthor.js)
// so at most 9 calls a skill. A task that fails the frozen format counts as failed, with the format messages as its
// note, so the free check costs no call. `--review-only` has the reviewer check each batch of a hand-written source
// once (2 calls) and drops what fails, with no fix; `--reviewer` names a calibrated family that wrote none of the
// source (reviewerFor). `--from-baseline DIR --source-out FILE` (free) writes the source of an older frozen baseline
// for a re-freeze. `--rewrite-gone DIR` (skillrewrite.js) re-freezes a baseline whose quotes left SKILL.md: one glm-5 call
// rewrites those rules only, then the review-only check of each batch. Every call is spend-checked by paidcall.js and resumable.

const fs = require('node:fs');
const path = require('node:path');
const { textFlag: val, repoRootOf } = require('../runner/lib/flag-values.js');
const { WORST_PER_CALL, ledgerSpent, paidJson, jsonOf, ReplyUnreadable } = require('./paidcall.js');
const { voteRules, voteSeats, gateProblems, SeatOutage } = require('./rulevote.js');
const { avoidProblems } = require('./taskavoid.js');
const { bodyOnlyTokens } = require('../../scripts/bench/lib/writer-gates.js');
// The most rules the rules prompt asks for ("8 to 16 rules"): a plan counts this many votes before the rules exist.
const RULES_MAX = 16;
// Repair tries of the rules step (from konductor #674 by michaelin-96): a reply that cannot be read goes back this
// many times with its problems listed. Each try is a paid call, spend-checked at WORST_PER_CALL like any other.
const RULE_REPAIRS = 1;
// The families that wrote the 72 signed skill baselines. Unit authoring moved to Ergo and luna (unitauthor.js,
// 2026-12-05); skill authoring keeps these so a rerun of a skill draft stays the same pair.
const WRITER = 'glm-5';
const REVIEWER = 'deepseek-3.2';
const { normalizeForMatch, validateTasks, validateBuckets, promptProblems, LIMITS } = require('./baselineformats.js');
// The fewest tasks a batch may keep: the baseline format refuses a tasks file with fewer.
const MIN_BATCH_TASKS = LIMITS.minScenarios;
const { DRAFTS_DIR, filesOf, writeDraft, sourceFromBaseline } = require('./skillsource.js');
const { scanText } = require('./baselineverify.js');
const { KINDS: FAKE_KINDS, keyShapesIn, unknownPlaceholders } = require('../core/fake-secrets.js');
const { familyOf } = require('../judge/family.js');
const { stageSkill } = require('./outsideskill.js');
// The reviewers a review-only run may name: the calibrated families that pass (Ergo kappa 0.45, luna 0.44, 2026-12-05).
const REVIEW_FAMILIES = Object.freeze(new Set(['amazon-ergo', 'gpt-5.6-luna']));

/**
 * The reviewer of a review-only run: `named` when it is a calibrated family and no writer of the source
 * (`writerModels`, else `writtenBy`) is of its family; with nothing named, the pilot's REVIEWER. Throws otherwise.
 */
function reviewerFor(source, named) {
  if (named === undefined) return REVIEWER;
  if (!REVIEW_FAMILIES.has(named)) throw new Error(`${named} is not a calibrated reviewer (${[...REVIEW_FAMILIES].join(', ')})`);
  const writers = source.writerModels ?? [source.writtenBy];
  const own = writers.find((m) => familyOf(String(m)) === familyOf(named));
  if (own) throw new Error(`${named} is of the family of ${own}, which wrote this source; a family never reviews its own work`);
  return named;
}

const BATCHES = ['a', 'b'];
const TASKS_PER_BATCH = 8;
const CLASSES = ['useful', 'style', 'generic'];
const fileBlock = (text) => `<<<FILE\n${text}\nFILE>>>`;
const numbered = (rules) => rules.map((r, i) => ({ n: i + 1, class: r.c, quote: r.q, outcome: r.o }));
/**
 * The rules a writer may put checks on: every rule but the style ones, each with its own number. A style rule is never
 * scored, and shown to the writer it drew checks the format check refuses (12-19, row 71b: r07 and r10 in all of write,
 * fix and replacement), so the write and fix prompts leave it out. The reviewer still sees every rule.
 */
const scorable = (rules) => numbered(rules).filter((r) => r.class !== 'style');
// 12-20 row 71b: with 1 rule to check, smithy-modeling's fix made up rule numbers to reach 5 checks.
const CHECK_LINE = 'Check only the rules below, by their own numbers. Several checks may use the same rule number, and a number not in the list below is refused.';
// 12-20 row 71b: with 4 rules, glm-5 wrote one check per rule (4) in all 8 of program-decision-docs' replacements.
const checkLines = (rules) => {
  const n = scorable(rules).length;
  const floor = LIMITS.minRubricItems;
  return n < floor ? [CHECK_LINE, `Only ${n} rules are listed and every rubric needs at least ${floor} checks, so give some rules 2 or more checks.`] : [CHECK_LINE];
};

// The leak gate refuses a request_context with a body-only term of the skill (12-20: ui-text-validation's "AWS style
// conventions" in 4 replies), so the rules prompt names them, as it names the skill. The gate itself is unchanged.
// shortcut: at most 40 terms are listed (smithy-modeling has 110); the gate still checks all, list more if a skill trips it.
const MAX_AVOID_TERMS = 40;
const avoidTermsLine = (skillMd) => {
  const terms = bodyOnlyTokens(skillMd).slice(0, MAX_AVOID_TERMS);
  return terms.length ? [`The request_context never uses these terms from the skill's own text: ${JSON.stringify(terms)}.`] : [];
};

const rulesPrompt = (skillMd) => [
  'You extract rules from one skill file for a benchmark. A model answers tasks once with the skill loaded and once without.',
  '', 'The skill:', fileBlock(skillMd), '',
  'Return 8 to 16 rules. Each rule has "q": a quote copied exactly from one line of the skill: never join list items or lines,',
  'at least 12 characters; "c": "useful" (it should',
  'change what a good answer does), "style" (format only), or "generic" (what any good answer does anyway; give exactly one);',
  '"o": what an answer that follows the rule does, in plain words; "w": why it matters; "h": a situation where it applies.',
  'Also return "request_context": one sentence on the kind of request the skill is for. Vote seats read it blind, so it',
  'never uses the words skill or benchmark and never names the skill: write "Requests to ...", not "This skill is for ...".',
  ...avoidTermsLine(skillMd),
  'Reply only with JSON: {"request_context": "...", "rules": [{"q": "...", "c": "...", "o": "...", "w": "...", "h": "..."}]}',
].join('\n');

// A planted secret is written as a placeholder the bench expands only for the agent and the judges, so the stored task
// holds no key (12-22: GitHub push protection blocked push 54329d730 on a fake Stripe test key; bench/core/fake-secrets.js).
const SECRET_LINES = [
  'A task that plants a secret (an API key, a token, a private key) writes a placeholder, never a key, not even a fake one:',
  `{{FAKE_SECRET:stripe_test}}, or {{FAKE_SECRET:<kind>:<label>}} for a second one of a kind. Kinds: ${Object.keys(FAKE_KINDS).join(', ')}.`,
];

/** The line naming the skill, so a prompt can avoid the words of its name (12-18: 'adversarial review' failed 6 prompts). */
const nameLine = (skill) => (skill ? [`The skill's name is "${skill}": a prompt never uses a word of it that names the method being tested.`] : []);

const writePrompt = (skillMd, rules, ids, avoid, skill) => [
  'You write skill benchmark tasks. A model answers each task once, with no tools, once with the skill loaded and once without;',
  'judges score each answer against the task\'s checks.', ...nameLine(skill), '', 'The skill:', fileBlock(skillMd), '',
  'Write one task per id. Each task has "id"; "title"; "section" (the skill section it tests); "prompt": a self-contained request of',
  'at least 45 words that pastes any document, diff or log it needs, and never names the skill, a rule id or a rule quote; "rubric":',
  '5 to 8 checks, each [rule number, one checkable sentence], on rules whose class is not style; "why": why the skill matters here.',
  ...SECRET_LINES,
  ...(avoid.length ? ['Do not repeat these situations:', JSON.stringify(avoid)] : []),
  '', ...checkLines(rules), 'Rules:', JSON.stringify(scorable(rules), null, 2), '', 'Task ids:', JSON.stringify(ids), '',
  'Reply only with JSON: {"tasks": [{"id": "...", "title": "...", "section": "...", "prompt": "...", "rubric": [[1, "..."]], "why": "..."}]}',
].join('\n');

const reviewPrompt = (skillMd, rules, tasks) => [
  'You review skill benchmark tasks. A model answers each task once, with no tools, with and without the skill below.', '',
  'The skill:', fileBlock(skillMd), '',
  'Fail a task when: its prompt names or hints at the skill; a good answer would not differ with the skill loaded; a check cannot be',
  'checked against an answer or does not follow from its rule; or a check rewards something the request does not need. Else pass it.',
  '', 'Rules:', JSON.stringify(numbered(rules), null, 2), '', 'Tasks:', JSON.stringify(tasks, null, 2), '',
  'Reply only with JSON: {"reviews": [{"id": "...", "verdict": "pass" or "fail", "note": "one sentence"}]}, one per task.',
].join('\n');

const fixPrompt = (skillMd, rules, failed, skill) => [
  'You fix skill benchmark tasks that a reviewer or the format check failed. Fix each once, using its note, and keep its id.',
  'When a note quotes words of the prompt, the fixed prompt no longer contains them. Removing text must not cut a task short:',
  'keep every list at or above its floor (a prompt of at least 45 words, a rubric of at least 5 checks).', ...nameLine(skill),
  'Same rules as before: a self-contained prompt of at least 45 words that never names the skill or quotes a rule; 5 to 8 checks,',
  'each [rule number, one checkable sentence], on rules whose class is not style. When you remove a check, replace it with a',
  'check on a rule whose class is not style, so every rubric keeps at least 5.', ...SECRET_LINES, '', 'The skill:', fileBlock(skillMd), '',
  ...checkLines(rules), 'Rules:', JSON.stringify(scorable(rules), null, 2), '', 'Failed tasks with notes:', JSON.stringify(failed, null, 2), '',
  'Reply only with JSON: {"tasks": [{"id": "...", "title": "...", "section": "...", "prompt": "...", "rubric": [[1, "..."]], "why": "..."}]}',
].join('\n');

const isWordChar = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * `text` lower-cased, with single spaces and without inline markdown marks, and for each kept character its index in
 * `text`. The marks are `*` and backticks anywhere, and `_` unless it joins two word characters (so `run_in_background`
 * keeps its underscores and `_two_` loses them). Words are not touched, so a match stays strict on words.
 * shortcut: a character whose lower case is longer (rare outside Latin) shifts the map by one; fine for SKILL.md text.
 */
function plainWithMap(text) {
  const chars = [];
  const at = [];
  let space = true;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '*' || c === '`' || (c === '_' && !(isWordChar(text[i - 1]) && isWordChar(text[i + 1])))) continue;
    if (/\s/.test(c)) {
      if (!space) { chars.push(' '); at.push(i); space = true; }
      continue;
    }
    chars.push(c.toLowerCase());
    at.push(i);
    space = false;
  }
  return { plain: chars.join(''), at };
}

/**
 * The quote as SKILL.md writes it, or null. A quote found verbatim (after normalizeForMatch) is kept as given. A quote
 * that differs only by inline markdown marks (bold, italics, code ticks) is replaced by the SKILL.md span it matches, so
 * the frozen verifier, which matches verbatim, finds it (12-15: D-457, a writer that dropped `**` and backticks).
 */
function verbatimQuote(skillMd, q) {
  if (normalizeForMatch(skillMd).includes(normalizeForMatch(q))) return q;
  const md = plainWithMap(skillMd);
  const want = plainWithMap(q).plain.trim();
  const start = want ? md.plain.indexOf(want) : -1;
  if (start < 0) return null;
  return skillMd.slice(md.at[start], md.at[start + want.length - 1] + 1);
}

/** The writer's rules, keeping only rules whose quote is in SKILL.md (see verbatimQuote): { request_context, rules, dropped }. */
function readRules(j, skillMd) {
  const shaped = (j.rules ?? []).filter((r) => r && CLASSES.includes(r.c) && [r.q, r.o, r.h].every((s) => typeof s === 'string' && s.trim()));
  const quoted = new Map(shaped.filter((r) => normalizeForMatch(r.q).length >= 12).map((r) => [r, verbatimQuote(skillMd, r.q)]).filter(([, q]) => q));
  const kept = shaped.filter((r) => quoted.has(r));
  if (kept.length < 3 || typeof j.request_context !== 'string') {
    // The repair sees this message, so it names the quotes the skill does not hold (12-20: joined list items, twice).
    const missing = shaped.filter((r) => !quoted.has(r)).slice(0, 8).map((r) => `not found in the skill: ${JSON.stringify(r.q.slice(0, 80))}`);
    throw new Error([`the rules reply has ${kept.length} usable rules (3 needed) or no request_context`, ...missing].join('; '));
  }
  return { request_context: j.request_context, rules: kept.map((r) => ({ q: quoted.get(r), c: r.c, o: r.o, w: r.w ?? '', h: r.h })), dropped: (j.rules ?? []).filter((r) => !kept.includes(r)) };
}

/** A writer reply: exactly the tasks of `ids`, each fully shaped. Format rules are checked later, by formatNotes. */
function readTasks(j, ids) {
  const byId = new Map((j.tasks ?? []).map((t) => [t.id, t]));
  return ids.map((id) => {
    const t = byId.get(id);
    const ok = t && ['title', 'section', 'prompt', 'why'].every((k) => typeof t[k] === 'string' && t[k].trim()) && Array.isArray(t.rubric) && t.rubric.every((x) => Array.isArray(x) && Number.isInteger(x[0]) && typeof x[1] === 'string');
    if (!ok) throw new Error(`task ${id} is missing or not shaped as { title, section, prompt, rubric: [[n, text]], why }`);
    return { id, title: t.title, section: t.section, prompt: t.prompt, rubric: t.rubric.map(([n, s]) => [n, s.trim()]), why: t.why };
  });
}

function readReviews(j, ids) {
  const byId = new Map((j.reviews ?? []).map((r) => [r.id, r]));
  return ids.map((id) => {
    const r = byId.get(id);
    if (!r || !['pass', 'fail'].includes(r.verdict)) throw new Error(`review of ${id} is missing or not pass or fail`);
    return { id, verdict: r.verdict, note: String(r.note ?? '') };
  });
}

/**
 * The frozen-format problems of some tasks, by task id: Map(id -> note). The tasks are checked as one batch with the
 * frozen validators (through filesOf), so the rules are the same as for a frozen baseline.
 */
function formatNotes({ skill, repo, ruleSet, tasks }) {
  const nOf = (t) => Number(t.id.slice(t.id.lastIndexOf('-') + 1));
  const source = { skill, request_context: ruleSet.request_context, writtenBy: 'check', rules: ruleSet.rules, kept: ruleSet.kept, batches: { check: tasks.map((t) => ({ ...t, n: nOf(t) })) } };
  const files = filesOf(source, { repo }).files;
  const notes = new Map();
  const idOf = (m) => { const i = /scenarios\[(\d+)\]/.exec(m); if (i) return tasks[Number(i[1])]?.id; const k = /scenarios\.([a-z0-9-]+)\./.exec(m); return k ? tasks.find((t) => `${skill}-check-${nOf(t)}` === k[1])?.id : null; };
  for (const [, obj, kind, ctx] of files.filter(([, , k]) => k === 'tasks' || k === 'buckets')) {
    // Batch-wide messages (too few tasks in a subset being fixed) name no task and are left out.
    const found = (kind === 'tasks' ? validateTasks : validateBuckets)(obj, ctx).errors;
    // A shape error skips the tasks cross-check, so its prompt problems are added here, or the one fix never sees them
    // and the recheck drops the task unfixed (12-16: row 46b mux-dispatch, batch b).
    if (kind === 'tasks') obj.scenarios.forEach((sc, i) => found.push(...promptProblems(sc.prompt, i, obj.skill, ctx.rules)));
    for (const m of new Set(found)) {
      const id = idOf(m);
      if (id) notes.set(id, [notes.get(id), m].filter(Boolean).join('; '));
    }
  }
  // The frozen verifier also scans each file's text (credential-shaped text, home-directory paths, 12-digit numbers);
  // scan each task the same way here, so such a task goes to the fix and not into a draft the verifier refuses
  // (12-15: row 46b, prompts with paths like /home/dev/myapp in 6 skills).
  for (const t of tasks) for (const m of taskScanNotes(t)) notes.set(t.id, [notes.get(t.id), m].filter(Boolean).join('; '));
  return notes;
}

/**
 * The fix notes for one task's text that the frozen verifier or GitHub push protection would refuse: credential-shaped
 * text and key shapes (plant them as placeholders), home-directory paths, 12-digit numbers, unknown placeholder kinds.
 */
function taskScanNotes(t) {
  const text = JSON.stringify(t);
  const secret = 'write a placeholder such as {{FAKE_SECRET:stripe_test}} instead (see the secret rule above)';
  const notes = scanText('task', text).map((f) => {
    const what = f.slice('task: '.length);
    if (/home-directory/.test(what)) return `${what}: use a neutral path such as /srv/app or ./app`;
    return /credential-shaped/.test(what) ? `${what}: ${secret}` : `${what}: remove it`;
  });
  const stripe = keyShapesIn(text).filter((k) => k.shape === 'stripe_key').length;
  if (stripe) notes.push(`key-shaped text (stripe_key, ${stripe} found): ${secret}`);
  for (const p of unknownPlaceholders(text)) notes.push(`${p} names an unknown fake secret kind: use one of ${Object.keys(FAKE_KINDS).join(', ')}`);
  return notes;
}

/** The steps of a skill, in order, with each one's model: what a dry run prints and a cap is set from. */
const planOf = (batches = BATCHES) => [{ step: 'rules', model: WRITER }, ...batches.flatMap((b) => ['write', 'review', 'fix', 'recheck', 'replace', 'rereview'].map((s) => ({ step: `${b}.${s}`, model: ['write', 'fix', 'replace'].includes(s) ? WRITER : REVIEWER })))];

const failedOf = (reviews, notes) => reviews.filter((r) => r.verdict === 'fail' || notes.has(r.id)).map((r) => ({ id: r.id, note: [r.verdict === 'fail' ? r.note : '', notes.get(r.id) ?? ''].filter(Boolean).join('; ') }));

/**
 * The notes of a batch: its format notes, and for a later batch, each task too close to a task of the batches before
 * (`prior`), so a repeat goes to the fix like a format problem (second-batch check, konductor #675 by michaelin-96).
 */
function batchNotes(ctx, tasks, prior) {
  const notes = formatNotes({ ...ctx, tasks });
  for (const p of avoidProblems(tasks, prior)) {
    const id = p.slice(0, p.indexOf(':'));
    notes.set(id, [notes.get(id), p].filter(Boolean).join('; '));
  }
  return notes;
}

/**
 * One batch: write, review, and one fix and recheck of what failed. `avoid` the titles the writer is told to avoid,
 * `prior` the tasks of the batches before (the second-batch check). Returns { tasks, dropped, fixed }.
 */
function authorBatch({ batch, ctx, call, avoid, prior = [] }) {
  const { skillMd, ruleSet } = ctx;
  const ids = Array.from({ length: TASKS_PER_BATCH }, (_, i) => `${ctx.skill}-${batch}-${i + 1}`);
  const written = writeWithRepair(call, ctx.steps, batch, writePrompt(skillMd, ruleSet.rules, ids, avoid, ctx.skill), (j) => readTasks(j, ids));
  // A write that could not be read after its repair leaves 0 tasks, so it gets the replacement round too (12-19 row 71b).
  if (written.unreadable) return replaceBatch({ batch, ctx, call, avoid, prior, tasks: [], still: new Map(ids.map((id) => [id, written.unreadable])), fixed: [] });
  const drafts = written.tasks;
  const reviews = call(`${batch}.review`, REVIEWER, reviewPrompt(skillMd, ruleSet.rules, drafts), (j) => readReviews(j, ids));
  const failed = failedOf(reviews, batchNotes(ctx, drafts, prior));
  if (!failed.length) return { tasks: drafts, dropped: [], fixed: [] };
  const failedIds = failed.map((x) => x.id);
  const withNotes = drafts.filter((t) => failedIds.includes(t.id)).map((t) => ({ ...t, note: failed.find((x) => x.id === t.id).note }));
  const fixes = fixWithRepair(call, ctx.steps, batch, fixPrompt(skillMd, ruleSet.rules, withNotes, ctx.skill), (j) => readTasks(j, failedIds));
  const rechecks = call(`${batch}.recheck`, REVIEWER, reviewPrompt(skillMd, ruleSet.rules, fixes), (j) => readReviews(j, failedIds));
  const fixedById = new Map(fixes.map((t) => [t.id, t]));
  const merged = drafts.map((t) => fixedById.get(t.id) ?? t);
  // The format check runs on the whole batch with the fixes in it: on the fixed tasks alone it stops at the batch size
  // and names no task (12-15: a 44-word prompt of row 46b's cmux-dispatch passed and the draft write then failed).
  const still = new Map(failedOf(rechecks, batchNotes(ctx, merged, prior)).map((x) => [x.id, x.note]));
  const tasks = merged.filter((t) => !still.has(t.id));
  const fixed = failedIds.filter((id) => !still.has(id));
  if (tasks.length >= MIN_BATCH_TASKS) return { tasks, dropped: [...still].map(([id, note]) => ({ id, note })), fixed };
  return replaceBatch({ batch, ctx, call, avoid, prior, tasks, still, fixed });
}

/**
 * The one replacement round of a batch the recheck left under the floor (12-19, row 71b: batches of 3 and 4 failed two
 * skills): the writer writes fresh tasks for the dropped ids, told why the old ones failed, and one review keeps what
 * passes it and the format check. No fix after it, and no hand edit; a batch still under the floor fails as before.
 */
function replaceBatch({ batch, ctx, call, avoid, prior, tasks, still, fixed }) {
  const { skillMd, ruleSet } = ctx;
  const ids = [...still.keys()];
  const why = [...still].map(([id, note]) => `${id}: ${note}`);
  const prompt = `${writePrompt(skillMd, ruleSet.rules, ids, [...avoid, ...tasks.map((t) => t.title)], ctx.skill)}\n\nReplacement tasks: the tasks of these ids failed and are thrown away. Write new ones in other situations, and avoid what failed them:\n${JSON.stringify(why, null, 2)}`;
  const fresh = call(`${batch}.replace`, WRITER, prompt, (j) => readTasks(j, ids));
  const reviews = call(`${batch}.rereview`, REVIEWER, reviewPrompt(skillMd, ruleSet.rules, fresh), (j) => readReviews(j, ids));
  const freshById = new Map(fresh.map((t) => [t.id, t]));
  const failed = new Map(failedOf(reviews, batchNotes(ctx, [...tasks, ...fresh], prior)).map((x) => [x.id, x.note]));
  return { tasks: [...tasks, ...fresh.filter((t) => !failed.has(t.id))], dropped: [...failed].filter(([id]) => freshById.has(id)).map(([id, note]) => ({ id, note: `replacement: ${note}` })), fixed, replaced: ids.filter((id) => !failed.has(id)) };
}

const asSourceTask = (t) => ({ n: Number(t.id.slice(t.id.lastIndexOf('-') + 1)), title: t.title, section: t.section, prompt: t.prompt, rubric: t.rubric, why: t.why });
const callerOf = (paid, skill) => (step, model, prompt, parse) => paidJson({ ...paid, model, prompt, out: path.join(paid.workDir, 'steps', step), label: `${skill} ${step}` }, parse).value;

/**
 * Writes one skill's draft baseline with two families. Options: skill, repo, out (drafts folder), paid (paidcall's
 * { cap, ledger, workDir, bin, authDb }), dryRun, redo (a batch to write again, see redoRefusal: its saved write, review,
 * fix and recheck replies are set aside so they are asked fresh). Returns { status: 'planned' | 'written' | 'dropped',
 * plan, worst, spent, dropped, problems, redo } (redo: why a named batch was not redone, else 'redone'). The source the
 * writer's replies make and a record of drops go in the work dir.
 */
function authorSkill({ skill, repo, out = DRAFTS_DIR, paid, dryRun = false, redo = null, vote = false, sleep }) {
  const skillMd = fs.readFileSync(path.join(repo, 'skills', skill, 'SKILL.md'), 'utf8');
  const steps = path.join(paid.workDir, 'steps');
  // `redo` names one batch or several, comma-separated (the parser joins a repeated --redo-batch).
  const redos = redo ? String(redo).split(',').map((b) => b.trim()).filter(Boolean) : [];
  const refusals = new Map(redos.map((b) => [b, redoRefusal(paid.workDir, b)]));
  const redone = redos.filter((b) => !refusals.get(b));
  const isRedone = (step) => redone.some((b) => step.startsWith(`${b}.`));
  const seats = vote ? (paid.voteSeats ?? voteSeats()) : [];
  const saved = (step) => fs.existsSync(path.join(steps, `${step}.json`));
  // A repair try is needed only while no rules reply was read: it is done once any reply of the rules step is saved.
  const repairs = rulesSteps().slice(1).map((step) => ({ step, model: WRITER, done: rulesSteps().some(saved) }));
  const plan = [...planOf(), ...votePlan(steps, skillMd, seats, skill)].map((p) => ({ ...p, done: !isRedone(p.step) && saved(p.step) }));
  plan.splice(1, 0, ...repairs);
  // A batch's write repair is needed only while no reply of its write is saved (D-474).
  for (const b of BATCHES) {
    const at = plan.findIndex((p) => p.step === `${b}.write`);
    plan.splice(at + 1, 0, { step: writeSteps(b)[1], model: WRITER, done: !isRedone(`${b}.write`) && writeSteps(b).some(saved) });
  }
  const noteOf = (b) => refusals.get(b) ?? 'redone';
  const redoNote = redos.length ? { redo: redos.length === 1 ? noteOf(redos[0]) : redos.map((b) => `${b}: ${noteOf(b)}`).join('; ') } : {};
  if (dryRun) return { status: 'planned', plan, worst: plan.filter((p) => !p.done).length * WORST_PER_CALL, spent: fs.existsSync(paid.ledger) ? ledgerSpent(paid.ledger) : 0, ...redoNote };
  if (vote && !fs.existsSync(path.join(paid.workDir, 'vote.json')) && BATCHES.some((b) => fs.existsSync(path.join(steps, `${b}.write.json`)))) {
    throw new Error(`${skill}: its tasks were written without a vote; a vote now would change the rules under them. Use a fresh --work folder`);
  }
  if (redone.length) moveAside(steps, fs.readdirSync(steps).filter((f) => isRedone(f)));
  const call = callerOf(paid, skill);
  let ruleSet = rulesWithRepair(call, steps, skillMd, skill);
  if (vote) {
    const voted = voteRules({ skill, skillMd, ruleSet, call, seats, writer: WRITER, workDir: paid.workDir, sleep });
    if (voted.rules.length < 3) throw new Error(`${skill}: the vote kept ${voted.rules.length} rules (3 needed); see rule-list.md`);
    ruleSet = { ...ruleSet, rules: voted.rules, dropped: [...ruleSet.dropped, ...voted.dropped] };
  }
  const ctx = { skill, repo, skillMd, ruleSet, steps };
  const results = [];
  for (const b of BATCHES) {
    const prior = results.flatMap((r) => r.tasks);
    results.push({ batch: b, ...authorBatch({ batch: b, ctx, call, avoid: prior.map((t) => t.title), prior }) });
  }
  const dropped = results.flatMap((r) => r.dropped.map((d) => ({ batch: r.batch, ...d })));
  const source = { skill, request_context: ruleSet.request_context, writtenBy: WRITER, reviewedBy: REVIEWER, rules: ruleSet.rules,
    batches: Object.fromEntries(results.map((r) => [r.batch, r.tasks.map(asSourceTask)])) };
  fs.writeFileSync(path.join(paid.workDir, 'source.json'), `${JSON.stringify(source, null, 2)}\n`);
  fs.writeFileSync(path.join(paid.workDir, 'author-record.json'), `${JSON.stringify({ skill, droppedRules: ruleSet.dropped, dropped, fixed: results.flatMap((r) => r.fixed) }, null, 2)}\n`);
  const { problems } = writeDraft({ source, repo, out });
  return { status: dropped.length ? 'dropped' : 'written', plan, dropped, problems, ...redoNote };
}

/** The step names of the rules reply and its repairs, in the order they are asked. */
const rulesSteps = () => ['rules', ...Array.from({ length: RULE_REPAIRS }, (_, i) => `rules.repair${i + 1}`)];

/**
 * The rules step with its repair loop: a reply that cannot be read (not JSON, too few usable rules, ...) goes back to
 * the writer with its problems listed, at most RULE_REPAIRS times; then the last error is thrown. On a rerun the newest
 * saved reply is read back first, so a repair that worked is never paid for again.
 */
function rulesWithRepair(call, steps, skillMd, skill) {
  const names = rulesSteps();
  // A request_context the vote's leak gate refuses (12-18, row 71: "This skill is for ...") makes the reply unusable, so
  // it goes to the same one repair as an unreadable reply; the gate itself is not changed.
  const parse = (j) => {
    const ruleSet = readRules(j, skillMd);
    const { context } = gateProblems(skill, skillMd, ruleSet);
    if (context.length) throw new Error(`the request_context fails the leak gates: ${context.join('; ')}`);
    return ruleSet;
  };
  const savedAt = names.findLastIndex((s) => fs.existsSync(path.join(steps, `${s}.json`)));
  let i = Math.max(savedAt, 0);
  let prompt = rulesPrompt(skillMd);
  for (;;) {
    try {
      return call(names[i], WRITER, prompt, parse);
    } catch (e) {
      if (!(e instanceof ReplyUnreadable) || i + 1 >= names.length) throw e;
      prompt = repairPrompt(skillMd, e.reason, e.text);
      i += 1;
    }
  }
}

/** The repair prompt: the first prompt, the last reply and why it could not be used. */
const retryPrompt = (first, reason, text) => [
  first, '',
  'Your last reply could not be used. Its problems:', String(reason), '',
  'Your last reply:', String(text ?? '').slice(0, 20000), '',
  'Reply again with the whole JSON object, with every problem fixed. Reply with the JSON object only, with no words',
  'before or after it: do not describe the changes, make them.',
].join('\n');

/**
 * A fix with one repair by the same writer (12-21: a.fix of row 71b was prose with no JSON): an unreadable reply goes
 * back once with its problems; a repair that cannot be read either throws, so a rerun asks again. A saved repair is
 * read back first. No hand edit.
 */
function fixWithRepair(call, steps, batch, prompt, parse) {
  const [first, repair] = [`${batch}.fix`, `${batch}.fix.repair1`];
  if (fs.existsSync(path.join(steps, `${repair}.json`))) return call(repair, WRITER, prompt, parse);
  try {
    return call(first, WRITER, prompt, parse);
  } catch (e) {
    if (!(e instanceof ReplyUnreadable)) throw e;
    return call(repair, WRITER, retryPrompt(prompt, e.reason, e.text), parse);
  }
}
const repairPrompt = (skillMd, reason, text) => retryPrompt(rulesPrompt(skillMd), reason, text);

/** The step names of a batch write and its one repair. */
const writeSteps = (batch) => [`${batch}.write`, `${batch}.write.repair1`];

/**
 * A batch write with one repair by the same writer (D-474): a reply that cannot be read goes back once with its problems;
 * when the repair cannot be read either, it returns { unreadable } (no hand fix) and authorBatch hands the empty batch to
 * the replacement round. A saved repair is read back first, and a repair kept as unreadable (`.repair1.bad-*`) is not
 * asked again until --redo-batch.
 */
function writeWithRepair(call, steps, batch, prompt, parse) {
  const [first, repair] = writeSteps(batch);
  const has = (re) => fs.existsSync(steps) && fs.readdirSync(steps).some((f) => re.test(f));
  const esc = repair.replace(/\./g, '\\.');
  if (!has(new RegExp(`^${esc}\\.json$`)) && has(new RegExp(`^${esc}\\.bad-\\d+\\.json$`))) {
    return { unreadable: `${repair}: the reply of ${WRITER} could not be read after one repair (kept as ${repair}.bad-*.json); dropped` };
  }
  const start = has(new RegExp(`^${esc}\\.json$`)) ? 1 : 0;
  let p = prompt;
  for (let i = start; ; i += 1) {
    try {
      return { tasks: call(i ? repair : first, WRITER, p, parse) };
    } catch (e) {
      if (!(e instanceof ReplyUnreadable)) throw e;
      if (i) return { unreadable: `${e.message}; dropped after one repair` };
      p = retryPrompt(prompt, e.reason, e.text);
    }
  }
}

/**
 * The vote calls of a skill for a plan: one per rule and seat. The rule count is the saved rules reply's when there is
 * one, else the most the rules prompt asks for (RULES_MAX), so a plan never counts low. No seats, no calls.
 */
function votePlan(steps, skillMd, seats, skill) {
  if (!seats.length) return [];
  const saved = rulesSteps().map((s) => path.join(steps, `${s}.json`)).filter((f) => fs.existsSync(f)).pop();
  let numbers = Array.from({ length: RULES_MAX }, (_, i) => i + 1);
  if (saved) {
    try {
      const ruleSet = readRules(jsonOf(JSON.parse(fs.readFileSync(saved, 'utf8')).text), skillMd);
      // A rule the leak gate drops is never shown to a seat (rulevote.js voteRules), so it plans no call (12-16: row 46c).
      const leaking = gateProblems(skill, skillMd, ruleSet).byRule;
      numbers = ruleSet.rules.map((_, i) => i + 1).filter((n) => !leaking.has(n - 1));
    } catch { /* an unreadable reply is asked again, so the most is planned */ }
  }
  return numbers.map((n) => seats.map((seat) => ({ step: `vote.r${String(n).padStart(2, '0')}.${seat}`, model: seat }))).flat();
}

/** Throws unless `batch` is a batch of the source. */
function assertBatch(source, batch) {
  if (!Object.hasOwn(source.batches, batch)) throw new Error(`the source has no batch ${batch} (it has ${Object.keys(source.batches).join(', ')})`);
}

/**
 * Moves the saved review reply of `batch` (all files `review-only.<batch>.*`) into steps/superseded, so the next call is
 * made again; the old reply is kept, never deleted. For a batch whose tasks were fixed in the source after the review.
 */
function setReviewAside(workDir, source, batch) {
  assertBatch(source, batch);
  const steps = path.join(workDir, 'steps');
  if (!fs.existsSync(steps)) return;
  moveAside(steps, fs.readdirSync(steps).filter((f) => f.startsWith(`review-only.${batch}.`)));
}

/** Moves the files `names` of the folder `steps` into steps/superseded, under a new name when one is taken; never deletes. */
function moveAside(steps, names) {
  if (names.length) fs.mkdirSync(path.join(steps, 'superseded'), { recursive: true });
  for (const f of names) {
    let to = path.join(steps, 'superseded', f);
    for (let n = 2; fs.existsSync(to); n += 1) to = path.join(steps, 'superseded', `${n}.${f}`);
    fs.renameSync(path.join(steps, f), to);
  }
}

/**
 * Whether the author path may write `batch` of a skill again: only after a finished run (source.json in the work dir)
 * left it with fewer tasks than a batch needs, or with a task the freeze check refuses: text the frozen verifier scans
 * for (a home-directory path, 12-16: row 46b's cmux-dispatch and mux-dispatch, written before D-458), or a repeat of a
 * task of an earlier batch (the second-batch check; row 46b's sdlc-navigator b-4 after its batch a was redone).
 * Returns null when it may, else why not; a passed batch with none of these is never redone.
 */
function redoRefusal(workDir, batch) {
  if (!BATCHES.includes(batch)) throw new Error(`--redo-batch ${batch}: the batches are ${BATCHES.join(', ')}`);
  const file = path.join(workDir, 'source.json');
  if (!fs.existsSync(file)) return `not redone: batch ${batch} has no finished run (a plain rerun resumes it)`;
  const { batches } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const withIds = (b) => (batches[b] ?? []).map((t) => ({ ...t, id: `${b}-${t.n}` }));
  const tasks = withIds(batch);
  const prior = BATCHES.slice(0, BATCHES.indexOf(batch)).flatMap(withIds);
  const refused = tasks.some((t) => scanText('task', JSON.stringify(t)).length) || avoidProblems(tasks, prior).length > 0;
  return tasks.length >= MIN_BATCH_TASKS && !refused ? `not redone: batch ${batch} passed with ${tasks.length} tasks` : null;
}

/** The calls a review-only run would make: the batches with no saved reply, plus `redo`. Free; touches nothing. */
function reviewPlan({ sourceFile, paid, redo }) {
  const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  if (redo) assertBatch(source, redo);
  const batches = Object.keys(source.batches).filter((b) => b === redo || !fs.existsSync(path.join(paid.workDir, 'steps', `review-only.${b}.json`)));
  return { calls: batches.length, batches };
}

/**
 * The second-family check of a hand-written source: one review call per batch by `reviewer`, which must not be the
 * writer's family; a task that fails the review or the format is dropped and recorded, with no fix. Writes the draft.
 * Returns { dropped, problems }.
 */
function reviewDraft({ sourceFile, repo, out = DRAFTS_DIR, paid, reviewer: named, redo }) {
  const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  const reviewer = reviewerFor(source, named);
  if (redo) setReviewAside(paid.workDir, source, redo);
  const { skill } = source;
  const skillMd = fs.readFileSync(path.join(repo, 'skills', skill, 'SKILL.md'), 'utf8');
  const call = callerOf(paid, skill);
  const ruleSet = { request_context: source.request_context, rules: source.rules, kept: source.kept };
  const dropped = [];
  const batches = {};
  for (const [batch, list] of Object.entries(source.batches)) {
    const tasks = list.map((t, i) => ({ id: `${skill}-${batch}-${t.n ?? i + 1}`, title: t.title, section: t.section, prompt: t.prompt, rubric: t.rubric, why: t.why }));
    const reviews = call(`review-only.${batch}`, reviewer, reviewPrompt(skillMd, source.rules, tasks), (j) => readReviews(j, tasks.map((t) => t.id)));
    const failed = failedOf(reviews, formatNotes({ skill, repo, ruleSet, tasks }));
    dropped.push(...failed.map((x) => ({ batch, ...x })));
    batches[batch] = tasks.filter((t) => !failed.some((x) => x.id === t.id)).map(asSourceTask);
  }
  const reviewed = { ...source, reviewedBy: reviewer, batches };
  fs.mkdirSync(paid.workDir, { recursive: true });
  fs.writeFileSync(path.join(paid.workDir, `${skill}.reviewed-source.json`), `${JSON.stringify(reviewed, null, 2)}\n`);
  fs.writeFileSync(path.join(paid.workDir, `${skill}.review-record.json`), `${JSON.stringify({ skill, reviewer, dropped }, null, 2)}\n`);
  return { dropped, problems: writeDraft({ source: reviewed, repo, out }).problems };
}

/** The command. Free with --from-source alone; paid otherwise (or with --review-only), and then --cap, --ledger and --work are needed. */
function cmdSkillAuthor(opts) {
  if (val(opts['rewrite-gone'])) return require('./skillrewrite.js').cmdRewriteGone(opts);
  if (!val(opts['skill-from'])) return authorWith(opts, { skill: val(opts.skill), repo: repoRootOf(opts) });
  if (!val(opts['from-source']) || opts['review-only'] || val(opts['from-baseline'])) throw new Error('--skill-from PATH works with --from-source FILE alone (free): the paid author call for an outside skill stays the owner\'s');
  const stageDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bench-skill-author-'));
  try {
    const staged = stageSkill({ from: val(opts['skill-from']), stageDir });
    commitStaged(staged.repo);
    authorWith(opts, { skill: staged.name, repo: staged.repo });
  } finally { fs.rmSync(stageDir, { recursive: true, force: true }); }
}

/**
 * Commits the staged skill tree so the frozen baseline format gets its git ids. Name, email and dates are fixed, so the
 * same skill files always give the same commit and tree.
 */
function commitStaged(repo) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'bench@localhost', GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'bench@localhost',
    GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' };
  for (const args of [['init', '-q'], ['add', '.'], ['commit', '-q', '-m', 'outside skill']]) {
    const r = require('node:child_process').spawnSync('git', ['-C', repo, ...args], { env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} in the staged skill failed: ${r.stderr}`);
  }
}

/** The command body for the skill `skill` read from the tree `repo`; `cmdSkillAuthor` picks them from --skill or --skill-from. */
function authorWith(opts, { skill, repo }) {
  if (!skill) throw new Error('--skill NAME is required');
  const out = path.resolve(val(opts.out) ?? DRAFTS_DIR);
  const sourceFile = val(opts['from-source']) ? path.resolve(val(opts['from-source'])) : null;
  if (val(opts['from-baseline'])) {
    const target = val(opts['source-out']);
    if (!target) throw new Error('--from-baseline DIR needs --source-out FILE');
    const source = sourceFromBaseline({ dir: path.resolve(val(opts['from-baseline'])), skill, repo });
    fs.writeFileSync(path.resolve(target), `${JSON.stringify(source, null, 2)}\n`);
    console.log(`wrote ${target}: ${Object.entries(source.batches).map(([b, l]) => `${b} ${l.length}`).join(', ')} tasks; written by ${source.writtenBy}`);
    return;
  }
  if (sourceFile && !opts['review-only']) {
    const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
    if (source.skill !== skill) throw new Error(`${sourceFile} is for ${source.skill}, not ${skill}`);
    const r = writeDraft({ source, repo, out });
    console.log(`wrote ${r.dir}; verifier problems: ${r.problems.length}`);
    for (const p of r.problems) console.log(`  ${p}`);
    if (r.problems.length) process.exitCode = 1;
    return;
  }
  const cap = Number(val(opts.cap));
  const paid = { cap, ledger: val(opts.ledger) && path.resolve(val(opts.ledger)), workDir: val(opts.work) && path.resolve(val(opts.work)),
    ...(val(opts['kiro-bin']) ? { bin: path.resolve(val(opts['kiro-bin'])) } : {}), ...(val(opts['kiro-sha']) ? { sha: val(opts['kiro-sha']) } : {}), ...(val(opts['auth-db']) ? { authDb: path.resolve(val(opts['auth-db'])) } : {}) };
  if (!(cap > 0) || !paid.ledger || !paid.workDir) throw new Error('a paid author run needs --cap N (credits), --ledger FILE and --work DIR');
  if (opts['review-only']) {
    if (!sourceFile) throw new Error('--review-only needs --from-source FILE');
    if (val(opts['redo-batch'])) throw new Error('--redo-batch is for the author path; --review-only takes --redo BATCH');
    const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
    const reviewer = reviewerFor(source, val(opts.reviewer));
    const redo = val(opts.redo);
    const { calls, batches } = reviewPlan({ sourceFile, paid, redo });
    if (opts['dry-run']) { console.log(`review-only ${skill}: ${calls} call(s) by ${reviewer}, worst ${calls * WORST_PER_CALL} counted credits${calls ? `: ${batches.join(', ')}` : ''}`); return; }
    const r = reviewDraft({ sourceFile, repo, out, paid, reviewer: val(opts.reviewer), redo });
    console.log(`reviewed ${skill}: ${r.dropped.length} task(s) dropped; verifier problems: ${r.problems.length}`);
    if (r.dropped.length || r.problems.length) process.exitCode = 2;
    return;
  }
  // KP_RULE_VOTE=1 turns the vote on from a launcher (run-skill-review.sh is at its line ceiling, D-462).
  const vote = Boolean(opts.vote) || process.env.KP_RULE_VOTE === '1';
  let r;
  try {
    r = authorSkill({ skill, repo, out, paid, dryRun: Boolean(opts['dry-run']), redo: val(opts['redo-batch']) ?? null, vote });
  } catch (e) {
    // A vote seat in a provider outage is a clean stop with the judges' outage exit code, not a generic failure (row 46c).
    if (!(e instanceof SeatOutage)) throw e;
    console.error(`outage: ${e.message}`);
    process.exitCode = e.exitCode;
    return;
  }
  if (r.redo) console.log(`redo-batch ${val(opts['redo-batch'])} of ${skill}: ${r.redo}`);
  if (r.status === 'planned') {
    for (const p of r.plan) console.log(`${p.done ? 'done' : 'todo'}  ${p.step}  ${p.model}`);
    console.log(`worst case ${r.worst} counted credits at ${WORST_PER_CALL} a call; spent so far ${r.spent}; cap ${cap}`);
    return;
  }
  console.log(`${r.status} ${skill}: ${r.dropped.length} task(s) dropped; verifier problems: ${r.problems.length}`);
  // A draft written with drops above the floor is done; only verifier problems fail it. A batch under the floor, an
  // unreadable reply or a stopped call throws before this line (12-21: drops alone ended row 71b's part 2 with exit 2).
  if (r.problems.length) process.exitCode = 2;
}

module.exports = { BATCHES, REVIEW_FAMILIES, callerOf, reviewerFor, planOf, votePlan, readRules, readTasks, formatNotes, taskScanNotes, authorSkill, reviewDraft, reviewPlan, cmdSkillAuthor, rulesPrompt, writePrompt, reviewPrompt, fixPrompt };
