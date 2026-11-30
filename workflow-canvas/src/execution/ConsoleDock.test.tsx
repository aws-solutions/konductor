// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ConsoleDock } from './ConsoleDock';
import { DOCK_LINE_LIMIT } from './core/console-lines';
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

function renderDock(
  change: Partial<FollowedStage> = {},
  runFinished = false,
  runId = RUN,
) {
  return render(
    <ConsoleDock
      stage={stageOf(change)}
      runId={runId}
      runFinished={runFinished}
    />,
  );
}

const dock = () => screen.getByTestId('run-console-dock');
const box = (name = 'draft') =>
  screen.getByRole('region', { name: `Console dock of ${name}` });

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

describe('ConsoleDock', () => {
  it('names the stage and says its lines are live only and bounded', () => {
    renderDock();

    expect(within(dock()).getByRole('heading', { level: 3 }).textContent).toBe(
      'Console: draft',
    );
    expect(
      within(dock()).getByText(
        `Live only, not saved. At most ${DOCK_LINE_LIMIT} lines.`,
      ),
    ).toBeTruthy();
  });

  it('shows the lines of the stage, oldest first, with nothing to type into', () => {
    renderDock();

    expect(within(box()).getByText('Reading the goal')).toBeTruthy();
    expect(within(box()).getByText('Writing README.md')).toBeTruthy();
    expect(within(dock()).queryByRole('textbox')).toBeNull();
  });

  it('keeps the box of lines inside the pane scope its colours come from', () => {
    renderDock();

    expect(box().closest('.wf-code-pane')).not.toBeNull();
  });

  it('says lines are left out when the stage lost an earlier one', () => {
    renderDock({ dropped: true });

    expect(
      within(dock()).getByText('Earlier lines are not shown.'),
    ).toBeTruthy();
  });

  it('holds at most the bounded number of lines', () => {
    renderDock({
      console: Array.from({ length: DOCK_LINE_LIMIT + 3 }, (_, index) => ({
        n: index + 1,
        text: `line ${index + 1}`,
      })),
    });

    expect(within(box()).getAllByRole('listitem')).toHaveLength(
      DOCK_LINE_LIMIT,
    );
    expect(
      within(dock()).getByText('Earlier lines are not shown.'),
    ).toBeTruthy();
  });

  it.each([
    [{ status: 'running' as const, console: [] }, false, 'No output yet.'],
    [
      { status: 'passed' as const, console: [] },
      true,
      'No live output is available.',
    ],
  ])('says why there is no line (%o)', (change, runFinished, text) => {
    renderDock(change, runFinished);

    expect(within(dock()).getByText(text)).toBeTruthy();
  });

  it('offers Jump to latest only once the person has scrolled up', () => {
    renderDock();
    expect(screen.queryByTestId('run-console-jump')).toBeNull();

    scrollTo(box(), 0);

    expect(screen.getByTestId('run-console-jump')).toBeTruthy();
  });

  it('leaves the keyboard on the box of lines after the jump', () => {
    renderDock();
    const lines = box();
    scrollTo(lines, 0);
    const jump = screen.getByTestId('run-console-jump');
    jump.focus();

    fireEvent.click(jump);

    expect(document.activeElement).toBe(lines);
  });

  it('follows again in the next run of a stage of the same name', () => {
    // Runs of one workflow share stage names, and the dock stays mounted
    // across them, so a dock scrolled up in one run must not carry that into
    // the next one and offer to jump over an empty console.
    const { rerender } = renderDock();
    scrollTo(box(), 0);
    expect(screen.getByTestId('run-console-jump')).toBeTruthy();

    rerender(
      <ConsoleDock
        stage={stageOf({ console: [] })}
        runId={NEXT_RUN}
        runFinished={false}
      />,
    );

    expect(screen.queryByTestId('run-console-jump')).toBeNull();
  });

  it('keeps following the lines that arrive in that next run', () => {
    const { rerender } = renderDock();
    scrollTo(box(), 0);

    rerender(
      <ConsoleDock
        stage={stageOf({ console: [] })}
        runId={NEXT_RUN}
        runFinished={false}
      />,
    );
    rerender(
      <ConsoleDock
        stage={stageOf({ console: [{ n: 1, text: 'Reading the goal' }] })}
        runId={NEXT_RUN}
        runFinished={false}
      />,
    );

    // jsdom measures an unlaid-out box as scrolled to its end, so the follow
    // rule reads the box as following and no jump control is offered.
    expect(screen.queryByTestId('run-console-jump')).toBeNull();
    expect(within(box()).getByText('Reading the goal')).toBeTruthy();
  });

  it('puts the box back on its last line and follows again', () => {
    renderDock();
    const lines = box();
    scrollTo(lines, 0);

    fireEvent.click(screen.getByTestId('run-console-jump'));

    expect(lines.scrollTop).toBe(300);
    expect(screen.queryByTestId('run-console-jump')).toBeNull();
  });

  it('adds no live region, so the run status is announced once elsewhere', () => {
    const { container } = renderDock();

    expect(
      container.querySelector('[aria-live], [role="status"], [role="alert"]'),
    ).toBeNull();
  });
});
