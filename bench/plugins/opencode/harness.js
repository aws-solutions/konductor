// SPDX-License-Identifier: Apache-2.0
'use strict';

// The opencode harness: `opencode run` on Amazon Bedrock, pinned to one release. Konductor arms install the
// ref's `claude` harness content, translated to opencode agent files. Usage comes from the session database.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseStream } = require('../../sdk').stream;
const sandbox = require('../../sdk').sandbox;
const { ALLOW } = require('../../sdk').env;
const { translateAll } = require('./translate.js');
const { aggregateEvents, queryRollup, totalTokens, zeroTokens } = require('./parse.js');
const { installCredentials, removeCredentials, readProfile } = require('./creds.js');
const { prepareQueryDir } = require('./query.js');
const { copyPlainFile } = require('../../sdk').safeCopy;
const { scrubTreeDetailed } = require('../../sdk').hygiene;
const { secretLiterals } = require('../../sdk').scrub;
const skills = require('../../sdk').skills;
const { promptFor } = require('../../sdk').armOpts;
const { gatewayOf } = require('../../sdk').bedrockGateway;
const { OPENCODE_CONFIG_REL: PLANT_CONFIG_REL, AGENT_NAME: PLANT_AGENT } = require('../../sdk').plant.agentFile;

const id = 'opencode';
const meta = require('./meta.js');
const VERSION = '1.19.5';
const PROVIDER = 'amazon-bedrock';
const DEFAULT_MODEL = 'global.anthropic.claude-sonnet-5-5';
const REGION = 'us-east-1';
const VARIANTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Without --title opencode makes a hidden call to a small model whose usage is recorded nowhere.
const TITLE = 'bench';
const BUILTIN_AGENTS = ['build', 'plan', 'general', 'explore'];
const THROTTLE = /throttl|too many requests|rate.?limit|\b429\b/i;

function variantOf(effort) {
  if (!VARIANTS.includes(effort)) throw new Error(`--effort ${effort} has no opencode variant (use ${VARIANTS.join(', ')})`);
  return effort;
}

