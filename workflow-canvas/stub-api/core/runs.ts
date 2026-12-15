// SPDX-License-Identifier: Apache-2.0
import type { Clock } from './clock.ts';
import { HARNESS, MAX_GOAL_CHARS } from './contract.ts';
import type {
  CheckState,
  Run,
  RunEvent,
  RunStage,
  RunSummary,
  StageReason,
} from './model.ts';
import { scriptOf, type TimedEvent, type TypedInput } from './run-events.ts';
import { servedOutputs } from './served-outputs.ts';
import { stageOutputText } from './stage-output.ts';
import { formatTimestamp, runIdPrefix } from './timestamp.ts';

/** How long each simulated stage takes. */
export const DEFAULT_STAGE_MS = 3000;
/** How long a finished run keeps its console lines, as the contract says. */
export const CONSOLE_GRACE_MS = 60_000;
/** The most console lines of a run that are kept, the latest ones. */
export const MAX_CONSOLE_LINES = 1000;

/**
 * The checks of `intent.accept` as a run reports them: every id the workflow
 * declares, and the ids each stage's `done_when` names.
 */
export interface RunChecks {
  /** Every check id of `intent.accept`, so the run reports each one. */
  readonly ids: readonly string[];
  /** The check ids a stage's `done_when` names, by stage name. */
  readonly doneWhen: Readonly<Record<string, readonly string[]>>;
}

/** What a simulated run reports and how it ends. A run with no plan passes every stage. */
export interface RunPlan {
  /** The stage that is blocked, by its place in the list, and why. */
  block?: { at: number; reason: StageReason };
  /** The run never ends, as when another program holds it. */
  neverEnds?: boolean;
  /**
   * An output a stage leaves unwritten. The simulator writes the files a
   * stage declares, so this is how a caller asks for the case the runner
   * blocks: the first stage with an unwritten output is `OUTPUT_MISSING`.
   */
  unwritten?: { stage: string; output: string };
  /** The checks of the workflow. A run without them reports none. */
  checks?: RunChecks;
  /** The paths each stage declares, by stage name, in file order. A stage that passes reports all of them. */
  outputs?: Readonly<Record<string, readonly string[]>>;
  /**
   * The first stage that runs, for a resumed run. The stages before it pass
   * at the start, with no time of their own.
   */
  from?: number;
  /** The run a resumed run picked up. */
  resumedFrom?: string;
  /**
   * The stages whose recipe turns typed messages on. The stub takes them as
   * the `claude` harness would, whatever harness it names.
   */
  typedInput?: readonly string[];
}

/** The most typed messages one stage takes, as the real server counts its turns. */
export const MAX_TYPED_MESSAGES = 20;

interface StartedRun {
  runId: string;
  workflow: string;
  startedAt: number;
  order: string[];
  plan: RunPlan;
  goal: string;
  /** The text the run started from. A run of another program keeps none. */
  text?: string;
  /**
   * Where the workflow was found: `project`, `user` or `shipped`. A word that
   * is none of them stands for a place of a later build.
   */
  scope: string;
  script: TimedEvent[];
  /** When a stop ended the run, which is in the middle of a stage and not at the end of one. */
  endsAt?: number;
  /** The typed messages, in the order they came. */
  inputs: TypedInput[];
}

/** The events of a run that have happened by now. */
export interface EventsSoFar {
  /**
   * In order. Console lines are live only: a run keeps them, at most the last
   * `consoleLimit`, until `CONSOLE_GRACE_MS` after it finished.
   */
  events: RunEvent[];
  /** The highest `seq` the run has given out, console lines included. */
  lastSeq: number;
  finished: boolean;
  /** When the next event happens, while the run has one to come. */
  nextAt?: number;
}

export interface RunSimulatorOptions {
  clock: Clock;
  /** Five characters from `a-z0-9`, for the end of a run id. */
  suffix: () => string;
  stageMs?: number;
  /** The most console lines kept per run. The default is `MAX_CONSOLE_LINES`. */
  consoleLimit?: number;
}

/**
 * Fakes runs without running anything: each read works out the state from the
 * clock, with stages of `stageMs`. A stage passes unless the plan blocks it.
 */
export class RunSimulator {
  private readonly clock: Clock;
  private readonly suffix: () => string;
  private readonly stageMs: number;
  private readonly consoleLimit: number;
  private readonly runs = new Map<string, StartedRun>();
  private latest: StartedRun | undefined;

  constructor(options: RunSimulatorOptions) {
    this.clock = options.clock;
    this.suffix = options.suffix;
    this.stageMs = options.stageMs ?? DEFAULT_STAGE_MS;
    this.consoleLimit = options.consoleLimit ?? MAX_CONSOLE_LINES;
  }

  /** The id of the run that has not finished yet, if there is one. */
  activeRunId(): string | undefined {
    const run = this.latest;
    return run && !this.isDone(run) ? run.runId : undefined;
  }

