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

/** The session that the global setup opened. */
export function sharedSession(): SessionReply {
  const stored = process.env[SESSION_ENV];
  if (!stored) throw new Error('The global setup did not open a session.');
  return JSON.parse(stored) as SessionReply;
}

/**
 * The shared session with those operations taken out of its `capabilities`,
 * so a test sees the page as it is against a server that does not serve them.
 * It works whichever server the run is against: a real server that already
 * serves fewer operations loses nothing more.
 */
export function sessionWithout(operations: readonly string[]): SessionReply {
  const session = sharedSession();
  const served = session.capabilities;
  // Taking an operation out of a list that is not there would leave the page
  // with an empty list, which reads as a server that serves nothing at all.
  if (served === undefined) {
    throw new Error('The session of this run lists no capabilities.');
  }
  return {
    ...session,
    capabilities: served.filter((one) => !operations.includes(one)),
  };
}
