// SPDX-License-Identifier: Apache-2.0
'use strict';

// The task pack manifest, bench-pack.json at the pack root (not suites/pack.json, which is a suite file). It names the
// pack, gives it a semver version and a hash of its folders, and records each task's version so the bump rule can be
// checked: major when a task is removed or a task version goes down, minor when a task is added or a task version goes up,
// patch for anything else that moves the hash (bookkeeping, non-task files). The hash is provenance. Runs compare through
// the per-task taskInputHashes in run-config.json (docs/method.md).
// A pack without a manifest (an outside folder) still runs; its run record has null pack fields.

const fs = require('node:fs');
const path = require('node:path');
const { validate, loadSchema } = require('./schema.js');
const { hashTrees } = require('./runconfig.js');
const { layout, resolvePackRoot, MANIFEST_NAME } = require('./paths.js');

const SCHEMA_VERSION = 1;
const RANK = { patch: 1, minor: 2, major: 3 };

const manifestFile = (root) => path.join(root, MANIFEST_NAME);

/** The manifest of the pack at `root`, or null when it has none. Throws on JSON that does not parse. */
function readManifest(root) {
  const file = manifestFile(root);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** Hash over the relative paths and bytes of the `include` folders of `root` (the same walk as the run contentHash). */
const packSha256 = (root, include) => hashTrees([...include].sort().map((d) => [root, d]));

const parse = (v) => v.split('.').map(Number);

/** 'major', 'minor', 'patch' or null: how far `to` is above `from` (a semver string), or 'down' when it is lower. */
function bumpLevel(from, to) {
  const [a, b] = [parse(from), parse(to)];
  for (const [i, kind] of [[0, 'major'], [1, 'minor'], [2, 'patch']]) {
    if (b[i] > a[i]) return kind;
    if (b[i] < a[i]) return 'down';
  }
  return null;
}

/** The smallest bump the change from task versions `before` to `after` ({ id: version }) calls for. */
function bumpKind(before, after) {
  const ids = Object.keys(before);
  if (ids.some((id) => !(id in after) || after[id] < before[id])) return 'major';
  if (Object.keys(after).some((id) => !(id in before) || after[id] > before[id])) return 'minor';
  return 'patch';
}

/** { id: version } from the content-lock file the manifest names; {} when it names none or the file is missing. */
function taskVersionsOf(root, contentLock) {
  const file = contentLock ? path.join(root, contentLock) : null;
  if (!file || !fs.existsSync(file)) return {};
  const tasks = JSON.parse(fs.readFileSync(file, 'utf8')).tasks ?? {};
  return Object.fromEntries(Object.entries(tasks).map(([id, e]) => [id, e.version]));
}

/** Problems with the manifest at `root` (schema, folders, hash); [] when it is sound. A pack with no manifest has none to check. */
function checkPack(root) {
  const m = readManifest(root);
  if (!m) return [`no ${MANIFEST_NAME} in ${root}`];
  const errors = validate(loadSchema('bench-pack'), m);
  if (errors.length) return errors;
  if (m.schema > SCHEMA_VERSION) return [`${MANIFEST_NAME}: schema ${m.schema} is newer than this harness knows (${SCHEMA_VERSION})`];
  const missing = m.include.filter((d) => !fs.existsSync(path.join(root, d)));
  if (missing.length) return [`${MANIFEST_NAME}: included folder(s) missing: ${missing.join(', ')}`];
  const now = packSha256(root, m.include);
  return now === m.packSha256 ? [] : [`${MANIFEST_NAME}: packSha256 ${m.packSha256.slice(0, 12)} differs from the folders (${now.slice(0, 12)}); run: node bench/bench.js pack write --pack ${root} --version <next>`];
}

// Throws unless `version` is a high enough bump over the recorded manifest for the change that moved the hash.
function requireBump(old, version, sha, taskVersions) {
  const level = bumpLevel(old.version, version);
  if (level === 'down') throw new Error(`version ${version} is below the recorded ${old.version}`);
  if (sha === old.packSha256) return;
  if (level === null) throw new Error(`packSha256 moved but the version did not (${old.version}); bump it`);
  const need = old.taskVersions && Object.keys(taskVersions).length ? bumpKind(old.taskVersions, taskVersions) : 'patch';
  if (RANK[level] < RANK[need]) throw new Error(`a task was ${need === 'major' ? 'removed or went down in version' : 'added or bumped'}: this needs a ${need} bump over ${old.version}, not ${version}`);
}

/** Writes bench-pack.json for `root` and returns it. With a manifest already there, the bump rule applies to `version`. */
function writePack(root, { name, version, include, contentLock }) {
  const old = readManifest(root);
  const inc = include ?? old?.include;
  const lockFile = contentLock ?? old?.contentLock;
  const sha = packSha256(root, inc);
  const taskVersions = taskVersionsOf(root, lockFile);
  if (old) requireBump(old, version, sha, taskVersions);
  const manifest = {
    schema: SCHEMA_VERSION, name: name ?? old?.name, version, packSha256: sha, include: inc,
    ...(lockFile ? { contentLock: lockFile, taskVersions } : {}), ...(old?.needs ? { needs: old.needs } : {}),
  };
  fs.writeFileSync(manifestFile(root), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** { packName, packVersion, packSha256 } for run-config.json and verdict records; nulls without a manifest. The hash is of the folders now, not the recorded one. */
function packRecord(root) {
  const m = readManifest(root);
  if (!m) return { packName: null, packVersion: null, packSha256: null };
  return { packName: m.name, packVersion: m.version, packSha256: packSha256(root, m.include) };
}

const live = new Map();
/** packRecord of the pack in use (layout().packRoot), hashed once per process: a record or a run states which corpus it rests on. */
function livePackRecord() {
  const root = layout().packRoot;
  if (!live.has(root)) live.set(root, packRecord(root));
  return live.get(root);
}

module.exports = { readManifest, packSha256, checkPack, writePack, bumpKind, bumpLevel, resolvePackRoot, packRecord, livePackRecord, MANIFEST_NAME };
