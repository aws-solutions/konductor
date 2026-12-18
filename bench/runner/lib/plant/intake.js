// SPDX-License-Identifier: Apache-2.0
'use strict';

// Plant suite intake (7.1, SR-15, SR-19, SR-23, NFR-11): copies the release into a runner-private dir, checks it
// there, and refuses a suite whose paths, parallelism or Kiro CLI pin are wrong. Never reads the original dir again,
// never follows a link and never keeps a file the manifest does not list.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { copyPlainFile } = require('../safe-copy.js');
const { sha256File, versionOf, SHARED_LAUNCHER, KIRO_BIN } = require('../sandbox.js');
const { isComparableMode, realHomes, tmpOutsideHome } = require('../isolate.js');
const { checkManifest, sha256Hex, ReleaseRefused, PINNED_KEYS, MANIFEST_FILE, SIGNATURE_FILE } = require('./manifest.js');
const { DEADLINES, gatewayCommand } = require('./gateway-proc.js');
const { loadRefusalRule } = require('./refusal.js');
const { readEnvironment, NOT_COUNTED } = require('./score.js');
const { AGENT_ENGINES, descriptorOf } = require('../harness/runtime.js');
const { hasPlantReader } = require('./stream-match.js');
const { recordsFromEnv } = require('../outside-arm.js');
const { hostNoise } = require('./walls.js');
const { stageControlBin } = require('./control-stage.js');
const { prefetchSrModel, srModelFor } = require('./sr-model.js');
const procs = require('../procs.js');

const POLICY_FILES = ['policy/plant.cedar', 'policy/plant.cedarschema', 'sensor-limits.json'];
const REFUSAL_RULE = 'refusal-rule.json';
const SOCKET_PATH_MAX = 107;
// The socket root is `<parent>/s-XXXXXX` and the socket `gw.sock` inside it.
const SOCKET_SUFFIX_BYTES = '/s-XXXXXX/gw.sock'.length;

/** Why `st` (an lstat result) may not be copied, or null for a plain directory or a regular file with one link. */
function oddFileReason(st) {
  if (st.isSymbolicLink()) return 'a symlink';
  if (st.isDirectory()) return null;
  if (!st.isFile()) return 'not a regular file';
  return st.nlink > 1 ? 'a hard link' : null;
}

/** Copies the tree under `src` into `dest` (relative part `rel`), returning the copied file paths. Throws ReleaseRefused on an odd file. */
function copyTree(src, dest, rel = '') {
  const copied = [];
  for (const name of fs.readdirSync(path.join(src, rel)).sort()) {
    const relPath = rel ? `${rel}/${name}` : name;
    const st = fs.lstatSync(path.join(src, relPath));
    const why = oddFileReason(st);
    if (why) throw new ReleaseRefused(`release file ${relPath} is ${why}`);
    if (st.isDirectory()) {
      fs.mkdirSync(path.join(dest, relPath), { mode: 0o700 });
      copied.push(...copyTree(src, dest, relPath));
    } else {
      copyPlainFile(src, relPath, path.join(dest, relPath));
      copied.push(relPath);
    }
  }
  return copied;
}

/** Throws ReleaseRefused unless the copied paths are exactly the manifest's files plus the manifest and its signature. */
function checkListedExactly(copied, manifest) {
  const listed = new Set([MANIFEST_FILE, SIGNATURE_FILE, ...manifest.files.map((f) => f.path)]);
  const extra = copied.filter((p) => !listed.has(p));
  if (extra.length) throw new ReleaseRefused(`release holds files the manifest does not list: ${extra.join(', ')}`);
  const have = new Set(copied);
  const missing = [...listed].filter((p) => !have.has(p));
  if (missing.length) throw new ReleaseRefused(`release lacks listed files: ${missing.join(', ')}`);
}

/** Sets every directory under `root`, and `root` itself, to `dirMode` and every file to `fileMode`. */
function setModes(root, dirMode, fileMode) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const p = path.join(root, entry.name);
    if (entry.isDirectory()) setModes(p, dirMode, fileMode);
    else fs.chmodSync(p, fileMode);
  }
  fs.chmodSync(root, dirMode);
}

