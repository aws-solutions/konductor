// SPDX-License-Identifier: Apache-2.0
'use strict';

// Row 70, Harbor pilot 1: the owner launcher bench/ops/workspace/run-harbor-pilot.js with stub tools (a fake harbor, kiro-cli,
// konductor and docker). One trial at a time, a credit check before each, a per-trial credit kill read from the trial's
// own session folder, and the sign-in copy made per trial, owner-only, and deleted after it. No model call, no credits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const LAUNCHER = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-harbor-pilot.js');
const STEPS = path.join(__dirname, '..', '..', 'harbor', 'container_steps.py');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// The fake harbor: `--version`, `run --dry-run` and `run`. A run records its args, env and the mode of the sign-in copy
// it was given, then spends FAKE_CREDITS (written to the trial's trajectory and as creditSplit lines in the mounted
// session folder); FAKE_HANG=1 keeps writing splits until it is killed.
const FAKE_HARBOR = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('0.28.0'); process.exit(0); }
const f = (k) => a[a.indexOf(k) + 1];
const log = process.env.FAKE_LOG;
fs.appendFileSync(path.join(path.dirname(log), 'harbor-env.log'), 'DOCKER_CONFIG=' + process.env.DOCKER_CONFIG + '\\n');
const ak = Object.fromEntries(a.flatMap((x, i) => (x === '--ak' ? [a[i + 1].split('=')] : [])).map(([k, ...v]) => [k, v.join('=')]));
const copy = ak.auth_copy;
const st = copy && fs.existsSync(copy) ? fs.statSync(copy) : null;
const src = a.includes('--mounts') ? JSON.parse(f('--mounts'))[0].source : null;
const ms = src && fs.existsSync(src) ? fs.statSync(src) : null;
fs.appendFileSync(log, JSON.stringify({ args: a, dry: a.includes('--dry-run'), telemetry: process.env.HARBOR_TELEMETRY, apiKey: 'KIRO_API_KEY' in process.env,
  sessionMode: ms ? (ms.mode & 0o777).toString(8) : null, sessionEmpty: ms ? fs.readdirSync(src).length === 0 : null,
  copyMode: st ? (st.mode & 0o777).toString(8) : null, dirMode: st ? (fs.statSync(path.dirname(copy)).mode & 0o777).toString(8) : null }) + '\\n');
if (process.env.FAKE_HARBOR_ERROR && (a.includes('--dry-run') || f('-a') === 'nop')) { console.log('Resolving dataset'); console.error('Error: ' + process.env.FAKE_HARBOR_ERROR); process.exit(1); }
if (a.includes('--dry-run')) { console.log('Dry run OK — 1 trial(s); nothing was run.'); process.exit(0); }
if (f('-a') === 'nop') {
  const t = path.join(f('-o'), f('--job-name'), 'trial-1'); fs.mkdirSync(t, { recursive: true });
  const bad = process.env.FAKE_NOP_FAIL === f('-d');
  fs.writeFileSync(path.join(t, 'result.json'), JSON.stringify({ environment_setup: bad ? null : { finished_at: 'now' }, exception_info: bad ? { exception_type: 'RuntimeError', exception_message: 'compose build requires buildx 0.17.0 or later' } : null }));
  process.exit(0);
}
const mount = JSON.parse(f('--mounts'))[0].source;
const credits = Number(process.env.FAKE_CREDITS || '2');
const ws = path.join(mount, 'ws1', 'sess_a1'); fs.mkdirSync(ws, { recursive: true });
const split = (n) => fs.appendFileSync(path.join(ws, 'messages.jsonl'), JSON.stringify({ payload: { type: 'session_metadata', key: 'creditSplit', value: { main: n } } }) + '\\n');
if (process.env.FAKE_HANG === '1') { let n = 0; setInterval(() => { n += 3; split(n); }, 30); return; }
split(credits);
const trial = path.join(f('-o'), f('--job-name'), 'trial-1', 'agent'); fs.mkdirSync(trial, { recursive: true });
fs.writeFileSync(path.join(trial, 'trajectory.json'), JSON.stringify({ final_metrics: { extra: { kiro_credits: credits } } }));
process.exit(Number(process.env.FAKE_EXIT || '0'));
`;

function rig() {
  const dir = mkScratch('hp-run-');
  const w = (f, text, mode) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text, { mode }); return path.join(dir, f); };
  const kbin = w('pin/kiro-cli', '#!/bin/sh\necho "kiro-cli 3.7.0"\n', 0o755);
  const kon = w('konductor/konductor', '#!/bin/sh\necho "konductor 2.1.0"\n', 0o755);
  const harbor = w('harbor', FAKE_HARBOR, 0o755);
  // The fake docker logs the DOCKER_CONFIG it was given; `compose version` answers only when that config names a plugin
  // folder (cliPluginsExtraDirs) holding docker-compose, as the real CLI finds the plugin (12-18: this host has none).
  const docker = w('docker', `#!/bin/sh
