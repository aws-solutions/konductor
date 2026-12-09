// SPDX-License-Identifier: Apache-2.0
'use strict';

// Shared helpers for the real-repository track: manifest access, cache layout, git calls that only
// read the local cache, and the content hash of a materialized tree. Nothing here touches the network;
// fetch.js is the only module that does.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const REAL_DIR = __dirname;
const BENCH_DIR = path.resolve(REAL_DIR, '..');
const REPO_ROOT = path.resolve(BENCH_DIR, '..');
// The manifest and the p2p lists are pack data; real/ holds only the tools.
const REAL_DATA_DIR = require('../runner/lib/paths.js').layout(BENCH_DIR).realData;
const MANIFEST_FILE = path.join(REAL_DATA_DIR, 'manifest.json');
const P2P_DIR = path.join(REAL_DATA_DIR, 'p2p');
// The per-user state directory the bench scripts use (scripts/state-dir.sh), so the cache survives a /tmp cleanup and
// a run, its judge and its recheck all find it without BENCH_REAL_CACHE. The old shared /tmp default is no longer
// read (DEBT #21-legacy): a host that only has it fetches again with real/fetch.js.
const STATE_HOME = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
const DEFAULT_CACHE = path.join(STATE_HOME, 'konductor-bench', 'realrepos');
const defaultCache = () => DEFAULT_CACHE;
const ANSWER_KEY = '.bench-answer-key.md';
const SHA_RE = /^[0-9a-f]{40}$/;

const realOrSelf = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// The cache holds upstream objects, including the fix. It must live outside the repository.
function resolveCache(arg) {
  const raw = arg || process.env.BENCH_REAL_CACHE || defaultCache();
  let dir = path.resolve(raw);
  let probe = dir;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const resolved = path.join(realOrSelf(probe), path.relative(probe, dir));
  const root = realOrSelf(REPO_ROOT);
  if (resolved === root || resolved.startsWith(root + path.sep)) {
    throw new Error(`cache directory ${dir} is inside the repository; choose a path outside ${root}`);
  }
  return dir;
}

function loadManifest(file = MANIFEST_FILE) {
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(m.tasks)) throw new Error(`${file}: "tasks" must be an array`);
  return m;
}

// PASS_TO_PASS is kept as a count, a hash of the sorted ids and a gzip list file next to the manifest, so
// the manifest stays small. The hash is over the plain text, not the gzip bytes.
const p2pText = (ids) => `${[...ids].sort().join('\n')}\n`;
const p2pHash = (ids) => crypto.createHash('sha256').update(p2pText(ids)).digest('hex');

function writeP2p(id, ids, dir = P2P_DIR) {
  fs.mkdirSync(dir, { recursive: true });
  const file = `${id}.txt.gz`;
  fs.writeFileSync(path.join(dir, file), zlib.gzipSync(Buffer.from(p2pText(ids)), { level: 9 }));
  return { count: ids.length, sha256: p2pHash(ids), file };
}

// Returns the PASS_TO_PASS ids of an entry. Throws when the list file is missing or differs from the pinned hash.
function loadP2p(entry, dir = P2P_DIR) {
  const p = entry.passToPass;
  if (Array.isArray(p)) return p;
  const file = path.join(dir, p.file);
  if (!fs.existsSync(file)) throw new Error(`${entry.id}: PASS_TO_PASS list file is missing: ${file}`);
  const ids = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean);
  if (ids.length !== p.count || p2pHash(ids) !== p.sha256) throw new Error(`${entry.id}: PASS_TO_PASS list differs from the manifest pin (count ${ids.length}, expected ${p.count})`);
  return ids;
}

function findEntry(manifest, id) {
  const e = manifest.tasks.find((t) => t.id === id);
  if (!e) throw new Error(`no manifest entry "${id}"`);
  return e;
}

const entryPaths = (cache, id) => ({ root: path.join(cache, id), gitDir: path.join(cache, id, 'repo.git'), base: path.join(cache, id, 'base') });

// Local-only git call. Network access is never needed here, so a missing object is an error, not a fetch.
function git(gitDir, args, opts = {}) {
  const r = spawnSync('git', ['--git-dir', gitDir, ...args], {
    encoding: opts.binary ? null : 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', ...(opts.env || {}) },
    input: opts.input,
  });
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error(`git ${args.join(' ')} failed (exit ${r.status}): ${String(r.stderr || '').trim().split('\n').slice(-5).join(' | ')}`);
  }
  return opts.allowFail ? r : r.stdout;
}

function listFiles(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (r === ANSWER_KEY) continue;
    if (e.isDirectory()) out.push(...listFiles(dir, r));
    else out.push(r);
  }
  return out.sort();
}

// sha256 over `path NUL kind NUL digest LF` for each file in path order; kind is f, x or l (symlink).
function hashTree(dir) {
  const files = listFiles(dir);
  const h = crypto.createHash('sha256');
  for (const f of files) {
    const full = path.join(dir, f);
    const st = fs.lstatSync(full);
    const kind = st.isSymbolicLink() ? 'l' : (st.mode & 0o111 ? 'x' : 'f');
    const body = kind === 'l' ? Buffer.from(fs.readlinkSync(full)) : fs.readFileSync(full);
    h.update(f).update('\0').update(kind).update('\0').update(crypto.createHash('sha256').update(body).digest('hex')).update('\n');
  }
  return { sha256: h.digest('hex'), files };
}

// A path in the PR's diff is a test path when it sits in a tests directory or has a test file name.
const TEST_PATH = /(^|\/)(tests?|__tests__|spec)\/|(^|\/)test_[^/]*$|_test\.(py|js|mjs|cjs|ts)$|\.(test|spec)\.(js|mjs|cjs|ts)$/;
const isTestPath = (p) => TEST_PATH.test(p);

// The PR's net change to everything that is not a test file, as a patch against the base tree.
function fixPatch(gitDir, entry) {
  const names = git(gitDir, ['diff', '--name-only', '-z', entry.baseSha, entry.mergeSha]).split('\0').filter(Boolean);
  const skip = new Set(entry.testFiles);
  const files = names.filter((n) => !skip.has(n));
  if (!files.length) return { patch: '', files };
  return { patch: git(gitDir, ['diff', '--binary', entry.baseSha, entry.mergeSha, '--', ...files]), files };
}

// Wraps a shell command so it runs without any network: a new user and network namespace, loopback up.
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
function netlessWrap(cmd) {
  return { file: 'unshare', args: ['--user', '--map-root-user', '--net', 'sh', '-c', 'ip link set lo up >/dev/null 2>&1; exec sh -c "$1"', 'sh', cmd] };
}

function netlessAvailable() {
  const r = spawnSync('unshare', ['--user', '--map-root-user', '--net', 'true'], { encoding: 'utf8' });
  return r.status === 0;
}

module.exports = {
  REAL_DIR, BENCH_DIR, REPO_ROOT, MANIFEST_FILE, P2P_DIR, DEFAULT_CACHE, ANSWER_KEY, SHA_RE,
  resolveCache, loadManifest, findEntry, writeP2p, loadP2p, p2pHash, entryPaths, git, listFiles, hashTree, isTestPath, netlessWrap, netlessAvailable, shq, fixPatch,
};
