// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { RunSummaryRow } from '../execution/core/run-history';
import { NO_STAGE_SPANS } from '../execution/core/stage-clock';
import { HELLO_TEXT, HELLO_VIEW } from '../test-support/fixtures';
import {
  blocked,
  EventWaits,
  eventsAnswer,
  finished,
  HeldEvents,
  passed,
} from '../test-support/held-events';
import {
  RESUME_REFUSED,
  RESUME_WHILE_GOING,
  type ReadResumedFrom,
  type ResumeRun,
} from './run-resume';
import { RunsView, type LiveRun } from './RunsView';

const HALTED_ID = '20261024-0412-a7b3c';
const NEW_ID = '20261024-0501-k3m9q';
const PASSED_ID = '20261024-0300-p4ss3';

const row = (
  runId: string,
  status: RunSummaryRow['status'],
): RunSummaryRow => ({
  run_id: runId,
  started_at: '2026-10-24T04:12:05Z',
  status,
  goal: 'Add a greeting',
  goal_truncated: false,
});

const RUNS = [row(HALTED_ID, 'halted'), row(PASSED_ID, 'passed')];

const NO_LIVE_RUN: LiveRun = {
  runId: undefined,
  run: undefined,
  progress: undefined,
  ended: false,
  source: { view: HELLO_VIEW, text: HELLO_TEXT },
  ofThisRun: false,
  startedHere: false,
  changed: false,
  joined: false,
  stageSpans: NO_STAGE_SPANS,
  nowMs: 0,
  status: { kind: 'following' },
  canFollowAgain: false,
  followAgain: () => {},
};

const settle = () => act(async () => {});

function drawn({
  resumeRun,
  readResumedFrom,
  runActive = false,
  runs = RUNS,
}: {
  resumeRun?: ResumeRun;
  readResumedFrom?: ReadResumedFrom;
  runActive?: boolean;
  runs?: readonly RunSummaryRow[];
} = {}) {
  const events = new HeldEvents();
  const onResumed = vi.fn();
  const onAnnounce = vi.fn();
  render(
    <RunsView
      runs={runs}
      refreshRuns={() => {}}
      workflow={HELLO_VIEW}
      harness="kiro-cli"
      text={HELLO_TEXT}
      readEvents={events.readEvents}
      readRunHarness={() => Promise.resolve('kiro-cli')}
      scheduler={new EventWaits()}
      now={() => 0}
      live={NO_LIVE_RUN}
      reasonSentence={() => undefined}
      {...(resumeRun === undefined ? {} : { resumeRun })}
      {...(readResumedFrom === undefined ? {} : { readResumedFrom })}
      runActive={runActive}
      onResumed={onResumed}
      onAnnounce={onAnnounce}
    />,
  );
  return { events, onResumed, onAnnounce };
}

async function openHalted(events: HeldEvents, runId = HALTED_ID) {
  fireEvent.click(screen.getByRole('button', { name: `Open run ${runId}` }));
  await settle();
  events.answer(
    eventsAnswer(
      [
        passed(1, 'draft'),
        blocked(2, 'review', 'STOPPED'),
        finished(3, 'halted'),
      ],
      { done: true },
    ),
  );
  await settle();
}

const resumeButton = () => screen.queryByRole('button', { name: 'Resume' });

describe('RunsView, Resume', () => {
  it('offers Resume on an opened halted run, a stopped one included', async () => {
    const { events } = drawn({ resumeRun: vi.fn() });
    await openHalted(events);
    expect(resumeButton()).not.toBeNull();
    expect(resumeButton()!.hasAttribute('disabled')).toBe(false);
  });

  it('offers no Resume on a passed run', async () => {
    const { events } = drawn({ resumeRun: vi.fn() });
    fireEvent.click(
      screen.getByRole('button', { name: `Open run ${PASSED_ID}` }),
    );
    await settle();
    events.answer(
      eventsAnswer(
        [passed(1, 'draft'), passed(2, 'review'), finished(3, 'passed')],
        {
          done: true,
        },
      ),
    );
    await settle();
    expect(resumeButton()).toBeNull();
  });

  it('shows no Resume and no resumed_from line without resumeRun', async () => {
    const { events } = drawn();
    await openHalted(events);
    expect(resumeButton()).toBeNull();
    expect(screen.queryByTestId('runs-resumed-from')).toBeNull();
  });

  it('keeps Resume off with the reason while another run is going', async () => {
    const resumeRun = vi.fn();
    const { events } = drawn({ resumeRun, runActive: true });
    await openHalted(events);
    expect(resumeButton()!.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('runs-resume-off').textContent).toContain(
      RESUME_WHILE_GOING,
    );
  });

  it('asks to resume the opened run, then opens the new run and hands it on', async () => {
    const resumeRun = vi.fn<ResumeRun>(() =>
      Promise.resolve({ runId: NEW_ID, resumedFrom: HALTED_ID }),
    );
    const readResumedFrom = vi.fn<ReadResumedFrom>((runId) =>
      Promise.resolve(runId === NEW_ID ? HALTED_ID : undefined),
    );
    const { events, onResumed, onAnnounce } = drawn({
      resumeRun,
      readResumedFrom,
    });
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    await settle();
    expect(resumeRun).toHaveBeenCalledWith(HALTED_ID, expect.any(AbortSignal));
    expect(onResumed).toHaveBeenCalledWith({
      runId: NEW_ID,
      resumedFrom: HALTED_ID,
    });
    expect(onAnnounce).toHaveBeenCalledWith(
      `Resumed. Following the new run ${NEW_ID}.`,
    );
    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: `Run ${NEW_ID}` }),
    );
    expect(screen.getByTestId('runs-resumed-from').textContent).toContain(
      `Resumed from ${HALTED_ID}`,
    );
  });

  it('opens the run a run resumed from its link', async () => {
    const readResumedFrom = vi.fn<ReadResumedFrom>((runId) =>
      Promise.resolve(runId === NEW_ID ? HALTED_ID : undefined),
    );
    const { events } = drawn({
      resumeRun: vi.fn(),
      readResumedFrom,
      runs: [row(NEW_ID, 'halted'), ...RUNS],
    });
    await openHalted(events, NEW_ID);
    fireEvent.click(screen.getByText(HALTED_ID));
    await settle();
    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: `Run ${HALTED_ID}` }),
    );
    expect(screen.queryByTestId('runs-resumed-from')).toBeNull();
  });

  it.each([
    ['outputs_changed', 'A file that an earlier stage made has changed'],
    ['params_not_kept', 'did not keep the values it was started with'],
    ['workflow_changed', 'The recipe has changed since this run started.'],
  ])(
    'says a %s refusal in plain words, with the fix, and announces it',
    async (reason, words) => {
      const resumeRun = vi.fn<ResumeRun>(() =>
        Promise.reject(
          new ApiError(
            'raw server words',
            409,
            'cannot_resume',
            undefined,
            [],
            undefined,
            undefined,
            reason,
          ),
        ),
      );
      const { events, onAnnounce, onResumed } = drawn({ resumeRun });
      await openHalted(events);
      resumeButton()!.focus();
      fireEvent.click(resumeButton()!);
      await settle();
      const alert = screen.getByTestId('runs-resume-error');
      expect(alert.textContent).toContain(RESUME_REFUSED);
      expect(alert.textContent).toContain(words);
      expect(alert.textContent).not.toContain(reason);
      expect(alert.textContent).not.toContain('raw server words');
      expect(onAnnounce).toHaveBeenLastCalledWith(
        expect.stringContaining(words),
      );
      expect(onResumed).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(resumeButton());
    },
  );
});
