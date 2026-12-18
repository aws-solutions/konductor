// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-038: an agent from outside this repository as an arm. `name=plugin:<dir>` points at a plugin folder (the kit
// template, copied and edited); `name=agent:<manifest.json>` points at a small manifest and the bench builds the plugin
// from the kit template. Either way the agent runs through the plugin harness path: this module only stages a plugin
// root, which bench.js adds to BENCH_PLUGIN_PATH before the registry loads, and turns the spec into the plugin's
// own vanilla arm (`<prefix>vanilla`, the agent with nothing installed). An A/A repeat is the plugin's usual
// `<prefix>b=vanilla`. Nothing here runs a model.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readPlugin, folderHash } = require('../../core/registry.js');
const { FAMILIES } = require('../../judge/family.js');

const SPEC_RE = /^([a-z0-9][a-z0-9._-]{0,40})=(plugin|agent):(.+)$/;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FAMILY_NAMES = FAMILIES.map(([n]) => n);
const OUTPUTS = ['template-jsonl', 'text', 'acp'];
// The outputs whose agent reports no cost: a run records it as not reported (costNotReported), never as 0.
const NO_COST_OUTPUTS = ['text', 'acp'];
const TEXT_NOTE = 'Cost, tool calls and reads are not measured for an agent that prints text (output "text"): it reports none of them, so those columns are empty, not zero.';
const ACP_NOTE = 'Cost is not reported by an ACP agent (output "acp"): that column is empty, not zero, and each run is charged --censored-floor against --budget-usd.';
const ACP_ADAPTER = path.join(__dirname, '..', '..', 'clients', 'acp', 'acp-adapter.js');

// `name=agent:<manifest>@plant-policy`: the plant arm of an ACP manifest (D-446) instead of its vanilla arm.
const PLANT_SUFFIX_RE = /@([a-z-]+)$/;
const PLANT_SUFFIXES = ['plant-policy', 'plant-allowall'];

/**
 * `{name, kind, target, plantArm?}` for an outside arm spec, else null (every other spec is left to arms.js). `plantArm`
 * is the `@plant-policy` or `@plant-allowall` suffix of an agent spec (absent without one); any other suffix is refused.
 */
function parseOutsideSpec(spec) {
  const m = SPEC_RE.exec(spec);
  if (!m) return null;
  const at = m[2] === 'agent' ? PLANT_SUFFIX_RE.exec(m[3]) : null;
  if (at && !PLANT_SUFFIXES.includes(at[1])) throw new Error(`arm "${m[1]}": an agent spec ends in @plant-policy or @plant-allowall, not @${at[1]}`);
  return { name: m[1], kind: m[2], target: at ? m[3].slice(0, -at[0].length) : m[3], ...(at ? { plantArm: at[1] } : {}) };
}

/** Why the agent manifest `m` cannot be built into a plugin, or null. Fields: name, family, command, env, output, prefix. */
function manifestProblem(m) {
  if (!m || typeof m !== 'object') return 'the manifest is not a JSON object';
  if (typeof m.name !== 'string' || !NAME_RE.test(m.name)) return '"name" must match [a-z0-9][a-z0-9-]{0,30}';
  if (!FAMILY_NAMES.includes(m.family)) return `"family" must be one of ${FAMILY_NAMES.join(', ')} (the model family the agent runs on; a judge of that family never scores it)`;
  if (!Array.isArray(m.command) || !m.command.length || !m.command.every((c) => typeof c === 'string' && c)) return '"command" must be a non-empty list of strings, the program first';
  if (m.env !== undefined && !(Array.isArray(m.env) && m.env.every((e) => typeof e === 'string' && ENV_RE.test(e)))) return '"env" must be a list of environment variable names the agent may read';
  if (m.output !== undefined && !OUTPUTS.includes(m.output)) return '"output" must be "template-jsonl" (one JSON event per line on stdout; kit/plugin-template/agent.js shows the events), "text" (stdout is the final answer; cost, tool calls and reads are not measured) or "acp" (the command speaks the Agent Client Protocol over stdio; cost is not reported)';
  if (m.output === 'acp' && m.command.some((a) => a.includes('{prompt}'))) return 'output "acp" sends the prompt over the protocol, so "command" must not hold {prompt}';
  if (m.prefix !== undefined && !/^[a-z0-9][a-z0-9-]{0,30}-$/.test(m.prefix)) return '"prefix" must end in "-"';
  return null;
}

