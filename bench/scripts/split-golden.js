// SPDX-License-Identifier: Apache-2.0
'use strict';

// Safety net for splitting the harness from the konductor corpus (BACKLOG B-035, B-036). It records what makes a stored
// result comparable: every task's content hash (content-lock), every task's input hashes (fixture, hidden, hiddenLib),
// the content-lock entries and the run `contentHash` of run-config.json. A change to any of them for a file nobody edited
// means a move broke identity.
//   node bench/scripts/split-golden.js            check the tree against bench/scripts/split-golden.json; exit 1 on a difference
//   node bench/scripts/split-golden.js --write    record the tree (after an intended task or fixture edit)
//   node bench/scripts/split-golden.js --bench-dir DIR   hash another bench directory

const fs = require('node:fs');
const path = require('node:path');
const { hashTree } = require('../runner/lib/runconfig.js');
const { loadTasks } = require('../runner/lib/tasks.js');
const { snapshotTaskInputs } = require('../runner/lib/task-inputs.js');
const contentLock = require('../scenarios/content-lock.js');

const BENCH_DIR = path.join(__dirname, '..');
const GOLDEN_FILE = path.join(__dirname, 'split-golden.json');
const RUN_DIRS = ['tasks', 'fixtures', 'suites', 'real'];

const sortedObject = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

// Every extra task directory any suite file declares, as absolute paths that exist.
function suiteExtraDirs(benchDir) {
  const suites = path.join(benchDir, 'suites');
  const dirs = new Set();
  if (fs.existsSync(suites)) {
    for (const f of fs.readdirSync(suites).filter((n) => n.endsWith('.json'))) {
      const j = JSON.parse(fs.readFileSync(path.join(suites, f), 'utf8'));
      if (Array.isArray(j.extraTasks)) j.extraTasks.forEach((d) => dirs.add(path.resolve(benchDir, d)));
    }
  }
  return [...dirs].filter((d) => fs.existsSync(d)).sort();
}

const lockFile = (benchDir) => path.join(benchDir, 'scenarios', 'content-lock.json');
const readLockFile = (benchDir) => (fs.existsSync(lockFile(benchDir)) ? JSON.parse(fs.readFileSync(lockFile(benchDir), 'utf8')) : {});

/** The identity facts of the bench tree at `benchDir`, with sorted keys so the JSON is stable. */
function snapshot(benchDir = BENCH_DIR) {
  const lock = readLockFile(benchDir);
  const rows = contentLock.compare(path.join(benchDir, 'scenarios'), lock.tasks ?? {});
  const tasks = loadTasks(benchDir, { extraDirs: suiteExtraDirs(benchDir) });
  return {
    contentHash: hashTree(benchDir, RUN_DIRS),
    dirHashes: Object.fromEntries(RUN_DIRS.map((d) => [d, hashTree(benchDir, [d])])),
    taskHashes: sortedObject(Object.fromEntries(rows.map((r) => [r.id, r.sha256]))),
    lockTasks: sortedObject(lock.tasks ?? {}),
    lockSpecProbes: sortedObject(lock.specProbes ?? {}),
    taskInputHashes: sortedObject(snapshotTaskInputs([...tasks.values()]).hashes()),
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One line per fact that differs, keyed like "taskHashes.<id>".
function diffMap(name, a, b) {
  const out = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!same(a[k], b[k])) out.push(`${name}.${k}: recorded ${JSON.stringify(a[k] ?? null)} now ${JSON.stringify(b[k] ?? null)}`);
  return out;
}

/** Messages naming every fact of `now` that differs from `golden`; [] when they are equal. */
function diffSnapshots(golden, now) {
  const out = golden.contentHash === now.contentHash ? [] : [`contentHash: recorded ${golden.contentHash} now ${now.contentHash}`];
  for (const key of ['dirHashes', 'taskHashes', 'lockTasks', 'lockSpecProbes', 'taskInputHashes']) out.push(...diffMap(key, golden[key] ?? {}, now[key] ?? {}));
  return out;
}

function main(argv) {
  const i = argv.indexOf('--bench-dir');
  const benchDir = i >= 0 ? path.resolve(argv[i + 1]) : BENCH_DIR;
  const now = snapshot(benchDir);
  if (argv.includes('--write')) {
    fs.writeFileSync(GOLDEN_FILE, `${JSON.stringify(now, null, 1)}\n`);
    console.log(`wrote ${GOLDEN_FILE}: ${Object.keys(now.taskHashes).length} task hash(es), ${Object.keys(now.taskInputHashes).length} input hash set(s)`);
    return 0;
  }
  const msgs = diffSnapshots(JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8')), now);
  for (const m of msgs) console.log(m);
  console.log(msgs.length ? `${msgs.length} identity fact(s) differ from split-golden.json` : 'ok: every task hash, lock entry and the run contentHash match split-golden.json');
  return msgs.length ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { snapshot, diffSnapshots, suiteExtraDirs, GOLDEN_FILE, RUN_DIRS };
