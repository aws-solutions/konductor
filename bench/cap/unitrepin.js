// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-422: context files change with most releases, so a baseline signed at one commit stops running on the head
// (`cap unit-stage` refuses a changed unit hash). `repinBaseline` writes a NEW unsigned draft of the signed baseline with
// the head's unit hash, the tasks byte for byte, and a `source.repin` record: both hashes, who reviewed the tasks against
// the text change, which tasks they read and which they did not. The signed file is never edited; a person freezes the
// draft with `cap unit-author --sign-off NAME`. Free: it reads files and makes no call.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { unitManifest } = require('./units.js');
const { readJsonFile } = require('./checkedjson.js');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/**
 * Writes the re-pinned draft of the signed baseline `fromFile`.
 * @param {object} o
 * @param {string} o.kind the unit kind
 * @param {string} o.name the unit name
 * @param {string} o.repo the tree (the head) whose unit text the draft is pinned to
 * @param {string} o.fromFile the signed baseline (not changed)
 * @param {string} o.reviewedBy the person who read the tasks against the text change
 * @param {string[]} o.reviewed ids of the tasks that person read; the other tasks are recorded as not reviewed
 * @param {string} o.out the baseline path the person will freeze to; the draft is written beside it as `.draft.json`
 * @returns {{ file: string, sha256: string, tasks: number, reviewed: number, version: number }}
 */
function repinBaseline({ kind, name, repo, fromFile, reviewedBy, reviewed, out }) {
  const by = String(reviewedBy ?? '').trim();
  if (!by) throw new Error('--reviewer needs the name of the person who read the tasks against the text change');
  if (!reviewed?.length) throw new Error('--reviewed needs at least one reviewed task id');
  const draftFile = out.replace(/\.json$/, '.draft.json');
  for (const f of [out, draftFile]) if (fs.existsSync(f)) throw new Error(`${f} already exists; nothing was changed`);
  const fromText = fs.readFileSync(fromFile, 'utf8');
  const from = readJsonFile(fromFile);
  const headSha = unitManifest({ repo, kind, name }).sha256;
  if (from.unit_sha256 === headSha) throw new Error(`the unit did not change since ${path.basename(fromFile)}; nothing to re-pin`);
  const ids = from.batches.flatMap((b) => b.tasks.map((t) => t.id));
  for (const id of reviewed) if (!ids.includes(id)) throw new Error(`the baseline has no task ${id}`);
  const { signedOffBy, signedOffAt, ...kept } = from.source ?? {};
  const version = (from.source?.version ?? 1) + 1;
  const draft = {
    ...from,
    unit_sha256: headSha,
    source: {
      ...kept,
      version,
      from: { file: path.basename(fromFile), sha256: sha256(fromText), signedOffBy: signedOffBy ?? null },
      repin: { fromUnitSha256: from.unit_sha256, toUnitSha256: headSha, reviewedBy: by, tasksReviewed: ids.filter((id) => reviewed.includes(id)), tasksNotReviewed: ids.filter((id) => !reviewed.includes(id)) },
    },
  };
  const text = `${JSON.stringify(draft, null, 2)}\n`;
  fs.mkdirSync(path.dirname(draftFile), { recursive: true });
  fs.writeFileSync(draftFile, text);
  return { file: draftFile, sha256: sha256(text), tasks: ids.length, reviewed: draft.source.repin.tasksReviewed.length, version };
}

module.exports = { repinBaseline };
