// SPDX-License-Identifier: Apache-2.0

/**
 * The most earlier points kept for undo. A file may have up to 262,144 bytes,
 * so the history holds at most about 13 million characters.
 */
export const EDIT_HISTORY_LIMIT = 50;

/**
 * One step of the history. A point holds the text of the whole recipe and
 * whatever else the caller needs to put that recipe back, so a step restores
 * the recipe rather than the text alone.
 */
export interface HistoryPoint {
  readonly text: string;
}

/**
 * The point the recipe is at now, with the points to undo to and to redo. No
 * function here changes a history: one that changes it returns a new one,
 * and one with nothing to do returns the history it was given.
 */
export interface EditHistory<P extends HistoryPoint> {
  /** The earlier points, oldest first. */
  readonly past: readonly P[];
  readonly current: P;
  /** The points that undo left, the next one to redo first. */
  readonly future: readonly P[];
}

/** A history at `point` with nothing to undo or redo. */
export function startHistory<P extends HistoryPoint>(point: P): EditHistory<P> {
  return { past: [], current: point, future: [] };
}

/**
 * The history after an edit that landed on `point`. The edit clears the redo
 * list, and past `EDIT_HISTORY_LIMIT` earlier points the oldest goes. A point
 * whose text equals the current one is no edit, and the same history comes
 * back.
 */
export function recordEdit<P extends HistoryPoint>(
  history: EditHistory<P>,
  point: P,
): EditHistory<P> {
  if (point.text === history.current.text) return history;
  return {
    past: [...history.past, history.current].slice(-EDIT_HISTORY_LIMIT),
    current: point,
    future: [],
  };
}

/** Whether there is an earlier point to go back to. */
export function canUndo<P extends HistoryPoint>(
  history: EditHistory<P>,
): boolean {
  return history.past.length > 0;
}

/** Whether there is a point that undo left. */
export function canRedo<P extends HistoryPoint>(
  history: EditHistory<P>,
): boolean {
  return history.future.length > 0;
}

/** The history one point back, or the same history when there is none. */
export function undo<P extends HistoryPoint>(
  history: EditHistory<P>,
): EditHistory<P> {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    current: previous,
    future: [history.current, ...history.future],
  };
}

/** The history one point forward, or the same history when there is none. */
export function redo<P extends HistoryPoint>(
  history: EditHistory<P>,
): EditHistory<P> {
  const [next, ...rest] = history.future;
  if (next === undefined) return history;
  return {
    past: [...history.past, history.current],
    current: next,
    future: rest,
  };
}
