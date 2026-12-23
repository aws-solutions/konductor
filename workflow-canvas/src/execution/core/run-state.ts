// SPDX-License-Identifier: Apache-2.0
import {
  stageTimes,
  type FollowedRun,
  type FollowedStage,
  type GateFields,
  type RunOutcome,
} from './run-follow';

/**
 * The state of one stage of a run, as `GET /api/runs/{id}` reports it. A stage that is `waiting` for a person reads
 * as `running` and carries `waiting`.
 */
export interface RunStageState extends GateFields {
  readonly status: 'pending' | 'running' | 'passed' | 'blocked';
  /** Set when `status` is `blocked`. */
  readonly reason?: string;
  /**
   * The paths the stage reported, set only when `status` is `passed` and the
   * server reports them.
   */
  readonly outputs?: readonly string[];
  /** Set only while the stage is running and takes typed messages. */
  readonly inputOpen?: true;
  /**
   * With `inputOpen`: when the stage's time limit ends, in milliseconds since
   * the epoch.
   */
  readonly inputEndsAt?: number;
  /** With `blocked`: what blocked the stage, when the server had a line. */
  readonly detail?: string;
  /** The pass of a stage of a loop body; left out for pass 1. */
  readonly iteration?: number;
  /** The earlier passes of a stage of a loop body, oldest first. */
  readonly passes?: FollowedStage['passes'];
}

/**
 * The state of a run, as `GET /api/runs/{id}` reports it, narrowed to the
 * fields a follower reads. `order` holds the keys of `stages`, each once.
 */
export interface RunState {
  readonly status: 'running' | 'passed' | 'halted';
  /** The run is `waiting` for a person, and `status` is `running`. */
  readonly waiting?: true;
  /** The stage names in run order. */
  readonly order: readonly string[];
  readonly stages: Readonly<Record<string, RunStageState>>;
  /** `null` while the run is running. */
  readonly exitCode: number | null;
  /** When the run ended, in milliseconds since the epoch, once it has. */
  readonly finishedAt?: number;
}

function outcomeOf(state: RunState): RunOutcome | undefined {
  if (state.status === 'running') return undefined;
  return {
    status: state.status === 'passed' ? 'passed' : 'halted',
    // The contract has a finished run report an exit code. A reply that
    // breaks that is still a finished run, and a halt is the honest reading
    // of one whose code cannot be had.
    exitCode: state.exitCode ?? (state.status === 'passed' ? 0 : 1),
  };
}

function samePaths(
  one: readonly string[] | undefined,
  other: readonly string[] | undefined,
): boolean {
  if (one === undefined || other === undefined) return one === other;
  return (
    one.length === other.length && one.every((path, at) => path === other[at])
  );
}

// The gate fields a read of the run reports.
function gateOf(stage: FollowedStage, reported: RunStageState): GateFields {
  // A read of an earlier pass says nothing of the gate of this one.
  if ((reported.iteration ?? 1) < (stage.iteration ?? 1)) {
    const {
      kind,
      waiting,
      waitEndsAt,
      answerOpen,
      instruction,
      outcome,
      questions,
      notePath,
    } = stage;
    return {
      ...(kind === undefined ? {} : { kind }),
      ...(waiting === undefined ? {} : { waiting }),
      ...(waitEndsAt === undefined ? {} : { waitEndsAt }),
      ...(answerOpen === undefined ? {} : { answerOpen }),
      ...(instruction === undefined ? {} : { instruction }),
      ...(outcome === undefined ? {} : { outcome }),
      ...(questions === undefined ? {} : { questions }),
      ...(notePath === undefined ? {} : { notePath }),
    };
  }
  // A read that is on a later pass says nothing of the wait of the pass before it.
  const samePass = (reported.iteration ?? 1) <= (stage.iteration ?? 1);
  const waiting = reported.waiting === true;
  // A read that gives no end keeps the one the events gave a stage that goes on waiting.
  const waitEndsAt =
    reported.waitEndsAt ??
    (waiting && stage.waiting === true && samePass
      ? stage.waitEndsAt
      : undefined);
  return {
    ...(reported.kind === undefined ? {} : { kind: reported.kind }),
    ...(waiting ? { waiting: true as const } : {}),
    ...(waitEndsAt === undefined ? {} : { waitEndsAt }),
    ...(reported.answerOpen === undefined
      ? {}
      : { answerOpen: reported.answerOpen }),
    ...(reported.instruction === undefined
      ? {}
      : { instruction: reported.instruction }),
    ...(reported.outcome === undefined ? {} : { outcome: reported.outcome }),
    ...(reported.questions === undefined
      ? {}
      : { questions: reported.questions }),
    ...(reported.notePath === undefined ? {} : { notePath: reported.notePath }),
  };
}