echo "$* DOCKER_CONFIG=$DOCKER_CONFIG" >> "$FAKE_DOCKER_LOG"
if [ "$1" = compose ] || [ "$1" = buildx ]; then
  dir=$(node -e 'try { console.log(require(process.argv[1]).cliPluginsExtraDirs[0]) } catch { }' "$DOCKER_CONFIG/config.json")
  p="$dir/docker-$1"; shift
  [ -n "$dir" ] && [ -x "$p" ] || { echo "docker: not a docker command." >&2; exit 1; }
  exec "$p" "$@"
fi
exit 0
`, 0o755);
  const compose = w('docker-cli/cli-plugins/docker-compose', '#!/bin/sh\necho "Docker Compose version v5.8.1"\n', 0o755);
  const buildx = w('docker-cli/cli-plugins/docker-buildx', '#!/bin/sh\necho "github.com/docker/buildx ${FAKE_BUILDX_VERSION:-v0.39.1} 334b63f"\n', 0o755);
  const auth = w('home/.local/share/kiro-cli/data.sqlite3', 'SIGNIN-BYTES', 0o600);
  // konductor v2.1.0's content as the launcher stages it (built from the local tag, never fetched): here a ready marker only.
  const mcp = w('konductor-src/mcp/target/release/skill-lookup-mcp', 'MCP', 0o755);
  w('konductor-src/.ready', JSON.stringify({ commitSha: 'e2501685f439edef7321a1b2890fbe63aea0224d', mcpSha256: sha(mcp) }));
  const log = path.join(dir, 'harbor-calls.log');
  const env = {
    PATH: process.env.PATH, HOME: path.join(dir, 'home'), KONDUCTOR_WS: dir, HP_DIR: path.join(dir, 'hp'), HP_HARBOR: harbor,
    HP_KONDUCTOR_DIR: path.dirname(kon), HP_KONDUCTOR_SHA: sha(kon), HP_KONDUCTOR_SRC: path.join(dir, 'konductor-src'), KBIN: kbin, KBIN_SHA: sha(kbin), HP_AUTH_DB: auth, HP_DOCKER: docker,
    HP_LOADAVG: w('load', '0.5 0.5 0.5 1/1 1\n'), HP_POLL_MS: '20', FAKE_LOG: log,
    HP_COMPOSE: compose, HP_COMPOSE_SHA: sha(compose), HP_BUILDX: buildx, HP_BUILDX_SHA: sha(buildx), FAKE_DOCKER_LOG: path.join(dir, 'docker-calls.log'),
  };
  const run = (args, over = {}) => { const r = spawnSync(process.execPath, [LAUNCHER, ...args], { env: { ...env, ...over }, encoding: 'utf8', timeout: 30000 }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const dockerCalls = () => (fs.existsSync(env.FAKE_DOCKER_LOG) ? fs.readFileSync(env.FAKE_DOCKER_LOG, 'utf8').trim().split('\n') : []);
  const ledger = () => { const f = path.join(dir, 'hp', 'ledger.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; };
  return { dir, run, calls, ledger, w, dockerCalls, env };
}

const arg = (c, k) => c.args[c.args.indexOf(k) + 1];
/** A paid trial's harbor run: not a dry run, and not the free environment check (Harbor's no-model `nop` agent). */
const isTrial = (c) => !c.dry && arg(c, '-a') !== 'nop';
const ak = (c) => Object.fromEntries(c.args.flatMap((x, i) => (x === '--ak' ? [c.args[i + 1].split('=')] : [])).map(([k, ...v]) => [k, v.join('=')]));

test('bad arguments exit 64', () => {
  const r = rig();
  assert.equal(r.run([]).code, 64);
  assert.equal(r.run(['--cap', 'x']).code, 64);
  assert.equal(r.run(['--cap', '0']).code, 64);
});

test('the dry run checks every tool, dry-runs each of the 4 trials through Harbor, spends nothing and writes no ledger', () => {
  const r = rig();
  const d = r.run(['--cap', '25', '--dry-run']);
  assert.equal(d.code, 0, d.out);
  for (const t of ['hello-world konductor', 'hello-world vanilla', 'fix-git konductor', 'fix-git vanilla']) assert.match(d.out, new RegExp(`trial ${t}`));
  assert.match(d.out, /per-trial credit limit 5/);
  assert.match(d.out, /PASS  pinned Kiro CLI/);
  assert.match(d.out, /PASS  harbor 0\.28\.0/);
  assert.match(d.out, /PASS  konductor release binary/);
  assert.doesNotMatch(d.out, /FAIL/);
  const calls = r.calls();
  assert.equal(calls.filter((c) => c.dry).length, 4);
  assert.equal(calls.filter(isTrial).length, 0);
  assert.ok(calls.every((c) => c.telemetry === 'off'));
  assert.deepEqual(r.ledger(), []);
  assert.doesNotMatch(d.out, /SIGNIN-BYTES/);
});

test('a dry run with a check that fails exits 1, so run-row --plan refuses', () => {
  const r = rig();
  const d = r.run(['--cap', '25', '--dry-run'], { KBIN_SHA: 'a'.repeat(64) });
  assert.equal(d.code, 1);
  assert.match(d.out, /FAIL  pinned Kiro CLI/);
  assert.match(r.run(['--cap', '25', '--dry-run'], { HP_DIR: path.join(r.dir, 'home', 'hp') }).out, /FAIL  pilot folder sits outside home and the repo/);
});

test('a paid run makes the 4 trials one at a time, each with its own owner-only sign-in copy that is gone afterwards', () => {
  const r = rig();
  const p = r.run(['--cap', '25']);
  assert.equal(p.code, 0, p.out);
  const runs = r.calls().filter(isTrial);
  assert.equal(runs.length, 4);
  for (const c of runs) {
    assert.equal(c.telemetry, 'off');
    assert.equal(c.apiKey, false, 'no KIRO_API_KEY in the environment');
    assert.equal(arg(c, '-n'), '1');
    assert.ok(c.args.includes('--delete'));
    assert.equal(arg(c, '-a'), 'bench.harbor.konductor_kiro:KonductorKiro');
    assert.equal(c.copyMode, '600');
    assert.equal(c.dirMode, '700');
    const k = ak(c);
    assert.ok(!fs.existsSync(k.auth_copy), 'the sign-in copy is deleted after its trial');
    assert.ok(k.auth_copy.startsWith(path.join(r.dir, 'hp')), 'the copy sits in the pilot folder, outside the repo');
    const mounts = JSON.parse(arg(c, '--mounts'));
    assert.equal(mounts.length, 1, 'one mount only');
    const [m] = mounts;
    assert.equal(m.type, 'bind');
    // A fresh, empty, owner-only folder of this trial only: never the owner's Kiro data, sessions or sign-in.
    assert.equal(m.source, path.join(r.dir, 'hp', 'trials', arg(c, '--job-name'), 'session'));
    assert.equal(c.sessionMode, '700');
    assert.equal(c.sessionEmpty, true, 'the session folder is empty when the trial starts');
    assert.equal(m.target, '/root/.kiro/sessions');
    assert.ok(!fs.existsSync(path.dirname(m.source)), 'the trial folder is deleted after the trial');
    const rec = path.join(r.dir, 'hp', 'records', arg(c, '--job-name'), 'session');
    const file = path.join(rec, 'ws1', 'sess_a1', 'messages.jsonl');
    assert.ok(fs.existsSync(file), 'the session is kept for the run record');
    assert.equal((fs.statSync(file).mode & 0o222), 0, 'the kept copy is read-only');
    // Files read-only (0444); folders owner-only (0700), so the record can still be removed by its owner.
    assert.equal((fs.statSync(rec).mode & 0o777).toString(8), '700');
  }
  assert.deepEqual(runs.map((c) => [arg(c, '-d'), ak(c).arm]), [['hello-world', 'konductor'], ['hello-world', 'vanilla'], ['terminal-bench@2.0', 'konductor'], ['terminal-bench@2.0', 'vanilla']]);
  assert.deepEqual(r.ledger().filter((e) => e.type === 'settle').map((e) => e.credits), [2, 2, 2, 2]);
  assert.doesNotMatch(p.out + fs.readFileSync(path.join(r.dir, 'hp', 'ledger.jsonl'), 'utf8'), /SIGNIN-BYTES/);
  const again = r.run(['--cap', '25']);
  assert.equal(again.code, 0);
  assert.equal(r.calls().filter(isTrial).length, 4, 'a rerun resumes and repeats no finished trial');
});

test('before each trial the spend so far plus 1.1 x the larger of the limit and the largest charge must fit the cap', () => {
  const r = rig();
  const p = r.run(['--cap', '25'], { FAKE_CREDITS: '9' });
  assert.equal(p.code, 3, p.out);
  assert.match(p.out, /STOP: the next trial could pass the cap: spent 18 \+ reserve 9\.9 > 25/);
  assert.equal(r.calls().filter(isTrial).length, 2);
});

test('a trial whose session passes the per-trial limit is stopped and charged at least the limit', () => {
  const r = rig();
  const p = r.run(['--cap', '25'], { FAKE_HANG: '1' });
  assert.match(p.out, /trial hello-world konductor: stopped at the per-trial credit limit/);
  const [first] = r.ledger().filter((e) => e.type === 'settle');
  assert.ok(first.credits >= 5, JSON.stringify(first));
  assert.equal(first.killed, true);
  assert.ok(!fs.existsSync(ak(r.calls().filter(isTrial)[0]).auth_copy));
});

test('a trial that exits non-zero stops the pilot, charges its reserve when no credits were read, and a rerun resumes', () => {
  const r = rig();
  const fakeTrial = r.w('fail-harbor', FAKE_HARBOR.replace("split(credits);", "process.exit(2);"), 0o755);
  const p = r.run(['--cap', '25'], { HP_HARBOR: fakeTrial });
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /trial hello-world konductor: harbor exited 2/);
  const [s] = r.ledger().filter((e) => e.type === 'settle');
  assert.equal(s.credits, 5.5);
});

// 12-18 18:09: row 70's 3 trials failed at `docker compose` (no compose plugin on the host), before any container or Kiro
// started, and each was charged its reserve (18.21 counted for 0 real).
test('the plan checks `docker compose version` through the pinned plugin, given by a DOCKER_CONFIG of its own, and harbor gets it', () => {
  const r = rig();
  const bad = r.run(['--cap', '25', '--dry-run'], { HP_COMPOSE_SHA: 'a'.repeat(64) });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /FAIL  docker compose plugin/);
  const gone = r.run(['--cap', '25', '--dry-run'], { HP_COMPOSE: path.join(r.dir, 'none', 'docker-compose') });
  assert.match(gone.out, /FAIL  docker compose answers/);
  const d = r.run(['--cap', '25', '--dry-run']);
  assert.equal(d.code, 0, d.out);
  assert.match(d.out, /PASS  docker compose answers/);
  const cfg = path.join(r.dir, 'hp', 'docker-config');
  assert.ok(r.dockerCalls().some((l) => l === `compose version DOCKER_CONFIG=${cfg}`), r.dockerCalls().join('\n'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cfg, 'config.json'), 'utf8')), { cliPluginsExtraDirs: [path.dirname(r.env.HP_COMPOSE)] });
  assert.equal((fs.statSync(cfg).mode & 0o777).toString(8), '700');
  const env = fs.readFileSync(path.join(r.dir, 'harbor-env.log'), 'utf8');
  assert.match(env, new RegExp(`DOCKER_CONFIG=${cfg}`));
});

// 12-18 18:33: the rerun failed at `compose build requires buildx 0.17.0 or later` (the host's buildx is 0.12.2-m.2).
test('the plan checks the pinned buildx plugin and that `docker buildx version` is 0.17 or later through the same DOCKER_CONFIG', () => {
  const r = rig();
  assert.match(r.run(['--cap', '25', '--dry-run'], { HP_BUILDX_SHA: 'a'.repeat(64) }).out, /FAIL  docker buildx plugin/);
  const old = r.run(['--cap', '25', '--dry-run'], { FAKE_BUILDX_VERSION: '0.12.2-m.2' });
  assert.equal(old.code, 1);
  assert.match(old.out, /FAIL  docker buildx 0\.17 or later answers .*0\.12\.2-m\.2/);
  const d = r.run(['--cap', '25', '--dry-run']);
  assert.equal(d.code, 0, d.out);
  assert.match(d.out, /PASS  docker buildx 0\.17 or later answers .*v0\.39\.1/);
  const cfg = path.join(r.dir, 'hp', 'docker-config');
  assert.ok(r.dockerCalls().includes(`buildx version DOCKER_CONFIG=${cfg}`));
});

test('the plan builds, starts and stops each task\'s container through Harbor with its no-model agent (nop), and fails on a setup error', () => {
  const r = rig();
  const d = r.run(['--cap', '25', '--dry-run']);
  assert.equal(d.code, 0, d.out);
  const nops = r.calls().filter((c) => arg(c, '-a') === 'nop');
  assert.deepEqual(nops.map((c) => arg(c, '-d')), ['hello-world', 'terminal-bench@2.0']);
  for (const c of nops) {
    assert.ok(!c.dry && c.args.includes('--delete') && !c.args.includes('-m') && !c.args.includes('--mounts') && !c.args.some((x) => /auth_copy/.test(x)), c.args.join(' '));
    assert.ok(arg(c, '-o').startsWith(path.join(r.dir, 'hp', 'env-check')));
  }
  assert.match(d.out, /PASS  Harbor builds, starts and stops the hello-world environment \(nop agent, no model\)/);
  assert.deepEqual(r.ledger(), [], 'the check spends nothing');
  const bad = r.run(['--cap', '25', '--dry-run'], { FAKE_NOP_FAIL: 'hello-world' });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /FAIL  Harbor builds, starts and stops the hello-world environment .*compose build requires buildx 0\.17\.0/);
  const paid = r.run(['--cap', '25'], { FAKE_NOP_FAIL: 'terminal-bench@2.0' });
  assert.equal(paid.code, 1);
  assert.match(paid.out, /STOP: not started/);
  assert.equal(r.calls().filter(isTrial).length, 0, 'no paid trial starts');
});

// 12-18 20:09: the plan said only 'FAIL  harbor run --dry-run of trial ...' and 'harbor exited 1', with no reason.
test('a failed harbor check prints the last lines harbor wrote, under its FAIL line', () => {
  const r = rig();
  const d = r.run(['--cap', '25', '--dry-run'], { FAKE_HARBOR_ERROR: 'registry fetch failed: HTTP 503' });
  assert.equal(d.code, 1);
  assert.match(d.out, /FAIL  harbor run --dry-run of trial hello-world konductor\n {6}\| Error: registry fetch failed: HTTP 503/);
  assert.match(d.out, /FAIL  Harbor builds, starts and stops the hello-world environment .*harbor exited 1\n {6}\| Error: registry fetch failed: HTTP 503/);
  assert.doesNotMatch(d.out, /PASS  harbor run --dry-run[^\n]*\n {6}\|/, 'a passing check prints no tail');
});

test('a trial whose environment never started settles at 0, not its reserve; the pilot stops and a rerun asks it again', () => {
  const r = rig();
  const never = FAKE_HARBOR.replace('split(credits);', `const t = path.join(f('-o'), f('--job-name'), 'trial-1'); fs.mkdirSync(t, { recursive: true });
