// SPDX-License-Identifier: Apache-2.0
import { ApiError, canRetryStatus, type WorkflowApi } from '../api/api';
import {
  isSessionLost,
  lostSessionMessage,
  messageOf,
} from '../api/message-of';
import type { Harness, Session, WorkflowDocument } from '../api/types';
import {
  SaveConflict,
  SaveLost,
  SaveRefused,
  SessionLost,
  type EditPort,
} from '../designer/core';
import type { SessionMemory, SessionRecord } from '../launch/session-memory';

/**
 * A workflow loaded from the server, with the harness that runs its stages
 * and the calls that edit it. The calls hold the session token, so no other
 * part of the page does.
 */
export interface LoadedWorkflow {
  harness: Harness;
  document: WorkflowDocument;
  edits: EditPort;
  /** What the session said the server serves; see `api/capabilities.ts`. */
  capabilities?: readonly string[];
  /** The project folder the session names, for showing. */
  projectRoot?: string;
  /** Rebuilds file-bound calls after the session root changes. */
  retarget?: (document: WorkflowDocument) => LoadedWorkflow;
}

/**
 * The result of a load. It never rejects, so a caller cannot miss a failure.
 * `remember` keeps the session for a reload; the page calls it once it shows
 * the workflow, so a load that is not shown does not replace the kept session.
 * `refused` tells why the code in the address was not opened, when the kept
 * session was opened in its place.
 */
export type LoadResult =
  | {
      ok: true;
      workflow: LoadedWorkflow;
      nothingOpen?: undefined;
      remember: () => void;
      refused?: string;
    }
  | {
      ok: true;
      workflow?: undefined;
      nothingOpen: NothingOpen;
      remember: () => void;
      refused?: string;
    }
  | { ok: false; message: string };

/**
 * A session whose server has no workflow open (`flow view` with no name, contract
 * 1.20.0). There is no document, so there is nothing to edit, check, save or
 * run: the page shows the start screen until one is opened, copied or made.
 * The token stays in the loader, as it does for a workflow.
 */
export interface NothingOpen {
  harness: Harness;
  capabilities?: readonly string[];
  projectRoot?: string;
  /**
   * Calls `use` with the token of the session, for the calls of the start screen.
   * It returns whatever `use` returns, so the type does not stop a caller from
   * returning the token: the one caller, `main.tsx`, builds the ports with it.
   */
  withToken: <T>(use: (token: string) => T) => T;
  /** The workflow that an open, a copy or a create made the root. */
  retarget: (document: WorkflowDocument) => LoadedWorkflow;
}

const NO_LAUNCH_CODE =
  'There is no launch code in the address. Start `flow view` again and open the address it prints; it ends in #<launch code>. An address works once.';

const SESSION_UNKNOWN =
  'The server no longer knows this session. It may have been started again. Start `flow view` again and open the address it prints. An address works once.';

/** The major version of the API that this page reads. */
export const SUPPORTED_API_VERSION = 1;

const UNSUPPORTED_API =
  'The server speaks a version of the API that this page does not understand.';

const LOAD_FAILED = 'The recipe did not load.';

// A new session is a new page, which has no draft.
const CHANGES_ARE_LOST =
  'The changes you made on this page are lost when you open a fresh address; copy them first.';

function lostSessionSentence(error: ApiError): string {
  return `${lostSessionMessage(error)} ${CHANGES_ARE_LOST}`;
}

// A 401 on a check: the core is told as its own error.
function checkErrorOf(error: unknown): SessionLost | undefined {
  return error instanceof ApiError && isSessionLost(error)
    ? new SessionLost(lostSessionSentence(error))
    : undefined;
}

// A 2xx whose body the page cannot read: the server did the write.
function isUnreadableSuccess(error: ApiError): boolean {
  return error.status >= 200 && error.status < 300;
}

// A 409 `conflict` is the file changing under the page; a 422
// `invalid_workflow` carries the findings of the check; no answer or a server
// error leaves it unknown whether the file was written. The core is told each
// as its own error.
function saveErrorOf(error: unknown): Error | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.code === 'conflict') {
    return new SaveConflict(error.message, error.currentHash);
  }
  if (error.code === 'invalid_workflow') {
    return new SaveRefused(error.message, error.diagnostics);
  }
  if (isSessionLost(error)) {
    return new Error(lostSessionSentence(error));
  }
  return canRetryStatus(error.status) || isUnreadableSuccess(error)
    ? new SaveLost(messageOf(error, error.message))
    : undefined;
}

