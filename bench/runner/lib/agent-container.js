// SPDX-License-Identifier: Apache-2.0
'use strict';

// `run --isolate container` (12-20, Harbor parity): each trial's agent runs in its own container, opt-in; the default
// isolation (a scratch HOME under a namespace or sandbox-exec) is unchanged, so no frozen row moves.
//   image        a bench task: --agent-image (default the grader's node image); an imported Harbor task: its own image,
//                with the workspace at its WORKDIR and the agent as its agent user (the image's default when unset)
//   mounts       only the trial's work folder; nothing else of the host
//   goes in      by docker cp: the run's scratch HOME (the installed arm and the per-trial sign-in copy), the pinned
//                kiro-cli (its SHA-256 checked inside by row 70's pin_check, bench/harbor/container_steps.py) and, for a
//                konductor arm, its skill-lookup MCP binary (SHA-256 checked against the arm's build record)
//   env          only what the bench sets for the agent (HOME, the engine switches); no host variable
//   network      the task's egress policy (egress.js): by default a bench task reaches only the model service
//   after        the sign-in copy is deleted inside (row 70's remove_auth), HOME is copied back for the transcripts,
//                the work folder is given back to the caller's user, and the container is removed
// Bench tasks run as the caller's user with no capabilities; Harbor images keep docker's default capabilities, as in Harbor.
// Check commands that run after the agent use a fresh container of the agent image (grader.js containerCmd).
// shortcut: the credit watch reads HOME's session files only after the run (they are inside the container until then),
// so a per-run credit limit is checked from the stream alone; copy sessions out live if a paid row needs the mid-turn check.

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openBox, must, dk, dockerOf } = require('./container-box.js');
const { containerCmd } = require('./grader.js');
const { DEFAULT_IMAGE } = require('./harbor-export.js');
const { taskImage } = require('./harbor-verify.js');
const { agentEgress, startEgress } = require('./egress.js');

