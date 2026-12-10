#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// pe-fill.js: drops the study's numbers into the TBD slots of the PE report draft (reports/pe-report-konductor-v2.1-DRAFT.md).
// Free, no model call. Reads the report.json files that run-rerun-v5.sh writes and edits the draft in place, so the draft stays one document.
// A slot it has no data for stays as it is; running it again after the Ergo report exists fills the Ergo row and changes nothing else.
//   node pe-fill.js --draft FILE --lite <report-lite/kiro/report.json> --standard <report-standard-a/kiro/report.json> [--ergo <study>-ergo/report/kiro/report.json]
//        [--study <study folder with <step>/<batch>/<task>/<arm>/rN/judgments-quality.json>: a quality-pack study, fills the judged-quality cells]
//        [--luna-id gpt-5.6-luna] [--ergo-id amazon-ergo] [--cap 6500] [--review-cost review-cost.json] [--out FILE] [--print]
// --review-cost alone (no --lite/--standard) writes only section 3a, review (maker-checker) cost, from report/reviewcost.js --json.
// shortcut: reads the overall and per-class scopes of each report and pools LITE and STANDARD by run count; the PE draft's #446 row and
// section 4 are written by hand and are never touched. Upgrade when the draft grows a table this does not know.

'use strict';

const fs = require('node:fs');

/** Weighted mean of [{ n, v }] entries; null when none has a value. */
const pool = (items) => {
  const ok = items.filter((x) => x && typeof x.v === 'number' && x.n > 0);
  const w = ok.reduce((a, x) => a + x.n, 0);
  return w ? ok.reduce((a, x) => a + x.v * x.n, 0) / w : null;
};
const f1 = (v) => v.toFixed(1);
const signed = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
const comma = (v) => Math.round(v).toLocaleString('en-US');

/** { base, head } points of a quality-study block (report/quality-runs.js), or empty when the block is missing. */
const panelOf = (b) => (b ? { base: b.baseMean, head: b.headMean } : { base: null, head: null });

const scopeOf = (rep, arm, scope) => rep?.arms?.[arm]?.[scope] ?? null;

/**
 * The numbers the draft needs. `lite` and `standard` are the study's report.json files (with the first judge's scores), `ergo` the report
 * over the Ergo-merged copies or null. Points are 0..100, credits per run are total over runs.
 */
function collect({ lite, standard, ergo = null, judgeIds = { luna: 'gpt-5.6-luna', ergo: 'amazon-ergo' }, study = null }) {
  const steps = [lite, standard].filter(Boolean);
  const first = steps[0];
  if (!first) throw new Error('--lite or --standard is needed');
  const base = first.baseline;
  const head = Object.keys(first.arms).find((a) => a !== base);
  const hiddenOf = (rep, arm, scope = 'overall') => { const h = scopeOf(rep, arm, scope)?.hidden; return h ? { n: h.runs, v: h.meanFraction * 100 } : null; };
  const judgeOf = (rep, arm, judge, scope = 'overall') => { const j = scopeOf(rep, arm, scope)?.rubric?.byJudge?.[judge]; return j && typeof j.mean === 'number' ? { n: j.n, v: j.mean * 100 } : null; };
  const credOf = (rep, arm, scope = 'overall') => { const s = scopeOf(rep, arm, scope); return s ? { total: s.credits?.total ?? 0, n: s.n } : null; };
  const pair = (get) => ({ base: get(base), head: get(head) });
  const hidden = (rep) => (rep ? { base: hiddenOf(rep, base)?.v ?? null, head: hiddenOf(rep, head)?.v ?? null } : null);
  const judged = (reps, judge) => {
    const get = (arm, scope) => pool(reps.map((r) => judgeOf(r, arm, judge, scope)));
    const o = pair((arm) => get(arm, 'overall'));
    return o.base === null || o.head === null ? null : { ...o, byScope: (scope) => pair((arm) => get(arm, scope)) };
  };
  const creditsOf = (scope) => {
    const sum = (arm) => steps.map((r) => credOf(r, arm, scope)).filter(Boolean).reduce((a, c) => ({ total: a.total + c.total, n: a.n + c.n }), { total: 0, n: 0 });
    const [b, h] = [sum(base), sum(head)];
    return b.n && h.n ? { base: b.total / b.n, head: h.total / h.n, spent: b.total + h.total } : null;
  };
  const credits = creditsOf('overall');
  const classes = [...new Set(steps.flatMap((r) => Object.keys(r.arms[base] ?? {})))].filter((s) => s !== 'overall').sort();
  const luna = judged(steps, judgeIds.luna);
  const ergoJ = ergo ? judged([ergo], judgeIds.ergo) : null;
  const types = classes.map((scope) => ({
    scope,
    runs: steps.reduce((a, r) => a + (scopeOf(r, base, scope)?.n ?? 0), 0),
    hidden: pair((arm) => pool(steps.map((r) => hiddenOf(r, arm, scope)))),
    quality: study ? panelOf(study.byClass[scope]) : luna ? luna.byScope(scope) : { base: null, head: null },
    credits: creditsOf(scope),
  }));
  const cp = steps.map((r) => r.completePairs).filter(Boolean);
  return {
    base, head, model: first.run?.model ?? null, floor: first.aaNoise?.floorPts ?? 5, noise: first.aaNoise?.available ? first.aaNoise : null,
    hidden: { lite: hidden(lite), standard: hidden(standard), all: { base: pool(steps.map((r) => hiddenOf(r, base))), head: pool(steps.map((r) => hiddenOf(r, head))) } },
    quality: { luna: luna ? { base: luna.base, head: luna.head } : null, ergo: ergoJ ? { base: ergoJ.base, head: ergoJ.head } : null },
    study,
    credits, spent: credits?.spent ?? null, types,
    pairs: cp.length ? cp.reduce((a, c) => a + c.pairs.length, 0) : null, unpaired: cp.flatMap((c) => c.unpaired),
  };
}

