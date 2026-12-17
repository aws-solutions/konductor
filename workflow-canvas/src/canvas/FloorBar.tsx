// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import { useReactFlow } from '@xyflow/react';
import type { ReactNode } from 'react';
import type { CanvasGraph } from '../graph';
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
  /** The flow check of the draft, on a view that holds one. */
  readonly check?: FloorCheck;
  /** Undo and Redo, on a view that can edit the draft. */
  readonly undo?: FloorAction;
  readonly redo?: FloorAction;
  /**
   * What the view puts beside Fit, such as the Run view's count of the
   * stages that passed and its count of the declared checks.
   */
  readonly controls?: ReactNode;
  /**
   * A second row under the title row, such as the Run view's progress. It
   * belongs to the bar so that it scrolls with neither the drawing nor the
   * page, and no card passes behind it.
   */
  readonly below?: ReactNode;
}

/** What the recipe holds, as the floor bar says it. */
export function floorSummary(graph: CanvasGraph): string {
  const stages = graph.nodes.filter((node) => node.type === 'stage').length;
  const links = graph.edges.filter((edge) => edge.output !== undefined).length;
  return [
    'recipe',
    `${stages} ${stages === 1 ? 'stage' : 'stages'}`,
    `${links} ${links === 1 ? 'output link' : 'output links'}`,
  ].join(' \u00b7 ');
}

/**
 * The bar across the top of the floor: the file and what it holds on the
 * left, then Undo, Redo, the flow check, whatever the view adds and Fit, with
 * a second row under them for a view that has one. It sits inside the canvas
 * so that Fit can reach the view, and above the drawing rather than over it,
 * so no card is hidden behind it. A view with no draft to edit, such as Run,
 * leaves out the history controls and the check and keeps the rest.
 */
export function FloorBar({
  file,
  summary,
  check,
  undo,
  redo,
  controls,
  below,
}: FloorProps) {
  const { fitView } = useReactFlow();
  return (
    <div className="wf-floor-bar" data-testid="floor-bar">
      <div className="wf-floor-bar-row">
        <p className="wf-floor-title">
          <b>{file}</b>
          <span className="wf-floor-summary" data-testid="floor-summary">
            {summary}
          </span>
        </p>
        <div className="wf-floor-controls">
          {undo && (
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
          )}
          {redo && (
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
          )}
          {/* The words change after a check, which the view announces through
            its own live region, so the pill is not one itself. */}
          {check && (
            <span
              className="wf-check-pill"
              data-testid="yaml-check-status"
              data-check={check.tone}
            >
              {check.text}
            </span>
          )}
          {controls}
          <Button
            iconName="zoom-to-fit"
            onClick={() => void fitView(FIT_OPTIONS)}
          >
            Fit
          </Button>
        </div>
      </div>
      {below}
    </div>
  );
}
