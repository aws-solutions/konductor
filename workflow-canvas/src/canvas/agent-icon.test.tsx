// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  AgentGlyph,
  KIND_LABEL,
  agentKind,
  agentKindLabel,
} from './agent-icon';

describe('agentKind', () => {
  it.each([
    ['k-developer', 'code'],
    ['k-architect', 'design'],
    ['k-quality-assurance', 'test'],
    ['k-product-manager', 'plan'],
    ['k-tpm', 'plan'],
    ['k-researcher', 'read'],
  ] as const)('reads %s as %s', (agent, kind) => {
    expect(agentKind(agent)).toBe(kind);
  });

  it.each(['k-browser', 'k-media-analyzer', 'future-agent', ''])(
    'falls back to the plain agent glyph for %j',
    (agent) => {
      expect(agentKind(agent)).toBe('agent');
      expect(agentKindLabel(agent)).toBe(KIND_LABEL.agent);
    },
  );
});

describe('AgentGlyph', () => {
  it.each(Object.keys(KIND_LABEL))('draws a shape for the %s kind', (kind) => {
    const agent =
      {
        code: 'k-developer',
        design: 'k-architect',
        test: 'k-quality-assurance',
        plan: 'k-tpm',
        read: 'k-researcher',
        agent: 'k-browser',
      }[kind] ?? 'k-browser';
    const { container } = render(<AgentGlyph agent={agent} />);
    expect(
      container.querySelector('.wf-agent-glyph')?.children.length,
    ).toBeGreaterThan(0);
  });

  it('is hidden from a screen reader, which reads the agent id beside it', () => {
    render(<AgentGlyph agent="k-developer" />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('draws a different shape for each kind', () => {
    const shapes = new Set(
      [
        'k-developer',
        'k-architect',
        'k-quality-assurance',
        'k-tpm',
        'k-researcher',
        'k-browser',
      ].map(
        (agent) => render(<AgentGlyph agent={agent} />).container.innerHTML,
      ),
    );
    expect(shapes.size).toBe(6);
  });
});
