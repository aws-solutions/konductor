// SPDX-License-Identifier: Apache-2.0
'use strict';

// The one place that knows where the harness and the task pack sit (B-035, B-036). Harness code asks `layout()` for a
// path and never joins 'tasks', 'fixtures', 'suites' or 'scenarios' onto the bench directory itself; a test guards that.
// The pack root is --pack, else bench/packs/konductor, else the bench directory itself (the layout of a checkout from before
// the corpus moved into the pack).

const fs = require('node:fs');
const path = require('node:path');

const BENCH_DIR = path.join(__dirname, '..', '..');
// Where a pack lives when the corpus has moved; mapRecordedPath looks here before the legacy folder.
const DEFAULT_PACK_DIR = path.join('packs', 'konductor');

// The folders of the konductor corpus: step 5 moves them into the pack. Harness folders (runner, report, cap ...) are not here; `real` is the pack's real-repository data, the tools stay in bench/real.
const CORPUS_DIRS = Object.freeze([
  'tasks', 'fixtures', 'suites', 'scenarios', 'complex', 'e2e', 'refs', 'refs-tail', 'refs-split', 'probes', 'rootcause', 'sdlc',
  'canary-layers', 'variants', 'spec-probes', 'skilleval', 'real',
]);
// Under tasks/: what the agent must never read.
const TASK_SECRETS = Object.freeze(['hidden', 'partials', 'solutions', 'stubs']);

const MANIFEST_NAME = 'bench-pack.json';
// The pack root --pack named for this process. The entry sets it from argv before any other module loads, because
// several modules read their pack paths when they load.
let packOverride = null;
const usePackRoot = (dir) => { packOverride = dir ? path.resolve(dir) : null; };

/** Applies `--pack DIR` of a bench command line (`pack check|hash|write` take it as their own flag). Returns argv without it. */
function applyPackFlag(argv) {
  const i = argv.indexOf('--pack');
  // `scenarios pilot-table --pack DIR` already means a scenarios folder of its own.
  if (i < 0 || argv[0] === 'pack' || (argv[0] === 'scenarios' && argv[1] === 'pilot-table') || !argv[i + 1]) return argv;
  usePackRoot(argv[i + 1]);
  return [...argv.slice(0, i), ...argv.slice(i + 2)];
}

/**
 * The pack root: `pack` (a --pack value) when given, else <bench>/packs/konductor when it has a manifest, else the bench
 * directory itself (the legacy layout, which every checkout from before the split has).
 */
function resolvePackRoot(benchDir, pack = null) {
  if (pack) {
    const dir = path.resolve(pack);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`--pack directory not found: ${dir}`);
    return dir;
  }
  const dflt = path.join(benchDir, DEFAULT_PACK_DIR);
  return fs.existsSync(path.join(dflt, MANIFEST_NAME)) ? dflt : benchDir;
}

/**
 * Where everything sits for a bench directory and a pack root (default: --pack, then packs/konductor, then the bench directory).
 * `hashParts` are the (root, dir) pairs of the run contentHash, in the order run-config.json has always hashed them.
 * `hiddenLib` and `real` are harness folders: the shared hidden-test helpers stay in scenarios/lib/hidden (outside packs use them)
 * and real/ holds only the tools of the real-repository track. Its data (manifest.json, p2p/) is `realData`, in the pack
 * (`real` in the legacy layout), and is the `real` part of the run contentHash (run-config `contentHashSchema` 2).
 */
function layout(benchDir = BENCH_DIR, packRoot = resolvePackRoot(benchDir, packOverride)) {
  const at = (...p) => path.join(packRoot, ...p);
  const dir = (name) => {
    if (!CORPUS_DIRS.includes(name)) throw new Error(`paths: "${name}" is not a corpus folder`);
    return at(name);
  };
  const real = path.join(benchDir, 'real');
  const realData = at('real');
  const hiddenLib = path.join(benchDir, 'scenarios', 'lib', 'hidden');
  return {
    benchDir, packRoot, dir, real, realData, hiddenLib,
    tasks: at('tasks'), fixtures: at('fixtures'), suites: at('suites'), scenarios: at('scenarios'), specProbes: at('spec-probes'),
    lockFile: at('scenarios', 'content-lock.json'),
    hiddenTasks: at('tasks', 'hidden'),
    suiteFile: (name) => at('suites', `${name}.json`),
    hashParts: [[packRoot, 'tasks'], [packRoot, 'fixtures'], [packRoot, 'suites'], [packRoot, 'real']],
    // Everything under the bench directory the agent must never read, then each extra tasks directory (already resolved by the caller).
    mask: (extraDirs = []) => [at('fixtures'), real, ...(realData === real ? [] : [realData]), ...TASK_SECRETS.map((d) => at('tasks', d)), hiddenLib, ...extraDirs],
  };
}

