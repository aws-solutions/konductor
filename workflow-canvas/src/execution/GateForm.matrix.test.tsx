// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import { GateForm } from './GateForm';
import {
  GATE_MAYBE_SENT,
  GATE_NOT_OPEN,
  GATE_SENDING,
  GATE_SENT,
  GATE_TEXT_REFUSED,
  NOTHING_HELD,
  type GateHeld,
} from './core/gate-form';
import type { FollowedStage, GateFields } from './core/run-follow';
import type { GatePorts } from './use-gate-answer';

// The form, one row for each kind of gate and each state of its answer: what it shows, what is said and how (a polite
// status or an alert), and which controls can be used.

const ENDS = Date.parse('2026-10-24T05:12:05Z');

const KINDS: Readonly<
  Record<
    'review' | 'input',
    { gate: GateFields; primary: string; fields: readonly string[] }
  >
> = {
  review: {
    gate: {
      kind: 'human_review',
      waiting: true,
      waitEndsAt: ENDS,
      answerOpen: true,
      instruction: 'Look at it.',
      notePath: 'NOTE.md',
    },
    primary: 'run-gate-approve',
    fields: ['Note'],
  },
  input: {
    gate: {
      kind: 'human_input',
      waiting: true,
      waitEndsAt: ENDS,
      answerOpen: true,
      instruction: 'Say what is in scope.',
      questions: [{ name: 'area', path: 'AREA.md' }],
    },
    primary: 'run-gate-send',
    fields: ['area'],
  },
};

type Outcome =
  'idle' | 'sending' | 'sent' | 'refused' | 'unheard' | 'gateway' | 'lost';

// What a press of the main button does, for each state of the answer.
const ANSWERS: Readonly<Record<Outcome, () => Promise<void>>> = {
  idle: () => Promise.resolve(),
  sending: () => new Promise<void>(() => undefined),
  sent: () => Promise.resolve(),
  refused: () => Promise.reject(new ApiError('No.', 422, 'bad_answer')),
  unheard: () => Promise.reject(new ApiError('The server did not answer.', 0)),
  gateway: () => Promise.reject(new ApiError('Bad gateway.', 502)),
  lost: () => Promise.reject(new ApiError('The session is gone.', 401)),
};

interface Row {
  readonly outcome: Outcome;
  /** What the polite status line says, or the alert when `alert` is set. */
  readonly said: string;
  readonly alert: boolean;
  /** Whether the buttons are off (and say why) and the fields are read-only. */
  readonly off: boolean;
  readonly readOnly: boolean;
}

const ROWS: readonly Row[] = [
  { outcome: 'idle', said: '', alert: false, off: false, readOnly: false },
  {
    outcome: 'sending',
    said: GATE_SENDING,
    alert: false,
    off: false,
    readOnly: true,
  },
  { outcome: 'sent', said: GATE_SENT, alert: false, off: true, readOnly: true },
  { outcome: 'refused', said: 'No.', alert: true, off: false, readOnly: false },
  {
    outcome: 'unheard',
    said: GATE_MAYBE_SENT,
    alert: true,
    off: false,
    readOnly: false,
  },
  {
    outcome: 'gateway',
    said: GATE_MAYBE_SENT,
    alert: true,
    off: false,
    readOnly: false,
  },
  {
    outcome: 'lost',
    said: 'The session is gone.',
    alert: true,
    off: false,
    readOnly: false,
  },
];

function Harness({
  gate,
  answer,
}: {
  gate: GateFields;
  answer: GatePorts['answer'];
}) {
  const [held, setHeld] = useState<Readonly<Record<string, GateHeld>>>({});
  const stage = {
    name: 'approve',
    status: 'running',
    console: [],
    dropped: false,
    ...gate,
  } as FollowedStage;
  return (
    <GateForm
      ports={{
        answer,
        readRunState: vi.fn(),
        scheduler: { wait: () => new Promise<void>(() => undefined) },
        onLeave: () => undefined,
        held,
        hold: (key, patch) =>
          setHeld((held) => ({
            ...held,
            [key]: { ...(held[key] ?? NOTHING_HELD), ...patch },
          })),
      }}
      runId="20261024-0412-a7b3c"
      stage={stage}
      nowMs={ENDS - 60_000}
    />
  );
}

const polite = () =>
  screen.getByTestId('run-gate-status').querySelector('[role="status"]')
    ?.textContent;
const alert = () => screen.queryByRole('alert')?.textContent;

describe.each(Object.entries(KINDS))('the form of a %s', (_, kind) => {
  it.each(ROWS)('with the answer $outcome', async (row) => {
    const answer = vi.fn<GatePorts['answer']>(ANSWERS[row.outcome]);
    render(<Harness gate={kind.gate} answer={answer} />);
    if (row.outcome !== 'idle')
      fireEvent.click(screen.getByTestId(kind.primary));

    await waitFor(() => {
      expect(row.alert ? alert() : polite()).toBe(row.said);
    });
    expect(row.alert ? polite() : alert()).toSatisfy(
      (value: string | undefined) => value === undefined || value === '',
    );
    for (const id of [
      kind.primary,
      ...(kind.primary === 'run-gate-approve' ? ['run-gate-reject'] : []),
    ]) {
      const button = screen.getByTestId(id);
      // A busy button is not turned off, so it keeps the keyboard; only an answer that was taken turns them off.
      expect(button.hasAttribute('disabled')).toBe(false);
      if (row.outcome === 'sent')
        expect(button.getAttribute('aria-disabled')).toBe('true');
    }
    for (const label of kind.fields) {
      expect(
        (screen.getByLabelText(label) as HTMLTextAreaElement).readOnly,
      ).toBe(row.readOnly);
    }
  });

  it.each([
    ['a text too long', 'x'.repeat(2049), 'Use at most 2048 characters.'],
    ['a soft hyphen', 'a\u00ADb', GATE_TEXT_REFUSED],
    ['a control character', 'a\u0007b', GATE_TEXT_REFUSED],
    ['a lone surrogate', 'a\uD800b', GATE_TEXT_REFUSED],
  ])(
    'with %s typed: the field says what is wrong and the buttons are off',
    (_label, text, problem) => {
      render(<Harness gate={kind.gate} answer={vi.fn()} />);

      fireEvent.change(screen.getByLabelText(kind.fields[0]!), {
        target: { value: text },
      });

      expect(screen.getAllByText(problem).length).toBeGreaterThan(0);
      expect(
        screen.getByTestId(kind.primary).getAttribute('aria-disabled'),
      ).toBe('true');
    },
  );

  it('with the answer not open: no controls, the line that says so, and nothing said', () => {
    render(
      <Harness gate={{ ...kind.gate, answerOpen: false }} answer={vi.fn()} />,
    );

    expect(screen.getByTestId('run-gate-not-open').textContent).toBe(
      GATE_NOT_OPEN,
    );
    expect(screen.queryByTestId(kind.primary)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(polite()).toBe('');
  });
});

describe('the form of a gate of a kind it does not draw', () => {
  it('says why there are no controls', () => {
    render(
      <Harness
        gate={{ ...KINDS.review.gate, kind: 'newer' }}
        answer={vi.fn()}
      />,
    );

    expect(screen.getByTestId('run-gate-not-open')).toBeTruthy();
    expect(screen.queryByTestId('run-gate-approve')).toBeNull();
  });
});
