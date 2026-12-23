// SPDX-License-Identifier: Apache-2.0
import {
  API_VERSION,
  HARNESS,
  KONDUCTOR_VERSION,
  SESSION_LIMITS,
} from '../core/contract.ts';
import { badName } from '../core/errors.ts';
import type { WorkflowApi } from '../core/workflow-api.ts';
import {
  readCheckRequest,
  readCreateWorkflowRequest,
  readLibraryCopyRequest,
  readOpenWorkflowRequest,
  readRunRequest,
  readSaveRequest,
  readSessionRequest,
  readResumeRequest,
  readStageAnswerRequest,
  readStageInputRequest,
  readStopRequest,
} from './readers.ts';
import { MAX_ANSWER_BODY_BYTES } from './body.ts';
import { readLimit, readOutputQuery } from './queries.ts';
import { followRunEvents, readEventsQuery, type Waiter } from './run-events.ts';
import type { SessionGate } from './session.ts';

/** What a handler answers with, before it is written to the socket. */
export interface Reply {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export interface Call {
  query: URLSearchParams;
  /** The parts of the path that the route pattern captured. */
  params: string[];
  /** The parsed body of a PUT or POST. */
  body: unknown;
}

export interface Operation {
  /** The `operationId` of the call in the contract. */
  id: string;
  /** Whether the call needs the session token. */
  secured: boolean;
  /** The most bytes of a body that the call reads, when it is fewer than the limit of every call. */
  maxBody?: number;
  handle(call: Call): Reply | Promise<Reply>;
}

export interface Route {
  pattern: RegExp;
  /** The operations of the path, by HTTP method. */
  operations: Record<string, Operation>;
}

const ok = (body: unknown): Reply => ({ status: 200, body });

// A `name` that is repeated in the query is as bad as one that is not a name.
function nameFrom(query: URLSearchParams): string | undefined {
  const names = query.getAll('name');
  if (names.length > 1) {
    throw badName();
  }
  return names[0];
}

function libraryNameOf(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw badName();
  }
}

/** The features of an operation that the session lists after the operations. */
const FEATURES = ['startLibraryRun', 'stageOutputIteration'];

/**
 * The `operationId` of every operation that `routes` serves, then each
 * feature, less the ones in `without`. The routes stay there either way: the
 * list is what the session reports, and a page that reads it calls nothing
 * that is not on it.
 */
function capabilitiesOf(routes: Route[], without: readonly string[]): string[] {
  return [
    ...routes.flatMap((route) =>
      Object.values(route.operations).map((operation) => operation.id),
    ),
    ...FEATURES,
  ].filter((id) => !without.includes(id));
}

