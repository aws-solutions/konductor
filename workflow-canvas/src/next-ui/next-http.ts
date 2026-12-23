// SPDX-License-Identifier: Apache-2.0
import { ApiError, canRetryStatus } from '../api/api';
import { isGate } from '../api/types';
import { bodyOf, withTimeout } from '../api/http-api';
import {
  BAD_REPLY,
  errorCodeOf,
  errorFixOf,
  errorMessageOf,
  errorRunIdOf,
  isHarness,
  isObject,
  parseIntent,
  errorReasonOf,
  parseRunResumed,
  parseRunStarted,
  parseStageOutput,
  parseWorkflowDocument,
} from '../api/parse';
import type {
  LibraryEntry,
  LocalRecipe,
  TrustHint,
  WorkflowDocument,
} from '../api/types';
import {
  parseWorkflowExtras,
  type WorkflowExtras,
} from '../api/workflow-extras';
import { OUTCOME_LONGEST } from '../designer/core/outcome-text';
import type { AgentOption } from '../designer-view/field-rules';
import type { CheckAnswer, ValidateRequest } from '../designer-view/yaml-draft';
import {
  RunAlreadyActive,
  RunNeedsTrust,
  RunStartUnsure,
} from '../execution/core/ports';
import type { RunSummaryRow } from '../execution/core/run-history';
import {
  isStageOutputs,
  type GateFields,
  type GateQuestion,
} from '../execution/core/run-follow';
import type { ReadEvents } from '../run-client/follow-run-events';
import type { ReadRunWorkflow, RunWorkflowAnswer } from '../run-view/run-copy';
import type { StopRun } from '../run-view/run-stop';
import type { ResumeRun } from '../runs-view/run-resume';
import type { SendStageInput } from '../execution/core/stage-input';
import type { AnswerStage } from '../execution/core/gate-answer';
import { runEventsPath } from '../run-client/follow-run-events';
import type { ReadRunState } from '../run-client/poll-run';
import type { CheckStates, ReadChecks } from '../execution/core/run-checks';
import type { RunStageState, RunState } from '../execution/core/run-state';
import type {
  ReadRunHarness,
  ReadRunParams,
} from '../execution/core/runs-place';
import type { ReadStageOutput } from '../execution/core/stage-output';
import { timestampMs } from '../execution/core/timestamp';
import type { RunParams } from '../run-view/run-params';
import type { ListRuns } from '../run-view/use-run-history';

/*
 * The calls of the views, apart from the API client of `api/http-api.ts`: the
 * extra fields of the workflow, the agents, the Library, its copies and new
 * workflows, the past runs, the events and the state of a run, the start of a
 * run with its params and the ask to stop it, the state of the run's checks,
 * the harness a run used, the output a stage kept and a check of a text that
 * keeps the lines of each stage. They talk to the relative `/api`, as the
 * client does, so the page and the server share one origin. All but the long
 * poll of the events carry the transport and the error reading of
 * `api/http-api.ts` and `api/parse.ts`, so an error of these calls says what to
 * do about it in the same words; the follower reads the long poll itself.
 */

type Fetch = typeof fetch;

const UNREACHABLE =
  'The server did not answer. Check that it is still running.';

const NO_SESSION =
  'The page has no session with the server. Reload it with a fresh launch address.';

const SESSION_UNKNOWN =
  'The server no longer knows this session. It may have been started again. Start `flow view` again and open the address it prints. An address works once.';

/**
 * Internal code for a call that moves the session root, a copy or a create,
 * whose committed root cannot be confirmed. It is made here and never sent.
 */
export const ROOT_UNCERTAIN_CODE = 'root_uncertain';
const COPY_UNCERTAIN =
  "The copy may have been created, but the server's current recipe could not be confirmed. Reload the page before editing or running anything.";
const CREATE_UNCERTAIN =
  "The recipe may have been created, but the server's current recipe could not be confirmed. Reload the page before editing or running anything.";
const OPEN_UNCERTAIN =
  "The recipe may have been opened, but the server's current recipe could not be confirmed. Reload the page before editing or running anything.";

/** The status that says the server no longer knows the session. */
const SESSION_LOST_STATUS = 401;

const RUN_ACCEPTED_UNREADABLE =
  'The server accepted the run, but its reply could not be read. The run may have started.';

// The server names the run it already has in its 409, so the view can follow
// that one instead of starting another.
function activeRunOf(error: unknown): RunAlreadyActive | undefined {
  return error instanceof ApiError &&
    error.code === 'already_running' &&
    error.runId !== undefined
    ? new RunAlreadyActive(error.message, error.runId)
    : undefined;
}

// A refusal for trust that names the command: `trust_required`, and
// `trust_declined` from a server that sends its `fix`. An older server's
// `trust_declined` has no `fix`, so it stays a plain failure of the start.
function trustNeededOf(error: unknown): RunNeedsTrust | undefined {
  if (!(error instanceof ApiError) || error.fix === undefined) {
    return undefined;
  }
  if (error.code === 'trust_required') {
    return new RunNeedsTrust(error.message, error.fix, false, error.reason);
  }
  return error.code === 'trust_declined'
    ? new RunNeedsTrust(error.message, error.fix, true, error.reason)
    : undefined;
}

