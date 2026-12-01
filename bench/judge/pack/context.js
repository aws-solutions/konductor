// SPDX-License-Identifier: Apache-2.0
'use strict';

// The unchanged files a task points the agent to (tickets, a backlog, the design under review), shown beside the agent's
// changes so a judge or a rater can check scope and grounding (DEBT D-344). The pack lists them per task (taskContext);
// the rating sheet lists them in its run list. Reads the task's starting folder only.

const fs = require('node:fs');
const path = require('node:path');
const { redact } = require('../redact.js');
const { ANSWER_KEY } = require('../../runner/lib/check-matcher.js');

// Freeze guard (Fable, 2026-12-01): the judge must never see the answer key or a reference solution through the context.
const secret = (rel) => rel.split('/').some((seg) => seg === ANSWER_KEY || seg === 'solutions');

/**
 * The files of `fixtureDir` under `paths` (files or folders, from the folder root), each as `### path` and its text,
 * sorted by path. The answer key and any solutions/ path are left out. Throws when a path is not in the folder, or when
 * the list names the answer key or a solutions/ path itself.
 */
function taskInputs(fixtureDir, paths) {
  const files = [];
  const visit = (rel) => {
    if (secret(rel)) return;
    const abs = path.join(fixtureDir, rel);
    if (fs.statSync(abs).isDirectory()) for (const n of fs.readdirSync(abs)) visit(path.posix.join(rel, n));
    else files.push(rel);
  };
  for (const p of paths) {
    if (secret(path.posix.normalize(p))) throw new Error(`${p} names the answer key or a solution; the task context never shows them`);
    if (!fs.existsSync(path.join(fixtureDir, p))) throw new Error(`${p} is not in the starting folder ${fixtureDir}`);
    visit(p);
  }
  return [...new Set(files)].sort().map((rel) => `### ${rel}\n${fs.readFileSync(path.join(fixtureDir, rel), 'utf8')}`).join('\n');
}

/** The bundle section of the files `paths` of `fixtureDir`, redacted like the bundle, or '' when there are none. */
function taskContextText(fixtureDir, paths, redactions) {
  if (!paths?.length) return '';
  return `## Unchanged files the task points to (context, not the agent's work)\n${redact(taskInputs(fixtureDir, paths), redactions).text}`;
}

module.exports = { taskInputs, taskContextText };
