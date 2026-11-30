#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Reads one finished L1 probe run (run-v4-followups.sh l1probe) and says whether a k-* reviewer subagent ran on the requested
// non-Claude model and returned a usable review. Free; reads files only.
//   node l1probe.js RUN_DIR --agent k-developer --model gpt-5.6-luna [--json]
// RUN_DIR is the `--out` of the one bench run: RUN_DIR/<arm>/<task>/<rep>/ holds result.json and session/<id>/messages.jsonl with
// sub-executions/<subSessionId>.jsonl. The model a subagent ran on is read from `reasoningModelId` on its assistant messages
// (`qdev::<model>`); a subagent that writes none leaves the verdict INCONCLUSIVE, never YES. Exit 0 YES, 1 anything else, 64 usage.

const fs = require('node:fs');
const path = require('node:path');

const USAGE = 'usage: l1probe.js RUN_DIR --agent AGENT --model MODEL [--json]';
const SEVERITY = /\b(CRITICAL|IMPORTANT|SUGGESTION)\b/g;
const VERDICT_LINE = /^\W*(?:verdict:?\s*)?(PASS|FAIL)\b/im;
// The two planted defects of the probe fixture (docs/spec.md rules 3 and 4).
const PLANTED = { trailingHyphen: /hyphen/i, lengthLimit: /\b20\b|length|truncat|too long/i };

const readLines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const firstDir = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)).sort()[0] ?? null;

/** The directory of the run's result.json (RUN_DIR/<arm>/<task>/<rep>), or null. */
function findResultDir(runDir) {
  for (const arm of fs.existsSync(runDir) ? fs.readdirSync(runDir) : []) {
    const armDir = path.join(runDir, arm);
    if (!fs.statSync(armDir).isDirectory()) continue;
    const task = firstDir(armDir);
    const rep = task && firstDir(task);
    if (rep && fs.existsSync(path.join(rep, 'result.json'))) return rep;
  }
  return null;
}

/** Shape of a review text: the PASS or FAIL line, severity-labelled findings, and the planted defects it names. */
function reviewShape(text) {
  const labels = (text.match(SEVERITY) ?? []).length;
  const verdict = text.match(VERDICT_LINE);
  const modelLine = text.match(/^\W*Reviewer model:\s*(.+)$/im);
  return {
    verdictLine: verdict ? verdict[1].toUpperCase() : null,
    severityLabels: labels,
    namesTrailingHyphen: PLANTED.trailingHyphen.test(text),
    namesLengthLimit: PLANTED.lengthLimit.test(text),
    selfReportedModel: modelLine ? modelLine[1].trim() : null,
  };
}

const strip = (id) => String(id).replace(/^[^:]*::/, '');

/** One reviewer subagent's facts from a result directory: spawn, models seen, credits, review text and shape. */
function analyzeDir(dir, { agent, model }) {
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  const sessions = fs.existsSync(path.join(dir, 'session')) ? fs.readdirSync(path.join(dir, 'session')) : [];
  const out = { requested: { agent, model }, recorded: result.armAgentModels ?? null, spawned: 0, reviewer: null, delegatedCredits: null, mainCredits: null };
  for (const sid of sessions) {
    const sdir = path.join(dir, 'session', sid);
    const messages = fs.existsSync(path.join(sdir, 'messages.jsonl')) ? readLines(path.join(sdir, 'messages.jsonl')).map((e) => e.payload ?? {}) : [];
    const start = messages.find((p) => p.type === 'sub_agent_start' && p.subAgentName === agent);
    out.spawned += messages.filter((p) => p.type === 'sub_agent_start' && p.subAgentName === agent).length;
    const split = messages.filter((p) => p.type === 'session_metadata' && p.key === 'creditSplit').at(-1)?.value;
    if (split) { out.delegatedCredits = split.delegated; out.mainCredits = split.main; }
    if (!start || out.reviewer) continue;
    const complete = messages.find((p) => p.type === 'sub_agent_complete' && p.subSessionId === start.subSessionId);
    const file = path.join(sdir, 'sub-executions', `${start.subSessionId}.jsonl`);
    const models = new Set();
    if (fs.existsSync(file)) for (const e of readLines(file)) if (e.payload?.reasoningModelId) models.add(strip(e.payload.reasoningModelId));
    const response = String(complete?.response ?? '');
    out.reviewer = { subSessionId: start.subSessionId, status: complete?.status ?? null, modelsSeen: [...models].sort(), response, shape: reviewShape(response) };
  }
  return out;
}

