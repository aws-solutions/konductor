#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free replay of reports/fable-skill-loading-root-cause-2026-11-30.md section 5: do konductor's always-loaded rules reach the
// skill loads the recorded v4 code runs missed? No model call; reads the run folders and git only.
//   node skill-routing-replay.js [--repo R] [--runs ROOT] [--json]
// For each hard code run (t1, t8 and t9 of prompt-fix v4 batch A, and the smoke8 t1 run) it reads the facts from the run folder:
// the files changed against the task fixture, whether one is code or a test, the spawns and their briefs, and the `get_skill`
// loads. A needed unit is `code-review` or `verification` in a run that wrote code; a missed unit is one the run did not load. A
// rule reaches a missed unit when one sentence of the always-loaded text (the agent prompt, k-direct-work.md, k-core-rules.md and
// k-orchestrator-shared.md) names it in backticks and the trigger phrase nearest to that name is one the run met. Only triggers
// the run records count (a code or test write, a file change before the final reply, a spawn); "before reporting done" is not
// one, since no checkpoint in the prompt runs it. The `## Your skills` block the synth step adds is not part of the text: its
// own rule hands the choice back to these rules. Each recorded reviewer brief is also rebuilt from the brief rule of the v4 and
// the v5q text. Exit 1 when the v5q rules miss a unit, 64 on a usage error.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { applyEdits } = require('./build-candidates.js');
const { BASE, EDITS, REPLY_EDITS, V3_EDITS, V4_EDITS, SAGE_EDITS, V5Q_EDITS } = require('./edits.js');

const USAGE = 'usage: skill-routing-replay.js [--repo R] [--runs ROOT] [--json]';
const RUNS = '/var/tmp/konductor-prompt-fix-v4/runs';
const ARM = 'konductor-adaptive';
const HARD = [['A', 't1-bug-date-range'], ['A', 't8-bug-retry-storm'], ['A', 't9-impl-cart-summary'], ['smoke8', 't1-bug-date-range']];
const UNITS = ['code-review', 'verification'];
const SPEC = 'agents/konductor.agent-spec.json';
const ALWAYS = ['context/k-direct-work.md', 'context/k-core-rules.md', 'context/k-orchestrator-shared.md'];
const SKIP_DIRS = new Set(['.git', '.kiro', '.claude', 'node_modules']);
const CODE_FILE = /\.(c|m)?[jt]sx?$/;

// The trigger phrases the replay knows, each with the run fact that meets it (null: no recorded checkpoint meets it).
const TRIGGERS = [
  ['before your first code or test write', 'codeWrite'],
  ['before your first code write', 'codeWrite'],
  ['before a final reply that follows a file change', 'fileChange'],
  ['before your first spawn', 'spawn'],
  ['before reporting done', null],
];

/** All start offsets of `needle` in `hay`, case-insensitive. */
function offsets(hay, needle) {
  const out = [];
  const h = hay.toLowerCase();
  for (let i = h.indexOf(needle); i >= 0; i = h.indexOf(needle, i + 1)) out.push(i);
  return out;
}

/**
 * The sentences of `text` that reach `unit` for a run with `facts` ({ codeWrite, fileChange, spawn }), in text order. Each
 * backticked mention of the unit belongs to the trigger phrase with the smallest gap to it; the sentence counts when that
 * trigger's fact holds.
 */
function coveringSentences(text, unit, facts) {
  const out = [];
  for (const s of text.split(/(?<=[.?!])\s+|\n+/)) {
    const marks = TRIGGERS.flatMap(([phrase, fact]) => offsets(s, phrase).map((at) => ({ at, end: at + phrase.length, fact })));
    for (const at of offsets(s, `\`${unit}\``)) {
      const end = at + unit.length + 2;
      let best = null;
      for (const m of marks) {
        const gap = m.at >= end ? m.at - end : at - m.end;
        if (best === null || gap < best.gap) best = { gap, fact: m.fact };
      }
      if (best && best.fact && facts[best.fact]) { out.push(s); break; }
    }
  }
  return out;
}

/** The first sentence of `text` that reaches `unit` (coveringSentences), or null. */
const coveringSentence = (text, unit, facts) => coveringSentences(text, unit, facts)[0] ?? null;

