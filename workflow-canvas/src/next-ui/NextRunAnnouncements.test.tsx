// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GATE_FAILED } from '../execution/core/stage-detail';
import { NextRunAnnouncements } from './NextRunAnnouncements';

const sentenceOf = (code: string) =>
  code === 'RESULT_MISSING'
    ? 'The final message of the session has no result line.'
    : undefined;

describe('NextRunAnnouncements', () => {
  it.each([
    [
      'a known reason',
      'RESULT_MISSING',
      'Run halted at draft. 0 of 2 stages passed. The final message of the session has no result line.',
    ],
    [
      'an unknown reason',
      'LATER_REASON',
      'Run halted at draft. 0 of 2 stages passed. LATER_REASON',
    ],
  ])('ends a halted run announcement with %s', (_, reason, expected) => {
    render(
      <NextRunAnnouncements
        run={{
          active: false,
          status: 'Run halted at draft. 0 of 2 stages passed.',
          reason,
        }}
        reasonSentence={sentenceOf}
      />,
    );

    expect(screen.getByTestId('run-live-status').textContent).toBe(expected);
  });

  // reason x gate x detail: only a gate blocked with SESSION_FAILED says the gate's own words.
  it.each([
    ['SESSION_FAILED', true, 'The owner is gone.', 'The owner is gone.'],
    ['SESSION_FAILED', true, '', GATE_FAILED],
    ['SESSION_FAILED', true, undefined, GATE_FAILED],
    ['SESSION_FAILED', false, 'The owner is gone.', 'Said SESSION_FAILED.'],
    ['REJECTED', true, 'Rejected by a person.', 'Said REJECTED.'],
    ['NEEDS_PERSON', true, undefined, 'Said NEEDS_PERSON.'],
  ])(
    'announces %s of a gate (%s) with detail %j as %j',
    (reason, gate, detail, text) => {
      render(
        <NextRunAnnouncements
          run={{
            active: false,
            status: 'Run halted at review.',
            reason,
            ...(gate ? { gate: true as const } : {}),
            ...(detail === undefined ? {} : { detail }),
          }}
          reasonSentence={(code) => `Said ${code}.`}
        />,
      );
      expect(screen.getByTestId('run-live-status').textContent).toBe(
        `Run halted at review. ${text}`,
      );
    },
  );

  it('names the files the run file declares for the stage that halted it', () => {
    render(
      <NextRunAnnouncements
        run={{
          active: false,
          status: 'Run halted at draft. 0 of 2 stages passed.',
          reason: 'OUTPUT_MISSING',
          declared: { outputs: ['GREETING.md', 'NOTES.md'], checks: [] },
        }}
        reasonSentence={(code) => `Said ${code}.`}
      />,
    );

    expect(screen.getByTestId('run-live-status').textContent).toBe(
      'Run halted at draft. 0 of 2 stages passed. Said OUTPUT_MISSING. The file is one of these: GREETING.md, NOTES.md.',
    );
  });

  it('uses the page announcement in the existing status channel', () => {
    render(
      <NextRunAnnouncements
        run={{ active: false, status: 'Run passed.' }}
        reasonSentence={sentenceOf}
        announcement="Library workflow opened read-only."
      />,
    );

    expect(screen.getByTestId('run-live-status').textContent).toBe(
      'Library workflow opened read-only.',
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it.each([
    ['passed', { active: false, status: 'Run passed.' }, 'Run passed.'],
    [
      'halted',
      {
        active: false,
        status: 'Run halted at draft. 0 of 2 stages passed.',
        reason: 'RESULT_MISSING',
      },
      'Run halted at draft. 0 of 2 stages passed. The final message of the session has no result line.',
    ],
  ])(
    'lets a later %s run event replace a Library message',
    (_, run, expected) => {
      const { rerender } = render(
        <NextRunAnnouncements
          run={{ active: true, status: 'Running draft.' }}
          reasonSentence={sentenceOf}
          announcement="Library workflow opened read-only."
        />,
      );

      rerender(
        <NextRunAnnouncements
          run={run}
          reasonSentence={sentenceOf}
          announcement="Library workflow opened read-only."
        />,
      );

      expect(screen.getByTestId('run-live-status').textContent).toBe(expected);
    },
  );
});
