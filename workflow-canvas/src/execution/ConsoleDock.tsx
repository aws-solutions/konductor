// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import { useEffect, useId, useRef, useState } from 'react';
import { CodeLines } from '../code-pane/CodeLines';
import {
  consoleEmptyText,
  dockLines,
  DOCK_LINE_LIMIT,
} from './core/console-lines';
import type { FollowedStage } from './core/run-follow';
import './console-dock.css';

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
  runId,
  runFinished,
}: {
  /** The stage as `applyRunEvents` keeps it, with its lines oldest first. */
  stage: FollowedStage;
  /**
   * The run the stage belongs to. Runs of one workflow share stage names, so
   * the dock needs the run to tell one run's first stage from the next one's.
   */
  runId: string | undefined;
  /** Whether the run has ended, so no further line can come. */
  runFinished: boolean;
}) {
  const noteId = useId();
  const [following, setFollowing] = useState(true);
  const [jump, setJump] = useState(0);
  const pane = useRef<HTMLDivElement>(null);
  const { name } = stage;
  const { lines, dropped } = dockLines(stage);
  // Another stage, and another run of the same stage, start at their own last
  // line and follow it. Without the run, a dock scrolled up in one run would
  // offer Jump to latest over the empty console of the next one.
  useEffect(() => {
    setFollowing(true);
  }, [name, runId]);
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
            onClick={() => {
              // The box is following again once it has jumped, which takes
              // this control off the page. The focus goes to the box first,
              // where the lines are, rather than to the document body.
              const box = pane.current?.querySelector('.wf-code-scroll');
              if (box instanceof HTMLElement) box.focus();
              setJump((asked) => asked + 1);
            }}
          >
            Jump to latest
          </Button>
        )}
      </div>
      {lines.length === 0 ? (
        <p className="wf-dock-note">{consoleEmptyText(stage, runFinished)}</p>
      ) : (
        <>
          {dropped && (
            <p className="wf-dock-note">Earlier lines are not shown.</p>
          )}
          {/* The box of lines takes its colours, its edge and its focus ring
              from this scope, which code-pane.css declares them in. */}
          <div className="wf-code-pane" ref={pane}>
            <CodeLines
              key={`${runId ?? ''}:${name}`}
              lines={lines}
              label={`Console dock of ${name}`}
              followEnd
              onFollowChange={setFollowing}
              jumpRequest={jump}
            />
          </div>
        </>
      )}
    </section>
  );
}
