// SPDX-License-Identifier: Apache-2.0
import {
  GATE_WAIT_MS,
  loopOf,
  stagesAfter,
  type LoopPlan,
  type Slot,
  type SlotTime,
} from './loop-run.ts';
import type { RunEvent, StageReason, StageStateEvent } from './model.ts';
import { servedOutputs } from './served-outputs.ts';
import { formatTimestamp } from './timestamp.ts';

/** What the script of a run needs to know about it. */
export interface ScriptedRun {
  runId: string;
  startedAt: number;
  order: readonly string[];
  stageMs: number;
  /** The sessions of the run, in order. */
  slots: readonly Slot[];
  /** When each slot begins and ends. A session takes `stageMs`, and a gate waits for its answer. */
  times: readonly SlotTime[];
  /** The places of the gates in the list. A gate a resume carries logs `passed` only. */
  gates?: ReadonlySet<number>;
  /** The loops of the workflow, whose stages have `iteration` on their events. */
  loops: readonly LoopPlan[];
  neverEnds?: boolean;
  /** The paths each stage reports when it passes, by stage name. */
  outputs?: Readonly<Record<string, readonly string[]>>;
  /** When the run was ended early, as a stop does: the blocked stage and the end happen then. */
  endsAt?: number;
  /** The first stage that runs. The stages before it are carried from the run a resume picked up. */
  from?: number;
  /** The typed messages, each a `console` line per line of text, at the time it was sent. */
  inputs?: readonly TypedInput[];
}

/** One typed message of a stage, and when the stub sent it on. */
export interface TypedInput {
  time: number;
  stage: string;
  text: string;
}

/** An event of the script, with the time it happens at. */
export interface TimedEvent {
  time: number;
  event: RunEvent;
}

/** The lines each stage prints, at a third and at two thirds of its time. */
export const CONSOLE_LINES: readonly ((stage: string) => string)[] = [
  (stage) => `Working on the ${stage} stage.`,
  (stage) => `Writing the result of the ${stage} stage.`,
];

type Draft = { time: number } & (
  | {
      type: 'stage_state';
      stage: string;
      state: Pick<
        StageStateEvent,
        | 'status'
        | 'reason'
        | 'detail'
        | 'outputs'
        | 'iteration'
        | 'wait_ends_at'
      >;
    }
  | { type: 'console'; stage: string; n: number; text: string }
  | {
      type: 'loop_repeat';
      entry: string;
      tail: string;
      iteration: number;
      reason: StageReason;
    }
  | { type: 'run_finished'; halted: boolean }
);

/**
 * Every event of a simulated run, in order, numbered from 1. It agrees with
 * the run's state at every time: each session runs for `stageMs`, then its
 * stage passes or is blocked, a failed tail with passes left is followed by
 * `loop_repeat`, and the run finishes when its last session ends.
 */
export function scriptOf(run: ScriptedRun): TimedEvent[] {
  return withInputs(draftsOf(run), run.inputs ?? []).map((draft, index) => ({
    time: draft.time,
    event: toEvent(draft, index + 1, run.runId),
  }));
}

