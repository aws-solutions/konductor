// SPDX-License-Identifier: Apache-2.0
'use strict';

// Small read-only file helpers the run record readers share. They never write and never follow a link out of the folder.

const fs = require('node:fs');
const path = require('node:path');

/** Every regular file under `root`, as a sorted list of paths relative to `root` with "/" separators. Links are skipped. */
function listFiles(root, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(root, r));
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

/** The JSON in `file`, or null when it is missing or not JSON. A reader treats null as "not recorded". */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** The lines of a JSON-lines file as objects; a line that is not JSON is skipped. A missing file gives an empty list. */
function readJsonLines(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

/** The turns of an ATIF trajectory file: its user steps (each prompt the agent was given). Null when the file is missing or has none. */
function trajectoryTurns(file) {
  const t = readJson(file);
  const n = t && Array.isArray(t.steps) ? t.steps.filter((s) => s && s.source === 'user').length : 0;
  return n || null;
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const exists = (p) => fs.existsSync(p);
const int = (v) => (Number.isInteger(v) ? v : null);
const num = (v) => (Number.isFinite(v) ? v : null);

module.exports = { listFiles, readJson, readJsonLines, trajectoryTurns, isDir, exists, int, num };
