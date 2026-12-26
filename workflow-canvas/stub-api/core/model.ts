// SPDX-License-Identifier: Apache-2.0

/** The wire shapes of api/openapi.yaml that the core produces. */
export const DIAGNOSTIC_CODES = [
  'YAML_SYNTAX',
  'YAML_UNSUPPORTED',
  'NOT_A_MAPPING',
  'UNKNOWN_KEY',
  'DUPLICATE_KEY',
  'MISSING_KEY',
  'WRONG_TYPE',
  'INVALID_NAME',
  'RESERVED_NAME',
  'DUPLICATE_STAGE',
  'NAME_MISMATCH',
  'INVALID_VALUE',
  'UNSUPPORTED_FORMAT',
  'STAGE_KIND_MISSING',
  'STAGE_KIND_AMBIGUOUS',
  'NOT_SUPPORTED_BY_THIS_BUILD',
  'LOOP_TARGET_INVALID',
  'LOOP_OVERLAP',
  'LOOP_TOO_LONG',
  'USES_TARGET_MISSING',
  'USES_TARGET_INVALID',
  'USES_CYCLE',
  'USES_TOO_DEEP',
] as const;

export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

export interface Diagnostic {
  code: DiagnosticCode;
  severity: 'error' | 'warning' | 'info';
  file: string;
  path: string;
  line: number;
  column: number;
  end_line: number;
  end_column: number;
  message: string;
  suggestion?: string;
}

/**
 * A check of the intent: an `id` and exactly one of `file` and `run`, as the
 * contract requires. A `file` check passes when that file exists, a `run`
 * check when its command exits 0. Running one is the runner's work, not the
 * stub's. The other key is typed `never`, so a check with both kinds, or
 * with neither, does not compile.
 */
export type Check =
  | { id: string; file: string; run?: never }
  | {
      id: string;
      /** A command and its arguments, run with no shell. */
      run: string[];
      file?: never;
    };

/** Whether a check has passed: `verified` once it ran and passed, `deferred` otherwise. */
export const CHECK_STATES = ['verified', 'deferred'] as const;

export type CheckState = (typeof CHECK_STATES)[number];

/** One input of a run. Every value is a string in this release. */
export interface Param {
  type?: 'string';
  description?: string;
  default?: string;
  required?: boolean;
}

export interface Intent {
  outcome: string;
  accept?: Check[];
}

/** The key that names the kind of a stage. This build knows one. */
export type StageKind = 'agent';

/** The kind of a stage that waits for a person: the key that names it. */
export type GateKind = 'human_review' | 'human_input';

/** The lines of the text that a stage takes up, counted from 1, both included. */
export interface LineRange {
  line: number;
  end_line: number;
}

export interface Stage {
  name: string;
  kind: StageKind | GateKind;
  /** Left out for a gate, which starts no session. */
  agent?: string;
  /** The instruction of a gate, under the key that names its kind. */
  human_review?: string;
  human_input?: string;
  prompt?: string;
  prompt_file?: string;
  /** One line saying what this stage should produce. */
  outcome?: string;
  /** The files the stage must leave behind, by output name, in file order. */
  outputs?: Record<string, string>;
  /** The ids of the checks that must pass before the stage does, in file order. */
  done_when?: string[];
  /** Present, and `true`, only when a person may type to the stage while it runs. */
  typed_input?: true;
  /** The entry of the loop this stage ends. The view has each loop key the file writes. */
  on_fail?: string;
  max_iterations?: number;
  on_exhausted?: 'halt' | 'continue';
  range: LineRange;
}

/** The parsed text: the keys of the file, with `name` filled in. */
export interface WorkflowView {
  format: string;
  version: string;
  name: string;
  intent: Intent;
  params?: Record<string, Param>;
  stages: Stage[];
}

export interface CheckResult {
  errors: number;
  warnings: number;
  infos: number;
  view: WorkflowView | null;
  diagnostics: Diagnostic[];
  summary: { valid: boolean; counts: { stages: number } };
}

/** One key of a stage that a person edits, and what it takes. */
export interface StageField {
  key: string;
  type: 'name' | 'text' | 'path';
  required: boolean;
  min_length?: number;
  max_length?: number;
  pattern?: string;
  reserved?: string[];
  excludes?: string[];
}

/** The `agent` kind is always there, and a gate kind only for a build that reads its key. */
export type StageFields = Record<StageKind, StageField[]> &
  Partial<Record<GateKind, StageField[]>>;

export interface WorkflowDocument {
  name: string;
  text: string | null;
  hash: string | null;
  read_only: boolean;
  /** The stored bytes would start with no trust question. A hint, never a promise. */
  trusted: boolean;
  /** `flow view` could ask a person about the stored bytes in its terminal now. */
  can_ask_trust: boolean;
  view: WorkflowView | null;
  diagnostics: Diagnostic[];
  stage_fields: StageFields;
}

/** A workflow of the project or user folder, as `listWorkflows` lists it. */
export interface LocalWorkflow {
  name: string;
  scope: 'project' | 'user';
  path: string;
}

export interface SaveResult {
  hash: string;
  view: WorkflowView;
  diagnostics: Diagnostic[];
}

/** Why a stage is blocked. */
export const STAGE_REASONS = [
  'RESULT_MISSING',
  'RESULT_INVALID',
  'RESULT_FAILURE',
  'SESSION_FAILED',
  'TIMEOUT',
  'OUTPUT_MISSING',
  'OUTPUT_UNCHANGED',
  'CHECK_FAILED',
  'STOPPED',
  'LOOP_EXHAUSTED',
  'REJECTED',
  'NEEDS_PERSON',
] as const;

