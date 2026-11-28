// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { WorkflowView } from '../../api/types';
import { stagePanelView } from './stage-panel';

const VIEW: WorkflowView = {
  name: 'hello',
  intent: { outcome: 'Add a greeting' },
  stages: [
    {
      name: 'draft',
      kind: 'agent',
      agent: 'k-developer',
      outputs: { plan: 'PLAN.md', notes: 'NOTES.md' },
      range: { line: 14, end_line: 17 },
    },
    {
      name: 'review',
      kind: 'agent',
      agent: 'k-quality-assurance',
      range: { line: 18, end_line: 19 },
    },
  ],
};

describe('stagePanelView', () => {
  it('takes the agent, the harness, the declared outputs and the lines', () => {
    expect(stagePanelView(VIEW, 'draft', 'kiro-cli')).toEqual({
      agent: 'k-developer',
      harness: 'kiro-cli',
      outputs: [
        { name: 'plan', path: 'PLAN.md' },
        { name: 'notes', path: 'NOTES.md' },
      ],
      range: { line: 14, end_line: 17 },
    });
  });

  it('gives a stage that declares no output an empty list', () => {
    expect(stagePanelView(VIEW, 'review', 'claude')?.outputs).toEqual([]);
  });

  it('has nothing for a stage the saved file no longer holds', () => {
    expect(stagePanelView(VIEW, 'gone', 'kiro-cli')).toBeUndefined();
  });
});
