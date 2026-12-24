// SPDX-License-Identifier: Apache-2.0
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError } from '../api/api';
import {
  POLL_REQUEST_LIMIT_MS,
  type RunStateReply,
} from '../run-client/poll-run';
import { GateForm } from './GateForm';
import { NOTHING_HELD, type GateHeld } from './core/gate-form';
import {
  GATE_MAYBE_SENT,
  GATE_NOT_OPEN,
  GATE_READ_FAILED,
  GATE_SENT,
  GATE_UNVERIFIED,
} from './core/gate-form';
import type { FollowedStage, GateFields } from './core/run-follow';
import { GATE_READ_MS, type GatePorts } from './use-gate-answer';

const RUN_ID = '20261024-0412-a7b3c';
const ENDS = Date.parse('2026-10-24T05:12:05Z');
const AT = ENDS - (59 * 60 + 12) * 1000;

const REVIEW: GateFields = {
  kind: 'human_review',
  waiting: true,
  waitEndsAt: ENDS,
  answerOpen: true,
  instruction: 'Look at the draft.',
  outcome: 'The draft is read.',
  notePath: 'NOTE.md',
};

const INPUT: GateFields = {
  kind: 'human_input',
  waiting: true,
  waitEndsAt: ENDS,
  answerOpen: true,
  instruction: 'Say what is in scope.',
  questions: [
    { name: 'area', path: 'AREA.md' },
    { name: 'limit', path: 'LIMIT.md' },
  ],
};

function stageOf(gate: GateFields | undefined = REVIEW): FollowedStage {
  return {
    name: 'approve',
    status: 'running',
    console: [],
    dropped: false,
    ...(gate ?? {}),
  } as FollowedStage;
}

function portsOf({
  answer = vi.fn<GatePorts['answer']>(() => Promise.resolve()),
  read = vi.fn<GatePorts['readRunState']>(() =>
    Promise.resolve({ ok: false } as unknown as RunStateReply),
  ),
}: {
  answer?: Mock<GatePorts['answer']>;
  read?: GatePorts['readRunState'];
} = {}) {
  const waits: (() => void)[] = [];
  const ports: GatePorts = {
    answer,
    readRunState: read,
    scheduler: {
      // Only the wait between two reads is held for the test; the limit of a read ends when the read does.
      wait: (ms, signal) =>
        new Promise<void>((resolve) => {
          if (ms === GATE_READ_MS) waits.push(resolve);
          signal.addEventListener('abort', () => resolve());
        }),
    },
  };
  return { ports, answer, read, waits };
}

/** The form with the memory the run floor lends it. */
function Held({
  ports,
  stage,
  nowMs = AT,
  onLeave = () => undefined,
}: {
  ports: GatePorts;
  stage: FollowedStage;
  nowMs?: number;
  onLeave?: () => void;
}) {
  const [held, setHeld] = useState<Readonly<Record<string, GateHeld>>>({});
  return (
    <GateForm
      ports={{
        ...ports,
        onLeave,
        held,
        hold: (key, patch) =>
          setHeld((held) => ({
            ...held,
            [key]: { ...(held[key] ?? NOTHING_HELD), ...patch },
          })),
      }}
      runId={RUN_ID}
      stage={stage}
      nowMs={nowMs}
    />
  );
}

/** The form over a floor that outlives it, with a button that takes the form away and brings it back. */
function Remountable({
  ports,
  stage,
}: {
  ports: GatePorts;
  stage: FollowedStage;
}) {
  const [held, setHeld] = useState<Readonly<Record<string, GateHeld>>>({});
  const [shown, setShown] = useState(true);
  return (
    <>
      <button data-testid="toggle" onClick={() => setShown((on) => !on)} />
      {shown && (
        <GateForm
          ports={{
            ...ports,
            onLeave: () => undefined,
            held,
            hold: (key, patch) =>
              setHeld((before) => ({
                ...before,
                [key]: { ...(before[key] ?? NOTHING_HELD), ...patch },
              })),
          }}
          runId={RUN_ID}
          stage={stage}
          nowMs={AT}
        />
      )}
    </>
  );
}

