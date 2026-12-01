// SPDX-License-Identifier: Apache-2.0
import { stringify } from 'yaml';
import { AGENTS, type Agent } from './agents.ts';
import { FORMAT, SUGGESTED_VERSION } from './contract.ts';
import { ApiError } from './errors.ts';

/**
 * The name of the one stage a new workflow starts with. It follows the
 * `agent-N` naming the canvas gives a stage it adds, so the first stage a
 * person renames looks like any other.
 */
export const FIRST_STAGE_NAME = 'agent-1';

/**
 * The outcome of a workflow created without a text of its own. It reads as
 * the placeholder it is, because only the person who asked for the file knows
 * what the run is for.
 */
export const DEFAULT_OUTCOME = 'Say what this workflow should achieve';

/**
 * The agent the first stage names: the first agent of `GET /api/agents`, so a
 * new file always names an agent the server has, and a client can tell which
 * one it will be before it asks. With no agent to name there is no file to
 * write, which the contract answers with `no_agents`.
 */
export function firstAgent(agents: readonly Agent[] = AGENTS): string {
  const agent = agents[0]?.id;
  if (agent === undefined) {
    throw new ApiError(
      'no_agents',
      'There is no agent for the first stage of a new workflow.',
      { fix: 'Install the agents with `konductor install`, then try again.' },
    );
  }
  return agent;
}

/**
 * The smallest valid workflow: the format, the name, the first version, a
 * placeholder outcome and one stage with a name and an agent. It is what a
 * create writes for a client that sends no text of its own. The YAML writer
 * emits the text, so a name that needs quoting would get it.
 */
export function newWorkflowText(
  name: string,
  outcome: string = DEFAULT_OUTCOME,
  agent: string = firstAgent(),
): string {
  return stringify(
    {
      format: FORMAT,
      name,
      version: SUGGESTED_VERSION,
      intent: { outcome },
      stages: [{ name: FIRST_STAGE_NAME, agent }],
    },
    { lineWidth: 0 },
  );
}
