#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Re-scores the stored quality-pack verdicts of a pack rejudge with a newer quote scorer (judge/pack/ask.js, scorer 2:
// Fable's ruling of 2026-12-01), with no model call. Each judge's raw verdict and quote are kept; only the quote check runs
// again, over the same OUTPUT and CHANGES text the judge saw, so a verdict can only move back up to the judge's own.
// The source runs are only read: the runs are copied to OUT_ROOT/runs and the copies' judgments-quality.json rewritten,
// every judged entry stamped quoteScorer 2, so old and new scores never mix in one file.
//   node quote-rescore.js SRC_ROOT OUT_ROOT [--extra-tasks DIR,DIR]
// It writes OUT_ROOT/quote-rescore.json: per criterion the quote misses before and after, the splits between the three judges
// before and after (and the splits that came only from the quote check), and the pack dimension scores per arm under both
// scorers. Arms are labelled "arm A" and "arm B" by a hash of their id; the id itself is not written.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const P = require('../../judge/pack/index.js');
const { openRun } = require('./open-run.js');
const { loadRedactions } = require('../../judge/redact.js');
const { readAnswerKey } = require('../../judge/revision.js');
const { DOWNGRADE } = require('../../judge/score.js');
const { makeQuoteMatcher } = require('../../judge/quote.js');

const SCORER = 2;

/**
 * `record` re-scored with quote scorer `scorer`: each judged entry keeps its raw verdict and quote, and its final verdict is
 * the raw one, or one level lower when the quote is not found in `bundleText` plus `changesText`. Dimensions are recomputed.
 */
function rescoreRecordQuotes(record, { pack, bundleText, changesText, answerKey = null, scorer = SCORER }) {
  const found = P.quoteMatcherFor(scorer, bundleText, changesText);
  const foundInKey = answerKey ? makeQuoteMatcher(answerKey, { lenient: false }) : () => false;
  const byId = new Map(pack.criteria.map((c) => [c.id, c]));
  const criteria = record.criteria.map((c) => {
    if (c.status !== 'judged') return c;
    const ok = P.evidenceFound(byId.get(c.id), c.evidence, found, foundInKey, scorer);
    const down = !ok && c.verdictRaw !== 'fail';
    const { evidenceDowngraded, ...rest } = c;
    void evidenceDowngraded;
    return { ...rest, verdict: down ? DOWNGRADE[c.verdictRaw] : c.verdictRaw, evidenceFound: ok, quoteScorer: scorer, ...(down ? { evidenceDowngraded: true } : {}) };
  });
  return { ...record, criteria, dimensions: record.dimensions ? P.dimensionScores(pack, criteria) : record.dimensions };
}

/** `{ armId: 'arm A' | 'arm B' | ... }`, ordered by a hash of the id, so a label does not name the arm. */
function blindArms(armIds) {
  const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
  return Object.fromEntries([...new Set(armIds)].sort((a, b) => (h(a) < h(b) ? -1 : 1)).map((a, i) => [a, `arm ${'ABCDEFGH'[i]}`]));
}

const kind = (vs) => (new Set(vs).size === 1 ? 'agree' : 'split');

/**
 * Split and miss counts per criterion over `runs`: `[{ before: records, after: records }]`, three judges each.
 * A cell is one run and criterion all judges rated. Returns `{ criterion: { cells, splitBefore, splitAfter, quoteSplitsBefore,
 * quoteSplitsCleared, missesBefore, missesAfter } }`; a quote split is a split cell whose raw verdicts all agree.
 */
