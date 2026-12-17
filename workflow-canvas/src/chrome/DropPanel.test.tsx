// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DropPanel } from './DropPanel';

// The panel is controlled, so the harness holds `open` the way a page does,
// and reports every state the panel asked for. The dialog beside it stands
// for the one a refused run opens: it is outside the panel and takes focus.
function Harness({
  initial = false,
  onOpen,
}: {
  initial?: boolean;
  onOpen?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <div>
      <DropPanel
        label="Run"
        open={open}
        onOpen={(next) => {
          onOpen?.(next);
          setOpen(next);
        }}
        testId="run-drop"
        panelTestId="run-panel"
      >
        <input aria-label="goal" />
      </DropPanel>
      <div role="dialog" aria-label="Trust this recipe">
        <button>Allow</button>
      </div>
    </div>
  );
}

const trigger = () => screen.getByTestId('run-drop') as HTMLButtonElement;
const panel = () => screen.queryByTestId('run-panel');
const goal = () => screen.getByRole('textbox', { name: 'goal' });

function opened(onOpen?: (open: boolean) => void) {
  render(<Harness {...(onOpen ? { onOpen } : {})} />);
  fireEvent.click(trigger());
  expect(panel()).not.toBeNull();
}

describe('DropPanel', () => {
  it('closes on Escape and puts the keyboard back on the button', () => {
    const onOpen = vi.fn();
    opened(onOpen);
    goal().focus();

    fireEvent.keyDown(goal(), { key: 'Escape' });

    expect(onOpen).toHaveBeenLastCalledWith(false);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('closes on a click outside and puts the keyboard back on the button', () => {
    const onOpen = vi.fn();
    opened(onOpen);
    goal().focus();

    fireEvent.mouseDown(document.body);

    expect(onOpen).toHaveBeenLastCalledWith(false);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('keeps the panel open for a click inside it', () => {
    const onOpen = vi.fn();
    opened(onOpen);

    fireEvent.mouseDown(goal());

    expect(onOpen).not.toHaveBeenCalledWith(false);
    expect(panel()).not.toBeNull();
  });

  // Escape belongs to whatever is open while the panel is shut: a dialog, or
  // the page itself. The panel must not swallow it or ask to close again.
  it('leaves Escape alone while the panel is shut', () => {
    const onOpen = vi.fn();
    const heard = vi.fn();
    render(
      <div onKeyDown={(event) => heard(event.key)}>
        <Harness onOpen={onOpen} />
      </div>,
    );

    fireEvent.keyDown(trigger(), { key: 'Escape' });

    expect(onOpen).not.toHaveBeenCalled();
    expect(heard).toHaveBeenCalledWith('Escape');
    expect(panel()).toBeNull();
  });

  // A refused run opens a dialog, which takes the focus out of the panel.
  // Closing the panel then would take away the very boxes the dialog is
  // about, so the panel stays where it is.
  it('stays open when a dialog takes the focus', () => {
    const onOpen = vi.fn();
    opened(onOpen);
    goal().focus();

    const allow = screen.getByRole('button', { name: 'Allow' });
    fireEvent.focusOut(goal(), { relatedTarget: allow });
    allow.focus();
    fireEvent.focusIn(allow);

    expect(onOpen).not.toHaveBeenCalledWith(false);
    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(allow);
  });
});