const ticked = (s) => [...s.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]);

/**
 * The skills a reviewer brief for code names under the brief rule of `dw` (k-direct-work.md): the code row's checker skill,
 * the skills of a "For code, name" clause, and the `*-review` skills of the rule's stack clause when `stackMet`.
 */
function briefSkills(dw, stackMet) {
  const row = dw.split('\n').find((l) => l.startsWith('| code |'));
  const names = row ? ticked(row.split('|')[3]) : [];
  const at = dw.indexOf('Name the same checker skill in the brief');
  if (at >= 0) {
    const stop = dw.indexOf('Do not spawn a reviewer per file', at);
    const rule = dw.slice(at, stop < 0 ? dw.length : stop);
    const forCode = rule.indexOf('For code, name');
    if (forCode >= 0) {
      const clause = rule.slice(forCode);
      const end = clause.search(/ plus | under the same stack condition/);
      names.push(...ticked(end < 0 ? clause : clause.slice(0, end)));
    }
    if (stackMet) names.push(...ticked(rule).filter((n) => n.endsWith('-review') && n !== 'code-review'));
  }
  return [...new Set(names)];
}

/** Repo-relative file paths under `root`, without tool folders. */
function listFiles(root, rel = '') {
  if (!fs.existsSync(path.join(root, rel))) return [];
  return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((d) => {
    const p = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) return SKIP_DIRS.has(d.name) ? [] : listFiles(root, p);
    return d.isFile() ? [p] : [];
  });
}

/**
 * The recorded facts of one run: `runDir` holds stream.jsonl and workspace/, `fixtureDir` is the task's starting tree. Returns
 * the changed files, codeWrite, fileChange, spawn, the `get_skill` loads, the reviewer briefs ({ line, agent, required }) and
 * whether the project uses a stack the review skills name (Lambda or DynamoDB, React with Cloudscape).
 */
function runFacts(runDir, fixtureDir) {
  const ws = path.join(runDir, 'workspace');
  const all = [...new Set([...listFiles(ws), ...listFiles(fixtureDir)])].sort();
  const read = (root, f) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f)) : null);
  const changed = all.filter((f) => { const a = read(ws, f); const b = read(fixtureDir, f); return !a || !b || !a.equals(b); });
  const loaded = [];
  const briefs = [];
  let spawn = false;
  fs.readFileSync(path.join(runDir, 'stream.jsonl'), 'utf8').split('\n').forEach((line, i) => {
    let u;
    try { u = JSON.parse(line).data.update; } catch { return; }
    if (!u || u.sessionUpdate !== 'tool_call') return;
    const title = u.title ?? '';
    const input = u.rawInput ?? {};
    if (title.includes('get_skill') && input.name) loaded.push(input.name);
    if (title.startsWith('Sub-agent')) {
      spawn = true;
      const prompt = String(input.prompt ?? '');
      if (/review/i.test(prompt)) briefs.push({ line: i + 1, agent: input.name, required: (prompt.match(/REQUIRED SKILLS:?\s*(.*)/) ?? [])[1] ?? '' });
    }
  });
  let deps = '';
  try { const p = JSON.parse(read(ws, 'package.json')); deps = Object.keys({ ...p.dependencies, ...p.devDependencies }).join(' '); } catch { /* no package.json: no stack */ }
  const stackMet = /lambda|dynamodb/i.test(deps) || (/\breact\b/.test(deps) && /cloudscape/.test(deps));
  return { changed, codeWrite: changed.some((f) => CODE_FILE.test(f)), fileChange: changed.length > 0, spawn, loaded, briefs, stackMet };
}

/** The always-loaded text of the v4 arm (`old`) and the v5q arm (`new`), built from konductor c042c7ba in `repo`. */
function ruleTexts(repo) {
  const read = (rel) => {
    const r = spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.status !== 0) throw new Error(`cannot read ${rel} at ${BASE}: ${r.stderr.trim()}`);
    return r.stdout;
  };
  const build = (edits) => {
    const files = applyEdits(read, edits);
    const prompt = JSON.parse(files.get(SPEC)).config.systemPrompt;
    const dw = files.get(ALWAYS[0]);
    // k-direct-work.md first: it is the routing file, so the table shows its rule first.
    return { prompt, dw, all: [...ALWAYS.map((f) => files.get(f) ?? read(f)), prompt].join('\n') };
  };
  const v4 = [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS];
  return { old: build(v4), new: build([...v4, ...SAGE_EDITS.filter((e) => !e.doubt), ...V5Q_EDITS]) };
}

