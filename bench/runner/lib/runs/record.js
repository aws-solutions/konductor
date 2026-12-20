// SPDX-License-Identifier: Apache-2.0
'use strict';

// The run record and the run index (bench/docs/run-record.md): the shapes, the checks and the small helpers every reader
// shares. A record is one run (one arm on one task, one repeat) as one JSON file; the schema is bench/schema/run-record.schema.json.
// Records hold no host path, no sign-in detail and no answer text. A reader fills what its source knows and leaves the
// rest null, never a guess.

const crypto = require('node:crypto');
const { validate, loadSchema } = require('../schema.js');

const RECORD_VERSION = 1;
const INDEX_VERSION = 1;
// The ends of the 1 to 5 judge scale: scripts/bench/lib/judge-scale.js SCORE_MIN and SCORE_MAX (run-index.test.js checks they match).
const SCORE_MIN = 1;
const SCORE_MAX = 5;
const REASON_MAX = 1200;

// What a record must never hold. Text from a judge is scrubbed with these before it is stored.
const HOST_PATH = /\/(?:home|var\/tmp|local)\/[^\s"'`)\]]*/g;
const KEY_TEXT = /\bAKIA[0-9A-Z]{12,}\b|\bsk-[A-Za-z0-9]{16,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
const KEY_TEST = new RegExp(KEY_TEXT.source); // KEY_TEXT is global (for replace), so it cannot be used with test
const FORBIDDEN_KEYS = new Set(['pid', 'pidStart', 'config', 'trial_uri', 'jobs_dir', 'env', 'credentials']);

const checkRecord = (rec) => validate(loadSchema('run-record'), rec);
const checkIndex = (idx) => validate(loadSchema('run-index'), idx);

/** A full record with every field at "not known"; a reader overrides what its source holds. */
function newRecord(over) {
  return {
    schema: 'bench-run-record', version: RECORD_VERSION, id: '', study: '', source: 'runner', task: { id: '', group: null }, arm: '', rep: null,
    status: 'unknown', model: null, time_ms: null, turns: null, model_calls: null,
    cost: { credits: null, usd: null, usd_source: 'not-recorded' }, tools: { calls: null, errors: null },
    skills: { recorded: false, loaded: [] }, outcome: { pass: null, score: null, label: null, checks_passed: null, checks_total: null },
    judgments: [], agreement: [], files: {}, notes: [], ...over,
  };
}

/** `text` with host paths and key-like strings replaced, cut to `max` characters. */
function scrubText(text, max = REASON_MAX) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(HOST_PATH, '[host path]').replace(KEY_TEXT, '[key]');
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Every place in `value` that holds a host path, a key-like string or a forbidden key name. Empty when the value is clean. */
function leaks(value, at = '$') {
  if (typeof value === 'string') return /\/(?:home|var\/tmp|local)\//.test(value) || KEY_TEST.test(value) ? [at] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => leaks(v, `${at}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => (FORBIDDEN_KEYS.has(k) ? [`${at}.${k}`] : leaks(v, `${at}.${k}`)));
  }
  return [];
}

/** A file name for a record id: safe characters only, and a short hash so two ids never share a name. */
function fileNameOf(id) {
  const hash = crypto.createHash('sha1').update(id).digest('hex').slice(0, 8);
  return `${id.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 150)}-${hash}.json`;
}

/** `n` rounded to `digits` decimals, or null when it is not a finite number. */
const round = (n, digits = 6) => (Number.isFinite(n) ? Math.round(n * 10 ** digits) / 10 ** digits : null);

/** Per scale and reading: how many seats scored, and the gap between the highest and lowest score (points on the judge scale). */
function agreementOf(judgments) {
  const groups = new Map();
  for (const j of judgments) {
    if (j.status !== 'valid' || !Number.isFinite(j.score)) continue;
    const key = `${j.scale}\u0000${j.reading ?? ''}`;
    if (!groups.has(key)) groups.set(key, { scale: j.scale, reading: j.reading, scores: [] });
    groups.get(key).scores.push(j.score);
  }
  return [...groups.values()].map((g) => ({
    scale: g.scale, reading: g.reading, seats: g.scores.length, spread: g.scores.length > 1 ? round(Math.max(...g.scores) - Math.min(...g.scores)) : null,
  }));
}

/** Sort key: records and rows come out in one order whatever order the files were read in. */
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

module.exports = { RECORD_VERSION, INDEX_VERSION, SCORE_MIN, SCORE_MAX, checkRecord, checkIndex, newRecord, scrubText, leaks, fileNameOf, round, agreementOf, byId };