fs.writeFileSync(path.join(t, 'result.json'), JSON.stringify({ agent_setup: null, agent_execution: null, exception_info: { exception_type: 'RuntimeError', exception_message: 'Docker compose command failed' } }));
process.exit(0);`);
  const p = r.run(['--cap', '25'], { HP_HARBOR: r.w('never-harbor', never, 0o755) });
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /trial hello-world konductor: 0 credits \(the agent never started: RuntimeError: Docker compose command failed\)/);
  const settles = r.ledger().filter((e) => e.type === 'settle');
  assert.deepEqual(settles.map((e) => [e.id, e.credits, e.failed]), [['hello-world-konductor', 0, true]]);
  const again = r.run(['--cap', '25']);
  assert.equal(again.code, 0, again.out);
  assert.equal(r.calls().filter(isTrial).length, 5, 'the failed trial is asked again, then the other 3');
  assert.ok(fs.readdirSync(path.join(r.dir, 'hp', 'jobs-failed')).some((n) => n.startsWith('hello-world-konductor-')), 'its old Harbor job folder is kept aside');
});

test('a void line takes back an earlier settle: it counts nothing and its trial runs again', () => {
  const r = rig();
  fs.mkdirSync(path.join(r.dir, 'hp'), { recursive: true });
  fs.writeFileSync(path.join(r.dir, 'hp', 'ledger.jsonl'), [
    { type: 'reserve', id: 'hello-world-konductor', credits: 5.5 }, { type: 'settle', id: 'hello-world-konductor', credits: 5.5, real: null, split: null, exit: 0 },
    { type: 'void', id: 'hello-world-konductor', why: 'no container started' }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  assert.match(r.run(['--cap', '25', '--dry-run']).out, /spent \(now 0\)/);
  assert.equal(r.run(['--cap', '25']).code, 0);
  assert.equal(r.calls().filter(isTrial).length, 4);
});

// 12-21 00:19 row 70 --again: every trial said "done before, skipped" and it exited 0, so the konductor fix never ran.
test('--again sets the old jobs and records aside with a note, books a round line, and runs all 4 trials fresh', () => {
  const r = rig();
  assert.equal(r.run(['--cap', '25']).code, 0);
  const before = r.ledger();
  const dry = r.run(['--cap', '25', '--again', '--dry-run']);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /--again: a new round: the 4 trials run fresh; spend so far 8 still counts/);
  assert.deepEqual(r.ledger(), before, 'a dry run writes nothing');
  assert.ok(fs.existsSync(path.join(r.dir, 'hp', 'jobs', 'hello-world-konductor')), 'a dry run moves nothing');
  const p = r.run(['--cap', '25', '--again']);
  assert.equal(p.code, 0, p.out);
  assert.doesNotMatch(p.out, /done before, skipped/);
  assert.equal(r.calls().filter(isTrial).length, 8, 'all 4 trials ran again');
  const after = r.ledger();
  assert.deepEqual(after.slice(0, before.length), before, 'the old ledger lines are kept as they were');
  const round = after[before.length];
  assert.equal(round.type, 'round');
  assert.match(round.note, /--again: the 4 earlier trials \(8 credits\) are set aside in /);
  const aside = path.join(r.dir, 'hp', 'set-aside', fs.readdirSync(path.join(r.dir, 'hp', 'set-aside'))[0]);
  assert.equal(round.setAside, aside);
  for (const sub of ['jobs/hello-world-konductor', 'records/fix-git-vanilla', 'NOTE.md']) assert.ok(fs.existsSync(path.join(aside, sub)), sub);
  assert.match(fs.readFileSync(path.join(aside, 'NOTE.md'), 'utf8'), /never deleted/);
  assert.match(p.out, /pilot 1 done: 16 credits of 25/, 'the cap counts the old round too');
  assert.equal(r.run(['--cap', '25']).code, 0);
  assert.equal(r.calls().filter(isTrial).length, 8, 'a plain rerun after the round resumes it and repeats nothing');
});

test('a void line after a round takes back only that round\'s settle of its trial; the earlier round still counts', () => {
  const r = rig();
  assert.equal(r.run(['--cap', '25']).code, 0);
  const f = path.join(r.dir, 'hp', 'ledger.jsonl');
  fs.appendFileSync(f, [{ type: 'round', note: 'x' }, { type: 'settle', id: 'hello-world-konductor', credits: 5.5, failed: true }, { type: 'void', id: 'hello-world-konductor', why: 'never ran' }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  assert.match(r.run(['--cap', '25', '--dry-run']).out, /spent \(now 8\)/);
});

test('under --again the old spend still counts against the cap', () => {
  const r = rig();
  assert.equal(r.run(['--cap', '25']).code, 0);
  const p = r.run(['--cap', '15', '--again']);
  assert.equal(p.code, 3, p.out);
  assert.match(p.out, /STOP: the next trial could pass the cap: spent 10 \+ reserve 5\.5 > 15/);
  assert.equal(r.calls().filter(isTrial).length, 5);
  const row70 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'rows.json'), 'utf8')).rows.find((x) => x.id === '70');
  assert.deepEqual(row70.againArgs, ['--again'], 'run-row 70 --again hands the pilot --again');
});

// 12-18 row 70: the konductor arm installed konductor, but its chat named no agent, so Kiro ran its default agent
// (session agentType default-v2, 0 context-file tokens) in both arms: the pair compared vanilla with vanilla.
test('the konductor arm chats with --agent konductor, the vanilla arm names no agent', () => {
  const py = `import sys; sys.path.insert(0, ${JSON.stringify(path.dirname(STEPS))}); import container_steps as s
