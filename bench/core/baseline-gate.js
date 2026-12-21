// SPDX-License-Identifier: Apache-2.0
'use strict';

// What a frozen skill baseline is, read from its folder: its digest (what a sign-off records), whether a Claude model
// wrote its tasks (DEBT D-475), and whether it is ready for a keep-or-prune row: not Claude-written and signed off for its
// current bytes. Built-ins only, so the row registry (runner) and the cap tools both use it.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/**
 * The digest of baselines folder `dir`'s `skill`: sha256 over "<file> <sha256>\n" of each file, sorted. Throws when
 * absent. Core may not require runner/lib/util.js, so the hash is spelled out here.
 */
function folderDigest(dir, skill) {
  const folder = path.join(dir, skill);
  if (!fs.existsSync(folder)) throw new Error(`no baseline folder for ${skill} in ${dir}`);
  const hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
  const files = fs.readdirSync(folder).sort().map((f) => ({ file: f, sha256: hex(fs.readFileSync(path.join(folder, f))) }));
  return { sha256: hex(files.map((f) => `${f.file} ${f.sha256}\n`).join('')), files };
}

/** True when a tasks file of `skill`'s baseline in the baselines folder `dir` names a Claude or Anthropic model. */
function claudeWrote(dir, skill) {
  return fs.readdirSync(path.join(dir, skill))
    .some((f) => /^tasks-.*\.json$/.test(f) && !f.endsWith('.buckets.json')
      && /claude|anthropic/i.test(String(JSON.parse(fs.readFileSync(path.join(dir, skill, f), 'utf8')).model)));
}

/**
 * Null when `skill`'s baseline in `dir` was written by no Claude model and is signed off in `signoffsFile` for its
 * current bytes; else the reason, in a few words. A read error is a reason too, so a gate on it fails closed.
 */
function baselineNotReady(dir, skill, signoffsFile) {
  try {
    if (claudeWrote(dir, skill)) return 'a Claude model wrote its baseline';
    const data = fs.existsSync(signoffsFile) ? JSON.parse(fs.readFileSync(signoffsFile, 'utf8')) : { signoffs: {} };
    const entry = (data.signoffs || {})[skill];
    if (!entry) return 'its baseline is not signed off';
    return entry.sha256 === folderDigest(dir, skill).sha256 ? null : 'its baseline was signed off for other bytes';
  } catch (e) {
    return e.message.split('\n')[0];
  }
}

module.exports = { folderDigest, claudeWrote, baselineNotReady };
