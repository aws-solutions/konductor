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
  return draftsOf(run).map((draft, index) => ({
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
