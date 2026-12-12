// SPDX-License-Identifier: Apache-2.0
import { API_URL, STUB_LAUNCH_CODE } from '../../playwright.shared';
import { CONTRACT_OPERATIONS } from './contract-operations';

const SESSION_ENV = 'WC_E2E_SESSION';

/** The launch code of the run: `WC_LAUNCH_CODE` for a server that made its own, else the one of the config. */
function launchCode(): string {
  return process.env.WC_LAUNCH_CODE ?? STUB_LAUNCH_CODE;
}

/** The reply of `POST /api/session`. */
export interface SessionReply {
  token: string;
  /** Left out by a server with no workflow open (contract 1.20.0). */
  root?: string;
  harness: string;
  api_version: number;
  capabilities?: string[];
  project_root?: string;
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

export { CONTRACT_OPERATIONS };

/**
 * The session as the server under test reported it, `capabilities` and all.
 * `e2e/tests/server-capabilities.spec.ts` drives the page from this one, so
 * that the list a server really sends is read by something other than a
 * person at a browser.
 */
export function serverSession(): SessionReply {
  const stored = process.env[SESSION_ENV];
  if (!stored) throw new Error('The global setup did not open a session.');
  return JSON.parse(stored) as SessionReply;
}

/**
 * The session that the global setup opened, serving the whole contract. It
 * leaves out the project folder, whose path differs from server to server and
 * would change the top bar of every screenshot; `sessionWithProject` has it.
 */
export function sharedSession(): SessionReply {
  const session: SessionReply = { ...serverSession() };
  delete session.project_root;
  return { ...session, capabilities: [...CONTRACT_OPERATIONS] };
}

/** The shared session with the project folder that the server named. */
export function sessionWithProject(): SessionReply {
  const { project_root: projectRoot } = serverSession();
  return {
    ...sharedSession(),
    ...(projectRoot === undefined ? {} : { project_root: projectRoot }),
  };
}

/**
 * The shared session with those operations added to its `capabilities`, for
 * an operation the page calls that this copy of the contract does not have
 * yet. The page reads it only from a session that lists it.
 */
export function sessionWith(operations: readonly string[]): SessionReply {
  return {
    ...sharedSession(),
    capabilities: [...CONTRACT_OPERATIONS, ...operations],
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