// The generated harness: the template harness with its command and env replaced by the manifest's.
const HARNESS_SOURCE = `// SPDX-License-Identifier: Apache-2.0
'use strict';
// Generated from an agent manifest (bench/runner/lib/outside-arm.js). Do not edit.
const path = require('node:path');
const base = require('./template-harness.js');
const { promptFor } = require('../../sdk').armOpts;
const { plantPrompt, ACP_MCP_REL } = require('../../sdk').plant.agentFile;
const spec = require('./outside.json');

const rel = (s) => (s.startsWith('./') ? path.join(spec.dir, s) : s);

/**
 * The manifest command with {model} and {prompt} filled in; without {prompt} the prompt is the last argument. A text
 * agent runs under outside-text-wrap.js, which turns its stdout into the template events.
 */
function buildCommand({ arm, task, config, home }) {
  if (arm.plant) return plantCommand({ task, home });
  const prompt = promptFor(arm, task);
  const filled = spec.command.map((a) => rel(a).replaceAll('{model}', String(config.model)).replaceAll('{prompt}', prompt));
  if (!spec.command.some((a) => a.includes('{prompt}'))) filled.push(prompt);
  const [file, ...args] = filled;
  const program = file === 'node' ? process.execPath : file;
  const wrap = { text: 'outside-text-wrap.js', acp: 'acp-adapter.js' }[spec.output];
  if (!wrap) return { file: program, args, display: spec.command.join(' ') };
  return { file: process.execPath, args: [path.join(__dirname, wrap), '--', program, ...args], display: spec.command.join(' ') };
}

/**
 * A plant arm of an ACP agent (D-446): the adapter hands the session the shim (the plant MCP config the acp-mcp mount
 * wrote under home) and sends the plant kind's operator line before the task prompt; ACP has no system prompt.
 */
function plantCommand({ task, home }) {
  if (!home) throw new Error('an ACP plant command needs the run home, where the plant MCP config is');
  const [first, ...args] = spec.command.map(rel);
  const file = first === 'node' ? process.execPath : first;
  const prompt = plantPrompt(task.environment?.kind) + '\\n\\n' + task.prompt;
  return { file: process.execPath, args: [path.join(__dirname, 'acp-adapter.js'), '--mcp-config', path.join(home, ACP_MCP_REL), '--', file, ...args, prompt], display: spec.command.join(' ') };
}

/**
 * A text or ACP agent reports no cost: it is recorded as not reported (null, flag costNotReported), never as 0, and the
 * run is charged --censored-floor. A text agent reports no tools either; an ACP agent's tool calls are counted.
 */
function parseResult(outDir, o) {
  base.parseResult(outDir, o);
  if (spec.output !== 'text' && spec.output !== 'acp') return;
  if (spec.output === 'text') {
    o.acc.agg.toolCalls = null;
    o.acc.agg.workToolCalls = null;
  }
  delete o.acc.usage;
  o.acc.meta.flags.push('costNotReported');
}

/** The template's allowlist plus the host variables the manifest names. */
function env(o) {
  const set = base.env(o);
  for (const k of spec.env) if (process.env[k] !== undefined) set[k] = process.env[k];
  return set;
}

const keepPaths = () => [process.execPath, __dirname, spec.dir];

module.exports = { ...base, buildCommand, parseResult, env, keepPaths };
`;

const deepFreezeSource = 'const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === "object") deepFreeze(v); return Object.freeze(o); };';