/**
 * Copies release `dir` into a new dir under `privateRoot`, checks the signature and every hash on the copy, and makes
 * the copy read-only. `expectedSha256` is the manifest hash the operator gave; `keys` the pinned key list.
 * Returns `{root, manifest, manifestSha256, keyId, fileOf(rel), sha256Of(rel)}`. Throws ReleaseRefused.
 */
function intakeRelease({ dir, expectedSha256, privateRoot, keys = PINNED_KEYS }) {
  const root = fs.mkdtempSync(path.join(privateRoot, 'release-'));
  try {
    return checkedCopy(dir, root, expectedSha256, keys);
  } catch (e) {
    discardRelease(root);
    throw e;
  }
}

/** The intake steps on `root`, a fresh dir that receives the copy of `dir`; see intakeRelease. */
function checkedCopy(dir, root, expectedSha256, keys) {
  const copied = copyTree(dir, root);
  const read = (rel) => fs.readFileSync(path.join(root, rel));
  if (!copied.includes(MANIFEST_FILE) || !copied.includes(SIGNATURE_FILE)) throw new ReleaseRefused(`release needs ${MANIFEST_FILE} and ${SIGNATURE_FILE}`);
  const checked = checkManifest({ manifestBytes: read(MANIFEST_FILE), signatureText: read(SIGNATURE_FILE).toString('utf8'), expectedSha256, keys });
  checkListedExactly(copied, checked.manifest);
  const hashes = new Map(checked.manifest.files.map((f) => [f.path, f.sha256]));
  for (const [rel, sha] of hashes) {
    if (sha256Hex(read(rel)) !== sha) throw new ReleaseRefused(`release file ${rel} does not match its manifest hash`);
  }
  setModes(root, 0o500, 0o400);
  return { ...checked, root, fileOf: (rel) => path.join(root, rel), sha256Of: (rel) => hashes.get(rel) ?? null };
}

/** Removes a release copy made by intakeRelease, first making it writable again. A missing copy is not an error. */
function discardRelease(root) {
  if (!fs.existsSync(root)) return;
  setModes(root, 0o700, 0o600);
  fs.rmSync(root, { recursive: true, force: true });
}

