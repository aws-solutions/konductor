// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import type { ReactNode } from 'react';
import {
  saveBlocker,
  saveStatus,
  type EditState,
  type SaveStatusKind,
} from '../designer/core';
import { plainText } from '../workflow/message-parts';
import { ModeSwitch, type PageView } from './ModeSwitch';

function workflowTone(kind: SaveStatusKind): string {
  if (kind === 'warning') return 'unsaved';
  if (kind === 'in-progress') return 'saving';
  return 'saved';
}

function workflowState(
  state: EditState,
  running: boolean,
): { text: string; tone: string } {
  if (running) return { text: 'Running', tone: 'running' };
  const status = saveStatus(state);
  return { text: status.text, tone: workflowTone(status.kind) };
}

/** Design and Run controls shown on the right of the page header. */
export function PageHeaderActions<Id extends string>({
  views,
  active,
  state,
  running,
  runControls,
  focusRequest,
  onView,
  onRun,
  onSave,
}: {
  views: readonly PageView<Id>[];
  active: Id;
  state?: EditState;
  running: boolean;
  /**
   * The goal of the run and the control that starts or stops it, which `App`
   * builds from the Run view's controller. It shows only while that view is
   * the one on show: a control that starts a run belongs beside the run it
   * would be watched on.
   */
  runControls?: ReactNode;
  focusRequest?: number;
  onView: (view: Id) => void;
  /** Run in Design: shows the Run view with the goal of a run open. */
  onRun: () => void;
  onSave: () => void;
}) {
  const blocker = state ? saveBlocker(state) : undefined;
  const workflow = state ? workflowState(state, running) : undefined;
  const design = views[0]?.id;
  const run = views[1]?.id;
  return (
    <div className="wf-page-actions">
      <ModeSwitch
        ariaLabel="Recipe views"
        views={views}
        active={active}
        focusRequest={focusRequest}
        onChange={onView}
      />
      {state && workflow && (
        <>
          <span
            className="wf-state-pill"
            role="status"
            aria-live="polite"
            data-testid="save-status"
            data-state={workflow.tone}
          >
            {workflow.text}
          </span>
          {active === design && (
            <Button
              disabled={blocker !== undefined}
              disabledReason={
                blocker === undefined ? undefined : plainText(blocker)
              }
              loading={state.save.phase === 'saving'}
              onClick={onSave}
            >
              Save
            </Button>
          )}
          {active === design && run !== undefined && (
            <Button
              variant="primary"
              iconName="caret-right-filled"
              // The run takes a goal and whatever params the recipe declares,
              // which the Run view's own Run asks for, so this opens that
              // view with its goal panel open rather than starting a run from
              // here with neither. Only one of the two is ever on the page,
              // so they can look alike.
              ariaLabel="Run: open the goal of a run in the Run view"
              onClick={onRun}
            >
              Run
            </Button>
          )}
          {active === run && runControls}
        </>
      )}
    </div>
  );
}