function editPortFor(
  api: WorkflowApi,
  token: string,
  guard: SessionGuard,
  name: string,
): EditPort {
  return {
    save: async (text, baseHash) => {
      try {
        return await guard(api.saveWorkflow(token, text, baseHash, name));
      } catch (error) {
        throw saveErrorOf(error) ?? error;
      }
    },
    check: async (text) => {
      try {
        return await guard(api.checkWorkflow(token, text, name));
      } catch (error) {
        throw checkErrorOf(error) ?? error;
      }
    },
    reload: () => guard(api.getWorkflow(token)),
  };
}

// Forgets the token only if no newer session was kept while this one loaded.
export function forgetIfStill(
  memory: SessionMemory,
  session: SessionRecord,
): void {
  if (memory.recall()?.token === session.token) memory.forget();
  if (memory.recallPending()?.token === session.token) memory.dropPending();
}

type SessionGuard = <T>(call: Promise<T>) => Promise<T>;

// A 401 on a call that carries the token means the server no longer knows the
// session: the token is dropped and the call fails with one message.
function guardSession(
  memory: SessionMemory,
  session: SessionRecord,
): SessionGuard {
  return async (call) => {
    try {
      return await call;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      forgetIfStill(memory, session);
      throw new ApiError(SESSION_UNKNOWN, 401);
    }
  };
}

function failure(message: string): LoadResult {
  return { ok: false, message };
}

async function loadWith(
  api: WorkflowApi,
  session: SessionRecord,
  memory: SessionMemory,
): Promise<LoadResult> {
  const guard = guardSession(memory, session);
  const loaded = (document: WorkflowDocument): LoadedWorkflow => ({
    harness: session.harness,
    document,
    edits: editPortFor(api, session.token, guard, document.name),
    ...(session.capabilities === undefined
      ? {}
      : { capabilities: session.capabilities }),
    ...(session.projectRoot === undefined
      ? {}
      : { projectRoot: session.projectRoot }),
    retarget: loaded,
  });
  let document: WorkflowDocument;
  try {
    document = await guard(api.getWorkflow(session.token));
  } catch (error) {
    // 409 `no_workflow_open` is not a failure: the server has no workflow to
    // show, and the start screen is where one is opened, copied or made.
    if (!isNothingOpen(error)) throw error;
    return {
      ok: true,
      nothingOpen: {
        harness: session.harness,
        ...(session.capabilities === undefined
          ? {}
          : { capabilities: session.capabilities }),
        ...(session.projectRoot === undefined
          ? {}
          : { projectRoot: session.projectRoot }),
        withToken: (use) => use(session.token),
        retarget: loaded,
      },
      remember: () => memory.remember(session),
    };
  }
  return {
    ok: true,
    workflow: loaded(document),
    remember: () => memory.remember(session),
  };
}

function isNothingOpen(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === 'no_workflow_open'
  );
}

function isKept(
  memory: SessionMemory,
  expected: SessionRecord | undefined,
): boolean {
  return memory.recall()?.token === expected?.token;
}

// A new session is kept as soon as it exists, so a failed first load does not
// lose the spent code. Nothing is kept if another session was kept since the
// load began. A paste over a kept session waits as the pending one.
function keepEarly(
  memory: SessionMemory,
  session: SessionRecord,
  startKept: SessionRecord | undefined,
  pastedOverKept: boolean,
): void {
  if (!isKept(memory, startKept)) return;
  if (pastedOverKept) memory.holdPending(session);
  else memory.remember(session);
}

// A trade that got no answer already says what to do about the launch code;
// the advice for a server that stopped would contradict it.
class LaunchTradeUnanswered extends Error {}

async function tradeLaunchCode(
  api: WorkflowApi,
  launchCode: string,
  signal?: AbortSignal,
): Promise<Session> {
  try {
    return await api.createSession(launchCode, signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 0) {
      throw new LaunchTradeUnanswered(error.message);
    }
    throw error;
  }
}

