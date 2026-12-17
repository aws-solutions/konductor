// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HarnessOutput } from './HarnessOutput';
import { PANEL_LINE_LIMIT } from './core/console-lines';
import type { FollowedStage } from './core/run-follow';

function stageOf(change: Partial<FollowedStage> = {}): FollowedStage {
  return {
    name: 'draft',
    status: 'running',
    console: [
      { n: 1, text: 'Reading the goal' },
      { n: 2, text: 'Writing README.md' },
    ],
    dropped: false,
    ...change,
  };
}

const RUN = '20261024-0412-a7b3c';
const NEXT_RUN = '20261024-0430-k2m9q';

function renderOutput(
  change: Partial<FollowedStage> = {},
  runFinished = false,
  runId = RUN,
) {
  return render(
    <HarnessOutput
      stage={stageOf(change)}
      runId={runId}
      runFinished={runFinished}
    />,
  );
}

const output = () => screen.getByTestId('run-harness-output');
const box = (name = 'draft') =>
  screen.getByRole('region', { name: `Harness output of ${name}` });

// jsdom lays nothing out, so a box always measures as scrolled to its end.
// These set the measures the follow rule reads, then fire the scroll.
function scrollTo(element: HTMLElement, top: number) {
  Object.defineProperty(element, 'scrollHeight', {
    value: 400,
    configurable: true,
  });
  Object.defineProperty(element, 'clientHeight', {
    value: 100,
    configurable: true,
  });
  element.scrollTop = top;
  fireEvent.scroll(element);
}

describe('HarnessOutput', () => {
  it('says lines are left out when the stage lost an earlier one', () => {
    renderOutput({ dropped: true });

    expect(
      within(output()).getByText('Earlier lines are not shown.'),
    ).toBeTruthy();
  });

  it('says so when its own bound cut the earlier lines', () => {
    renderOutput({
      console: Array.from({ length: PANEL_LINE_LIMIT + 3 }, (_, index) => ({
        n: index + 1,
        text: `line ${index + 1}`,
      })),
    });

    expect(within(box()).getAllByRole('listitem')).toHaveLength(
      PANEL_LINE_LIMIT,
    );
    expect(
      within(output()).getByText('Earlier lines are not shown.'),
    ).toBeTruthy();
  });

  it('follows again in the next run of a stage of the same name', () => {
    // Runs of one recipe share stage names, and the box stays mounted across
    // them, so a box scrolled up in one run must not carry that into the next
    // one and offer to jump over an empty output.
    const { rerender } = renderOutput();
    scrollTo(box(), 0);
    expect(screen.getByTestId('run-output-jump')).toBeTruthy();

    rerender(
      <HarnessOutput
        stage={stageOf({ console: [] })}
        runId={NEXT_RUN}
        runFinished={false}
      />,
    );

    expect(screen.queryByTestId('run-output-jump')).toBeNull();
  });

  it('keeps following the lines that arrive in that next run', () => {
    const { rerender } = renderOutput();
    scrollTo(box(), 0);

    rerender(
      <HarnessOutput
        stage={stageOf({ console: [] })}
        runId={NEXT_RUN}
        runFinished={false}
      />,
    );
    rerender(
      <HarnessOutput
        stage={stageOf({ console: [{ n: 1, text: 'Reading the goal' }] })}
        runId={NEXT_RUN}
        runFinished={false}
      />,
    );

    // jsdom measures an unlaid-out box as scrolled to its end, so the follow
    // rule reads the box as following and no jump control is offered.
    expect(screen.queryByTestId('run-output-jump')).toBeNull();
    expect(within(box()).getByText('Reading the goal')).toBeTruthy();
  });
});

describe('HarnessOutput on a server that reports no output', () => {
  it('says why once, and offers no note about lines to come', () => {
    const reason = 'This version does not report the output of a stage.';
    render(
      <HarnessOutput
        stage={stageOf({ console: [] })}
        runId={RUN}
        runFinished={false}
        reason={reason}
      />,
    );

    expect(within(output()).getAllByText(reason)).toHaveLength(1);
    expect(output().textContent).not.toContain('Live only, not saved.');
  });
});