print(s.chat("hi", "/logs/agent/kiro-cli.txt", "claude-sonnet-5.5", agent="konductor")); print("---"); print(s.chat("hi", "/logs/agent/kiro-cli.txt", "claude-sonnet-5.5"))
try:
    s.chat("hi", "/logs/x", agent="bad name; rm")
except ValueError: print("REFUSED")`;
  const r = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [kon, van] = r.stdout.split('---\n');
  assert.match(kon, /kiro-cli chat --v3 .*--agent konductor .*-- hi/);
  assert.doesNotMatch(van, /--agent/);
  assert.match(r.stdout, /REFUSED/);
  const agent = fs.readFileSync(path.join(path.dirname(STEPS), 'konductor_kiro.py'), 'utf8');
  assert.match(agent, /agent = "konductor" if self\._arm == "konductor" else None/);
  assert.match(agent, /steps\.chat\(instruction, output_path, self\._model_arg\(\), agent=agent\)/);
});

test('the launcher records the agent each trial\'s session ran, and stops when the konductor arm did not run konductor', () => {
  const r = rig();
  const wrong = FAKE_HARBOR.replace('split(credits);', `split(credits); fs.appendFileSync(path.join(ws, 'messages.jsonl'), JSON.stringify({ agentType: 'default-v2' }) + '\\n');`);
  const p = r.run(['--cap', '25'], { HP_HARBOR: r.w('wrong-agent', wrong, 0o755) });
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /STOP: trial hello-world konductor ran agent default-v2, not konductor/);
  const [s] = r.ledger().filter((e) => e.type === 'settle');
  assert.deepEqual([s.agent, s.failed], ['default-v2', true]);
  const right = FAKE_HARBOR.replace('split(credits);', `split(credits); fs.appendFileSync(path.join(ws, 'messages.jsonl'), JSON.stringify({ agentType: ak.arm === 'konductor' ? 'konductor' : 'default-v2' }) + '\\n');`);
  const r2 = rig();
  assert.equal(r2.run(['--cap', '25'], { HP_HARBOR: r2.w('right-agent', right, 0o755) }).code, 0);
  assert.deepEqual(r2.ledger().filter((e) => e.type === 'settle').map((e) => e.agent), ['konductor', 'default-v2', 'konductor', 'default-v2']);
});

// The real session_start lines (fixtures/harbor-session): kiro-cli with --agent konductor records agentType "konductor",
// and with no agent "default-v2", so the launcher's check reads the field Kiro writes.
test('real Kiro session lines: the konductor arm passes on a --agent konductor session, and fails on a default one', () => {
  const fx = path.join(__dirname, 'fixtures', 'harbor-session');
  const copying = (pick) => FAKE_HARBOR.replace('split(credits);', `split(credits); fs.appendFileSync(path.join(ws, 'messages.jsonl'), fs.readFileSync(${pick}));`);
  const ok = rig();
  const right = `require('path').join(${JSON.stringify(fx)}, ak.arm === 'konductor' ? 'konductor-3.5.0.messages.jsonl' : 'default-3.7.0.messages.jsonl')`;
  assert.equal(ok.run(['--cap', '25'], { HP_HARBOR: ok.w('real-right', copying(right), 0o755) }).code, 0);
  assert.deepEqual(ok.ledger().filter((e) => e.type === 'settle').map((e) => e.agent), ['konductor', 'default-v2', 'konductor', 'default-v2']);
  const bad = rig();
  const p = bad.run(['--cap', '25'], { HP_HARBOR: bad.w('real-wrong', copying(JSON.stringify(path.join(fx, 'default-3.7.0.messages.jsonl'))), 0o755) });
  assert.equal(p.code, 1);
  assert.match(p.out, /STOP: trial hello-world konductor ran agent default-v2, not konductor/);
});

// Row 72 (Terminal-Bench pilot 2): the same launcher, given a task list file (--tasks), replicates (--reps) and a
// per-trial limit (--trial-limit). Each task is a local folder of the Harbor cache, pinned by its digest.
function planRig({ reps } = {}) {
  const r = rig();
  const { hashDir } = require('../lib/task-inputs.js');
  const cache = path.join(r.dir, 'cache');
  const tasks = ['alpha', 'beta'].map((name, i) => {
    const dir = `uuid${i}/${name}`;
    r.w(`cache/${dir}/task.toml`, `[metadata]\ndifficulty = "easy"\n# ${name}\n`);
    r.w(`cache/${dir}/instruction.md`, `do ${name}\n`);
    return { name, dir, digest: hashDir(path.join(cache, dir)), why: 'test' };
  });
  const file = r.w('tb.json', JSON.stringify({ label: 'pilot 2', tasks }));
  const args = (extra = []) => ['--tasks', file, ...(reps ? ['--reps', String(reps)] : []), ...extra];
  return { ...r, cache, file, tasks, args, over: { HP_HARBOR_CACHE: cache } };
}