const REPO = path.join(__dirname, '..', '..', '..');
// The pinned agent binaries of the bench host (row 70 uses the same ones).
const PINS = Object.freeze({
  kiroBin: '/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli',
  kiroSha256: '0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874',
  // konductor v2.1.0 (e2501685f), the release's own x86_64-unknown-linux-musl binary and its published SHA-256.
  konductorDir: '/var/tmp/konductor-bench-tools/konductor-v2.1.0',
  konductorSha256: 'fb86f5be9c1eeb67dcb2ef43c5eccbfce2df8ef9818b0c3eda5e64b56d06d44b',
});
const HOST_ONLY = new Set(['PATH', 'HOME', 'TMPDIR']);
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Row 70's in-container steps (bench/harbor/container_steps.py) for SHA `sha`: {pinDir, pinCheck, removeAuth}. */
function rowSteps(sha) {
  const py = process.env.BENCH_PYTHON || 'python3';
  const code = 'import json,sys; sys.path.insert(0, sys.argv[1]); from bench.harbor import container_steps as s; '
    + 'print(json.dumps({"pinDir": s.PIN_DIR, "pinCheck": s.pin_check(sys.argv[2]), "removeAuth": s.remove_auth()}))';
  const r = spawnSync(py, ['-I', '-c', code, REPO, sha], { encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error(`container steps (bench/harbor/container_steps.py with ${py}): ${String(r.stderr || r.error?.message).trim().split('\n').pop()}`);
  return JSON.parse(r.stdout);
}

/** Why `--isolate container` cannot run these arms and tasks: a list of reasons, empty when it can. */
function containerProblems({ arms, tasks, descriptor }) {
  const out = [];
  for (const arm of arms) {
    const d = descriptor(arm);
    if (!d.supports?.containerIsolation) out.push(`arm ${arm.id}: --isolate container runs only harnesses whose descriptor supports containerIsolation (this one is ${d.label ?? d.id})`);
    if (arm.plant) out.push(`arm ${arm.id}: a plant arm keeps its own walls; run it without --isolate container`);
  }
  for (const t of tasks) if (t.real !== undefined) out.push(`task ${t.id}: a real-repository task keeps its own isolation; run it without --isolate container`);
  return out;
}

/** The isolation probe of `container`: docker must answer. */
function probeContainer(_home, { docker } = {}) {
  const v = dk(dockerOf(docker), ['version', '--format', '{{.Server.Version}}'], 30000);
  return v.status === 0 ? { ok: true, reason: null } : { ok: false, reason: `docker does not answer: ${String(v.stderr || v.error?.message || '').trim().slice(0, 200)}` };
}

/** The variables the agent gets in the container: the ones the bench set (not copied from the host), HOME and TMPDIR. */
function containerEnv(env, home) {
  const own = Object.entries(env).filter(([k, v]) => !HOST_ONLY.has(k) && process.env[k] !== v);
  return { ...Object.fromEntries(own), HOME: home, TMPDIR: '/tmp' };
}

/**
 * The container isolation of one trial of `task`. ctx: {agentImage, kiroBin, kiroSha, docker}; `prepared`: the arm's
 * build record ({mcpBin, mcpSha256} for a konductor arm). Returns {mode, open, wrap, close}; `wrap` before `open` throws.
 */
function agentContainer({ ctx, task, prepared = null }) {
  const docker = dockerOf(ctx.docker);
  const h = (task.checks || []).find((c) => c.type === 'harbor')?.harbor ?? null;
  const own = `${process.getuid()}:${process.getgid()}`;
  let box = null;
  let state = null;
  let egress = null;
  const iso = { mode: 'container', box: () => box };

  iso.open = ({ cwd, home }) => {
    const image = h ? taskImage(docker, h, task.hiddenDir) : ctx.agentImage || DEFAULT_IMAGE;
    if (dk(docker, ['image', 'inspect', image]).status !== 0) throw new Error(`--isolate container: image ${image} is not on this host; run docker pull ${image} first (the bench never pulls)`);
    const kiroBin = ctx.kiroBin || PINS.kiroBin;
    const steps = rowSteps(ctx.kiroSha || PINS.kiroSha256);
    const workdir = h ? h.workdir : cwd;
    const user = h ? h.agentUser : own;
    // The task's network policy (egress.js): an allow-list puts the box behind its own proxy, public keeps docker's network.
    const policy = agentEgress(task);
    if (policy.mode === 'allowlist') egress = startEgress({ docker, hosts: policy.hosts, waitMs: ctx.egressWaitMs });
    // The box itself runs as root (docker cp -a looks the container's user up by name); every agent step runs as `user`.
    const flags = [...(egress?.flags ?? []), ...(h ? [] : ['--cap-drop', 'ALL']), '--security-opt', 'no-new-privileges', '-v', `${cwd}:${workdir}`, '-e', `HOME=${home}`];
    box = openBox({ docker, image, what: 'agent', flags, workdir });
    state = { cwd, home, workdir, user, image, kiro: path.posix.join(steps.pinDir, path.basename(kiroBin)), steps };
    const asRoot = (cmd, what) => must(box.sh(cmd, { user: '0' }), what);
    // HOME goes in whole into its parent, so cp -a keeps it the caller's own (root has no CAP_CHOWN in a bench task's box).
    asRoot(`mkdir -p ${shq(path.dirname(home))} ${shq(steps.pinDir)}`, 'making HOME\'s parent and the pin folder');
    box.cpIn(home, path.dirname(home));
    box.cpIn(`${path.dirname(kiroBin)}/.`, steps.pinDir);
    if (user && user !== own) asRoot(`chown -R ${shq(user)} ${shq(home)} ${shq(steps.pinDir)}`, 'giving HOME to the agent user');
    must(box.sh(steps.pinCheck, { user, env: { HOME: home } }), `the pinned kiro-cli check (SHA-256 ${String(ctx.kiroSha || PINS.kiroSha256).slice(0, 12)})`);
    if (prepared?.mcpBin) {
      asRoot(`mkdir -p ${shq(path.dirname(prepared.mcpBin))}`, 'making the MCP binary folder');
      box.cpIn(prepared.mcpBin, prepared.mcpBin);
      must(box.sh(`[ "$(sha256sum ${shq(prepared.mcpBin)} | cut -d' ' -f1)" = ${shq(prepared.mcpSha256)} ]`), `the MCP binary check (SHA-256 ${String(prepared.mcpSha256).slice(0, 12)})`);
    }
  };

  iso.wrap = (file, args, { env = {} } = {}) => {
    if (state && box) return box.command([state.kiro, ...args], { user: state.user, workdir: state.workdir, env: containerEnv(env, state.home), interactive: true });
    if (!state) throw new Error('--isolate container: the trial container is not open');
    // After close: a check command in a fresh, network-less container of the agent image over the work folder.
    const cmd = file === 'sh' && args[0] === '-c' ? args[1] : [file, ...args].map(shq).join(' ');
    return containerCmd({ docker, image: state.image }, { dir: state.cwd, cmd });
  };

  iso.close = () => {
    try {
      if (!box) return;
      box.sh(state.steps.removeAuth, { user: '0', env: { HOME: state.home } });
      box.cpOut(`${state.home}/.`, state.home);
      if (state.user !== own) box.sh(`chown -R ${own} ${shq(state.workdir)}`, { user: '0' });
    } finally {
      box?.remove();
      box = null;
      egress?.stop();
      egress = null;
    }
  };
  return iso;
}

module.exports = { agentContainer, containerProblems, probeContainer, containerEnv, rowSteps, PINS };