  start(
    workflow: string,
    stageNames: readonly string[],
    goal: string,
    plan: RunPlan = {},
    text?: string,
    scope = 'project',
  ): string {
    const startedAt = this.clock.now();
    const runId = this.newRunId(startedAt);
    const order = [...stageNames];
    const normal = normalized(plan, order);
    const run = {
      runId,
      workflow,
      startedAt,
      order,
      plan: normal,
      goal,
      ...(text === undefined ? {} : { text }),
      scope,
      inputs: [],
      script: scriptOf({
        runId,
        startedAt,
        order,
        stageMs: this.stageMs,
        block: normal.block,
        neverEnds: normal.neverEnds,
        outputs: normal.outputs,
        from: normal.from,
      }),
    };
    this.runs.set(run.runId, run);
    this.latest = run;
    return run.runId;
  }

  /**
   * Ends a run that has not finished: the stage it is in is blocked with `STOPPED`, at once, and the stages after it
   * stay pending. The real server ends a stage a moment after the request, and a stub has no process to end.
   */
  stop(runId: string): void {
    const run = this.runs.get(runId);
    if (!run || this.isDone(run)) return;
    const now = this.clock.now();
    const elapsed = Math.max(0, now - run.startedAt);
    const current = this.currentStage(run, elapsed);
    run.plan = {
      ...run.plan,
      neverEnds: false,
      block: { at: Math.min(current, run.order.length - 1), reason: 'STOPPED' },
    };
    run.endsAt = now;
    run.script = scriptOf({
      runId,
      startedAt: run.startedAt,
      order: run.order,
      stageMs: this.stageMs,
      block: run.plan.block,
      endsAt: now,
      from: run.plan.from,
      inputs: run.inputs,
    });
  }

  /**
   * What a typed message for `stage` meets: `sent` once it is in the run's
   * output, or why it was not taken. The stub has no agent turn to wait for,
   * so a message it takes is sent at once, with none queued ahead of it.
   */
  typeInput(
    runId: string,
    stage: string,
    text: string,
  ): 'sent' | 'not_running' | 'input_limit' {
    const run = this.runs.get(runId);
    const index = run ? run.order.indexOf(stage) : -1;
    if (!run || index === -1) return 'not_running';
    // A stage the recipe leaves off runs as the `fake` harness does, which
    // opens no stage for typed input.
    if (
      this.stageState(run, index, this.isDone(run)).status !== 'running' ||
      !this.takesInput(run, stage)
    ) {
      return 'not_running';
    }
    const sent = run.inputs.filter((input) => input.stage === stage).length;
    if (sent >= MAX_TYPED_MESSAGES) return 'input_limit';
    run.inputs.push({ time: this.clock.now(), stage, text });
    run.script = scriptOf({
      runId,
      startedAt: run.startedAt,
      order: run.order,
      stageMs: this.stageMs,
      block: run.plan.block,
      neverEnds: run.plan.neverEnds,
      outputs: run.plan.outputs,
      ...(run.endsAt === undefined ? {} : { endsAt: run.endsAt }),
      from: run.plan.from,
      inputs: run.inputs,
    });
    return 'sent';
  }

  /** The runs of `workflow` so far, newest first, at most `limit` of them. */
  list(workflow: string, limit: number): RunSummary[] {
    return [...this.runs.values()]
      .filter((run) => run.workflow === workflow)
      .reverse()
      .slice(0, limit)
      .map((run) => {
        const { status, finished_at, harness } = this.describe(run);
        return {
          run_id: run.runId,
          started_at: formatTimestamp(run.startedAt),
          finished_at,
          harness,
          status,
          ...cappedGoal(run.goal),
        };
      });
  }

  /** The text a run started from, when it kept one. */
  workflowText(runId: string): string | undefined {
    return this.runs.get(runId)?.text;
  }

  /** Where the workflow of a run was found. */
  scopeOf(runId: string): string | undefined {
    return this.runs.get(runId)?.scope;
  }

  get(runId: string): Run | undefined {
    const run = this.runs.get(runId);
    return run && this.describe(run);
  }

  events(runId: string): EventsSoFar | undefined {
    const run = this.runs.get(runId);
    if (!run) return undefined;
    const now = this.clock.now();
    const happened = run.script.filter((timed) => timed.time <= now);
    const finished = this.isDone(run);
    const next = run.script.find((timed) => timed.time > now);
    const keepConsole =
      !finished || now < this.finishTime(run) + CONSOLE_GRACE_MS;
    const lines = happened.filter((timed) => timed.event.type === 'console');
    const kept = new Set(keepConsole ? lines.slice(-this.consoleLimit) : []);
    return {
      events: happened
        .filter((timed) => timed.event.type !== 'console' || kept.has(timed))
        .map((timed) => timed.event),
      lastSeq: happened.at(-1)?.event.seq ?? 0,
      finished,
      ...(next ? { nextAt: next.time } : {}),
    };
  }