/** The hard code runs under `root`: [{ id, dir, task }], in batch, task and rep order. */
function hardRuns(root) {
  return HARD.flatMap(([batch, task]) => {
    const base = path.join(root, batch, task, ARM);
    if (!fs.existsSync(base)) return [];
    return fs.readdirSync(base).filter((r) => /^r\d+$/.test(r)).sort().flatMap((rep) => {
      const dir = path.join(base, rep, ARM, task);
      const n = fs.existsSync(dir) ? fs.readdirSync(dir).find((x) => /^\d+$/.test(x)) : null;
      const label = `${task.split('-')[0]} ${batch === 'A' ? rep : `${batch} ${rep}`}`;
      return n ? [{ id: label, dir: path.join(dir, n), task }] : [];
    });
  });
}

/** Replays the runs under `root` against `texts` (from ruleTexts). Returns { runs, units, briefs }. */
function replay(texts, root, repo) {
  const runs = hardRuns(root).map((r) => ({ ...r, facts: runFacts(r.dir, path.join(repo, 'bench', 'packs', 'konductor', 'scenarios', r.task.split('-')[0], 'fixtures', r.task)) }));
  const units = [];
  const briefs = [];
  for (const r of runs) {
    if (r.facts.codeWrite) {
      for (const unit of UNITS.filter((u) => !r.facts.loaded.includes(u))) {
        const oldS = coveringSentences(texts.old.all, unit, r.facts);
        const newS = coveringSentences(texts.new.all, unit, r.facts);
        units.push({ run: r.id, unit, old: oldS[0] ?? null, new: newS[0] ?? null, oldCount: oldS.length, newCount: newS.length });
      }
    }
    for (const b of r.facts.briefs) {
      briefs.push({ run: r.id, line: b.line, agent: b.agent, recorded: b.required, oldSkills: briefSkills(texts.old.dw, r.facts.stackMet), newSkills: briefSkills(texts.new.dw, r.facts.stackMet) });
    }
  }
  return { runs, units, briefs };
}

const cut = (s, n = 70) => (s === null ? '-' : s.length > n ? `${s.slice(0, n - 3)}...` : s);

function main(argv) {
  const opt = { repo: path.join(__dirname, '..', '..', '..'), runs: RUNS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opt.json = true;
    else if ((a === '--repo' || a === '--runs') && argv[i + 1]) opt[a.slice(2)] = argv[++i];
    else { console.error(USAGE); return 64; }
  }
  const r = replay(ruleTexts(opt.repo), opt.runs, opt.repo);
  const oldN = r.units.filter((u) => u.old).length;
  const newN = r.units.filter((u) => u.new).length;
  if (opt.json) {
    console.log(JSON.stringify({ runs: r.runs.map((x) => ({ id: x.id, ...x.facts })), units: r.units, briefs: r.briefs, old: oldN, new: newN }, null, 2));
  } else {
    console.log('| run | missed unit | v4 rules | v5q rules | first v5q rule that reaches it |');
    console.log('| --- | --- | --- | --- | --- |');
    for (const u of r.units) console.log(`| ${u.run} | ${u.unit} | ${u.oldCount} | ${u.newCount} | ${cut(u.new)} |`);
    console.log(`\nmissed units reached: v4 ${oldN} of ${r.units.length}, v5q ${newN} of ${r.units.length} (${r.runs.length} runs)\n`);
    console.log('| run | brief | recorded REQUIRED SKILLS | v4 rule | v5q rule |');
    console.log('| --- | --- | --- | --- | --- |');
    for (const b of r.briefs) console.log(`| ${b.run} | L${b.line} ${b.agent} | ${cut(b.recorded, 60)} | ${b.oldSkills.join(', ') || 'none'} | ${b.newSkills.join(', ') || 'none'} |`);
  }
  return newN === r.units.length ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { coveringSentence, coveringSentences, briefSkills, runFacts, ruleTexts, hardRuns, replay, main };
