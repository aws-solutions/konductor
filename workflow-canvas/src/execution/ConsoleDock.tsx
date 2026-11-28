// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import { useEffect, useId, useState } from 'react';
import { CodeLines } from '../code-pane/CodeLines';
import { dockLines, DOCK_LINE_LIMIT } from './core/console-dock';
import type { FollowedStage } from './core/run-follow';
import './console-dock.css';

// A stage can still print its first line only while the run goes on and the
// stage has not finished.
function canStillPrint(stage: FollowedStage, runFinished: boolean): boolean {
  return (
    !runFinished && (stage.status === 'pending' || stage.status === 'running')
  );
}

function emptyText(stage: FollowedStage, runFinished: boolean): string {
  return !stage.dropped && canStillPrint(stage, runFinished)
    ? 'No output yet.'
    : 'No live output is available.';
}

/**
 * The console of the picked stage along the foot of the Run view: its live
 * lines, read-only, with nothing to type into. It takes the stage it is
 * given and fetches nothing, so it and the Console tab of the stage panel
 * read the one run the page follows.
 *
 * The lines are live only: the server drops them a minute after the run ends
 * and the page saves none, which the dock says. It holds at most
 * `DOCK_LINE_LIMIT` lines of the stage and says when an earlier one is not
 * among them. It stays on its last line as lines arrive, until the person
 * scrolls up; a Jump to latest control then comes, which puts it back and
 * starts following again.
 */
export function ConsoleDock({
  stage,
  runFinished,
}: {
  /** The stage as `applyRunEvents` keeps it, with its lines oldest first. */
  stage: FollowedStage;
  /** Whether the run has ended, so no further line can come. */
  runFinished: boolean;
}) {
  const noteId = useId();
  const [following, setFollowing] = useState(true);
  const [jump, setJump] = useState(0);
  const { name } = stage;
  const { lines, dropped } = dockLines(stage);
  // Another stage starts at its own last line, following again.
  useEffect(() => {
    setFollowing(true);
  }, [name]);
  return (
    <section
      className="wf-dock"
      aria-labelledby={noteId}
      data-testid="run-console-dock"
    >
      <div className="wf-dock-head">
        <h3 className="wf-dock-title" id={noteId}>
          Console: {name}
        </h3>
        <p className="wf-dock-note">
          Live only, not saved. At most {DOCK_LINE_LIMIT} lines.
        </p>
        {!following && (
          <Button
            variant="inline-link"
            data-testid="run-console-jump"
            onClick={() => setJump((asked) => asked + 1)}
          >
            Jump to latest
          </Button>
        )}
      </div>
      {lines.length === 0 ? (
        <p className="wf-dock-note">{emptyText(stage, runFinished)}</p>
      ) : (
        <>
          {dropped && (
            <p className="wf-dock-note">Earlier lines are not shown.</p>
          )}
          <CodeLines
            key={name}
            lines={lines}
            label={`Console dock of ${name}`}
            followEnd
            onFollowChange={setFollowing}
            jumpRequest={jump}
          />
        </>
      )}
    </section>
  );
}
