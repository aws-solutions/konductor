// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { openDocument, type SaveState } from '../designer/core';
import { HELLO_DOCUMENT } from '../test-support/fixtures';
import { PageHeaderActions } from './PageHeaderActions';
import type { PageView } from './ModeSwitch';

type View = 'designer' | 'execution';

const VIEWS: readonly PageView<View>[] = [
  { id: 'designer', label: 'Design', content: null },
  { id: 'execution', label: 'Run', content: null },
];

function drawHeader(
  over: Partial<Parameters<typeof PageHeaderActions<View>>[0]> = {},
) {
  const opened = openDocument(HELLO_DOCUMENT);
  if (!opened) throw new Error('The fixture must be editable.');
  const onView = vi.fn();
  const onRun = vi.fn();
  render(
    <PageHeaderActions
      views={VIEWS}
      active="designer"
      state={{ ...opened, save: { phase: 'idle' } }}
      running={false}
      onView={onView}
      onRun={onRun}
      onSave={vi.fn()}
      {...over}
    />,
  );
  return { onView, onRun };
}

function renderHeader(save: SaveState, running = false) {
  drawHeader({
    state: { ...openDocument(HELLO_DOCUMENT)!, save },
    running,
  });
  return screen.getByTestId('save-status');
}

describe('PageHeaderActions workflow state', () => {
  it.each([
    [{ phase: 'reloading' } as const, 'Loading'],
    [{ phase: 'reloaded' } as const, 'Loaded again from the server'],
  ])('shows the %s phase as %s', (save, text) => {
    expect(renderHeader(save).textContent).toBe(text);
  });

  it('lets a running workflow override the save phase', () => {
    expect(renderHeader({ phase: 'reloading' }, true).textContent).toBe(
      'Running',
    );
  });
});

describe('PageHeaderActions, the Run control', () => {
  it('asks for the goal of a run rather than starting one from the header', () => {
    const { onView, onRun } = drawHeader();

    fireEvent.click(screen.getByRole('button', { name: /^Run/ }));

    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onView).not.toHaveBeenCalled();
  });

  it('is not offered while the Run view is the one shown, which has its own', () => {
    drawHeader({ active: 'execution' });

    expect(screen.queryByRole('button', { name: /^Run/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('PageHeaderActions, the controls of the Run view', () => {
  it('shows them while the Run view is the one on show', () => {
    drawHeader({
      active: 'execution',
      runControls: <button type="button">Run this</button>,
    });

    expect(screen.getByRole('button', { name: 'Run this' })).toBeTruthy();
  });

  it('leaves them out while Design is the view on show', () => {
    drawHeader({
      active: 'designer',
      runControls: <button type="button">Run this</button>,
    });

    expect(screen.queryByRole('button', { name: 'Run this' })).toBeNull();
  });
});
