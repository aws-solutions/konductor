// SPDX-License-Identifier: Apache-2.0
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';

// A person at each gate of a run on the real server, through the page. The cases need a server that reads the gate keys
// and the project that `scripts/e2e-real.sh` makes, which holds the workflow `gates` (`e2e/real/gates.yml`) and says
// where it is in `WC_REAL_PROJECT`. `playwright.config.ts` lists them only when `WC_REAL_GATES` is 1, which the script
// sets when the server takes the workflow.
//
// Opening a recipe moves the root of the server's one session, so this runs with the saving specs, late, and puts the
// root back on `hello`, where the specs before it of the saving project left it.
test.describe.configure({ mode: 'serial' });

const PROJECT = process.env['WC_REAL_PROJECT'] ?? '';
if (PROJECT === '') {
  throw new Error(
    'WC_REAL_PROJECT names the project of the real server, which scripts/e2e-real.sh sets.',
  );
}
const FILES = ['REVIEW-NOTE.md', 'AREA.md', 'LIMIT.md'];
// The stand-in `kiro-cli` takes two seconds for each agent stage.
const SLOW = { timeout: 30_000 };

const read = (name: string) => readFileSync(join(PROJECT, name), 'utf8');
const gate = (page: Page) => page.getByTestId('run-gate-form');

async function openRecipe(page: Page, name: string) {
  const canvas = new WorkflowCanvasPage(page);
  await canvas.openStartScreen();
  // The recipe the page is on is offered as the one to keep, and the others to open.
  const keep = page.getByRole('button', { name: `Keep editing ${name}` });
  const open = page.getByRole('button', { name: `Open ${name}, this project` });
  await expect(keep.or(open)).toBeVisible();
  if (await keep.isVisible()) await keep.click();
  else await open.click();
  await expect(canvas.title.locator('.wf-title-file')).toHaveText(name);
  return canvas;
}

/** Runs `gates` until its review waits for a person. */
async function runToReview(page: Page) {
  const canvas = await openRecipe(page, 'gates');
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(gate(page)).toBeVisible(SLOW);
  await expect(page.getByTestId('run-gate-instruction')).toHaveText(
    'Read the greeting and decide.',
  );
  return canvas;
}

async function stopLiveRun(page: Page) {
  await stopRun(new WorkflowCanvasPage(page));
}

/** Stops the run if one goes: Stop run is pressed when it can be, and the run is waited for until it has halted. */
async function stopRun(canvas: WorkflowCanvasPage) {
  const pressed = await canvas.stopRun.click({ timeout: 3000 }).then(
    () => true,
    () => false,
  );
  if (pressed) {
    await expect(canvas.runStatus).toContainText('Run halted', SLOW);
  }
}

test.beforeEach(() => {
  for (const name of FILES) rmSync(join(PROJECT, name), { force: true });
});

// A case that fails in the middle leaves its run at a gate, which the next case and the restore of the root cannot start
// over, so every case ends by stopping the run it left.
test.afterEach(async ({ page }) => {
  await stopLiveRun(page);
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await openRecipe(page, 'hello');
  await page.close();
});

test('approves a review with a note, writes the note, and goes on to the input', async ({
  page,
}) => {
  const canvas = await runToReview(page);

  await page.getByLabel('Note').fill('Reads well.');
  await page.getByTestId('run-gate-approve').click();

  await expect(page.getByTestId('run-gate-instruction')).toHaveText(
    'Which part should it touch?',
    SLOW,
  );
  expect(read('REVIEW-NOTE.md')).toBe('Reads well.\n');
  await stopRun(canvas);
});

test('rejects a review, which sends the run back to the draft and asks again on the second pass', async ({
  page,
}) => {
  const canvas = await runToReview(page);

  await page.getByTestId('run-gate-reject').click();

  // The review is blocked with REJECTED, the loop repeats the draft, and the review waits again, on pass 2.
  await expect(page.getByText('pass 2 of 2')).toBeVisible(SLOW);
  await expect(gate(page)).toBeVisible(SLOW);
  await expect(page.getByRole('list', { name: 'Earlier passes' })).toHaveText(
    'Pass 1: rejected by a person',
  );
  await stopRun(canvas);
});

test('answers an input, writes a file for each question, and the run passes', async ({
  page,
}) => {
  const canvas = await runToReview(page);
  await page.getByTestId('run-gate-approve').click();
  await expect(page.getByTestId('run-gate-instruction')).toHaveText(
    'Which part should it touch?',
    SLOW,
  );

  await page.getByLabel('area').fill('The command line.');
  await page.getByLabel('limit').fill('Nothing else.');
  await page.getByTestId('run-gate-send').click();

  await expect(canvas.runStatus).toContainText('Run passed', SLOW);
  expect(read('AREA.md')).toBe('The command line.\n');
  expect(read('LIMIT.md')).toBe('Nothing else.\n');
});

test('stops a run while it waits, and says the stage was stopped', async ({
  page,
}) => {
  const canvas = await runToReview(page);

  await canvas.stopRun.click();

  await expect(canvas.runStatus).toContainText('Run halted', SLOW);
  await expect(page.getByTestId('run-stage-panel')).toContainText(
    'The run was stopped while this stage ran, or before it started.',
  );
  await expect(gate(page)).toHaveCount(0);
});
