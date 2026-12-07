// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-420: puts `piece` (the piece ids a trim run scores, `cap units --sections`) on the tasks of a unit baseline that a
// person already signed off. The signed file is never edited: the result is a NEW unsigned draft (`<out>.draft.json`)
// with the same tasks byte for byte plus `piece`, its own hash and a source that names the signed file and its hash. A
// person freezes it with `cap unit-author --sign-off NAME`, like any draft. Free: it reads files and makes no call.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { unitManifest, piecesShortOfBriefs } = require('./units.js');
const { readJsonFile } = require('./checkedjson.js');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/**
 * Writes the piece-mapped draft of the signed baseline `fromFile`.
 * @param {object} o
 * @param {string} o.kind the unit kind
 * @param {string} o.name the unit name
 * @param {string} o.repo the tree whose unit text the baseline was written for
 * @param {string} o.fromFile the signed baseline (not changed)
 * @param {string} o.briefsFile briefs with a `piece` field (one id, or two) per task that names a piece; a task with none (a control) keeps none
 * @param {string} o.out the baseline path the person will freeze to; the draft is written beside it as `.draft.json`
 * @returns {{ file: string, sha256: string, tasks: number, mapped: number, version: number }}
 */
function addPieces({ kind, name, repo, fromFile, briefsFile, out }) {
  const draftFile = out.replace(/\.json$/, '.draft.json');
  for (const f of [out, draftFile]) if (fs.existsSync(f)) throw new Error(`${f} already exists; nothing was changed`);
  const fromText = fs.readFileSync(fromFile, 'utf8');
  const from = readJsonFile(fromFile);
  const unit = unitManifest({ repo, kind, name });
  if (from.unit_sha256 !== unit.sha256) throw new Error(`${fromFile} was written for another version of ${kind}:${name}; a person reviews the tasks against the new text first`);
  const briefs = readJsonFile(briefsFile).briefs;
  piecesShortOfBriefs(unit.text, briefs, { min: 0 });
  const byId = new Map(briefs.map((b) => [b.id, b]));
  let mapped = 0;
  const batches = from.batches.map((b) => ({
    ...b,
    tasks: b.tasks.map((t) => {
      const brief = byId.get(t.id);
      if (!brief) throw new Error(`task ${t.id} has no brief in ${path.basename(briefsFile)}`);
      if (brief.piece === undefined) return t;
      mapped += 1;
      return { ...t, piece: brief.piece };
    }),
  }));
  const { signedOffBy, signedOffAt, ...kept } = from.source ?? {};
  const version = (from.source?.version ?? 1) + 1;
  const draft = {
    ...from,
    source: { ...kept, version, from: { file: path.basename(fromFile), sha256: sha256(fromText), signedOffBy: signedOffBy ?? null }, piecesFrom: { file: path.basename(briefsFile), sha256: sha256(fs.readFileSync(briefsFile, 'utf8')) } },
    batches,
  };
  const text = `${JSON.stringify(draft, null, 2)}\n`;
  fs.mkdirSync(path.dirname(draftFile), { recursive: true });
  fs.writeFileSync(draftFile, text);
  return { file: draftFile, sha256: sha256(text), tasks: batches.reduce((n, b) => n + b.tasks.length, 0), mapped, version };
}

module.exports = { addPieces };
