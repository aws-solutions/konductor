// SPDX-License-Identifier: Apache-2.0
import { timestampMs } from './timestamp';

/*
 * The event shapes of `GET /api/runs/{id}/events` in `api/openapi.yaml`,
 * narrowed to the fields this reducer reads, as `parseRunEventsAnswer` in
 * `run-client/run-events-answer.ts` reads them.
 */

/** A stage moved to `running`, `passed` or `blocked`. */
export interface StageStateEvent {
  readonly seq: number;
  readonly type: 'stage_state';
  readonly stage: string;
  readonly status: 'running' | 'passed' | 'blocked';
  /** Set when `status` is `blocked`. */
  readonly reason?: string;
  /** When the stage moved, as `2026-10-24T04:12:05Z`. */
  readonly at?: string;
  /**
   * The paths the stage's result reported, set only when `status` is
   * `passed`. An older server sends none.
   */
  readonly outputs?: readonly string[];
}

/**
 * Whether `value` is a `StageOutputs` of the contract: a list of paths,
 * relative to the project.
 */
export function isStageOutputs(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((path) => typeof path === 'string')
  );
}

/** One line of the standard output of a stage, live only. */
export interface ConsoleEvent {
  readonly seq: number;
  readonly type: 'console';
  readonly stage: string;
  /** The number of the line in the stage's output, from 1. */
  readonly n: number;
  readonly text: string;
}

/** The run ended. No event comes after it. */
export interface RunFinishedEvent {
  readonly seq: number;
  readonly type: 'run_finished';
  /** When the run ended, as `2026-10-24T04:12:05Z`. */
  readonly at: string;
  readonly status: 'passed' | 'halted';
  readonly exit_code: number;
}

/** An event of a type a later version of the API adds. It is skipped. */
export interface LaterEvent {
  readonly seq: number;
  readonly type: string;
}

/** One event of a run, as the API sends it. */
export type RunEvent =
  StageStateEvent | ConsoleEvent | RunFinishedEvent | LaterEvent;

/**
 * The most console lines kept for the whole run, as the server holds at most
 * the last 1000 lines of a run. Past it the oldest line goes, whatever its
 * stage.
 */
export const CONSOLE_LINES_PER_RUN = 1000;

/**
 * Whether a console line is the result line a stage ends with, by the prefix
 * the engine looks for. The page shows what the line means, not the line.
 */
export function isResultLine(text: string): boolean {
  return text.startsWith('KONDUCTOR_RESULT ');
}

/** One console line of a stage. */
export interface ConsoleLine {
  readonly n: number;
  readonly text: string;
}

/** Where one stage is, and the last of its console lines, oldest first. */
export interface FollowedStage {
  readonly name: string;
  readonly status: 'pending' | 'running' | 'passed' | 'blocked';
  readonly reason?: string;
  readonly console: readonly ConsoleLine[];
  /**
   * True once an earlier line of the stage is known not to be held: the
   * run-wide cap dropped it, or a line arrived after a gap in `n`.
   */
  readonly dropped: boolean;
  /**
   * The `n` of the last result line read for the stage. That line is not
   * held, so this keeps the line after it from reading as a gap.
   */
  readonly resultLine?: number;
  /**
   * When the stage started, in milliseconds since the epoch: the `at` of its
   * `running` event.
   */
  readonly startedAt?: number;
  /** When the stage passed or stopped the run: the `at` of that event. */
  readonly endedAt?: number;
  /**
   * The paths the stage reported when it passed. Absent for a stage that has
   * not passed, and for a run whose server does not report them.
   */
  readonly outputs?: readonly string[];
}

/** The times the events gave a stage, to carry over when it changes. */
export function stageTimes(
  stage: FollowedStage,
): Pick<FollowedStage, 'startedAt' | 'endedAt'> {
  return {
    ...(stage.startedAt === undefined ? {} : { startedAt: stage.startedAt }),
    ...(stage.endedAt === undefined ? {} : { endedAt: stage.endedAt }),
  };
}

/** How the run ended. */
export interface RunOutcome {
  readonly status: 'passed' | 'halted';
  readonly exitCode: number;
}

/** What the events read so far say about a run. */
export interface FollowedRun {
  /** The stages in run order. */
  readonly stages: readonly FollowedStage[];
  /**
   * The stages the events have named, in the order they first named them. A
   * name that `startFollowing` was not given is kept here too, which is how
   * a run read against a file it did not use shows that drift.
   */
  readonly reported: readonly string[];
  /** Set once the `run_finished` event is read. */
  readonly outcome?: RunOutcome;
  /**
   * When the run ended, in milliseconds since the epoch: the `at` of its
   * `run_finished`. Set with `outcome`, unless that `at` could not be read.
   */
  readonly finishedAt?: number;
  /** The `seq` to send as `after` next time. */
  readonly next: number;
  /** The stage of each held console line, oldest first, for the cap. */
  readonly consoleOrder: readonly string[];
}