const reading = (gap, floor) => (Math.abs(gap) < floor ? `inside the ${floor}-point rule: not a result` : `${gap > 0 ? 'above' : 'below'} the ${floor}-point rule`);

/** The row `| label | plain | konductor | gap | noise | reading |` for a points measure, or null when a side is missing. */
function pointsRow(label, p, d) {
  if (!p || p.base === null || p.head === null) return null;
  const gap = p.head - p.base;
  const noise = d.noise ? `${f1(d.noise.qualitySpread)} points` : `none (rule: ${d.floor})`;
  return `| ${label} | ${f1(p.base)} | ${f1(p.head)} | ${signed(gap)} | ${noise} | ${reading(gap, d.floor)} |`;
}

/** The quality-pack sentence: the panel's points, the pair record at 5 points, and judge agreement on commonly graded points. */
function studySentence(s) {
  const a = s.agreement;
  const revs = Object.entries(s.byPackRevision ?? {}).filter(([r]) => r !== 'unknown');
  const split = revs.length > 1 ? ` ${revs[0][1]} runs were judged on pack ${revs[0][0]}${revs.slice(1).map(([r, n]) => ` and ${n} on pack ${r}`).join('')}.` : '';
  return `Judged quality by the three-judge panel: ${f1(s.headMean)} against ${f1(s.baseMean)} (${signed(s.gap)}, range ${signed(s.ciLow)} to ${signed(s.ciHigh)}), `
    + `${s.wins} wins, ${s.losses} losses and ${s.ties} ties over ${s.pairs} matched pairs; all three judges gave the same mark on ${((a.all3 / a.points) * 100).toFixed(1)}% of ${comma(a.points)} graded points. `
    + `${s.leftOut.length} runs have no score from three judges and are left out.${split}`;
}

function answerText(d) {
  const h = d.hidden.all;
  const parts = [];
  if (h.base !== null && h.head !== null) parts.push(`Konductor v2.1 passed ${f1(h.head)}% of the hidden tests against ${f1(h.base)}% for plain Claude (${signed(h.head - h.base)} points; the rule says under ${d.floor} points is noise).`);
  if (d.study) parts.push(studySentence(d.study));
  if (d.quality.luna && !d.study) parts.push(`Judged quality by Luna: ${f1(d.quality.luna.head)} against ${f1(d.quality.luna.base)} (${signed(d.quality.luna.head - d.quality.luna.base)}).`);
  if (d.quality.ergo) parts.push(`Judged quality by Ergo: ${f1(d.quality.ergo.head)} against ${f1(d.quality.ergo.base)} (${signed(d.quality.ergo.head - d.quality.ergo.base)}).`);
  if (d.credits) parts.push(`It cost ${(d.credits.head / d.credits.base).toFixed(2)}x the credits per run (${d.credits.head.toFixed(2)} against ${d.credits.base.toFixed(2)}).`);
  if (d.study) parts.push('Three judge families scored it; no person has rated a sample yet, so quality gaps are a hint.');
  else parts.push(d.quality.ergo ? 'Two judge families scored it; the third is not seated, so quality gaps stay a hint.' : 'One judge family (Luna) scored it so far, so quality gaps are a hint.');
  if (d.unpaired.length) parts.push(`${d.unpaired.length} unpaired cell(s) were left out of every number (section 5).`);
  return parts.join(' ');
}

