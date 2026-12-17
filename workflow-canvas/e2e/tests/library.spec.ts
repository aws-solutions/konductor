// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, openWith, test } from '../support/fixtures';
import { answerRunWith, runRow, running } from '../support/run-routes';

const READY = 'Adversarial pull request review';
const PLANNED = 'Design document creation';

async function openLibrary(page: Page) {
  await page.getByRole('button', { name: 'Library' }).click();
  await expect(page.getByText(READY)).toBeVisible();
}

test('lists and opens a ready library workflow read-only', async ({
  canvas,
}) => {
  await openLibrary(canvas.page);
  await canvas.page.getByRole('button', { name: `Open ${READY}` }).click();

  const back = canvas.page.getByRole('button', { name: 'Back to Library' });
  await expect(back).toBeFocused();
  await expect(canvas.page.getByTestId('read-only-note')).toBeVisible();
  await expect(canvas.page.getByTestId('node-stage-ingest')).toBeVisible();
  await expect(canvas.page.getByTestId('yaml-text')).not.toBeEditable();

  await back.click();
  await expect(
    canvas.page.getByRole('button', { name: `Open ${READY}` }),
  ).toBeFocused();
});

const READY_NAME = 'library/k-adversarial-pull-request-review';

async function takeToRun(page: Page, title: string) {
  await openLibrary(page);
  await page.getByRole('button', { name: `Open ${title}` }).click();
  await page.getByRole('button', { name: `Run ${title} as it is` }).click();
}

test('offers no Run on an opened Library recipe on a server that cannot run one', async ({
  canvas,
}) => {
  await openLibrary(canvas.page);
  await canvas.page.getByRole('button', { name: `Open ${READY}` }).click();
  await expect(canvas.page.getByTestId('read-only-note')).toBeVisible();

  await expect(
    canvas.page.getByRole('button', { name: `Run ${READY} as it is` }),
  ).toHaveCount(0);
});

test('runs an opened Library recipe as it ships from Run, with no copy', async ({
  page,
}) => {
  const canvas = await openWith(page, ['startLibraryRun']);
  // A fixed answer, so the run reads the same on the stub and on a real
  // server, whose test project has tool files that make any run need trust.
  await answerRunWith(page, [running(1, 'ingest')], [runRow('running')], {
    finished: false,
  });
  const moved: string[] = [];
  page.on('request', (request) => {
    if (/\/copy$|\/api\/workflow\/open$/.test(request.url()))
      moved.push(request.url());
  });
  await takeToRun(page, READY);

  await canvas.expectTabShown('Run');
  await expect(page.locator('.wf-title-file')).toHaveText(READY_NAME);
  const start = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && request.url().endsWith('/api/run'),
  );
  await canvas.startRun();
  expect((await start).postDataJSON()).toMatchObject({ name: READY_NAME });
  await expect(canvas.runStatus).toContainText('Running ingest.');
  expect(moved).toEqual([]);
});

test('asks for trust under the Library name when the recipe has a run check', async ({
  page,
}) => {
  const canvas = await openWith(page, ['startLibraryRun']);
  await takeToRun(page, 'Verification with evidence');
  await expect(page.locator('.wf-title-file')).toHaveText('library/k-verify');

  await canvas.startRun();

  await expect(page.getByTestId('trust-command')).toHaveText(
    'konductor flow trust library/k-verify',
  );
});

test('lists a planned workflow under Upcoming with its reason and no buttons', async ({
  canvas,
}) => {
  await openLibrary(canvas.page);

  await expect(
    canvas.page.getByRole('heading', { name: 'Upcoming' }),
  ).toBeVisible();
  await expect(canvas.page.getByText(PLANNED)).toBeVisible();
  await expect(
    canvas.page.getByText(
      'The recipe needs multi-turn human input, approval and revision gates, a maker-checker loop and a capped adversarial loop.',
    ),
  ).toBeVisible();
  await expect(
    canvas.page.getByRole('button', { name: `Open ${PLANNED}` }),
  ).toHaveCount(0);
  await expect(
    canvas.page.getByRole('button', { name: `Copy and edit ${PLANNED}` }),
  ).toHaveCount(0);
});