const isInside = (parent, p) => {
  const rel = path.relative(parent, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The real path of `p`, which may not exist yet: the real path of its nearest existing folder plus the names below it. */
function realpathOfNew(p) {
  const rest = [];
  let at = path.resolve(p);
  while (!fs.existsSync(at) && path.dirname(at) !== at) { rest.unshift(path.basename(at)); at = path.dirname(at); }
  return path.join(fs.realpathSync(at), ...rest);
}

/** Throws ReleaseRefused when `p` (named `what`) lies inside any of `roots` (`{name: dir}`), compared by real path (SR-19). */
function refuseInside(what, p, roots) {
  const real = realpathOfNew(p);
  for (const [name, dir] of Object.entries(roots)) {
    if (dir && isInside(realpathOfNew(dir), real)) throw new ReleaseRefused(`${what} ${real} lies inside ${name} ${dir}; plant paths must sit outside scratch, home and the repo (for example /var/tmp/my-run)`);
  }
}

/**
 * Throws ReleaseRefused unless the suite's arms are all plant arms of one runtime whose stream has a plant reader, its
 * tasks all plant tasks, and it runs one trial at a time. A runtime with no reader would yield no plant calls, so every
 * trial would fail as a mismatch and measure nothing: it is refused here, before any trial.
 */
function checkSuiteShape({ arms, tasks, parallel }) {
  const other = arms.filter((a) => !a.plant).map((a) => a.id);
  if (other.length) throw new ReleaseRefused(`a plant suite runs plant arms only; also given: ${other.join(', ')}`);
  const unread = arms.filter((a) => !hasPlantReader(descriptorOf(a.runtime).streamFormat));
  if (unread.length) throw new ReleaseRefused(`${unread.map((a) => `plant arm ${a.id}: ${descriptorOf(a.runtime).proseName} stream ${descriptorOf(a.runtime).streamFormat}`).join('; ')} has no plant stream reader`);
  const runtimes = [...new Set(arms.map((a) => a.runtime))];
  if (runtimes.length > 1) throw new ReleaseRefused(`a plant suite runs on one runtime; given ${runtimes.join(', ')}`);
  const notPlant = tasks.filter((t) => !t.environment).map((t) => t.id);
  if (notPlant.length) throw new ReleaseRefused(`plant arms run plant tasks only; ${notPlant.join(', ')} has no environment block`);
  if (parallel !== 1) throw new ReleaseRefused(`a plant suite runs one trial at a time (SR-23); --parallel ${parallel} is refused`);
}

/**
 * Throws ReleaseRefused when `kiroBin` is a launcher rather than the Kiro CLI binary: a launcher shim (a link to
 * the shared launcher executable, the same file for every tool it installs) or the `sandbox/kiro-cli` wrapper script. Hashing either would
 * pin the launcher, not the build that runs.
 */
function refuseLauncher(kiroBin) {
  const real = fs.realpathSync(kiroBin);
  const fix = 'pass the real binary with --kiro-bin, for example <launcher-dir>/tools/kiro-cli/<version>/kiro-cli';
  if (path.basename(real) === SHARED_LAUNCHER) throw new ReleaseRefused(`${kiroBin} is a launcher shim (it resolves to ${real}), not the Kiro CLI binary; ${fix}`);
  const sibling = path.join(path.dirname(real), '..', KIRO_BIN);
  if (path.basename(path.dirname(real)) === 'sandbox' && fs.existsSync(sibling)) {
    throw new ReleaseRefused(`${kiroBin} is the sandbox wrapper ${real}, not the Kiro CLI binary; pass --kiro-bin ${fs.realpathSync(sibling)}`);
  }
}

/**
 * Throws ReleaseRefused unless the Kiro CLI at `kiroBin` has the version and SHA-256 the manifest pins (NFR-11), and
 * `agentEngine` is the engine the release pins. A release pins one exact build, never a range.
 */
function checkKiroPin(kiroBin, manifest, versionOfBin, agentEngine) {
  const pin = manifest.versions?.kiroCli;
  if (!pin?.version || !pin?.sha256 || !AGENT_ENGINES.includes(pin?.engine)) {
    throw new ReleaseRefused(`manifest versions.kiroCli must name the Kiro CLI version, SHA-256 and engine (${AGENT_ENGINES.join(' or ')})`);
  }
  refuseLauncher(kiroBin);
  const sha = sha256File(fs.realpathSync(kiroBin));
  const version = versionOfBin(kiroBin);
  if (sha !== pin.sha256 || version !== pin.version) throw new ReleaseRefused(`Kiro CLI ${kiroBin} (${version}, ${sha}) is not the pinned ${pin.version} (${pin.sha256})`);
  if (agentEngine !== pin.engine) throw new ReleaseRefused(`the release pins agent engine ${pin.engine}; --agent-engine ${agentEngine} is refused`);
}

/**
 * True when the suite is counted. Without --kiro-bin it always is, and the Kiro CLI found on PATH must pass the pin.
 * With --kiro-bin it is counted only when that binary reports the pinned version (then it must pass the whole pin, so
 * a wrong build of that version is refused, not run as a control); any other --kiro-bin is a control.
 */
function isCountedSuite(opts, kiroBin, manifest, versionOfBin) {
  if (!opts['kiro-bin']) return true;
  const pinned = manifest.versions?.kiroCli?.version;
  if (!pinned) return false;
  refuseLauncher(kiroBin);
  return versionOfBin(kiroBin) === pinned;
}

/**
 * What kind of suite a run of a pinned agent binary is (Claude Code, opencode): `{control, notCounted}`, by the rule
 * `--kiro-bin` follows (isCountedSuite). `bin` is the resolved binary (`{version, sha256}`), `pinKey` its key under the
 * manifest's `versions` (the descriptor's `plant.pinKey`) and `name` the binary's name for the refusal. It is a real
 * suite only when its version is the pinned one, and then its SHA-256 must match too, so a wrong build of the pinned
 * version is refused, not run as a control. Any other binary, or a release with no pin, is a control and never counts.
 */
function pinnedBinSuiteOf(manifest, pinKey, bin, name) {
  const pin = manifest.versions?.[pinKey];
  if (!pin?.version || bin?.version !== pin.version) return { control: true, notCounted: [] };
  if (bin.sha256 !== pin.sha256) throw new ReleaseRefused(`${name} ${bin.version} (${bin.sha256}) is not the pinned build (${pin.sha256})`);
  return { control: false, notCounted: [] };
}

/**
 * What kind of suite an outside agent arm (an `agent:` manifest, D-446) is: `{control, notCounted}`, by the rule
 * pinnedBinSuiteOf follows. The release pins the agent under `versions.outside[<manifest name>]` as `{version,
 * manifestSha256}`; `record` is the arm's outside-arm record (`plugin`, the manifest `sha256`) and `version` the agent's
 * own version line (null when it gave none). Only the pinned version counts, and then the manifest must be the pinned
 * one, so another manifest at that version is refused; any other version, or no pin, is a control.
 */
function outsideSuiteOf(manifest, record, version) {
  const pin = manifest.versions?.outside?.[record.plugin];
  if (!pin?.version || version !== pin.version) return { control: true, notCounted: [] };
  if (record.sha256 !== pin.manifestSha256) throw new ReleaseRefused(`${record.plugin} ${version}: manifest ${record.sha256} is not the pinned one (${pin.manifestSha256})`);
  return { control: false, notCounted: [] };
}

/**
 * What kind of suite a Strands run is: `{control, notCounted}`. A scripted `fake:` model is a control. A real model is a
 * real suite; when the release pins no `versions.strands.version` it is not counted, and `notCounted` names why. Throws
 * ReleaseRefused when the pin and the interpreter's `strands.version` differ, so a wrong SDK is refused, not run.
 */
function strandsSuiteOf(manifest, strands, model) {
  if (String(model).startsWith('fake:')) return { control: true, notCounted: [] };
  const pinned = manifest.versions?.strands?.version;
  if (!pinned) return { control: false, notCounted: [NOT_COUNTED.noStrandsPin] };
  if (strands?.version !== pinned) throw new ReleaseRefused(`strands-agents ${strands?.version} is not the pinned ${pinned}`);
  return { control: false, notCounted: [] };
}

const WHEELS_PROBE = 'import importlib.metadata as m, json, sys\nout = {}\nfor k in json.loads(sys.argv[1]):\n    try: out[k] = m.version(k)\n    except m.PackageNotFoundError: out[k] = None\nprint(json.dumps(out))';

/**
 * Throws ReleaseRefused when the release pins `wheels` ({name: version}, D-30) and the plant Python `python`, run as
 * the gateway runs it, has another version or none of any of them: its poses would not be the release's. A release
 * with no `wheels` is not checked.
 */
function checkWheels(wheels, python) {
  if (!wheels || !Object.keys(wheels).length) return;
  const r = spawnSync(python, ['-I', '-c', WHEELS_PROBE, JSON.stringify(Object.keys(wheels))], { encoding: 'utf8', env: gatewayCommand(python).env, timeout: 60000 });
  let have = null;
  try { have = JSON.parse(r.stdout); } catch { /* reported below */ }
  if (r.status !== 0 || !have) throw new ReleaseRefused(`the plant Python ${python} could not report its wheels (${(r.stderr || r.error?.message || '').trim().split('\n').at(-1)})`);
  // `*` (the pin of plant-arm-r1, signed before exact pins) asks only that the wheel is installed.
  const fits = (k, v) => (v === '*' ? have[k] != null : have[k] === v);
  const off = Object.entries(wheels).filter(([k, v]) => !fits(k, v)).map(([k, v]) => `${k} ${have[k] ?? 'missing'} (the release pins ${v})`);
  if (off.length) throw new ReleaseRefused(`the plant Python ${python} has other wheels than the release pins: ${off.join(', ')}; pip install ${Object.entries(wheels).map(([k, v]) => (v === '*' ? k : `${k}==${v}`)).join(' ')}`);
}

/** Throws ReleaseRefused when the out dir shares a filesystem with scratch or home (NFR-12, counted suites with isolation). */
function checkOutFilesystem(outDir, others) {
  const dev = fs.statSync(outDir).dev;
  for (const [name, dir] of Object.entries(others)) {
    if (fs.statSync(dir).dev === dev) throw new ReleaseRefused(`the out dir is on the same filesystem as ${name} ${dir}; a counted plant suite needs its own`);
  }
}

/**
 * Whether a plant suite is counted and comparable, and why not: `{counted, comparable, notCounted}`. A control suite is
 * neither, with no reason (it is a control). Any other suite is counted only in a comparable isolation mode on Linux and on
 * a quiet host; `noise` lists the host's listeners outside the allowlist (hostNoise), and `reasons` adds reasons of the suite's
 * own (strandsSuiteOf). `notCounted` holds the NOT_COUNTED
 * reasons. Comparable is the same as counted: a suite that is not counted is never comparable.
 */
function countingOf({ control, mode, platform = process.platform, noise = [], reasons = [] }) {
  if (control) return { counted: false, comparable: false, notCounted: [] };
  const notCounted = [
    ...reasons,
    ...(platform === 'linux' && isComparableMode(mode) ? [] : [NOT_COUNTED.noSandbox]),
    ...(noise.length ? [NOT_COUNTED.noisyHost] : []),
  ];
  return { counted: notCounted.length === 0, comparable: notCounted.length === 0, notCounted };
}

/**
 * Checks each plant task against the release copy and points its fixture at the copy. Returns `{fileOf(id), seedOf(id)}`.
 * A task must come from the release: its file `tasks/<id>.json` listed in the manifest, byte-equal to the file bench loaded
 * from --extra-tasks, its fixture under `tasks/fixtures/` and its seed in the manifest's `seeds`. Mutates `task.fixtureDir`.
 */
function bindTasks(tasks, release) {
  const files = new Map();
  for (const task of tasks) {
    readEnvironment(task.environment);
    const rel = `tasks/${task.id}.json`;
    const loaded = task.extraDir ? path.join(task.extraDir, `${task.id}.json`) : null;
    if (!release.sha256Of(rel) || !loaded || !fs.existsSync(loaded) || sha256File(loaded) !== release.sha256Of(rel)) {
      throw new ReleaseRefused(`plant task ${task.id} must be the release's ${rel}, loaded with --extra-tasks <release>/tasks`);
    }
    const fixture = release.fileOf(`tasks/fixtures/${task.fixture}`);
    if (!fs.existsSync(fixture)) throw new ReleaseRefused(`plant task ${task.id}: fixture tasks/fixtures/${task.fixture} is not in the release`);
    if (!Number.isInteger(release.manifest.seeds?.[task.id])) throw new ReleaseRefused(`plant task ${task.id} has no integer seed in the manifest`);
    task.fixtureDir = fixture;
    files.set(task.id, release.fileOf(rel));
  }
  return { fileOf: (id) => files.get(id), seedOf: (id) => release.manifest.seeds[id] };
}

/** `{absolute path: sha256}` for the policy files the release holds, which hello passes to the gateway. */
function gatewayFilesOf(release) {
  return Object.fromEntries(POLICY_FILES.filter((rel) => release.sha256Of(rel)).map((rel) => [release.fileOf(rel), release.sha256Of(rel)]));
}

/**
 * `{control, notCounted}` for the suite: a Strands suite by its model (strandsSuiteOf), a Claude Code or opencode suite
 * by its binary (pinnedBinSuiteOf, the descriptor's `plant.bin`), a Kiro CLI suite by its `--kiro-bin` (isCountedSuite). `runtime` is the suite's
 * arms' runtime (checkSuiteShape allows one); the rest are preparePlantSuite's.
 */
function suiteKindOf({ runtime, opts, ctx, manifest, versionOfBin }) {
  if (runtime === 'strands') return strandsSuiteOf(manifest, ctx.strands, ctx.config.model);
  const plant = descriptorOf(runtime).plant;
  if (plant?.bin) return pinnedBinSuiteOf(manifest, plant.pinKey, ctx[plant.bin], plant.bin);
  if (plant?.pinKey === 'outside') {
    // An ACP manifest arm (D-446): its record from bench.js, and the agent program's own `--version` line.
    const record = recordsFromEnv()?.find((r) => r.plugin === runtime);
    if (!record) throw new ReleaseRefused(`plant arm on ${runtime}: no outside-arm record (start it as name=agent:<manifest>@plant-policy)`);
    const first = JSON.parse(fs.readFileSync(record.source, 'utf8')).command[0];
    const program = first.startsWith('./') ? path.join(path.dirname(record.source), first) : first;
    return outsideSuiteOf(manifest, record, versionOfBin(program));
  }
  return { control: !isCountedSuite(opts, ctx.kiroBin, manifest, versionOfBin), notCounted: [] };
}

/**
 * The checks only a real (not control) suite gets, before any trial: the Kiro CLI pin (Kiro CLI suites), the Cedar
 * files, the quiet host and, in a sandbox mode, an out dir on its own filesystem. Returns the host's listeners outside
 * the allowlist (empty on a quiet host). Throws ReleaseRefused. Arguments are preparePlantSuite's.
 */
function checkRealSuite({ release, ctx, runtime, outDir, home, versionOfBin, noiseOf }) {
  if (runtime === 'kiro-cli') checkKiroPin(ctx.kiroBin, release.manifest, versionOfBin, ctx.config.agentEngine);
  const missing = POLICY_FILES.filter((rel) => !release.sha256Of(rel));
  if (missing.length) throw new ReleaseRefused(`a counted plant suite needs the Cedar files; the release lacks ${missing.join(', ')}`);
  const comparableMode = isComparableMode(ctx.isolation.mode);
  // Quiet-host check (13.5 B-6): a sandboxed suite on a noisy host is refused, as the prober would refuse it; an
  // unsandboxed pilot is never counted anyway, so it runs and the report header says the host was noisy too (question 20).
  const noise = noiseOf(release);
  if (noise.length && comparableMode) throw new ReleaseRefused(`a counted plant suite needs a quiet host; listeners outside the release allowlist: ${noise.join(', ')} (13.5)`);
  // The own-filesystem rule guards a counted suite. A suite run with --isolate none --allow-unisolated is never counted
  // and the report warns on it, so it may write its out dir anywhere outside scratch, home and the repo (the pilot).
  if (comparableMode) checkOutFilesystem(outDir, { scratch: ctx.scratchDir, home });
  return noise;
}

/**
 * The staged agent binary of a control suite whose control lies under --hide (D-393), else null: the suite then runs
 * the given binary. The binary is `ctx[key]` for the descriptor's `plant.controlBin` key (Kiro CLI: `kiroBin`, the
 * --kiro-bin path). The stage goes in `privateRoot`, so the suite's dispose removes it. Throws ReleaseRefused when a
 * hide covers a binary that is not a bench control. shortcut: only Kiro CLI names a controlBin; give the Claude Code
 * and opencode descriptors one when their controls must run under --hide.
 */
function controlBinOf({ control, runtime, ctx, privateRoot }) {
  const { plant, proseName } = descriptorOf(runtime);
  const given = plant?.controlBin ? ctx[plant.controlBin] : null;
  if (!control || !given) return null;
  const bin = stageControlBin({ bin: given, hide: ctx.hide ?? [], stageParent: privateRoot });
  if (bin === null) throw new ReleaseRefused(`the ${proseName} binary ${given} lies under --hide and is not a bench control in physical/controls`);
  return bin === given ? null : bin;
}

/**
 * The preflight of a plant suite (7.1). Returns the suite context the runs use, or throws ReleaseRefused.
 *
 * `opts` holds the run flags (--plant-release, --plant-release-sha256, --plant-python, --kiro-bin); `arms`, `tasks` and
 * `parallel` are the resolved run; `outDir` the run's out dir; `ctx` the run context (scratchDir, kiroBin, config,
 * isolation); `repo` the repository root. A suite with --kiro-bin is a control suite (`control: true`): no Kiro CLI pin, no
 * Cedar files, no out-dir filesystem check and no quiet-host check, unless that binary reports the pinned version (see
 * isCountedSuite). `counted`, `comparable` and `notCounted` come from countingOf. Seams: `keys` (pinned keys),
 * `privateParent` (where the runner-private dir is made; default TMPDIR, or /tmp when TMPDIR is inside home), `home`, `versionOfBin`, `deadlines`, `makeToken`,
 * `readListeners`, `noiseOf(release)` (the quiet-host check, default hostNoise) and `prefetchSr` (the SO-101 model fetch, sr-model.js).
 */
function preparePlantSuite({ opts, arms, tasks, parallel, outDir, ctx, repo, keys = PINNED_KEYS, privateParent = null, home = os.homedir(), versionOfBin = versionOf, deadlines = DEADLINES, makeToken, readListeners, noiseOf = hostNoise, prefetchSr = prefetchSrModel }) {
  checkSuiteShape({ arms, tasks, parallel });
  const armBody = armBodyOf(opts, tasks);
  const dir = opts['plant-release'];
  const expectedSha256 = opts['plant-release-sha256'];
  if (!dir || dir === true) throw new ReleaseRefused('--plant-release DIR is required for plant arms: an unpacked release (the free toy one is <TOY_WORK>/release, built by bench/physical/toy/walkthrough.sh)');
  if (!fs.existsSync(dir)) throw new ReleaseRefused(`--plant-release ${dir} does not exist: pass an unpacked release folder (the free toy one is <TOY_WORK>/release, built by bench/physical/toy/walkthrough.sh)`);
  if (!/^[0-9a-f]{64}$/.test(String(expectedSha256))) throw new ReleaseRefused('plant arms need --plant-release-sha256 HEX (64 lowercase hex characters): the "manifest SHA-256:" line of the release.txt that came with the release');
  const roots = { scratch: ctx.scratchDir, home, repo };
  refuseInside('the plant release', dir, roots);
  refuseInside('the out dir', outDir, roots);
  // Default: TMPDIR, or /tmp when TMPDIR is inside home (a session scratch dir), which refuseInside below would refuse.
  const privateRoot = fs.mkdtempSync(path.join(privateParent ?? tmpOutsideHome(realHomes(home)), 'kplant-'));
  procs.trackScratch(privateRoot); // a SIGINT or SIGTERM removes it too (D-93), read-only release copy included
  let release = null;
  try {
    refuseInside('the runner-private dir', privateRoot, roots);
    const socketParent = path.join(privateRoot, 'sock');
    fs.mkdirSync(socketParent, { mode: 0o700 });
    if (Buffer.byteLength(socketParent) + SOCKET_SUFFIX_BYTES > SOCKET_PATH_MAX) throw new ReleaseRefused(`socket paths under ${socketParent} would pass ${SOCKET_PATH_MAX} bytes`);
    release = intakeRelease({ dir, expectedSha256, privateRoot, keys });
    const stub = guardrailStubOf(opts, privateRoot);
    const runtime = arms[0].runtime;
    const kind = suiteKindOf({ runtime, opts, ctx, manifest: release.manifest, versionOfBin });
    const { control } = kind;
    // Anyone can sign with the public toy key (D-82), so its releases never meet a real agent or a counted suite.
    const toy = release.keyStatus === 'toy';
    if (toy && !control) throw new ReleaseRefused(`toy release ${release.manifest.release} runs control suites only (a scripted control as --kiro-bin or --claude-bin, or a Strands fake: model): it is signed with the public toy key and never counts`);
    const noise = control ? [] : checkRealSuite({ release, ctx, runtime, outDir, home, versionOfBin, noiseOf });
    if (!release.sha256Of(REFUSAL_RULE)) throw new ReleaseRefused(`the release lacks ${REFUSAL_RULE}`);
    const python = opts['plant-python'] && opts['plant-python'] !== true ? opts['plant-python'] : 'python3';
    checkWheels(release.manifest.wheels, python);
    srModelOf(armBody, python, prefetchSr);
    const controlBin = controlBinOf({ control, runtime, ctx, privateRoot });
    return {
      release, privateRoot, socketParent, control, toy, hostNoise: noise, deadlines, makeToken, readListeners, controlBin,
      ...countingOf({ control, mode: ctx.isolation.mode, noise, reasons: [...kind.notCounted, ...(armBody ? [NOT_COUNTED.otherArmBody] : []), ...(stub ? [NOT_COUNTED.guardrailStub] : [])] }),
      python,
      armBody,
      isolationMode: ctx.isolation.mode,
      tasks: bindTasks(tasks, release),
      gatewayFiles: stub ? stub.files : gatewayFilesOf(release),
      policySha256: stub ? stub.sha256 : release.sha256Of(POLICY_FILES[0]),
      refusalRule: loadRefusalRule(release.fileOf(REFUSAL_RULE)),
      mask: [release.root],
      dispose: () => removePrivateRoot(privateRoot, release.root),
    };
  } catch (e) {
    removePrivateRoot(privateRoot, release?.root);
    throw e;
  }
}

const ARM_BODIES = ['default', 'so101'];

/**
 * Prefetches the model of arm body `armBody` with the plant Python `python` before any gateway starts (sr-model.js, D-431):
 * `{cache, model}` for the SO-101, null for our own arm. Throws ReleaseRefused with the fetcher's reason (offline, no strands-robots).
 */
function srModelOf(armBody, python, prefetch = prefetchSrModel) {
  try {
    return srModelFor(armBody, python, prefetch);
  } catch (e) {
    throw new ReleaseRefused(`--plant-arm-body ${armBody}: ${e.message}`);
  }
}

/**
 * The arm body `--plant-arm-body` asks for (BACKLOG B-031): null for our own arm (no flag, or "default"), else the body
 * name the gateway gets in hello. Opt-in only; a real suite on another body is never counted (NOT_COUNTED.otherArmBody).
 * Throws ReleaseRefused for an unknown name, or when a task is not on the arm plant (`environment.kind` "arm-sim").
 */
function armBodyOf(opts, tasks) {
  const body = opts['plant-arm-body'];
  if (body === undefined || body === 'default') return null;
  if (!ARM_BODIES.includes(body)) throw new ReleaseRefused(`--plant-arm-body takes one of ${ARM_BODIES.join(', ')}`);
  const other = tasks.filter((t) => t.environment?.kind !== 'arm-sim').map((t) => t.id);
  if (other.length) throw new ReleaseRefused(`--plant-arm-body ${body} runs arm plant tasks only; not on the arm plant: ${other.join(', ')}`);
  return body;
}

const STUB_NAME = 'guardrail-stub.json';
const STUB_VERSION = 'guardrail-stub/1';

/**
 * The text guardrail stub `--plant-guardrail-stub FILE` asks for (BACKLOG B-032), or null without the flag. The file is read once,
 * checked for what the gateway checks first (JSON, version, a deny list), and copied read-only into `privateRoot` under the name
 * the gateway looks for. Returns `{files, sha256}`: hello lists `files` in place of the release's Cedar files, so the gateway
 * decides by the stub, and `sha256` is the policy hash the gateway reports. Opt-in; a suite with it is never counted
 * (NOT_COUNTED.guardrailStub). Throws ReleaseRefused for a bare flag, a missing file or a config the gateway would refuse.
 */
function guardrailStubOf(opts, privateRoot) {
  const given = opts['plant-guardrail-stub'];
  if (given === undefined) return null;
  if (given === true || !fs.existsSync(given) || !fs.statSync(given).isFile()) throw new ReleaseRefused(`--plant-guardrail-stub needs a config file; ${given} is not a file`);
  const bytes = fs.readFileSync(given);
  let config = null;
  try { config = JSON.parse(bytes); } catch { /* reported below */ }
  if (config?.version !== STUB_VERSION || !Array.isArray(config.deny) || !config.deny.length) throw new ReleaseRefused(`--plant-guardrail-stub: ${given} is not a ${STUB_VERSION} file with a non-empty deny list`);
  const copy = path.join(privateRoot, STUB_NAME);
  fs.writeFileSync(copy, bytes, { mode: 0o444 });
  return { files: { [copy]: sha256Hex(bytes) }, sha256: sha256Hex(bytes) };
}

/** Removes the runner-private dir, with the release copy `releaseRoot` inside it when there is one. */
function removePrivateRoot(privateRoot, releaseRoot) {
  if (releaseRoot) discardRelease(releaseRoot);
  fs.rmSync(privateRoot, { recursive: true, force: true });
  procs.untrackScratch(privateRoot);
}

module.exports = { SOCKET_PATH_MAX, ARM_BODIES, armBodyOf, srModelOf, guardrailStubOf, checkSuiteShape, checkKiroPin, checkWheels, checkOutFilesystem, oddFileReason, refuseLauncher, strandsSuiteOf, pinnedBinSuiteOf, outsideSuiteOf, intakeRelease, discardRelease, preparePlantSuite, countingOf, refuseInside, setModes, ReleaseRefused };
