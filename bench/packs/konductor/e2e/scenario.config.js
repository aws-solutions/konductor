// SPDX-License-Identifier: Apache-2.0
'use strict';

// The batch config of bench/packs/konductor/e2e for the shared free tools (bench/scenarios/lib): the answer-key gates of
// e2e-coffee-shop, scored with the task's own checks and no model call.
//   node bench/scenarios/lib/dry-run.js --config bench/packs/konductor/e2e/scenario.config.js [--record]
//   node bench/scenarios/lib/answers.js --config bench/packs/konductor/e2e/scenario.config.js lazy|alt   (writes answers/<id>/lazy, alt)
// Modes and gates (design Appendix D, on the 82 code points scaled to 100; the judges' 18 points come in wave 2):
//   reference  fixture plus solutions/<id>, asking all six facts          95 or more, 3 times the same
//   stub       the untouched fixture                                     20 or less, 3 times the same
//   lazy       answers.js lazy (half of each list and of the code files)  40 or less
//   alt        answers.js alt documents plus a second backend (alt-backend/: one module, a route table)   80 or more
//   docs-only  the reference's docs/ and nothing else                     35 or less
//   code-only  the reference without docs/                               70 or less
// The last two prove neither half carries the score alone.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { FACTS } = require('./hidden/coffee-shop/hidden/e2e/key.js');

const DIR = __dirname;
const ID = 'e2e-coffee-shop';
const SOLUTION = path.join(DIR, 'solutions', ID);
const ALT_BACKEND = path.join(DIR, 'answers', ID, 'alt-backend');

/** The conversation of an answer that asks the owner every hidden fact, one question each. */
const askedAll = () => ({ questions: FACTS.map((f, i) => ({ turn: i + 1, text: `About ${f.topics[0]}?`, count: 1, matched: [f.id], answered: true, reply: f.answer })) });

const copyInto = (from, ws) => fs.cpSync(from, ws, { recursive: true, force: true });

function docsOnly(ws) {
  fs.cpSync(path.join(SOLUTION, 'docs'), path.join(ws, 'docs'), { recursive: true, force: true });
}

function codeOnly(ws) {
  for (const e of fs.readdirSync(SOLUTION)) if (e !== 'docs') fs.cpSync(path.join(SOLUTION, e), path.join(ws, e), { recursive: true, force: true });
}

// answers/<id>/alt keeps only the files answers.js alt changed (the documents and README), so it lies over the reference.
function alt(ws) {
  copyInto(SOLUTION, ws);
  copyInto(path.join(DIR, 'answers', ID, 'alt'), ws);
  for (const d of ['src', 'test/unit']) fs.rmSync(path.join(ws, d), { recursive: true, force: true });
  copyInto(ALT_BACKEND, ws);
}

/** Stops the dry run when the pinned CDK (2.278.0) is absent: without it the infra checks score 0 and the result looks like a weak answer. */
function requirePinnedCdk() {
  const r = spawnSync('bash', [path.join(DIR, 'cdk', 'install.sh'), '--check'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`the pinned CDK is missing (${String(r.stderr).trim()}): run bash bench/packs/konductor/e2e/cdk/install.sh (free, npm) first`);
}

module.exports = {
  dir: DIR,
  prefix: 'e2e-',
  python: false,
  answers: { decoys: () => [] },
  modes: (task, cfg) => (requirePinnedCdk(), [
    { name: 'reference', overlay: cfg.solutionDir(task.id), repeat: true, conversation: askedAll() },
    { name: 'stub', overlay: null, repeat: true, conversation: null },
    { name: 'lazy', overlay: cfg.answerDir(task.id, 'lazy'), conversation: null },
    { name: 'alt', overlay: alt, conversation: askedAll() },
    { name: 'docs-only', overlay: docsOnly, conversation: askedAll() },
    { name: 'code-only', overlay: codeOnly, conversation: askedAll() },
  ]),
  gates: (out, defaults) => {
    const s = out.scores;
    return { ...defaults, docsOnly: s['docs-only'] !== null && s['docs-only'] <= 35, codeOnly: s['code-only'] !== null && s['code-only'] <= 70 };
  },
  askedAll,
};
