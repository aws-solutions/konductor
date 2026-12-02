// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { buildGraph } from '../graph';
import { HELLO_VIEW } from '../test-support/fixtures';
import { WorkflowCanvas } from './WorkflowCanvas';
import type { FloorProps } from './FloorBar';

function floorOf(over: Partial<FloorProps> = {}): FloorProps {
  return {
    file: 'hello.yml',
    summary: 'recipe · 2 stages · 0 output links',
    check: { text: 'Flow valid', tone: 'valid' },
    undo: { disabled: false, onClick: vi.fn() },
    redo: {
      disabled: true,
      disabledReason: 'Nothing to redo.',
      onClick: vi.fn(),
    },
    ...over,
  };
}

function drawn(over: Partial<FloorProps> = {}) {
  const floor = floorOf(over);
  render(
    <WorkflowCanvas graph={buildGraph(HELLO_VIEW, 'kiro-cli')} floor={floor} />,
  );
  return floor;
}

describe('the floor bar', () => {
  it('names the file and what the workflow holds', () => {
    drawn();

    expect(screen.getByTestId('floor-bar').textContent).toContain('hello.yml');
    expect(screen.getByTestId('floor-summary').textContent).toBe(
      'recipe · 2 stages · 0 output links',
    );
  });

  it('shows the flow check with its tone', () => {
    drawn({ check: { text: 'Flow needs fixes', tone: 'invalid' } });
    const pill = screen.getByTestId('yaml-check-status');

    expect(pill.textContent).toBe('Flow needs fixes');
    expect(pill.dataset.check).toBe('invalid');
  });

  it('calls Undo and says why Redo cannot be pressed', () => {
    const floor = drawn();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

    expect(floor.undo?.onClick).toHaveBeenCalledOnce();
    // A button with a reason keeps its place in the tab order and says it is
    // disabled, so the reason can be read.
    expect(
      screen
        .getByRole('button', { name: 'Redo' })
        .getAttribute('aria-disabled'),
    ).toBe('true');
  });

  it('offers Fit, which fits the drawing in the view', () => {
    drawn();
    const fit = screen.getByRole('button', { name: 'Fit' });

    expect(fit.getAttribute('disabled')).toBeNull();
    // Fit asks the view to redraw; the test is that it is wired and does not
    // throw outside a flow provider, which the canvas supplies.
    fireEvent.click(fit);
  });

  it('keeps the file, the summary and Fit without a draft to edit', () => {
    render(
      <WorkflowCanvas
        graph={buildGraph(HELLO_VIEW, 'kiro-cli')}
        floor={{ file: 'hello', summary: 'recipe · 2 stages · 0 output links' }}
      />,
    );

    expect(screen.getByTestId('floor-summary').textContent).toBe(
      'recipe · 2 stages · 0 output links',
    );
    expect(screen.getByRole('button', { name: 'Fit' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Redo' })).toBeNull();
    expect(screen.queryByTestId('yaml-check-status')).toBeNull();
  });

  it('keeps the flow-check pill out of every live region', () => {
    drawn();
    const pill = screen.getByTestId('yaml-check-status');

    expect(pill.getAttribute('role')).toBeNull();
    expect(pill.getAttribute('aria-live')).toBeNull();
    expect(
      pill.closest('[aria-live], [role="status"], [role="alert"]'),
    ).toBeNull();
  });

  it('is left out of a drawing that is given no floor', () => {
    render(<WorkflowCanvas graph={buildGraph(HELLO_VIEW, 'kiro-cli')} />);

    expect(screen.queryByTestId('floor-bar')).toBeNull();
  });
});
