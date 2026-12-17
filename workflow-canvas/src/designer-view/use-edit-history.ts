// SPDX-License-Identifier: Apache-2.0
import { useCallback, useState } from 'react';
import {
  canRedo,
  canUndo,
  recordEdit,
  redo,
  startHistory,
  undo,
  type SamePoint,
} from './edit-history';

export { undoShortcut, type ShortcutKey } from './undo-shortcut';

/** The edit history of one recipe, as `useEditHistory` gives it. */
export interface EditHistoryControls<P> {
  /** The point the recipe is at now. */
  readonly point: P;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** The point one step back, or `undefined` when there is none. */
  readonly undoPoint: P | undefined;
  /** The point one step forward, or `undefined` when there is none. */
  readonly redoPoint: P | undefined;
  /** Records an edit that landed on `point`. The step it is at already is none. */
  record(point: P): void;
  undo(): void;
  redo(): void;
  /** Starts over at `point` with nothing to undo or redo, as for another file. */
  reset(point: P): void;
}

/**
 * Undo and redo over the points of a recipe, with the history of
 * `edit-history.ts`. A point carries what the caller needs to put the whole
 * recipe back, so a step moves the drawing, the keys of a stage and the text
 * together. `same` says which points are the same step, so recording the step
 * the recipe is at again leaves the redo list alone. A key handler can map a
 * press with `undoShortcut`, and call `preventDefault` only when it acts on
 * the answer, so every other key stays the browser's.
 */
export function useEditHistory<P>(
  initial: P,
  same: SamePoint<P>,
): EditHistoryControls<P> {
  const [history, setHistory] = useState(() => startHistory(initial));
  const record = useCallback(
    (point: P) => setHistory((current) => recordEdit(current, point, same)),
    [same],
  );
  const back = useCallback(() => setHistory(undo), []);
  const forward = useCallback(() => setHistory(redo), []);
  const reset = useCallback((point: P) => setHistory(startHistory(point)), []);
  return {
    point: history.current,
    canUndo: canUndo(history),
    canRedo: canRedo(history),
    undoPoint: history.past.at(-1),
    redoPoint: history.future[0],
    record,
    undo: back,
    redo: forward,
    reset,
  };
}