function drawn(
  stage: FollowedStage,
  ports: GatePorts,
  nowMs = AT,
  onLeave?: () => void,
) {
  return render(
    <Held ports={ports} stage={stage} nowMs={nowMs} onLeave={onLeave} />,
  );
}

const typed = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('GateForm, a review', () => {
  it('shows the outcome without the characters typed text refuses, the instruction and the time left', () => {
    const { ports } = portsOf();
    drawn(
      stageOf({ ...REVIEW, outcome: 'Read\u0007 it\u202e\u200d here.' }),
      ports,
    );

    expect(screen.getByTestId('run-gate-outcome').textContent).toBe(
      'Read it\u200d here.',
    );
    expect(screen.getByTestId('run-gate-instruction').textContent).toBe(
      'Look at the draft.',
    );
    expect(screen.getByTestId('run-gate-time').textContent).toBe(
      'Time left 59:12',
    );
  });

  it('approves, and sends the note when the stage declares a note path', async () => {
    const { ports, answer } = portsOf();
    drawn(stageOf(), ports);

    typed('Note', 'Fine.');
    fireEvent.click(screen.getByTestId('run-gate-approve'));

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(GATE_SENT),
    );
    expect(answer).toHaveBeenCalledWith(
      RUN_ID,
      'approve',
      { decision: 'approve', note: 'Fine.' },
      expect.anything(),
    );
  });

  it('rejects with no note field and no note when the stage has no note path', async () => {
    const { ports, answer } = portsOf();
    drawn(stageOf({ ...REVIEW, notePath: undefined }), ports);

    expect(screen.queryByLabelText('Note')).toBeNull();
    fireEvent.click(screen.getByTestId('run-gate-reject'));

    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(answer.mock.calls[0]?.[2]).toEqual({ decision: 'reject' });
  });

  it('draws no controls and says where to answer when the server cannot take the answer', () => {
    const { ports } = portsOf();
    drawn(stageOf({ ...REVIEW, answerOpen: false }), ports);

    expect(screen.getByTestId('run-gate-not-open').textContent).toBe(
      GATE_NOT_OPEN,
    );
    expect(screen.queryByTestId('run-gate-approve')).toBeNull();
    expect(screen.queryByTestId('run-gate-reject')).toBeNull();
    expect(screen.getByTestId('run-gate-instruction')).toBeTruthy();
  });

  it('shows a refusal with the typed note kept, and answers again once the person acts', async () => {
    const answer = vi
      .fn<GatePorts['answer']>()
      .mockRejectedValueOnce(
        new ApiError(
          'That text has a character it refuses.',
          422,
          'bad_answer',
        ),
      )
      .mockResolvedValueOnce(undefined);
    const { ports } = portsOf({ answer });
    drawn(stageOf(), ports);
    typed('Note', 'A note.');

    fireEvent.click(screen.getByTestId('run-gate-approve'));

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(
        'That text has a character it refuses.',
      ),
    );
    expect((screen.getByLabelText('Note') as HTMLTextAreaElement).value).toBe(
      'A note.',
    );
    fireEvent.click(screen.getByTestId('run-gate-approve'));
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
  });

  it('says the answer may have been taken when the post gets no answer', async () => {
    const answer = vi.fn<GatePorts['answer']>(() =>
      Promise.reject(new ApiError('The server did not answer.', 0)),
    );
    const { ports } = portsOf({ answer });
    drawn(stageOf(), ports);

    fireEvent.click(screen.getByTestId('run-gate-approve'));

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(
        GATE_MAYBE_SENT,
      ),
    );
  });

  it('keeps what was typed after a 409 for a stage that stopped waiting', async () => {
    const answer = vi.fn<GatePorts['answer']>(() =>
      Promise.reject(
        new ApiError(
          'The stage is not waiting for an answer.',
          409,
          'not_waiting',
        ),
      ),
    );
    const { ports } = portsOf({ answer });
    drawn(stageOf(), ports);
    typed('Note', 'Late.');

    fireEvent.click(screen.getByTestId('run-gate-reject'));

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(
        'The stage is not waiting for an answer.',
      ),
    );
    expect((screen.getByLabelText('Note') as HTMLTextAreaElement).value).toBe(
      'Late.',
    );
  });
});