test('a task list file: the dry run checks each task folder\'s digest, and plans reps x tasks x arms in order, konductor first', () => {
  const r = planRig({ reps: 2 });
  const d = r.run(r.args(['--cap', '100', '--trial-limit', '7', '--dry-run']), r.over);
  assert.equal(d.code, 0, d.out);
  assert.match(d.out, /pilot 2: 8 trials, cap 100 credits, one at a time, per-trial credit limit 7/);
  assert.match(d.out, /PASS  task alpha: .*uuid0\/alpha has its pinned digest/);
  const dry = r.calls().filter((c) => c.dry);
  assert.deepEqual(dry.map((c) => [arg(c, '-p'), ak(c).arm, arg(c, '--job-name')]), [
    [path.join(r.cache, 'uuid0/alpha'), 'konductor', 'alpha-konductor'], [path.join(r.cache, 'uuid0/alpha'), 'vanilla', 'alpha-vanilla'],
    [path.join(r.cache, 'uuid1/beta'), 'konductor', 'beta-konductor'], [path.join(r.cache, 'uuid1/beta'), 'vanilla', 'beta-vanilla'],
    [path.join(r.cache, 'uuid0/alpha'), 'konductor', 'alpha-konductor-r2'], [path.join(r.cache, 'uuid0/alpha'), 'vanilla', 'alpha-vanilla-r2'],
    [path.join(r.cache, 'uuid1/beta'), 'konductor', 'beta-konductor-r2'], [path.join(r.cache, 'uuid1/beta'), 'vanilla', 'beta-vanilla-r2']]);
  assert.ok(dry.every((c) => !c.args.includes('-d') && !c.args.includes('-i')), 'a local task is never fetched from the registry');
  const nops = r.calls().filter((c) => arg(c, '-a') === 'nop');
  assert.deepEqual(nops.map((c) => arg(c, '-p')), [path.join(r.cache, 'uuid0/alpha'), path.join(r.cache, 'uuid1/beta')], 'one nop build check per task, not per trial');
  assert.deepEqual(r.ledger(), [], 'the plan spends nothing');
  fs.appendFileSync(path.join(r.cache, 'uuid1/beta/instruction.md'), 'changed\n');
  const moved = r.run(r.args(['--cap', '100', '--dry-run']), r.over);
  assert.equal(moved.code, 1);
  assert.match(moved.out, /FAIL  task beta: .*uuid1\/beta has its pinned digest/);
});

