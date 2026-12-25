// SPDX-License-Identifier: Apache-2.0
// The parts of api/openapi.yaml that the page reads.

/** The harnesses that the contract names. `fake` is for tests only. */
export type KnownHarness =
  'kiro-cli' | 'claude' | 'kiro-cli-acp' | 'claude-acp' | 'fake';

/**
 * The program that runs the agent of each agent stage: one the contract names, or any
 * other that a newer server adds, as the contract lets a response enum gain
 * values. The page only shows it, as it is, and offers no way to pick one.
 */
export type Harness = KnownHarness | (string & {});

/** What `POST /api/session` returns. */
export interface Session {
  token: string;
  /** The recipe the server opened on; left out when no workflow is open (contract 1.30.0). */
  root?: string;
  harness: Harness;
  /** The major version of the API. */
  apiVersion: number;
  /**
   * The `operationId` of every operation this server serves. It is left out
   * for a reply that carries no list; `api/capabilities.ts` says what the
   * page makes of that.
   */
  capabilities?: readonly string[];
  /** The project folder, home shown as `~`; left out by a server that has none or names none. */
  projectRoot?: string;
}

/**
 * The key of the file that names the kind of a stage: `agent`, or any other
 * that a newer server adds. The page draws a kind it does not know as a plain
 * stage.
 */
export type StageKind = 'agent' | (string & {});

/** The kinds of a stage that waits for a person: the key of the file that names each. */
export type GateKind = 'human_review' | 'human_input';

/**
 * The instruction of a gate: the text under the key that names its kind. `undefined` means the file has no text under
 * that key, and for any stage that is not a gate. An empty text is a key with an empty value. The parsers of a reply
 * refuse a value that is neither text nor absent, as a reply the page does not understand, so a value that reaches this
 * is text or absent. Every reader and writer of an instruction in the page goes through this and
 * {@link withInstruction}, so "no text" is always absent and never the empty text.
 */
export function instructionOf(stage: {
  readonly kind?: unknown;
  readonly human_review?: unknown;
  readonly human_input?: unknown;
}): string | undefined {
  const value =
    stage.kind === 'human_review'
      ? stage.human_review
      : stage.kind === 'human_input'
        ? stage.human_input
        : undefined;
  return typeof value === 'string' ? value : undefined;
}

/** The key of a gate's instruction, to spread into a stage: nothing when the instruction is absent. */
export function withInstruction(
  kind: GateKind,
  instruction: string | undefined,
): Partial<Record<GateKind, string>> {
  return instruction === undefined ? {} : { [kind]: instruction };
}

/** The kind of a stage that waits for a person, or `undefined` for an agent stage. */
export function gateKindOf(
  stage: Partial<Pick<StageView, 'kind'>>,
): GateKind | undefined {
  return stage.kind !== undefined && isGate(stage.kind)
    ? stage.kind
    : undefined;
}

/** Whether a stage kind is one that waits for a person. */
export function isGate(kind: StageKind): kind is GateKind {
  return kind === 'human_review' || kind === 'human_input';
}

/** The lines of the workflow text that a stage takes up, counted from 1, both included. */
export interface LineRange {
  line: number;
  end_line: number;
}

/** One unit of work in a workflow view. */
export interface StageView {
  name: string;
  kind: StageKind;
  /** The agent of an agent stage; a gate has none, so it is the empty text. */
  agent: string;
  /** The instruction of a gate, under the key that names its kind. */
  human_review?: string;
  human_input?: string;
  outcome?: string;
  prompt?: string;
  prompt_file?: string;
  /** Output files declared by name, in source order. */
  outputs?: Record<string, string>;
  /** Acceptance-check ids that must pass before this stage completes. */
  done_when?: string[];
  /** Set only when the file turns typed messages on for the stage. */
  typed_input?: true;
  /** The stage the run goes back to when this one fails; set only when the file has it. */
  on_fail?: string;
  /** The most passes of the loop; set only when the file has it. */
  max_iterations?: number;
  /** What the run does when the last pass fails; set only when the file has it. */
  on_exhausted?: OnExhausted;
  range: LineRange;
}

/** What a run does when the last pass of a loop fails. */
export type OnExhausted = 'halt' | 'continue';

/** The loop keys of a stage, as the file writes them. */
export type LoopKeys = Pick<
  StageView,
  'on_fail' | 'max_iterations' | 'on_exhausted'
>;

/** The keys of a stage that the editor reads and writes. */
export type StageKeys = Pick<
  StageView,
  | 'name'
  | 'agent'
  | 'outputs'
  | 'done_when'
  | 'on_fail'
  | 'max_iterations'
  | 'on_exhausted'
> &
  /** A stage that waits for a person has its kind and its instruction, under the key that names the kind. */
  Partial<Pick<StageView, 'kind' | 'human_review' | 'human_input'>>;

/** One parameter declaration in a workflow file. */
export interface ParamView {
  type?: string;
  description?: string;
  default?: string;
  required?: boolean;
}

/** The `goal` parameter uses description and default only. */
export type GoalParamView = Pick<ParamView, 'description' | 'default'>;

/** One editable acceptance check. */
export type EditableCheck =
  | {
      readonly id: string;
      readonly file: string;
      readonly run?: never;
    }
  | {
      readonly id: string;
      readonly run: readonly string[];
      readonly file?: never;
    };

