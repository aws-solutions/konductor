// SPDX-License-Identifier: Apache-2.0
import type { PlaywrightTestConfig } from '@playwright/test';
import { DEFAULT_APP_PORT, LOOPBACK, originOf, portOf } from './address.ts';
import type { ApiTarget } from './target.ts';

/** The servers Playwright starts. This module reads no environment. */
export type WebServer = Extract<
  PlaywrightTestConfig['webServer'],
  { command: string }
>;

/** A real server must be started with this launch code. */
export const STUB_LAUNCH_CODE = 'e2e-launch-code-0123456789';

// Playwright stops the preview with SIGKILL, so it never removes its Vite lock
// file. In a container with no init the killed process stays a zombie that
// Vite counts as alive, and the next run refuses to start. --strictPort still
// fails a real clash on the port.
const appServer = (port: number): WebServer => ({
  name: 'app',
  command: `npm run build && npx vite preview --host ${LOOPBACK} --port ${port} --strictPort --bypass-lock`,
  url: originOf(port),
  reuseExistingServer: false,
  timeout: 120_000,
});

// The stub follows the contract here: its launch code works once, so a reload
// that works has resumed from the stored session.
const stubServer = (target: ApiTarget): WebServer => ({
  name: 'stub-api',
  command: 'npm run stub',
  env: {
    STUB_PORT: String(portOf(target.origin)),
    STUB_LAUNCH_CODE,
    // The stub reads the gate keys, as a build at slice 5 does, so a file with a gate can be saved and drawn.
    STUB_BUILD: '5',
  },
  // The stub answers 401 here until a session exists, which counts as up.
  url: `${target.origin}/api/workflow`,
  reuseExistingServer: false,
  timeout: 30_000,
});

/**
 * The servers a run depends on, started before and stopped after it. The app
 * is served from a production build. The stub API starts after the app build,
 * because its launch code works for 60 seconds. It starts only when it is the
 * target; a real server is started by whoever set `WC_API_TARGET`. The app
 * listens on `appPort`.
 */
export function webServersFor(
  target: ApiTarget,
  appPort: number = DEFAULT_APP_PORT,
): WebServer[] {
  const app = appServer(appPort);
  return target.isStub ? [app, stubServer(target)] : [app];
}