/** The operations of the contract, on the paths it gives them. */
export function buildRoutes(
  api: WorkflowApi,
  session: SessionGate,
  waiter: Waiter,
  /** Operations the session does not report; see `stub-api/capabilities.ts`. */
  without: readonly string[] = [],
): Route[] {
  const routes: Route[] = [
    {
      pattern: /^\/api\/session$/,
      operations: {
        POST: {
          id: 'createSession',
          secured: false,
          handle: ({ body }) => {
            const { code } = readSessionRequest(body);
            const token = session.exchange(code);
            const { root, projectRoot } = api;
            return ok({
              token,
              root,
              harness: HARNESS,
              api_version: API_VERSION,
              konductor_version: KONDUCTOR_VERSION,
              capabilities: capabilitiesOf(routes, without),
              limits: SESSION_LIMITS,
              project_root: projectRoot,
            });
          },
        },
      },
    },
    {
      pattern: /^\/api\/workflow$/,
      operations: {
        GET: {
          id: 'getWorkflow',
          secured: true,
          handle: ({ query }) => ok(api.loadWorkflow(nameFrom(query))),
        },
        PUT: {
          id: 'saveWorkflow',
          secured: true,
          handle: ({ body }) => ok(api.saveWorkflow(readSaveRequest(body))),
        },
      },
    },
    {
      pattern: /^\/api\/workflow\/open$/,
      operations: {
        POST: {
          id: 'openWorkflow',
          secured: true,
          handle: ({ body }) =>
            ok(api.openWorkflow(readOpenWorkflowRequest(body).name)),
        },
      },
    },
    {
      pattern: /^\/api\/workflows$/,
      operations: {
        GET: {
          id: 'listWorkflows',
          secured: true,
          handle: () => ok(api.listWorkflows()),
        },
        POST: {
          id: 'createWorkflow',
          secured: true,
          handle: ({ body }) => {
            const { name, text } = readCreateWorkflowRequest(body);
            return ok(api.createWorkflow(name, text));
          },
        },
      },
    },
    {
      pattern: /^\/api\/library$/,
      operations: {
        GET: {
          id: 'listLibrary',
          secured: true,
          handle: () => ok(api.listLibrary()),
        },
      },
    },
    {
      pattern: /^\/api\/library\/([^/]+)$/,
      operations: {
        GET: {
          id: 'getLibraryWorkflow',
          secured: true,
          handle: ({ params }) =>
            ok(api.loadLibrary(libraryNameOf(params[0] ?? ''))),
        },
      },
    },
    {
      pattern: /^\/api\/library\/([^/]+)\/copy$/,
      operations: {
        POST: {
          id: 'copyLibraryWorkflow',
          secured: true,
          handle: ({ params, body }) => {
            const request = readLibraryCopyRequest(body);
            return ok(
              api.copyLibrary(libraryNameOf(params[0] ?? ''), request.as),
            );
          },
        },
      },
    },
    {
      pattern: /^\/api\/validate$/,
      operations: {
        POST: {
          id: 'checkWorkflow',
          secured: true,
          handle: ({ body }) => ok(api.checkWorkflow(readCheckRequest(body))),
        },
      },
    },
    {
      pattern: /^\/api\/run$/,
      operations: {
        POST: {
          id: 'startRun',
          secured: true,
          handle: ({ body }) => {
            const { name, params } = readRunRequest(body);
            return { status: 202, body: api.startRun(name, params) };
          },
        },
      },
    },
    {
      pattern: /^\/api\/runs\/([^/]+)$/,
      operations: {
        GET: {
          id: 'getRun',
          secured: true,
          handle: ({ params }) => ok({ run: api.getRun(params[0] ?? '') }),
        },
      },
    },
    {
      pattern: /^\/api\/runs$/,
      operations: {
        GET: {
          id: 'listRuns',
          secured: true,
          handle: ({ query }) => ok(api.listRuns(readLimit(query))),
        },
      },
    },
    {
      pattern: /^\/api\/runs\/([^/]+)\/workflow$/,
      operations: {
        GET: {
          id: 'getRunWorkflow',
          secured: true,
          handle: ({ params }) => ok(api.getRunWorkflow(params[0] ?? '')),
        },
      },
    },
    {
      pattern: /^\/api\/runs\/([^/]+)\/events$/,
      operations: {
        GET: {
          id: 'getRunEvents',
          secured: true,
          handle: async ({ params, query }) => {
            const read = readEventsQuery(query);
            const runId = params[0] ?? '';
            return ok(await followRunEvents(api, runId, read, waiter));
          },
        },
      },
    },
    {
      pattern: /^\/api\/runs\/([^/]+)\/stop$/,
      operations: {
        POST: {
          id: 'stopRun',
          secured: true,
          handle: ({ params, body }) => {
            readStopRequest(body);
            return { status: 202, body: { run: api.stopRun(params[0] ?? '') } };
          },
        },
      },
    },
    {
      pattern: /^\/api\/runs\/([^/]+)\/stages\/([^/]+)\/output$/,
      operations: {
        GET: {
          id: 'getStageOutput',
          secured: true,
          handle: ({ params, query }) => {
            const { offset, limit, iteration } = readOutputQuery(query);
            return ok(
              api.getStageOutput(
                params[0] ?? '',
                params[1] ?? '',
                offset,
                limit,
                iteration,
              ),
            );
          },
        },
      },
    },
    {
      pattern: /^\/api\/runs\/([^/]+)\/resume$/,
      operations: {
        POST: {
          id: 'resumeRun',
          secured: true,
          handle: ({ params, body }) => {
            const { from_stage } = readResumeRequest(body);
            return {
              status: 202,
              body: api.resumeRun(params[0] ?? '', from_stage),
            };
          },
        },
      },
    },
    {
      pattern: /^\/api\/runs\/([^/]+)\/stages\/([^/]+)\/input$/,
      operations: {
        POST: {
          id: 'sendStageInput',
          secured: true,
          handle: ({ params, body }) => {
            const { text } = readStageInputRequest(body);
            return {
              status: 202,
              body: api.sendStageInput(params[0] ?? '', params[1] ?? '', text),
            };
          },
        },
      },
    },
    {
      pattern: /^\/api\/runs\/([^/]+)\/stages\/([^/]+)\/answer$/,
      operations: {
        POST: {
          id: 'answerStage',
          secured: true,
          maxBody: MAX_ANSWER_BODY_BYTES,
          handle: ({ params, body }) =>
            ok({
              run: api.answerStage(
                params[0] ?? '',
                params[1] ?? '',
                readStageAnswerRequest(body),
              ),
            }),
        },
      },
    },
    {
      pattern: /^\/api\/agents$/,
      operations: {
        GET: {
          id: 'listAgents',
          secured: true,
          handle: () => ok(api.listAgents()),
        },
      },
    },
  ];
  return routes;
}
