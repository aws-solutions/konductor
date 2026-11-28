// SPDX-License-Identifier: Apache-2.0
import { useId } from 'react';
import { CodeLines } from '../code-pane/CodeLines';
import { consoleEmptyText } from './core/console-lines';
import type { FollowedStage } from './core/run-follow';

/**
 * The console lines of one stage, read-only. The lines are live only: the
 * server drops them a minute after the run ends, and the page saves none,
 * which the pane says.
 */
export function ConsolePane({
  stage,
  runFinished,
}: {
  /** The stage as `applyRunEvents` keeps it, with its lines oldest first. */
  stage: FollowedStage;
  /** Whether the run has ended, so no further line can come. */
  runFinished: boolean;
}) {
  const noteId = useId();
  const { name, console: lines } = stage;
  return (
    <section className="wf-code-pane" aria-label={`Console of ${name}`}>
      <div className="wf-code-pane-head">
        <h3 className="wf-code-pane-title">Console: {name}</h3>
        <p className="wf-code-note" id={noteId}>
          Live only, not saved.
        </p>
      </div>
      {lines.length === 0 ? (
        <p className="wf-code-note">{consoleEmptyText(stage, runFinished)}</p>
      ) : (
        <>
          {stage.dropped && (
            <p className="wf-code-note">Earlier lines are not shown.</p>
          )}
          <CodeLines
            key={name}
            lines={lines}
            label={`Console lines of ${name}`}
            describedBy={noteId}
            followEnd
          />
        </>
      )}
    </section>
  );
}