export type StageReason = (typeof STAGE_REASONS)[number];
export type StageStatus =
  'pending' | 'running' | 'waiting' | 'passed' | 'blocked';
export type RunStatus = 'running' | 'waiting' | 'passed' | 'halted';

/** One question of a `human_input` stage: an output name and the file its answer goes to. */
export interface GateQuestion {
  name: string;
  path: string;
}

export interface RunStage {
  /** The kind of the stage, which a client reads first, because a gate has no agent. */
  kind: StageKind | GateKind;
  status: StageStatus;
  /** Present when the stage is `blocked`. */
  reason?: StageReason;
  /** What blocked the stage, for a person. The stub gives it for `LOOP_EXHAUSTED`, the `TIMEOUT` of a gate and a `REJECTED` review. */
  detail?: string;
  /** The project-relative paths the stage's result reported. Empty unless the stage passed. */
  outputs: string[];
  /** The size of the stage's output file, when it kept one. */
  output_bytes?: number;
  /** Present only while the stage is running and takes typed messages. */
  input_open?: true;
  /** With `input_open`: when the stage's time limit ends. */
  input_ends_at?: string;
  /** On a gate that has waited: when its 60 minutes end. Left out for a gate that was never asked. */
  wait_ends_at?: string;
  /** On a `waiting` stage: this server can take the answer. */
  answer_open?: boolean;
  /** On a `waiting` stage: the instruction of the gate. */
  instruction?: string;
  /** On a `waiting` stage that has an `outcome`. */
  outcome?: string;
  /** On a `waiting` `human_input` stage: one question for each output, in file order. */
  questions?: GateQuestion[];
  /** On a `waiting` `human_review` stage that declares a note path. */
  note_path?: string;
  /** The current or last pass of a stage of a loop body, left out for pass 1. */
  iteration?: number;
  /** The earlier passes of a stage of a loop body, oldest first, left out when there is none. */
  passes?: StagePass[];
}

/** An earlier pass of a stage of a loop body and how it ended. */
export type StagePass =
  | { iteration: number; status: 'passed'; reason: null; detail: null }
  | {
      iteration: number;
      status: 'blocked';
      reason: StageReason;
      detail: string | null;
    };

/** One line of a stage's output file. */
export interface StageOutputRecord {
  kind: string;
  text: string;
}

/** The answer of `getStageOutput`: whole records of a stage's output file from an offset. */
export interface StageOutput {
  size: number;
  next_offset: number;
  records: StageOutputRecord[];
  /** The stage has ended, or the run has. */
  finished: boolean;
}

/** One row of the run history: a run of the root, newest first. */
export interface RunSummary {
  run_id: string;
  started_at: string;
  /** `null` while the run is `running` or `waiting`. */
  finished_at: string | null;
  harness: string;
  status: RunStatus;
  /** At most the session's goal limit, in code points. */
  goal: string;
  goal_truncated: boolean;
}

export interface Run {
  run_id: string;
  workflow: string;
  harness: string;
  /** The whole goal, where the list cuts it. */
  goal: string;
  status: RunStatus;
  started_at: string;
  finished_at: string | null;
  exit_code: number | null;
  order: string[];
  stages: Record<string, RunStage>;
  /** The state of each check of `intent.accept`, by id, with the ids sorted. */
  checks: Record<string, CheckState>;
  /** Every param value the run started with, the goal included. Only `getRun` gives it. */
  params?: Record<string, string>;
  /** The run this one resumed, for a run that `resumeRun` started. */
  resumed_from?: string;
}

/** The answer of `getRunWorkflow`: what a run started from, and whether the file moved on. */
export interface RunWorkflow {
  /** The exact text the run started from. */
  text: string;
  /**
   * The workflow in the place the run started from no longer has the bytes the
   * run started from, or is gone, or the place is not one the server knows.
   */
  changed: boolean;
}

interface EventBase {
  seq: number;
  run_id: string;
  at: string;
}

/** A stage of the run moved to a new status. */
export interface StageStateEvent extends EventBase {
  type: 'stage_state';
  stage: string;
  /** Only a `loop_repeat` moves a stage back to `pending`, so no event has it. */
  status: Exclude<StageStatus, 'pending'>;
  /** With `waiting`: when the 60 minutes of the wait end. */
  wait_ends_at?: string;
  /** Present when the status is `blocked`. */
  reason?: StageReason;
  /** With `blocked`: what blocked the stage. The stub gives it for `LOOP_EXHAUSTED`, the `TIMEOUT` of a gate and a `REJECTED` review. */
  detail?: string;
  /** Present when the status is `passed`: the paths the stage's result reported. */
  outputs?: string[];
  /** The pass of a stage of a loop body, from 1. Left out for a stage outside a body. */
  iteration?: number;
}

/** A loop sent the run back from its tail to its entry. */
export interface LoopRepeatEvent extends EventBase {
  type: 'loop_repeat';
  entry: string;
  tail: string;
  /** The number of the pass that starts. */
  iteration: number;
  reason: StageReason;
}

/**
 * One line of a stage's standard output. It is sent while the run is active
 * and for 60 seconds after `run_finished`, and never stored.
 */
export interface ConsoleEvent extends EventBase {
  type: 'console';
  stage: string;
  /** The place of the line in the stage's output, from 1. */
  n: number;
  text: string;
}

export interface RunFinishedEvent extends EventBase {
  type: 'run_finished';
  status: Exclude<RunStatus, 'running' | 'waiting'>;
  exit_code: number;
}

export type RunEvent =
  StageStateEvent | ConsoleEvent | LoopRepeatEvent | RunFinishedEvent;
