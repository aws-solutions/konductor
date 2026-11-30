#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The explain probe of reports/judge-disagreement-2026-11-30.md: each judge of the quality-pack panel answers a few disputed
// items again, on the exact bundle it saw in the blind rejudge (its cached pack prompt), and gives a short reason per
// verdict. The run folders are only read; replies, a ledger and a table go to OUT.
//   node explain.js plan ROOT [ITEMS]                 free: the calls, the USD estimate from the runs' own ledgers; no write
//   node explain.js run ROOT OUT CAP RESERVE [ITEMS]  PAID (USD): stops before any call once spent + RESERVE passes CAP
// ROOT is the blind runs root; ITEMS defaults to items-2026-11-30.json beside this file. The run step uses the opencode
// backend with EXPLAIN_PROFILE (default "default"), or EXPLAIN_JUDGE_CMD, a command that gets the model as its last argument
// and the prompt on stdin (tests).

const fs = require('node:fs');
const path = require('node:path');
const { criteriaBlock, evidenceFound } = require('../../judge/pack/ask.js');
const { loadPackRevision } = require('../../judge/pack/load.js');
const { parseJsonReply } = require('../../judge/validate.js');
const { judgeOnce } = require('../../judge/run.js');
const { maxPromptBytes } = require('../../judge/config.js');
const { makeQuoteMatcher } = require('../../judge/quote.js');
const { openLedger, readLedger } = require('../../runner/lib/credit-ledger.js');

const ITEMS_FILE = path.join(__dirname, 'items-2026-11-30.json');
const PANEL = ['deepseek-3.2', 'gpt-5.6-luna', 'qwen3-coder-next'];
const PACK_HEAD = 'You are rating one AI agent output on quality dimensions';
const REPLY_HEAD = '\n\nReply with only a JSON object';
const VERDICTS = new Set(['pass', 'partial', 'fail']);
const round4 = (x) => Math.round(x * 10000) / 10000;

/** The pack revision the items' stored records were made against (kept in criteria/revisions), so the anchors match the cached prompts. */
function packOfItems(root, items) {
  const revs = new Set(items.map((it) => JSON.parse(fs.readFileSync(path.join(root, it.run, 'judgments-quality.json'), 'utf8')).pack.revision));
  if (revs.size !== 1) throw new Error(`the items were judged against ${revs.size} pack revisions (${[...revs].join(', ')}); want 1`);
  return loadPackRevision('quality', [...revs][0]);
}

const readItems = (file = ITEMS_FILE) => JSON.parse(fs.readFileSync(file, 'utf8')).items;

/** The stored blind-rejudge record of `judge` in `runDir`, or null. */
function storedRecord(runDir, judge) {
  const file = path.join(runDir, 'judgments-quality.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')).records.find((r) => r.judge === judge) ?? null;
}

/**
 * The cached pack prompt that produced the stored record of `judge` in `runDir`: the cache entry of that model whose reply
 * gives the same raw verdict and evidence for every judged criterion. Throws when there is no record or no such entry.
 */
function packPromptOf(runDir, judge) {
  const rec = storedRecord(runDir, judge);
  if (!rec) throw new Error(`${runDir}: no stored record for ${judge}`);
  const judged = rec.criteria.filter((c) => c.status === 'judged');
  const dir = path.join(runDir, 'judge', 'cache');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (o.model !== judge || !String(o.prompt).startsWith(PACK_HEAD)) continue;
    const reply = parseJsonReply(o.response);
    if (!reply.ok || !Array.isArray(reply.value.criteria)) continue;
    const got = new Map(reply.value.criteria.map((c) => [c.id, c]));
    if (judged.every((c) => got.get(c.id)?.verdict === c.verdictRaw && got.get(c.id)?.evidence === c.evidence)) return o.prompt;
  }
  throw new Error(`${runDir}: no cached pack prompt of ${judge} matches its stored record`);
}

/**
 * The pack prompt `prompt` cut to `criteria` (pack criterion objects) with a reply that adds a reason. Everything else,
 * the bundle included, is kept byte for byte. Throws when a criterion's text is not the one the judge saw.
 */