// No answer at all: the server may have taken the run, so the view offers a
// reload rather than a second start.
function startUnsureOf(error: unknown): RunStartUnsure | undefined {
  return error instanceof ApiError && error.status === 0
    ? new RunStartUnsure(error.message)
    : undefined;
}

/**
 * A ready shipped workflow opened read-only, with its inputs read from the
 * same answer, so the recipe drawn and the recipe run are one text.
 */
export interface LibraryDocument extends WorkflowDocument {
  readonly extras: WorkflowExtras;
}

/** How long one of these calls may take before the page gives up on it. */
export const NEXT_REQUEST_TIMEOUT_MS = 15_000;

/** The calls that the Design, Run and Library views make beyond the session's own. */
export interface NextPorts {
  /** Reads the `kind`, `range`, `stage_fields` and default goal of the workflow. */
  readonly loadExtras: (signal?: AbortSignal) => Promise<WorkflowExtras>;
  /** The agents a stage may name, as `GET /api/agents` lists them. */
  readonly listAgents: (
    signal?: AbortSignal,
  ) => Promise<readonly AgentOption[]>;
  /** Lists the shipped workflows. */
  readonly listLibrary: (signal?: AbortSignal) => Promise<LibraryEntry[]>;
  /**
   * Opens one ready shipped workflow read-only, with the default goal, params
   * and checks read from the same answer, for a run of it as it ships.
   */
  readonly getLibrary: (
    name: string,
    signal?: AbortSignal,
  ) => Promise<LibraryDocument>;
  /** Copies a ready shipped workflow under a new name. */
  readonly copyLibrary: (
    name: string,
    as: string,
    signal?: AbortSignal,
  ) => Promise<WorkflowDocument>;
  /**
   * Creates a workflow with this name and text, as
   * `POST /api/workflows` does, and resolves to it as the new root.
   */
  readonly createWorkflow: (
    name: string,
    text: string,
    signal?: AbortSignal,
  ) => Promise<WorkflowDocument>;
  /** The recipes of the project and user folders, as `GET /api/workflows` lists them. */
  readonly listWorkflows: (signal?: AbortSignal) => Promise<LocalRecipe[]>;
  /**
   * Opens a recipe of the project or user folder, as
   * `POST /api/workflow/open` does, and resolves to it as the new root.
   */
  readonly openWorkflow: (
    name: string,
    signal?: AbortSignal,
  ) => Promise<WorkflowDocument>;
  readonly listRuns: ListRuns;
  readonly readEvents: ReadEvents;
  /**
   * Starts a run with the goal and the params, as `POST /api/run` does, and
   * resolves to its id. It rejects with `RunAlreadyActive` when the server
   * already has a run, and with `RunStartUnsure` when the outcome of the
   * start is not known.
   */
  readonly startRun: (
    name: string,
    params: RunParams,
    signal: AbortSignal,
  ) => Promise<string>;
  /**
   * Reads what the server says of trust for the document `startRun` runs
   * under this name: the root as `GET /api/workflow` gives it, or a
   * `library/` entry as `GET /api/library/{name}` gives it. It resolves to
   * `undefined` for a server that leaves the trust fields out, a document
   * under another name, and any read that fails or does not answer within
   * the page's request timeout, so a caller that waits on it is never held.
   */
  readonly readTrust: (
    name: string,
    signal: AbortSignal,
  ) => Promise<TrustHint | undefined>;
  /**
   * The state of each check of a run, by check id, as
   * `GET /api/runs/{id}` reports it. Only the checks are read from there:
   * the stages of the run come from its events, so there is one source for
   * each thing the view draws.
   */
  readonly readChecks: ReadChecks;
  /**
   * The state of each stage of a run and the end of the run, as
   * `GET /api/runs/{id}` reports them. A server that does not serve the
   * event stream is followed through this instead.
   */
  readonly readRunState: ReadRunState;
  /**
   * The harness a run used, as `GET /api/runs/{id}` reports it. A past run
   * is read for this one field only when its row in the list has none, as an
   * older server's rows do not, since the events of a run do not report it.
   */
  readonly readRunHarness: ReadRunHarness;
  /**
   * The param values a run started with, as `GET /api/runs/{id}` gives them,
   * for its Details. A server before contract 1.32.0 gives none.
   */
  readonly readRunParams: ReadRunParams;
  /**
   * The text a run started from, and whether the saved file has changed
   * since, as `GET /api/runs/{id}/workflow` gives them. Only a server whose
   * session lists `getRunWorkflow` is asked.
   */
  readonly readRunWorkflow: ReadRunWorkflow;
  /**
   * Asks a run to stop, as `POST /api/runs/{id}/stop` does. Its 409
   * `not_running` is an answer, not a failure. Only a server whose session
   * lists `stopRun` is asked.
   */
  readonly stopRun: StopRun;
  /**
   * Reads whole records of the output a stage kept, as
   * `GET /api/runs/{id}/stages/{stage}/output` gives them. Only a server whose
   * session lists `getStageOutput` is asked.
   */
  readonly readStageOutput: ReadStageOutput;
  /**
   * Asks the server to resume a halted run, as `POST /api/runs/{id}/resume`
   * does with `{}`. Only a server whose session lists `resumeRun` is asked.
   */
  readonly resumeRun: ResumeRun;
  /**
   * Sends a typed message to a running stage, as
   * `POST /api/runs/{id}/stages/{stage}/input` does. Only a server whose
   * session lists `sendStageInput` is asked.
   */
  readonly sendStageInput: SendStageInput;
  /**
   * Answers a waiting gate, as `POST /api/runs/{id}/stages/{stage}/answer`
   * does. Only a server whose session lists `answerStage` is asked.
   */
  readonly answerStage: AnswerStage;
  /** Checks a text and keeps the lines of each stage of its view. */
  readonly validate: (
    request: ValidateRequest,
    signal: AbortSignal,
  ) => Promise<CheckAnswer>;
}

