// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from '@playwright/test';
import { sharedSession, type SessionReply } from '../support/session';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const START = { level: 1, name: 'How do you want to start?' } as const;

// The first page load of a worker is cold, and on a loaded host it takes longer
// than the 5 seconds that an assertion waits by default. Only the wait for that
// first load gets the longer time; the other assertions keep the default.
const COLD_LOAD_MS = 15_000;

/**
 * A server started with no recipe open (`flow view` with no name, contract
 * 1.30.0): its session has no `root`, and `getWorkflow` is 409
 * `no_workflow_open` until a recipe is opened. Every other call goes to the
 * server under test, which lists the recipes and opens one.
 *
 * The 409 stands only while nothing is open, as on a real server: once the
 * server has answered an open with 200 the read goes through to it, so a read
 * after the open, and a reload, see the recipe.
 */
async function serveNothingOpen(page: Page): Promise<SessionReply> {
  let open = false;
  await page.route('**/api/workflow/open', async (route) => {
    const reply = await route.fetch();
    if (reply.status() === 200) open = true;
    await route.fulfill({ response: reply });
  });
  await page.route('**/api/workflow', (route) =>
    route.request().method() === 'GET' && !open
      ? route.fulfill({
          status: 409,
          json: {
            error: 'No workflow is open.',
            code: 'no_workflow_open',
            fix: 'Open one of your workflows, copy one from the Library, or make a new one.',
          },
        })
      : route.fallback(),
  );
  const session = sharedSession();
  delete session.root;
  return session;
}

test('lands on the start screen when the server has no recipe open, opens one from the list, and keeps it on a reload', async ({
  page,
}) => {
  const session = await serveNothingOpen(page);
  const canvas = new WorkflowCanvasPage(page);
  await canvas.openStartScreen(session, { timeout: COLD_LOAD_MS });

  // The page did not fail to load, and there is no recipe to keep editing.
  await expect(page.getByText('The recipe did not load')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /^Keep editing / }),
  ).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Design' })).toHaveCount(0);

  // The recipes of the server are listed, and one of them opens.
  await page.getByRole('button', { name: /^Open hello, / }).click();
  await canvas.expectWorkflowDrawn();
  // The page's own reads after the open reach the server, which has a recipe
  // now: the warning about the fields of a recipe is not drawn.
  await expect(page.getByTestId('next-data-error')).toHaveCount(0);

  // A reload resumes the kept session and finds the recipe, not the start
  // screen.
  await page.reload();
  await canvas.expectWorkflowDrawn();
  await expect(page.getByRole('heading', START)).toHaveCount(0);
  await expect(page.getByText('The recipe did not load')).toHaveCount(0);
});

test('goes back to the start screen on a reload while the server still has none open', async ({
  page,
}) => {
  const session = await serveNothingOpen(page);
  const canvas = new WorkflowCanvasPage(page);
  await canvas.openStartScreen(session, { timeout: COLD_LOAD_MS });

  await page.reload();

  await expect(page.getByRole('heading', START)).toBeVisible();
  await expect(page.getByText('The recipe did not load')).toHaveCount(0);
});