test('a task list file: rep 1 keeps the plain trial ids, so --reps 3 after a 1-rep round runs only reps 2 and 3', () => {
  const r = planRig();
  assert.equal(r.run(r.args(['--cap', '100']), r.over).code, 0);
  assert.deepEqual(r.calls().filter(isTrial).map((c) => arg(c, '--job-name')), ['alpha-konductor', 'alpha-vanilla', 'beta-konductor', 'beta-vanilla']);
  const p = r.run([...r.args(['--cap', '100']), '--reps', '3'], r.over);
  assert.equal(p.code, 0, p.out);
  assert.equal(r.calls().filter(isTrial).length, 12);
  assert.ok(r.calls().filter(isTrial).slice(4).every((c) => /-r[23]$/.test(arg(c, '--job-name'))));
  assert.match(p.out, /pilot 2 done: 24 credits of 100/);
});

test('--trial-limit sets the per-trial kill and the reserve', () => {
  const r = planRig();
  const p = r.run(r.args(['--cap', '100', '--trial-limit', '7']), { ...r.over, FAKE_HANG: '1' });
  assert.match(p.out, /stopped at the per-trial credit limit \(\d+ > 7\)/);
  assert.equal(r.ledger()[0].credits, 7.7);
  assert.ok(r.ledger().find((e) => e.type === 'settle').credits >= 7);
  assert.equal(r.run(r.args(['--cap', '100', '--trial-limit', 'x', '--dry-run']), r.over).code, 64);
  assert.equal(r.run(['--cap', '100', '--reps', '2', '--dry-run']).code, 64, '--reps needs a task list file');
});

