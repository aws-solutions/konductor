// SPDX-License-Identifier: Apache-2.0
import type { RunSummaryRow } from './core/run-history';
import './announcements.css';

/**
 * The goal of a run of `GET /api/runs` as text: `No goal` for an empty one,
 * and a mark at the end of a goal the server cut, which a screen reader
 * hears as cut short. The goal is text, never markup.
 */
export function RunGoalText({
  run,
}: {
  run: Pick<RunSummaryRow, 'goal' | 'goal_truncated'>;
}) {
  if (run.goal === '') return <>No goal</>;
  return (
    <>
      <span className="wf-visually-hidden">Goal: </span>
      {run.goal}
      {run.goal_truncated && (
        <>
          <span aria-hidden="true">…</span>
          <span className="wf-visually-hidden"> (cut short)</span>
        </>
      )}
    </>
  );
}