/** The form over a floor that outlives it, with a button that gives the stage the fields of a gate, as a run read does. */
function Restaged({
  ports,
  before,
  after,
}: {
  ports: GatePorts;
  before: FollowedStage;
  after: FollowedStage;
}) {
  const [held, setHeld] = useState<Readonly<Record<string, GateHeld>>>({});
  const [later, setLater] = useState(false);
  return (
    <>
      <button data-testid="restage" onClick={() => setLater(true)} />
      <GateForm
        ports={{
          ...ports,
          onLeave: () => undefined,
          held,
          hold: (key, patch) =>
            setHeld((before) => ({
              ...before,
              [key]: { ...(before[key] ?? NOTHING_HELD), ...patch },
            })),
        }}
        runId={RUN_ID}
        stage={later ? after : before}
        nowMs={AT}
      />
    </>
  );
}

describe('GateForm, a 409 for a gate the server cannot check', () => {
  it('turns the form into the note that it is not available, with the time left, and sends nothing again', async () => {
    const answer = vi.fn<GatePorts['answer']>(() =>
      Promise.reject(
        new ApiError('The workflow cannot be checked.', 409, 'gate_unverified'),
      ),
    );
    const { ports } = portsOf({ answer });
    drawn(stageOf(), ports);

    fireEvent.click(screen.getByTestId('run-gate-approve'));

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-unverified').textContent).toBe(
        GATE_UNVERIFIED,
      ),
    );
    expect(screen.queryByTestId('run-gate-approve')).toBeNull();
    expect(screen.queryByTestId('run-gate-reject')).toBeNull();
    expect(screen.getByTestId('run-gate-time').textContent).toBe(
      'Time left 59:12',
    );
    expect(answer).toHaveBeenCalledTimes(1);
    // The keyboard goes to the note that says why, not to the page.
    expect(document.activeElement).toBe(
      screen.getByTestId('run-gate-unverified'),
    );
  });

  it('draws the form when a run read gives the stage its gate after the form had read that it is not available', async () => {
    const read = vi.fn<GatePorts['readRunState']>(() =>
      Promise.resolve({
        ok: true,
        state: {
          stages: {
            approve: {
              kind: 'unknown',
              waiting: true,
              waitEndsAt: ENDS,
              answerOpen: false,
            },
          },
        },
      } as unknown as RunStateReply),
    );
    const { ports } = portsOf({ read });
    const waitingOnly = {
      name: 'approve',
      status: 'running',
      console: [],
      dropped: false,
      waiting: true,
      waitEndsAt: ENDS,
    } as FollowedStage;
    render(<Restaged ports={ports} before={waitingOnly} after={stageOf()} />);
    await waitFor(() => screen.getByTestId('run-gate-unverified'));

    fireEvent.click(screen.getByTestId('restage'));

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-approve')).toBeTruthy(),
    );
    expect(screen.queryByTestId('run-gate-unverified')).toBeNull();
  });

  it("keeps a refused answer's note when the form comes back and reads the gate again", async () => {
    const answer = vi.fn<GatePorts['answer']>(() =>
      Promise.reject(
        new ApiError('The workflow cannot be checked.', 409, 'gate_unverified'),
      ),
    );
    const read = vi.fn<GatePorts['readRunState']>(() =>
      Promise.resolve({
        ok: true,
        state: { stages: { approve: { ...REVIEW } } },
      } as unknown as RunStateReply),
    );
    const { ports } = portsOf({ answer, read });
    const waitingOnly = {
      name: 'approve',
      status: 'running',
      console: [],
      dropped: false,
      waiting: true,
      waitEndsAt: ENDS,
    } as FollowedStage;
    render(<Remountable ports={ports} stage={waitingOnly} />);
    await waitFor(() =>
      expect(screen.getByTestId('run-gate-approve')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('run-gate-approve'));
    await waitFor(() => screen.getByTestId('run-gate-unverified'));

    fireEvent.click(screen.getByTestId('toggle'));
    fireEvent.click(screen.getByTestId('toggle'));

    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByTestId('run-gate-unverified')).toBeTruthy();
    expect(screen.queryByTestId('run-gate-approve')).toBeNull();
  });

  it('keeps the note when the form goes and comes back, with no second refusal', async () => {
    const answer = vi.fn<GatePorts['answer']>(() =>
      Promise.reject(
        new ApiError('The workflow cannot be checked.', 409, 'gate_unverified'),
      ),
    );
    const { ports } = portsOf({ answer });
    render(<Remountable ports={ports} stage={stageOf()} />);
    fireEvent.click(screen.getByTestId('run-gate-approve'));
    await waitFor(() => screen.getByTestId('run-gate-unverified'));

    fireEvent.click(screen.getByTestId('toggle'));
    expect(screen.queryByTestId('run-gate-form')).toBeNull();
    fireEvent.click(screen.getByTestId('toggle'));

    expect(screen.getByTestId('run-gate-unverified')).toBeTruthy();
    expect(screen.queryByTestId('run-gate-approve')).toBeNull();
    expect(answer).toHaveBeenCalledTimes(1);
  });
});