async function openWithCode(
  api: WorkflowApi,
  launchCode: string,
  memory: SessionMemory,
  pasted: boolean,
  signal?: AbortSignal,
): Promise<LoadResult> {
  const startKept = memory.recall();
  try {
    const { token, harness, apiVersion, capabilities, projectRoot } =
      await tradeLaunchCode(api, launchCode, signal);
    if (apiVersion !== SUPPORTED_API_VERSION) return failure(UNSUPPORTED_API);
    const session = {
      token,
      harness,
      ...(capabilities === undefined ? {} : { capabilities }),
      ...(projectRoot === undefined ? {} : { projectRoot }),
    };
    keepEarly(memory, session, startKept, pasted && startKept !== undefined);
    return await loadWith(api, session, memory);
  } catch (error) {
    return failure(messageOf(error, LOAD_FAILED));
  }
}

async function resume(
  api: WorkflowApi,
  session: SessionRecord,
  memory: SessionMemory,
): Promise<LoadResult> {
  try {
    return await loadWith(api, session, memory);
  } catch (error) {
    return failure(messageOf(error, LOAD_FAILED));
  }
}

// The sessions a reload tries, in order: the pending one, then the kept one.
function resumable(memory: SessionMemory): SessionRecord[] {
  return [memory.recallPending(), memory.recall()].filter(
    (session) => session !== undefined,
  );
}

// Opens the first of `sessions` that loads. The error shown is that of the
// first attempt (`refused` when the caller already failed). `refused` is the
// error of a launch code, and tells the page why a session was opened in its
// place; a reload has no code, so it refuses nothing.
async function resumeAny(
  api: WorkflowApi,
  sessions: SessionRecord[],
  memory: SessionMemory,
  refused?: string,
): Promise<LoadResult> {
  let firstFailure = refused;
  for (const session of sessions) {
    const result = await resume(api, session, memory);
    if (result.ok) {
      return refused === undefined ? result : { ...result, refused };
    }
    firstFailure ??= result.message;
  }
  return failure(firstFailure ?? NO_LAUNCH_CODE);
}

/**
 * Opens a session with the launch code and loads the workflow of the session.
 * With no code, it loads with the session that `memory` kept, as after a
 * reload. The token never leaves this module except through `remember`.
 */
export async function loadWorkflow(
  api: WorkflowApi,
  launchCode: string | undefined,
  memory: SessionMemory,
): Promise<LoadResult> {
  return launchCode === undefined
    ? resumeAny(api, resumable(memory), memory)
    : openWithCode(api, launchCode, memory, true);
}

/**
 * The load when the page opens. It is `loadWorkflow`, except that the session
 * of the code replaces the kept one at once, as no workflow is on the page
 * yet, and a code that fails (as a spent one does) falls back to the sessions
 * kept before it. The error of the code is shown only if those fail too.
 * Aborting `signal` ends the trade of the code.
 */
export async function loadOnOpen(
  api: WorkflowApi,
  launchCode: string | undefined,
  memory: SessionMemory,
  signal?: AbortSignal,
): Promise<LoadResult> {
  if (launchCode === undefined) return loadWorkflow(api, undefined, memory);
  const before = resumable(memory);
  const result = await openWithCode(api, launchCode, memory, false, signal);
  return result.ok ? result : resumeAny(api, before, memory, result.message);
}

/** The name of the workflow that a load drew, or `undefined` if none is open. */
export function openWorkflowName(
  result: LoadResult | undefined,
): string | undefined {
  return result?.ok ? result.workflow?.document.view?.name : undefined;
}

/**
 * The same result with another document, such as the one that was saved. A
 * failed load, or no result yet, stays as it is.
 */
export function withDocument(
  result: LoadResult | undefined,
  document: WorkflowDocument,
): LoadResult | undefined {
  if (!result?.ok) return result;
  // A session with nothing open has the document that made its root now.
  if (result.nothingOpen) {
    const { nothingOpen, ...kept } = result;
    return { ...kept, workflow: nothingOpen.retarget(document) };
  }
  const workflow = result.workflow.retarget?.(document) ?? {
    ...result.workflow,
    document,
  };
  return { ...result, workflow };
}
