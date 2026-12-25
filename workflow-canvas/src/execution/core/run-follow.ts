// SPDX-License-Identifier: Apache-2.0
import { UNVERIFIED_KIND } from './gate-rules';
import { timestampMs } from './timestamp';

/*
 * The event shapes of `GET /api/runs/{id}/events` in `api/openapi.yaml`,
 * narrowed to the fields this reducer reads, as `parseRunEventsAnswer` in
 * `run-client/run-events-answer.ts` reads them.
 */

/**
 * A stage moved to `running`, `passed` or `blocked`. A stage that `waiting` says is waiting for a person reads
 * as `running`, with `waiting` set.
 */
export interface StageStateEvent {
  readonly seq: number;
  readonly type: 'stage_state';
  readonly stage: string;
  readonly status: 'running' | 'passed' | 'blocked';
  /** Set when the event said `waiting`: the stage asks a person, and `status` is `running`. */
  readonly waiting?: true;
  /** With `waiting`: when the 60 minutes of the wait end, as `2026-10-24T04:12:05Z`. */
  readonly wait_ends_at?: string;
  /** Set when `status` is `blocked`. */
  readonly reason?: string;
  /** When the stage moved, as `2026-10-24T04:12:05Z`. */
  readonly at?: string;
  /**
   * The paths the stage's result reported, set only when `status` is
   * `passed`. An older server sends none.
   */
  readonly outputs?: readonly string[];
  /** With `blocked`: what blocked the stage, for a person, when the server had a line. */
  readonly detail?: string;
  /** The pass of a stage of a loop body, from 1. */
  readonly iteration?: number;
}

