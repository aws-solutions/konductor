// SPDX-License-Identifier: Apache-2.0
'use strict';

// Review (maker-checker) cost of a study: how much of each arm's credits, time, tool calls and text went to review spawns.
// Read-only over finished run directories (result.json, stream.jsonl, session/<sid>/sub-executions), no model call.
//
// What the runs record: credits per turn (the whole turn, children included), turn time, tool calls, one transcript per spawn.
// What they do not record: credits or tokens per spawn. A review spawn is a subagent call that the orch-metrics rules class as
// 'review' (kindOf: a TASK line starting with a review verb, else review words in the brief). The review credits are therefore an
// estimate: the run's credits times the review share of turn time, of tool calls, or of output text. The three bracket the answer.

const fs = require('node:fs');
const path = require('node:path');
const { parseStream, aggregateStream, toolNameOf, SUBAGENT_TOOL } = require('../runner/lib/stream.js');
const { spawnTree, kindOf, reviewFlow, loadMetricsSpec } = require('../runner/lib/orch-metrics.js');
const { splitOf } = require('./delegation.js');

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const num = (v) => (fin(v) ? v : 0);
const REVIEW_SKILL = /review|verification|critique|audit/i;
const TEXT_UPDATES = new Set(['agent_message_chunk', 'agent_thought_chunk']);

/** Per-source counts of one stream: the turn's own spend and requests, and calls and text split by review child versus the rest. */
function streamCounts(events, reviewIds) {
  // The spend is the parser's own count (a turn once; D-432), not a second copy of that rule.
  const out = { streamCredits: aggregateStream(events).credits, requests: 0, reviewCalls: 0, allCalls: 0, reviewChars: 0, allChars: 0 };
  const turns = new Set();
  for (const ev of events) {
    const u = ev.data?.update;
    if (ev.type !== 'sessionUpdate' || !u) continue;
    const k = u._meta?.kiro;
    if (k?.kind === 'turn_completion') {
      const key = k.executionId ?? k.turnId;
      if (key && turns.has(key)) continue;
      if (key) turns.add(key);
      out.requests += Array.isArray(k.requestIds) ? k.requestIds.length : 0;
      continue;
    }
    const review = Boolean(k?.agentSubtaskId) && reviewIds.has(k.agentSubtaskId);
    if (u.sessionUpdate === 'tool_call' && toolNameOf(u) !== SUBAGENT_TOOL) {
      out.allCalls++;
      if (review) out.reviewCalls++;
    } else if (TEXT_UPDATES.has(u.sessionUpdate)) {
      const n = (u.content?.text ?? '').length;
      out.allChars += n;
      if (review) out.reviewChars += n;
    }
  }
  return out;
}

/**
 * One run's row. info: { class, batch, step } labels carried into the row. A run with no stream gets zero counts, so its
 * credits still count in the totals and its review share is zero.
 */
function runRow(e, info = {}, spec = loadMetricsSpec()) {
  const file = path.join(e.dir, 'stream.jsonl');
  const events = fs.existsSync(file) ? parseStream(fs.readFileSync(file, 'utf8')).events : [];
  const tree = spawnTree(events);
  const reviewIds = new Set(tree.calls.filter((c) => c.subtaskId && kindOf(c, spec) === 'review').map((c) => c.subtaskId));
  const flow = reviewFlow(events, spec, tree);
  const split = splitOf(e, spec);
  const r = e.result;
  const counts = streamCounts(events, reviewIds);
  // What the file recorded: the loader (lib/credit-fix.js) keeps a corrected result's old figure in creditsCorrected.from.
  const recordedCredits = num(r.creditsCorrected?.from ?? r.creditsCharged ?? r.credits);
  return {
    ...info, arm: e.armId, task: e.taskId, rep: e.replicate,
    // The stream's turn_completion spend counts each turn once; studies recorded before D-432 added the metadata event on top.
    credits: counts.streamCredits > 0 ? counts.streamCredits : recordedCredits, recordedCredits, tokens: r.tokens != null,
    turnMs: num(r.turnDurationMs), reviewMs: split.reviewerSubMs, subMs: split.subMs, subs: split.subs,
    spawns: tree.spawns, reviewSpawns: flow.reviewerSpawns, makerSpawns: flow.makerSpawns, reviewRounds: flow.reviewRounds, fixSpawns: flow.fixSpawns,
    reviewSkillLoads: sum((r.skillsLoaded || []).filter((s) => REVIEW_SKILL.test(s.name)).map((s) => num(s.count) || 1)),
    ...counts,
  };
}

