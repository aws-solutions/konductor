// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EDIT_HISTORY_LIMIT } from './edit-history';
import { useEditHistory } from './use-edit-history';

// A step of a history: the text, and a payload that stands in for whatever
// the caller puts back with it.
const point = (text: string) => ({ text, recipe: `recipe of ${text}` });

type Point = ReturnType<typeof point>;

const same = (one: Point, other: Point) => one.text === other.text;

function renderHistory(text = 'v0') {
  return renderHook(() => useEditHistory(point(text), same));
}

describe('useEditHistory', () => {
  it('starts with the text and nothing to undo or redo', () => {
    const { result } = renderHistory();

    expect(result.current.point.text).toBe('v0');
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
  });

  it('records edits, and undoes and redoes them in order', () => {
    const { result } = renderHistory();
    act(() => result.current.record(point('v1')));
    act(() => result.current.record(point('v2')));

    expect(result.current.point.text).toBe('v2');
    act(() => result.current.undo());
    expect(result.current.point.text).toBe('v1');
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.undo());
    expect(result.current.point.text).toBe('v0');
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.redo());
    expect(result.current.point.text).toBe('v1');
  });

  it('offers the whole step to go back to and to come back to', () => {
    const { result } = renderHistory();
    act(() => result.current.record(point('v1')));
    act(() => result.current.record(point('v2')));

    expect(result.current.undoPoint).toEqual(point('v1'));
    act(() => result.current.undo());
    expect(result.current.point).toEqual(point('v1'));
    expect(result.current.redoPoint).toEqual(point('v2'));
  });

  it('applies two calls in one batch in order', () => {
    const { result } = renderHistory();
    act(() => {
      result.current.record(point('v1'));
      result.current.record(point('v2'));
      result.current.undo();
    });

    expect(result.current.point.text).toBe('v1');
    expect(result.current.canRedo).toBe(true);
  });

  it('clears redo on a new edit, and skips an edit equal to the text', () => {
    const { result } = renderHistory();
    act(() => result.current.record(point('v1')));
    act(() => result.current.undo());
    act(() => result.current.record(point('v0')));

    expect(result.current.canRedo).toBe(true);
    act(() => result.current.record(point('v0b')));
    expect(result.current.canRedo).toBe(false);
  });

  it('does nothing for an undo or a redo with nothing to do', () => {
    const { result } = renderHistory();
    act(() => result.current.undo());
    act(() => result.current.redo());

    expect(result.current.point.text).toBe('v0');
  });

  it('keeps the texts within the history limit', () => {
    const { result } = renderHistory();
    act(() => {
      for (let i = 1; i <= EDIT_HISTORY_LIMIT + 3; i += 1) {
        result.current.record(point(`v${i}`));
      }
    });
    act(() => {
      for (let i = 0; i < EDIT_HISTORY_LIMIT + 3; i += 1) result.current.undo();
    });

    expect(result.current.point.text).toBe('v3');
    expect(result.current.canUndo).toBe(false);
  });

  it('starts over on reset', () => {
    const { result } = renderHistory();
    act(() => result.current.record(point('v1')));
    act(() => result.current.reset(point('other file')));

    expect(result.current.point.text).toBe('other file');
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
  });

  it('keeps its functions the same from one render to the next', () => {
    const { result } = renderHistory();
    const first = result.current;
    act(() => result.current.record(point('v1')));

    expect(result.current.record).toBe(first.record);
    expect(result.current.undo).toBe(first.undo);
    expect(result.current.redo).toBe(first.redo);
    expect(result.current.reset).toBe(first.reset);
  });
});
