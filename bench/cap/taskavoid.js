// SPDX-License-Identifier: Apache-2.0
'use strict';

// The second-batch check of `cap skill-author`: a task of batch b must not repeat a task of batch a. Ported from
// konductor #675 by michaelin-96 (scripts/bench/lib/rules-tasks.js: closeness, avoidProblems), same measures and
// limits. Two measures on the request text, over words (letters and digits, with inner . _ ' - kept): the share of
// 4-word runs of the shorter request that the other also has, and the Jaccard similarity of their content words (3
// letters or more, not a common function word). On the first and second batches of his committed baselines no two
// different tasks of a skill reach either limit, so only a repeat does. A task is also refused when its title equals
// a first-batch title. Pure.

const SHINGLE_WORDS = 4;
const SHINGLE_MAX = 0.2;
const WORDS_MAX = 0.4;
const FUNCTION_WORDS = new Set(('a an the and or of to in on for with is are was were be been it its this that these those i we you my our your at by as from not no but if so do does did can could should would will have has had me us them they he she there then than what which who how when where why into over about up out just also very').split(' '));

const wordsOf = (text) => String(text).toLowerCase().match(/[a-z0-9]+(?:[._'-][a-z0-9]+)*/g) || [];
const shared = (a, b) => [...a].filter((x) => b.has(x)).length;

function shinglesOf(text) {
  const words = wordsOf(text);
  const runs = new Set();
  for (let i = 0; i + SHINGLE_WORDS <= words.length; i += 1) runs.add(words.slice(i, i + SHINGLE_WORDS).join(' '));
  return runs;
}

const contentWordsOf = (text) => new Set(wordsOf(text).filter((w) => w.length > 2 && !FUNCTION_WORDS.has(w)));

/** { shingle, words } of two requests, each 0 to 1, rounded to 3 places. */
function closeness(a, b) {
  const [ra, rb] = [shinglesOf(a), shinglesOf(b)];
  const [wa, wb] = [contentWordsOf(a), contentWordsOf(b)];
  const shingle = ra.size && rb.size ? shared(ra, rb) / Math.min(ra.size, rb.size) : 0;
  const both = shared(wa, wb);
  const union = wa.size + wb.size - both;
  return { shingle: Number(shingle.toFixed(3)), words: Number((union ? both / union : 0).toFixed(3)) };
}

/** Problems, one per pair, for tasks ([{ id, title, prompt }]) too close to a task of `avoid` they must not repeat. */
function avoidProblems(tasks, avoid) {
  const titleKey = (t) => wordsOf(t).join(' ');
  const problems = [];
  for (const task of tasks) {
    for (const other of avoid) {
      const near = closeness(task.prompt || '', other.prompt || '');
      const why = [];
      if (near.shingle > SHINGLE_MAX) why.push(`${SHINGLE_WORDS}-word overlap ${near.shingle} (limit ${SHINGLE_MAX})`);
      if (near.words > WORDS_MAX) why.push(`shared content words ${near.words} (limit ${WORDS_MAX})`);
      if (task.title && titleKey(task.title) && titleKey(task.title) === titleKey(other.title)) why.push('same title');
      if (why.length) problems.push(`${task.id}: too close to first-set task ${other.id} "${String(other.title).slice(0, 80)}" (${why.join('; ')}); write a different situation with other facts and other pasted material, not a rewording`);
    }
  }
  return problems;
}

module.exports = { SHINGLE_WORDS, SHINGLE_MAX, WORDS_MAX, closeness, avoidProblems };
