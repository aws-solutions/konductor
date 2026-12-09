// SPDX-License-Identifier: Apache-2.0
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { parseStream, aggregateStream, runErrorOf } = require('../runner/lib/stream.js');
const { buildChildEnv } = require('../runner/lib/env.js');
const sandbox = require('../runner/lib/sandbox.js');
const { spawnWithTimeout } = require('../runner/lib/run-one.js');
const { makeIsolation } = require('../runner/lib/isolate.js');
const procs = require('../runner/lib/procs.js');
const { OPENCODE_BACKEND } = require('./backends.js');

// A caller is async ({model, prompt}) => {text, credits, latencyMs, error?, cached?}.

const sha12 = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

// Runs the judge as its own headless kiro-cli call: scratch HOME with no agents,
// steering, skills or memories, an empty cwd, and no tools trusted. With an isolation
// mode (unshare or sandbox-exec) the call runs under the same containment as the agent runs, so the
// only credentials it can see are its own scratch auth copy. Each call's raw stream is kept
// under rawDir for audit. The scratch root is registered so an interrupted judge phase removes it.
function makeKiroCaller({ authDb, timeoutMs, scratchRoot = os.tmpdir(), kiroBin = sandbox.resolveKiroCli().bin, isolation = { mode: 'none' }, rawDir = null }) {
  return async ({ model, prompt }) => {
    const root = fs.mkdtempSync(path.join(scratchRoot, 'bench-judge-'));
    procs.trackScratch(root);
    const home = path.join(root, 'home');
    const cwd = path.join(root, 'cwd');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
    const outPath = path.join(root, 'stdout.jsonl');
    const errPath = path.join(root, 'stderr.txt');
    try {
      sandbox.emptyKiroHome(home);
      writeJudgeSettings(home);
      sandbox.copyAuthDb(authDb, home);
      const { env } = buildChildEnv(process.env, { home, tmpdir: path.join(root, 'tmp'), agentEngine: 'v2' });
      const args = ['chat', '--no-interactive', '--model', model, '--trust-tools=', '--output-format', 'stream-json'];
      // The prompt goes on stdin, as the agent runs do (kiro-cli 3.7.0 reads it there with no INPUT): one argv string is capped near 128 KiB (E2BIG),
      // which a large bundle passes. The text is the same, so the cache key and the frozen-judge-input hash do not change.
      const promptPath = path.join(root, 'prompt.txt');
      fs.writeFileSync(promptPath, prompt);
      const iso = makeIsolation({ mode: isolation.mode, scratchRoot: root, hide: isolation.hide || [], keep: [kiroBin] });
      const w = iso.wrap(kiroBin, args);
      const exec = await spawnWithTimeout(w.file, w.args, { cwd, env, timeoutMs, stdoutPath: outPath, stderrPath: errPath, stdinPath: promptPath });
      keepRaw(rawDir, model, prompt, outPath, errPath);
      const { events } = parseStream(fs.readFileSync(outPath, 'utf8'));
      const agg = aggregateStream(events);
      // No metering event at all means the spend is unknown, not zero.
      const base = { credits: agg.meteringEntries ? agg.credits : null, latencyMs: exec.wallClockMs };
      if (exec.timedOut) return { ...base, text: '', error: `timed out after ${timeoutMs} ms` };
      const text = stripBanners(agg.finalText ?? '');
      // A turn that ended with no final text (Ergo, 12-09) is a bad reply, not a failed call: judgeOnce re-asks once, then records the error.
      if (exec.exitCode === 0 && agg.runFinishedStatus === 'success' && !text) return { ...base, text: '' };
      if (exec.exitCode !== 0 || agg.runFinishedStatus !== 'success') {
        // The stream's own runError says why a turn failed (12-09: "model temporarily unavailable"); stderr is the fallback.
        const tail = (runErrorOf(events) ?? stripBanners(fs.readFileSync(errPath, 'utf8'))).slice(-200);
        return { ...base, text: '', error: `kiro-cli exit ${exec.exitCode}, status ${agg.runFinishedStatus}${tail ? `: ${tail}` : ''}` };
      }
      return { ...base, text };
    } finally {
      sandbox.removeAuthCopy(home);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      procs.untrackScratch(root);
    }
  };
}

/**
 * Writes the judge's kiro-cli settings into the scratch `home`: auto compaction off, so a judge reply never reads a summary of its bundle (D-279),
 * and the elevated-privileges warning off (the unshare isolation maps the judge to uid 0, so kiro-cli warned on every call).
 */
function writeJudgeSettings(home) {
  const dir = path.join(home, '.kiro', 'settings');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cli.json'), `${JSON.stringify({ 'chat.disableAutoCompaction': true, 'app.warnOnElevatedPrivileges': false }, null, 2)}\n`);
}

// The two lines kiro-cli prints when it runs as root. A pinned build that does not know the setting still prints them.
const BANNER_LINE = /^(Warning: Kiro CLI is running as root\b|Hide this warning: kiro-cli settings )/;