// An old corpus folder (bench/e2e, bench/tasks) now holds only stubs of moved scripts, so it carries no task file: it is not a task folder.
const holdsOnlyStubs = (dir) => fs.statSync(dir).isDirectory() && !fs.readdirSync(dir).some((f) => f.endsWith('.json'));

/**
 * A corpus path inside another checkout of the repository (a pinned worktree that ops scripts read): `rel` is the path under the
 * pack (`e2e`, `scenarios/t1`, `fixtures`), `more` joins on after it. A checkout from after the move holds it in bench/packs/konductor, one
 * from before in bench/; when neither has it the pack path comes back, for the error message.
 */
function inCheckout(repoRoot, rel, ...more) {
  const pack = path.join(repoRoot, 'bench', DEFAULT_PACK_DIR, rel);
  const old = path.join(repoRoot, 'bench', rel);
  return path.join(fs.existsSync(pack) || !fs.existsSync(old) ? pack : old, ...more);
}

const warnedOnce = new Set();
const defaultWarn = (m) => console.error(m);

/**
 * A path recorded in an old run or study (run-config extraTasks, a cap study's settings.benchDir and extraTasks) whose
 * directory no longer exists (a removed worktree, or a corpus that moved): the same folder under the live bench directory.
 * A path that exists, has no `bench` segment or has no live twin comes back unchanged. Each mapping is logged once.
 */
function mapRecordedPath(p, benchDir = BENCH_DIR, { warn = defaultWarn } = {}) {
  const isBenchRoot = typeof p === 'string' && p.endsWith('/bench');
  // A bench directory holds folders, not task files, so only a corpus folder inside it can be a stub-only one.
  if (typeof p !== 'string' || (fs.existsSync(p) && (isBenchRoot || !holdsOnlyStubs(p)))) return p;
  const cut = isBenchRoot ? p.length - '/bench'.length : p.lastIndexOf('/bench/');
  if (cut < 0) return p;
  const rest = p.slice(cut + '/bench'.length).replace(/^\//, '');
  const found = rest === '' ? benchDir : [path.join(benchDir, DEFAULT_PACK_DIR, rest), path.join(benchDir, rest)].find((c) => fs.existsSync(c));
  if (!found) return p;
  if (!warnedOnce.has(p)) { warnedOnce.add(p); warn(`bench: recorded path ${p} is gone; using ${found}`); }
  return found;
}

/**
 * A cap study's saved `settings` (benchDir, extraTasks) with each gone path mapped to the live bench directory. The saved
 * object is not changed, so a later write of the study keeps what was recorded.
 */
function mapRecordedSettings(settings, { warn, liveBenchDir = BENCH_DIR } = {}) {
  const opts = warn ? { warn } : {};
  const out = { ...settings };
  if (typeof settings.benchDir === 'string') out.benchDir = mapRecordedPath(settings.benchDir, liveBenchDir, opts);
  if (Array.isArray(settings.extraTasks)) out.extraTasks = settings.extraTasks.map((d) => mapRecordedPath(d, out.benchDir ?? liveBenchDir, opts));
  return out;
}

// What a run's contentHash covers, recorded as run-config `contentHashSchema`. Absent or 1: tasks, fixtures, suites and the
// whole real/ folder (tools and data). 2: tasks, fixtures, suites and the pack's real data (manifest.json, p2p/) only.
const CONTENT_HASH_SCHEMA = 2;

module.exports = { CONTENT_HASH_SCHEMA, layout, resolvePackRoot, usePackRoot, applyPackFlag, MANIFEST_NAME, inCheckout, mapRecordedPath, mapRecordedSettings, CORPUS_DIRS, TASK_SECRETS, BENCH_DIR, DEFAULT_PACK_DIR };
