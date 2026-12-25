// SPDX-License-Identifier: Apache-2.0
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { sharedSession } from '../support/session';
import { rootName, stopLiveRuns } from '../support/stub-workflow';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';

// A person at each gate of a run on the real server, through the page. The cases need a server that reads the gate keys
// and the project that `scripts/e2e-real.sh` makes, which holds the workflow `gates` (`e2e/real/gates.yml`) and says
// where it is in `WC_REAL_PROJECT`. `playwright.config.ts` lists them only when `WC_REAL_GATES` is 1, which the script
// sets when the server takes the workflow.
//
// Opening a recipe moves the root of the server's one session, so this runs with the saving specs, late, and puts the
// root back on the recipe it found, where the specs after it expect it.

const PROJECT = process.env['WC_REAL_PROJECT'] ?? '';
if (PROJECT === '') {
  throw new Error(
    'WC_REAL_PROJECT names the project of the real server, which scripts/e2e-real.sh sets.',
  );
}
const FILES = ['REVIEW-NOTE.md', 'AREA.md', 'LIMIT.md'];
// The stand-in `kiro-cli` takes two seconds for each agent stage.
const SLOW = { timeout: 15_000 };

const read = (name: string) => readFileSync(join(PROJECT, name), 'utf8');
const gate = (page: Page) => page.getByTestId('run-gate-form');

// `onRoot` is the recipe that the session reports as open, which the start screen offers to keep. The shared session
// names the recipe that the run began on, so a case that moves the root back to it gives the root it moved to.
async function openRecipe(page: Page, name: string, onRoot?: string) {
  const canvas = new WorkflowCanvasPage(page);
  await canvas.openStartScreen(
    onRoot === undefined ? undefined : { ...sharedSession(), root: onRoot },
  );
  // The recipe the page is on is offered as the one to keep, and the others to open.
  const keep = page.getByRole('button', { name: `Keep editing ${name}` });
  // The recipe may be one of this project or one of all projects, so the button is matched up to its scope.
  const open = page.getByRole('button', { name: `Open ${name}, ` });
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

// The recipe that the server has open when this file starts, which the cases put back, so the specs after them find the
// root where they would on the stub. The shared session names the recipe that the run began on, which an earlier spec may
// have moved, so the name is read from the server.
let rootBefore = 'hello';

test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext();
  rootBefore = await rootName(request);
  await request.dispose();
});

test.beforeEach(() => {
  for (const name of FILES) rmSync(join(PROJECT, name), { force: true });
});

// A case that fails in the middle leaves its run at a gate, which the next case and the restore of the root cannot start
// over, so every case ends by stopping what is left, through the API, and checking that no run goes.
test.afterEach(async ({ request }, testInfo) => {
  // The hook shares the 30 seconds of its case, which a case that failed on one of its own waits has used up, and the
  // stop waits up to 30 seconds itself (the stop of a run, and then the lock of the workspace).
  testInfo.setTimeout(testInfo.timeout + 30_000);
  await stopLiveRuns(request);
});

test.afterAll(async ({ browser, playwright }) => {
  // The restore is refused while a run goes, so what is left is stopped first.
  const request = await playwright.request.newContext();
  await stopLiveRuns(request);
  const onRoot = await rootName(request);
  await request.dispose();
  const page = await browser.newPage();
  try {
    await openRecipe(page, rootBefore, onRoot);
  } finally {
    await page.close();
  }
});

test('approves a review with a note, writes the note, and goes on to the input', async ({
  page,
}) => {
  await runToReview(page);

  await page.getByLabel('Note', { exact: true }).fill('Reads well.');
  await page.getByTestId('run-gate-approve').click();

  await expect(page.getByTestId('run-gate-instruction')).toHaveText(
    'Which part should it touch?',
    SLOW,
  );
  expect(read('REVIEW-NOTE.md')).toBe('Reads well.\n');
});

test('rejects a review, which sends the run back to the draft and asks again on the second pass', async ({
  page,
}) => {
  await runToReview(page);

  await page.getByTestId('run-gate-reject').click();

  // The review is blocked with REJECTED, the loop repeats the draft, and the review waits again, on pass 2.
  // The list of earlier passes is first, because pass 1 had none: it shows that the form on screen is the one of pass 2.
  await expect(page.getByRole('list', { name: 'Earlier passes' })).toHaveText(
    'Pass 1: rejected by a person',
    SLOW,
  );
  await expect(page.getByText('pass 2 of 2')).toBeVisible();
  await expect(page.getByTestId('run-gate-instruction')).toHaveText(
    'Read the greeting and decide.',
  );
  await expect(page.getByTestId('run-gate-approve')).toBeEnabled();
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

  await page.getByLabel('area', { exact: true }).fill('The command line.');
  await page.getByLabel('limit', { exact: true }).fill('Nothing else.');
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
