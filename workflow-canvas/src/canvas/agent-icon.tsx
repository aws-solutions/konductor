// SPDX-License-Identifier: Apache-2.0

/**
 * The kind of work an agent does, which picks the glyph drawn on its card.
 * `agent` is the fallback for an agent the page does not know, so a workflow
 * that names a new one still draws a card with an icon on it.
 */
export type AgentKind = 'agent' | 'code' | 'design' | 'test' | 'plan' | 'read';

/** The kind of each agent the page ships a glyph for. */
const KIND_BY_AGENT: Readonly<Record<string, AgentKind>> = {
  'k-architect': 'design',
  'k-developer': 'code',
  'k-product-manager': 'plan',
  'k-quality-assurance': 'test',
  'k-researcher': 'read',
  'k-tpm': 'plan',
};

/** What a screen reader and a tooltip call each kind. */
export const KIND_LABEL: Readonly<Record<AgentKind, string>> = {
  agent: 'Agent',
  code: 'Code',
  design: 'Design',
  test: 'Test',
  plan: 'Plan',
  read: 'Research',
};

/**
 * The paths of each glyph, drawn on a 30 by 30 box with a round stroke and no
 * fill. One shape per kind, so a card reads without its colour.
 */
const PATHS: Readonly<Record<AgentKind, string[]>> = {
  agent: ['M15 3v4', 'M11 21h8', 'M10 14h2', 'M18 14h2'],
  code: ['M10 9l-6 6 6 6', 'M20 9l6 6-6 6', 'M17 6l-4 18'],
  design: ['M4 26V4l22 22z', 'M4 18h6', 'M4 11h3', 'M13 26v-4', 'M19 26v-9'],
  test: ['M15 3l10 4v8c0 6-4 10-10 12C9 25 5 21 5 15V7z', 'M10 15l4 4 6-8'],
  plan: ['M11 5V3h8v2', 'M11 12h8', 'M11 17h8', 'M11 22h4'],
  read: ['M19 19l7 7', 'M9 13h8', 'M13 9v8'],
};

/** The kind of the agent with this id. */
export function agentKind(agentId: string): AgentKind {
  return KIND_BY_AGENT[agentId] ?? 'agent';
}

/** What a screen reader and a tooltip call the agent's kind. */
export function agentKindLabel(agentId: string): string {
  return KIND_LABEL[agentKind(agentId)];
}

/** The glyph of a stage that waits for a person: a head and shoulders. */
export function PersonGlyph() {
  return (
    <svg
      className="wf-agent-glyph"
      viewBox="0 0 30 30"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="15" cy="10" r="5" />
      <path d="M5 26c0-6 4.500-9 10-9s10 3 10 9" />
    </svg>
  );
}

/**
 * The glyph of an agent's kind, to sit in the rounded square on its card and
 * in the components tray. It carries no name of its own: the card and the
 * tray row name the agent in text beside it.
 */
export function AgentGlyph({ agent }: { agent: string }) {
  const kind = agentKind(agent);
  return (
    <svg
      className="wf-agent-glyph"
      viewBox="0 0 30 30"
      aria-hidden="true"
      focusable="false"
    >
      {kind === 'agent' && <rect x="4" y="7" width="22" height="19" rx="6" />}
      {kind === 'plan' && <rect x="6" y="5" width="18" height="22" rx="3" />}
      {kind === 'read' && <circle cx="13" cy="13" r="8" />}
      {PATHS[kind].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
