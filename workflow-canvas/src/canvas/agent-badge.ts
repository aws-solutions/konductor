// SPDX-License-Identifier: Apache-2.0
import '../theme/agent-badges.css';

/** The number of deterministic agent badge colours. */
export const AGENT_BADGE_COLORS = 8;

/** A stable palette index derived from the full agent id. */
export function agentColor(agentId: string): number {
  let hash = 0;
  for (const character of agentId) {
    const codePoint = character.codePointAt(0) ?? 0;
    hash = (hash * 31 + codePoint) % AGENT_BADGE_COLORS;
  }
  return hash;
}
