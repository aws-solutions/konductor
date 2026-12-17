// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { ValidatePort } from '../designer-view/yaml-draft';
import { checkAnswerOf, HELLO_VIEW } from '../test-support/fixtures';
import { readRunCopy, type ReadRunWorkflow } from './run-copy';

const RUN_ID = '20261024-0412-a7b3c';
const RUN_TEXT = 'format: konductor/1\nname: hello\n';

const CHECKED = checkAnswerOf(HELLO_VIEW);

describe('readRunCopy', () => {
  it('checks the text of the run and draws the view of that check', async () => {
    const read: ReadRunWorkflow = vi.fn(() =>
      Promise.resolve({ text: RUN_TEXT, changed: true }),
    );
    const validate: ValidatePort = vi.fn(() => Promise.resolve(CHECKED));
    const signal = new AbortController().signal;

    const copy = await readRunCopy(read, validate, RUN_ID, signal);

    expect(read).toHaveBeenCalledWith(RUN_ID, signal);
    expect(validate).toHaveBeenCalledWith({ text: RUN_TEXT }, signal);
    expect(copy?.source.text).toBe(RUN_TEXT);
    expect(copy?.source.view.stages.map((stage) => stage.name)).toEqual([
      'draft',
      'review',
    ]);
    expect(copy?.changed).toBe(true);
  });

  it('gives nothing for a copy the server now rejects', async () => {
    const read: ReadRunWorkflow = () =>
      Promise.resolve({ text: RUN_TEXT, changed: false });
    const validate: ValidatePort = () => Promise.resolve(checkAnswerOf(null));

    expect(
      await readRunCopy(read, validate, RUN_ID, new AbortController().signal),
    ).toBeUndefined();
  });

  it('checks nothing when the read fails', async () => {
    const read: ReadRunWorkflow = () => Promise.reject(new Error('Not kept.'));
    const validate: ValidatePort = vi.fn(() => Promise.resolve(CHECKED));

    await expect(
      readRunCopy(read, validate, RUN_ID, new AbortController().signal),
    ).rejects.toThrow('Not kept.');
    expect(validate).not.toHaveBeenCalled();
  });
});