test('rows 72a (approved 12-21) and 72 (not approved, so run-row refuses a start), and their task list holds 20 picked tasks', () => {
  const rows = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'rows.json'), 'utf8')).rows;
  const dry = rows.find((x) => x.id === '72a');
  const full = rows.find((x) => x.id === '72');
  const { rowStates } = require('../lib/rows/state.js');
  // 12-21 20:26 the owner approved 72a at 100 credits; 72 waits for its new price from 72a's trials.
  assert.equal(dry.approved, "owner 12-21 20:26 UTC: 'Approve row 72a at 100 credits'");
  assert.ok(!full.approved, 'row 72 waits for the owner');
  assert.equal(rowStates([full], { ws: mkScratch('hp-rows-'), procs: [] }).get(full.id).state, 'locked');
  for (const row of [dry, full]) {
    assert.ok(row, 'row exists');
    assert.equal(row.script, 'bench/ops/workspace/run-harbor-pilot.js');
    assert.ok(row.args.includes('--tasks') && row.planArgs.includes('--dry-run'));
    assert.match(row.env.HP_DIR, /-pilot-2$/, 'its own folder and ledger, not row 70\'s default one');
  }
  assert.equal(dry.env.HP_DIR, full.env.HP_DIR, 'one folder and one ledger: the dry round is rep 1 of the full row');
  assert.deepEqual(full.needs, ['72a']);
  assert.equal(dry.args[dry.args.indexOf('--reps') + 1], '1');
  assert.equal(full.args[full.args.indexOf('--reps') + 1], '3');
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'harbor', 'tb2-pilot-2.json'), 'utf8'));
  assert.equal(list.tasks.length, 20);
  const by = (d) => list.tasks.filter((t) => t.difficulty === d).length;
  assert.deepEqual([by('easy'), by('medium'), by('hard')], [4, 10, 6]);
  for (const t of list.tasks) assert.ok(t.why && /^[0-9a-f]{64}$/.test(t.digest) && t.dir.endsWith(`/${t.name}`), t.name);
});

