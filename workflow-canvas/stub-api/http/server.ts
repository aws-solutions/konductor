// SPDX-License-Identifier: Apache-2.0
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Agent } from '../core/agents.ts';
import type { Clock } from '../core/clock.ts';
import { ApiError } from '../core/errors.ts';
import { RunSimulator } from '../core/runs.ts';
import {
  FIXTURES,
  GATED_WORKFLOW,
  SAMPLE_FILES,
  SAMPLE_PROJECT_ROOT,
  SAMPLE_ROOT,
  SAMPLE_USER_FILES,
  type Behavior,
} from '../core/sample.ts';
import { WorkflowStore } from '../core/store.ts';
import type { ShippedWorkflow } from '../core/library.ts';
import { WorkflowApi } from '../core/workflow-api.ts';
import { DEFAULT_PORT, LOOPBACK, originOf } from '../address.ts';
import { dispatch, type Dispatcher } from './dispatch.ts';
import { errorReply, faultReply, send } from './respond.ts';
import type { Slice } from '../core/keys.ts';
import { buildRoutes } from './routes.ts';
import { SessionGate } from './session.ts';
import { newRunSuffix, newSecret, systemClock, timerPause } from './system.ts';

export interface StubOptions {
  /** `0` picks a free port. */
  port?: number;
  launchCode?: string;
  /** Lets the launch code be traded again; see `SessionGateOptions`. */
  reusableLaunchCode?: boolean;
  clock?: Clock;
  runSuffix?: () => string;
  /** How long each simulated stage takes. */
  stageMs?: number;
  /** The workflow files at the start, by name. */
  files?: Readonly<Record<string, string>>;
  /** The files of the user folder at the start, by name. */
  userFiles?: Readonly<Record<string, string>>;
  /** The project folder the session names; `null` for a session with none. */
  projectRoot?: string | null;
  /**
   * The workflow of the session. It is `hello`, which runs and passes. `null`
   * starts with no workflow open.
   */
  root?: string | null;
  /** How a run is answered. The default is that of the fixture of the root. */
  behavior?: Behavior;
  /** Replaces the sample shipped library in tests. */
  library?: readonly ShippedWorkflow[];
  /** Replaces the agent catalog in tests, including an empty one. */
  agents?: readonly Agent[];
  /** The newest slice the build reads. The default is that of a release; a test of the gate keys sets `'5'`. */
  build?: Slice;
  /** How a long poll waits. The default is a timer on the real clock. */
  pause?: (ms: number) => Promise<void>;
  /** Operations the session does not report; see `stub-api/capabilities.ts`. */
  without?: readonly string[];
  /**
   * Holds the first stage of a run until the test calls `release()`. The stub
   * ignores it: its run waits for its clock, which a long poll moves. The real
   * server puts its fake harness on a pipe, so a test does not depend on how
   * fast the harness ends a run.
   */
  hold?: boolean;
}

export interface RunningStub {
  /** The address the socket is bound to, as the operating system reports it. */
  host: string;
  port: number;
  origin: string;
  launchCode: string;
  close(): Promise<void>;
}

/** Starts the stub on the loopback address and resolves once it listens. */
export async function startStub(
  options: StubOptions = {},
): Promise<RunningStub> {
  const clock = options.clock ?? systemClock;
  const launchCode = options.launchCode ?? newSecret();
  const root =
    options.root === null ? undefined : (options.root ?? SAMPLE_ROOT);
  const api = new WorkflowApi({
    root,
    behavior:
      options.behavior ??
      (root === undefined ? undefined : FIXTURES[root]?.behavior),
    clock,
    library: options.library,
    agents: options.agents,
    ...(options.build === undefined ? {} : { build: options.build }),
    store: new WorkflowStore(
      options.files ??
        (options.build === '5'
          ? { ...SAMPLE_FILES, gated: GATED_WORKFLOW }
          : SAMPLE_FILES),
    ),
    userStore: new WorkflowStore(options.userFiles ?? SAMPLE_USER_FILES),
    projectRoot:
      options.projectRoot === null
        ? undefined
        : (options.projectRoot ?? SAMPLE_PROJECT_ROOT),
    runs: new RunSimulator({
      clock,
      suffix: options.runSuffix ?? newRunSuffix,
      stageMs: options.stageMs,
    }),
  });
  const session = new SessionGate({
    clock,
    launchCode,
    reusableLaunchCode: options.reusableLaunchCode,
  });
  const dispatcher: Dispatcher = {
    routes: buildRoutes(
      api,
      session,
      { clock, pause: options.pause ?? timerPause },
      options.without,
    ),
    session,
    port: () => portOf(server),
  };
  const server = createServer((req, res) => {
    dispatch(req, dispatcher)
      .catch((error: unknown) => {
        if (error instanceof ApiError) return errorReply(error);
        console.error(error);
        return faultReply();
      })
      .then((reply) => send(res, reply));
  });
  await listen(server, options.port ?? DEFAULT_PORT);
  session.openWindow();
  const { address, port } = server.address() as AddressInfo;
  return {
    host: address,
    port,
    origin: originOf(port),
    launchCode,
    close: () => close(server),
  };
}

function portOf(server: Server): number {
  return (server.address() as AddressInfo).port;
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}
