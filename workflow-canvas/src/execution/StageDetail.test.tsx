// SPDX-License-Identifier: Apache-2.0
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StageDetail } from './StageDetail';
import type { FollowedStage } from './core/run-follow';
import { STATE_NOT_REPORTED } from './core/stage-detail';

function stageOf(change: Partial<FollowedStage> = {}): FollowedStage {
  return {
    name: 'draft',
    status: 'running',
    console: [{ n: 1, text: 'Reading the goal' }],
    dropped: false,
    ...change,
  };
}

const reasonSentence = (code: string) =>
  code === 'RESULT_MISSING'
    ? 'The final message of the session has no result line.'
    : undefined;

function renderDetail(
  change: Partial<FollowedStage> = {},
  runFinished = false,
) {
  return render(
    <StageDetail
      stage={stageOf(change)}
      runFinished={runFinished}
      reasonSentence={reasonSentence}
    />,
  );
}

function renderUnreported(change: Partial<FollowedStage> = {}) {
  return render(
    <StageDetail
      stage={stageOf(change)}
      runFinished
      reported={false}
      reasonSentence={reasonSentence}
    />,
  );
}

function detail() {
  return screen.getByRole('region', { name: 'draft' });
}

/** The pill of the stage's state, which carries the state word and nothing else. */
function pill(): HTMLElement | null {
  return detail().querySelector('.wf-stage-state-pill');
}

describe('StageDetail', () => {
  it('is a region named by a heading that says the stage name', () => {
    renderDetail();

    expect(
      screen.getByRole('heading', { level: 2, name: 'draft' }),
    ).toBeTruthy();
    expect(detail()).toBeTruthy();
  });

  it.each([
    [{ status: 'pending' as const }, false, 'Queued'],
    [{ status: 'pending' as const }, true, 'Not run'],
    [{ status: 'running' as const }, false, 'Running'],
    [{ status: 'passed' as const }, true, 'Passed'],
  ])(
    'says the state of the stage (%o, run finished: %s) as %s, with no reason',
    (change, finished, word) => {
      renderDetail(change, finished);

      expect(pill()?.textContent).toBe(word);
      expect(pill()?.getAttribute('data-state')).toBe(change.status);
      expect(
        within(detail()).queryByText(/stopped the run|result line/),
      ).toBeNull();
    },
  );

  it('says why a blocked stage stopped the run', () => {
    renderDetail({ status: 'blocked', reason: 'RESULT_MISSING' }, true);

    expect(pill()?.textContent).toBe('Blocked');
    expect(pill()?.getAttribute('data-state')).toBe('blocked');
    expect(
      within(detail()).getByText(
        'The final message of the session has no result line.',
      ),
    ).toBeTruthy();
  });

  it('names a reason code that has no sentence', () => {
    renderDetail({ status: 'blocked', reason: 'LATER_CODE' }, true);

    expect(
      within(detail()).getByText(
        'The stage stopped the run with the reason LATER_CODE.',
      ),
    ).toBeTruthy();
  });

  it('leaves the output of the stage to the tabs below it', () => {
    renderDetail();

    expect(
      within(detail()).queryByRole('region', {
        name: 'Harness output of draft',
      }),
    ).toBeNull();
  });

  it('renders markup in a reason or a name as plain text', () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const { container } = render(
      <StageDetail
        stage={stageOf({ name: hostile, status: 'blocked', reason: hostile })}
        runFinished
        reasonSentence={() => undefined}
      />,
    );

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(hostile);
  });
});

describe('StageDetail of a stage the run did not report', () => {
  it('says so instead of the state the stage carries', () => {
    renderUnreported({ status: 'pending' });

    expect(pill()).toBeNull();
    expect(within(detail()).getByText(STATE_NOT_REPORTED)).toBeTruthy();
  });

  it('still names the stage, so the panel beside it has a heading', () => {
    renderUnreported({ status: 'pending' });

    expect(
      within(detail()).getByRole('heading', { level: 2 }).textContent,
    ).toBe('draft');
  });
});

describe('a stage of a loop body', () => {
  it('shows its pass, its earlier passes and the detail of an exhausted loop', () => {
    render(
      <StageDetail
        stage={stageOf({
          status: 'blocked',
          reason: 'LOOP_EXHAUSTED',
          detail: 'Last pass ended with CHECK_FAILED.',
          iteration: 2,
          passes: [{ iteration: 1, status: 'blocked', reason: 'CHECK_FAILED' }],
        })}
        runFinished
        reasonSentence={reasonSentence}
        passes={2}
      />,
    );
    expect(screen.getByText('pass 2 of 2').textContent).toBe('pass 2 of 2');
    expect(
      screen.getByRole('list', { name: 'Earlier passes' }).textContent,
    ).toBe('Pass 1: blocked, CHECK_FAILED');
    expect(
      screen.getAllByText('Last pass ended with CHECK_FAILED.'),
    ).toHaveLength(1);
  });

  it.each([
    ['REJECTED', 'Pass 1: rejected by a person'],
    ['CHECK_FAILED', 'Pass 1: blocked, CHECK_FAILED'],
  ])('says an earlier pass blocked with %s', (reason, text) => {
    render(
      <StageDetail
        stage={stageOf({
          status: 'running',
          kind: 'human_review',
          iteration: 2,
          passes: [{ iteration: 1, status: 'blocked', reason }],
        })}
        runFinished={false}
        reasonSentence={reasonSentence}
        passes={3}
      />,
    );
    expect(
      screen.getByRole('list', { name: 'Earlier passes' }).textContent,
    ).toBe(text);
  });

  it('shows no pass for a stage in no body', () => {
    renderDetail();
    expect(screen.queryByText(/^pass /)).toBeNull();
  });
});