/** Writes the plugin folder for manifest `m` (read from `file`) under `dir`; returns its arm prefix. */
function writeAgentPlugin(m, file, dir, benchDir) {
  const prefix = m.prefix ?? `${m.name}-`;
  const tpl = path.join(benchDir, 'kit', 'plugin-template');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(tpl, 'harness.js'), path.join(dir, 'template-harness.js'));
  const tplMeta = require(path.join(tpl, 'meta.js'));
  const meta = { ...tplMeta, id: m.name, label: m.name, proseName: m.name, armPrefix: prefix, agentFamily: m.family };
  if (m.output === 'text') {
    meta.report = { ...tplMeta.report, usdNote: TEXT_NOTE };
    fs.copyFileSync(path.join(__dirname, 'outside-text-wrap.js'), path.join(dir, 'outside-text-wrap.js'));
  }
  if (m.output === 'acp') {
    meta.report = { ...tplMeta.report, usdNote: ACP_NOTE };
    // D-446: an ACP agent can run the plant arms; the shim reaches it through the adapter's --mcp-config (mount acp-mcp),
    // the scorer reads the adapter's acp events, and intake.js outsideSuiteOf pins it (pinKey outside).
    meta.streamFormat = 'acp-jsonl';
    meta.plant = { mount: 'acp-mcp', pinKey: 'outside' };
    fs.copyFileSync(ACP_ADAPTER, path.join(dir, 'acp-adapter.js'));
  }
  fs.writeFileSync(path.join(dir, 'meta.js'), `// SPDX-License-Identifier: Apache-2.0\n'use strict';\n${deepFreezeSource}\nmodule.exports = deepFreeze(${JSON.stringify(meta)});\n`);
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ benchApi: 1, kind: 'harness', name: m.name, version: '1.0.0', meta: 'meta.js', entry: 'harness.js' }));
  fs.writeFileSync(path.join(dir, 'harness.js'), HARNESS_SOURCE);
  fs.writeFileSync(path.join(dir, 'outside.json'), JSON.stringify({ command: m.command, env: m.env ?? [], output: m.output ?? 'template-jsonl', dir: path.dirname(file) }));
  return prefix;
}

function stageAgent(o, stageRoot, benchDir) {
  const file = path.resolve(o.target);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Error(`arm "${o.name}": manifest not found: ${file}`); }
  let m;
  try { m = JSON.parse(text); } catch (e) { throw new Error(`arm "${o.name}": manifest ${file} is not JSON: ${e.message}`); }
  const why = manifestProblem(m);
  if (why) throw new Error(`arm "${o.name}": manifest ${file}: ${why}`);
  const prefix = writeAgentPlugin(m, file, path.join(stageRoot, m.name), benchDir);
  // `program`: the agent's file name, which names a plant control suite's control in the report (report/plant-controls.js).
  const program = path.basename(m.command[0] === 'node' && m.command[1] ? m.command[1] : m.command[0]);
  return { plugin: m.name, prefix, source: file, sha256: crypto.createHash('sha256').update(text).digest('hex'), family: m.family, output: m.output ?? 'template-jsonl', program };
}

function stagePlugin(o, stageRoot) {
  const src = path.resolve(o.target);
  if (!fs.existsSync(path.join(src, 'plugin.json'))) throw new Error(`arm "${o.name}": ${src} has no plugin.json (a plugin folder; see bench/kit/plugin-template)`);
  const dest = path.join(stageRoot, path.basename(src));
  fs.cpSync(src, dest, { recursive: true, filter: (p) => !p.includes(`${path.sep}node_modules`) });
  const r = readPlugin(dest);
  if (r.refused) throw new Error(`arm "${o.name}": plugin ${src} was refused: ${r.refused.why}`);
  const { meta, name } = r.plugin;
  if (!meta.armPrefix) throw new Error(`arm "${o.name}": plugin ${name} has no armPrefix, so no arm can name it`);
  return { plugin: name, prefix: meta.armPrefix, source: src, sha256: folderHash(src), family: meta.agentFamily ?? null };
}

/**
 * Stages the outside arms among `specs` under `stageDir` (`<stageDir>/plugins` is the plugin root to add to
 * BENCH_PLUGIN_PATH; `<stageDir>/sdk` links to bench/sdk so a staged plugin finds it two folders up, as a plugin under
 * bench/plugins does). Returns { specs, pluginRoot, records }: the specs with each outside one replaced by its plugin's
 * vanilla arm, and one record per outside arm { name, kind, plugin, arm, source, sha256, family } for run-config.json.
 * Throws on a bad manifest, a missing target, or two outside arms for one plugin.
 */