/** The parsed workflow, ready to draw. */
export interface WorkflowView {
  name: string;
  intent: { outcome: string; accept?: EditableCheck[] };
  /** The params of the file, in declaration order. */
  params?: Record<string, ParamView>;
  stages: StageView[];
}

/**
 * A check of `intent.accept`, which says whether the run met its intent. A
 * check has exactly one of `file` and `run`, so the key that is there names
 * the kind. The state of each one comes from a run, not from the file.
 */
export interface CheckDeclaration {
  readonly id: string;
  /** Whether the check reads a file or runs a command. */
  readonly kind: 'file' | 'run';
}

/** The checks a workflow declares, and which stage waits for each. */
export interface WorkflowChecks {
  /** The checks of `intent.accept`, in the order of the file. */
  readonly declared: readonly CheckDeclaration[];
  /** The check ids a stage's `done_when` names, by stage name. */
  readonly doneWhen: Readonly<Record<string, readonly string[]>>;
}

/** How serious a finding of the check is. */
export type Severity = 'error' | 'warning' | 'info';

/** A problem the server found in the workflow text. */
export interface DiagnosticView {
  message: string;
  /** The line in the text, counted from 1; `undefined` when the reply has none. */
  line: number | undefined;
  /**
   * The key path of the finding, such as `stages.write.agent` or
   * `stages[1].name`; the empty string for the whole text.
   */
  path: string;
  /** A severity this page does not know counts as `error`. */
  severity: Severity;
}

/** One key of a stage that a client may edit, and what it takes. */
export interface StageField {
  key: string;
  /** `name`, `text` or `path`. A type a later version adds is shown as text. */
  type: string;
  required: boolean;
  min_length?: number;
  max_length?: number;
  /** A regular expression that the whole value matches. */
  pattern?: string;
  /** Values the key may not take. */
  reserved?: string[];
  /** Keys that a stage may not have together with this one. */
  excludes?: string[];
}

/** The editable keys of a stage, for each kind of stage the page knows. */
export interface StageFields {
  agent: StageField[];
  /** The kinds of a build that reads the gate keys; a build below slice 5 sends neither. */
  human_review?: StageField[];
  human_input?: StageField[];
}

/** A recipe of the project or user folder, as `GET /api/workflows` lists it. */
export interface LocalRecipe {
  name: string;
  scope: 'project' | 'user';
  /** The file, home shown as `~`. */
  path: string;
}

/** One row in the shipped workflow library. */
export interface LibraryEntry {
  name: string;
  title: string;
  summary: string;
  status: 'ready' | 'planned';
  waits?: string;
}

/**
 * What a document says of trust for its stored bytes, as the server read it
 * when it answered (contract 1.39.0). It is a hint for the page's own
 * explanation and never a promise: `POST /api/run` decides again. `hash` is
 * the `hash` of the document it was read with, so a hint held with a document
 * whose hash has since changed can be told from one that still describes it.
 */
export interface TrustHint {
  /** The stored bytes would start with no trust question. */
  readonly trusted: boolean;
  /** `flow view` could ask a person about them in its terminal now. */
  readonly canAsk: boolean;
  readonly hash: string | null;
}

/** What `GET /api/workflow` returns. */
export interface WorkflowDocument {
  name: string;
  /** `null` when the file does not exist yet. */
  text: string | null;
  /** The hash to send back as `base_hash`; `null` when there is no file. */
  hash: string | null;
  /**
   * Absent when the server leaves `trusted` or `can_ask_trust` out, as one
   * before contract 1.39.0 does. Absent means unknown, never trusted.
   */
  trust?: TrustHint;
  /** True when the file cannot be saved. */
  readOnly: boolean;
  /** `null` when there is no text or the text has errors. */
  view: WorkflowView | null;
  diagnostics: DiagnosticView[];
  stageFields: StageFields;
}

/** What `PUT /api/workflow` returns: the file as it was written. */
export interface SaveResult {
  hash: string;
  view: WorkflowView;
  diagnostics: DiagnosticView[];
}

/** What `POST /api/validate` returns. */
export interface CheckResult {
  /** `null` when the text has errors. */
  view: WorkflowView | null;
  diagnostics: DiagnosticView[];
}

/** How a run as a whole is going. `halted` means a stage failed. */
export type RunStatus = 'running' | 'passed' | 'halted';

/** One run in `GET /api/runs`, with the key names of the contract. */
export interface RunSummary {
  run_id: string;
  /** A UTC time to the whole second, such as `2026-10-24T04:12:05Z`. */
  started_at: string;
  status: RunStatus;
  /** May be empty, for a run that took a workflow's empty default goal. */
  goal: string;
  /** True when the server cut `goal`. */
  goal_truncated: boolean;
}

/** One line of a stage's output file. */
export interface StageOutputRecord {
  /** `prompt`, `final`, `stderr`, `note` or `cut`, or a kind of a later server, which is shown as plain text. */
  kind: string;
  text: string;
}

/** What `GET /api/runs/{id}/stages/{stage}/output` returns: whole records from an offset. */
export interface StageOutput {
  /** The size of the file in bytes. */
  size: number;
  /** Where the next read begins. */
  nextOffset: number;
  records: StageOutputRecord[];
  /** The stage has ended, or the run has, so the file will not grow. */
  finished: boolean;
}