function sameGate(stage: FollowedStage, gate: GateFields): boolean {
  return (
    stage.kind === gate.kind &&
    stage.waiting === gate.waiting &&
    stage.waitEndsAt === gate.waitEndsAt &&
    stage.answerOpen === gate.answerOpen &&
    stage.instruction === gate.instruction &&
    stage.outcome === gate.outcome &&
    stage.notePath === gate.notePath &&
    JSON.stringify(stage.questions) === JSON.stringify(gate.questions)
  );
}

function stageWith(
  stage: FollowedStage,
  reported: RunStageState | undefined,
): FollowedStage {
  if (reported === undefined) return stage;
  // A read taken before the events says nothing new of a stage they already have: a read of an earlier pass, a read
  // that says `running` or `pending` of a stage that waits (a gate goes from `pending` to `waiting`), and a read that
  // says `waiting` of a stage that has passed or been blocked.
  if ((reported.iteration ?? 1) <= (stage.iteration ?? 1)) {
    const staleBefore =
      stage.waiting === true &&
      reported.waiting === undefined &&
      (reported.status === 'running' || reported.status === 'pending');
    const staleAfter =
      reported.waiting === true &&
      (stage.status === 'passed' || stage.status === 'blocked');
    if (staleBefore || staleAfter) return stage;
  }
  if (
    stage.waiting === true &&
    (reported.iteration ?? 1) < (stage.iteration ?? 1)
  ) {
    return stage;
  }
  const gate = gateOf(stage, reported);
  // A read with no paths does not take away the ones the events gave.
  const outputs =
    reported.status === 'passed'
      ? (reported.outputs ?? stage.outputs)
      : undefined;
  // The state leaves out pass 1 and an empty list, and the events may hold
  // more passes than a read taken before them, so the larger one is kept.
  const iteration = Math.max(reported.iteration ?? 1, stage.iteration ?? 1);
  const passes =
    (reported.passes?.length ?? 0) >= (stage.passes?.length ?? 0)
      ? reported.passes
      : stage.passes;
  const detail = reported.detail ?? stage.detail;
  if (
    reported.status === stage.status &&
    reported.reason === stage.reason &&
    samePaths(outputs, stage.outputs) &&
    iteration === (stage.iteration ?? 1) &&
    (passes?.length ?? 0) === (stage.passes?.length ?? 0) &&
    detail === stage.detail &&
    sameGate(stage, gate)
  ) {
    return stage;
  }
  return {
    name: stage.name,
    status: reported.status,
    console: stage.console,
    dropped: stage.dropped,
    ...stageTimes(stage),
    ...gate,
    ...(reported.reason === undefined ? {} : { reason: reported.reason }),
    ...(outputs === undefined ? {} : { outputs }),
    ...(reported.status === 'blocked' && detail !== undefined
      ? { detail }
      : {}),
    ...(iteration > 1 || stage.iteration !== undefined ? { iteration } : {}),
    ...(passes === undefined || passes.length === 0 ? {} : { passes }),
  };
}

function reportedWith(
  run: FollowedRun,
  state: RunState,
): readonly string[] | undefined {
  const added = state.order.filter(
    (name) => state.stages[name] !== undefined && !run.reported.includes(name),
  );
  return added.length === 0 ? undefined : [...run.reported, ...added];
}

/**
 * Folds the state of a run into what is known of it, as `applyRunEvents`
 * does with its events. Every stage the state names counts as reported, so a
 * run drawn against a file it did not use shows the states it does report
 * instead of reading as a run that reported nothing.
 *
 * This path carries no console line: `GET /api/runs/{id}` has none, so the
 * lines each stage already holds are left as they are and `next` does not
 * move. Nothing is folded in once the run has an outcome, as nothing can
 * happen to a run after it ends.
 *
 * It returns the same run when the state says nothing new, so a caller can
 * read a run again on a timer without a render for every read.
 */
export function applyRunState(run: FollowedRun, state: RunState): FollowedRun {
  if (run.outcome) return run;
  const stages = run.stages.map((stage) =>
    stageWith(stage, state.stages[stage.name]),
  );
  const changed = stages.some((stage, at) => stage !== run.stages[at]);
  const reported = reportedWith(run, state);
  const outcome = outcomeOf(state);
  if (!changed && reported === undefined && outcome === undefined) return run;
  return {
    ...run,
    ...(changed ? { stages } : {}),
    ...(reported === undefined ? {} : { reported }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(outcome !== undefined && state.finishedAt !== undefined
      ? { finishedAt: state.finishedAt }
      : {}),
  };
}
