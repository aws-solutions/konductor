// SPDX-License-Identifier: Apache-2.0
import { test as base, type Page } from '@playwright/test';
import { STUB_LAUNCH_CODE } from '../../playwright.shared';
import {
  serverSession,
  sessionWith,
  sessionWithout,
  sharedSession,
  type SessionReply,
} from './session';
import { listOnlyOwnRuns } from './own-runs';
import { WorkflowCanvasPage } from './workflow-canvas-page';

export { expect } from '@playwright/test';

/**
 * `test` extended with a `canvas` page object that has already opened the
 * app with the launch code of the config.
 *
 * A launch code works once, and the global setup has used it. So the page's
 * own `POST /api/session` is answered with that session; every other call
 * goes to the API for real.
 */
export const test = base.extend<{ canvas: WorkflowCanvasPage }>({
  canvas: async ({ page }, use) => {
    await listOnlyOwnRuns(page);
    await page.route('**/api/session', (route) =>
      route.fulfill({ json: sharedSession() }),
    );
    const canvas = new WorkflowCanvasPage(page);
    await canvas.open(STUB_LAUNCH_CODE);
    await use(canvas);
    // A list read still in flight when the test ends must not fail it.
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
  },
});

async function openOn(
  page: Page,
  session: SessionReply,
): Promise<WorkflowCanvasPage> {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: session }),
  );
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);
  return canvas;
}

/**
 * Opens the page on a session that does not serve those operations, so the
 * controls for them are greyed with the reason. The route goes on before the
 * load, which is why this does not use the `canvas` fixture.
 */
export async function openWithout(
  page: Page,
  operations: readonly string[],
): Promise<WorkflowCanvasPage> {
  return openOn(page, sessionWithout(operations));
}

/**
 * Opens the page on a session that also lists those operations, as a server
 * newer than this copy of the contract does. Like `openWithout`, the route
 * goes on before the load.
 */
export async function openWith(
  page: Page,
  operations: readonly string[],
): Promise<WorkflowCanvasPage> {
  return openOn(page, sessionWith(operations));
}

/**
 * Opens the page on the session exactly as the server under test reported
 * it, so its own `capabilities` reach the page. Every other fixture here
 * hands the page a list of its own, so this is the one path on which the
 * page is driven by what a real session says.
 */
export async function openAsServed(page: Page): Promise<WorkflowCanvasPage> {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: serverSession() }),
  );
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);
  return canvas;
}

/** The params a test has the workflow declare beside the goal. */
export const DECLARED_PARAMS = {
  diff_input: {
    type: 'string',
    description: 'The diff to read.',
    required: true,
  },
  // Required and with a default, so the test that clears it goes through the
  // shape it is named for: a value the run leaves out and the server fills in.
  branch: { type: 'string', default: 'main', required: true },
};

/*
 * The stub serves one workflow for the whole run, and the sample declares
 * only the goal, so a test that needs declared params adds them to the
 * answer of `GET /api/workflow` on its way to the page. Everything else is
 * the stub's: the text, the stages and its own answer to a start.
 */
async function declareParams(page: Page): Promise<void> {
  await page.route('**/api/workflow', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const reply = await route.fetch();
    const body = (await reply.json()) as {
      view: { params?: Record<string, unknown> };
    };
    await route.fulfill({
      json: {
        ...body,
        view: {
          ...body.view,
          params: { ...body.view.params, ...DECLARED_PARAMS },
        },
      },
    });
  });
}

/** The checks a test has the workflow declare, with a stage waiting for one. */
export const DECLARED_CHECKS = [
  { id: 'readme-exists', file: 'README.md' },
  { id: 'tests-pass', run: ['make', 'test'] },
];

/**
 * Opens the page on the Run view with those checks declared. The stage
 * `draft` waits for `readme-exists`. A test gives the states of a run with
 * `answerRunWith`, so it sees a verified and a deferred check without waiting
 * for a server to run one.
 */
export async function openDeclaringChecks(
  page: Page,
): Promise<WorkflowCanvasPage> {
  return openRunWithFirstStage(
    page,
    { done_when: ['readme-exists'] },
    (view) => ({
      ...view,
      intent: { ...view.intent, accept: DECLARED_CHECKS },
    }),
  );
}

/** The outputs a test has the stage `draft` declare. */
export const DECLARED_OUTPUTS = { greeting: 'GREETING.md', notes: 'NOTES.md' };

/** Opens the page on the Run view with `draft` declaring those outputs. */
export async function openDeclaringOutputs(
  page: Page,
): Promise<WorkflowCanvasPage> {
  return openRunWithFirstStage(page, { outputs: DECLARED_OUTPUTS });
}

interface ServedView {
  intent: Record<string, unknown>;
  stages: Record<string, unknown>[];
}

// Opens the Run view with `keys` added to the first stage of the served
// view, and the rest of the view changed by `change`.
async function openRunWithFirstStage(
  page: Page,
  keys: Record<string, unknown>,
  change: (view: ServedView) => ServedView = (view) => view,
): Promise<WorkflowCanvasPage> {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await page.route('**/api/workflow', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const reply = await route.fetch();
    const body = (await reply.json()) as { view: ServedView };
    const [first, ...rest] = body.view.stages;
    await route.fulfill({
      json: {
        ...body,
        view: change({
          ...body.view,
          stages: [{ ...first, ...keys }, ...rest],
        }),
      },
    });
  });
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);
  await canvas.selectTab('Run');
  return canvas;
}

/**
 * Opens the page on the Run view with those params declared, and opens the
 * goal panel behind Run in the page header, where the boxes of those params
 * are. The routes go on before the load, which is why this does not use the
 * `next` fixture.
 */
export async function openDeclaringParams(
  page: Page,
): Promise<WorkflowCanvasPage> {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await declareParams(page);
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);
  await canvas.selectTab('Run');
  await canvas.openGoal();
  return canvas;
}

/*
 * The stub serves one workflow for every test, and the sample turns typing on
 * for no stage, so this adds `typed_input` to that stage in the answer of
 * `GET /api/workflow` on its way to the page. The route goes on before the
 * load.
 */
export async function typingOn(page: Page, stage: string): Promise<void> {
  await page.route('**/api/workflow', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const reply = await route.fetch();
    const body = (await reply.json()) as {
      view: { stages: Record<string, unknown>[] };
    };
    await route.fulfill({
      json: {
        ...body,
        view: {
          ...body.view,
          stages: body.view.stages.map((one) =>
            one.name === stage ? { ...one, typed_input: true } : one,
          ),
        },
      },
    });
  });
}

/** Opens the page with typing turned on for `stage`, on the shared session. */
export async function openTypingOn(
  page: Page,
  stage: string,
): Promise<WorkflowCanvasPage> {
  await typingOn(page, stage);
  return openOn(page, sharedSession());
}
