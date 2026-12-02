// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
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

/** How far the run drawn on the page has got, when it counts its stages. */
export interface RunTally {
  readonly passed: number;
  readonly total: number;
}

/** Design and Run controls shown on the right of the page header. */
export function PageHeaderActions<Id extends string>({
  views,
  active,
  state,
  running,
  tally,
  focusRequest,
  onView,
  onSave,
}: {
  views: readonly PageView<Id>[];
  active: Id;
  state?: EditState;
  running: boolean;
  /**
   * The stages of the run that passed, out of all of it has. It is left out
   * for a run read against the recipe as it is saved now: the stages of that
   * file are not the ones the run had, so there is no total to count towards.
   */
  tally?: RunTally;
  focusRequest?: number;
  onView: (view: Id) => void;
  onSave: () => void;
}) {
  const blocker = state ? saveBlocker(state) : undefined;
  const workflow = state ? workflowState(state, running) : undefined;
  const design = views[0]?.id;
  const run = views[1]?.id;
  return (
    <div className="wf-page-actions">
      {tally && (
        <p className="wf-run-tally" data-testid="run-tally">
          <b>
            {tally.passed}/{tally.total}
          </b>
          <span>stages passed</span>
        </p>
      )}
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
              // which the Run view asks for, so this opens that view rather
              // than starting a run from here with neither.
              ariaLabel="Run: open the Run view to start a run"
              onClick={() => onView(run)}
            >
              Run
            </Button>
          )}
        </>
      )}
    </div>
  );
}
