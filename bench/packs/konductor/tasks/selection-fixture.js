// SPDX-License-Identifier: Apache-2.0
'use strict';

// The file limit of the selection fixture (cap/trigger.js SELECTION_FIXTURE, D-391). Its frozen selection requests
// (baselines/<skill>/selection.json) name the documents and code they are about, and the fixture must hold each one
// (D-379, D-380), so the plain 15-file limit grows by the files those requests name. The other files stay under 15.

const fs = require('node:fs');
const path = require('node:path');
const { namedPaths } = require('../../../cap/trigger.js');

const BASE_LIMIT = 15;

/** Every file under `dir`, relative to it. */
function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(full, base) : [path.relative(base, full)];
  });
}

/**
 * The files of fixture `dir` that a frozen selection request names, by path or by a folder it names (`test/`).
 * @param {string} dir the fixture folder
 * @param {string} bench the bench folder holding baselines/
 * @returns {string[]} sorted relative paths
 */
function namedFiles(dir, bench) {
  const named = new Set();
  const root = path.join(bench, 'baselines');
  for (const skill of fs.readdirSync(root)) {
    const f = path.join(root, skill, 'selection.json');
    if (!fs.existsSync(f)) continue;
    for (const r of JSON.parse(fs.readFileSync(f, 'utf8')).requests ?? []) for (const p of namedPaths(r.prompt)) named.add(p);
  }
  const hit = (file) => [...named].some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));
  return listFiles(dir).filter(hit).sort();
}

/** The selection fixture's file limit: 15 plus the files the frozen requests name. */
const selectionLimit = (dir, bench) => BASE_LIMIT + namedFiles(dir, bench).length;

module.exports = { namedFiles, selectionLimit };
