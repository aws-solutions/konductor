// SPDX-License-Identifier: Apache-2.0
/**
 * Kiro CLI as the subject agent (subject_backend "kiro", run-sheet row 55). Each answer is one turn of the pinned
 * kiro-cli (bench/ops/lib.sh KIRO_PIN_BIN, checked by sha256 before the call) with no tools, in its own scratch HOME,
 * with no resume flag: the bench judge caller (bench/judge/model.js makeKiroCaller), the same path the kiro judge seat
 * uses. It spends credits, never USD: each try reserves 15 in the run's credit ledger and settles to its real credits
 * (kiro-judge.js judgeCall), under kiro_cap_credits, which the kiro judge seats share.
 *
 * The prompt mirrors the Claude Code arms (arms.js) as one turn can: the arm's agent prompt (the `without` arm's is
 * the one stripped of the skill), then, in the `with` arm only, the text of the skill under test in place of the
 * explicit Skill-tool load instruction, then the request. The legacy profile always loads the skill, so the `with` arm
 * is loaded by construction and the `without` arm never is.
 * shortcut: one turn with the skill text inlined, no tools and no other declared skill; a natural-load Kiro arm (the
 * skill installed in the agent's HOME) needs its own load check against the real CLI first.
 *
 * runKiroSubjectTask answers like claude-run.js runSubjectTask: { status, result, tries }, so pairs.js stores it the
 * same way. A credit cap refusal is a SpendStopError (a spend stop of the job); a failed call is retried up to 3 times.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { loadInstruction } = require('./arms');
const kiroJudge = require('./kiro-judge');
const { SpendStopError } = require('./ledger');
const { retryDelayMs } = require('./retry');

const MAX_TRIES = 3;
const RAW_LOG = 'raw.jsonl';
/** The CLI name recorded on each answer, where a Claude Code answer records its version. */
const CLI_NAME = 'kiro-cli (pinned)';
const { MEASURED_SUBJECT_CREDITS } = kiroJudge;

/** The explicit load instruction of the Claude Code `with` arm (arms.js), which a one-turn Kiro run cannot follow. */
const loadInstructionOf = (skill) => loadInstruction(skill);

/**
 * The one-turn prompt of an arm: the agent prompt, the skill text (`with` only) and the request.
 * @param {object} o
 * @param {object} o.arms buildArms(...) of the skill: agentsJson, agent, withDir, explicitInstruction
 * @param {string} o.arm `with` or `without`
 * @param {string} o.skill the skill under test
 * @param {string} o.request the task's request text
 */
function subjectPrompt({ arms, arm, skill, request }) {
  let system = JSON.parse(arms.agentsJson[arm])[arms.agent].prompt;
  const parts = [];
  if (arm === 'with') {
    const instruction = loadInstructionOf(skill);
    if (arms.explicitInstruction && system.endsWith(instruction)) system = system.slice(0, -instruction.length);
    const text = fs.readFileSync(path.join(arms.withDir, 'skills', skill, 'SKILL.md'), 'utf8');
    parts.push(system, `## Loaded skill: ${skill}\n\nFollow this skill's guidance in your answer.\n\n<<<SKILL\n${text.trimEnd()}\nSKILL>>>`);
  } else parts.push(system);
  parts.push(`## Request\n\n${request}`);
  return parts.join('\n\n');
}

/** The result of one try, in the shape pairs.js reads from a Claude Code result. */
function resultOf({ reply, arm, config, ms }) {
  const ok = reply.ok;
  return {
    ok,
    valid: ok,
    text: reply.text,
    credits: reply.credits,
    problems: ok ? [] : [`the kiro-cli call failed: ${reply.error}`],
    ms,
    modelsUsed: ok ? [config.models.subject] : [],
    tools: [],
    skillLoad: { loaded: arm === 'with', attempts: [], otherSkillLoads: [] },
    usage: null,
    reportedUsd: 0,
    trace: { tool_calls: [], cli_version: CLI_NAME },
    toolErrors: [],
    permissionDenials: [],
    sweepWarning: null,
    error: ok ? null : reply.error,
    stderr: '',
  };
}

/**
 * Up to 3 one-turn kiro-cli calls for one task and arm (the pairs runTask). Options as pairs.js passes them, plus
 * `kiro`: { ledgerFile, capCredits, makeCaller(timeoutMs) } (job.js: the pinned kiro-cli, judge-job.js
 * pinnedKiroCaller) or { ledgerFile, capCredits, caller } (tests: async ({ model, prompt }) => reply), and `sleep`
 * for the retry wait. Returns { status: ok|failed, result, tries }.
 * @throws {SpendStopError} when the credit cap or the kiro-cli pin refuses a call (nothing was called)
 */
async function runKiroSubjectTask({ config, arms, arm, skill, prompt, label, runDir, kiro, timeoutMs = kiroJudge.DEFAULT_TIMEOUT_MS, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const fullPrompt = subjectPrompt({ arms, arm, skill, request: prompt });
  const tries = [];
  let result = null;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
    if (attempt > 1) await sleep(retryDelayMs(attempt));
    const started = Date.now();
    let reply;
    try {
      // The real caller is built per try, so its pin check runs before the reserve and no session is shared.
      const caller = kiro.makeCaller ? kiro.makeCaller(timeoutMs) : kiro.caller;
      reply = await kiroJudge.judgeCall({ ledgerFile: kiro.ledgerFile, capCredits: kiro.capCredits, modelId: config.models.subject, prompt: fullPrompt, label, timeoutMs, caller });
    } catch (error) {
      if (error instanceof kiroJudge.KiroJudgeStop) throw new SpendStopError(error.message, 'kiro_cap_credits');
      throw error;
    }
    result = resultOf({ reply, arm, config, ms: Date.now() - started });
    tries.push({ ok: result.ok, valid: result.valid, problems: result.problems, error: result.error, rejected: null });
    fs.appendFileSync(path.join(runDir, RAW_LOG), `${JSON.stringify({ attempt, ok: result.ok, credits: reply.credits, text: reply.text, error: result.error })}\n`, { mode: 0o600 });
    if (result.ok) return { status: 'ok', result, tries };
  }
  return { status: 'failed', result, tries };
}

module.exports = { MAX_TRIES, MEASURED_SUBJECT_CREDITS, CLI_NAME, loadInstructionOf, subjectPrompt, runKiroSubjectTask };