test('keeps Copy and edit unavailable while a run is active', async ({
  canvas,
}) => {
  // The run is held at its first stage by a fixed answer. A run on the stub
  // passes draft in a moment, and a suite under load can read the strip after
  // the run has moved on, or ended, with nothing active left to find.
  await answerRunWith(canvas.page, [running(1, 'draft')], [runRow('running')], {
    finished: false,
  });
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Running draft.');

  await openLibrary(canvas.page);
  const copyAndEdit = canvas.page.getByRole('button', {
    name: `Copy and edit ${READY}`,
  });
  await expect(copyAndEdit).toHaveAttribute('aria-disabled', 'true');
  await copyAndEdit.hover();
  await expect(canvas.page.getByRole('tooltip')).toContainText(
    'A run is already active in this workspace.',
  );
});

test('shows a copy refusal when a run starts after the dialog opens', async ({
  canvas,
}) => {
  const refusal = 'A run is already active in this workspace.';
  await canvas.page.route('**/api/library/*/copy', (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: refusal,
        code: 'already_running',
        run_id: '20261024-0412-a7b3c',
      },
    }),
  );
  await openLibrary(canvas.page);
  await canvas.page
    .getByRole('button', { name: `Copy and edit ${READY}` })
    .click();
  const dialog = canvas.page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Create copy' }).click();

  await expect(dialog).toContainText(refusal);
  await expect(dialog).toBeVisible();
});

test('reports a workflow name clash without closing the dialog', async ({
  canvas,
}) => {
  await openLibrary(canvas.page);
  await canvas.page
    .getByRole('button', { name: `Copy and edit ${READY}` })
    .click();
  const dialog = canvas.page.getByRole('dialog');
  await dialog.getByLabel('Recipe name').fill('hello');
  await dialog.getByRole('button', { name: 'Create copy' }).click();

  await expect(dialog).toContainText(
    'A workflow with this name already exists.',
  );
  await expect(dialog).toBeVisible();
});

test('shows an empty Library explicitly', async ({ canvas }) => {
  await canvas.page.route('**/api/library', (route) =>
    route.fulfill({ json: { entries: [] } }),
  );

  await canvas.page.getByRole('button', { name: 'Library' }).click();

  await expect(
    canvas.page.getByText('No shipped recipes are available.'),
  ).toBeVisible();
});

test('has no accessibility violations in the Library in both themes', async ({
  canvas,
}) => {
  await openLibrary(canvas.page);
  await expectNoAccessibilityViolations(canvas.page);

  await canvas.switchTheme();
  await expectNoAccessibilityViolations(canvas.page);
});

test('lists your other recipes under Yours', async ({ canvas }) => {
  await openLibrary(canvas.page);

  await expect(
    canvas.page.getByRole('heading', { name: 'Yours' }),
  ).toBeVisible();
  const yours = canvas.page.getByRole('list', { name: 'Your recipes' });
  await expect(
    yours.getByRole('button', { name: 'Open weekly-notes, all projects' }),
  ).toBeVisible();
  await expect(yours.getByText('hello', { exact: true })).toHaveCount(0);
});

test('opens the copy dialog on its name field, and names a fix for capitals', async ({
  canvas,
}) => {
  await openLibrary(canvas.page);
  await canvas.page
    .getByRole('button', { name: `Copy and edit ${READY}` })
    .click();
  const dialog = canvas.page.getByRole('dialog', {
    name: 'Copy and edit this recipe',
  });
  const name = dialog.getByLabel('Recipe name');
  await expect(name).toBeFocused();

  await name.fill('Adversarial-Copy');
  await expect(
    dialog.getByText('Use lowercase: adversarial-copy'),
  ).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Create copy' }),
  ).toBeDisabled();
});