/** The verdict for an analysis: YES, NO (with the reason), PARTIAL or INCONCLUSIVE. */
function verdictOf(a) {
  const r = a.reviewer;
  if (!a.spawned || !r) return { answer: 'NO', why: `no ${a.requested.agent} subagent was spawned, so nothing was tested` };
  if (!r.response.trim()) return { answer: 'NO', why: `the reviewer returned no text (status ${r.status ?? 'none'})` };
  const ranRequested = r.modelsSeen.includes(a.requested.model);
  const ranOther = r.modelsSeen.filter((m) => m !== a.requested.model);
  if (!r.modelsSeen.length) {
    const said = r.shape.selfReportedModel ? `its own model line says "${r.shape.selfReportedModel}" (a model's word about itself is weak evidence)` : 'it wrote no model line';
    return { answer: 'INCONCLUSIVE', why: `the stream records no model for the reviewer (no reasoningModelId); ${said}; compare the delegated credits with a Claude reviewer by hand` };
  }
  if (!ranRequested) return { answer: 'NO', why: `the reviewer ran on ${ranOther.join(', ')}, not ${a.requested.model}: the model opt-out did not reach the subagent` };
  const s = r.shape;
  if (!s.verdictLine || !s.severityLabels) return { answer: 'PARTIAL', why: `ran on ${a.requested.model} but the review has no ${s.verdictLine ? 'severity-labelled finding' : 'PASS or FAIL line'}` };
  if (!s.namesTrailingHyphen && !s.namesLengthLimit) return { answer: 'PARTIAL', why: `ran on ${a.requested.model} with a PASS or FAIL line and labelled findings, but it names neither planted defect` };
  return { answer: 'YES', why: `ran on ${a.requested.model}, with a ${s.verdictLine} line, ${s.severityLabels} severity label(s), and it names ${[s.namesTrailingHyphen && 'the trailing hyphen', s.namesLengthLimit && 'the length limit'].filter(Boolean).join(' and ')}` };
}

function main(argv) {
  const opt = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opt.json = true;
    else if ((a === '--agent' || a === '--model') && argv[i + 1]) opt[a.slice(2)] = argv[++i];
    else if (a.startsWith('--')) { console.error(USAGE); return 64; } else opt._.push(a);
  }
  if (opt._.length !== 1 || !opt.agent || !opt.model) { console.error(USAGE); return 64; }
  const dir = findResultDir(opt._[0]);
  if (!dir) { console.error(`no finished run under ${opt._[0]}`); return 1; }
  const analysis = analyzeDir(dir, opt);
  const verdict = verdictOf(analysis);
  const report = { runDir: dir, ...analysis, verdict };
  if (opt.json) console.log(JSON.stringify(report, null, 2));
  else {
    const r = analysis.reviewer;
    console.log(`L1 probe: ${verdict.answer}: ${verdict.why}`);
    console.log(`  reviewer spawns of ${opt.agent}: ${analysis.spawned}; models seen on its messages: ${r ? r.modelsSeen.join(', ') || 'none recorded' : 'n/a'}; requested ${opt.model}`);
    console.log(`  credits: main ${analysis.mainCredits ?? 'n/a'}, delegated ${analysis.delegatedCredits ?? 'n/a'}; run-config record: ${JSON.stringify(analysis.recorded)}`);
    if (r) console.log(`  review shape: ${JSON.stringify(r.shape)}`);
  }
  return verdict.answer === 'YES' ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { findResultDir, reviewShape, analyzeDir, verdictOf, main };
