// SPDX-License-Identifier: Apache-2.0
import type { RunStage, StagePass, StageReason } from './model.ts';

/** A loop of a run, by the places of its stages in the list. */
export interface LoopPlan {
  entry: number;
  tail: number;
  /** The most passes, `max_iterations`. */
  max: number;
  /** `on_exhausted: continue`: the stages after an exhausted tail run. */
  continues: boolean;
}

/** One session of a simulated run: a pass of a stage, and how it ends. */
export interface Slot {
  index: number;
  /** The pass of the stage, from 1. */
  iteration: number;
  end:
    | { status: 'passed' }
    | { status: 'blocked'; reason: StageReason; detail?: string };
  /** After a tail that failed with passes left: the pass that starts at the entry. */
  repeat?: { entry: number; iteration: number; reason: StageReason };
}

/** What decides the sessions of a run. */
export interface SlotPlan {
  /** The number of stages. */
  stages: number;
  /** The first stage that runs. */
  from: number;
  /** The stage blocked on its first pass, and why. */
  block?: { at: number; reason: StageReason };
  loops: readonly LoopPlan[];
  /** A stage whose first `times` passes end with `RESULT_FAILURE`. */
  fails?: { at: number; times: number };
  /** The session that a stop ended, by its place among the sessions. */
  stopAt?: number;
}

/** The loop whose body holds the stage at `index`. */
export function loopOf(
  loops: readonly LoopPlan[],
  index: number,
): LoopPlan | undefined {
  return loops.find((loop) => loop.entry <= index && index <= loop.tail);
}

/**
 * The sessions of a run in the order they run, as the runner goes: a failed
 * tail with passes left starts its entry again, one on its last pass is
 * `LOOP_EXHAUSTED`, and any other blocked stage ends the run. A stop blocks
 * the session it ends with `STOPPED`, and no repeat follows it.
 */
export function slotsOf(plan: SlotPlan): Slot[] {
  const slots: Slot[] = [];
  const passes = new Map<number, number>();
  let index = plan.from;
  while (index < plan.stages) {
    const iteration = (passes.get(index) ?? 0) + 1;
    passes.set(index, iteration);
    if (plan.stopAt === slots.length) {
      slots.push({
        index,
        iteration,
        end: { status: 'blocked', reason: 'STOPPED' },
      });
      break;
    }
    if (plan.block?.at === index && iteration === 1) {
      slots.push({
        index,
        iteration,
        end: { status: 'blocked', reason: plan.block.reason },
      });
      break;
    }
    const failed = plan.fails?.at === index && iteration <= plan.fails.times;
    if (!failed) {
      slots.push({ index, iteration, end: { status: 'passed' } });
      index++;
      continue;
    }
    const reason: StageReason = 'RESULT_FAILURE';
    const loop = plan.loops.find((candidate) => candidate.tail === index);
    if (loop && iteration < loop.max) {
      const repeat = { entry: loop.entry, iteration: iteration + 1, reason };
      slots.push({
        index,
        iteration,
        end: { status: 'blocked', reason },
        repeat,
      });
      // Every stage of the body takes the next pass, a stage a resume carried included.
      for (let at = loop.entry; at <= index; at++) passes.set(at, iteration);
      index = loop.entry;
      continue;
    }
    if (!loop) {
      slots.push({ index, iteration, end: { status: 'blocked', reason } });
      break;
    }
    const detail = `Last pass ended with ${reason}.`;
    slots.push({
      index,
      iteration,
      end: { status: 'blocked', reason: 'LOOP_EXHAUSTED', detail },
    });
    if (!loop.continues) break;
    index++;
  }
  return slots;
}

/** A stage of a run while the sessions go, before the paths and the file size are added. */
export interface StageSoFar {
  status: RunStage['status'];
  reason?: StageReason;
  detail?: string;
  iteration: number;
  passes: StagePass[];
}

/**
 * The stages after the first `ended` sessions have ended and, when `running`
 * is set, the next one has started. A repeat moves the pass of every stage of
 * the body to its `passes` and sets it back to `pending` at the next pass.
 */
export function stagesAfter(
  stages: number,
  from: number,
  slots: readonly Slot[],
  ended: number,
  running: boolean,
): StageSoFar[] {
  const state: StageSoFar[] = Array.from({ length: stages }, (_, index) => ({
    status: index < from ? 'passed' : 'pending',
    iteration: 1,
    passes: [],
  }));
  slots.slice(0, ended).forEach((slot) => {
    const stage = state[slot.index];
    if (!stage) return;
    const { end } = slot;
    state[slot.index] =
      end.status === 'passed'
        ? { ...stage, status: 'passed' }
        : {
            ...stage,
            status: 'blocked',
            reason: end.reason,
            ...(end.detail === undefined ? {} : { detail: end.detail }),
          };
    const { repeat } = slot;
    if (!repeat) return;
    for (let at = repeat.entry; at <= slot.index; at++) {
      const done = state[at];
      if (!done) continue;
      const pass: StagePass =
        done.status === 'blocked' && done.reason
          ? {
              iteration: done.iteration,
              status: 'blocked',
              reason: done.reason,
              detail: done.detail ?? null,
            }
          : {
              iteration: done.iteration,
              status: 'passed',
              reason: null,
              detail: null,
            };
      state[at] = {
        status: 'pending',
        iteration: repeat.iteration,
        passes: [...done.passes, pass],
      };
    }
  });
  const next = slots[ended];
  if (running && next) {
    const stage = state[next.index];
    if (stage) state[next.index] = { ...stage, status: 'running' };
  }
  return state;
}
