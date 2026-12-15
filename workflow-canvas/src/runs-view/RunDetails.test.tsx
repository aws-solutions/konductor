// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReadRunParams } from '../execution/core/runs-place';
import { HELLO_VIEW } from '../test-support/fixtures';
import { RunDetails } from './RunDetails';

const A = '20261024-0412-a7b3c';
const B = '20261024-0430-k2m9q';
const KNOWN = {
  harness: 'kiro-cli',
  row: undefined,
  run: undefined,
  progress: undefined,
  fileOfThisRun: true,
  fileChanged: false,
};
const settle = () => act(async () => {});

function view(runId: string, readParams: ReadRunParams | undefined) {
  return (
    <RunDetails
      runId={runId}
      known={KNOWN}
      workflow={HELLO_VIEW}
      readChecks={undefined}
      readParams={readParams}
      reread={undefined}
    />
  );
}

// Opens the Details when they are shut, and shuts them when they are open.
async function toggle() {
  fireEvent.click(
    within(screen.getByTestId('run-details')).getByRole('button', {
      name: 'Details',
    }),
  );
  await settle();
}

// A read whose answer for each run is given by the test, in any order.
function heldReads() {
  const answers = new Map<string, (params: Record<string, string>) => void>();
  const aborted: string[] = [];
  const read: ReadRunParams = vi.fn(
    (runId, signal) =>
      new Promise<Record<string, string>>((resolve) => {
        signal.addEventListener('abort', () => aborted.push(runId));
        answers.set(runId, resolve);
      }),
  );
  return { read, answers, aborted };
}

describe('RunDetails, the params of a run', () => {
  it('never shows the params of the run before, when its answer comes first', async () => {
    const { read, answers, aborted } = heldReads();
    const { rerender } = render(view(A, read));
    await toggle();
    rerender(view(B, read));
    await settle();

    answers.get(A)?.({ goal: 'A goal', only_a: 'from A' });
    await settle();
    expect(screen.getByTestId('run-details').textContent).not.toContain(
      'from A',
    );
    expect(aborted).toEqual([A]);
    answers.get(B)?.({ goal: 'B goal', only_b: 'from B' });
    await settle();

    expect(screen.getByTestId('run-details').textContent).toContain('from B');
  });

  it('keeps the params of the run shown when a late answer comes for the run before it', async () => {
    const { read, answers } = heldReads();
    const { rerender } = render(view(A, read));
    await toggle();
    rerender(view(B, read));
    await settle();

    answers.get(B)?.({ goal: 'B goal', only_b: 'from B' });
    await settle();
    answers.get(A)?.({ goal: 'A goal', only_a: 'from A' });
    await settle();

    const text = screen.getByTestId('run-details').textContent ?? '';
    expect(text).toContain('from B');
    expect(text).not.toContain('from A');
  });

  it('reads the params of a run once, however often the Details open', async () => {
    const read = vi.fn(() => Promise.resolve({ goal: 'g', x: 'y' }));
    render(view(A, read));

    await toggle();
    await toggle();
    await toggle();

    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('run-details-params').textContent).toBe('x y');
  });

  it('reads no other run while the Details are shut', async () => {
    const read = vi.fn(() => Promise.resolve({ goal: 'g', x: 'y' }));
    const { rerender } = render(view(A, read));
    await toggle();
    await toggle();
    rerender(view(B, read));
    await settle();

    expect(read).toHaveBeenCalledTimes(1);
  });

  it('makes the list a tab stop named Params, for a keyboard and a screen reader', async () => {
    render(view(A, () => Promise.resolve({ goal: 'g', x: 'y' })));
    await toggle();

    const list = screen.getByRole('list', { name: 'Params' });
    expect(list.getAttribute('tabindex')).toBe('0');
  });

  it('puts the goal in a box of its own that a keyboard can scroll', async () => {
    render(view(A, () => Promise.resolve({ goal: 'G'.repeat(2048) })));
    await toggle();

    const goal = screen.getByRole('region', { name: 'Goal' });
    expect(goal.getAttribute('tabindex')).toBe('0');
    expect(goal.classList.contains('wf-run-long')).toBe(true);
    expect(goal.textContent).toBe('G'.repeat(2048));
  });
});