const platformPackages = () => {
  const base = `opencode-${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
  return [base, `${base}-baseline`];
};

/** Whether `bin` is one of bench's own opencode plant controls: named `<control>-opencode`, its file in physical/controls (D-311). */
function isPlantControl(bin) {
  if (!/-opencode$/.test(path.basename(bin))) return false;
  try { return path.dirname(fs.realpathSync(bin)) === fs.realpathSync(path.join(__dirname, '..', '..', 'physical', 'controls')); } catch { return false; }
}

function versionOfBin(bin) {
  return sandbox.versionOf(bin);
}

/**
 * The opencode binary this run uses. Without an override it is `opencode-ai@VERSION` installed into
 * `<cacheDir>/opencode-VERSION` (npm cache and HOME kept inside cacheDir, install scripts off, nothing global).
 */
function resolveOpencode({ cacheDir, binOverride = null }) {
  let bin = binOverride ? path.resolve(binOverride) : null;
  if (!bin) {
    const prefix = path.join(cacheDir, `opencode-${VERSION}`);
    const find = () => platformPackages().map((p) => path.join(prefix, 'node_modules', p, 'bin', 'opencode')).find((f) => fs.existsSync(f) && versionOfBin(f) === VERSION);
    bin = find();
    if (!bin) {
      const npmHome = path.join(cacheDir, 'npm-home');
      fs.mkdirSync(npmHome, { recursive: true });
      sandbox.run('npm', ['install', '--prefix', prefix, `opencode-ai@${VERSION}`, '--ignore-scripts', '--no-audit', '--no-fund'], {
        env: { ...process.env, HOME: npmHome, npm_config_cache: path.join(cacheDir, 'npm-cache') },
      });
      bin = find();
    }
    if (!bin) throw new Error(`opencode ${VERSION} binary not found after install under ${prefix}`);
  }
  const version = versionOfBin(bin);
  if (!version) throw new Error(`${bin} did not report a version`);
  if (!binOverride && version !== VERSION) throw new Error(`expected opencode ${VERSION}, found ${version}`);
  return { bin, version, sha256: sandbox.sha256File(bin), pinned: VERSION, control: Boolean(binOverride) && isPlantControl(bin) };
}

function resolveRipgrep(override, pathEnv = process.env.PATH) {
  if (override) return path.resolve(override);
  for (const dir of (pathEnv || '').split(path.delimiter).filter(Boolean)) {
    const f = path.join(dir, 'rg');
    try { fs.accessSync(f, fs.constants.X_OK); return fs.realpathSync(f); } catch { /* next */ }
  }
  return null;
}

function configJson({ konductor }) {
  const cfg = { $schema: 'https://opencode.ai/config.json', share: 'disabled', snapshot: false, autoupdate: false, enabled_providers: [PROVIDER] };
  if (konductor) cfg.agent = Object.fromEntries(BUILTIN_AGENTS.map((n) => [n, { disable: true }]));
  // With a gateway the provider's endpoint is the gateway; the token goes in as the provider's bearer token (see envSetup).
  const gateway = gatewayOf(process.env);
  if (gateway) cfg.provider = { [PROVIDER]: { options: { endpoint: gateway.url } } };
  return cfg;
}

const countDirs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;

// Fills the scratch HOME: config, translated agents and skills (konductor arms), a ripgrep copy, credentials.
function installInto(home, { arm, prepared, ctx, config, outDir, credentials = true }) {
  const cfgDir = path.join(home, CONFIG_REL);
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'opencode.json'), JSON.stringify(configJson({ konductor: !arm.vanilla }), null, 2) + '\n');
  const meta = {};
  const log = [`opencode ${ctx.opencode?.version ?? 'unknown'}, model ${PROVIDER}/${config.model}, variant ${variantOf(config.effort)}`];
  if (!arm.vanilla) {
    const t = translateAll(path.join(prepared.claudeDir, 'agents'), path.join(cfgDir, 'agents'), { model: `${PROVIDER}/${config.model}`, variant: variantOf(config.effort) });
    fs.cpSync(path.join(prepared.claudeDir, 'skills'), path.join(cfgDir, 'skills'), { recursive: true });
    meta.rewrittenAgents = t.agents;
    meta.modelNormalized = true;
    log.push(`agents: ${t.agents.join(', ')}`, `skipped variants: ${t.skipped.join(', ') || 'none'}`, `skills: ${countDirs(path.join(cfgDir, 'skills'))}`);
    for (const [name, tools] of Object.entries(t.dropped)) log.push(`dropped from ${name}: ${tools.join(', ')}`);
  }
  if (ctx.rgBin) {
    const rg = path.join(home, '.cache', 'opencode', 'bin', 'rg');
    fs.mkdirSync(path.dirname(rg), { recursive: true });
    fs.copyFileSync(ctx.rgBin, rg);
    fs.chmodSync(rg, 0o755);
  }
  if (credentials && !gatewayOf(process.env)) installCredentials({ credsFile: ctx.awsCredsFile, profile: ctx.awsProfile, home, region: REGION });
  if (outDir) fs.writeFileSync(path.join(outDir, 'install.log'), `${log.join('\n')}\n`);
  return meta;
}

function envSetup({ arm, config, ctx, home, tmpdir }) {
  const env = {};
  for (const k of ALLOW) if (process.env[k] !== undefined) env[k] = process.env[k];
  const set = {
    HOME: home,
    TMPDIR: tmpdir || path.join(home, 'tmp'),
    TERM: 'dumb',
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    AWS_REGION: REGION,
    AWS_DEFAULT_REGION: REGION,
    AWS_EC2_METADATA_DISABLED: 'true',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_PURE: '1',
  };
  if (!arm.vanilla) set.KONDUCTOR_TELEMETRY = 'off';
  // The agent holds no key with a gateway: only its bearer token (the variable opencode reads for Bedrock). Otherwise it reads the
  // profile of the credentials file copied into its HOME.
  const gateway = gatewayOf(process.env);
  if (gateway) set.AWS_BEARER_TOKEN_BEDROCK = gateway.token;
  else Object.assign(set, { AWS_PROFILE: ctx.awsProfile, AWS_SHARED_CREDENTIALS_FILE: path.join(home, '.aws', 'credentials'), AWS_CONFIG_FILE: path.join(home, '.aws', 'config') });
  // A plant arm (oc-plant-*) reads the plant config the plant mount writes (the shim as its only MCP server, the plant
  // agent). Code Mode stays off, so each plant call is its own tool_use event the stream reader can pair.
  if (arm.plant) Object.assign(set, { OPENCODE_CONFIG: path.join(home, PLANT_CONFIG_REL), OPENCODE_EXPERIMENTAL_CODE_MODE: '0' });
  Object.assign(env, set);
  return { env, set, unset: [], keys: Object.keys(env).sort() };
}

const env = (o) => envSetup(o).env;

// resume: {sessionId, prompt} continues the session of an earlier turn (`-s`, or `-c` for the latest one).
// A plant arm runs the `plant` agent of the plant config (env OPENCODE_CONFIG); it installs no konductor agent.
function buildCommand({ arm, task, config, ctx, cwd, resume = null }) {
  const args = ['run', '--dir', cwd, '-m', `${PROVIDER}/${config.model}`, '--variant', variantOf(config.effort), '--format', 'json', '--auto', '--title', TITLE];
  const agent = arm.plant ? PLANT_AGENT : arm.agent;
  if (agent) args.push('--agent', agent);
  if (resume) args.push(...(resume.sessionId ? ['-s', resume.sessionId] : ['-c']));
  args.push(resume ? resume.prompt : promptFor(arm, task));
  return { file: ctx.opencode.bin, args, display: `opencode ${args.map((a) => JSON.stringify(a)).join(' ')}` };
}

function dbRunner(bin, { env: queryEnv, cwd }) {
  return (sql) => JSON.parse(execFileSync(bin, ['db', sql, '--format', 'json'], { env: queryEnv, cwd, encoding: 'utf8', input: '', timeout: 60000, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] }));
}

// The post-run query never sees the scratch HOME: it gets a fresh config, a copy of the database files and a
// minimal environment (see query.js). Only the fixed offline switches are taken from the run env.
function queryDir({ outDir, home, tmpdir, arm, ctx, config }) {
  const { set } = envSetup({ arm, config, ctx, home, tmpdir });
  const flags = Object.fromEntries(Object.entries(set).filter(([k]) => /^OPENCODE_(DISABLE_|PURE$)/.test(k)));
  return prepareQueryDir({ outDir, home, dataHome: set.XDG_DATA_HOME, config: configJson({ konductor: !arm.vanilla }), flags });
}

// Why the usage query could not run, as a short fixed sentence: the error text names host paths and the output goes into
// result.json. A link or non-regular file where the database should be is something the agent planted, so it also flags.
function usageFailure(e) {
  const msg = String(e?.message ?? '');
  if (/symlink|not a plain|not a regular file/.test(msg)) return { reason: 'a link or non-regular file in the usage database path, nothing was copied or queried', tamper: true };
  if (/would exceed/.test(msg)) return { reason: 'the usage database is over the copy size limit', tamper: false };
  if (e instanceof SyntaxError) return { reason: 'opencode db printed output that is not JSON', tamper: false };
  if (typeof e?.status === 'number') return { reason: `opencode db exited with status ${e.status}`, tamper: false };
  if (typeof e?.code === 'string' && /^[A-Z0-9_]+$/.test(e.code)) return { reason: `the usage query failed (${e.code})`, tamper: false };
  return { reason: 'the usage query failed', tamper: false };
}

// What the runner needs to know after one turn: how it ended and what the agent said last.
function turnSummary(streamText) {
  const a = aggregateEvents(parseStream(streamText).events);
  return { sessionId: a.sessionId, runFinishedStatus: a.runFinishedStatus, stopReason: a.stopReason, finalText: a.finalText, askedUser: a.askedUser };
}

// Parses the event stream and the session database. Fills `acc` so a throw part-way keeps what was read.
function parseResult(outDir, { home, tmpdir, acc, arm, ctx, config }) {
  const streamText = fs.readFileSync(path.join(outDir, 'stream.jsonl'), 'utf8');
  const { events } = parseStream(streamText);
  const a = aggregateEvents(events);
  acc.skills = skills.captureSkills({ runtime: 'opencode', events, arm, ctx });
  let stderr = '';
  try { stderr = fs.readFileSync(path.join(outDir, 'stderr.txt'), 'utf8'); } catch { /* none */ }
  acc.transcript = { bytes: Buffer.byteLength(streamText), chars: streamText.length, partial: false };

  let rollup = null;
  let q = null;
  let failure = null;
  try {
    q = queryDir({ outDir, home, tmpdir, arm, ctx, config });
    rollup = queryRollup(dbRunner(ctx.opencode.bin, q), a.sessionId);
  } catch (e) {
    failure = usageFailure(e);
  } finally {
    if (q) q.cleanup();
  }
  const flags = acc.meta.flags;
  if (!rollup) {
    flags.push('usageUnavailable');
    failure ??= { reason: 'the usage database held no session for this run', tamper: false };
    acc.meta.usageUnavailableReason = failure.reason;
    if (failure.tamper) flags.push('usageDbTampered');
  } else {
    if (rollup.orphanSessions.length) flags.push('orphanSessions');
    const streamDone = a.runFinishedStatus !== null;
    const same = (x, y) => Object.keys(x).every((k) => x[k] === y[k]);
    if (streamDone && (!same(rollup.root.tokens, a.tokens) || Math.abs(rollup.root.costUsd - a.costUsd) > 1e-6)) flags.push('usageMismatch');
    if (rollup.variants.some((v) => v !== config.effort)) flags.push('variantMismatch');
  }
  if (THROTTLE.test([...a.errors, stderr.slice(-4000)].join('\n'))) flags.push('throttled');

  const tokens = rollup ? rollup.tokens : a.tokens;
  const toolNames = rollup ? rollup.toolNames : a.toolNames;
  const toolCalls = rollup ? rollup.toolCalls : a.toolCalls;
  const subagentCalls = rollup ? rollup.subagentCalls : (a.toolNames.task || 0);
  const finalText = a.finalText === null ? null : a.finalText.slice(0, 20000);
  // Only the parent session is in the stream; delegations by subagents are not visible here.
  const delegatedTo = {};
  const seenTasks = new Set();
  for (const ev of events) {
    const p = ev?.type === 'tool_use' ? ev.part : null;
    if (p?.tool !== 'task' || (p.callID && seenTasks.has(p.callID))) continue;
    if (p.callID) seenTasks.add(p.callID);
    const n = p.state?.input?.subagent_type ?? '(unnamed)';
    delegatedTo[n] = (delegatedTo[n] || 0) + 1;
  }
  acc.agg = {
    delegatedTo,
    sessionId: a.sessionId, sessionIds: a.sessionId ? [a.sessionId] : [], runFinishedStatus: a.runFinishedStatus, stopReason: a.stopReason,
    credits: 0, meteringEntries: 0, nonCreditUnits: [], turnDurationMs: a.turnDurationMs, contextUsagePercentage: null,
    toolCalls, workToolCalls: toolCalls - subagentCalls, subagentCalls, toolNames, skillsMcpOk: null,
    finalText, finalTextTruncated: a.finalText === null ? null : a.finalText.length > 20000, askedUser: a.askedUser,
  };
  acc.session = rollup ? { model: rollup.rootModel, totalRequestCount: rollup.modelCalls } : null;
  acc.usage = {
    tokens: { ...tokens, total: totalTokens(tokens) },
    costUsd: rollup ? rollup.costUsd : a.costUsd,
    modelCalls: rollup ? rollup.modelCalls : a.steps,
    sessions: rollup ? rollup.sessions : 1,
    variants: rollup ? rollup.variants : [],
  };
  return acc;
}

// A plant run also keeps its plant config as installed-mcp.json, the evidence name the archive keeps uncompressed.
function collectArtifacts(home, outDir) {
  for (const [rel, name] of [[path.join(CONFIG_REL, 'opencode.json'), 'installed-config.json'], [PLANT_CONFIG_REL, 'installed-mcp.json']]) {
    copyPlainFile(home, rel, path.join(outDir, name));
  }
}

// A model can print files in its HOME, so exact secret values are scrubbed from every output.
function secrets(ctx) {
  try { return readProfile(ctx.awsCredsFile, ctx.awsProfile).secrets; } catch { return []; }
}

function finalize(outDir, ctx) {
  return scrubTreeDetailed(outDir, secretLiterals(process.env, secrets(ctx)), { shapes: true });
}

function prepareArm(arm, ctx) {
  const dir = sandbox.buildDirOf(ctx, 'opencode', arm);
  const exportDir = path.join(dir, 'src');
  const bin = path.join(dir, 'konductor');
  const claudeDir = path.join(dir, 'claude-install', '.claude');
  const readyFile = path.join(dir, '.ready');
  try {
    const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
    if (sandbox.readyMatches(ready, arm) && fs.existsSync(path.join(claudeDir, 'agents', 'konductor.md'))) {
      return { exportDir, bin, claudeDir, mcpSha256: null, cliSha256: ready.cliSha256, cached: true };
    }
  } catch { /* rebuild */ }
  fs.rmSync(dir, { recursive: true, force: true });
  sandbox.exportArm(arm, ctx, exportDir);
  sandbox.buildCli(exportDir, bin, ctx);
  sandbox.synthArm(bin, exportDir);
  sandbox.runKonductor(bin, ['install', '--harness', 'claude', '--from', exportDir, '--target', path.join(dir, 'claude-install'), '--no-telemetry'], { home: path.join(dir, 'home') });
  const cliSha256 = sandbox.sha256File(bin);
  fs.writeFileSync(readyFile, JSON.stringify({ commitSha: arm.commitSha, contentHash: arm.contentHash ?? null, cliSha256 }) + '\n');
  return { exportDir, bin, claudeDir, mcpSha256: null, cliSha256, cached: false };
}

// Installs into a throwaway HOME and asks opencode to load the konductor agent, before any model call is made.
function trialInstall(prepared, ctx) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'w-'));
  try {
    const meta = installInto(home, { arm: { vanilla: false }, prepared, ctx, config: ctx.config, outDir: null, credentials: false });
    const tmpdir = path.join(home, 'tmp');
    fs.mkdirSync(tmpdir, { recursive: true });
    execFileSync(ctx.opencode.bin, ['debug', 'agent', 'konductor'], { env: env({ arm: { vanilla: false }, config: ctx.config, ctx, home, tmpdir }), input: '', stdio: ['pipe', 'ignore', 'pipe'], timeout: 60000 });
    prepared.skillInfo = skills.opencodeSkillInfo(path.join(home, CONFIG_REL), prepared.exportDir);
    return meta.rewrittenAgents;
  } catch (e) {
    throw new Error(`opencode cannot load the installed agents: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const keepPaths = (ctx) => [ctx.opencode?.bin, ctx.rgBin].filter(Boolean);

const rc = () => require('../../sdk').runconfig;

// Where opencode reads its config under HOME (XDG_CONFIG_HOME is HOME/.config); the judge backend uses it too.
const CONFIG_REL = path.join('.config', 'opencode');

const flagValueOf = (opts, name) => (opts[name] && opts[name] !== true ? opts[name] : null);

/**
 * The credentials file and profile a run copies into the agent's HOME (run-cmd.js runPaths): --aws-creds-file (needed)
 * and --aws-profile (default `bench`). Throws when the file is not given or has no such profile.
 */
function credentialsFile({ opts }) {
  if (gatewayOf(process.env)) return { awsCredsFile: null, awsProfile: null };
  const file = opts['aws-creds-file'];
  if (!file || file === true) throw new Error('--aws-creds-file is required for opencode arms');
  const awsCredsFile = require('node:path').resolve(file);
  const awsProfile = opts['aws-profile'] && opts['aws-profile'] !== true ? opts['aws-profile'] : 'bench';
  readProfile(awsCredsFile, awsProfile);
  return { awsCredsFile, awsProfile };
}

/** The opencode binary, ripgrep and credentials of a run, set on `ctx` (run-cmd.js, DEBT D-24). Throws without ripgrep. */
function setUpRun(ctx, { opts, cacheDir, awsCredsFile, awsProfile, config, log }) {
  ctx.opencode = resolveOpencode({ cacheDir, binOverride: flagValueOf(opts, 'opencode-bin') });
  ctx.rgBin = resolveRipgrep(flagValueOf(opts, 'rg-bin'));
  if (!ctx.rgBin) throw new Error('ripgrep (rg) not found on PATH; install it or pass --rg-bin PATH (opencode would otherwise download it at run time)');
  Object.assign(ctx, { awsCredsFile, awsProfile });
  log(`opencode ${ctx.opencode.version} (${ctx.opencode.bin}), sha256 ${ctx.opencode.sha256.slice(0, 12)}, model ${PROVIDER}/${config.model}, variant ${config.effort}, region ${REGION}`);
}

/** The environment facts a run records (run-harness.js envInfoOf): the opencode version and region. */
const runEnvInfo = ({ ctx }) => ({ kiroCliVersion: null, harnessVersion: ctx.opencode.version, modelListSnapshotPath: null, region: REGION });

/** The harness part of the run config (run-harness.js harnessRunConfig): the pinned package, binary, model and region. */
function harnessRunConfig({ ctx, config, awsProfile }) {
  return {
    harnessVersion: ctx.opencode.version,
    opencode: {
      npmPackage: `opencode-ai@${VERSION}`, version: ctx.opencode.version, binaryPath: ctx.opencode.bin, binarySha256: ctx.opencode.sha256,
      provider: PROVIDER, modelId: config.model, region: REGION, variant: config.effort, title: TITLE,
      awsProfile, ripgrep: ctx.rgBin,
      promptCache: 'Bedrock prompt cache lives about 5 minutes; back-to-back runs can read cache written by the previous run, so cache read and write vary with run order (seeded shuffle kept)',
    },
    env: rc().envPolicy(process.env, []),
  };
}

/** The agent env env.json describes for a konductor or vanilla arm. */
const envOfArm = ({ konductor, config, ctx }) => envSetup({ arm: { vanilla: !konductor }, config, ctx, home: '<run-home>' });

/** The run's model config from --model and --effort (run-cmd.js): opencode's default model, the effort as a variant. */
const modelConfig = ({ opts, defaultEffort }) => ({ model: opts.model || DEFAULT_MODEL, effort: variantOf(opts.effort || defaultEffort) });

module.exports = {
  CONFIG_REL, id, meta, VERSION, PROVIDER, DEFAULT_MODEL, REGION, VARIANTS, TITLE, THROTTLE, BUILTIN_AGENTS, modelConfig, credentialsFile, setUpRun, runEnvInfo, harnessRunConfig, envOfArm,
  prepareArm, requiredPaths: ['cli/konductor-rs/Cargo.toml'], trialInstall, installInto, buildCommand, env, streams: require('./streams.js'), credentialEnv: ['AWS_SHARED_CREDENTIALS_FILE'], envSetup, removeCredentials, keepPaths, parseResult, turnSummary, collectArtifacts, finalize, secrets,
  resolveOpencode, resolveRipgrep, variantOf, zeroTokens, configJson, readProfile,
};