const ratio = (a, b) => (b > 0 ? a / b : 0);

/**
 * Rows grouped by `keyOf(row)` per arm: { arms: { arm: { group: cell } } }. A cell sums credits and the review estimates
 * (byTime, byCalls, byText: each run's credits times its review share of that measure) and averages the loop counts per run.
 */
function summarize(rows, keyOf) {
  const arms = {};
  for (const r of rows) {
    const g = ((arms[r.arm] ??= {})[keyOf(r)] ??= []);
    g.push(r);
  }
  const cell = (rs) => ({
    runs: rs.length, credits: sum(rs.map((r) => r.credits)), streamCredits: sum(rs.map((r) => r.streamCredits)),
    byTime: sum(rs.map((r) => r.credits * ratio(r.reviewMs, r.turnMs))),
    byCalls: sum(rs.map((r) => r.credits * ratio(r.reviewCalls, r.allCalls))),
    byText: sum(rs.map((r) => r.credits * ratio(r.reviewChars, r.allChars))),
    turnMs: sum(rs.map((r) => r.turnMs)), reviewMs: sum(rs.map((r) => r.reviewMs)),
    requests: sum(rs.map((r) => r.requests)), allCalls: sum(rs.map((r) => r.allCalls)), reviewCalls: sum(rs.map((r) => r.reviewCalls)),
    spawns: sum(rs.map((r) => r.spawns)), reviewSpawns: sum(rs.map((r) => r.reviewSpawns)),
    runsWithReview: rs.filter((r) => r.reviewSpawns > 0).length, reviewRoundsPerRun: ratio(sum(rs.map((r) => r.reviewRounds)), rs.length),
    fixSpawnsPerRun: ratio(sum(rs.map((r) => r.fixSpawns)), rs.length), reviewSkillLoads: sum(rs.map((r) => r.reviewSkillLoads)),
    tokenRuns: rs.filter((r) => r.tokens).length,
  });
  return { arms: Object.fromEntries(Object.entries(arms).map(([a, gs]) => [a, Object.fromEntries(Object.entries(gs).map(([k, rs]) => [k, cell(rs)]))])) };
}

const f1 = (v) => v.toFixed(1);
const pct = (a, b) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : 'n/a');

function table(title, t, labelHead) {
  const head = `| Arm | ${labelHead} | Runs | Credits | Review credits, by time | by tool calls | by text | Review share (time / calls / text) | Turns (model requests) per run | Tool calls per run | Review spawns per run | Runs with a review | Review rounds per run | Fix spawns per run |`;
  const lines = [`### ${title}`, '', head, `|${'---|'.repeat(14)}`];
  for (const [arm, groups] of Object.entries(t.arms)) {
    for (const [g, c] of Object.entries(groups)) {
      lines.push(`| ${arm} | ${g} | ${c.runs} | ${f1(c.credits)} | ${f1(c.byTime)} | ${f1(c.byCalls)} | ${f1(c.byText)} | ${pct(c.byTime, c.credits)} / ${pct(c.byCalls, c.credits)} / ${pct(c.byText, c.credits)} | ${f1(c.requests / c.runs)} | ${f1(c.allCalls / c.runs)} | ${f1(c.reviewSpawns / c.runs)} | ${c.runsWithReview} | ${f1(c.reviewRoundsPerRun)} | ${f1(c.fixSpawnsPerRun)} |`);
    }
  }
  return lines.join('\n');
}