describe('GateForm, what happens around an answer', () => {
  it('hands the keyboard on when it goes with the keyboard inside it, and not otherwise', () => {
    const onLeave = vi.fn();
    const { ports } = portsOf();
    const first = drawn(stageOf(), ports, AT, onLeave);
    screen.getByLabelText('Note').focus();

    first.unmount();
    expect(onLeave).toHaveBeenCalledTimes(1);

    const second = drawn(stageOf(), ports, AT, onLeave);
    (document.activeElement as HTMLElement | null)?.blur();
    second.unmount();
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('sends once for a second click while the first is on its way, and again for none once it is taken', async () => {
    let finish: () => void = () => undefined;
    const answer = vi.fn<GatePorts['answer']>(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const { ports } = portsOf({ answer });
    drawn(stageOf(), ports);

    fireEvent.click(screen.getByTestId('run-gate-approve'));
    fireEvent.click(screen.getByTestId('run-gate-approve'));
    fireEvent.click(screen.getByTestId('run-gate-reject'));

    expect(answer).toHaveBeenCalledTimes(1);
    act(() => finish());
    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(GATE_SENT),
    );
    // A button the answer was taken from stays where the keyboard is, and sends nothing a second time.
    fireEvent.click(screen.getByTestId('run-gate-approve'));
    fireEvent.click(screen.getByTestId('run-gate-reject'));
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it('says why there are no controls for a gate of a kind it does not draw, and says a refusal as an alert', async () => {
    const answer = vi.fn<GatePorts['answer']>(() =>
      Promise.reject(new ApiError('No.', 422, 'bad_answer')),
    );
    const { ports } = portsOf({ answer });
    const { unmount } = drawn(stageOf({ ...REVIEW, kind: 'newer' }), ports);
    expect(screen.getByTestId('run-gate-not-open')).toBeTruthy();
    expect(screen.queryByTestId('run-gate-approve')).toBeNull();
    unmount();

    drawn(stageOf(), ports);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByTestId('run-gate-approve'));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('No.'),
    );
  });

  it('shows the sentence of the server for a lost session, not the one for a post that got no answer', async () => {
    const answer = vi.fn<GatePorts['answer']>(() =>
      Promise.reject(new ApiError('The session is gone.', 401)),
    );
    const { ports } = portsOf({ answer });
    drawn(stageOf(), ports);

    fireEvent.click(screen.getByTestId('run-gate-approve'));

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(
        'The session is gone.',
      ),
    );
  });

  it('starts again for another pass of the gate: the typed note and the sent state go', async () => {
    const { ports } = portsOf();
    const { rerender } = drawn(stageOf(), ports);
    typed('Note', 'Pass one.');
    fireEvent.click(screen.getByTestId('run-gate-approve'));
    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(GATE_SENT),
    );

    rerender(<Held ports={ports} stage={{ ...stageOf(), iteration: 2 }} />);

    expect((screen.getByLabelText('Note') as HTMLTextAreaElement).value).toBe(
      '',
    );
    expect(screen.getByTestId('run-gate-status').textContent).toBe('');
    expect(
      (screen.getByTestId('run-gate-approve') as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('draws no fields for an input the server cannot take, and says where to answer', () => {
    const { ports } = portsOf();
    drawn(stageOf({ ...INPUT, answerOpen: false }), ports);

    expect(screen.getByTestId('run-gate-not-open')).toBeTruthy();
    expect(screen.queryByLabelText('area')).toBeNull();
    expect(screen.queryByTestId('run-gate-send')).toBeNull();
  });

  it('takes a question named like a property every object has', async () => {
    const { ports, answer } = portsOf();
    drawn(
      stageOf({
        ...INPUT,
        questions: [{ name: 'constructor', path: 'C.md' }],
      }),
      ports,
    );
    const send = screen.getByTestId('run-gate-send') as HTMLButtonElement;

    typed('constructor', 'Text.');
    fireEvent.click(send);

    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(answer.mock.calls[0]?.[2]).toEqual({
      answers: { constructor: 'Text.' },
    });
  });

  it('stops reading when the server does not know the session, and keeps its sentence', async () => {
    const read = vi.fn<GatePorts['readRunState']>(() =>
      Promise.resolve({
        ok: false,
        status: 401,
        message: 'The session is gone.',
      } as unknown as RunStateReply),
    );
    const { ports, waits } = portsOf({ read });
    drawn(
      {
        name: 'approve',
        status: 'running',
        console: [],
        dropped: false,
        waiting: true,
        waitEndsAt: ENDS,
      } as FollowedStage,
      ports,
    );

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-reading').textContent).toBe(
        'The session is gone.',
      ),
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(waits).toHaveLength(0);
  });

  const WAITING_ONLY = {
    name: 'approve',
    status: 'running',
    console: [],
    dropped: false,
    waiting: true,
    waitEndsAt: ENDS,
  } as FollowedStage;

  it('says the form is not available when the read says the server could not check the workflow, reads on, and draws the form when a later read gives the gate', async () => {
    const unchecked = {
      ok: true,
      state: {
        stages: {
          approve: {
            kind: 'unknown',
            waiting: true,
            waitEndsAt: ENDS,
            answerOpen: false,
          },
        },
      },
    } as unknown as RunStateReply;
    const checked = {
      ok: true,
      state: { stages: { approve: { ...REVIEW } } },
    } as unknown as RunStateReply;
    const read = vi
      .fn<GatePorts['readRunState']>()
      .mockResolvedValueOnce(unchecked)
      .mockResolvedValue(checked);
    const { ports, waits } = portsOf({ read });
    drawn(WAITING_ONLY, ports);

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-unverified').textContent).toBe(
        GATE_UNVERIFIED,
      ),
    );
    expect(screen.queryByTestId('run-gate-approve')).toBeNull();
    expect(screen.queryByTestId('run-gate-not-open')).toBeNull();
    expect(screen.queryByTestId('run-gate-instruction')).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(waits).toHaveLength(1));

    act(() => waits[0]!());

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-approve')).toBeTruthy(),
    );
    expect(screen.queryByTestId('run-gate-unverified')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('shows the sentence of the server for a read that failed, and reads again', async () => {
    const read = vi.fn<GatePorts['readRunState']>(() =>
      Promise.resolve({
        ok: false,
        status: 500,
        message: 'The server failed.',
      } as unknown as RunStateReply),
    );
    const { ports, waits } = portsOf({ read });
    drawn(WAITING_ONLY, ports);

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-reading').textContent).toBe(
        'The server failed.',
      ),
    );
    await waitFor(() => expect(waits).toHaveLength(1));
    act(() => waits[0]?.());
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it('says it could not read when the read throws', async () => {
    const read = vi.fn<GatePorts['readRunState']>(() =>
      Promise.reject(new Error('boom')),
    );
    const { ports } = portsOf({ read });
    drawn(WAITING_ONLY, ports);

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-reading').textContent).toBe(
        GATE_READ_FAILED,
      ),
    );
  });
});