function draftsOf(run: ScriptedRun): Draft[] {
  const { order, stageMs, neverEnds, startedAt, endsAt, slots, loops } = run;
  const from = run.from ?? 0;
  const passOf = (index: number, iteration: number) =>
    loopOf(loops, index) ? { iteration } : {};
  const drafts: Draft[] = [];
  // A resumed run's first state already has the stages it carries passed, so
  // each of them is `running` and then `passed` at the start, as the real
  // server writes them.
  order.slice(0, from).forEach((stage, index) => {
    // A gate that a resume keeps was not run again: it logs `passed` and nothing else.
    if (run.gates?.has(index) !== true) {
      drafts.push({
        time: startedAt,
        type: 'stage_state',
        stage,
        state: { status: 'running', ...passOf(index, 1) },
      });
    }
    drafts.push({
      time: startedAt,
      type: 'stage_state',
      stage,
      state: {
        status: 'passed',
        outputs: servedOutputs(run.outputs?.[stage] ?? []),
        ...passOf(index, 1),
      },
    });
  });
  // Console lines are numbered per stage, and the numbering goes on across passes.
  const lines = new Map<string, number>();
  const timed = neverEnds ? slots.slice(0, 1) : slots;
  for (const [place, slot] of timed.entries()) {
    const stage = order[slot.index] ?? '';
    const { begin, end: slotEnd } = run.times[place] ?? {
      begin: startedAt + place * stageMs,
      end: startedAt + (place + 1) * stageMs,
    };
    const pass = passOf(slot.index, slot.iteration);
    const isGate = slot.gate === true;
    drafts.push({
      time: begin,
      type: 'stage_state',
      stage,
      state: isGate
        ? {
            status: 'waiting',
            wait_ends_at: formatTimestamp(begin + GATE_WAIT_MS),
            ...pass,
          }
        : { status: 'running', ...pass },
    });
    // A gate starts no session, so it prints nothing.
    (isGate ? [] : CONSOLE_LINES).forEach((line, i) => {
      const time = begin + Math.floor(((i + 1) * stageMs) / 3);
      if (endsAt !== undefined && time > endsAt) return;
      const n = (lines.get(stage) ?? 0) + 1;
      lines.set(stage, n);
      drafts.push({ time, type: 'console', stage, n, text: line(stage) });
    });
    if (neverEnds) return drafts;
    const time = slotEnd;
    const { end, repeat } = slot;
    drafts.push({
      time,
      type: 'stage_state',
      stage,
      state:
        end.status === 'blocked'
          ? {
              status: 'blocked',
              reason: end.reason,
              ...(end.detail === undefined ? {} : { detail: end.detail }),
              ...pass,
            }
          : {
              status: 'passed',
              outputs: servedOutputs(run.outputs?.[stage] ?? []),
              ...pass,
            },
    });
    if (repeat) {
      drafts.push({
        time,
        type: 'loop_repeat',
        entry: order[repeat.entry] ?? '',
        tail: stage,
        iteration: repeat.iteration,
        reason: repeat.reason,
      });
    }
  }
  const last = stagesAfter(order.length, from, slots, slots.length, false);
  drafts.push({
    time: endsAt ?? run.times.at(-1)?.end ?? startedAt,
    type: 'run_finished',
    halted: last.some((stage) => stage.status === 'blocked'),
  });
  return drafts;
}

// Each typed message comes after every event of its time, so the `seq` and
// the `n` of the events given out before it stay as they were. Its lines are
// `[input] ` lines, as the `claude` harness writes them.
function withInputs(drafts: Draft[], inputs: readonly TypedInput[]): Draft[] {
  if (inputs.length === 0) return drafts;
  const typed: Draft[] = inputs.flatMap(({ time, stage, text }) =>
    linesOf(text).map((line) => ({
      time,
      type: 'console' as const,
      stage,
      n: 0,
      text: `[input] ${line}`.trimEnd(),
    })),
  );
  const sorted = [...drafts, ...typed].sort(
    (one, other) => one.time - other.time,
  );
  const counts = new Map<string, number>();
  return sorted.map((draft) => {
    if (draft.type !== 'console') return draft;
    const n = (counts.get(draft.stage) ?? 0) + 1;
    counts.set(draft.stage, n);
    return { ...draft, n };
  });
}

// The lines of a text as Rust's `str::lines` gives them: split at `\n`, and
// no empty line after a last `\n`. The `\r` that `lines` drops before a `\n`
// is left to the caller's `trimEnd`.
function linesOf(text: string): string[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function toEvent(draft: Draft, seq: number, runId: string): RunEvent {
  const base = { seq, run_id: runId, at: formatTimestamp(draft.time) };
  switch (draft.type) {
    case 'stage_state':
      return {
        ...base,
        type: 'stage_state',
        stage: draft.stage,
        ...draft.state,
      };
    case 'console': {
      const { stage, n, text } = draft;
      return { ...base, type: 'console', stage, n, text };
    }
    case 'loop_repeat': {
      const { entry, tail, iteration, reason } = draft;
      return { ...base, type: 'loop_repeat', entry, tail, iteration, reason };
    }
    case 'run_finished':
      return {
        ...base,
        type: 'run_finished',
        status: draft.halted ? 'halted' : 'passed',
        exit_code: draft.halted ? 1 : 0,
      };
  }
}