function explainPrompt(prompt, criteria) {
  const [head, rest] = prompt.split('\nCRITERIA:\n');
  const cut = rest.indexOf('\n\nCHANGES MADE BY THE AGENT');
  const seen = rest.slice(0, cut);
  for (const c of criteria) if (!seen.includes(criteriaBlock([c]))) throw new Error(`${c.id}: anchors differ from the prompt the judge saw`);
  const body = rest.slice(cut, rest.lastIndexOf(REPLY_HEAD));
  const ids = criteria.map((c) => c.id).join(', ');
  return `${head}\nCRITERIA:\n${criteriaBlock(criteria)}${body}

Reply with only a JSON object, no prose and no code fence:
{"criteria":[{"id":"<criterion id>","verdict":"pass|partial|fail","evidence":"<quote>","reason":"<why>"}]}
reason: under 60 words. Say what you counted or checked in the output, which anchor that meets, and why not the level above it.
Give exactly one entry for each criterion id: ${ids}.`;
}

/** `{ ok, criteria }` when the reply has each id in `ids` once with a known verdict, an evidence string and a reason. */
function checkReply(value, ids) {
  const list = Array.isArray(value?.criteria) ? value.criteria : [];
  for (const id of ids) {
    const mine = list.filter((c) => c?.id === id);
    if (mine.length !== 1) return { ok: false, error: `criterion ${id}: ${mine.length} entries, want 1` };
    const c = mine[0];
    if (!VERDICTS.has(c.verdict)) return { ok: false, error: `criterion ${id}: verdict "${c.verdict}"` };
    if (typeof c.evidence !== 'string') return { ok: false, error: `criterion ${id}: no evidence string` };
    if (typeof c.reason !== 'string' || !c.reason.trim()) return { ok: false, error: `criterion ${id}: no reason` };
  }
  return { ok: true, criteria: ids.map((id) => list.find((c) => c.id === id)) };
}

/** One call per run and judge, runs in item order: `{ run, judge, criteria: [ids] }`. */
function planCalls(root, items, judges = PANEL) {
  const byRun = new Map();
  for (const it of items) byRun.set(it.run, [...(byRun.get(it.run) ?? []), it.criterion]);
  return [...byRun].flatMap(([run, criteria]) => judges.map((judge) => ({ run, judge, criteria })));
}

/** USD of the live calls of `judge` in the run's own quality-pack ledger. */
function pastCalls(root, run, judge) {
  const file = path.join(root, run, 'judge', 'quality-pack', 'credit-ledger.jsonl');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const usd = lines.filter((e) => e.kind === 'judge' && e.judge === judge && !e.cached && Number.isFinite(e.usd)).map((e) => e.usd);
  if (!usd.length) throw new Error(`${run}: no live ${judge} call in its ledger to estimate from`);
  return usd;
}

/** The estimate of `calls`: the sum of each run and judge's mean past call, and a worst case of 1.5 times its dearest. */
function estimate(root, calls) {
  let mean = 0;
  let worst = 0;
  let dearest = 0;
  for (const c of calls) {
    const usd = pastCalls(root, c.run, c.judge);
    mean += usd.reduce((a, b) => a + b, 0) / usd.length;
    worst += 1.5 * Math.max(...usd);
    dearest = Math.max(dearest, ...usd);
  }
  return { calls: calls.length, mean: round4(mean), worst: round4(worst), dearest: round4(dearest) };
}

