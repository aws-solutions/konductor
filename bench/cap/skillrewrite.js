// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench.js cap skill-author --rewrite-gone BASELINE_DIR` (run sheet row 45): the cheap path for a frozen skill baseline
// whose SKILL.md moved. Only the rules whose quote is gone are rewritten, in one glm-5 call; every other rule and every
// task stays as it was. Then the second-family review of skillauthor.js checks each batch (amazon-ergo or luna, never a
// writer's family), so a skill costs 1 + 2 calls instead of the 9 of the full author path. A rubric item that no
// longer follows its rewritten rule fails that review and its task is dropped and recorded, never fixed.

const fs = require('node:fs');
const path = require('node:path');
const { textFlag: val, repoRootOf } = require('../runner/lib/flag-values.js');
const { WORST_PER_CALL } = require('./paidcall.js');
const { normalizeForMatch } = require('./baselineformats.js');
const { DRAFTS_DIR, sourceFromBaseline } = require('./skillsource.js');

const WRITER = 'glm-5';
const fileBlock = (text) => `<<<FILE\n${text}\nFILE>>>`;

/**
 * The prompt of the rewrite: today's skill, the rules that stay (quotes only, so a quote is not used twice) and the
 * rules to replace, each with its old outcome and the checks that tasks score against it.
 * @param {string} skillMd today's SKILL.md
 * @param {object} source the source from sourceFromBaseline with allowGone
 */
function rewritePrompt(skillMd, source) {
  const checks = (n) => [...new Set(Object.values(source.batches).flat().flatMap((t) => t.rubric.filter(([r]) => r === n).map(([, text]) => text)))];
  const stays = source.rules.map((r, i) => ({ n: i + 1, quote: r.q })).filter((r) => !source.gone.includes(r.n));
  const replace = source.gone.map((n) => ({ n, class: source.rules[n - 1].c, old_outcome: source.rules[n - 1].o, old_situation: source.rules[n - 1].h, checks: checks(n) }));
  return [
    'You repair the rules of a skill benchmark. Each rule below quotes text that is no longer in the skill file.',
    'For each rule to replace, find the passage of today\'s skill that now says the same thing, or the nearest thing it says,',
    'and return the rule again under the same number: "q" a quote copied exactly from the skill, at least 12 characters, that no',
    'staying rule quotes; "o" what an answer that follows the rule does, in plain words; "w" why it matters; "h" a situation where',
    'it applies. The checks listed under a rule are what tasks score against it, so keep its meaning where today\'s skill still has it.',
    '', 'The skill:', fileBlock(skillMd), '', 'Rules that stay:', JSON.stringify(stays), '', 'Rules to replace:', JSON.stringify(replace), '',
    'Reply only with JSON: {"rules": [{"n": 1, "q": "...", "o": "...", "w": "...", "h": "..."}]}, one per rule to replace.',
  ].join('\n');
}

/**
 * The replacement of every rule number in `gone`, from the writer's reply: { n -> { q, o, w, h } }. Throws unless each
 * has a quote in SKILL.md (12 characters or more) that no staying rule and no other replacement uses.
 */
function readRewrites(j, { skillMd, source }) {
  const text = normalizeForMatch(skillMd);
  const byN = new Map((j.rules ?? []).map((r) => [r?.n, r]));
  const used = new Set(source.rules.filter((_, i) => !source.gone.includes(i + 1)).map((r) => normalizeForMatch(r.q)));
  const out = new Map();
  for (const n of source.gone) {
    const r = byN.get(n);
    if (!r || ![r.q, r.o, r.h].every((s) => typeof s === 'string' && s.trim())) throw new Error(`rule ${n} has no replacement with q, o and h`);
    const q = normalizeForMatch(r.q);
    if (q.length < 12 || !text.includes(q)) throw new Error(`rule ${n}: the quote is not in today's SKILL.md`);
    if (used.has(q)) throw new Error(`rule ${n}: the quote is already used by another rule`);
    used.add(q);
    out.set(n, { q: r.q, o: r.o, w: typeof r.w === 'string' ? r.w : '', h: r.h });
  }
  return out;
}

/** The source with the replaced rules in their old places and their old class; the writer is added to the writers. */
function rewrittenSource(source, replacements) {
  const { gone, ...rest } = source;
  const rules = source.rules.map((r, i) => (replacements.has(i + 1) ? { ...replacements.get(i + 1), c: r.c } : r));
  return { ...rest, rules, writtenBy: `${source.writtenBy} (tasks), ${WRITER} (rules ${gone.join(', ')})`, writerModels: [...source.writerModels, WRITER] };
}

/**
 * The calls one skill needs: the rewrite when rules are gone and no saved reply exists, and a review for each batch with
 * no saved reply. Free; touches nothing.
 */
