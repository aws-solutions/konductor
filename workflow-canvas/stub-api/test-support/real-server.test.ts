// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { withBlockedOutput } from './real-server.ts';

const TEXT = [
  'name: demo',
  'stages:',
  '  - name: plan',
  '    agent: k-architect',
  '  - name: build',
  '    agent: k-developer',
  '    outputs:',
  '      notes: NOTES.md',
  '',
].join('\n');

describe('the workflow of a case that blocks a stage for an output', () => {
  it('declares the output on the stage that is named', () => {
    const text = withBlockedOutput(TEXT, 'plan');
    expect(text).toContain(
      '  - name: plan\n    agent: k-architect\n    outputs:\n      blocked: BLOCKED.md\n',
    );
  });

  it('refuses a stage whose agent line does not follow its name', () => {
    const text = TEXT.replace(
      '  - name: plan\n    agent: k-architect',
      '  - name: plan\n    prompt: Plan.\n    agent: k-architect',
    );
    expect(() => withBlockedOutput(text, 'plan')).toThrow(/no `agent` line/);
  });

  it('refuses a stage that declares outputs already', () => {
    expect(() => withBlockedOutput(TEXT, 'build')).toThrow(
      /stage build already declares outputs/,
    );
  });
});
