// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import { useState } from 'react';
import { DropPanel } from '../chrome/DropPanel';
import { CheckState } from './CheckState';
import type { CheckRow } from './core/run-checks';
import './run-checks.css';

const DEFERRED_MEANS =
  'Verified means the check ran and passed. Deferred means it has not passed: it has not run yet, or it failed and blocked the stage that waits for it.';

function waitingStages(stages: readonly string[]): string {
  if (stages.length === 0) return 'No stage waits for it.';
  return `${stages.length === 1 ? 'Stage' : 'Stages'} ${stages.join(', ')}`;
}

/** How many of the declared checks the run has verified, as the count reads. */
export function checksCountText(checks: readonly CheckRow[]): string {
  const verified = checks.filter((check) => check.verified).length;
  return `Checks ${verified}/${checks.length}`;
}

/**
 * The checks the recipe declares, as a count on the floor bar that opens the
 * list. Each row is the check's id, the stages whose `done_when` waits for
 * it, and the state the run reports. It draws nothing for a recipe that
 * declares no check, and adds no live region: a change of state follows a
 * stage passing, which the run status announces already.
 *
 * The count is a button, so the list is reached by keyboard and closed with
 * Escape, and the count itself says how far the checks have got without the
 * list being open.
 */
export function ChecksCount({
  checks,
  failure,
}: {
  readonly checks: readonly CheckRow[];
  /** Why the states could not be read; the states shown are the last ones. */
  readonly failure?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  if (checks.length === 0) return null;
  return (
    <DropPanel
      label={checksCountText(checks)}
      open={open}
      onOpen={setOpen}
      testId="run-checks-count"
      panelTestId="run-checks-panel"
    >
      <div className="wf-checks-box">
        <h2 className="wf-checks-title">Checks</h2>
        <p className="wf-checks-note">{DEFERRED_MEANS}</p>
        {failure && (
          <Alert type="warning" data-testid="run-checks-error">
            {failure}
          </Alert>
        )}
        <ul className="wf-checks-list" role="list">
          {checks.map((check) => (
            <li className="wf-checks-row" key={check.id}>
              <span className="wf-checks-id">{check.id}</span>
              <span className="wf-checks-stages">
                {waitingStages(check.stages)}
              </span>
              <CheckState check={check} />
            </li>
          ))}
        </ul>
      </div>
    </DropPanel>
  );
}
