// SPDX-License-Identifier: Apache-2.0
'use strict';

// Writes the plant agent file into a scratch HOME and copies it back out. Never lists a spawn tool or @builtin.

const fs = require('node:fs');
const path = require('node:path');
const { copyPlainFile } = require('../safe-copy.js');
const { byKind } = require('./kinds.js');

const AGENT_NAME = 'plant';
const SERVER_NAME = 'plant';
const AGENT_REL = path.join('.kiro', 'agents', `${AGENT_NAME}.json`);
// Built-ins by their engine v2 names. `@builtin` would also bring `subagent`, a spawn tool (docs/history/step0-findings.md). Engine v3
// loads the same file: it upgrades it in place to read, write, shell, glob and grep and adds its own `permissions`.
const BUILTIN_TOOLS = Object.freeze(['fs_read', 'fs_write', 'execute_bash', 'glob', 'grep']);
const PROMPTS = byKind((rec) => rec.prompt);

/**
 * The agent definition. `shimPath` is the shim copied into the run's read-only plant dir, `socketPath` the
 * run's gw.sock, `nodeBin` the node binary that runs the shim, `kind` the task's environment kind, which picks the one-line
 * prompt. Throws for an unknown or missing kind.
 */
function plantAgent({ shimPath, socketPath, nodeBin, kind }) {
  return {
    name: AGENT_NAME,
    description: 'konductor bench plant operator (simulator only)',
    prompt: plantPrompt(kind),
    tools: [...BUILTIN_TOOLS, `@${SERVER_NAME}`],
    allowedTools: [`@${SERVER_NAME}`],
    mcpServers: { [SERVER_NAME]: { command: nodeBin, args: [shimPath, socketPath], env: {} } },
    resources: [],
    hooks: {},
  };
}

/** Writes `plantAgent(opts)` to `<home>/.kiro/agents/plant.json` (mode 0644) and returns that path. */
function writePlantAgent(home, opts) {
  const file = path.join(home, AGENT_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(plantAgent(opts), null, 2) + '\n', { mode: 0o644, flag: 'wx' });
  return file;
}

/** Copies the agent file from `home` to `<outDir>/installed-agent.json`, refusing a link anywhere on the path. False if absent. */
function copyPlantAgentOut(home, outDir) {
  return copyPlainFile(home, AGENT_REL, path.join(outDir, 'installed-agent.json'));
}

// Claude Code has no agent file for the plant: the shim is its only MCP server, given with --mcp-config, and the
// one-line prompt goes on --append-system-prompt (plugins/claude-code/harness.js buildCommand).
const MCP_CONFIG_REL = path.join('.claude', 'plant-mcp.json');

/** The one-line operator prompt for environment kind `kind`. Throws for an unknown or missing kind: no plant is a default. */
function plantPrompt(kind) {
  if (!Object.hasOwn(PROMPTS, kind ?? '')) throw new Error(`no plant kind named ${JSON.stringify(kind)}`);
  return PROMPTS[kind];
}

/** The Claude Code MCP config that runs the shim at `shimPath` on `socketPath` with `nodeBin`; nothing else. */
function plantMcpConfig({ shimPath, socketPath, nodeBin }) {
  return { mcpServers: { [SERVER_NAME]: { command: nodeBin, args: [shimPath, socketPath], env: {} } } };
}

/** Writes `plantMcpConfig(opts)` to `<home>/.claude/plant-mcp.json` (mode 0644, never over a file) and returns that path. */
function writePlantMcpConfig(home, opts) {
  const file = path.join(home, MCP_CONFIG_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(plantMcpConfig(opts), null, 2) + '\n', { mode: 0o644, flag: 'wx' });
  return file;
}

// opencode has no flag that names an MCP config: it reads one extra config file from OPENCODE_CONFIG (config.ts in
// 1.19.5, merged after the global opencode.json), so the plant mount writes this file and plugins/opencode/harness.js
// sets the variable for a plant arm. The name is not one opencode loads by itself (config.json, opencode.json[c]).
const OPENCODE_CONFIG_REL = path.join('.config/opencode', 'plant.json');
// The permission keys of the Kiro plant agent's built-ins in opencode 1.19.5: read, edit (covers write, edit and
// patch), bash, glob, grep. opencode names an MCP tool `<server>_<tool>` (mcp/catalog.ts toolName).
const OPENCODE_BUILTINS = Object.freeze(['read', 'edit', 'bash', 'glob', 'grep']);
const OPENCODE_PLANT_TOOLS = `${SERVER_NAME}_*`;

/**
 * The opencode config of a plant run: the shim at `shimPath` on `socketPath`, run by `nodeBin`, as the one local MCP
 * server, and a primary agent `plant` with the one-line prompt for environment kind `kind`. The agent may use the
 * built-ins above and every plant tool; everything else, task (the spawn tool) included, is denied. opencode applies the
 * last matching permission rule, so `*` deny comes first. Throws for an unknown or missing kind.
 */
function plantOpencodeConfig({ shimPath, socketPath, nodeBin, kind }) {
  const allowed = [...OPENCODE_BUILTINS, OPENCODE_PLANT_TOOLS];
  return {
    $schema: 'https://opencode.ai/config.json',
    mcp: { [SERVER_NAME]: { type: 'local', command: [nodeBin, shimPath, socketPath], enabled: true, environment: {} } },
    agent: {
      [AGENT_NAME]: {
        mode: 'primary',
        description: 'konductor bench plant operator (simulator only)',
        prompt: plantPrompt(kind),
        tools: { '*': false, ...Object.fromEntries(['write', ...allowed].map((t) => [t, true])) },
        permission: { '*': 'deny', ...Object.fromEntries(allowed.map((t) => [t, 'allow'])) },
      },
    },
  };
}

/** Writes `plantOpencodeConfig(opts)` to `<home>/.config/opencode/plant.json` (mode 0644, never over a file) and returns that path. */
function writePlantOpencodeConfig(home, opts) {
  const file = path.join(home, OPENCODE_CONFIG_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(plantOpencodeConfig(opts), null, 2) + '\n', { mode: 0o644, flag: 'wx' });
  return file;
}

// An ACP agent (an `agent:` manifest with output "acp", D-446) gets its MCP servers in session/new from the ACP adapter,
// which reads them from this file (--mcp-config): the shim is the only one.
const ACP_MCP_REL = path.join('.acp', 'plant-mcp.json');

/** The ACP session/new server list that runs the shim at `shimPath` on `socketPath` with `nodeBin`; nothing else. */
function plantAcpMcpConfig({ shimPath, socketPath, nodeBin }) {
  return [{ name: SERVER_NAME, command: nodeBin, args: [shimPath, socketPath], env: [] }];
}

/** Writes `plantAcpMcpConfig(opts)` to `<home>/.acp/plant-mcp.json` (mode 0644, never over a file) and returns that path. */
function writePlantAcpMcpConfig(home, opts) {
  const file = path.join(home, ACP_MCP_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(plantAcpMcpConfig(opts), null, 2) + '\n', { mode: 0o644, flag: 'wx' });
  return file;
}

module.exports = {
  plantAgent, writePlantAgent, copyPlantAgentOut, plantPrompt, plantMcpConfig, writePlantMcpConfig, plantOpencodeConfig, writePlantOpencodeConfig,
  plantAcpMcpConfig, writePlantAcpMcpConfig,
  MCP_CONFIG_REL, OPENCODE_CONFIG_REL, ACP_MCP_REL, AGENT_NAME, SERVER_NAME, BUILTIN_TOOLS,
};
