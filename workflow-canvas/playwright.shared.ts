// SPDX-License-Identifier: Apache-2.0
import {
  devices,
  type PlaywrightTestConfig,
  type Project,
} from '@playwright/test';
import { appPort, originOf } from './stub-api/address';
import { exitOnConfigError } from './stub-api/config-error';
import { apiTargetOrExit } from './stub-api/target';
import { STUB_LAUNCH_CODE, webServersFor } from './stub-api/web-servers';

export { STUB_LAUNCH_CODE };

/**
 * Where the built page is served: `WC_APP_PORT`, or 4173. This is the only
 * place that reads the variable.
 */
export const APP_PORT = exitOnConfigError(() => appPort());
export const APP_URL = originOf(APP_PORT);

/**
 * Where the API listens during a run: the stub, or the server named by
 * `WC_API_TARGET`. This is the only place that reads the variable for
 * Playwright; the server definitions are in `stub-api/web-servers.ts`.
 */
export const API_TARGET = apiTargetOrExit();
export const API_URL = API_TARGET.origin;

/**
 * Whether the tests may save over the workflow of the server. The stub forgets
 * what is saved when it stops. A real server writes to its project, so only
 * `WC_SCRATCH_PROJECT=1` allows it, which `scripts/e2e-real.sh` sets for the
 * temporary project it starts the server on. This is the only place that
 * reads the variable.
 */
export const MAY_SAVE =
  API_TARGET.isStub || process.env.WC_SCRATCH_PROJECT === '1';

/**
 * One viewport and render mode for every project. With the pinned font and the
 * text flags below, a screenshot differs between runs only when the UI does.
 */
export const stableRendering: NonNullable<Project['use']> = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  colorScheme: 'light',
  reducedMotion: 'reduce',
  locale: 'en-US',
  timezoneId: 'UTC',
  launchOptions: {
    args: [
      // Rasterise text without host-specific hinting or subpixel (LCD)
      // smoothing.
      '--font-render-hinting=none',
      '--disable-lcd-text',
      // Draw every tile of a frame from scratch. Otherwise the browser keeps
      // the pixels it already has and redraws only the part that changed,
      // which leaves the rounded corner of a card or a button a shade off
      // from one capture of the same view to the next.
      '--disable-partial-raster',
      // Raster on one thread. Tiles rastered in parallel shade the anti-aliased
      // edge of a dot under a scaled canvas differently from run to run.
      '--num-raster-threads=1',
    ],
  },
};

/** The name of the project whose tests save to the server, one at a time. */
export const EDITING_PROJECT = 'editing';

/**
 * The tests to leave out, by whole title, one per line of `WC_E2E_SKIP`, as
 * `scripts/e2e-real.sh` sets it. They go in the config's `grepInvert`, which
 * also filters `functional` when it runs as the dependency of `editing`;
 * `--grep-invert` does not. This is the only place that reads the variable.
 */
function skippedTitles(): RegExp | undefined {
  const titles = (process.env.WC_E2E_SKIP ?? '').split('\n').filter(Boolean);
  if (titles.length === 0) return undefined;
  const escaped = titles.map((title) =>
    title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  return new RegExp(escaped.join('|'));
}

const SKIPPED = skippedTitles();

/** Settings shared by the functional run and the screenshot capture. */
export const sharedConfig: PlaywrightTestConfig = {
  ...(SKIPPED ? { grepInvert: SKIPPED } : {}),
  outputDir: 'test-results',
  // Opens the session that the tests share, once the servers are up.
  globalSetup: './e2e/global-setup.ts',
  forbidOnly: Boolean(process.env.CI),
  // A flaky test must fail the run, not pass on a retry.
  retries: 0,
  // A test that waits for something that never comes fails after 30 seconds, and a run that stops making progress ends
  // after 12 minutes with the tests it did not finish named, before the 15 minutes that the job may take.
  timeout: 30_000,
  // The first load of a worker is cold and slow on a loaded host, so an assertion waits longer than the 5 seconds that
  // Playwright gives it by default.
  expect: { timeout: 15_000 },
  globalTimeout: 12 * 60_000,
  use: { baseURL: APP_URL, trace: 'retain-on-failure' },
  webServer: webServersFor(API_TARGET, APP_PORT),
};
