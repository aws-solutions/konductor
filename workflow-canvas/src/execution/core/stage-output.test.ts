// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { StageOutput } from '../../api/types';
import {
  keptBlocks,
  keptKindLabel,
  readKeptOutput,
  stageOutputReady,
  type ReadStageOutput,
} from './stage-output';

const RUN_ID = '20261024-0412-a7b3c';

function partsOf(...parts: StageOutput[]) {
  const offsets: number[] = [];
  let next = 0;
  const read: ReadStageOutput = vi.fn((_run, _stage, offset) => {
    offsets.push(offset);
    const part = parts[next++];
    return part
      ? Promise.resolve(part)
      : Promise.reject(new Error('Read past the last part.'));
  });
  return { read, offsets };
}

const signal = () => new AbortController().signal;

describe('keptKindLabel', () => {
  it.each([
    ['final', 'Final message'],
    ['stderr', 'Error output'],
    ['note', 'Note'],
    ['cut', 'Left out'],
  ])('labels %s', (kind, label) => {
    expect(keptKindLabel(kind)).toBe(label);
  });

  it('has no label for a kind a later server adds, or for a name of Object', () => {
    expect(keptKindLabel('tool')).toBeUndefined();
    expect(keptKindLabel('toString')).toBeUndefined();
  });
});

describe('stageOutputReady', () => {
  const stage = (status: 'pending' | 'running' | 'passed' | 'blocked') => ({
    name: 'draft',
    status,
    console: [],
    dropped: false,
  });

  it('is true only once the session of the stage has ended', () => {
    expect(stageOutputReady(stage('passed'))).toBe(true);
    expect(stageOutputReady(stage('blocked'))).toBe(true);
    expect(stageOutputReady(stage('running'))).toBe(false);
    expect(stageOutputReady(stage('pending'))).toBe(false);
  });
});

describe('keptBlocks', () => {
  it('joins the parts of one long text with nothing between them', () => {
    // 2730 three-byte characters are 8190 bytes, a cut moved back to a boundary.
    const full = 'a'.repeat(8192);
    const moved = '\u20ac'.repeat(2730);
    expect(
      keptBlocks([
        { kind: 'final', text: full },
        { kind: 'final', text: moved },
        { kind: 'final', text: 'end.' },
        { kind: 'stderr', text: 'warn' },
        { kind: 'note', text: 'one' },
        { kind: 'final', text: 'again' },
      ]),
    ).toEqual([
      { kind: 'final', text: `${full}${moved}end.` },
      { kind: 'stderr', text: 'warn' },
      { kind: 'note', text: 'one' },
      { kind: 'final', text: 'again' },
    ]);
  });

  it('keeps two notes in a row apart', () => {
    expect(
      keptBlocks([
        { kind: 'note', text: 'stopped' },
        { kind: 'note', text: 'failed' },
      ]),
    ).toEqual([
      { kind: 'note', text: 'stopped' },
      { kind: 'note', text: 'failed' },
    ]);
  });
});

describe('readKeptOutput', () => {
  it('reads from each next offset until the file is read to its size', async () => {
    const { read, offsets } = partsOf(
      {
        size: 90,
        nextOffset: 40,
        records: [{ kind: 'final', text: 'a' }],
        finished: true,
      },
      {
        size: 90,
        nextOffset: 90,
        records: [{ kind: 'stderr', text: 'b' }],
        finished: true,
      },
    );

    const kept = await readKeptOutput(read, RUN_ID, 'draft', signal());

    expect(offsets).toEqual([0, 40]);
    expect(read).toHaveBeenCalledWith(RUN_ID, 'draft', 0, expect.anything());
    expect(kept).toEqual({
      kind: 'kept',
      blocks: [
        { kind: 'final', text: 'a' },
        { kind: 'stderr', text: 'b' },
      ],
    });
  });

  it('stops on a read that moves no further, with what it has', async () => {
    const { read, offsets } = partsOf(
      {
        size: 90,
        nextOffset: 40,
        records: [{ kind: 'final', text: 'a' }],
        finished: false,
      },
      { size: 90, nextOffset: 40, records: [], finished: false },
    );

    const kept = await readKeptOutput(read, RUN_ID, 'draft', signal());

    expect(offsets).toEqual([0, 40]);
    expect(kept).toEqual({
      kind: 'kept',
      blocks: [{ kind: 'final', text: 'a' }],
    });
  });

  it('reads an empty file as none', async () => {
    const { read } = partsOf({
      size: 0,
      nextOffset: 0,
      records: [],
      finished: true,
    });

    expect(await readKeptOutput(read, RUN_ID, 'draft', signal())).toEqual({
      kind: 'none',
    });
  });

  it('rejects as the read does', async () => {
    const read: ReadStageOutput = () =>
      Promise.reject(new Error('The server did not answer.'));

    await expect(
      readKeptOutput(read, RUN_ID, 'draft', signal()),
    ).rejects.toThrow('The server did not answer.');
  });
});
