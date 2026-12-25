// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from '@playwright/test';
import {
  EDITING_PROJECT,
  MAY_SAVE,
  sharedConfig,
  stableRendering,
} from './playwright.shared';

// The default config, used by `npm run test:e2e`, a bare `npx playwright test`
// and editor integrations. It never includes the screenshot capture, so none
// of these can rewrite a committed file; see playwright.screenshots.config.ts.
export default defineConfig({
  ...sharedConfig,
  reporter: [['list'], ['html', { open: 'never' }]],
  projects: [
    { name: 'functional', testDir: 'e2e/tests', use: stableRendering },
    // These save to the stub, which keeps one workflow for all of them, so
    // they run after the others, which only read it. One worker for the whole
    // project, not just one test at a time within a file: `fullyParallel:
    // false` still lets a second spec file start on another worker, and two
    // workers writing to the one workflow would read each other's saves.
    // They save over the workflow of a real server too, so against one they
    // are listed only for the temporary project of `scripts/e2e-real.sh`.
    ...(MAY_SAVE
      ? [
          {
            name: EDITING_PROJECT,
            testDir: 'e2e/editing',
            // The cases that run a person through the gates of the real server need `scripts/e2e-real.sh` and a
            // binary that reads the gate keys, which says so with WC_REAL_GATES=1. Elsewhere they are not listed.
            testIgnore:
              process.env['WC_REAL_GATES'] === '1'
                ? []
                : ['**/zz-real-gates.spec.ts'],
            use: stableRendering,
            fullyParallel: false,
            workers: 1,
            dependencies: ['functional'],
          },
        ]
      : []),
  ],
});
