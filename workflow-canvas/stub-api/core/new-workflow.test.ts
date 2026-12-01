// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { AGENTS } from './agents.ts';
import {
  DEFAULT_OUTCOME,
  FIRST_STAGE_NAME,
  firstAgent,
  newWorkflowText,
} from './new-workflow.ts';
import { checkWorkflowText } from './validator.ts';

const OUTCOMES: [label: string, outcome: string][] = [
  ['a plain sentence', 'Review the change'],
  ['a colon and a space', 'Review this: carefully'],
  ['a leading hash', '#1 priority for the release'],
  ['a leading dash', '- not a list item'],
  ['a trailing colon', 'Think about this:'],
  ['surrounding spaces', '  padded on both sides  '],
  ['quotes of both kinds', `She said "no" and 'yes'`],
  ['a brace reference', '{run.goal} stays literal here'],
  ['a backslash', 'C:\\temp is not a path here'],
  ['characters outside the first plane', 'Ship it 🚀 today'],
  ['the longest outcome the contract allows', 'a'.repeat(300)],
];

describe('the text of a new workflow', () => {
  it('has the keys of the smallest valid workflow and nothing else', () => {
    const text = newWorkflowText('my-workflow');

    expect(text).toBe(
      'format: konductor/1\n' +
        'name: my-workflow\n' +
        'version: 0.1.0\n' +
        'intent:\n' +
        `  outcome: ${DEFAULT_OUTCOME}\n` +
        'stages:\n' +
        `  - name: ${FIRST_STAGE_NAME}\n` +
        `    agent: ${firstAgent()}\n`,
    );
  });

  it('ends with one newline', () => {
    expect(newWorkflowText('my-workflow')).toMatch(/[^\n]\n$/);
  });

  it('names the first agent of the catalog', () => {
    expect(firstAgent()).toBe(AGENTS[0]?.id);
  });

  it('refuses to name a stage when the catalog is empty', () => {
    expect(() => firstAgent([])).toThrow(
      expect.objectContaining({ code: 'no_agents' }),
    );
  });

  describe.each(OUTCOMES)('with %s', (_label, outcome) => {
    const text = newWorkflowText('my-workflow', outcome);

    it('passes the check with no diagnostics', () => {
      const check = checkWorkflowText(text, 'my-workflow');
      expect(check.diagnostics).toEqual([]);
      expect(check.view?.intent.outcome).toBe(outcome);
    });

    it('reads back as the outcome that was written, on one line', () => {
      expect(
        (parse(text, { version: '1.2' }) as { intent: { outcome: string } })
          .intent.outcome,
      ).toBe(outcome);
      const lines = text.split('\n').slice(0, -1);
      expect(lines).toHaveLength(8);
      expect(
        lines.filter((line) => line.startsWith('  outcome:')),
      ).toHaveLength(1);
    });
  });
});
