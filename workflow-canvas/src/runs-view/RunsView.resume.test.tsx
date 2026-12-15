// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import { RunStartUnsure } from '../execution/core/ports';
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
  RESUME_ASKING,
  RESUME_REFUSED,
  RESUME_STARTED_ELSEWHERE,
  RESUME_UNSURE,
  RESUME_UNSURE_OFF,
  RESUME_WHILE_GOING,
  resumedForEarlierRecipe,
  notFollowedSentence,
  refusalAnnouncement,
  resumeRefusalOf,
  resumedSentence,
  type Resumed,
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
  resumes,
  runActive = false,
  runs = RUNS,
  follows = true,
}: {
  resumeRun?: ResumeRun;
  resumes?: Readonly<Record<string, string>>;
  runActive?: boolean;
  runs?: readonly RunSummaryRow[];
  /** What the page answers when it is handed the new run. */
  follows?: boolean;
} = {}) {
  const events = new HeldEvents();
  const onResumed = vi.fn(() => follows);
  const onAnnounce = vi.fn();
  const refreshRuns = vi.fn();
  const view = render(
    <RunsView
      runs={runs}
      refreshRuns={refreshRuns}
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
      {...(resumes === undefined ? {} : { resumes })}
      runActive={runActive}
      onResumed={onResumed}
      onAnnounce={onAnnounce}
    />,
  );
  return { events, onResumed, onAnnounce, refreshRuns, view };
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
    expect(resumeButton()!.getAttribute('aria-disabled')).not.toBe('true');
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
    expect(resumeButton()!.getAttribute('aria-disabled')).toBe('true');
    // Off with a reason, so it stays in the Tab order.
    expect(resumeButton()!.hasAttribute('disabled')).toBe(false);
    expect(screen.getByTestId('runs-resume-off').textContent).toContain(
      RESUME_WHILE_GOING,
    );
    // Said once to a screen reader: as the button's description.
    const describedBy = resumeButton()!.getAttribute('aria-describedby');
    expect(document.getElementById(describedBy!)?.textContent).toContain(
      RESUME_WHILE_GOING,
    );
    expect(
      screen.getByTestId('runs-resume-off').getAttribute('aria-hidden'),
    ).toBe('true');
  });

  it('asks to resume the opened run, then opens the new run and hands it on', async () => {
    const resumeRun = vi.fn<ResumeRun>(() =>
      Promise.resolve({ runId: NEW_ID, resumedFrom: HALTED_ID }),
    );
    const { events, onResumed, onAnnounce } = drawn({
      resumeRun,
      resumes: { [NEW_ID]: HALTED_ID },
    });
    await openHalted(events);
    resumeButton()!.focus();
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
    const { events } = drawn({
      resumeRun: vi.fn(),
      resumes: { [NEW_ID]: HALTED_ID },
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

  it('still hands on a run whose answer comes after All runs, and stays on the list', async () => {
    let answer: (r: { runId: string; resumedFrom: string }) => void = () => {};
    const resumeRun = vi.fn<ResumeRun>(
      () =>
        new Promise((ok) => {
          answer = ok;
        }),
    );
    const { events, onResumed, onAnnounce } = drawn({ resumeRun });
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    await act(async () => answer({ runId: NEW_ID, resumedFrom: HALTED_ID }));
    expect(onResumed).toHaveBeenCalledWith({
      runId: NEW_ID,
      resumedFrom: HALTED_ID,
    });
    expect(onAnnounce).toHaveBeenLastCalledWith(
      resumedSentence({ runId: NEW_ID, resumedFrom: HALTED_ID }),
    );
    expect(screen.queryByRole('region', { name: `Run ${NEW_ID}` })).toBeNull();
  });

  it('still hands on a run whose answer comes after the place is left', async () => {
    let answer: (r: { runId: string; resumedFrom: string }) => void = () => {};
    const resumeRun = vi.fn<ResumeRun>(
      () =>
        new Promise((ok) => {
          answer = ok;
        }),
    );
    const { events, onResumed, view } = drawn({ resumeRun });
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    view.unmount();
    await act(async () => answer({ runId: NEW_ID, resumedFrom: HALTED_ID }));
    expect(onResumed).toHaveBeenCalledWith({
      runId: NEW_ID,
      resumedFrom: HALTED_ID,
    });
  });

  it('reads the list again after a refusal, so All runs can show a run it hid', async () => {
    let refuse: (error: unknown) => void = () => {};
    const resumeRun = vi.fn<ResumeRun>(
      () =>
        new Promise((_ok, no) => {
          refuse = no;
        }),
    );
    const { events, refreshRuns } = drawn({ resumeRun });
    await openHalted(events);
    const before = refreshRuns.mock.calls.length;
    fireEvent.click(resumeButton()!);
    await settle();
    expect(refreshRuns.mock.calls.length).toBe(before);
    await act(async () => refuse(new ApiError('No answer.', 0)));
    expect(refreshRuns.mock.calls.length).toBe(before + 1);
    expect(screen.getByTestId('runs-resume-error').textContent).toContain(
      'Go back to All runs',
    );
    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    await settle();
    expect(refreshRuns.mock.calls.length).toBeGreaterThan(before);
  });

  it('says that it is asking while the resume is in flight', async () => {
    const resumeRun = vi.fn<ResumeRun>(() => new Promise(() => {}));
    const { events, onAnnounce } = drawn({ resumeRun });
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    await settle();
    expect(onAnnounce).toHaveBeenLastCalledWith(RESUME_ASKING);
  });

  it('keeps a second ask of the run when the first answers late', async () => {
    const settles: ((resumed: Resumed) => void)[] = [];
    const resumeRun = vi.fn<ResumeRun>(
      () =>
        new Promise((ok) => {
          settles.push(ok);
        }),
    );
    const { events } = drawn({ resumeRun });
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    expect(resumeRun).toHaveBeenCalledTimes(2);
    await act(async () =>
      settles[0]?.({ runId: NEW_ID, resumedFrom: HALTED_ID }),
    );
    fireEvent.click(resumeButton()!);
    expect(resumeRun).toHaveBeenCalledTimes(2);
  });

  it('keeps a second ask of the run when the first is refused late', async () => {
    const refusals: ((error: unknown) => void)[] = [];
    const resumeRun = vi.fn<ResumeRun>(
      () =>
        new Promise((_ok, no) => {
          refusals.push(no);
        }),
    );
    const { events } = drawn({ resumeRun });
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    await act(async () => refusals[0]?.(new ApiError('No answer.', 0)));
    expect(screen.queryByTestId('runs-resume-error')).toBeNull();
    fireEvent.click(resumeButton()!);
    expect(resumeRun).toHaveBeenCalledTimes(2);
  });

  it('says a refusal that comes after All runs, and reads the list again', async () => {
    let refuse: (error: unknown) => void = () => {};
    const resumeRun = vi.fn<ResumeRun>(
      () =>
        new Promise((_ok, no) => {
          refuse = no;
        }),
    );
    const { events, onAnnounce, refreshRuns } = drawn({ resumeRun });
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    await settle();
    const before = refreshRuns.mock.calls.length;
    const error = new ApiError('No answer.', 0);
    await act(async () => refuse(error));
    expect(onAnnounce).toHaveBeenLastCalledWith(
      `Run ${HALTED_ID}: ${refusalAnnouncement(resumeRefusalOf(error))}`,
    );
    expect(refreshRuns.mock.calls.length).toBe(before + 1);
    expect(screen.queryByTestId('runs-resume-error')).toBeNull();
  });

  it('says the page does not follow a run it was handed during a start of its own', async () => {
    const resumed = { runId: NEW_ID, resumedFrom: HALTED_ID };
    const resumeRun = vi.fn<ResumeRun>(() => Promise.resolve(resumed));
    const { events, onAnnounce, refreshRuns } = drawn({
      resumeRun,
      follows: false,
    });
    await openHalted(events);
    const before = refreshRuns.mock.calls.length;
    fireEvent.click(resumeButton()!);
    await settle();
    expect(onAnnounce).toHaveBeenLastCalledWith(notFollowedSentence(resumed));
    expect(onAnnounce).not.toHaveBeenCalledWith(resumedSentence(resumed));
    expect(refreshRuns.mock.calls.length).toBe(before + 1);
    expect(screen.queryByRole('region', { name: `Run ${NEW_ID}` })).toBeNull();
  });

  it('heads the alert of a run started for the earlier recipe with its own header', async () => {
    const resumeRun = vi.fn<ResumeRun>(() =>
      Promise.reject(resumedForEarlierRecipe(NEW_ID)),
    );
    const { events } = drawn({ resumeRun });
    await openHalted(events);
    fireEvent.click(resumeButton()!);
    await settle();
    const alert = screen.getByTestId('runs-resume-error');
    expect(alert.textContent).toContain(RESUME_STARTED_ELSEWHERE);
    expect(alert.textContent).not.toContain(RESUME_REFUSED);
    expect(alert.textContent).toContain(NEW_ID);
  });

  it('keeps Resume off after a resume whose outcome is not known, until the run is opened again', async () => {
    const resumeRun = vi.fn<ResumeRun>(() =>
      Promise.reject(new RunStartUnsure('The run may have started.')),
    );
    const { events, refreshRuns } = drawn({ resumeRun });
    await openHalted(events);
    const before = refreshRuns.mock.calls.length;
    fireEvent.click(resumeButton()!);
    await settle();
    expect(screen.getByTestId('runs-resume-error').textContent).toContain(
      RESUME_UNSURE,
    );
    expect(resumeButton()!.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('runs-resume-off').textContent).toBe(
      RESUME_UNSURE_OFF,
    );
    expect(refreshRuns.mock.calls.length).toBe(before + 1);
    fireEvent.click(resumeButton()!);
    expect(resumeRun).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    await openHalted(events);
    expect(resumeButton()!.getAttribute('aria-disabled')).not.toBe('true');
  });
});