/** Replaces the line that starts with `prefix`; the text is returned unchanged when `row` is null or no such line exists. */
function setRow(text, prefix, row) {
  if (row === null) return text;
  return text.split('\n').map((l) => (l.startsWith(prefix) ? row : l)).join('\n');
}

function typeRows(d) {
  return d.types.filter((t) => t.hidden.base !== null && t.hidden.head !== null && t.credits).map((t) => {
    const q = t.quality.base !== null && t.quality.head !== null ? signed(t.quality.head - t.quality.base) : 'TBD';
    return `| ${t.scope} | ${t.runs} runs | ${signed(t.hidden.head - t.hidden.base)} | ${q} | ${(t.credits.head / t.credits.base).toFixed(2)}x |`;
  });
}

/** `draft` with every slot `d` has data for filled. Running it twice gives the same text. */
function fill(draft, d) {
  let t = draft;
  t = t.replace(/^Status: .*$/m, 'Status: DRAFT, not sent. Numbers filled by bench/ops/workspace/pe-fill.js from the study reports; a slot that still says TBD has no data yet.');
  t = t.replace(/^## 3\. Results.*$/m, '## 3. Results');
  t = t.replace(/(## 1\. Answer\n)[\s\S]*?(\n## 2\.)/, `$1\n${answerText(d)}\n$2`);
  if (d.model) t = t.replace(/^\| Agent \| .*\|$/m, `| Agent | Kiro CLI 3.7.0, model ${d.model} |`);
  if (d.spent !== null) t = t.replace(/Actual: .*?\. \|/, `Actual: ${comma(d.spent)} credits. |`);
  t = setRow(t, '| Hidden-test pass rate, LITE |', pointsRow('Hidden-test pass rate, LITE', d.hidden.lite, d));
  t = setRow(t, '| Hidden-test pass rate, STANDARD |', pointsRow('Hidden-test pass rate, STANDARD', d.hidden.standard, d));
  if (d.study) {
    t = setRow(t, '| Judged quality (Luna) |', pointsRow(`Judged quality, three judges (${d.study.pairs} pairs)`, panelOf(d.study), d));
    t = t.split('\n').filter((l) => !l.startsWith('| Judged quality (Ergo) |')).join('\n');
  } else t = setRow(t, '| Judged quality (Luna) |', pointsRow('Judged quality (Luna)', d.quality.luna, d));
  t = setRow(t, '| Judged quality (Ergo) |', pointsRow('Judged quality (Ergo)', d.quality.ergo, d));
  if (d.credits) t = setRow(t, '| Credits per run |', `| Credits per run | ${d.credits.base.toFixed(2)} | ${d.credits.head.toFixed(2)} | ${(d.credits.head / d.credits.base).toFixed(2)}x | none (rule: ${d.floor}) | credits, lower is cheaper |`);
  const rows = typeRows(d);
  if (rows.length) t = t.replace(/(\| Task type \|[^\n]*\n\|[^\n]*\n)(?:\|[^\n]*\n?)+/, (_, head) => `${head.replace('| Tasks |', '| Runs per arm |')}${rows.join('\n')}\n`);
  if (d.pairs !== null) {
    const list = [...new Set(d.unpaired.map((u) => u.task))].slice(0, 8).join(', ');
    const bullet = `- Run record: ${d.unpaired.length} unpaired cell(s) left out of every table${list ? ` (${list}${new Set(d.unpaired.map((u) => u.task)).size > 8 ? ', and more' : ''})` : ''}; ${d.pairs} complete pair(s) scored${d.spent !== null ? `; ${comma(d.spent)} credits spent` : ''}.`;
    t = t.replace(/^- (?:TBD: cap hit|Run record:).*$/m, bullet);
  }
  return t;
}

const REVIEW_HEAD = '## 3a. Review (maker-checker) cost';

/** The review-cost section: per arm, recorded credits per run and the review part as a range (time, tool-call and text shares). */
function reviewSection(cost) {
  const rows = Object.entries(cost.overall.arms).map(([arm, groups]) => {
    const c = Object.values(groups)[0];
    const est = [c.byTime, c.byCalls, c.byText];
    const [lo, hi] = [Math.min(...est), Math.max(...est)];
    const pc = (v) => (c.credits > 0 ? `${((v / c.credits) * 100).toFixed(1)}%` : 'n/a');
    return `| ${arm} | ${c.runs} | ${f1(c.credits / c.runs)} | ${f1(lo / c.runs)} to ${f1(hi / c.runs)} | ${pc(lo)} to ${pc(hi)} | ${f1(c.reviewRoundsPerRun)} | ${c.runsWithReview} of ${c.runs} |`;
  });
  return [REVIEW_HEAD, '',
    'Review is any subagent call the orchestration rules class as a review. No run records credits or tokens per subagent, so the review credits are a range: the run credits times the review share of turn time, of tool calls and of output text. Tokens are not recorded at all. Credits are the single spend per turn from the stream (real cost); runs recorded before D-432 stored twice that. Full tables: review-cost-clean-study report.', '',
    '| Arm | Runs | Credits per run | Review credits per run | Review share of credits | Review rounds per run | Runs with a review |', '|---|---|---|---|---|---|---|', ...rows, ''].join('\n');
}

/** `draft` with the review-cost section written (before section 4 the first time, in place after). Running it twice gives the same text. */
function fillReviewCost(draft, cost) {
  const section = reviewSection(cost);
  if (draft.includes(REVIEW_HEAD)) return draft.replace(new RegExp(`${REVIEW_HEAD.replace(/[()]/g, '\\$&')}[\\s\\S]*?(?=^## )`, 'm'), `${section}\n`);
  return draft.replace(/^## 4\./m, `${section}\n## 4.`);
}

/** The quality-pack summary of the study folder `root` (report/quality-runs.js), task types from the bench task files; null without a root. */
function studyOf(root) {
  if (!root) return null;
  const { readStudy, summarizeStudy } = require('../../report/quality-runs.js');
  const { loadTasks, suiteExtraDirs, BENCH_DIR } = require('../../runner/lib/tasks.js');
  const tasks = loadTasks(BENCH_DIR, { extraDirs: suiteExtraDirs('pack') }); // the konductor scenario tasks (t1..t13, probe) live in the pack suite
  return summarizeStudy(readStudy(root), { classOf: (id) => tasks.get(id)?.class ?? 'unknown' });
}

function main(argv) {
  const opt = (k) => { const i = argv.indexOf(`--${k}`); return i < 0 ? null : argv[i + 1]; };
  const draft = opt('draft');
  const read = (f) => (f ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
  const reviewOnly = Boolean(opt('review-cost')) && !opt('lite') && !opt('standard');
  if (!draft || (!opt('lite') && !opt('standard') && !reviewOnly)) { console.error('usage: node pe-fill.js --draft FILE --lite report.json --standard report.json [--ergo report.json] [--review-cost review-cost.json] [--out FILE] [--print]'); return 64; }
  const text = fs.readFileSync(draft, 'utf8');
  const filled = reviewOnly ? text : fill(text, collect({ lite: read(opt('lite')), standard: read(opt('standard')), ergo: read(opt('ergo')), study: studyOf(opt('study')), judgeIds: { luna: opt('luna-id') ?? 'gpt-5.6-luna', ergo: opt('ergo-id') ?? 'amazon-ergo' } }));
  const out = opt('review-cost') ? fillReviewCost(filled, read(opt('review-cost'))) : filled;
  if (argv.includes('--print')) { process.stdout.write(out); return 0; }
  fs.writeFileSync(opt('out') ?? draft, out);
  console.log(`filled ${opt('out') ?? draft}: ${(out.match(/TBD/g) ?? []).length} TBD left`);
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { collect, fill, fillReviewCost, studyOf };
