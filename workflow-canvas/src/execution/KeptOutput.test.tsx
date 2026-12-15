// SPDX-License-Identifier: Apache-2.0
import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { StageOutput } from '../api/types';
import { HELLO_TEXT, HELLO_VIEW } from '../test-support/fixtures';
import { StagePanel } from './StagePanel';
import type { FollowedStage } from './core/run-follow';
import type { ReadStageOutput } from './core/stage-output';

const RUN_ID = '20261024-0412-a7b3c';

const KEPT: StageOutput = {
  size: 120,
  nextOffset: 120,
  records: [
    { kind: 'final', text: 'Wrote DRAFT.md.' },
    { kind: 'stderr', text: 'warning: slow disk' },
    { kind: 'note', text: 'The harness gave no reason.' },
    { kind: 'tool', text: 'ls -la' },
  ],
  finished: true,
};

function stageOf(change: Partial<FollowedStage> = {}): FollowedStage {
  return {
    name: 'draft',
    status: 'passed',
    console: [{ n: 1, text: 'Reading the goal' }],
    dropped: false,
    endedAt: 5_000,
    ...change,
  };
}

function panelOf(
  stage: FollowedStage,
  read: ReadStageOutput | undefined,
  runId = RUN_ID,
) {
  return (
    <StagePanel
      stage={stage}
      workflow={HELLO_VIEW}
      harness="kiro-cli"
      text={HELLO_TEXT}
      runId={runId}
      runFinished={false}
      readStageOutput={read}
      checks={[]}
      reasonSentence={() => undefined}
      spans={{}}
      nowMs={9_000}
      rows={[]}
      onPick={() => undefined}
      tab="agent"
      onTab={() => undefined}
    />
  );
}

const readerOf = (answer: StageOutput = KEPT) =>
  vi.fn<ReadStageOutput>(() => Promise.resolve(answer));

const kept = () => screen.findByTestId('run-kept-output');

describe('the output a stage kept, in the Agent tab', () => {
  it('reads it once the stage has ended and shows each record under its label', async () => {
    const read = readerOf();
    render(panelOf(stageOf(), read));

    const region = await screen.findByRole('region', {
      name: 'Kept output of draft',
    });
    expect(region.getAttribute('tabindex')).toBe('0');
    const box = within(region);
    expect(read).toHaveBeenCalledWith(RUN_ID, 'draft', 0, expect.anything());
    const blocks = screen
      .getAllByTestId('run-kept-block')
      .map((block) => block.textContent);
    expect(blocks).toEqual([
      'Final messageWrote DRAFT.md.',
      'Error outputwarning: slow disk',
      'NoteThe harness gave no reason.',
      'ls -la',
    ]);
    expect(box.getByText('Wrote DRAFT.md.').tagName).toBe('PRE');
  });

  it('shows markup in a kept text as text', async () => {
    const markup = '<img src=x onerror="alert(1)">';
    render(
      panelOf(
        stageOf(),
        readerOf({ ...KEPT, records: [{ kind: 'final', text: markup }] }),
      ),
    );

    const region = await screen.findByRole('region', {
      name: 'Kept output of draft',
    });
    expect(within(region).getByText(markup).tagName).toBe('PRE');
    expect(region.querySelector('img')).toBeNull();
  });

  it('keeps the live lines beside it', async () => {
    render(panelOf(stageOf(), readerOf()));

    await kept();
    expect(
      screen.getByRole('region', { name: 'Harness output of draft' }),
    ).toBeTruthy();
  });

  it('reads nothing while the stage is still at work', () => {
    const read = readerOf();
    render(panelOf(stageOf({ status: 'running', endedAt: undefined }), read));

    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByTestId('run-kept-output')).toBeNull();
  });

  it('shows the Agent tab as before on a server that does not serve it', () => {
    render(panelOf(stageOf(), undefined));

    expect(screen.queryByTestId('run-kept-output')).toBeNull();
  });

  it('says quietly that a stage kept no output, with no alert', async () => {
    const read = vi.fn<ReadStageOutput>(() =>
      Promise.reject(new ApiError('No output.', 404, 'no_output')),
    );
    render(panelOf(stageOf(), read));

    await waitFor(() =>
      expect(screen.getByTestId('run-kept-note').textContent).toBe(
        'This stage kept no output.',
      ),
    );
    const section = await kept();
    expect(within(section).queryByRole('alert')).toBeNull();
    expect(section.querySelector('[aria-live]')).toBeNull();
  });

  it('says why it could not be read', async () => {
    const read = vi.fn<ReadStageOutput>(() =>
      Promise.reject(new ApiError('The server did not answer.', 0)),
    );
    render(panelOf(stageOf(), read));

    await waitFor(() =>
      expect(screen.getByTestId('run-kept-note').textContent).toBe(
        'The output this stage kept could not be read. The server did not answer.',
      ),
    );
  });

  it('reads it again when a stage_state event moves the stage on', async () => {
    const read = readerOf();
    const { rerender } = render(
      panelOf(stageOf({ status: 'running', endedAt: undefined }), read),
    );
    expect(read).not.toHaveBeenCalled();

    rerender(panelOf(stageOf({ status: 'blocked', endedAt: 6_000 }), read));
    await kept();
    expect(read).toHaveBeenCalledTimes(1);

    rerender(panelOf(stageOf({ status: 'passed', endedAt: 7_000 }), read));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it('does not read it again for a console line alone', async () => {
    const read = readerOf();
    const { rerender } = render(panelOf(stageOf(), read));
    await kept();

    rerender(
      panelOf(
        stageOf({
          console: [
            { n: 1, text: 'Reading the goal' },
            { n: 2, text: 'More' },
          ],
        }),
        read,
      ),
    );
    await kept();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads the stage of another run afresh', async () => {
    const read = readerOf();
    const { rerender } = render(panelOf(stageOf(), read));
    await kept();

    rerender(panelOf(stageOf(), read, '20261024-0413-b8c4d'));
    await waitFor(() =>
      expect(read).toHaveBeenLastCalledWith(
        '20261024-0413-b8c4d',
        'draft',
        0,
        expect.anything(),
      ),
    );
  });
});
