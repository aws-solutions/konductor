// SPDX-License-Identifier: Apache-2.0
import { shownLines, type ConsoleLine, type FollowedStage } from './run-follow';

// A stage can still print its first line only while the run goes on and the
// stage has not finished.
function canStillPrint(stage: FollowedStage, runFinished: boolean): boolean {
  return (
    !runFinished && (stage.status === 'pending' || stage.status === 'running')
  );
}

/**
 * Why a console of `stage` shows no line. Lines that are gone, because the
 * run ended over a minute ago, the server started again or the run-wide cap
 * dropped them, are not "yet". The card of a stage and the output box of its
 * Agent view read this one rule, so neither can drift into saying something
 * the other contradicts.
 */
export function consoleEmptyText(
  stage: FollowedStage,
  runFinished: boolean,
): string {
  return !stage.dropped && canStillPrint(stage, runFinished)
    ? 'No output yet.'
    : 'No live output is available.';
}

/**
 * The most console lines the Agent view holds for one stage. The run as a
 * whole is capped at `CONSOLE_LINES_PER_RUN`; this bounds what one stage's
 * output box keeps in the page, so a long-running stage cannot grow it
 * without end.
 */
export const PANEL_LINE_LIMIT = 200;

/** The lines of one stage's output box, and whether earlier ones were left out. */
export interface PanelLines {
  /** The last lines the box holds, oldest first. */
  readonly lines: readonly ConsoleLine[];
  /** True when an earlier line of the stage is not in `lines`. */
  readonly dropped: boolean;
}

/**
 * The lines the output box shows for `stage`: its last `limit` lines, oldest
 * first. `dropped` is true when a line of the stage is missing from them,
 * whether this bound cut it, the run-wide cap dropped it, or it arrived after
 * a gap in `n`.
 */
export function panelLines(
  stage: FollowedStage,
  limit: number = PANEL_LINE_LIMIT,
): PanelLines {
  const shown = shownLines(stage);
  const lines = limit <= 0 ? [] : shown.slice(-limit);
  return {
    lines,
    dropped: stage.dropped || lines.length < shown.length,
  };
}
