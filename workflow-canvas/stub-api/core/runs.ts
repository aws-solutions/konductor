// SPDX-License-Identifier: Apache-2.0
import type { Clock } from './clock.ts';
import { HARNESS, MAX_GOAL_CHARS } from './contract.ts';
import type {
  CheckState,
  GateKind,
  GateQuestion,
  Run,
  RunEvent,
  RunStage,
  RunSummary,
  StageReason,
} from './model.ts';
import {
  GATE_WAIT_MS,
  slotsOf,
  stagesAfter,
  timesOf,
  type GateAnswerRecord,
  type LoopPlan,
  type Slot,
  type SlotTime,
  type StageSoFar,
} from './loop-run.ts';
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

/** A stage that waits for a person, by its place in the list. */
export interface GatePlan {
  at: number;
  kind: GateKind;
  /** The instruction, which a waiting stage shows. */
  instruction: string;
  outcome?: string;
  /** The questions of a `human_input`, in file order. */
  questions?: readonly GateQuestion[];
  /** The note path of a `human_review` that declares one. */
  notePath?: string;
}

/** What a simulated run reports and how it ends. A run with no plan passes every stage. */
export interface RunPlan {
  /** The gates of the workflow. */
  gates?: readonly GatePlan[];
  /** The stage that is blocked on its first pass, by its place in the list, and why. */
  block?: { at: number; reason: StageReason };
  /** The loops of the workflow. */
  loops?: readonly LoopPlan[];
  /** A stage, by its place in the list, whose first `times` passes end with `RESULT_FAILURE`. */
  fails?: { at: number; times: number };
  /** The session a stop ended, by its place among the sessions of the run. */
  stopAt?: number;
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
  /** The sessions of the run, in order. */
  slots: Slot[];
  /** When each slot begins and ends. */
  times: SlotTime[];
  script: TimedEvent[];
  /** What people answered the gates of the run, in order. The text of an answer is never kept. */
  answers: GateAnswerRecord[];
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
    const run: StartedRun = {
      runId,
      workflow,
      startedAt,
      order,
      plan: normal,
      goal,
      ...(text === undefined ? {} : { text }),
      scope,
      inputs: [],
      answers: [],
      slots: [],
      times: [],
      script: [],
    };
    this.replan(run);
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
    run.plan = {
      ...run.plan,
      neverEnds: false,
      stopAt: Math.min(this.currentSlot(run), run.slots.length - 1),
    };
    run.endsAt = now;
    this.replan(run);
  }

  // The sessions of the run and its events, from its plan, its stop and its typed messages.
  private replan(run: StartedRun): void {
    const { plan, order } = run;
    run.slots = slotsOf({
      stages: order.length,
      from: plan.from ?? 0,
      loops: plan.loops ?? [],
      ...(plan.block === undefined ? {} : { block: plan.block }),
      ...(plan.fails === undefined ? {} : { fails: plan.fails }),
      ...(plan.stopAt === undefined ? {} : { stopAt: plan.stopAt }),
      gates: gateSet(plan),
      answers: run.answers,
    });
    run.times = timesOf(run.startedAt, this.stageMs, run.slots, run.endsAt);
    run.script = scriptOf({
      runId: run.runId,
      startedAt: run.startedAt,
      order,
      stageMs: this.stageMs,
      slots: run.slots,
      times: run.times,
      gates: gateSet(plan),
      loops: plan.loops ?? [],
      neverEnds: plan.neverEnds,
      outputs: plan.outputs,
      ...(run.endsAt === undefined ? {} : { endsAt: run.endsAt }),
      from: plan.from,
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
      this.stagesNow(run)[index]?.status !== 'running' ||
      !this.takesInput(run, stage)
    ) {
      return 'not_running';
    }
    const sent = run.inputs.filter((input) => input.stage === stage).length;
    if (sent >= MAX_TYPED_MESSAGES) return 'input_limit';
    run.inputs.push({ time: this.clock.now(), stage, text });
    this.replan(run);
    return 'sent';
  }

  /**
   * What an answer for `stage` meets: `taken` once the gate has it, or `not_waiting` when the stage is not a gate that
   * waits. The stub applies the answer at once. Only the decision is kept, never the text.
   */
  answerGate(
    runId: string,
    stage: string,
    approve: boolean,
  ): 'taken' | 'not_waiting' {
    const run = this.runs.get(runId);
    const index = run ? run.order.indexOf(stage) : -1;
    if (!run || index === -1) return 'not_waiting';
    if (this.stagesNow(run)[index]?.status !== 'waiting') {
      return 'not_waiting';
    }
    run.answers.push({ stage: index, approve, time: this.clock.now() });
    this.replan(run);
    return 'taken';
  }

  /** The gate a stage is, while it waits. */
  waitingGate(runId: string, stage: string): GatePlan | undefined {
    const run = this.runs.get(runId);
    const index = run ? run.order.indexOf(stage) : -1;
    if (!run || this.stagesNow(run)[index]?.status !== 'waiting') {
      return undefined;
    }
    return run.plan.gates?.find((gate) => gate.at === index);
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
    const scheduled = run.script.find((timed) => timed.time > this.clock.now());
    // A gate that waits has its timeout an hour away, and an answer can come at any moment, so a caller that waits for
    // the next event looks again within a second.
    const asking = this.stagesNow(run).some(
      (stage) => stage.status === 'waiting',
    );
    const next =
      scheduled && asking
        ? {
            ...scheduled,
            time: Math.min(scheduled.time, this.clock.now() + 1000),
          }
        : scheduled;
    const keepConsole =
      !finished || now < this.finishTime(run) + CONSOLE_GRACE_MS;
    const lines = happened.filter((timed) => timed.event.type === 'console');
    const kept = new Set(keepConsole ? lines.slice(-this.consoleLimit) : []);
    // The paths of a `passed` event come from the state, as on the server, which keeps none for an earlier pass.
    const stages = this.stagesNow(run);
    const served = (event: RunEvent): RunEvent =>
      event.type === 'stage_state' &&
      event.status === 'passed' &&
      event.iteration !== undefined &&
      stages[run.order.indexOf(event.stage)]?.iteration !== event.iteration
        ? { ...event, outputs: [] }
        : event;
    return {
      events: happened
        .filter((timed) => timed.event.type !== 'console' || kept.has(timed))
        .map((timed) => served(timed.event)),
      lastSeq: happened.at(-1)?.event.seq ?? 0,
      finished,
      ...(next ? { nextAt: next.time } : {}),
    };
  }

  /**
   * The text of the output file of pass `iteration` of a stage, as the run
   * keeps it now, or `undefined` when that pass kept none. Without
   * `iteration` it is the newest pass.
   */
  stageOutput(
    runId: string,
    stage: string,
    iteration?: number,
  ): { text: string; ended: boolean } | undefined {
    const run = this.runs.get(runId);
    const index = run ? run.order.indexOf(stage) : -1;
    const now = run && this.stagesNow(run)[index];
    if (!run || !now) return undefined;
    // A gate starts no session, so it has no record of one.
    if (run.plan.gates?.some((gate) => gate.at === index)) return undefined;
    const pass = iteration ?? now.iteration;
    // A stage a resume carries passed in the old run, so the new run keeps no file for its first pass.
    if (index < (run.plan.from ?? 0) && pass === 1) return undefined;
    if (pass === now.iteration) {
      const text = stageOutputText(stage, now);
      return text === undefined ? undefined : { text, ended: false };
    }
    const earlier = now.passes.find((kept) => kept.iteration === pass);
    if (!earlier) return undefined;
    const { status, reason } = earlier;
    const text = stageOutputText(stage, {
      status,
      ...(reason === null ? {} : { reason }),
    });
    return text === undefined ? undefined : { text, ended: true };
  }

  private describe(run: StartedRun): Run {
    const done = this.isDone(run);
    const states = this.stagesNow(run);
    const stages: Run['stages'] = {};
    run.order.forEach((name, index) => {
      const stage = this.runStage(run, index, states[index]);
      // A stage a resume carries passed in the old run, so the new run keeps no file for it, as on the real server.
      const carried =
        index < (run.plan.from ?? 0) && stage.iteration === undefined;
      const isGate = run.plan.gates?.some((gate) => gate.at === index);
      const kept = carried || isGate ? undefined : stageOutputText(name, stage);
      stages[name] =
        kept === undefined
          ? stage
          : { ...stage, output_bytes: new TextEncoder().encode(kept).length };
    });
    const halted = done && states.some((stage) => stage.status === 'blocked');
    return {
      run_id: run.runId,
      workflow: run.workflow,
      harness: HARNESS,
      goal: run.goal,
      status: !done
        ? states.some((stage) => stage.status === 'waiting')
          ? 'waiting'
          : 'running'
        : halted
          ? 'halted'
          : 'passed',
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

  // The stages of the run at this time, from the sessions that have ended and the one that runs.
  private stagesNow(run: StartedRun): StageSoFar[] {
    const from = run.plan.from ?? 0;
    const stages = run.order.length;
    if (run.plan.neverEnds)
      return stagesAfter(stages, from, run.slots, 0, true);
    if (this.isDone(run)) {
      return stagesAfter(stages, from, run.slots, run.slots.length, false);
    }
    return stagesAfter(stages, from, run.slots, this.currentSlot(run), true);
  }

  private runStage(
    run: StartedRun,
    index: number,
    now: StageSoFar | undefined,
  ): RunStage {
    const name = run.order[index] ?? '';
    const { status, reason, detail, iteration, passes } = now ?? {
      status: 'pending',
      iteration: 1,
      passes: [],
    };
    const gate = run.plan.gates?.find((candidate) => candidate.at === index);
    const stage: RunStage = {
      kind: gate?.kind ?? 'agent',
      status,
      ...(reason === undefined ? {} : { reason }),
      ...(detail === undefined ? {} : { detail }),
      outputs:
        status === 'passed'
          ? servedOutputs(run.plan.outputs?.[name] ?? [])
          : [],
      ...(iteration > 1 ? { iteration } : {}),
      ...(passes.length > 0 ? { passes } : {}),
    };
    if (gate) return this.gateStage(run, index, gate, stage, iteration);
    if (status !== 'running' || !this.takesInput(run, name)) return stage;
    const ends = run.times[this.currentSlot(run)]?.end ?? run.startedAt;
    return {
      ...stage,
      input_open: true,
      input_ends_at: formatTimestamp(ends),
    };
  }

  // A gate that has been asked keeps the end of its wait, and one that waits carries what its form draws from.
  private gateStage(
    run: StartedRun,
    index: number,
    gate: GatePlan,
    stage: RunStage,
    iteration: number,
  ): RunStage {
    const at = this.clock.now();
    const slot = run.slots.findIndex(
      (candidate) =>
        candidate.index === index && candidate.iteration === iteration,
    );
    const begin = run.times[slot]?.begin;
    const asked =
      stage.status !== 'pending' && begin !== undefined && begin <= at;
    const waited = asked
      ? { wait_ends_at: formatTimestamp(begin + GATE_WAIT_MS) }
      : {};
    if (stage.status !== 'waiting') return { ...stage, ...waited };
    return {
      ...stage,
      ...waited,
      answer_open: !run.plan.neverEnds,
      instruction: gate.instruction,
      ...(gate.outcome === undefined ? {} : { outcome: gate.outcome }),
      ...(gate.questions === undefined
        ? {}
        : { questions: gate.questions.map((question) => ({ ...question })) }),
      ...(gate.notePath === undefined ? {} : { note_path: gate.notePath }),
    };
  }

  // A run that never ends is another program's, which takes no message.
  private takesInput(run: StartedRun, stage: string): boolean {
    return (
      !run.plan.neverEnds && (run.plan.typedInput?.includes(stage) ?? false)
    );
  }

  // The place of the slot that runs at this time, or the number of slots when the last one has ended. A run that never ends stays in its first one.
  private currentSlot(run: StartedRun): number {
    if (run.plan.neverEnds) return 0;
    const at = this.clock.now();
    const place = run.times.findIndex((time) => at < time.end);
    return place === -1 ? run.slots.length : place;
  }

  // A run ends when its last session ends.
  private isDone(run: StartedRun): boolean {
    return !run.plan.neverEnds && this.clock.now() >= this.finishTime(run);
  }

  private finishTime(run: StartedRun): number {
    if (run.endsAt !== undefined) return run.endsAt;
    return run.times.at(-1)?.end ?? run.startedAt;
  }

  private newRunId(startedAt: number): string {
    const prefix = runIdPrefix(startedAt);
    let runId = `${prefix}-${this.suffix()}`;
    while (this.runs.has(runId)) runId = `${prefix}-${this.suffix()}`;
    return runId;
  }
}

// The places of the gates of a plan.
function gateSet(plan: RunPlan): ReadonlySet<number> {
  return new Set((plan.gates ?? []).map((gate) => gate.at));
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