/** `text` without kiro-cli's known banner lines, trimmed. */
const stripBanners = (text) => text.split('\n').filter((l) => !BANNER_LINE.test(l.trim())).join('\n').trim();

function keepRaw(rawDir, model, prompt, outPath, errPath) {
  if (!rawDir) return;
  try {
    fs.mkdirSync(rawDir, { recursive: true });
    const stem = path.join(rawDir, `${model.replace(/[^\w.-]/g, '_')}-${sha12(`${model}\n${prompt}`)}-${Date.now()}`);
    fs.copyFileSync(outPath, `${stem}.jsonl`);
    if (fs.statSync(errPath).size) fs.copyFileSync(errPath, `${stem}.stderr.txt`);
  } catch { /* auditing must not fail the judge call */ }
}

// Test and offline hook: `<cmd> <model>` with the prompt on stdin and the reply on stdout.
// The command string is split on whitespace (no quoting).
function makeCmdCaller(cmd, { timeoutMs }) {
  const [bin, ...pre] = cmd.trim().split(/\s+/);
  return ({ model, prompt }) => new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(bin, [...pre, model], { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    if (child.pid) procs.trackGroup(child.pid);
    const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
    let out = '';
    let err = '';
    const timer = setTimeout(killGroup, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); if (child.pid) procs.untrackGroup(child.pid); resolve({ text: '', credits: 0, latencyMs: Date.now() - started, error: e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      killGroup();
      if (child.pid) procs.untrackGroup(child.pid);
      const latencyMs = Date.now() - started;
      if (code !== 0) resolve({ text: '', credits: 0, latencyMs, error: `judge command exit ${code}: ${err.trim().slice(-200)}` });
      else resolve({ text: out.trim(), credits: 0, latencyMs });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

// `parts` (a judge view's cacheParts) are added after the prompt; without them the key is the one from before judge views.
function cacheFileOf(dir, { model, prompt, salt = null, parts = null }) {
  const extra = salt ? salt(model) : null;
  const base = extra === null ? `${model}\n${prompt}` : `${extra}\n${model}\n${prompt}`;
  const sha = crypto.createHash('sha256').update(parts?.length ? `${base}\n${parts.join('\n')}` : base).digest('hex');
  return { sha, file: path.join(dir, `${sha}.json`) };
}

/** True when a stored reply would be served for this call. Reads only; used to plan a pass without calling anything. */
function hasCachedReply(dir, { model, prompt, salt = null, accept = null, parts = null }) {
  const { file } = cacheFileOf(dir, { model, prompt, salt, parts });
  if (!fs.existsSync(file)) return false;
  try {
    const e = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof e.response === 'string' && (!accept || Boolean(accept(e.response)));
  } catch { return false; }
}

// Keyed by hash of (model, prompt). The prompt is stored so a leak scan can run later. `salt(model)` adds more to the key
// (backend, system prompt, Bedrock model id); without it the key is the original one, so earlier cached kiro answers still hit.
// A call may pass `accept(text)`. A reply it rejects is returned to the caller but never written, and a stored reply it
// rejects (or one that is not readable JSON) counts as a miss and is asked for again. The rejected file is kept next to the
// new one as <key>.rejected.json before a valid reply replaces it.
// `parts` are the judge view's cache parts; a reply's `viewRecord` (what the view saw, e.g. the read order) is stored and
// served with it.
function withCache(caller, dir, { salt = null, parts = null } = {}) {
  return async ({ model, prompt, accept = null }) => {
    const { sha, file } = cacheFileOf(dir, { model, prompt, salt, parts });
    let stale = false;
    if (fs.existsSync(file)) {
      let e = null;
      try { e = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { e = null; }
      if (e && typeof e.response === 'string' && (!accept || accept(e.response))) {
        return {
          text: e.response, credits: 0, originalCredits: e.credits, latencyMs: e.latencyMs, cached: true, ...(e.viewRecord ? { viewRecord: e.viewRecord } : {}),
          ...(e.usd !== undefined ? { usd: 0, originalUsd: e.usd, tokens: e.tokens ?? null } : {}),
        };
      }
      stale = true;
    }
    const r = await caller({ model, prompt });
    if (!r.error && r.text && (!accept || accept(r.text))) {
      fs.mkdirSync(dir, { recursive: true });
      if (stale) {
        try { fs.copyFileSync(file, path.join(dir, `${sha}.rejected.json`), fs.constants.COPYFILE_EXCL); } catch { /* an earlier rejected copy stays */ }
      }
      fs.writeFileSync(file, JSON.stringify({
        model, promptSha: sha, prompt, ...(parts?.length ? { cacheParts: parts } : {}), response: r.text, credits: r.credits, latencyMs: r.latencyMs, ...(r.viewRecord ? { viewRecord: r.viewRecord } : {}),
        ...(r.usd !== undefined ? { backend: OPENCODE_BACKEND, bedrockModelId: r.bedrockModelId ?? null, usd: r.usd, tokens: r.tokens ?? null } : {}),
      }));
    }
    return r;
  };
}

module.exports = { makeKiroCaller, makeCmdCaller, withCache, hasCachedReply, cacheFileOf };
