// SPDX-License-Identifier: Apache-2.0
/**
 * Which skills exist and which agent answers for each.
 *
 * An agent declares a skill in `dependencies.skills.skillNames` of its `agents/<name>.agent-spec.json`.
 * Agent for a skill: the agent that declares the skill. When several declare it, `k-developer` if it is one of them,
 * otherwise the first by name. A control skill (layout.js CONTROL_AGENTS) runs under its fixed agent. A skill an agent
 * declares only for Claude Code (`clientConfig.claudeCli.skills`) runs under it when the subject is Claude Code; on a
 * Kiro subject it has no agent, with the reason. When none does, the skill is skipped as `no agent`.
 *
 * Every spec is read with the shared JSON reader (read-file.js), so a byte order mark is fine and a key used
 * twice is refused. A spec that cannot be used is not skipped, because the plan would then pick another agent or
 * say `no agent` without a word: bad content throws AgentSpecError, which names the file, and a read failure
 * is the system error from `fs` (the driver exits 74).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { CONTROL_AGENTS, CONTROL_SKILLS, isControlName } = require('./layout');
const { readJsonFile, JsonFileError } = require('./read-file');

const PREFERRED_AGENT = 'k-developer';
const SPEC_SUFFIX = '.agent-spec.json';

/** An agent spec whose content cannot be used. `file` is its path; `message` starts with the file name. */
class AgentSpecError extends Error {
  constructor(file, detail) {
    super(`${path.basename(file)}: ${detail}`);
    this.name = 'AgentSpecError';
    this.file = file;
    this.detail = detail;
  }
}

/** Names of the control skills (layout.js CONTROL_SKILLS) whose SKILL.md is in the layout's control folder. */
const listControlSkills = (layout) =>
  CONTROL_SKILLS.filter((skill) => fs.existsSync(layout.skillMd(skill)));

/**
 * Names in `controlSkillsDir` that hold a SKILL.md but are not control skills (layout.js CONTROL_SKILLS), sorted. The
 * folder belongs to the controls: such a name is a mistake, and the arm builder would install it in place of the
 * skill of that name.
 */
function listStrayControlFolders(controlSkillsDir) {
  let names;
  try {
    names = fs.readdirSync(controlSkillsDir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter(
      (name) =>
        !isControlName(name) &&
        fs.existsSync(path.join(controlSkillsDir, name, 'SKILL.md')),
    )
    .sort();
}

/** Names of the folders under skillsDir that hold a SKILL.md, sorted. */
function listSkills(skillsDir) {
  return fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        fs.existsSync(path.join(skillsDir, entry.name, 'SKILL.md')),
    )
    .map((entry) => entry.name)
    .sort();
}

const SKILL_NAMES_PATH = 'dependencies.skills.skillNames';
/** The skills an agent loads on Claude Code only, beside its skillNames (konductor: claude-teams-behavior, D-465). */
const CLAUDE_SKILLS_PATH = 'clientConfig.claudeCli.skills';

/**
 * The skill names one agent spec lists at `listPath` (default its skillNames), [] when it lists none. Throws
 * AgentSpecError for content that is not a spec or a list that is not skill names.
 */
function readDeclaredSkills(file, listPath = SKILL_NAMES_PATH) {
  let spec;
  try {
    spec = readJsonFile(file);
  } catch (error) {
    if (!(error instanceof JsonFileError)) throw error;
    throw new AgentSpecError(file, error.detail);
  }
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec))
    throw new AgentSpecError(file, 'must be an object');
  const names = listPath.split('.').reduce((node, key) => node?.[key], spec);
  if (names === undefined) return [];
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string'))
    throw new AgentSpecError(
      file,
      `${listPath}: must be a list of skill names`,
    );
  return names;
}

/**
 * Agent names whose spec lists `skill`, sorted. Throws AgentSpecError for a spec that cannot be used. The specs are
 * read in name order, not in the order the file system lists them, so which broken spec is reported (and so whether
 * the plan is refused or ends as an I/O error) does not depend on the disk.
 */
function declaringAgents(skill, agentsDir, listPath = SKILL_NAMES_PATH) {
  if (!fs.existsSync(agentsDir)) return [];
  return fs
    .readdirSync(agentsDir)
    .filter((fileName) => fileName.endsWith(SPEC_SUFFIX))
    .map((fileName) => fileName.slice(0, -SPEC_SUFFIX.length))
    .sort()
    .filter((agent) =>
      readDeclaredSkills(path.join(agentsDir, agent + SPEC_SUFFIX), listPath).includes(
        skill,
      ),
    );
}

/**
 * @param {object} o { agentsDir, subjectBackend } `subjectBackend` is the row's config subject_backend: a skill an agent
 *   declares only for Claude Code (CLAUDE_SKILLS_PATH) runs under that agent on a "claude" subject; on any other the
 *   skill has no agent, and `why` names the reason.
 * @returns {{ agent: string|null, why: string }} `why` says how the agent was chosen, for `plan` to print.
 */
function resolveAgent(skill, { agentsDir, subjectBackend = 'claude' }) {
  // A control skill is the benchmark's own, so no agent declares it; it runs under its fixed agent.
  if (isControlName(skill))
    return { agent: CONTROL_AGENTS[skill], why: 'control skill' };
  const declared = declaringAgents(skill, agentsDir);
  if (!declared.length) {
    const claudeOnly = declaringAgents(skill, agentsDir, CLAUDE_SKILLS_PATH);
    if (!claudeOnly.length) return { agent: null, why: 'no agent declares it' };
    if (subjectBackend === 'claude')
      return { agent: claudeOnly.includes(PREFERRED_AGENT) ? PREFERRED_AGENT : claudeOnly[0], why: `declared for Claude Code only (${CLAUDE_SKILLS_PATH})` };
    return { agent: null, why: `no agent on this subject: ${claudeOnly.join(', ')} declares it for Claude Code only, and this row runs the subject on kiro-cli` };
  }
  if (declared.length === 1)
    return { agent: declared[0], why: 'only declarer' };
  if (declared.includes(PREFERRED_AGENT))
    return {
      agent: PREFERRED_AGENT,
      why: `${declared.length} declare it, ${PREFERRED_AGENT} preferred`,
    };
  return {
    agent: declared[0],
    why: `${declared.length} declare it, first by name`,
  };
}

module.exports = {
  CLAUDE_SKILLS_PATH,
  readDeclaredSkills,
  listControlSkills,
  listStrayControlFolders,
  listSkills,
  declaringAgents,
  resolveAgent,
  AgentSpecError,
};
