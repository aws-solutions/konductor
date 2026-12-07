// SPDX-License-Identifier: Apache-2.0
'use strict';

// Facts recorded in run-config.json so a result can be reproduced and audited.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const sandbox = require('./sandbox.js');
const { ALLOW, KIRO_KEEP, NEVER_PASS } = require('./env.js');
const { builtinStartup } = require('./skills.js');
const { DEFAULT_RUNTIME } = require('./harness/runtime.js');

function git(repo, args) {
  try {
    return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

// Hash over relative paths and bytes of the given (root, dir) pairs. Each entry is labelled with its dir name, not its
// parent, so the hash does not depend on where a pack sits (paths.js layout().hashParts).
function hashTrees(parts) {
  const h = crypto.createHash('sha256');
  const visit = (abs, rel) => {
    if (!fs.existsSync(abs)) return;
    if (fs.statSync(abs).isDirectory()) {
      for (const n of fs.readdirSync(abs).sort()) visit(path.join(abs, n), `${rel}/${n}`);
    } else {
      h.update(rel).update('\0').update(fs.readFileSync(abs)).update('\0');
    }
  };
  for (const [root, d] of parts) visit(path.join(root, d), d);
  return h.digest('hex');
}

// Hash over relative paths and bytes of the given directories of one root (tasks, fixtures, suites).
const hashTree = (root, dirs) => hashTrees(dirs.map((d) => [root, d]));

function availableEngines(kiroBin = sandbox.KIRO_BIN) {
  let help;
  try {
    help = execFileSync(kiroBin, ['chat', '--help'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
  const m = help.match(/--agent-engine[\s\S]*?\[possible values: ([^\]]+)\]/);
  return m ? m[1].split(',').map((x) => x.trim()) : null;
}

function benchGit(repo) {
  return {
    benchCommit: git(repo, ['rev-parse', 'HEAD']),
    benchDirty: (git(repo, ['status', '--porcelain', '--', 'bench']) || '').length > 0,
  };
}

// `kiroBin` is the binary the runs use; the kiro-cli on PATH can be a launcher that refuses to run under the bench.
function toolVersions({ kiroBin } = {}) {
  return {
    node: process.version,
    rustc: sandbox.versionOf('rustc'),
    cargo: sandbox.versionOf('cargo'),
    kiroCli: sandbox.kiroCliVersion(kiroBin),
    git: sandbox.versionOf('git'),
  };
}

// Where the arm's content came from and how far it sits from origin/main. File names only, never contents.
function provenanceOf(a) {
  return {
    source: a.source ?? null,
    refResolved: a.refResolved ?? null,
    dirty: a.dirty ?? null,
    contentHash: a.contentHash ?? null,
    baseSha: a.baseSha ?? null,
    mergeBase: a.mergeBase ?? null,
    commitsAhead: a.commitsAhead ?? null,
    filesChanged: a.filesChanged ?? null,
    changedSkills: a.changedSkills ?? null,
  };
}

function armRecords(arms, prepared, errors, listings = new Map()) {
  return arms.map((a) => ({
    id: a.id,
    label: a.label,
    ref: a.ref,
    commitSha: a.commitSha,
    ...provenanceOf(a),
    ...(a.repeatOf ? { repeatOf: a.repeatOf } : {}),
    originMainSha: a.originMainSha ?? undefined,
    localMainSha: a.localMainSha ?? undefined,
    behindOrigin: a.behindOrigin ?? undefined,
    warnings: a.warnings,
    mcpSha256: prepared.get(a.id)?.mcpSha256 ?? null,
    modelRewrittenAgents: prepared.get(a.id)?.rewrittenAgents ?? null,
    armPrefix: a.prefixInfo ?? null,
    armAgent: a.agentOverride ?? null,
    armAgentModels: a.agentModels ?? null,
    armConfig: a.armConfig ?? null,
    startupResources: a.vanilla ? builtinStartup(a.runtime ?? DEFAULT_RUNTIME) : prepared.get(a.id)?.skillInfo?.startup ?? null,
    sopNameSource: prepared.get(a.id)?.skillInfo?.catalog?.sopSource ?? null,
    skillListing: listings.get(a.id)?.listing ?? null,
    skillListingError: listings.get(a.id)?.error ?? null,
    prepareError: errors.get(a.id) ?? null,
  }));
}

function envPolicy(baseEnv, envKeep) {
  return {
    allowlist: ALLOW,
    kiroPassed: [...KIRO_KEEP, ...envKeep],
    neverPassed: NEVER_PASS.map(String),
    mandatoryMcpsUnset: true,
    mandatoryMcpsInInvokingShell: Object.keys(baseEnv).some((k) => /^[A-Z]+_KIRO_MANDATORY_MCPS$/.test(k)),
    konductorTelemetry: 'off (konductor arms only)',
  };
}

module.exports = { provenanceOf, hashTree, hashTrees, availableEngines, benchGit, toolVersions, armRecords, envPolicy };