function splitCounts(runs) {
  const out = {};
  for (const { before, after } of runs) {
    const ids = new Set(before.flatMap((r) => r.criteria.filter((c) => c.status === 'judged').map((c) => c.id)));
    for (const id of ids) {
      const b = before.map((r) => r.criteria.find((c) => c.id === id && c.status === 'judged'));
      const a = after.map((r) => r.criteria.find((c) => c.id === id && c.status === 'judged'));
      if (b.some((c) => !c)) continue;
      const o = (out[id] ||= { cells: 0, splitBefore: 0, splitAfter: 0, quoteSplitsBefore: 0, quoteSplitsCleared: 0, missesBefore: 0, missesAfter: 0 });
      o.cells++;
      o.missesBefore += b.filter((c) => c.evidenceFound === false && c.verdictRaw !== 'fail').length;
      o.missesAfter += a.filter((c) => c.evidenceFound === false && c.verdictRaw !== 'fail').length;
      const sb = kind(b.map((c) => c.verdict)) === 'split';
      const sa = kind(a.map((c) => c.verdict)) === 'split';
      if (sb) o.splitBefore++;
      if (sa) o.splitAfter++;
      if (sb && kind(b.map((c) => c.verdictRaw)) === 'agree') { o.quoteSplitsBefore++; if (!sa) o.quoteSplitsCleared++; }
    }
  }
  return out;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Per arm label and dimension, 0 to 100: the mean over runs of the median over judges (runs with 3 judges), as the report does. */
function dimensionByArm(runs, pack, label, which) {
  const out = {};
  for (const r of runs) {
    const recs = r[which];
    for (const d of pack.dimensions) {
      const scores = recs.map((x) => x.dimensions?.[d.id]?.score).filter((v) => typeof v === 'number');
      if (scores.length < 3) continue;
      ((out[label[r.armId]] ||= {})[d.id] ||= []).push(median(scores));
    }
  }
  for (const a of Object.keys(out)) for (const d of Object.keys(out[a])) out[a][d] = { score: Math.round(1000 * mean(out[a][d])) / 10, n: out[a][d].length };
  return out;
}

const runDirs = (root) => {
  const out = [];
  const walk = (d, depth) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      if (depth === 3 && /^r\d+$/.test(e.name) && fs.existsSync(path.join(p, 'judgments-quality.json'))) out.push(p);
      else if (depth < 3) walk(p, depth + 1);
    }
  };
  walk(root, 0);
  return out.sort();
};

function main(argv) {
  const [src, outRoot] = argv;
  const i = argv.indexOf('--extra-tasks');
  const extraDirs = i < 0 ? [] : argv[i + 1].split(',');
  if (!src || !outRoot) throw new Error('usage: quote-rescore.js SRC_ROOT OUT_ROOT [--extra-tasks DIR,DIR]');
  if (fs.existsSync(path.join(outRoot, 'runs'))) throw new Error(`${outRoot}/runs exists: the re-score is written once; nothing written`);
  const pack = P.loadPack('quality');
  const redactions = loadRedactions();
  const runs = [];
  for (const dir of runDirs(src)) {
    const { quality, plan: p } = openRun(dir, pack, { extraDirs });
    const ctx = { pack, bundleText: p.bundle.text, changesText: P.redactedChanges(p.app.stats, redactions), answerKey: readAnswerKey(p.task.fixtureDir) };
    const live = (r) => r.packRevision === pack.revision && !r.judgeError;
    const records = quality.records.map((r) => (live(r) ? rescoreRecordQuotes(r, ctx) : r));
    const rel = path.relative(src, dir);
    const dst = path.join(outRoot, 'runs', rel);
    fs.cpSync(dir, dst, { recursive: true });
    fs.writeFileSync(path.join(dst, 'judgments-quality.json'), `${JSON.stringify({ ...quality, quoteScorer: SCORER, rescoredFrom: dir, records }, null, 2)}\n`);
    runs.push({ armId: p.run.armId, before: quality.records.filter(live), after: records.filter(live) });
  }
  const label = blindArms(runs.map((r) => r.armId));
  const summary = {
    pack: pack.revision, scorerBefore: 1, scorerAfter: SCORER, runs: runs.length, source: src,
    criteria: splitCounts(runs),
    dimensions: { scorer1: dimensionByArm(runs, pack, label, 'before'), scorer2: dimensionByArm(runs, pack, label, 'after') },
  };
  fs.writeFileSync(path.join(outRoot, 'quote-rescore.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const t = Object.values(summary.criteria).reduce((a, c) => ({ q: a.q + c.quoteSplitsBefore, c: a.c + c.quoteSplitsCleared, sb: a.sb + c.splitBefore, sa: a.sa + c.splitAfter }), { q: 0, c: 0, sb: 0, sa: 0 });
  console.log(`re-scored ${runs.length} runs with quote scorer ${SCORER}: splits ${t.sb} -> ${t.sa}; quote-only splits cleared ${t.c} of ${t.q}; ${outRoot}/quote-rescore.json`);
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`quote-rescore: ${e.message}`); process.exit(1); }
}

module.exports = { rescoreRecordQuotes, blindArms, splitCounts, dimensionByArm };