  private describe(run: StartedRun): Run {
    const done = this.isDone(run);
    const stages: Run['stages'] = {};
    run.order.forEach((name, index) => {
      const stage = this.stageState(run, index, done);
      // A stage a resume carries passed in the old run, so the new run keeps no file for it, as on the real server.
      const carried = index < (run.plan.from ?? 0);
      const kept = carried ? undefined : stageOutputText(name, stage);
      stages[name] =
        kept === undefined
          ? stage
          : { ...stage, output_bytes: new TextEncoder().encode(kept).length };
    });
    const halted = done && run.plan.block !== undefined;
    return {
      run_id: run.runId,
      workflow: run.workflow,
      harness: HARNESS,
      goal: run.goal,
      status: !done ? 'running' : halted ? 'halted' : 'passed',
      started_at: formatTimestamp(run.startedAt),
      finished_at: done ? formatTimestamp(this.finishTime(run)) : null,
      exit_code: !done ? null : halted ? 1 : 0,
      order: [...run.order],
      stages,
      checks: checkStates(run.plan.checks, stages),
      ...(run.plan.resumedFrom === undefined
        ? {}
        : { resumed_from: run.plan.resumedFrom }),
    };
  }

  private stageState(run: StartedRun, index: number, done: boolean): RunStage {
    const { block } = run.plan;
    const passed = (): RunStage => ({
      status: 'passed',
      outputs: servedOutputs(run.plan.outputs?.[run.order[index] ?? ''] ?? []),
    });
    if (done && block) {
      if (index < block.at) return passed();
      if (index === block.at)
        return { status: 'blocked', reason: block.reason, outputs: [] };
      return { status: 'pending', outputs: [] };
    }
    if (done) return passed();
    const elapsed = Math.max(0, this.clock.now() - run.startedAt);
    const current = this.currentStage(run, elapsed);
    if (index < current) return passed();
    if (index !== current) return { status: 'pending', outputs: [] };
    const stage = run.order[index] ?? '';
    return this.takesInput(run, stage)
      ? {
          status: 'running',
          outputs: [],
          input_open: true,
          input_ends_at: formatTimestamp(
            run.startedAt + (index + 1) * this.stageMs,
          ),
        }
      : { status: 'running', outputs: [] };
  }

  // A run that never ends is another program's, which takes no message.
  private takesInput(run: StartedRun, stage: string): boolean {
    return (
      !run.plan.neverEnds && (run.plan.typedInput?.includes(stage) ?? false)
    );
  }

  // A run that never ends stays in its first stage that runs.
  private currentStage(run: StartedRun, elapsed: number): number {
    const from = run.plan.from ?? 0;
    return run.plan.neverEnds
      ? from
      : from + Math.floor(elapsed / this.stageMs);
  }

  // A run ends when its last timed stage ends: the blocked one, or the last.
  private isDone(run: StartedRun): boolean {
    return !run.plan.neverEnds && this.clock.now() >= this.finishTime(run);
  }

  private finishTime(run: StartedRun): number {
    if (run.endsAt !== undefined) return run.endsAt;
    const timed = (run.plan.block?.at ?? run.order.length - 1) + 1;
    return run.startedAt + (timed - (run.plan.from ?? 0)) * this.stageMs;
  }

  private newRunId(startedAt: number): string {
    const prefix = runIdPrefix(startedAt);
    let runId = `${prefix}-${this.suffix()}`;
    while (this.runs.has(runId)) runId = `${prefix}-${this.suffix()}`;
    return runId;
  }
}

// The list carries at most the session's goal limit, cut between code points.
/*
 * The state of each check the workflow declares, with the ids sorted, as the
 * run state the runner keeps has them. A check is `verified` once the server
 * has run it, and the runner runs a stage's `done_when` checks when that
 * stage passes, so a check named by a stage that has passed is verified here.
 * Every other one waits for a verify pass, so it is `deferred`.
 */
function checkStates(
  checks: RunChecks | undefined,
  stages: Run['stages'],
): Run['checks'] {
  if (!checks) return {};
  const ran = new Set(
    Object.entries(checks.doneWhen)
      .filter(([stage]) => stages[stage]?.status === 'passed')
      .flatMap(([, named]) => named),
  );
  const sorted = [...checks.ids].sort();
  return Object.fromEntries(
    sorted.map((id): [string, CheckState] => [
      id,
      ran.has(id) ? 'verified' : 'deferred',
    ]),
  );
}

function cappedGoal(goal: string): Pick<RunSummary, 'goal' | 'goal_truncated'> {
  const chars = [...goal];
  const goal_truncated = chars.length > MAX_GOAL_CHARS;
  const kept = goal_truncated ? chars.slice(0, MAX_GOAL_CHARS).join('') : goal;
  return { goal: kept, goal_truncated };
}

// An output a stage did not write blocks that stage, which is what the runner
// does when a declared file is not there. A blocked stage past the end of the
// list is the last one.
function normalized(plan: RunPlan, order: readonly string[]): RunPlan {
  const withBlock = plan.block ? plan : blockForUnwritten(plan, order);
  const { block } = withBlock;
  if (!block) return withBlock;
  return {
    ...withBlock,
    block: { ...block, at: Math.min(block.at, order.length - 1) },
  };
}

function blockForUnwritten(plan: RunPlan, order: readonly string[]): RunPlan {
  const at = plan.unwritten ? order.indexOf(plan.unwritten.stage) : -1;
  if (at === -1) return plan;
  return { ...plan, block: { at, reason: 'OUTPUT_MISSING' } };
}