/** A run of `order` that no event has been read for: every stage pending. */
export function startFollowing(order: readonly string[]): FollowedRun {
  return {
    stages: order.map((name) => ({
      name,
      status: 'pending',
      console: [],
      dropped: false,
    })),
    reported: [],
    next: 0,
    consoleOrder: [],
  };
}

/** Whether any event of `run` named the stage `name`. */
export function stageReported(run: FollowedRun, name: string): boolean {
  return run.reported.includes(name);
}

/**
 * The stages the events named that the run is not drawn with, in the order
 * they were first named. A run drawn from the file it ran has none; a run
 * drawn from a file saved since it ran has the stages that save took out.
 */
export function strayStages(run: FollowedRun): readonly string[] {
  return run.reported.filter(
    (name) => !run.stages.some((stage) => stage.name === name),
  );
}

function isStageState(event: RunEvent): event is StageStateEvent {
  return event.type === 'stage_state';
}

function isConsole(event: RunEvent): event is ConsoleEvent {
  return event.type === 'console';
}

function isRunFinished(event: RunEvent): event is RunFinishedEvent {
  return event.type === 'run_finished';
}

function withStage(
  run: FollowedRun,
  name: string,
  change: (stage: FollowedStage) => FollowedStage,
): FollowedRun {
  return {
    ...run,
    stages: run.stages.map((stage) =>
      stage.name === name ? change(stage) : stage,
    ),
  };
}

function afterGap(stage: FollowedStage, n: number): boolean {
  const last = Math.max(stage.console.at(-1)?.n ?? 0, stage.resultLine ?? 0);
  return n !== last + 1;
}

function withLine(stage: FollowedStage, line: ConsoleLine): FollowedStage {
  return {
    ...stage,
    console: [...stage.console, line],
    dropped: stage.dropped || afterGap(stage, line.n),
  };
}

function withoutOldestLine(stage: FollowedStage): FollowedStage {
  return { ...stage, console: stage.console.slice(1), dropped: true };
}

function addLine(run: FollowedRun, event: ConsoleEvent): FollowedRun {
  if (!run.stages.some((stage) => stage.name === event.stage)) return run;
  if (isResultLine(event.text)) {
    return withStage(run, event.stage, (stage) => ({
      ...stage,
      dropped: stage.dropped || afterGap(stage, event.n),
      resultLine: event.n,
    }));
  }
  const added = withStage(
    { ...run, consoleOrder: [...run.consoleOrder, event.stage] },
    event.stage,
    (stage) => withLine(stage, { n: event.n, text: event.text }),
  );
  if (added.consoleOrder.length <= CONSOLE_LINES_PER_RUN) return added;
  const [oldest, ...rest] = added.consoleOrder;
  return withStage(
    { ...added, consoleOrder: rest },
    oldest!,
    withoutOldestLine,
  );
}

function withReported(run: FollowedRun, name: string): FollowedRun {
  return run.reported.includes(name)
    ? run
    : { ...run, reported: [...run.reported, name] };
}

function applyOne(run: FollowedRun, event: RunEvent): FollowedRun {
  if (isStageState(event)) {
    const at = event.at === undefined ? undefined : timestampMs(event.at);
    const time =
      at === undefined
        ? {}
        : event.status === 'running'
          ? { startedAt: at }
          : { endedAt: at };
    return withStage(withReported(run, event.stage), event.stage, (stage) => ({
      name: stage.name,
      status: event.status,
      console: stage.console,
      dropped: stage.dropped,
      ...(stage.resultLine === undefined
        ? {}
        : { resultLine: stage.resultLine }),
      ...stageTimes(stage),
      ...time,
      ...(event.reason === undefined ? {} : { reason: event.reason }),
      ...(event.outputs === undefined ? {} : { outputs: event.outputs }),
    }));
  }
  if (isConsole(event)) return addLine(withReported(run, event.stage), event);
  if (isRunFinished(event)) {
    const finishedAt = timestampMs(event.at);
    return {
      ...run,
      outcome: { status: event.status, exitCode: event.exit_code },
      ...(finishedAt === undefined ? {} : { finishedAt }),
    };
  }
  return run;
}

/**
 * Applies `events`, in `seq` order, to what is known of the run. An event
 * whose `seq` is not above `next` was read before and is dropped, so a call
 * that resumes from an earlier `after` changes nothing twice. A `seq` may be
 * skipped when a finished run is read after the server's 60-second grace for
 * console lines, or after the server restarts. An event of an unknown type,
 * or one after the end of the run, moves `next` and changes nothing else. An
 * event for a stage the run does not have moves `next` and names the stage in
 * `reported`, so a run drawn from a file that no longer has that stage can
 * say so.
 */
export function applyRunEvents(
  run: FollowedRun,
  events: readonly RunEvent[],
): FollowedRun {
  let state = run;
  for (const event of events) {
    if (event.seq <= state.next) continue;
    const applied = state.outcome ? state : applyOne(state, event);
    state = { ...applied, next: event.seq };
  }
  return state;
}