/** The report text. sections: [{ title, label, table }] built with summarize; `overall` leads. */
function markdown({ overall, byClass, byBatch = null, rows }) {
  const doubled = rows.filter((r) => r.streamCredits > 0 && Math.abs(r.recordedCredits / r.streamCredits - 2) < 0.01).length;
  const withStream = rows.filter((r) => r.streamCredits > 0).length;
  return [
    '# Review (maker-checker) cost',
    '',
    'Review means a subagent call that the orchestration rules (bench/profiles/orch-metrics.json) class as a review: a task line that starts with a review verb (review, re-review, verify, audit, critique, evaluate), or a brief that names review, verification, adversarial or a checker. A fix spawn is not a review. Vanilla has no spawns, so its review share is zero by this rule; its own self-checks are not separable.',
    '',
    'Credits are metered once per turn, for the root and all its children together. No file records credits or tokens per spawn. "Review credits" is therefore the run credits times the review share of turn time, of tool calls, or of output text. The three are a range, not a measurement.',
    '',
    table('All runs', overall, 'Scope'),
    '',
    table('By task class', byClass, 'Class'),
    ...(byBatch ? ['', table('By batch', byBatch, 'Batch')] : []),
    '',
    '## Not recorded',
    '',
    '- Credits per spawn, and so the exact review credits.',
    '- Input and output tokens: result.json "tokens" is null in every run; the stream has no token counts, only credits and a context percentage.',
    '- Turns in the chat sense: each run is one prompt. Turns here are model requests (turn_completion requestIds), counted for the whole turn, children included; the review part of them is not separable.',
    '- Self-review by the root agent (the root running a checker skill or its own tests). Only the loads of review skills are counted.',
    `- The recorded credits of ${doubled} of ${withStream} runs with a stream count each turn twice (2 x the stream's turn_completion spend; D-432). The tables use the stream's single spend, so the figures are real cost; shares are the same either way.`,
    '',
  ].join('\n');
}

/** Run directories (those holding summary.json) under root, found without entering a run directory. */
function runDirsUnder(root, depth = 0) {
  if (fs.existsSync(path.join(root, 'summary.json'))) return [root];
  if (depth > 6) return [];
  const subs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name)).sort();
  return subs.flatMap((d) => runDirsUnder(d, depth + 1));
}

/** Rows of every run under root. Labels: step and batch from the first two path parts below root (a leading "rerun" is skipped). */
function studyRows(root, { loadRun, classOf }) {
  const spec = loadMetricsSpec();
  const rows = [];
  for (const dir of runDirsUnder(root)) {
    const [a, b, c] = path.relative(root, dir).split(path.sep);
    const [step, batch] = a === 'rerun' ? [b, c] : [a, b];
    for (const e of loadRun(dir).runs) {
      if (e.result.status === 'budget_skipped') continue;
      rows.push(runRow(e, { step, batch, class: classOf(e.taskId) }, spec));
    }
  }
  return rows;
}

/** node report/reviewcost.js --root STUDY_DIR [--suite pack] [--out FILE.md] [--json FILE.json]. Read-only over STUDY_DIR. */
function main(argv) {
  const opt = (k) => { const i = argv.indexOf(`--${k}`); return i < 0 ? null : argv[i + 1]; };
  if (!opt('root')) { console.error('usage: node reviewcost.js --root STUDY_DIR [--suite pack] [--out FILE.md] [--json FILE.json]'); return 64; }
  const { loadRun } = require('./load.js');
  const t = require('../runner/lib/tasks.js');
  const tasks = t.loadTasks(t.BENCH_DIR, { extraDirs: t.suiteExtraDirs(opt('suite') ?? 'pack', t.BENCH_DIR) });
  const rows = studyRows(path.resolve(opt('root')), { loadRun, classOf: (id) => tasks.get(id)?.class ?? 'unknown' });
  const cost = { overall: summarize(rows, () => 'all'), byClass: summarize(rows, (r) => r.class), byBatch: summarize(rows, (r) => `${r.step}/${r.batch}`) };
  const md = markdown({ ...cost, rows });
  if (opt('json')) fs.writeFileSync(opt('json'), JSON.stringify(cost, null, 1));
  if (opt('out')) fs.writeFileSync(opt('out'), md); else process.stdout.write(md);
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { runRow, summarize, markdown, streamCounts, studyRows, runDirsUnder };