const keyOf = (c) => `${c.run}|${c.judge}`;
const readReplies = (out) => {
  const file = path.join(out, 'replies.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 300);

/** The table of every reply in OUT: stored verdict against the new one, with the new quote check and the reason. */
function writeTable(out) {
  const rows = readReplies(out).flatMap((r) => r.criteria.map((c) => `| ${r.run} | ${c.id} | ${r.judge} | ${c.stored.verdict} | ${c.verdict}${c.evidenceFound ? '' : ' (quote not found)'} | ${cell(c.reason)} |`));
  const text = ['| run | criterion | judge | stored | new | reason |', '|---|---|---|---|---|---|', ...rows].join('\n');
  fs.writeFileSync(path.join(out, 'explain.md'), `${text}\n`);
}

/**
 * The paid pass. Each call skips when OUT already holds its reply; before every model call (a retry included) spent USD
 * (the OUT ledger) plus `reserve` must stay within `cap`, else the pass stops. Returns `{ done, stopped, spent }`.
 */
async function run({ root, items, judges = PANEL, out, cap, reserve, caller, log = console.log }) {
  const thePack = packOfItems(root, items);
  const crit = new Map(thePack.criteria.map((c) => [c.id, c]));
  fs.mkdirSync(out, { recursive: true });
  const ledger = openLedger({ dir: out, budgetUnit: 'usd' });
  let spent = readLedger(out).totals.usd ?? 0;
  const have = new Set(readReplies(out).map(keyOf));
  let done = 0;
  let stopped = null;
  for (const c of planCalls(root, items, judges)) {
    if (have.has(keyOf(c))) continue;
    const runDir = path.join(root, c.run);
    const prompt = explainPrompt(packPromptOf(runDir, c.judge), c.criteria.map((id) => crit.get(id)));
    const guarded = async (args) => {
      if (spent + reserve > cap) { stopped = `cap: USD ${round4(spent)} spent of ${cap}, and one more call may cost up to ${reserve}`; return { text: '', error: stopped }; }
      const r = await caller(args);
      spent += r.usd ?? 0;
      ledger.record({ kind: 'judge', unit: 'usd', judge: c.judge, mode: 'explain', run: c.run, credits: 0, usd: r.usd ?? null, cached: false, ok: !r.error });
      return r;
    };
    const res = await judgeOnce({ caller: guarded, model: c.judge, prompt, check: (v) => checkReply(v, c.criteria), maxPromptBytes: maxPromptBytes('opencode') });
    if (stopped) break;
    if (res.error) { log(`explain ${c.run} ${c.judge}: ERROR ${res.error}`); continue; }
    const bundle = (prompt.match(/\n<<<OUTPUT-([0-9a-f]{10})\n([\s\S]*)\nOUTPUT-\1>>>/) ?? [])[2] ?? '';
    const found = makeQuoteMatcher(bundle, { lenient: false });
    const rec = storedRecord(runDir, c.judge);
    const criteria = res.value.criteria.map((x) => {
      const s = rec.criteria.find((y) => y.id === x.id);
      return { id: x.id, verdict: x.verdict, evidence: x.evidence, reason: x.reason, evidenceFound: evidenceFound(crit.get(x.id), x.evidence, found), stored: { verdict: s.verdict, raw: s.verdictRaw, evidence: s.evidence } };
    });
    fs.appendFileSync(path.join(out, 'replies.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), run: c.run, judge: c.judge, criteria })}\n`);
    done++;
    log(`explain ${c.run} ${c.judge}: ok; USD ${round4(spent)} of ${cap}`);
  }
  writeTable(out);
  return { done, stopped, spent: round4(spent) };
}

function plan(root, items) {
  const thePack = packOfItems(root, items);
  const crit = new Map(thePack.criteria.map((c) => [c.id, c]));
  const calls = planCalls(root, items);
  // Build every prompt now, so a missing cache entry or a changed anchor shows in the free step.
  for (const c of calls) explainPrompt(packPromptOf(path.join(root, c.run), c.judge), c.criteria.map((id) => crit.get(id)));
  return { calls, estimate: estimate(root, calls), pack: thePack.revision };
}

function callerFromEnv() {
  if (process.env.EXPLAIN_JUDGE_CMD) return require('../../judge/model.js').makeCmdCaller(process.env.EXPLAIN_JUDGE_CMD, { timeoutMs: 600000 });
  const { checkBackend, makeBackendCaller } = require('../../judge/backends.js');
  const { part } = checkBackend({ backend: 'opencode', budgetUsd: 1 });
  return makeBackendCaller(part, { timeoutMs: 600000, log: console.log, flags: { 'aws-export-profile': process.env.EXPLAIN_PROFILE || 'default' } });
}

async function main([cmd, root, ...rest]) {
  if (cmd === 'plan') {
    const p = plan(root, readItems(rest[0]));
    for (const c of p.calls) console.log(`call ${c.run} ${c.judge}: ${c.criteria.join(', ')}`);
    console.log(`explain probe: ${p.calls.length} calls, pack ${p.pack}, estimate USD ${p.estimate.mean}, worst USD ${p.estimate.worst}, dearest past call USD ${p.estimate.dearest}`);
    return 0;
  }
  if (cmd === 'run') {
    const [out, cap, reserve, items] = rest;
    const r = await run({ root, items: readItems(items), out, cap: Number(cap), reserve: Number(reserve), caller: callerFromEnv() });
    console.log(`explain probe: ${r.done} call(s) done, USD ${r.spent} of ${cap}${r.stopped ? `; stopped: ${r.stopped}` : ''}; table ${path.join(out, 'explain.md')}`);
    return r.stopped ? 3 : 0;
  }
  console.error('usage: explain.js plan ROOT [ITEMS] | run ROOT OUT CAP RESERVE [ITEMS]');
  return 2;
}

if (require.main === module) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`explain probe: ${e.message}`); process.exit(1); });

module.exports = { ITEMS_FILE, PANEL, readItems, storedRecord, packPromptOf, explainPrompt, checkReply, planCalls, estimate, run, plan };
