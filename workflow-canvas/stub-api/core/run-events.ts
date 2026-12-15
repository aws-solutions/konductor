// SPDX-License-Identifier: Apache-2.0
import type { RunEvent, StageReason, StageStateEvent } from './model.ts';
import { servedOutputs } from './served-outputs.ts';
import { formatTimestamp } from './timestamp.ts';

/** What the script of a run needs to know about it. */
export interface ScriptedRun {
  runId: string;
  startedAt: number;
  order: readonly string[];
  stageMs: number;
  block?: { at: number; reason: StageReason };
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
      state: Pick<StageStateEvent, 'status' | 'reason' | 'outputs'>;
    }
  | { type: 'console'; stage: string; n: number; text: string }
  | { type: 'run_finished'; halted: boolean }
);

/**
 * Every event of a simulated run, in order, numbered from 1. It agrees with
 * the run's state at every time: a stage runs for `stageMs`, then passes or
 * is blocked, and the run finishes when its last timed stage ends.
 */
export function scriptOf(run: ScriptedRun): TimedEvent[] {
  return withInputs(draftsOf(run), run.inputs ?? []).map((draft, index) => ({
    time: draft.time,
    event: toEvent(draft, index + 1, run.runId),
  }));
}

function draftsOf(run: ScriptedRun): Draft[] {
  const { order, stageMs, block, neverEnds, startedAt, endsAt } = run;
  const from = run.from ?? 0;
  const drafts: Draft[] = [];
  // A resumed run's first state already has the stages it carries passed, so
  // each of them is `running` and then `passed` at the start, as the real
  // server writes them.
  for (const stage of order.slice(0, from)) {
    drafts.push(
      {
        time: startedAt,
        type: 'stage_state',
        stage,
        state: { status: 'running' },
      },
      {
        time: startedAt,
        type: 'stage_state',
        stage,
        state: {
          status: 'passed',
          outputs: servedOutputs(run.outputs?.[stage] ?? []),
        },
      },
    );
  }
  const timed = neverEnds ? from + 1 : (block?.at ?? order.length - 1) + 1;
  for (let index = from; index < timed; index++) {
    const stage = order[index] ?? '';
    const begin = startedAt + (index - from) * stageMs;
    drafts.push({
      time: begin,
      type: 'stage_state',
      stage,
      state: { status: 'running' },
    });
    CONSOLE_LINES.forEach((line, i) => {
      const time = begin + Math.floor(((i + 1) * stageMs) / 3);
      if (endsAt !== undefined && time > endsAt) return;
      drafts.push({
        time,
        type: 'console',
        stage,
        n: i + 1,
        text: line(stage),
      });
    });
    if (neverEnds) return drafts;
    drafts.push({
      time: endsAt ?? begin + stageMs,
      type: 'stage_state',
      stage,
      state:
        block?.at === index
          ? { status: 'blocked', reason: block.reason }
          : {
              status: 'passed',
              outputs: servedOutputs(run.outputs?.[stage] ?? []),
            },
    });
  }
  drafts.push({
    time: endsAt ?? startedAt + (timed - from) * stageMs,
    type: 'run_finished',
    halted: block !== undefined,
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
    case 'run_finished':
      return {
        ...base,
        type: 'run_finished',
        status: draft.halted ? 'halted' : 'passed',
        exit_code: draft.halted ? 1 : 0,
      };
  }
}