/** A loop sent the run back from its tail to its entry, for pass `iteration`. */
export interface LoopRepeatEvent {
  readonly seq: number;
  readonly type: 'loop_repeat';
  readonly entry: string;
  readonly tail: string;
  readonly iteration: number;
  readonly reason: string;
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
  | StageStateEvent
  | ConsoleEvent
  | LoopRepeatEvent
  | RunFinishedEvent
  | LaterEvent;

/**
 * The most console lines kept for the whole run, as the server holds at most
 * the last 1000 lines of a run. Past it the oldest line goes, whatever its
 * stage.
 */
export const CONSOLE_LINES_PER_RUN = 1000;

/**
 * Whether a console line is the result line a stage ends with, by the prefix
 * the engine looks for.
 */
export function isResultLine(text: string): boolean {
  return text.startsWith('KONDUCTOR_RESULT ');
}

// The reasons a person needs the result line itself to see what went wrong.
const RESULT_REASONS: readonly string[] = ['RESULT_INVALID', 'RESULT_FAILURE'];

/**
 * The console lines of `stage` the page shows. The result line is left out,
 * as the stage's state says what it meant, unless the stage blocked on it.
 */
export function shownLines(stage: FollowedStage): readonly ConsoleLine[] {
  const blockedOnResult =
    stage.status === 'blocked' && RESULT_REASONS.includes(stage.reason ?? '');
  return blockedOnResult
    ? stage.console
    : stage.console.filter((line) => !isResultLine(line.text));
}

/** One console line of a stage. */
export interface ConsoleLine {
  readonly n: number;
  readonly text: string;
}

/** An earlier pass of a stage of a loop body, and how it ended. */
export interface FollowedPass {
  readonly iteration: number;
  readonly status: 'passed' | 'blocked' | 'pending' | 'running';
  readonly reason?: string;
}

/** One question of a `human_input` gate: the output name and the path its answer goes to. */
export interface GateQuestion {
  readonly name: string;
  readonly path: string;
}

/**
 * What the run says of a stage that is a gate, from `GET /api/runs/{id}`: the page reads a waiting stage as
 * `running` and keeps these to draw its form.
 */
export interface GateFields {
  /** The kind of the stage. A client reads it first, because a gate has no agent. */
  readonly kind?: string;
  /** The stage asks a person. Its `status` is `running`. */
  readonly waiting?: true;
  /** When the 60 minutes of the wait end, in milliseconds since the epoch. For display only. */
  readonly waitEndsAt?: number;
  /** On a waiting stage: this server can take the answer. */
  readonly answerOpen?: boolean;
  /** On a waiting stage: the instruction of the gate. */
  readonly instruction?: string;
  /** On a waiting stage that has an `outcome`. */
  readonly outcome?: string;
  /** On a waiting `human_input` stage: one question for each output, in file order. */
  readonly questions?: readonly GateQuestion[];
  /** On a waiting `human_review` stage that declares a note path. */
  readonly notePath?: string;
}

/** Where one stage is, and the last of its console lines, oldest first. */
export interface FollowedStage extends GateFields {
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
  /** With `blocked`: what blocked the stage, when the server had a line. */
  readonly detail?: string;
  /** The pass the stage is on, from 1, for a stage of a loop body. */
  readonly iteration?: number;
  /** The earlier passes of a stage of a loop body, oldest first. */
  readonly passes?: readonly FollowedPass[];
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

function isLoopRepeat(event: RunEvent): event is LoopRepeatEvent {
  return event.type === 'loop_repeat';
}

// A repeat keeps the pass of each stage of the body, from the entry to the
// tail in run order, and sets it back to `pending` on the next pass. The
// console lines stay: their numbers go on across passes.
function repeated(run: FollowedRun, event: LoopRepeatEvent): FollowedRun {
  const names = run.stages.map(({ name }) => name);
  const from = names.indexOf(event.entry);
  const to = names.indexOf(event.tail);
  if (from < 0 || to < from) return run;
  return {
    ...run,
    stages: run.stages.map((stage, index) => {
      if (index < from || index > to) return stage;
      // A read of the run may have moved the stage to this pass already.
      if ((stage.iteration ?? 1) >= event.iteration) return stage;
      const pass: FollowedPass = {
        iteration: stage.iteration ?? 1,
        status: stage.status,
        ...(stage.reason === undefined ? {} : { reason: stage.reason }),
      };
      return {
        name: stage.name,
        status: 'pending',
        console: stage.console,
        dropped: stage.dropped,
        // Nor does it outlast the pass: the gate is read again on the next one.
        ...(stage.kind === undefined || stage.kind === UNVERIFIED_KIND
          ? {}
          : { kind: stage.kind }),
        iteration: event.iteration,
        passes: [...(stage.passes ?? []), pass],
      };
    }),
  };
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

function withLine(stage: FollowedStage, line: ConsoleLine): FollowedStage {
  const expected = (stage.console.at(-1)?.n ?? 0) + 1;
  return {
    ...stage,
    console: [...stage.console, line],
    dropped: stage.dropped || line.n !== expected,
  };
}

function withoutOldestLine(stage: FollowedStage): FollowedStage {
  return { ...stage, console: stage.console.slice(1), dropped: true };
}

function addLine(run: FollowedRun, event: ConsoleEvent): FollowedRun {
  if (!run.stages.some((stage) => stage.name === event.stage)) return run;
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

// What a read of the run gave a stage about the gate it asks, kept while the stage goes on waiting: a `waiting` event
// that comes after the read, or again, does not say it again.
function gateOfStage(stage: FollowedStage): GateFields {
  return {
    ...(stage.answerOpen === undefined ? {} : { answerOpen: stage.answerOpen }),
    ...(stage.instruction === undefined
      ? {}
      : { instruction: stage.instruction }),
    ...(stage.outcome === undefined ? {} : { outcome: stage.outcome }),
    ...(stage.questions === undefined ? {} : { questions: stage.questions }),
    ...(stage.notePath === undefined ? {} : { notePath: stage.notePath }),
  };
}

// What a `waiting` event says: the stage asks a person until `wait_ends_at`.
function waitOf(
  event: StageStateEvent,
): Pick<GateFields, 'waiting' | 'waitEndsAt'> {
  const ends =
    event.wait_ends_at === undefined
      ? undefined
      : timestampMs(event.wait_ends_at);
  return { waiting: true, ...(ends === undefined ? {} : { waitEndsAt: ends }) };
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
      ...stageTimes(stage),
      ...time,
      // `unknown` is what the server said of one wait: it does not outlast the wait.
      ...(stage.kind === undefined ||
      (stage.kind === UNVERIFIED_KIND && event.waiting !== true)
        ? {}
        : { kind: stage.kind }),
      ...(event.waiting === true
        ? {
            // What a read gave the gate holds for the same pass only.
            ...(event.iteration === undefined ||
            event.iteration === (stage.iteration ?? 1)
              ? gateOfStage(stage)
              : {}),
            ...waitOf(event),
          }
        : {}),
      ...(event.reason === undefined ? {} : { reason: event.reason }),
      ...(event.outputs === undefined ? {} : { outputs: event.outputs }),
      ...(event.detail === undefined ? {} : { detail: event.detail }),
      ...(event.iteration === undefined
        ? stage.iteration === undefined
          ? {}
          : { iteration: stage.iteration }
        : { iteration: event.iteration }),
      ...(stage.passes === undefined ? {} : { passes: stage.passes }),
    }));
  }
  if (isLoopRepeat(event)) return repeated(run, event);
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
