// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RunProgress } from './core/run-progress';
import { RunProgressStrip } from './RunProgressStrip';

const RUNNING: RunProgress = {
  stages: { passed: 1, total: 4 },
  running: 'review',
  elapsedMs: 65_000,
};

// A run read against a file that is not its own: the events say it passed and
// how long it took, and nothing about a total of stages.
const ELSEWHERE: RunProgress = {
  outcome: 'passed',
  elapsedMs: 44_000,
};

describe('RunProgressStrip', () => {
  it('says where the run is in text a screen reader can reach', () => {
    render(<RunProgressStrip progress={RUNNING} />);

    expect(
      screen.getByText('Running review. 1 of 4 stages passed.'),
    ).toBeTruthy();
    expect(screen.getByText('Elapsed 1:05')).toBeTruthy();
  });

  it('announces nothing, as the page announces the run status elsewhere', () => {
    const { container } = render(<RunProgressStrip progress={RUNNING} />);

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.querySelector('[aria-live]')).toBeNull();
  });

  it('draws the passed share of the stages in a bar hidden from a screen reader', () => {
    render(<RunProgressStrip progress={RUNNING} />);
    const passed = screen.getByTestId('run-progress-passed');

    expect(passed.style.width).toBe('25%');
    expect(passed.parentElement?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByTestId('run-progress-blocked')).toBeNull();
  });

  it('draws the blocked stage after the passed ones and names it', () => {
    render(
      <RunProgressStrip
        progress={{
          stages: { passed: 1, total: 4 },
          blocked: { name: 'review', reason: 'TIMEOUT' },
          outcome: 'halted',
          elapsedMs: 0,
        }}
      />,
    );

    expect(screen.getByTestId('run-progress-blocked').style.width).toBe('25%');
    expect(
      screen.getByText('Run halted at review. 1 of 4 stages passed.'),
    ).toBeTruthy();
  });

  it('counts the passed stages and the one at work', () => {
    render(<RunProgressStrip progress={RUNNING} />);

    expect(screen.getByTestId('run-count-passed').textContent).toBe(
      '1 of 4 passed',
    );
    expect(screen.getByTestId('run-count-working').textContent).toBe(
      '1 working',
    );
    expect(screen.queryByTestId('run-count-blocked')).toBeNull();
  });

  it('counts the stage that stopped the run', () => {
    render(
      <RunProgressStrip
        progress={{
          stages: { passed: 1, total: 4 },
          blocked: { name: 'review', reason: 'TIMEOUT' },
          outcome: 'halted',
          elapsedMs: 0,
        }}
      />,
    );

    expect(screen.getByTestId('run-count-blocked').textContent).toBe(
      '1 blocked',
    );
    expect(screen.queryByTestId('run-count-working')).toBeNull();
  });

  it('draws an empty bar for a run with no stages', () => {
    render(
      <RunProgressStrip
        progress={{ stages: { passed: 0, total: 0 }, elapsedMs: 0 }}
      />,
    );

    expect(screen.getByTestId('run-progress-passed').style.width).toBe('0%');
  });

  it('counts and draws nothing for a run with no count of its stages', () => {
    render(<RunProgressStrip progress={ELSEWHERE} />);

    expect(screen.getByText('Run passed.')).toBeTruthy();
    expect(screen.getByText('Elapsed 0:44')).toBeTruthy();
    expect(screen.queryByTestId('run-count-passed')).toBeNull();
    expect(screen.queryByTestId('run-progress-passed')).toBeNull();
    expect(screen.queryByTestId('run-progress-blocked')).toBeNull();
  });

  it('still counts the stage such a run stopped at, which its events named', () => {
    render(
      <RunProgressStrip
        progress={{
          ...ELSEWHERE,
          outcome: 'halted',
          blocked: { name: 'review' },
        }}
      />,
    );

    expect(screen.getByText('Run halted at review.')).toBeTruthy();
    expect(screen.getByTestId('run-count-blocked').textContent).toBe(
      '1 blocked',
    );
    expect(screen.queryByTestId('run-count-passed')).toBeNull();
    expect(screen.queryByTestId('run-progress-blocked')).toBeNull();
  });
});