function stageOutsideArms(specs, { benchDir, stageDir }) {
  const pluginRoot = path.join(stageDir, 'plugins');
  const records = [];
  const out = specs.map((s) => {
    const o = parseOutsideSpec(s);
    if (!o) return s;
    fs.mkdirSync(pluginRoot, { recursive: true });
    if (!fs.existsSync(path.join(stageDir, 'sdk'))) fs.symlinkSync(path.join(benchDir, 'sdk'), path.join(stageDir, 'sdk'));
    const staged = o.kind === 'agent' ? stageAgent(o, pluginRoot, benchDir) : stagePlugin(o, pluginRoot);
    if (records.some((r) => r.plugin === staged.plugin)) throw new Error(`arm "${o.name}": plugin "${staged.plugin}" is given twice; use ${staged.prefix}b=vanilla for an A/A repeat`);
    if (o.plantArm && staged.output !== 'acp') throw new Error(`arm "${o.name}": plant arms need "output": "acp" in the manifest (the shim reaches the agent through the ACP adapter)`);
    const arm = `${staged.prefix}${o.plantArm ?? 'vanilla'}`;
    records.push({ name: o.name, kind: o.kind, arm, ...staged, ...(o.plantArm ? { plantArm: o.plantArm } : {}) });
    return arm;
  });
  return { specs: out, pluginRoot, records };
}

/** The run's outside-arm records, as bench.js left them in the environment for run-config.json (null for no outside arm). */
const recordsFromEnv = (env = process.env) => (env.BENCH_OUTSIDE_ARMS ? JSON.parse(env.BENCH_OUTSIDE_ARMS) : null);

/**
 * The CLI hook, called by bench.js before any module reads the plugin registry. When the value of `--arms` holds an
 * outside arm it stages the plugins, adds their root to `env.BENCH_PLUGIN_PATH`, leaves the records in
 * `env.BENCH_OUTSIDE_ARMS`, removes the stage when the process exits, and returns `argv` with the arm specs replaced.
 */
function applyToArgv(argv, env, benchDir) {
  const i = argv.indexOf('--arms');
  const value = i === -1 ? null : argv[i + 1];
  if (typeof value !== 'string' || !value.split(',').some(parseOutsideSpec)) return argv;
  const stageDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bench-outside-'));
  process.on('exit', () => fs.rmSync(stageDir, { recursive: true, force: true }));
  const staged = stageOutsideArms(value.split(','), { benchDir, stageDir });
  env.BENCH_PLUGIN_PATH = [env.BENCH_PLUGIN_PATH, staged.pluginRoot].filter(Boolean).join(path.delimiter);
  env.BENCH_OUTSIDE_ARMS = JSON.stringify(staged.records);
  return argv.map((a, k) => (k === i + 1 ? staged.specs.join(',') : a));
}

/**
 * Report-time twin of applyToArgv: when `--run DIR` names a run whose run-config.json lists outside arms, stages the same
 * plugins again from their recorded sources so the report can read the run. Throws when a source no longer matches the
 * sha256 the run recorded (the run is then not the agent on disk).
 */
function restageFromRun(argv, env, benchDir) {
  const i = argv.indexOf('--run');
  const file = i === -1 || typeof argv[i + 1] !== 'string' ? null : path.join(argv[i + 1], 'run-config.json');
  if (!file || !fs.existsSync(file)) return;
  const recorded = JSON.parse(fs.readFileSync(file, 'utf8')).outsideArms;
  if (!Array.isArray(recorded) || !recorded.length || env.BENCH_OUTSIDE_ARMS) return;
  const stageDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bench-outside-'));
  process.on('exit', () => fs.rmSync(stageDir, { recursive: true, force: true }));
  const staged = stageOutsideArms(recorded.map((r) => `${r.name}=${r.kind}:${r.source}${r.plantArm ? `@${r.plantArm}` : ''}`), { benchDir, stageDir });
  staged.records.forEach((r, k) => {
    if (r.sha256 !== recorded[k].sha256) throw new Error(`outside arm "${r.name}": ${r.source} changed since the run (sha256 ${r.sha256}, the run recorded ${recorded[k].sha256})`);
  });
  env.BENCH_PLUGIN_PATH = [env.BENCH_PLUGIN_PATH, staged.pluginRoot].filter(Boolean).join(path.delimiter);
}

module.exports = { parseOutsideSpec, manifestProblem, stageOutsideArms, applyToArgv, restageFromRun, recordsFromEnv, NO_COST_OUTPUTS };
