// SPDX-License-Identifier: Apache-2.0
'use strict';

// The unchanged files a task points the agent to (tickets, a backlog, the design under review), shown beside the agent's
// changes so a judge or a rater can check scope and grounding (DEBT D-344). The pack lists them per task (taskContext);
// the rating sheet lists them in its run list. Reads the task's starting folder only.

const fs = require('node:fs');
const path = require('node:path');
const { redact } = require('../redact.js');

/**
 * The files of `fixtureDir` under `paths` (files or folders, from the folder root), each as `### path` and its text,
 * sorted by path. Throws when a path is not in the folder.
 */
function taskInputs(fixtureDir, paths) {
  const files = [];
  const visit = (rel) => {
    const abs = path.join(fixtureDir, rel);
    if (fs.statSync(abs).isDirectory()) for (const n of fs.readdirSync(abs)) visit(path.posix.join(rel, n));
    else files.push(rel);
  };
  for (const p of paths) {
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
