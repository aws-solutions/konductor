// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CodeLines } from '../code-pane/CodeLines';
import {
  consoleEmptyText,
  panelLines,
  PANEL_LINE_LIMIT,
} from './core/console-lines';
import type { FollowedStage } from './core/run-follow';
import './harness-output.css';

/**
 * The output the harness of one stage streams, inside the Agent view of that
 * stage. It takes the stage it is given and fetches nothing: the page follows
 * one run, and these lines are the `console` events of it, so there is one
 * source for the lines on the card and the lines here.
 *
 * The lines are live only: the server drops them a minute after the run ends
 * and the page saves none, which it says. A server that reports no output at
 * all has `reason` instead, said once in place of both notes, so the box says
 * why it is empty rather than offering lines that cannot come. It holds at most
 * `PANEL_LINE_LIMIT` lines of the stage and says when an earlier one is not
 * among them. It stays on its last line as lines arrive, until the person
 * scrolls up; a Jump to latest control then comes, which puts it back and
 * starts following again.
 */
export function HarnessOutput({
  stage,
  runId,
  runFinished,
  reason,
}: {
  /** The stage as `applyRunEvents` keeps it, with its lines oldest first. */
  stage: FollowedStage;
  /**
   * The run the stage belongs to. Runs of one workflow share stage names, so
   * the box needs the run to tell one run's first stage from the next one's.
   */
  runId: string | undefined;
  /** Whether the run has ended, so no further line can come. */
  runFinished: boolean;
  /** Why no output is reported at all, on a server that reports none. */
  reason?: string | undefined;
}) {
  const noteId = useId();
  const [following, setFollowing] = useState(true);
  const [jump, setJump] = useState(0);
  const pane = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const jumpControl = useRef<HTMLButtonElement>(null);
  // Whether the keyboard was in the box of lines. A box taken off the page
  // fires no blur, so this can outlast it; it is acted on only while the
  // keyboard is on the body, where that removal leaves it.
  const boxHeld = useRef(false);
  const { name } = stage;
  const { lines, dropped } = panelLines(stage);
  const scope = `${runId ?? ''}:${name}`;
  // Following again takes Jump to latest off the page, by a jump or by the
  // box landing at its end on its own, so a keyboard on it goes to the lines
  // first rather than to the document body.
  const followChanged = useCallback((next: boolean) => {
    if (next && document.activeElement === jumpControl.current) {
      const box = pane.current?.querySelector('.wf-code-scroll');
      if (box instanceof HTMLElement) box.focus();
    }
    setFollowing(next);
  }, []);
  // Another stage, and another run of the same stage, start at their own last
  // line and follow it. Without the run, a box scrolled up in one run would
  // offer Jump to latest over the empty output of the next one. Following
  // takes that control off the page, and a stage that has printed nothing has
  // no box, so a keyboard on either goes to the new lines, or to the title.
  useEffect(() => {
    const held = document.activeElement;
    const onJump = held !== null && held === jumpControl.current;
    const lostBox =
      boxHeld.current && (held === null || held === document.body);
    if (onJump || lostBox) {
      const box = pane.current?.querySelector('.wf-code-scroll');
      (box instanceof HTMLElement ? box : title.current)?.focus();
    }
    boxHeld.current = pane.current?.contains(document.activeElement) ?? false;
    setFollowing(true);
  }, [scope]);
  return (
    <section className="wf-harness" data-testid="run-harness-output">
      <div className="wf-harness-head">
        <h3 className="wf-harness-title" ref={title} tabIndex={-1}>
          Harness output
        </h3>
        <p className="wf-harness-note" id={noteId}>
          {reason ?? `Live only, not saved. At most ${PANEL_LINE_LIMIT} lines.`}
        </p>
        {!following && (
          <Button
            variant="inline-link"
            data-testid="run-output-jump"
            nativeButtonAttributes={{ ref: jumpControl }}
            onClick={() => setJump((asked) => asked + 1)}
          >
            Jump to latest
          </Button>
        )}
      </div>
      {lines.length === 0 ? (
        reason === undefined && (
          <p className="wf-harness-note">
            {consoleEmptyText(stage, runFinished)}
          </p>
        )
      ) : (
        <>
          {dropped && (
            <p className="wf-harness-note">Earlier lines are not shown.</p>
          )}
          {/* The box of lines takes its colours, its edge and its focus ring
              from this scope, which code-pane.css declares them in. */}
          <div
            className="wf-code-pane"
            ref={pane}
            onFocus={() => {
              boxHeld.current = true;
            }}
            onBlur={() => {
              boxHeld.current = false;
            }}
          >
            <CodeLines
              resetOn={scope}
              lines={lines}
              label={`Harness output of ${name}`}
              describedBy={noteId}
              followEnd
              onFollowChange={followChanged}
              jumpRequest={jump}
            />
          </div>
        </>
      )}
    </section>
  );
}
