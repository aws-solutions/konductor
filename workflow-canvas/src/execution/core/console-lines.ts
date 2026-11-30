// SPDX-License-Identifier: Apache-2.0
import type { ConsoleLine, FollowedStage } from './run-follow';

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
 * dropped them, are not "yet". Both consoles of a stage, the tab and the
 * dock, read this one rule, so neither can drift into saying something the
 * other contradicts.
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
 * The most console lines the dock holds for one stage. The run as a whole is
 * capped at `CONSOLE_LINES_PER_RUN`; this bounds what one stage's dock keeps
 * in the page, so a long-running stage cannot grow it without end.
 */
export const DOCK_LINE_LIMIT = 200;

/** The lines of one stage's dock, and whether earlier ones were left out. */
export interface DockLines {
  /** The last lines the dock holds, oldest first. */
  readonly lines: readonly ConsoleLine[];
  /** True when an earlier line of the stage is not in `lines`. */
  readonly dropped: boolean;
}

/**
 * The lines the dock shows for `stage`: its last `limit` lines, oldest
 * first. `dropped` is true when a line of the stage is missing from them,
 * whether this bound cut it, the run-wide cap dropped it, or it arrived after
 * a gap in `n`.
 */
export function dockLines(
  stage: FollowedStage,
  limit: number = DOCK_LINE_LIMIT,
): DockLines {
  const lines = limit <= 0 ? [] : stage.console.slice(-limit);
  return {
    lines,
    dropped: stage.dropped || lines.length < stage.console.length,
  };
}
