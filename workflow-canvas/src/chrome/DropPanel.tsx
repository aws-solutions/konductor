// SPDX-License-Identifier: Apache-2.0
import Button, { type ButtonProps } from '@cloudscape-design/components/button';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from 'react';
import { panelMaxHeight, panelMaxWidth, panelShift } from './drop-panel-fit';
import './drop-panel.css';

/**
 * A button with a panel that opens under it: the Run of the page header with
 * the goal of the next run behind it, and the count of the checks on the
 * floor bar with the list of them. It is not a Cloudscape `Popover`: that
 * draws into a portal at the end of the document, which puts its content
 * outside every landmark of the page, and its own dismiss control has no name
 * that a screen reader reads.
 *
 * Whenever the panel closes, the keyboard goes back to the button that
 * opened it, because what held the keyboard inside the panel has gone with
 * it. Without that, Escape and a click outside both left the focus on the
 * document body and a person using the keyboard had to cross the page again.
 *
 * The panel closes on Escape and on a click anywhere outside it. It is not
 * closed when the focus leaves instead: a dialog that a refused run opens
 * takes the focus, and closing the panel then would take away the boxes that
 * dialog is about.
 *
 * The panel stays inside the window: it is no wider than the window, slides
 * right when the button is too near the left edge, and scrolls inside itself
 * when it is taller than the room under the button. Only a button too near
 * the foot of the window opens a panel that runs past it, for the page to
 * scroll to.
 *
 * The caller holds `open`, so it can close the panel for a reason of its own,
 * such as a run that has started.
 */
export function DropPanel({
  label,
  open,
  onOpen,
  variant,
  testId,
  panelTestId,
  focusRequest = 0,
  children,
}: {
  /** The words on the button that opens the panel. */
  label: string;
  open: boolean;
  /** Told the state the panel should be in. */
  onOpen: (open: boolean) => void;
  /** The look of that button; `normal` by default. */
  variant?: ButtonProps['variant'];
  testId: string;
  panelTestId: string;
  /** A changed non-zero value takes the keyboard to the button. */
  focusRequest?: number;
  /** What the panel holds. It is mounted only while the panel is open. */
  children: ReactNode;
}) {
  const panelId = useId();
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<ButtonProps.Ref | null>(null);
  const wasOpen = useRef(open);
  // Closing the panel takes away whatever in it held the keyboard, so the
  // keyboard goes back to the button that opened it.
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const anchor = box.current?.getBoundingClientRect();
      const shown = panel.current;
      if (!anchor || !shown) return;
      // clientWidth leaves out a page scrollbar; innerWidth counts it.
      const width = document.documentElement.clientWidth;
      shown.style.maxWidth = `${panelMaxWidth(width)}px`;
      const shift = panelShift(anchor.right, shown.offsetWidth);
      shown.style.right = `${-shift}px`;
      const top = shown.getBoundingClientRect().top;
      shown.style.maxHeight = `${panelMaxHeight(top, window.innerHeight)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);
  useEffect(() => {
    if (focusRequest) trigger.current?.focus();
  }, [focusRequest]);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Node && !box.current?.contains(target)) {
        onOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, onOpen]);
  return (
    <div
      ref={box}
      className="wf-drop"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          onOpen(false);
        }
      }}
    >
      <Button
        ref={trigger}
        {...(variant === undefined ? {} : { variant })}
        aria-expanded={open}
        aria-controls={panelId}
        data-testid={testId}
        onClick={() => onOpen(!open)}
      >
        {label}
      </Button>
      {open && (
        <div
          ref={panel}
          className="wf-drop-panel"
          id={panelId}
          data-testid={panelTestId}
        >
          {children}
        </div>
      )}
    </div>
  );
}
