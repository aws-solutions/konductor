// SPDX-License-Identifier: Apache-2.0
'use strict';

// Person spot-check of the judges on a quality-pack study. 20 matched pairs (plain and konductor on the same task and run
// number): the largest judged gaps first, then every task type, then random. Each item shows the request, a short excerpt
// of each answer as A and B in random order (the arm stays hidden), the graded points with the panel's mark, and blank boxes:
// which answer is better and a 0..100 score for each. The key file maps A and B to the arms and holds the judges' scores;
// it is never opened until the sheet is filled. No model call.
//   node sheet.js --spot-check STUDY_DIR OUT.md KEY.json     writes the sheet and the key
//   node score.js --spot-check SHEET.md KEY.json             scores the filled sheet against the panel and each judge

const fs = require('node:fs');
const path = require('node:path');
const { MARGIN } = require('../../report/quality-runs.js');

/** Small seeded random generator (mulberry32): the same seed gives the same sheet. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const shuffle = (xs, rand) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

const gapOf = (p) => p.head.score - p.base.score;

/**
 * `n` pairs from `pairList` (quality-runs.js): the `top` largest absolute gaps, then the rest chosen so the task types not shown
 * yet come first (the least shown type next), at random with `seed`. Largest gaps lead the result.
 */
function pickPairs(pairList, classOf, { n = 20, top = 5, seed = 1 } = {}) {
  const rand = rng(seed);
  const ranked = [...pairList].sort((a, b) => Math.abs(gapOf(b)) - Math.abs(gapOf(a)));
  const picked = ranked.slice(0, Math.min(top, n));
  const rest = shuffle(ranked.slice(picked.length), rand);
  const shown = (c) => picked.filter((p) => classOf(p.task) === c).length;
  while (picked.length < Math.min(n, pairList.length)) {
    const next = rest.reduce((best, p) => (best === null || shown(classOf(p.task)) < shown(classOf(best.task)) ? p : best), null);
    picked.push(next);
    rest.splice(rest.indexOf(next), 1);
  }
  return picked;
}

/** The mark most judges gave a point ({ judge: verdict }), or 'split' when no mark has two. */
function panelMark(marks) {
  const counts = {};
  for (const v of Object.values(marks)) counts[v] = (counts[v] ?? 0) + 1;
  const [mark, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return n >= 2 ? mark : 'split';
}

/** The first file below `dir` (depth 3: <arm label>/<task>/<attempt>/name) called `name`, parsed or read; null when none. */
function runFile(dir, name) {
  for (const a of fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== 'judge')) {
    for (const t of fs.readdirSync(path.join(dir, a.name), { withFileTypes: true }).filter((e) => e.isDirectory())) {
      for (const k of fs.readdirSync(path.join(dir, a.name, t.name), { withFileTypes: true }).filter((e) => e.isDirectory())) {
        const f = path.join(dir, a.name, t.name, k.name, name);
        if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
      }
    }
  }
  return null;
}

const quote = (text) => String(text).trim().split('\n').map((l) => `> ${l}`).join('\n');
const cut = (text, n) => (text.length > n ? `${text.slice(0, n).trimEnd()} ...` : text);

/** One item's markdown. `a` and `b` are the runs shown as A and B. */
function itemMarkdown(i, { cls, request, a, b, excerpt }) {
  const ids = [...new Set([...a.points.keys(), ...b.points.keys()])];
  const mark = (run, id) => (run.points.has(id) ? panelMark(run.points.get(id)) : '-');
  // The konductor orchestrator prints "Orchestration: ..." as its first line; it names the arm, so it is cut.
  const text = (run) => cut((JSON.parse(runFile(run.dir, 'result.json') ?? '{}').finalText ?? '(no final answer recorded)').replace(/^Orchestration:.*\n?/, '').replace(/\s*Orchestration: auto \(default\)\.?/g, ''), excerpt);
  return [
    `## Item ${i}`, '', `Task type: ${cls}`, '', '**Request**', '', quote(request), '',
    '**Answer A** (excerpt)', '', quote(text(a)), '', '**Answer B** (excerpt)', '', quote(text(b)), '',
    '**Graded points** (the mark most of the three judges gave)', '', ...(ids.length ? ['| Point | A | B |', '|---|---|---|', ...ids.map((id) => `| ${id} | ${mark(a, id)} | ${mark(b, id)} |`)] : ['No point was graded: every point counted as absent for both answers.']), '',
    'Better: [ ] A  [ ] B  [ ] about the same', '', 'Score A (0-100): ____   Score B (0-100): ____', '',
  ].join('\n');
}