test('the container steps quote what they run, check the pinned hashes, and never name KIRO_API_KEY', () => {
  const py = `import sys; sys.path.insert(0, ${JSON.stringify(path.dirname(STEPS))}); import container_steps as s
print(s.pin_check("a" * 64)); print("---"); print(s.chat("say 'hi'; rm -rf /", "/logs/agent/kiro-cli.txt")); print("---"); print(s.remove_auth())
try:
    s.pin_check("not-a-sha")
except ValueError: print("REFUSED")`;
  const r = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [pin, chat, rm] = r.stdout.split('---\n');
  assert.match(pin, /sha256sum '?\/opt\/konductor-bench\/kiro-cli\/kiro-cli'? .*aaaa/);
  assert.match(chat, /-- 'say '"'"'hi'"'"'; rm -rf \/'/);
  assert.doesNotMatch(chat, /KIRO_API_KEY/);
  assert.match(rm, /rm -f .*data\.sqlite3.*\/tmp\/konductor-bench-auth\.sqlite3/);
  assert.match(r.stdout, /REFUSED/);
});

// 12-21 15:28 row 70 --again: `konductor install` with no --from fetched the latest release's metadata from GitHub inside
// the trial and got HTTP 403 (exit 64), so the konductor arm stopped in setup. It also never pinned v2.1.0's content.
test('the konductor arm installs v2.1.0 from content staged on the host (--from), never from GitHub', () => {
  const py = `import sys; sys.path.insert(0, ${JSON.stringify(path.dirname(STEPS))}); import container_steps as s
print(s.konductor_install("a" * 64))`;
  const r = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /konductor'? install --harness kiro-v3 --no-telemetry --from '?\/opt\/konductor-bench\/konductor-src'?\s*$/);
  const agent = fs.readFileSync(path.join(path.dirname(STEPS), 'konductor_kiro.py'), 'utf8');
  assert.match(agent, /upload_dir\(self\._konductor_src, steps\.KONDUCTOR_SRC\)/);
  const t = rig();
  const p = t.run(['--cap', '25']);
  assert.equal(p.code, 0, p.out);
  const runs = t.calls().filter(isTrial);
  assert.equal(ak(runs[0]).konductor_src, t.env.HP_KONDUCTOR_SRC, 'the konductor arm gets the staged content');
  assert.equal(ak(runs[1]).konductor_src, undefined, 'the vanilla arm gets none');
  assert.match(t.run(['--cap', '25', '--dry-run']).out, /PASS {2}konductor v2\.1\.0 content staged from the local tag \(e2501685f439\), mcp server SHA-256 /);
  fs.rmSync(path.join(t.env.HP_KONDUCTOR_SRC, '.ready'));
  assert.match(t.run(['--cap', '25', '--dry-run'], { HP_KONDUCTOR_STAGE_BUILD: '0' }).out, /FAIL {2}konductor v2\.1\.0 content staged/);
});

// The same trial was charged its 5.5 reserve, though Harbor's record shows setup failed and the agent's run never began.
test('a trial whose agent setup failed before the agent ran settles at 0, not its reserve', () => {
  const r = rig();
  const setupFail = FAKE_HARBOR.replace('split(credits);', `const t = path.join(f('-o'), f('--job-name'), 'trial-1'); fs.mkdirSync(t, { recursive: true });
fs.writeFileSync(path.join(t, 'result.json'), JSON.stringify({ agent_setup: { started_at: 'a', finished_at: 'b' }, agent_execution: null, exception_info: { exception_type: 'NonZeroAgentExitCodeError', exception_message: 'Command failed (exit 64)' } }));
process.exit(1);`);
  const p = r.run(['--cap', '25'], { HP_HARBOR: r.w('setup-fail', setupFail, 0o755) });
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /trial hello-world konductor: 0 credits \(the agent never started: NonZeroAgentExitCodeError: Command failed \(exit 64\)\)/);
  assert.deepEqual(r.ledger().filter((e) => e.type === 'settle').map((e) => e.credits), [0]);
});

test('the launcher prints no credential and reads the sign-in file only to copy it', () => {
  const src = fs.readFileSync(LAUNCHER, 'utf8');
  assert.doesNotMatch(src, /\.aws|readFileSync\(\s*AUTH/);
  assert.match(src, /copyFileSync\(AUTH_DB/);
});