function planOf({ source, paid }) {
  const saved = (step) => fs.existsSync(path.join(paid.workDir, 'steps', `${step}.json`));
  const rewriteCalls = source.gone.length && !saved('rewrite') ? 1 : 0;
  const reviewCalls = Object.keys(source.batches).filter((b) => !saved(`review-only.${b}`)).length;
  return { rewriteCalls, reviewCalls, worst: (rewriteCalls + reviewCalls) * WORST_PER_CALL };
}

/**
 * One skill: rewrite the gone rules, then review. Options: skill, repo (today's skills/ and bench/), baselineDir, out,
 * paid ({ cap, ledger, workDir, bin, sha, authDb }), reviewer, dryRun. Returns { status: 'planned', gone, rewriteCalls,
 * reviewCalls, worst } on a dry run, else { gone, dropped, problems }. Writes the rewritten source to the work dir, so
 * a rerun reads every saved reply back.
 */
function rewriteGone({ skill, repo, baselineDir, out = DRAFTS_DIR, paid, reviewer, dryRun = false }) {
  // Lazy: skillauthor.js dispatches to this module from its command.
  const { callerOf, reviewDraft, reviewerFor } = require('./skillauthor.js');
  const source = sourceFromBaseline({ dir: baselineDir, skill, repo, allowGone: true });
  const rewritten = { ...source, writerModels: source.gone.length ? [...source.writerModels, WRITER] : source.writerModels };
  const chosen = reviewerFor(rewritten, reviewer);
  const plan = planOf({ source, paid });
  if (dryRun) return { status: 'planned', gone: source.gone, rules: source.rules.length, reviewer: chosen, ...plan };
  const sourceFile = path.join(paid.workDir, `${skill}.rewritten-source.json`);
  if (source.gone.length) {
    const skillMd = fs.readFileSync(path.join(repo, 'skills', skill, 'SKILL.md'), 'utf8');
    const replacements = callerOf(paid, skill)('rewrite', WRITER, rewritePrompt(skillMd, source), (j) => readRewrites(j, { skillMd, source }));
    fs.mkdirSync(paid.workDir, { recursive: true });
    fs.writeFileSync(sourceFile, `${JSON.stringify(rewrittenSource(source, replacements), null, 2)}\n`);
  } else {
    fs.mkdirSync(paid.workDir, { recursive: true });
    fs.writeFileSync(sourceFile, `${JSON.stringify((({ gone, ...s }) => s)(source), null, 2)}\n`);
  }
  const r = reviewDraft({ sourceFile, repo, out, paid, reviewer });
  return { gone: source.gone, dropped: r.dropped, problems: r.problems };
}

/** The command body of `cap skill-author --rewrite-gone DIR`: needs --skill, --work, --ledger and --cap, like a paid run. */
function cmdRewriteGone(opts) {
  const skill = val(opts.skill);
  if (!skill) throw new Error('--skill NAME is required');
  const cap = Number(val(opts.cap));
  const paid = { cap, ledger: val(opts.ledger) && path.resolve(val(opts.ledger)), workDir: val(opts.work) && path.resolve(val(opts.work)),
    ...(val(opts['kiro-bin']) ? { bin: path.resolve(val(opts['kiro-bin'])) } : {}), ...(val(opts['kiro-sha']) ? { sha: val(opts['kiro-sha']) } : {}), ...(val(opts['auth-db']) ? { authDb: path.resolve(val(opts['auth-db'])) } : {}) };
  if (!(cap > 0) || !paid.ledger || !paid.workDir) throw new Error('--rewrite-gone needs --cap N (credits), --ledger FILE and --work DIR');
  const r = rewriteGone({ skill, repo: repoRootOf(opts), baselineDir: path.resolve(val(opts['rewrite-gone'])), out: path.resolve(val(opts.out) ?? DRAFTS_DIR), paid, reviewer: val(opts.reviewer), dryRun: Boolean(opts['dry-run']) });
  if (r.status === 'planned') {
    console.log(`rewrite-gone ${skill}: ${r.gone.length} of ${r.rules} rule(s) gone; ${r.rewriteCalls} rewrite call(s) by ${WRITER} and ${r.reviewCalls} review call(s) by ${r.reviewer}, worst ${r.worst} counted credits`);
    return;
  }
  console.log(`rewrote ${r.gone.length} rule(s) and reviewed ${skill}: ${r.dropped.length} task(s) dropped; verifier problems: ${r.problems.length}`);
  if (r.dropped.length || r.problems.length) process.exitCode = 2;
}

module.exports = { rewritePrompt, readRewrites, rewrittenSource, planOf, rewriteGone, cmdRewriteGone };
