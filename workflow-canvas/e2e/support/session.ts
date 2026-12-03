// SPDX-License-Identifier: Apache-2.0
import { API_URL, STUB_LAUNCH_CODE } from '../../playwright.shared';

const SESSION_ENV = 'WC_E2E_SESSION';

/** The launch code of the run: `WC_LAUNCH_CODE` for a server that made its own, else the one of the config. */
function launchCode(): string {
  return process.env.WC_LAUNCH_CODE ?? STUB_LAUNCH_CODE;
}

/** The reply of `POST /api/session`. */
export interface SessionReply {
  token: string;
  root: string;
  harness: string;
  api_version: number;
  capabilities?: string[];
}

/**
 * Trades the launch code of the config for a session. The code works once, so
 * this runs once per run, in the global setup, and every test shares the
 * result through `sharedSession`.
 */
export async function openSharedSession(): Promise<void> {
  const reply = await fetch(`${API_URL}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: API_URL },
    body: JSON.stringify({ code: launchCode() }),
  });
  if (!reply.ok) {
    throw new Error(
      `The API refused the launch code of the config (${reply.status}). ` +
        'A launch code works once and for 60 seconds: restart the server.',
    );
  }
  process.env[SESSION_ENV] = JSON.stringify(await reply.json());
}

/**
 * Every `operationId` of api/openapi.yaml. The session that these tests give
 * the page lists them all, whichever server the run is against, because a
 * spec routes whatever call it needs: a test that answers the event stream or
 * the library is standing in for a server that has them, and a page that read
 * the real list would refuse to call the route that test just answered.
 * `sessionWithout` is how a spec says a server has not got an operation, and
 * `e2e/tests/capabilities.spec.ts` reads what the page then shows.
 */
export const CONTRACT_OPERATIONS = [
  'createSession',
  'getWorkflow',
  'saveWorkflow',
  'checkWorkflow',
  'startRun',
  'getRun',
  'listAgents',
  'getRunEvents',
  'listRuns',
  'listLibrary',
  'getLibraryWorkflow',
  'copyLibraryWorkflow',
  'createWorkflow',
];

/** The session that the global setup opened, serving the whole contract. */
export function sharedSession(): SessionReply {
  const stored = process.env[SESSION_ENV];
  if (!stored) throw new Error('The global setup did not open a session.');
  return {
    ...(JSON.parse(stored) as SessionReply),
    capabilities: [...CONTRACT_OPERATIONS],
  };
}

/**
 * The shared session with those operations taken out of its `capabilities`,
 * so a test sees the page as it is against a server that does not serve them.
 * It reads the same whichever server the run is against.
 */
export function sessionWithout(operations: readonly string[]): SessionReply {
  return {
    ...sharedSession(),
    capabilities: CONTRACT_OPERATIONS.filter(
      (one) => !operations.includes(one),
    ),
  };
}