describe('GateForm, an input', () => {
  it('keeps the typed texts after a refusal, and makes the fields read-only once the answer is taken', async () => {
    const answer = vi
      .fn<GatePorts['answer']>()
      .mockRejectedValueOnce(
        new ApiError(
          'That text has a character it refuses.',
          422,
          'bad_answer',
        ),
      )
      .mockResolvedValueOnce(undefined);
    const { ports } = portsOf({ answer });
    drawn(stageOf(INPUT), ports);
    typed('area', 'The CLI.');

    fireEvent.click(screen.getByTestId('run-gate-send'));
    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(
        'That text has a character it refuses.',
      ),
    );
    expect((screen.getByLabelText('area') as HTMLTextAreaElement).value).toBe(
      'The CLI.',
    );
    fireEvent.click(screen.getByTestId('run-gate-send'));

    await waitFor(() =>
      expect(screen.getByTestId('run-gate-status').textContent).toBe(GATE_SENT),
    );
    expect(
      (screen.getByLabelText('area') as HTMLTextAreaElement).readOnly,
    ).toBe(true);
  });

  it('says a text is too long before it is sent, and turns Send off until it is short', () => {
    const { ports } = portsOf();
    drawn(stageOf(INPUT), ports);

    typed('limit', 'x'.repeat(2049));

    expect(
      screen.getAllByText('Use at most 2048 characters.').length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByTestId('run-gate-send').getAttribute('aria-disabled'),
    ).toBe('true');
  });

  it('shows one field for each question with its path, and sends an empty text as an answer', async () => {
    const { ports, answer } = portsOf();
    drawn(stageOf(INPUT), ports);
    const send = screen.getByTestId('run-gate-send') as HTMLButtonElement;

    expect(screen.getByText('Written to AREA.md')).toBeTruthy();
    expect(send.disabled).toBe(false);
    typed('area', 'The CLI.');
    fireEvent.click(send);

    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(answer.mock.calls[0]?.[2]).toEqual({
      answers: { area: 'The CLI.', limit: '' },
    });
  });
});