/**
 * { md, key } for the study `root`: `summary` is summarizeStudy's result, `classOf` names a task's type. Item order is shuffled so
 * the big gaps are not first; A and B are random per item. `excerpt` and `requestChars` cap the text shown.
 */
function buildSpotCheck({ root, summary, classOf, n = 20, top = 5, seed = 1, excerpt = 700, requestChars = 800 }) {
  const rand = rng(seed + 1);
  // A pair where no point was graded for either answer (every point absent, scored 0) teaches nothing about the judges: left out (D-441).
  const graded = summary.pairList.filter((p) => p.base.points.size || p.head.points.size);
  const chosen = pickPairs(graded, classOf, { n, top, seed });
  const bigGaps = new Set(chosen.slice(0, top));
  const picked = shuffle(chosen, rand);
  const items = [];
  const sections = picked.map((p, k) => {
    const swap = rand() < 0.5;
    const [a, b] = swap ? [p.head, p.base] : [p.base, p.head];
    const prompt = runFile(a.dir, 'prompt.txt') ?? '(request not recorded)';
    items.push({
      n: k + 1, step: p.step, task: p.task, rep: p.rep, class: classOf(p.task), A: a.arm, B: b.arm, head: summary.head, base: summary.base,
      scores: { A: a.score, B: b.score }, judges: Object.fromEntries(Object.keys(a.judges).map((j) => [j, { A: a.judges[j], B: b.judges[j] }])),
      gap: gapOf(p), largestGap: bigGaps.has(p),
    });
    return itemMarkdown(k + 1, { cls: classOf(p.task), request: cut(prompt, requestChars), a, b, excerpt });
  });
  const head = ['# Judge spot-check sheet', '',
    `${items.length} matched pairs. For each item read the request and the two answers (excerpts), then tick the better answer and give each answer a score from 0 to 100. Do not open the key file until every item is rated. Leave a box blank when you cannot tell.`, ''];
  return { md: `${[...head, ...sections].join('\n')}\n`, key: { schemaVersion: 1, margin: MARGIN, head: summary.head, base: summary.base, items } };
}

/** Ratings of a filled sheet: [{ n, better: 'A'|'B'|'same'|null, scoreA, scoreB }] in item order. */
function parseSheet(md) {
  return md.split(/^## Item /m).slice(1).map((part) => {
    const n = Number(part.match(/^(\d+)/)[1]);
    const betterLine = part.match(/^Better:.*$/m)?.[0] ?? '';   // only this line: an answer excerpt may hold "- [x] A ..." of its own
    const box = (label) => new RegExp(`\\[[xX]\\] ${label}`).test(betterLine);
    const better = box('A') ? 'A' : box('B') ? 'B' : box('about the same') ? 'same' : null;
    const score = (side) => { const m = part.match(new RegExp(`Score ${side} \\(0-100\\):\\s*(\\d+(?:\\.\\d+)?)`)); return m ? Number(m[1]) : null; };
    return { n, better, scoreA: score('A'), scoreB: score('B') };
  });
}

const dirOf = (gap, margin) => (gap >= margin ? 'head' : gap <= -margin ? 'base' : 'same');

/**
 * The owner's picks against the panel and each judge: per source, the pairs where its 5-point direction (konductor better, plain
 * better, same) matches the owner's. `scoreMae` is the mean absolute difference between the owner's 0..100 scores and the panel's.
 */
function scoreSpotCheck(ratings, key) {
  const out = { rated: 0, blank: 0, panel: { agree: 0, n: 0 }, byJudge: {}, scoreMae: { n: 0, value: null } };
  const diffs = [];
  for (const r of ratings) {
    const it = key.items.find((x) => x.n === r.n);
    if (!it) throw new Error(`item ${r.n} is not in the key`);
    if (r.scoreA !== null) diffs.push(Math.abs(r.scoreA - it.scores.A));
    if (r.scoreB !== null) diffs.push(Math.abs(r.scoreB - it.scores.B));
    if (r.better === null) { out.blank++; continue; }
    out.rated++;
    const owner = r.better === 'same' ? 'same' : (r.better === 'A' ? it.A : it.B) === it.head ? 'head' : 'base';
    const tally = (bucket, gap) => { bucket.n++; if (dirOf(gap, key.margin) === owner) bucket.agree++; };
    tally(out.panel, it.gap);
    for (const [j, s] of Object.entries(it.judges)) {
      out.byJudge[j] ??= { agree: 0, n: 0 };
      tally(out.byJudge[j], (it.A === it.head ? s.A - s.B : s.B - s.A));
    }
  }
  out.scoreMae = { n: diffs.length, value: diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : null };
  return out;
}

module.exports = { pickPairs, panelMark, buildSpotCheck, parseSheet, scoreSpotCheck, rng };
