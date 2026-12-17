// SPDX-License-Identifier: Apache-2.0
/**
 * The starters of the page's New workflow wizard, held to the server's own
 * check rather than to a second reading of the rules. The test lives beside
 * the validator because only this project may import the stub's modules by
 * their file names.
 */
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  STARTERS,
  starterOf,
  starterText,
} from '../../src/designer/core/starters';
import { checkWorkflowText } from './validator.ts';

const AGENTS = ['k-architect', 'k-developer', 'k-quality-assurance'] as const;

const OUTCOMES: [label: string, outcome: string][] = [
  ['a plain sentence', 'The change ships without a regression'],
  ['a colon and a space', 'Ship it: carefully'],
  ['a leading hash', '#1 priority for the release'],
  ['a leading dash', '- not a list item'],
  ['surrounding spaces', '  padded on both sides  '],
  ['quotes of both kinds', `She said "no" and 'yes'`],
  ['a brace that is no reference', 'Return {severity, file, line}'],
  ['a word YAML could read as a boolean', 'yes'],
  ['the longest outcome the contract takes', 'a'.repeat(300)],
];

describe('the starters of the New workflow wizard', () => {
  it('offers Blank, Draft then review, and Build, test and fix', () => {
    expect(STARTERS.map((starter) => starter.id)).toEqual([
      'blank',
      'draft-review',
      'build-test-fix',
    ]);
  });

  it('gives the first starter for an id no starter has', () => {
    expect(starterOf('no-such-starter')).toBe(STARTERS[0]);
    expect(starterOf('build-test-fix').title).toBe('Build, test and fix');
  });

  it('starts blank with one stage and no key beyond name and agent', () => {
    const text = starterText(starterOf('blank'), {
      name: 'my-workflow',
      outcome: 'Say hello',
      agents: AGENTS,
    });

    expect(text).toBe(
      'format: konductor/1\n' +
        'name: my-workflow\n' +
        'version: 0.1.0\n' +
        'intent:\n' +
        '  outcome: Say hello\n' +
        'stages:\n' +
        '  - name: agent-1\n' +
        '    agent: k-developer\n',
    );
  });

  it('passes a file from one stage to the next and checks it', () => {
    const text = starterText(starterOf('build-test-fix'), {
      name: 'ship-it',
      outcome: 'The change ships',
      agents: AGENTS,
    });

    expect(text).toContain('  accept:\n    - id: test-report\n');
    expect(text).toContain('    outputs:\n      report: TEST_REPORT.md\n');
    expect(text).toContain('    done_when:\n      - test-report\n');
    expect(text).toContain('{test.report}');
  });

  describe.each(STARTERS.map((starter) => [starter.id, starter] as const))(
    'the %s starter',
    (_id, starter) => {
      it('runs its stages in sequence and declares at least one', () => {
        expect(starter.stages.length).toBeGreaterThan(0);
        const names = starter.stages.map((stage) => stage.name);
        expect(new Set(names).size).toBe(names.length);
      });

      it('names only the agents the catalog lists', () => {
        for (const stage of starter.stages) {
          expect(AGENTS).toContain(stage.agent);
        }
      });

      it.each(OUTCOMES)('passes the check with %s', (_label, outcome) => {
        const text = starterText(starter, {
          name: 'my-workflow',
          outcome,
          agents: AGENTS,
        });
        const check = checkWorkflowText(text, 'my-workflow');

        expect(check.diagnostics).toEqual([]);
        expect(check.view?.intent.outcome).toBe(outcome);
        expect(check.view?.stages).toHaveLength(starter.stages.length);
      });

      it('ends with one newline', () => {
        const text = starterText(starter, {
          name: 'my-workflow',
          outcome: 'Say hello',
          agents: AGENTS,
        });
        expect(text).toMatch(/[^\n]\n$/);
      });

      it('reads back as YAML with the name that was asked for', () => {
        const text = starterText(starter, {
          name: 'my-workflow',
          outcome: 'Say hello',
          agents: AGENTS,
        });

        expect(parse(text, { version: '1.2' })).toMatchObject({
          format: 'konductor/1',
          name: 'my-workflow',
          version: '0.1.0',
          intent: { outcome: 'Say hello' },
        });
      });

      it('falls back to the first agent the server lists', () => {
        const text = starterText(starter, {
          name: 'my-workflow',
          outcome: 'Say hello',
          agents: ['k-media-analyzer'],
        });

        expect(checkWorkflowText(text, 'my-workflow').diagnostics).toEqual([]);
        expect(text).not.toContain('agent: k-developer');
        expect(text).toContain('agent: k-media-analyzer');
      });

      it('keeps its own agents when the server listed none', () => {
        const text = starterText(starter, {
          name: 'my-workflow',
          outcome: 'Say hello',
          agents: [],
        });

        expect(checkWorkflowText(text, 'my-workflow').diagnostics).toEqual([]);
        expect(text).toContain(`agent: ${starter.stages[0]!.agent}`);
      });
    },
  );
});
