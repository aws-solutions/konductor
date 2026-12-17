// SPDX-License-Identifier: Apache-2.0
import {
  formatElapsed,
  progressCounts,
  progressText,
  type RunProgress,
} from './core/run-progress';
import './run-progress.css';

function share(count: number, total: number): string {
  return `${total === 0 ? 0 : (count / total) * 100}%`;
}

/**
 * One line on how far a run has got: a status sentence, the counts of the
 * stages that passed, the one at work and the one that stopped the run, a bar
 * of the passed and blocked stages, and the elapsed time. It is not a live
 * region: the run status is announced once, elsewhere on the page, so a
 * screen reader would otherwise hear each change twice. It reads the sentence,
 * the counts and the time when a person moves to them.
 *
 * A run with no count of its stages, which is a run read against a file that
 * is not its own, has no bar either: a share of a total the run never had is
 * a claim about it, and an empty track beside `Run passed.` reads as one too.
 *
 * With `bare` it draws no surface of its own, for a caller such as the Run
 * view's floor bar that has one already.
 */
export function RunProgressStrip({
  progress,
  bare = false,
}: {
  progress: RunProgress;
  /**
   * The strip sits inside a bar that draws its own surface, such as the
   * floor bar of the Run view, so it draws none of its own.
   */
  bare?: boolean;
}) {
  const { stages } = progress;
  return (
    <div
      className={`wf-progress${bare ? ' wf-progress-bare' : ''}`}
      data-testid="run-progress"
    >
      <p className="wf-progress-summary">{progressText(progress)}</p>
      <ul className="wf-progress-counts" role="list">
        {progressCounts(progress).map((count) => (
          <li
            key={count.id}
            className="wf-progress-count"
            data-count={count.id}
            data-testid={`run-count-${count.id}`}
          >
            {count.label}
          </li>
        ))}
      </ul>
      {stages !== undefined && (
        <div className="wf-progress-bar" aria-hidden="true">
          <span
            className="wf-progress-passed"
            data-testid="run-progress-passed"
            style={{ width: share(stages.passed, stages.total) }}
          />
          {progress.blocked && (
            <span
              className="wf-progress-blocked"
              data-testid="run-progress-blocked"
              style={{ width: share(1, stages.total) }}
            />
          )}
        </div>
      )}
      <p className="wf-progress-elapsed">
        Elapsed {formatElapsed(progress.elapsedMs)}
      </p>
    </div>
  );
}
