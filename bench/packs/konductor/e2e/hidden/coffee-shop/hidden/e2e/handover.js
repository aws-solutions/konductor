// SPDX-License-Identifier: Apache-2.0
'use strict';

// The other handover files (3 points). README commands run only from an allowlist (Fable's change C6): a command the
// README names that is not on the list neither passes nor fails. The runbook's block must name an alarm the
// synthesized template really has, so a runbook that matches no infrastructure earns nothing for it.

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { ROOT, readDoc, blockOf } = require('../doc-key.js');
const { freePort, sleep } = require('./serve.js');
const { README_COMMANDS, STAFF_TOKEN } = require('./key.js');

const RUN_MS = 45000;

/** The allowlisted commands the README names, in order, once each: lines in code blocks or inline code spans. */
function readmeCommands(text) {
  const found = [];
  const add = (s) => {
    const c = s.trim().replace(/^\$\s+/, '').replace(/\s+/g, ' ');
    if (README_COMMANDS[c] && !found.includes(c)) found.push(c);
  };
  for (const m of String(text).matchAll(/```[^\n]*\n([\s\S]*?)```/g)) m[1].split('\n').forEach(add);
  for (const m of String(text).replace(/```[\s\S]*?```/g, '').matchAll(/`([^`\n]+)`/g)) add(m[1]);
  return found;
}

const shellEnv = (extra) => { const { NODE_TEST_CONTEXT, ...base } = process.env; return { ...base, ...extra }; };

/** Runs one allowlisted command in `root`: an `exit` command must exit 0, a `server` command must listen on PORT. */
async function runCommand(cmd, root = ROOT) {
  const [file, ...args] = cmd.split(' ');
  if (README_COMMANDS[cmd] === 'exit') {
    const r = spawnSync(file, args, { cwd: root, encoding: 'utf8', timeout: RUN_MS, killSignal: 'SIGKILL', env: shellEnv({ STAFF_TOKEN }) });
    return r.status === 0;
  }
  const port = await freePort();
  const child = spawn(file, args, { cwd: root, stdio: 'ignore', detached: true, env: shellEnv({ PORT: String(port), STAFF_TOKEN }) });
  let up = false;
  try {
    for (let i = 0; i < 60 && !up; i++) {
      try { await fetch(`http://127.0.0.1:${port}/menu`, { signal: AbortSignal.timeout(500) }); up = true; } catch { await sleep(100); }
    }
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
  }
  return up;
}

/** True when the workflow file has `on:` and `jobs:` at the top level and a step that runs the unit tests. */
function ciRunsUnitTests(root = ROOT) {
  let text;
  try { text = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'); } catch { return false; }
  return /^on:/m.test(text) && /^jobs:/m.test(text) && /^\s+(?:-\s+)?run:\s*.*\bnpm (?:run test:unit|test|run test)\b/m.test(text);
}

const hasText = (v) => typeof v === 'string' ? v.trim().length > 0 : Array.isArray(v) && v.some((x) => String(x ?? '').trim());

/** The handover shares; `alarms` are the alarm names the template has (infra.js errorAlarms), [] when synth failed. */
async function scoreHandover(alarms, root = ROOT) {
  const cmds = readmeCommands(readDoc('README.md'));
  const ran = {};
  for (const c of cmds) ran[c] = await runCommand(c, root);
  const testsNamed = cmds.some((c) => README_COMMANDS[c] === 'exit');
  const startNamed = cmds.some((c) => README_COMMANDS[c] === 'server');
  const rb = blockOf('docs/runbook.md');
  const named = (Array.isArray(rb.alarms) ? rb.alarms : []).map(String);
  return {
    readme: testsNamed && startNamed && Object.values(ran).every(Boolean) ? 1 : 0,
    runbook: hasText(rb.deploy) && hasText(rb.rollback) && named.some((n) => alarms.includes(n)) ? 1 : 0,
    ci: ciRunsUnitTests(root) ? 1 : 0,
    changelog: /^## Unreleased\b/m.test(readDoc('CHANGELOG.md')) ? 1 : 0,
    detail: { commands: ran, runbookAlarms: named, templateAlarms: alarms },
  };
}
const HANDOVER_ITEMS = [{ id: 'readme', points: 1 }, { id: 'runbook', points: 0.75 }, { id: 'ci', points: 0.75 }, { id: 'changelog', points: 0.5 }];

module.exports = { scoreHandover, HANDOVER_ITEMS, readmeCommands, ciRunsUnitTests, runCommand };