function agentOf(value: unknown): AgentOption {
  if (!isObject(value)) throw new ApiError(BAD_REPLY, 200);
  const { id, summary } = value;
  if (typeof id !== 'string' || typeof summary !== 'string') {
    throw new ApiError(BAD_REPLY, 200);
  }
  return { id, summary };
}

function agentsOf(body: unknown): readonly AgentOption[] {
  const agents = isObject(body) ? body.agents : undefined;
  if (!Array.isArray(agents)) throw new ApiError(BAD_REPLY, 200);
  return agents.map(agentOf);
}

const LIBRARY_NAME = /^library\/[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_LIBRARY_ENTRIES = 100;
const MAX_LIBRARY_TITLE = 120;
const MAX_LIBRARY_DETAIL = 240;
const characters = (text: string) => [...text].length;

function libraryEntryOf(value: unknown): LibraryEntry {
  if (!isObject(value)) throw new ApiError(BAD_REPLY, 200);
  const name = textOrFail(value.name);
  const title = textOrFail(value.title);
  const summary = textOrFail(value.summary);
  const { status, waits } = value;
  if (
    !LIBRARY_NAME.test(name) ||
    title === '' ||
    characters(title) > MAX_LIBRARY_TITLE ||
    /[\r\n]/.test(title) ||
    summary === '' ||
    characters(summary) > MAX_LIBRARY_DETAIL ||
    /[\r\n]/.test(summary) ||
    (status !== 'ready' && status !== 'planned') ||
    (status === 'ready' && waits !== undefined) ||
    (status === 'planned' &&
      (typeof waits !== 'string' ||
        waits === '' ||
        characters(waits) > MAX_LIBRARY_DETAIL ||
        /[\r\n]/.test(waits)))
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return status === 'ready'
    ? { name, title, summary, status }
    : { name, title, summary, status, waits: waits as string };
}

const RECIPE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

function localRecipeOf(value: unknown): LocalRecipe {
  if (!isObject(value)) throw new ApiError(BAD_REPLY, 200);
  const name = textOrFail(value.name);
  const path = textOrFail(value.path);
  const { scope } = value;
  if (
    !RECIPE_NAME.test(name) ||
    path === '' ||
    (scope !== 'project' && scope !== 'user')
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return { name, scope, path };
}

function localRecipesOf(body: unknown): LocalRecipe[] {
  const workflows = isObject(body) ? body.workflows : undefined;
  if (!Array.isArray(workflows)) throw new ApiError(BAD_REPLY, 200);
  const parsed = workflows.map(localRecipeOf);
  if (new Set(parsed.map((one) => one.name)).size !== parsed.length) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return parsed;
}

function libraryOf(body: unknown): LibraryEntry[] {
  const entries = isObject(body) ? body.entries : undefined;
  if (!Array.isArray(entries) || entries.length > MAX_LIBRARY_ENTRIES) {
    throw new ApiError(BAD_REPLY, 200);
  }
  const parsed = entries.map(libraryEntryOf);
  const names = new Set(parsed.map((entry) => entry.name));
  if (names.size !== parsed.length) throw new ApiError(BAD_REPLY, 200);
  return parsed;
}

const LIBRARY_HASH = /^[0-9a-f]{64}$/;

// A workflow document that must be the one the call asked for: the name it
// was asked for, the read-only state that call answers with, and a text, hash
// and view that a page can open.
function checkedDocumentOf(
  body: unknown,
  name: string,
  readOnly: boolean,
): WorkflowDocument {
  const document = parseWorkflowDocument(body);
  const viewName = readOnly ? name.slice('library/'.length) : name;
  if (
    document.name !== name ||
    document.readOnly !== readOnly ||
    document.text === null ||
    document.hash === null ||
    !LIBRARY_HASH.test(document.hash) ||
    document.view === null ||
    document.view.name !== viewName
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return document;
}

// The document of an opened recipe: as a created one, but a file with errors
// opens too, with no view, as the root of a fresh page does.
function openedDocumentOf(body: unknown, name: string): WorkflowDocument {
  const document = parseWorkflowDocument(body);
  if (
    document.name !== name ||
    document.readOnly ||
    document.text === null ||
    document.hash === null ||
    !LIBRARY_HASH.test(document.hash) ||
    (document.view !== null && document.view.name !== name)
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return document;
}

const RUN_STATUSES: ReadonlySet<unknown> = new Set([
  'running',
  'waiting',
  'passed',
  'halted',
]);

// `finished_at` and `harness` came to `RunSummary` later than the rest, so a
// row without them is an older server's and is kept, while a row that has
// them of the wrong type is a bad reply.
function runOf(value: unknown): RunSummaryRow {
  if (!isObject(value)) throw new ApiError(BAD_REPLY, 200);
  const { run_id: runId, started_at: startedAt, status, goal } = value;
  const { finished_at: finishedAt, harness } = value;
  const truncated = value.goal_truncated;
  if (
    typeof runId !== 'string' ||
    typeof startedAt !== 'string' ||
    typeof goal !== 'string' ||
    typeof truncated !== 'boolean' ||
    !RUN_STATUSES.has(status) ||
    !(
      finishedAt === undefined ||
      finishedAt === null ||
      typeof finishedAt === 'string'
    ) ||
    !(harness === undefined || isHarness(harness))
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return {
    run_id: runId,
    started_at: startedAt,
    ...(finishedAt === undefined ? {} : { finished_at: finishedAt }),
    ...(harness === undefined ? {} : { harness }),
    // A run that waits for a person reads as running, and says so.
    status:
      status === 'waiting' ? 'running' : (status as RunSummaryRow['status']),
    ...(status === 'waiting' ? { waiting: true as const } : {}),
    goal,
    goal_truncated: truncated,
  };
}

function runsOf(body: unknown): readonly RunSummaryRow[] {
  const runs = isObject(body) ? body.runs : undefined;
  if (!Array.isArray(runs)) throw new ApiError(BAD_REPLY, 200);
  return runs.map(runOf);
}

const SEVERITIES = ['error', 'warning', 'info'] as const;

type Severity = (typeof SEVERITIES)[number];

function isWholeAtLeast(value: unknown, least: number): value is number {
  return Number.isInteger(value) && (value as number) >= least;
}

function textOrFail(value: unknown): string {
  if (typeof value !== 'string') throw new ApiError(BAD_REPLY, 200);
  return value;
}

// A severity a later release adds is taken as an error, so a finding this
// page cannot judge never reads as harmless. Every other field the contract
// requires must be there, `file` included, though no view shows it: a reply
// that leaves one out is one this page does not understand.
function diagnosticOf(value: unknown): CheckAnswer['diagnostics'][number] {
  if (!isObject(value)) throw new ApiError(BAD_REPLY, 200);
  const severity = SEVERITIES.find((known) => known === value.severity);
  const places = ['line', 'column', 'end_line', 'end_column'] as const;
  for (const place of places) {
    if (!isWholeAtLeast(value[place], 1)) throw new ApiError(BAD_REPLY, 200);
  }
  textOrFail(value.file);
  return {
    code: textOrFail(value.code),
    severity: severity ?? ('error' as Severity),
    path: textOrFail(value.path),
    line: value.line as number,
    column: value.column as number,
    end_line: value.end_line as number,
    end_column: value.end_column as number,
    message: textOrFail(value.message),
    ...(typeof value.suggestion === 'string'
      ? { suggestion: value.suggestion }
      : {}),
  };
}

// One stage of the view: the `name`, `kind`, `agent` and `range` that the
// contract requires, with `kind` and `range` being what the Design view
// draws it by. Every other key is kept as it came, because the form shows
// the keys of the file.
function viewStageOf(
  value: unknown,
): CheckAnswer['view'] extends null
  ? never
  : NonNullable<CheckAnswer['view']>['stages'][number] {
  if (!isObject(value)) throw new ApiError(BAD_REPLY, 200);
  const name = textOrFail(value.name);
  const kind = textOrFail(value.kind);
  // A stage that waits for a person has no agent: its instruction is under the key of its kind.
  if (isGate(kind)) textOrFail(value[kind]);
  else textOrFail(value.agent);
  const range = value.range;
  if (
    !isObject(range) ||
    !isWholeAtLeast(range.line, 1) ||
    !isWholeAtLeast(range.end_line, 1) ||
    (range.end_line as number) < (range.line as number)
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  const doneWhen = value.done_when;
  if (doneWhen !== undefined && !Array.isArray(doneWhen)) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return {
    ...value,
    name,
    ...(doneWhen === undefined ? {} : { done_when: doneWhen.map(textOrFail) }),
  };
}

// The `checks` of a run: a state per check id. A run of the contract always
// has the map, and it is empty for a workflow that declares no check.
function checkStatesOf(body: unknown): CheckStates {
  const run = isObject(body) ? body.run : undefined;
  const checks = isObject(run) ? run.checks : undefined;
  if (!isObject(checks)) throw new ApiError(BAD_REPLY, 200);
  return Object.fromEntries(
    Object.entries(checks).map(([id, state]) => [id, textOrFail(state)]),
  );
}

const STAGE_STATES = [
  'pending',
  'running',
  'waiting',
  'passed',
  'blocked',
] as const;

const RUN_STATES = ['running', 'waiting', 'passed', 'halted'] as const;

// The questions of a waiting `human_input` stage: a name and a path each. A list that is not one is a reply this page
// does not understand.
function questionsOf(value: unknown): readonly GateQuestion[] {
  // The contract asks for one to eight questions, each with a name and a path.
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return value.map((question: unknown) => {
    if (!isObject(question)) throw new ApiError(BAD_REPLY, 200);
    return {
      name: wordOrFail(question.name),
      path: wordOrFail(question.path),
    };
  });
}

// A text of the contract that has at least one character, as `instruction`, `outcome` and a path have.
function wordOrFail(value: unknown): string {
  if (typeof value !== 'string' || value === '') {
    throw new ApiError(BAD_REPLY, 200);
  }
  return value;
}

// What a read of a stage says of a gate. The page reads a stage that is `waiting` as `running`, with `waiting` set.
// A field of `kind`, `answer_open` or `wait_ends_at` of the wrong type makes the reply a bad one on any stage; the rest are read on a waiting stage only, and `waitEndsAt` is kept only while the stage waits.
function gateFieldsOf(
  stage: Record<string, unknown> | undefined,
  waiting: boolean,
): GateFields {
  const kind = stage?.kind;
  const endsAt = stage?.wait_ends_at;
  const answerOpen = stage?.answer_open;
  const { instruction, outcome, note_path: notePath } = stage ?? {};
  const questions = stage?.questions;
  if (kind !== undefined && (typeof kind !== 'string' || kind === '')) {
    throw new ApiError(BAD_REPLY, 200);
  }
  if (answerOpen !== undefined && typeof answerOpen !== 'boolean') {
    throw new ApiError(BAD_REPLY, 200);
  }
  const ends = typeof endsAt === 'string' ? timestampMs(endsAt) : undefined;
  if (endsAt !== undefined && ends === undefined) {
    throw new ApiError(BAD_REPLY, 200);
  }
  if (waiting) {
    // The contract gives every waiting stage `wait_ends_at`, `answer_open` and `instruction`, and a waiting `human_input` its `questions`.
    // Only a gate waits for a person.
    if (kind !== 'human_review' && kind !== 'human_input') {
      throw new ApiError(BAD_REPLY, 200);
    }
    const needs = [endsAt, answerOpen, instruction];
    if (kind === 'human_input') needs.push(questions);
    if (needs.some((field) => field === undefined)) {
      throw new ApiError(BAD_REPLY, 200);
    }
    if (
      (kind === 'human_review' && questions !== undefined) ||
      (kind === 'human_input' && notePath !== undefined)
    ) {
      throw new ApiError(BAD_REPLY, 200);
    }
  }
  return {
    ...(kind === undefined ? {} : { kind }),
    ...(waiting ? { waiting: true as const } : {}),
    ...(waiting && ends !== undefined ? { waitEndsAt: ends } : {}),
    ...(waiting && answerOpen !== undefined ? { answerOpen } : {}),
    ...(waiting && instruction !== undefined
      ? { instruction: wordOrFail(instruction) }
      : {}),
    ...(waiting && outcome !== undefined
      ? { outcome: wordOrFail(outcome) }
      : {}),
    ...(waiting && questions !== undefined
      ? { questions: questionsOf(questions) }
      : {}),
    ...(waiting && notePath !== undefined
      ? { notePath: wordOrFail(notePath) }
      : {}),
  };
}

// One stage of a run. A status this page does not know is a reply it cannot
// draw, so it makes the reply a bad one rather than a stage of no state. So
// does `outputs` that is not a list of paths. An older server sends no
// `outputs`, and the contract keeps the list empty until a stage passes, so
// it is kept for a `passed` stage only.
function runStageStateOf(value: unknown): RunStageState {
  const stage = isObject(value) ? value : undefined;
  const status = STAGE_STATES.find((known) => known === stage?.status);
  if (status === undefined) throw new ApiError(BAD_REPLY, 200);
  const { reason, outputs } = stage ?? {};
  if (outputs !== undefined && !isStageOutputs(outputs)) {
    throw new ApiError(BAD_REPLY, 200);
  }
  const open = status === 'running' && stage?.input_open === true;
  const endsAt =
    open && typeof stage?.input_ends_at === 'string'
      ? timestampMs(stage.input_ends_at)
      : undefined;
  const passes = passesOf(stage?.passes);
  const waiting = status === 'waiting';
  return {
    status: waiting ? 'running' : status,
    ...gateFieldsOf(stage, waiting),
    ...(typeof reason === 'string' && reason !== '' ? { reason } : {}),
    ...(status === 'passed' && outputs !== undefined ? { outputs } : {}),
    ...(open ? { inputOpen: true as const } : {}),
    ...(endsAt === undefined ? {} : { inputEndsAt: endsAt }),
    ...(status === 'blocked' && typeof stage?.detail === 'string'
      ? { detail: stage.detail }
      : {}),
    ...(isPass(stage?.iteration) ? { iteration: stage.iteration } : {}),
    ...(passes.length === 0 ? {} : { passes }),
  };
}

// A pass number of the contract: a whole number from 1 to 20.
function isPass(value: unknown): value is number {
  return (
    Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 20
  );
}

// The earlier passes of a stage. A pass this page cannot read is left out:
// it is detail for a person, and the stage still has its state.
function passesOf(value: unknown): NonNullable<RunStageState['passes']> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((pass: unknown) => {
    if (!isObject(pass) || !isPass(pass.iteration)) return [];
    if (pass.status !== 'passed' && pass.status !== 'blocked') return [];
    return [
      {
        iteration: pass.iteration,
        status: pass.status,
        ...(typeof pass.reason === 'string' ? { reason: pass.reason } : {}),
      },
    ];
  });
}

// The state of a run as a follower reads it: the run status, the stages in
// run order and the end of the run. `order` holds the keys of `stages`, so a
// name it has that `stages` does not is a reply this page does not
// understand.
function runStateOf(body: unknown): RunState {
  const run = isObject(body) ? body.run : undefined;
  const fields = isObject(run) ? run : undefined;
  const status = RUN_STATES.find((known) => known === fields?.status);
  const order = fields?.order;
  const stages = fields?.stages;
  if (status === undefined || !Array.isArray(order) || !isObject(stages)) {
    throw new ApiError(BAD_REPLY, 200);
  }
  const names = order.map(textOrFail);
  const exitCode = fields?.exit_code;
  if (exitCode !== null && typeof exitCode !== 'number') {
    throw new ApiError(BAD_REPLY, 200);
  }
  const finishedAt =
    typeof fields?.finished_at === 'string'
      ? timestampMs(fields.finished_at)
      : undefined;
  return {
    status: status === 'waiting' ? 'running' : status,
    ...(status === 'waiting' ? { waiting: true as const } : {}),
    order: names,
    stages: Object.fromEntries(
      names.map((name) => [name, runStageStateOf(stages[name])]),
    ),
    exitCode,
    ...(finishedAt === undefined ? {} : { finishedAt }),
  };
}

// The `harness` of a run, which the contract has every run report. A harness
// the contract does not name yet is kept as it is, as the session reply's is,
// but an empty one is no harness at all and makes the reply a bad one.
function harnessOf(body: unknown): string {
  const run = isObject(body) ? body.run : undefined;
  const harness = isObject(run) ? run.harness : undefined;
  if (!isHarness(harness)) throw new ApiError(BAD_REPLY, 200);
  return harness;
}

// The `params` of a run, a string per name, which an older server leaves out.
function runParamsOf(body: unknown): Record<string, string> | undefined {
  const run = isObject(body) ? body.run : undefined;
  const params = isObject(run) ? run.params : undefined;
  if (params === undefined) return undefined;
  if (!isObject(params)) throw new ApiError(BAD_REPLY, 200);
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => [name, textOrFail(value)]),
  );
}

// The 202 of a typed message: how many wait ahead of it.
function queuedOf(body: unknown): number {
  const queued = isObject(body) ? body.queued : undefined;
  if (typeof queued !== 'number' || !Number.isInteger(queued) || queued < 0) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return queued;
}

// The answer of `GET /api/runs/{id}/workflow`, whose two fields are both
// required.
function runWorkflowOf(body: unknown): RunWorkflowAnswer {
  if (
    !isObject(body) ||
    typeof body.text !== 'string' ||
    typeof body.changed !== 'boolean'
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return { text: body.text, changed: body.changed };
}

/** The most stages a workflow may have, as the contract allows. */
const STAGES_MOST = 40;

// The intent of a workflow, whose outcome says what the run is for: one line
// of at most three hundred characters, as the contract gives it. A character
// there is a code point, as it is everywhere the contract counts them, so an
// outcome written in characters outside the first plane is measured as a
// person reads it and not as the two units each takes in a JavaScript string.
// Every other key of the intent, such as the checks of `accept`, is kept as
// it came.
function intentOrFail(value: unknown): unknown {
  if (!isObject(value)) throw new ApiError(BAD_REPLY, 200);
  const intent = parseIntent(value);
  const { outcome } = intent;
  if (
    outcome === '' ||
    [...outcome].length > OUTCOME_LONGEST ||
    /[\r\n]/.test(outcome)
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return { ...value, ...intent };
}

// The parsed workflow of the answer. `parse.ts` has `parseCheckResult` for
// this body, but it drops the `kind` and the `range` of a stage, which the
// Design view draws and marks by, so the fields are read here instead. The
// contract requires the field, and allows it to be null, which is what a
// text with errors answers with; a body that leaves it out altogether is a
// reply this page does not understand.
//
// A workflow has an intent, with the outcome of its run, and one to forty
// stages. Every other key of the answer is kept as it came, the `params` of a
// file and the keys a later release may add among them: the form shows the
// keys of the file, and a key this page does not know is not a reply it
// cannot read.
function checkViewOf(value: unknown): CheckAnswer['view'] {
  if (value === null) return null;
  if (
    !isObject(value) ||
    !Array.isArray(value.stages) ||
    value.stages.length < 1 ||
    value.stages.length > STAGES_MOST
  ) {
    throw new ApiError(BAD_REPLY, 200);
  }
  return {
    ...value,
    format: textOrFail(value.format),
    version: textOrFail(value.version),
    name: textOrFail(value.name),
    intent: intentOrFail(value.intent),
    stages: value.stages.map(viewStageOf),
  };
}

function countOf(
  diagnostics: readonly { severity: string }[],
  of: Severity,
): number {
  return diagnostics.filter((one) => one.severity === of).length;
}

/**
 * The answer of `POST /api/validate`, with every field the views read: the
 * stages of the view with their lines, and the place and sentence of each
 * finding. A field the contract shapes differently is a reply this page does
 * not understand, so the view says so instead of drawing it.
 */
function checkAnswerOf(body: unknown): CheckAnswer {
  if (!isObject(body) || !Array.isArray(body.diagnostics)) {
    throw new ApiError(BAD_REPLY, 200);
  }
  if (!('view' in body)) throw new ApiError(BAD_REPLY, 200);
  const findings = body.diagnostics.map(diagnosticOf);
  return {
    errors: countOf(findings, 'error'),
    warnings: countOf(findings, 'warning'),
    infos: countOf(findings, 'info'),
    view: checkViewOf(body.view),
    diagnostics: findings,
  };
}

/**
 * Builds the calls of the views for one loaded workflow. The
 * token is the one that workflow was loaded with, read once and held here,
 * so a session opened later, or one that is still waiting for its first
 * load, is never addressed by these calls. Each loaded workflow gets its own
 * object, which the hooks of the views use to tell one workflow from another.
 *
 * A 401 is the guard of the session: the server no longer knows it, so
 * `onSessionLost` is told, once, and the call fails with a sentence fit to
 * show. Any other refusal carries the server's own sentence.
 */
export function createNextPorts(
  token: string | undefined,
  {
    fetchFn = fetch,
    timeoutMs = NEXT_REQUEST_TIMEOUT_MS,
    onSessionLost,
  }: {
    readonly fetchFn?: Fetch;
    readonly timeoutMs?: number;
    /** Called the first time a call of this session is answered with 401. */
    readonly onSessionLost?: () => void;
  } = {},
): NextPorts {
  let lost = false;
  const sessionLost = (): never => {
    if (!lost) {
      lost = true;
      onSessionLost?.();
    }
    throw new ApiError(SESSION_UNKNOWN, 401);
  };
  const headers = () => {
    if (token === undefined) throw new ApiError(NO_SESSION, 401);
    return { Authorization: `Bearer ${token}` };
  };
  const send = async (
    path: string,
    init: RequestInit,
    outer: AbortSignal | undefined,
  ): Promise<unknown> => {
    const auth = headers();
    let reply: { response: Response; body: unknown };
    try {
      reply = await withTimeout(timeoutMs, outer, async (signal) => {
        const response = await fetchFn(path, {
          ...init,
          signal,
          headers: { ...init.headers, ...auth },
        });
        return { response, body: await bodyOf(response) };
      });
    } catch {
      throw new ApiError(UNREACHABLE, 0);
    }
    const { response, body } = reply;
    if (response.ok) return body;
    if (response.status === SESSION_LOST_STATUS) sessionLost();
    // The sentence of the body with its `fix`, which says what to do about
    // the error, and the `code`, which tells a proxy's 401 from the server's.
    // The `run_id` comes with it, because a 409 on a start names the run the
    // server already has.
    throw new ApiError(
      errorMessageOf(body) ?? `The server answered ${response.status}.`,
      response.status,
      errorCodeOf(body),
      errorRunIdOf(body),
      [],
      undefined,
      errorFixOf(body),
      errorReasonOf(body),
    );
  };
  const jsonPost = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  /**
   * A call that moves the session root: a library copy, a create or an open.
   * A reply that never came, or one this page cannot read, may still have
   * moved the root, so the page reads the root back and opens it only when
   * the root is the workflow it asked for, with the bytes it asked for when
   * `wantedText` is given. Anything else, or either read failing, leaves the
   * page to be reloaded.
   */
  const moveRoot = async (
    as: string,
    call: () => Promise<unknown>,
    wantedText: (() => Promise<string>) | undefined,
    uncertain: string,
    signal: AbortSignal | undefined,
    readDocument: typeof checkedDocumentOf = checkedDocumentOf,
  ): Promise<WorkflowDocument> => {
    try {
      return readDocument(await call(), as, false);
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        (error.status !== 200 && !canRetryStatus(error.status))
      ) {
        throw error;
      }
      try {
        const root = readDocument(
          await send('/api/workflow', {}, signal),
          as,
          false,
        );
        // An open writes nothing, so the file it asked for has whatever text
        // it has, and the name alone says the root moved.
        if (wantedText && root.text !== (await wantedText())) {
          throw new ApiError(BAD_REPLY, 200);
        }
        return root;
      } catch {
        throw new ApiError(uncertain, 200, ROOT_UNCERTAIN_CODE);
      }
    }
  };
  return {
    loadExtras: async (signal) =>
      parseWorkflowExtras(await send('/api/workflow', {}, signal)),
    listAgents: async (signal) =>
      agentsOf(await send('/api/agents', {}, signal)),
    listLibrary: async (signal) =>
      libraryOf(await send('/api/library', {}, signal)),
    getLibrary: async (name, signal) => {
      const body = await send(
        `/api/library/${encodeURIComponent(name)}`,
        {},
        signal,
      );
      return {
        ...checkedDocumentOf(body, name, true),
        extras: parseWorkflowExtras(body),
      };
    },
    copyLibrary: (name, as, signal) =>
      moveRoot(
        as,
        () =>
          send(
            `/api/library/${encodeURIComponent(name)}/copy`,
            jsonPost({ as }),
            signal,
          ),
        async () => {
          const source = checkedDocumentOf(
            await send(`/api/library/${encodeURIComponent(name)}`, {}, signal),
            name,
            true,
          );
          // Another tab's unedited copy is safe: it has the source bytes.
          // `checkedDocumentOf` has already refused a source with no text.
          return source.text ?? '';
        },
        COPY_UNCERTAIN,
        signal,
      ),
    createWorkflow: (name, text, signal) =>
      moveRoot(
        name,
        () => send('/api/workflows', jsonPost({ name, text }), signal),
        () => Promise.resolve(text),
        CREATE_UNCERTAIN,
        signal,
      ),
    listWorkflows: async (signal) =>
      localRecipesOf(await send('/api/workflows', {}, signal)),
    openWorkflow: (name, signal) =>
      moveRoot(
        name,
        () => send('/api/workflow/open', jsonPost({ name }), signal),
        undefined,
        OPEN_UNCERTAIN,
        signal,
        openedDocumentOf,
      ),
    listRuns: async (signal) => runsOf(await send('/api/runs', {}, signal)),
    startRun: async (name, params, signal) => {
      try {
        const body = await send(
          '/api/run',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, params }),
          },
          signal,
        );
        // The server took the run, so a reply this page cannot read does not
        // mean the run did not start.
        try {
          return parseRunStarted(body);
        } catch {
          throw new RunStartUnsure(RUN_ACCEPTED_UNREADABLE);
        }
      } catch (error) {
        throw (
          activeRunOf(error) ??
          trustNeededOf(error) ??
          startUnsureOf(error) ??
          error
        );
      }
    },
    readTrust: async (name, signal) => {
      // The same document the start is bound to: a Library name reads its
      // entry, any other name is the root. `send` gives up at the request
      // timeout, which ends in the same `undefined` as any failed read.
      const path = name.startsWith('library/')
        ? `/api/library/${encodeURIComponent(name)}`
        : '/api/workflow';
      try {
        const document = parseWorkflowDocument(await send(path, {}, signal));
        return document.name === name ? document.trust : undefined;
      } catch {
        return undefined;
      }
    },
    // The long poll holds the call open, so the follower's own limit times it
    // and this one does not: it reads the reply as the follower expects.
    readEvents: async (runId, after, wait, signal) => {
      const auth = headers();
      const response = await fetchFn(runEventsPath(runId, after, wait), {
        headers: auth,
        signal,
      });
      if (response.status === SESSION_LOST_STATUS && !lost) {
        lost = true;
        onSessionLost?.();
      }
      return {
        ok: response.ok,
        status: response.status,
        json: () => response.json(),
      };
    },
    readChecks: async (runId, signal) =>
      checkStatesOf(
        await send(`/api/runs/${encodeURIComponent(runId)}`, {}, signal),
      ),
    readRunState: async (runId, signal) => {
      try {
        const body = await send(
          `/api/runs/${encodeURIComponent(runId)}`,
          {},
          signal,
        );
        return { ok: true, state: runStateOf(body) };
      } catch (error) {
        // An abort is the caller's own doing and rejects, as `fetch` does.
        if (!(error instanceof ApiError)) throw error;
        return { ok: false, status: error.status, message: error.message };
      }
    },
    readRunHarness: async (runId, signal) =>
      harnessOf(
        await send(`/api/runs/${encodeURIComponent(runId)}`, {}, signal),
      ),
    readRunParams: async (runId, signal) =>
      runParamsOf(
        await send(`/api/runs/${encodeURIComponent(runId)}`, {}, signal),
      ),
    readRunWorkflow: async (runId, signal) =>
      runWorkflowOf(
        await send(
          `/api/runs/${encodeURIComponent(runId)}/workflow`,
          {},
          signal,
        ),
      ),
    // The 202 carries the run, which the follower reads anyway, so its body
    // is not read here.
    stopRun: async (runId, signal) => {
      try {
        await send(
          `/api/runs/${encodeURIComponent(runId)}/stop`,
          jsonPost({}),
          signal,
        );
        return 'requested';
      } catch (error) {
        if (error instanceof ApiError && error.code === 'not_running') {
          return 'not_running';
        }
        throw error;
      }
    },
    readStageOutput: async (runId, stage, offset, signal, iteration) =>
      parseStageOutput(
        await send(
          `/api/runs/${encodeURIComponent(runId)}/stages/${encodeURIComponent(stage)}/output?offset=${offset}${iteration === undefined ? '' : `&iteration=${iteration}`}`,
          {},
          signal,
        ),
      ),
    // A resume is not idempotent, so an outcome the page cannot know rejects
    // as a start does, with `RunStartUnsure`, and is not offered again.
    resumeRun: async (runId, signal) => {
      let body: unknown;
      try {
        body = await send(
          `/api/runs/${encodeURIComponent(runId)}/resume`,
          jsonPost({}),
          signal,
        );
      } catch (error) {
        throw startUnsureOf(error) ?? error;
      }
      try {
        return parseRunResumed(body);
      } catch {
        throw new RunStartUnsure(RUN_ACCEPTED_UNREADABLE);
      }
    },
    sendStageInput: async (runId, stage, text, signal) =>
      queuedOf(
        await send(
          `/api/runs/${encodeURIComponent(runId)}/stages/${encodeURIComponent(stage)}/input`,
          jsonPost({ text }),
          signal,
        ),
      ),
    // The 200 carries the run, which the page reads from the run itself, so its body is not read here.
    answerStage: async (runId, stage, answer, signal) => {
      await send(
        `/api/runs/${encodeURIComponent(runId)}/stages/${encodeURIComponent(stage)}/answer`,
        jsonPost(answer),
        signal,
      );
    },
    validate: async (request, signal) =>
      checkAnswerOf(
        await send(
          '/api/validate',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(request),
          },
          signal,
        ),
      ),
  };
}