describe('GateForm, a stage the events gave with no fields', () => {
  const EVENT_ONLY = {
    name: 'approve',
    status: 'running',
    console: [],
    dropped: false,
    waiting: true,
    waitEndsAt: ENDS,
  } as FollowedStage;

  const replyOf = (gate: GateFields, iteration?: number): RunStateReply =>
    ({
      ok: true,
      state: {
        status: 'running',
        order: ['approve'],
        stages: {
          approve: {
            status: 'running',
            ...gate,
            ...(iteration ? { iteration } : {}),
          },
        },
        exitCode: null,
      },
    }) as unknown as RunStateReply;

  it('reads the run for what the gate asks, and draws the form from that read', async () => {
    const read = vi.fn<GatePorts['readRunState']>(() =>
      Promise.resolve(replyOf(REVIEW)),
    );
    const { ports } = portsOf({ read });
    drawn(EVENT_ONLY, ports);

    expect(screen.getByTestId('run-gate-reading')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId('run-gate-instruction').textContent).toBe(
        'Look at the draft.',
      ),
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('run-gate-approve')).toBeTruthy();
  });

  it('says the answer may have been taken for a 5xx of a gateway', async () => {
    const answer = vi.fn<GatePorts['answer']>(() =>
      Promise.reject(new ApiError('Bad gateway.', 502)),
    );
    const { ports } = portsOf({ answer });
    drawn(stageOf(), ports);

    fireEvent.click(screen.getByTestId('run-gate-approve'));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(GATE_MAYBE_SENT),
    );
  });

  it('shows only the pressed button as busy, and keeps it focusable', () => {
    const answer = vi.fn<GatePorts['answer']>(
      () => new Promise(() => undefined),
    );
    const { ports } = portsOf({ answer });
    drawn(stageOf(), ports);

    fireEvent.click(screen.getByTestId('run-gate-reject'));

    const reject = screen.getByTestId('run-gate-reject');
    expect(reject.getAttribute('aria-disabled')).toBe('true');
    expect(reject.hasAttribute('disabled')).toBe(false);
    expect(
      screen.getByTestId('run-gate-approve').getAttribute('aria-disabled'),
    ).toBeNull();
  });

  it('says a text is too long before it is sent, and sends it again once it is short', async () => {
    const { ports, answer } = portsOf();
    drawn(stageOf(), ports);
    const long = '\u{1F600}'.repeat(2049);

    typed('Note', long);

    expect(
      screen.getAllByText('Use at most 2048 characters.').length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByTestId('run-gate-approve').getAttribute('aria-disabled'),
    ).toBe('true');
    typed('Note', '\u{1F600}'.repeat(2048));
    fireEvent.click(screen.getByTestId('run-gate-approve'));
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
  });

  it('does not read the run again for each key typed', async () => {
    const read = vi.fn<GatePorts['readRunState']>(() =>
      Promise.resolve(replyOf({ ...REVIEW })),
    );
    const { ports } = portsOf({ read });
    drawn(EVENT_ONLY, ports);
    await waitFor(() => expect(screen.getByLabelText('Note')).toBeTruthy());

    typed('Note', 'a');
    typed('Note', 'ab');
    typed('Note', 'abc');

    expect(read).toHaveBeenCalledTimes(1);
  });

  it('gives up on a read that never answers, and reads again', async () => {
    const read = vi.fn<GatePorts['readRunState']>(
      (_id, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    const { ports, waits } = portsOf({ read });
    const limited: GatePorts = {
      ...ports,
      scheduler: {
        wait: (ms, signal) =>
          ms === POLL_REQUEST_LIMIT_MS
            ? Promise.resolve()
            : ports.scheduler.wait(ms, signal),
      },
    };
    drawn(EVENT_ONLY, limited);

    await waitFor(() => expect(waits).toHaveLength(1));
    act(() => waits[0]?.());
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it('reads again after a failed read, and after a read that does not say the stage waits', async () => {
    const read = vi
      .fn<GatePorts['readRunState']>()
      .mockResolvedValueOnce({ ok: false } as unknown as RunStateReply)
      .mockResolvedValueOnce(replyOf({ kind: 'human_review' }))
      .mockResolvedValue(replyOf(REVIEW));
    const { ports, waits } = portsOf({ read });
    drawn(EVENT_ONLY, ports);

    await waitFor(() => expect(waits).toHaveLength(1));
    act(() => waits[0]?.());
    await waitFor(() => expect(waits).toHaveLength(2));
    act(() => waits[1]?.());
    await waitFor(() =>
      expect(screen.getByTestId('run-gate-instruction')).toBeTruthy(),
    );
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('does not take what a read says of another pass', async () => {
    const read = vi.fn<GatePorts['readRunState']>(() =>
      Promise.resolve(replyOf(REVIEW, 2)),
    );
    const { ports, waits } = portsOf({ read });
    drawn(EVENT_ONLY, ports);

    await waitFor(() => expect(waits).toHaveLength(1));
    expect(screen.queryByTestId('run-gate-instruction')).toBeNull();
  });
});
