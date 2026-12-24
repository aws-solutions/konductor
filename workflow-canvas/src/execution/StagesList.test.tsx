// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StagesList } from './StagesList';
import type { StageRow } from './core/stage-rows';

const ROWS: readonly StageRow[] = [
  {
    name: 'draft',
    agent: 'k-developer',
    word: 'Passed',
    latest: 'Reading the goal',
    elapsed: '0:04',
    state: 'passed',
    waiting: false,
  },
  {
    name: 'review',
    agent: 'k-quality-assurance',
    word: 'Running',
    latest: 'Reading PLAN.md',
    elapsed: '0:07',
    state: 'running',
    waiting: false,
  },
];

function drawList(
  rows: readonly StageRow[] = ROWS,
  picked: string | undefined = 'draft',
) {
  const onPick = vi.fn();
  render(
    <StagesList
      rows={rows}
      picked={picked}
      onPick={onPick}
      label="Stages of this run"
    />,
  );
  return { onPick };
}

const row = (name: string) => screen.getByTestId(`stages-row-${name}`);

describe('StagesList', () => {
  it('is a named list with one row per stage, in the order given', () => {
    drawList();

    expect(
      screen
        .getByRole('list', { name: 'Stages of this run' })
        .querySelectorAll('.wf-stages-row'),
    ).toHaveLength(2);
    expect(
      screen
        .getAllByRole('button')
        .map((each) => each.getAttribute('data-testid')),
    ).toEqual(['stages-row-draft', 'stages-row-review']);
  });

  it('says the name, the state, the latest line and the time of each stage', () => {
    drawList();

    expect(row('review').textContent).toBe('reviewRunningReading PLAN.md0:07');
  });

  it('marks the stage whose panel is open as the current one', () => {
    drawList();

    expect(row('draft').getAttribute('aria-current')).toBe('true');
    expect(row('review').getAttribute('aria-current')).toBeNull();
  });

  it('colours a row by the state of its stage', () => {
    drawList();

    expect(row('draft').getAttribute('data-state')).toBe('passed');
    expect(row('review').getAttribute('data-state')).toBe('running');
  });

  it('picks the stage of the row that is pressed', () => {
    const { onPick } = drawList();

    fireEvent.click(row('review'));

    expect(onPick).toHaveBeenCalledWith('review');
  });

  it('leaves the time out for a stage the page never saw start', () => {
    drawList([{ ...ROWS[0]!, elapsed: undefined }]);

    expect(row('draft').textContent).toBe('draftPassedReading the goal');
  });

  it('marks and names the stage that is waiting for the person', () => {
    drawList([{ ...ROWS[1]!, waiting: true }, ROWS[0]!]);

    expect(row('review').getAttribute('data-waiting')).toBe('true');
    expect(row('review').textContent).toContain('waiting for you');
    expect(row('draft').getAttribute('data-waiting')).toBeNull();
    expect(row('draft').textContent).not.toContain('waiting for you');
  });

  it('names a waiting stage with the words of the reason it waits for', () => {
    drawList([
      { ...ROWS[1]!, waiting: true, pill: 'waiting for a person' },
      ROWS[0]!,
    ]);

    expect(row('review').textContent).toContain('waiting for a person');
    expect(row('review').textContent).not.toContain('waiting for you');
  });

  it('leaves the rows as plain items when nothing can be picked', () => {
    render(
      <StagesList
        rows={ROWS}
        picked={undefined}
        label="Stages of this recipe"
      />,
    );

    // Every row is still read as part of the list; none of them is a control
    // the keyboard has to step through to reach what is below.
    expect(
      screen
        .getByRole('list', { name: 'Stages of this recipe' })
        .querySelectorAll('.wf-stages-row'),
    ).toHaveLength(2);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(row('review').textContent).toBe('reviewRunningReading PLAN.md0:07');
    expect(row('review').getAttribute('data-quiet')).toBe('true');
  });

  it('still marks the state and the waiting stage on a plain row', () => {
    render(
      <StagesList
        rows={[{ ...ROWS[1]!, waiting: true }, ROWS[0]!]}
        picked={undefined}
        label="Stages of this recipe"
      />,
    );

    expect(row('review').getAttribute('data-waiting')).toBe('true');
    expect(row('review').textContent).toContain('waiting for you');
    expect(row('draft').getAttribute('data-state')).toBe('passed');
  });

  // The row the list is opened for must do what its words promise, and the
  // notice says the same words over the control that opens the dialog.
  it('opens what the waiting stage waits for from its row', () => {
    const onAttention = vi.fn();
    render(
      <StagesList
        rows={[{ ...ROWS[1]!, waiting: true }, ROWS[0]!]}
        picked={undefined}
        onAttention={onAttention}
        label="Stages of this recipe"
      />,
    );

    fireEvent.click(row('review'));

    expect(onAttention).toHaveBeenCalledTimes(1);
    // It is the one row with somewhere to go; the rest stay plain.
    expect(
      screen
        .getAllByRole('button')
        .map((each) => each.getAttribute('data-testid')),
    ).toEqual(['stages-row-review']);
    expect(row('draft').getAttribute('data-quiet')).toBe('true');
  });

  it('leaves every row plain when no stage is waiting', () => {
    const onAttention = vi.fn();
    render(
      <StagesList
        rows={ROWS}
        picked={undefined}
        onAttention={onAttention}
        label="Stages of this recipe"
      />,
    );

    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(onAttention).not.toHaveBeenCalled();
  });

  it('says so for a recipe with no stages', () => {
    drawList([]);

    expect(screen.getByText('This recipe has no stages.')).toBeTruthy();
    expect(screen.queryByTestId('stages-list')).toBeNull();
  });

  it('adds no live region of its own', () => {
    const { container } = render(
      <StagesList
        rows={[{ ...ROWS[0]!, waiting: true }]}
        picked={undefined}
        onPick={vi.fn()}
        label="Stages of this run"
      />,
    );

    expect(
      container.querySelector('[aria-live], [role="status"], [role="alert"]'),
    ).toBeNull();
  });

  it('renders a stage name and an output line as text, never as markup', () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const { container } = render(
      <StagesList
        rows={[{ ...ROWS[0]!, name: hostile, latest: hostile }]}
        picked={undefined}
        onPick={vi.fn()}
        label="Stages of this run"
      />,
    );

    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(hostile);
  });
});
