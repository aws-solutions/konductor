// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import { useReactFlow } from '@xyflow/react';
import './floor-bar.css';
import { FIT_OPTIONS } from './view';

/** How the flow check of the workflow reads, and how it is coloured. */
export interface FloorCheck {
  /** The words on the pill. */
  readonly text: string;
  /** `valid`, `invalid` or `pending`, which gives the pill its colour. */
  readonly tone: 'valid' | 'invalid' | 'pending';
}

/** One control of the floor bar. */
export interface FloorAction {
  readonly disabled: boolean;
  readonly disabledReason?: string;
  onClick(): void;
}

/** What the bar above the drawing shows and does. */
export interface FloorProps {
  /** The name of the file the drawing is of. */
  readonly file: string;
  /** What the workflow holds, such as `2 stages, 1 output link`. */
  readonly summary: string;
  readonly check: FloorCheck;
  readonly undo: FloorAction;
  readonly redo: FloorAction;
}

/**
 * The bar across the top of the floor: the file and what it holds on the
 * left, then Undo, Redo, the flow check and Fit. It sits inside the canvas
 * so that Fit can reach the view, and above the drawing rather than over it,
 * so no card is hidden behind it.
 */
export function FloorBar({ file, summary, check, undo, redo }: FloorProps) {
  const { fitView } = useReactFlow();
  return (
    <div className="wf-floor-bar" data-testid="floor-bar">
      <p className="wf-floor-title">
        <b>{file}</b>
        <span className="wf-floor-summary" data-testid="floor-summary">
          {summary}
        </span>
      </p>
      <div className="wf-floor-controls">
        <Button
          iconName="undo"
          disabled={undo.disabled}
          {...(undo.disabledReason === undefined
            ? {}
            : { disabledReason: undo.disabledReason })}
          onClick={undo.onClick}
        >
          Undo
        </Button>
        <Button
          iconName="redo"
          disabled={redo.disabled}
          {...(redo.disabledReason === undefined
            ? {}
            : { disabledReason: redo.disabledReason })}
          onClick={redo.onClick}
        >
          Redo
        </Button>
        <span
          className="wf-check-pill"
          data-testid="yaml-check-status"
          data-check={check.tone}
        >
          {check.text}
        </span>
        <Button
          iconName="zoom-to-fit"
          onClick={() => void fitView(FIT_OPTIONS)}
        >
          Fit
        </Button>
      </div>
    </div>
  );
}
