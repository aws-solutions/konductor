// SPDX-License-Identifier: Apache-2.0
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '../support/editing-fixtures';
import {
  openDeclaringChecks,
  openDeclaringOutputs,
  openDeclaringParams,
  openWith,
  openWithout,
} from '../support/fixtures';
import {
  answerKeptOutputWith,
  answerNoKeptOutput,
  answerRunStates,
  answerGateRun,
  answerRunWith,
  blocked,
  runBody,
  consoleLine,
  passed,
  passedWithOutputs,
  refuseRunsWith,
  runFinished,
  runPassed,
  runRow,
  running,
  waiting,
} from '../support/run-routes';
import {
  answerResumable,
  openHalted,
  OUTPUTS_CHANGED,
} from '../support/resume-routes';
import { saveFullPageScreenshot } from '../support/screenshots';
import {
  answerEachPass,
  FIRST_PASS,
  pass,
  serveLoop,
} from '../support/loop-routes';
import { MAX_GOAL_CHARS } from '../../stub-api/core/contract.ts';
import { overwriteWorkflow, SAMPLE_TEXT } from '../support/stub-workflow';
import type { DesignerPage } from '../support/designer-page';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';
import {
  sessionWith,
  sessionWithProject,
  type SessionReply,
} from '../support/session';
import {
  DOCS_GOAL,
  DOCS_PASSED_RUN,
  DOCS_ROOT,
  DOCS_RUN_PARAMS,
  DOCS_RUN_ROW,
  docsSession,
  openDocsRecipe,
  serveDocsRecipe,
} from '../support/docs-recipe';

// Run with `npm run screenshots`. These save the PNGs of the page views. They
// assert only what they must to reach the state they save.

test('capture the Library list', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await canvas.selectTab('Library');
  await expect(
    canvas.page.getByText('Adversarial pull request review'),
  ).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-library');
});

test('capture the Library list in the dark mode', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await canvas.switchTheme();
  await canvas.selectTab('Library');
  await expect(
    canvas.page.getByText('Adversarial pull request review'),
  ).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-library-dark');
});

// The wizard's two steps, with the same details typed into both, so the
// review shows the file that those details write.
async function openNewRecipe(canvas: WorkflowCanvasPage) {
  await canvas.selectTab('Library');
  await canvas.page.getByRole('button', { name: 'New recipe' }).click();
  const wizard = canvas.page.getByRole('dialog', {
    name: /New recipe: Step/,
  });
  await wizard.getByLabel('Recipe name').fill('review-this-change');
  await wizard
    .getByLabel('Outcome')
    .fill('The change is reviewed and the review notes are written down');
  await wizard.getByRole('radio', { name: /Draft then review/ }).check();
  return wizard;
}

test('capture the New recipe details step', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  const wizard = await openNewRecipe(canvas);
  await expect(wizard.getByText('New recipe: Step 1')).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-new-workflow-details');
});

test('capture the New recipe review step', async ({ canvas }) => {
  const wizard = await openNewRecipe(canvas);
  await wizard.getByRole('button', { name: 'Next' }).click();
  await expect(wizard.getByText('review-this-change.yml')).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-new-workflow-review');
});

test('capture the New recipe review step in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  const wizard = await openNewRecipe(canvas);
  await wizard.getByRole('button', { name: 'Next' }).click();
  await expect(wizard.getByText('review-this-change.yml')).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-new-workflow-review-dark');
});

// The `canvas` fixture leaves the start screen, so these open the page
// themselves.
async function openStartScreen(
  page: Page,
  session?: SessionReply,
): Promise<WorkflowCanvasPage> {
  const canvas = new WorkflowCanvasPage(page);
  await canvas.openStartScreen(session);
  return canvas;
}

test('capture the start screen', async ({ page }) => {
  await serveDocsRecipe(page);
  await openStartScreen(page, docsSession());

  await saveFullPageScreenshot(page, 'next-start');
});

test('capture the start screen in the dark mode', async ({ page }) => {
  await serveDocsRecipe(page);
  const canvas = await openStartScreen(page, docsSession());
  await canvas.switchTheme();

  await saveFullPageScreenshot(page, 'next-start-dark');
});

// A session that names its project, so the top bar shows the project line
// above the recipes that Open yours lists.
async function openYourRecipes(page: Page): Promise<WorkflowCanvasPage> {
  const canvas = await openStartScreen(page, sessionWithProject());
  await expect(page.getByRole('list', { name: 'Your recipes' })).toBeVisible();
  return canvas;
}

test('capture your recipes and the project folder on the start screen', async ({
  page,
}) => {
  await openYourRecipes(page);

  await saveFullPageScreenshot(page, 'next-start-yours');
});

test('capture your recipes and the project folder on the start screen in the dark mode', async ({
  page,
}) => {
  const canvas = await openYourRecipes(page);
  await canvas.switchTheme();

  await saveFullPageScreenshot(page, 'next-start-yours-dark');
});

// The same recipes under Yours in the Library, once the start screen is gone.
async function openLibraryYours(page: Page): Promise<WorkflowCanvasPage> {
  const canvas = await openStartScreen(page, sessionWithProject());
  await page.getByRole('button', { name: 'Keep editing hello' }).click();
  await canvas.selectTab('Library');
  await expect(page.getByRole('list', { name: 'Your recipes' })).toBeVisible();
  return canvas;
}

test('capture your recipes in the Library', async ({ page }) => {
  await openLibraryYours(page);

  await saveFullPageScreenshot(page, 'next-library-yours');
});

test('capture your recipes in the Library in the dark mode', async ({
  page,
}) => {
  const canvas = await openLibraryYours(page);
  await canvas.switchTheme();

  await saveFullPageScreenshot(page, 'next-library-yours-dark');
});

// A name typed with capitals, which the Blank dialog answers with the
// lowercase name to use.
async function nameBlankWithCapitals(page: Page) {
  await page.getByRole('button', { name: 'Start blank' }).click();
  const dialog = page.getByRole('dialog', { name: 'Blank recipe' });
  await dialog.getByLabel('Recipe name').fill('Test-Run');
  await expect(dialog.getByText('Use lowercase: test-run')).toBeVisible();
}

test('capture the Blank dialog naming the lowercase name', async ({ page }) => {
  await openStartScreen(page);
  await nameBlankWithCapitals(page);

  await saveFullPageScreenshot(page, 'next-start-blank-capitals');
});

test('capture the Blank dialog naming the lowercase name in the dark mode', async ({
  page,
}) => {
  const canvas = await openStartScreen(page);
  await canvas.switchTheme();
  await nameBlankWithCapitals(page);

  await saveFullPageScreenshot(page, 'next-start-blank-capitals-dark');
});

// A real copy would move the root of the one stub session that every other
// capture reads, so the copy is answered with the Library entry under its new
// name.
const COPY_NAME = 'review-from-library';

async function startFromLibraryOnRun(canvas: WorkflowCanvasPage) {
  const page = canvas.page;
  await page.route('**/api/library/*/copy', async (route) => {
    const entry = await route.fetch({
      url: route
        .request()
        .url()
        .replace(/\/copy$/, ''),
      method: 'GET',
    });
    const body = (await entry.json()) as { view: Record<string, unknown> };
    await route.fulfill({
      json: {
        ...body,
        name: COPY_NAME,
        read_only: false,
        view: { ...body.view, name: COPY_NAME },
      },
    });
  });
  await page.getByRole('button', { name: 'Start from Library' }).click();
  await page
    .getByRole('button', {
      name: 'Copy and run Adversarial pull request review',
    })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Copy and run this recipe',
  });
  await dialog.getByLabel('Recipe name').fill(COPY_NAME);
  await dialog.getByRole('button', { name: 'Create copy' }).click();
  await expect(page.getByText('Trust it before the first run')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Run' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
}

test('capture a Library start on Run with the trust note', async ({ page }) => {
  const canvas = await openStartScreen(page);
  await startFromLibraryOnRun(canvas);

  await saveFullPageScreenshot(page, 'next-start-run');
});

test('capture a Library start on Run with the trust note in the dark mode', async ({
  page,
}) => {
  const canvas = await openStartScreen(page);
  await canvas.switchTheme();
  await startFromLibraryOnRun(canvas);

  await saveFullPageScreenshot(page, 'next-start-run-dark');
});

test('capture the Library on a server that has not got it', async ({
  page,
}) => {
  const canvas = await openWithout(page, [
    'listLibrary',
    'getLibraryWorkflow',
    'copyLibraryWorkflow',
    'createWorkflow',
  ]);
  await canvas.selectTab('Library');
  await expect(page.getByTestId('library-unavailable')).toBeVisible();

  await saveFullPageScreenshot(page, 'next-library-unavailable');
});

test('capture the Library on a server that has not got it in the dark mode', async ({
  page,
}) => {
  const canvas = await openWithout(page, [
    'listLibrary',
    'getLibraryWorkflow',
    'copyLibraryWorkflow',
    'createWorkflow',
  ]);
  await canvas.switchTheme();
  await canvas.selectTab('Library');
  await expect(page.getByTestId('library-unavailable')).toBeVisible();

  await saveFullPageScreenshot(page, 'next-library-unavailable-dark');
});

test('capture the Run view on a server with no event stream', async ({
  page,
}) => {
  const canvas = await openWithout(page, ['getRunEvents']);
  await canvas.selectTab('Run');
  await expect(page.getByTestId('no-live-progress-note')).toBeVisible();

  await saveFullPageScreenshot(page, 'next-run-no-live-progress');
});

test('capture the Run view on a server with no event stream in the dark mode', async ({
  page,
}) => {
  const canvas = await openWithout(page, ['getRunEvents']);
  await canvas.switchTheme();
  await canvas.selectTab('Run');
  await expect(page.getByTestId('no-live-progress-note')).toBeVisible();

  await saveFullPageScreenshot(page, 'next-run-no-live-progress-dark');
});

async function capturePolledRun(page: Page, name: string, dark = false) {
  // The elapsed time is read from the clock, which is held so the label, and
  // the PNG with it, do not change with the moment of the capture. Only the
  // clock is held, not the timers, so the reads of the run still happen.
  await page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  await answerRunStates(
    page,
    [runBody({ draft: { status: 'passed' }, review: { status: 'running' } })],
    [runRow('running')],
  );
  const canvas = await openWithout(page, ['getRunEvents']);
  if (dark) await canvas.switchTheme();
  await canvas.selectTab('Run');
  await canvas.startRun('Add a greeting to the README');
  await expect(canvas.stageCard('review')).toContainText('Running');
  await expect(canvas.runStatus).toContainText('Elapsed 0:06');
  // Run has given its place to Stop run, which took the keyboard with it, so
  // the pointer and the focus are moved off it for the capture.
  await page.mouse.move(0, 0);
  await canvas.stopRun.blur();

  await saveFullPageScreenshot(page, name);
}

test('capture a run followed by reading the run', async ({ page }) => {
  await capturePolledRun(page, 'next-run-polled');
});

test('capture a run followed by reading the run in the dark mode', async ({
  page,
}) => {
  await capturePolledRun(page, 'next-run-polled-dark', true);
});

// One of the ported recipes on the canvas, with its checks and params.
async function openContextGathering(canvas: WorkflowCanvasPage) {
  await canvas.selectTab('Library');
  await canvas.page
    .getByRole('button', { name: 'Open Context gathering' })
    .click();
  await expect(canvas.page.getByTestId('read-only-note')).toBeVisible();
}

test('capture the recipe fidelity context gathering canvas', async ({
  canvas,
}) => {
  await openContextGathering(canvas);
  await saveFullPageScreenshot(canvas.page, 'next-library-context-gathering');
});

test('capture the recipe fidelity context gathering canvas in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await openContextGathering(canvas);
  await saveFullPageScreenshot(
    canvas.page,
    'next-library-context-gathering-dark',
  );
});

// The principal engineer design review recipe on the canvas.
async function openDesignReview(canvas: WorkflowCanvasPage) {
  await canvas.selectTab('Library');
  await canvas.page
    .getByRole('button', { name: 'Open Principal engineer design review' })
    .click();
  await expect(canvas.page.getByTestId('read-only-note')).toBeVisible();
}

test('capture the principal engineer design review canvas', async ({
  canvas,
}) => {
  await openDesignReview(canvas);
  await saveFullPageScreenshot(canvas.page, 'next-library-design-review');
});

test('capture the principal engineer design review canvas in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await openDesignReview(canvas);
  await saveFullPageScreenshot(canvas.page, 'next-library-design-review-dark');
});

test('capture a read-only Library workflow', async ({ canvas }) => {
  await canvas.selectTab('Library');
  await canvas.page
    .getByRole('button', { name: 'Open Adversarial pull request review' })
    .click();
  await expect(canvas.page.getByTestId('read-only-note')).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-library-entry');
});

test('capture a read-only Library workflow in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await canvas.selectTab('Library');
  await canvas.page
    .getByRole('button', { name: 'Open Adversarial pull request review' })
    .click();
  await expect(canvas.page.getByTestId('read-only-note')).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-library-entry-dark');
});

// On a server that runs a Library recipe as it ships, the opened entry has Run.
async function openRunnableEntry(page: Page, dark = false) {
  const canvas = await openWith(page, ['startLibraryRun']);
  if (dark) await canvas.switchTheme();
  await canvas.selectTab('Library');
  await page
    .getByRole('button', { name: 'Open Adversarial pull request review' })
    .click();
  await expect(page.getByTestId('read-only-note')).toBeVisible();
  await expect(
    page.getByRole('button', {
      name: 'Run Adversarial pull request review as it is',
    }),
  ).toBeVisible();
  return canvas;
}

test('capture Run on an opened Library recipe', async ({ page }) => {
  await openRunnableEntry(page);
  await saveFullPageScreenshot(page, 'next-library-entry-run');
});

test('capture Run on an opened Library recipe in the dark mode', async ({
  page,
}) => {
  await openRunnableEntry(page, true);
  await saveFullPageScreenshot(page, 'next-library-entry-run-dark');
});

// A read-only entry in half a screen: the description, then the drawing.
async function openEntryNarrow(canvas: WorkflowCanvasPage, dark = false) {
  await canvas.page.setViewportSize({ width: 720, height: 900 });
  if (dark) await canvas.switchTheme();
  await canvas.selectTab('Library');
  await canvas.page
    .getByRole('button', { name: 'Open Adversarial pull request review' })
    .click();
  await expect(canvas.page.getByTestId('node-stage-ingest')).toBeInViewport();
}

test('capture a read-only Library workflow in a narrow window', async ({
  canvas,
}) => {
  await openEntryNarrow(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-library-entry-narrow');
});

test('capture a read-only Library workflow in a narrow window in the dark mode', async ({
  canvas,
}) => {
  await openEntryNarrow(canvas, true);

  await saveFullPageScreenshot(canvas.page, 'next-library-entry-narrow-dark');
});

test('capture the Design view', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await expect(canvas.stageCard('plan')).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-design');
});

test('capture the Design view in the dark mode', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await canvas.switchTheme();
  await expect(canvas.stageCard('plan')).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-design-dark');
});

test('capture the Design view with the keys of a stage', async ({ canvas }) => {
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  await expect(
    canvas.page
      .getByRole('tabpanel', { name: 'Properties' })
      .getByLabel('name', { exact: true }),
  ).toHaveValue('draft');

  await saveFullPageScreenshot(canvas.page, 'next-design-properties');
});

test('capture the stage panel in the dark mode', async ({ canvas }) => {
  await canvas.switchTheme();
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  await expect(
    canvas.page
      .getByRole('tabpanel', { name: 'Properties' })
      .getByText('Other fields'),
  ).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-design-properties-dark');
});

test('capture the Design view with a stage output', async ({ canvas }) => {
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  const panel = canvas.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add output' }).click();
  await panel.getByRole('textbox', { name: 'Output name 1' }).fill('design');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('DESIGN.md');

  await saveFullPageScreenshot(canvas.page, 'next-design-outputs');
});

test('capture a drawn data link', async ({ canvas }) => {
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  const panel = canvas.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add output' }).click();
  await panel.getByRole('textbox', { name: 'Output name 1' }).fill('design');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('DESIGN.md');
  await panel
    .getByRole('textbox', { name: 'prompt', exact: true })
    .fill('Read {draft.design}.');
  await canvas.page.getByTestId('node-stage-review').click();
  await panel
    .getByRole('textbox', { name: 'prompt', exact: true })
    .fill('Read {draft.design}.');
  await expect(
    canvas.page.getByRole('group', {
      name: 'Output design from stage draft to stage review',
    }),
  ).toBeVisible();
  await expect(
    canvas.page.getByRole('group', {
      name: 'Output design from stage draft to stage draft',
    }),
  ).toBeVisible();
  // Wait for the flow check to settle, so the pill is the same on every run.
  await expect(canvas.page.getByTestId('floor-bar')).toContainText(
    'Flow valid',
  );

  await saveFullPageScreenshot(canvas.page, 'next-design-links-draw');
});

// The dialog as it opens: no error yet, examples in the empty fields.
async function openLinkDialog(canvas: WorkflowCanvasPage) {
  await canvas.page.getByTestId('node-stage-review').click();
  await canvas.page.getByTestId('node-stage-draft').click();
  await canvas.page.getByRole('button', { name: 'Link output to...' }).click();
  await canvas.page.getByRole('menuitem', { name: 'review' }).click();
  const dialog = canvas.page.getByTestId('link-output-dialog');
  await expect(
    dialog.getByRole('textbox', { name: 'Output name' }),
  ).toBeFocused();
}

test('capture the data-link dialog as it opens', async ({ canvas }) => {
  await openLinkDialog(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-design-link-dialog-open');
});

test('capture the data-link dialog as it opens in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await openLinkDialog(canvas);

  await saveFullPageScreenshot(
    canvas.page,
    'next-design-link-dialog-open-dark',
  );
});

test('capture the data-link creation dialog', async ({ canvas }) => {
  await canvas.page.getByTestId('node-stage-review').click();
  await canvas.page.getByTestId('node-stage-draft').click();
  await canvas.page.getByRole('button', { name: 'Link output to...' }).click();
  await canvas.page.getByRole('menuitem', { name: 'review' }).click();
  const dialog = canvas.page.getByTestId('link-output-dialog');
  await dialog.getByRole('textbox', { name: 'Output name' }).fill('design');
  await dialog.getByRole('textbox', { name: 'Output path' }).fill('DESIGN.md');
  await saveFullPageScreenshot(canvas.page, 'next-design-link-dialog');
  await dialog
    .getByRole('button', { name: 'Link output', exact: true })
    .click();
  await expect(
    canvas.page.getByRole('group', {
      name: 'Output design from stage draft to stage review',
    }),
  ).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-design-links');
});

test('capture the Design view with acceptance checks', async ({ canvas }) => {
  await canvas.page
    .getByRole('button', { name: /checks 1, edit acceptance checks/ })
    .click();
  await expect(
    canvas.page
      .getByRole('tabpanel', { name: 'Properties' })
      .getByRole('textbox', { name: 'Check file 1' }),
  ).toHaveValue('README.md');

  await saveFullPageScreenshot(canvas.page, 'next-design-checks');
});

test('capture the check editor in the dark mode', async ({ canvas }) => {
  await canvas.switchTheme();
  await canvas.page
    .getByRole('button', { name: /checks 1, edit acceptance checks/ })
    .click();
  await expect(
    canvas.page
      .getByRole('tabpanel', { name: 'Properties' })
      .getByRole('textbox', { name: 'Check file 1' }),
  ).toHaveValue('README.md');

  await saveFullPageScreenshot(canvas.page, 'next-design-checks-dark');
});

test('capture the Design view with workflow parameters', async ({ canvas }) => {
  await canvas.page
    .getByRole('button', {
      name: 'params 1, edit declared parameters',
    })
    .click();
  await expect(
    canvas.page
      .getByRole('tabpanel', { name: 'Properties' })
      .getByRole('textbox', { name: 'description' }),
  ).toHaveValue('What the workflow should accomplish.');

  await saveFullPageScreenshot(canvas.page, 'next-design-params');
});

test('capture the filtered Components tray', async ({ canvas }) => {
  await canvas.page
    .getByRole('searchbox', { name: 'Filter components' })
    .fill('architect');
  await expect(
    canvas.page
      .getByRole('region', { name: 'Components' })
      .getByRole('button', { name: /k-architect/ }),
  ).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-design-tray');
});

test('capture the Design view with a prompt being typed', async ({
  canvas,
}) => {
  const properties = canvas.page.getByRole('tabpanel', { name: 'Properties' });
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  const prompt = properties.getByLabel('prompt', { exact: true });
  await expect(prompt).toBeEditable();

  await prompt.fill('Write a warmer greeting to README.md.');
  await expect(canvas.page.getByTestId('save-status')).toContainText(
    'Unsaved changes',
  );

  await saveFullPageScreenshot(canvas.page, 'next-design-prompt');
});

// Run on an opened Library recipe takes it to the Run view with its own params.
async function openLibraryRunView(page: Page, dark = false) {
  const canvas = await openRunnableEntry(page, dark);
  await page
    .getByRole('button', {
      name: 'Run Adversarial pull request review as it is',
    })
    .click();
  await expect(page.locator('.wf-title-file')).toHaveText(
    'library/k-adversarial-pull-request-review',
  );
  await canvas.openGoal();
  await expect(page.getByLabel('output_file')).toHaveValue(
    'adversarial-review-report.md',
  );
}

test('capture the Run view of a Library recipe run as it ships', async ({
  page,
}) => {
  await openLibraryRunView(page);
  await saveFullPageScreenshot(page, 'next-library-run-view');
});

test('capture the Run view of a Library recipe run as it ships in the dark mode', async ({
  page,
}) => {
  await openLibraryRunView(page, true);
  await saveFullPageScreenshot(page, 'next-library-run-view-dark');
});

test('capture the Run view before a run', async ({ canvas }) => {
  await canvas.selectTab('Run');
  await expect(canvas.runOpener).toBeVisible();

  await saveFullPageScreenshot(canvas.page, 'next-run-idle');
});

test('capture the Run view asking for the declared params', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page);
  await canvas.selectTab('Run');
  await canvas.openGoal();
  await expect(canvas.page.getByLabel('limit_per_minute')).toHaveValue('60');

  await saveFullPageScreenshot(canvas.page, 'next-run-params');
});

// A browser in half a screen, where Run sits too near the left edge for the
// panel to open leftward from it.
async function openParamsNarrow(page: Page, dark = false) {
  await page.setViewportSize({ width: 480, height: 900 });
  const canvas = await openDeclaringParams(page);
  if (dark) {
    await page.keyboard.press('Escape');
    await canvas.switchTheme();
    await canvas.openGoal();
  }
  await expect(canvas.page.getByLabel('branch')).toHaveValue('main');
  return canvas;
}

test('capture the Run params panel in a narrow window', async ({ page }) => {
  const canvas = await openParamsNarrow(page);

  await saveFullPageScreenshot(canvas.page, 'next-run-params-narrow');
});

test('capture the Run params panel in a narrow window in the dark mode', async ({
  page,
}) => {
  const canvas = await openParamsNarrow(page, true);

  await saveFullPageScreenshot(canvas.page, 'next-run-params-narrow-dark');
});

test('capture the Run view after a run has passed', async ({ canvas }) => {
  await answerRunWith(canvas.page, [
    running(1, 'draft'),
    passed(2, 'draft'),
    running(3, 'review'),
    passed(4, 'review'),
    runPassed(5),
  ]);
  await canvas.selectTab('Run');

  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );

  await saveFullPageScreenshot(canvas.page, 'next-run-passed');
});

test('capture the Run view after a run has passed, in the dark mode', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, [
    running(1, 'draft'),
    passed(2, 'draft'),
    running(3, 'review'),
    passed(4, 'review'),
    runPassed(5),
  ]);
  await canvas.switchTheme();
  await canvas.selectTab('Run');

  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );

  await saveFullPageScreenshot(canvas.page, 'next-run-passed-dark');
});

// A run that passed, with the Output tab of `draft` open on the path it
// reported when it passed.
async function outputOfPassedStage(canvas: WorkflowCanvasPage): Promise<void> {
  await answerRunWith(canvas.page, [
    running(1, 'draft'),
    passedWithOutputs(2, 'draft', ['README.md']),
    running(3, 'review'),
    passedWithOutputs(4, 'review', []),
    runPassed(5),
  ]);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.stageCard('draft').click();
  await canvas.stageTab('Output').click();
  await expect(
    canvas.page.getByRole('list', { name: 'Reported when it passed' }),
  ).toHaveText('README.md');
  // The pointer is on the tab it just pressed, which draws a hover state.
  await canvas.page.mouse.move(0, 0);
}

test('capture the Output tab of a passed stage', async ({ canvas }) => {
  await outputOfPassedStage(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-stage-outputs');
});

test('capture the Output tab of a passed stage in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await outputOfPassedStage(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-stage-outputs-dark');
});

// A run that passed, with the Agent tab of `implement` open on what its
// session kept: its final message, the tail of its error output and a
// harness note.
async function keptOutputOfPassedStage(
  canvas: WorkflowCanvasPage,
): Promise<void> {
  await answerRunWith(canvas.page, DOCS_PASSED_RUN, [DOCS_RUN_ROW]);
  await answerKeptOutputWith(canvas.page, [
    {
      kind: 'final',
      text: 'Added the limiter in src/middleware/rate-limit.ts with 6 tests, and the rate_limit.per_minute setting (default 60).',
    },
    {
      kind: 'stderr',
      text: 'warning: /api/health and /api/metrics have no limit',
    },
    { kind: 'note', text: 'The session ended after 3 turns.' },
  ]);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.stageCard('implement').click();
  await expect(canvas.keptOutput('implement')).toContainText('Note');
  // The pointer is on the card it just pressed, which draws a hover state.
  await canvas.page.mouse.move(0, 0);
}

test('capture the kept output of a passed stage', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await keptOutputOfPassedStage(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-stage-kept-output');
});

test('capture the kept output of a passed stage in the dark mode', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page);
  await canvas.switchTheme();
  await keptOutputOfPassedStage(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-stage-kept-output-dark');
});

test('capture the Run view with a verified check and a deferred one', async ({
  page,
}) => {
  const canvas = await openDeclaringChecks(page);
  await answerRunWith(
    canvas.page,
    [
      running(1, 'draft'),
      passed(2, 'draft'),
      running(3, 'review'),
      passed(4, 'review'),
      runPassed(5),
    ],
    undefined,
    { checks: { 'readme-exists': 'verified', 'tests-pass': 'deferred' } },
  );

  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );
  // The states are behind the count on the floor bar, which opens the list.
  await canvas.checksCount.click();
  await expect(canvas.page.getByTestId('run-checks-panel')).toBeVisible();
  // The pointer is still on the count, which draws a hover state; a capture
  // takes the page without it.
  await canvas.page.mouse.move(0, 0);

  await saveFullPageScreenshot(canvas.page, 'next-run-checks');
});

test('capture the Stages tab of a run', async ({ canvas }) => {
  // The elapsed times of the rows are read from the clock, so it is held at a
  // fixed instant: without this the figures, and the PNG with them, change
  // with the moment of the capture.
  await canvas.page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  await answerRunWith(
    canvas.page,
    [
      running(1, 'draft'),
      consoleLine(2, 'draft', 1, 'Writing README.md'),
      passed(3, 'draft'),
      running(4, 'review'),
      consoleLine(5, 'review', 1, 'Checking the greeting is clear'),
    ],
    [runRow('running')],
    { finished: false },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Running review.');

  await canvas.stageTab('Stages').click();
  await expect(canvas.stageRow('draft')).toBeVisible();
  // The pointer is on the tab it just pressed, which draws a hover state.
  await canvas.page.mouse.move(0, 0);

  await saveFullPageScreenshot(canvas.page, 'next-run-stages');
});

// The recipe is not trusted, so the run is waiting for the person: the card
// of the stage nothing can start at, the first row of the Stages list and the
// notice in the floor bar all say so. The dialog is closed first, so the
// capture is of the pattern alone.
async function waitingForTrust(canvas: WorkflowCanvasPage): Promise<void> {
  await refuseRunsWith(canvas.page, 409, {
    error:
      'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
    code: 'trust_required',
    fix: 'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.',
  });
  await canvas.selectTab('Run');
  await canvas.startRun();
  await canvas.page.getByTestId('trust-command').waitFor();
  await canvas.page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(canvas.attentionNotice).toBeVisible();
  await canvas.page.mouse.move(0, 0);
}

test('capture a recipe that is waiting for the person', async ({ canvas }) => {
  await waitingForTrust(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-waiting');
});

test('capture that in the dark mode', async ({ canvas }) => {
  await canvas.switchTheme();
  await waitingForTrust(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-waiting-dark');
});

// A run the page did not start: it was going before the reload, so the Run
// view gives its goal from the list of past runs. A server cuts a goal longer
// than MAX_GOAL_CHARS to that length, so this one is cut there, and the note
// says so. The clock is fixed, as for the running capture, so the elapsed
// time is the same on every capture. Its event has no `at`, so the stage
// time is the one the page watched since the reload.
const CUT_GOAL =
  'Write the release note for version 2.1 and list every change to the Run view, the Library and the command line, with a link to the pull request. '
    .repeat(15)
    .slice(0, MAX_GOAL_CHARS);

async function joinedWithCutGoal(canvas: WorkflowCanvasPage) {
  await canvas.page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  await answerRunWith(
    canvas.page,
    [running(1, 'draft')],
    [
      {
        ...runRow('running'),
        goal: CUT_GOAL,
        goal_truncated: true,
      },
    ],
    { finished: false },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Running draft.');
  await canvas.page.reload();
  await canvas.title.waitFor();
  await canvas.selectTab('Run');
  await expect(canvas.page.getByTestId('run-inputs-note')).toContainText(
    'too long to show whole',
  );
  await expect(canvas.runStatus).toContainText('Elapsed 0:06');
  await canvas.page.mouse.move(0, 0);
}

test('capture the Run view of a run it did not start, with a cut goal', async ({
  canvas,
}) => {
  await joinedWithCutGoal(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-joined-goal');
});

test('capture the Run view of a run it did not start, in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await joinedWithCutGoal(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-joined-goal-dark');
});

// The same run taken up after a reload, with the `at` a server sends on each
// stage event, so the stage is timed from its own start and not from the
// reload.
async function joinedWithStageTimes(canvas: WorkflowCanvasPage) {
  await canvas.page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  await answerRunWith(
    canvas.page,
    [running(1, 'draft', '2026-10-24T04:12:05Z')],
    [runRow('running')],
    { finished: false },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Running draft.');
  await canvas.page.reload();
  await canvas.title.waitFor();
  await canvas.selectTab('Run');
  await expect(canvas.stageTile('Time')).toContainText('0:06');
  await expect(canvas.runStatus).toContainText('Elapsed 0:06');
  await canvas.page.mouse.move(0, 0);
}

test('capture a run it did not start, timed from its events', async ({
  canvas,
}) => {
  await joinedWithStageTimes(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-joined-timed');
});

test('capture a run it did not start, timed from its events, in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await joinedWithStageTimes(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-joined-timed-dark');
});

// With the dialog open, an arm64 host draws the dimmed page behind it one
// level of colour off, so the committed PNG is the one that CI draws (see
// Screenshots in the README).
test('capture the Run view when a run needs trust', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await refuseRunsWith(canvas.page, 409, {
    error:
      'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
    code: 'trust_required',
    fix: `Run \`konductor flow trust ${DOCS_ROOT}\` in a terminal in the project folder, then press Run again.`,
  });
  await canvas.selectTab('Run');
  await expect(canvas.runOpener).toBeVisible();

  await canvas.startRun();
  await canvas.page.getByTestId('trust-command').waitFor();

  await saveFullPageScreenshot(canvas.page, 'next-run-trust-required');
});

// The runs below answer with fixed replies, not a run on the stub, so a
// capture never races the three seconds that a stage takes there.
test('capture the Run view while the first stage runs', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  // A run that is still going shows an elapsed time read from the clock, so
  // the clock is held at a fixed instant six seconds after the `started_at`
  // of the row below. Without this the label, and the PNG with it, change
  // with the moment of the capture. Only the clock is fixed, not the timers,
  // so the follower still reads the run.
  await canvas.page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  await answerRunWith(
    canvas.page,
    [running(1, 'plan')],
    [{ ...runRow('running'), goal: DOCS_GOAL }],
    { finished: false },
  );
  await canvas.selectTab('Run');
  await expect(canvas.runOpener).toBeVisible();

  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Running plan.');
  await expect(canvas.runStatus).toContainText('Elapsed 0:06');
  // Run has given its place to Stop run, which took the keyboard with it.
  // The pointer and the focus are moved off it, so the capture takes the page
  // without a hover or a focus ring on that control.
  await canvas.page.mouse.move(0, 0);
  await canvas.stopRun.blur();

  await saveFullPageScreenshot(canvas.page, 'next-run-running');
});

// The same run on a server that lists `stopRun`, where Stop run is on.
async function captureStoppableRun(page: Page, name: string, dark = false) {
  await page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  const canvas = await openDocsRecipe(page, {
    session: docsSession(sessionWith(['stopRun'])),
  });
  await answerRunWith(
    page,
    [running(1, 'plan')],
    [{ ...runRow('running'), goal: DOCS_GOAL }],
    { finished: false },
  );
  if (dark) await canvas.switchTheme();
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Elapsed 0:06');
  await expect(canvas.stopRun).toBeEnabled();
  await canvas.stopRun.blur();

  await saveFullPageScreenshot(page, name);
}

const TYPED_MESSAGE = 'Also cover the /api/export route.';

// A stage whose recipe turns typing on, with one message sent and streamed
// back as an `[input]` line, and the box on with its time left.
async function captureTypedInput(page: Page, name: string, dark = false) {
  await page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  const atWork = [
    running(1, 'plan'),
    passed(2, 'plan'),
    running(3, 'implement'),
    consoleLine(4, 'implement', 1, 'Reading the plan'),
  ];
  const canvas = await openDocsRecipe(page, {
    stages: (stage) =>
      stage.name === 'implement' ? { ...stage, typed_input: true } : stage,
  });
  await answerRunWith(
    page,
    atWork,
    [{ ...runRow('running'), goal: DOCS_GOAL }],
    { finished: false },
  );
  await page.route('**/api/runs/*', (route) =>
    route.fulfill({
      json: runBody({
        plan: { status: 'passed' },
        implement: {
          status: 'running',
          input_open: true,
          input_ends_at: '2026-10-24T04:42:05Z',
        },
        review: { status: 'pending' },
      }),
    }),
  );
  await page.route('**/api/runs/*/stages/*/input', async (route) => {
    await page.route('**/api/runs/*/events*', (events) =>
      events.fulfill({
        json: {
          events: [
            ...atWork,
            consoleLine(5, 'implement', 2, `[input] ${TYPED_MESSAGE}`),
          ],
          next: 5,
          finished: false,
        },
      }),
    );
    await route.fulfill({ status: 202, json: { queued: 0 } });
  });
  if (dark) await canvas.switchTheme();
  await canvas.selectTab('Run');
  await canvas.startRun();
  const box = page.getByRole('textbox', {
    name: 'Message to the agent of implement',
  });
  await expect(box).toBeEditable();
  await box.fill(TYPED_MESSAGE);
  await box.press('Enter');
  await expect(canvas.stageOutput('implement')).toContainText(
    `[input] ${TYPED_MESSAGE}`,
  );
  await expect(page.getByTestId('run-stage-input-status')).toHaveText(
    'Sent. The agent gets it when its current step ends.',
  );
  await expect(page.getByTestId('run-stage-input')).toContainText(
    'Time left 29:54',
  );
  await page.mouse.move(0, 0);
  await box.blur();

  await saveFullPageScreenshot(page, name);
}

test('capture the typed-message box of a running stage', async ({ page }) => {
  await captureTypedInput(page, 'next-run-typed-input');
});

test('capture the typed-message box of a running stage in the dark mode', async ({
  page,
}) => {
  await captureTypedInput(page, 'next-run-typed-input-dark', true);
});

test('capture Stop run on a server that can stop a run', async ({ page }) => {
  await captureStoppableRun(page, 'next-run-stoppable');
});

test('capture Stop run on a server that can stop a run in the dark mode', async ({
  page,
}) => {
  await captureStoppableRun(page, 'next-run-stoppable-dark', true);
});

test('capture the Run view after a stage stopped the run', async ({
  canvas,
}) => {
  await answerRunWith(
    canvas.page,
    [
      passed(1, 'draft'),
      blocked(2, 'review', 'OUTPUT_MISSING'),
      runFinished(3, 'halted'),
    ],
    [runRow('halted')],
  );
  await canvas.selectTab('Run');
  await expect(canvas.runOpener).toBeVisible();

  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run halted at review.');

  await saveFullPageScreenshot(canvas.page, 'next-run-halted');
});

// A run that `draft` halted for a file it declares and did not leave behind.
async function captureBlockedStage(
  page: Page,
  name: string,
  dark = false,
): Promise<void> {
  const canvas = await openDeclaringOutputs(page);
  if (dark) await canvas.switchTheme();
  await answerRunWith(
    page,
    [blocked(1, 'draft', 'OUTPUT_MISSING'), runFinished(2, 'halted')],
    [runRow('halted')],
  );
  await canvas.startRun();
  await expect(page.getByTestId('run-end-line')).toContainText(
    'The file is one of these: GREETING.md, NOTES.md.',
  );

  await saveFullPageScreenshot(page, name);
}

test('capture a blocked stage naming the files it declares', async ({
  page,
}) => {
  await captureBlockedStage(page, 'next-run-blocked-outputs');
});

test('capture a blocked stage naming the files it declares in the dark mode', async ({
  page,
}) => {
  await captureBlockedStage(page, 'next-run-blocked-outputs-dark', true);
});

// A run that passed, with the line that says how it ended. Each stage ends
// with its result line, which the page does not show.
async function capturePassedEnd(
  canvas: WorkflowCanvasPage,
  name: string,
): Promise<void> {
  const result = (paths: string) =>
    `KONDUCTOR_RESULT {"status": "success", "outputs": [${paths}]}`;
  await answerRunWith(canvas.page, [
    running(1, 'draft'),
    consoleLine(2, 'draft', 1, 'Writing README.md'),
    consoleLine(3, 'draft', 2, result('"README.md"')),
    passedWithOutputs(4, 'draft', ['README.md']),
    running(5, 'review'),
    consoleLine(6, 'review', 1, 'Checking the greeting is clear'),
    consoleLine(7, 'review', 2, result('')),
    passedWithOutputs(8, 'review', []),
    runPassed(9),
  ]);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-end-line')).toHaveText(
    'Paths reported: README.md.',
  );

  await saveFullPageScreenshot(canvas.page, name);
}

test('capture the end-of-run line of a passed run', async ({ canvas }) => {
  await capturePassedEnd(canvas, 'next-run-end-passed');
});

test('capture the end-of-run line of a passed run in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await capturePassedEnd(canvas, 'next-run-end-passed-dark');
});

// The Runs place. The run answers with fixed replies, so the list row, the
// stage states and the duration are the same in every capture.
const PASSED_RUN = [
  running(1, 'draft'),
  passed(2, 'draft'),
  running(3, 'review'),
  passed(4, 'review'),
  runPassed(5),
];

async function listPastRuns(
  canvas: WorkflowCanvasPage,
  events = PASSED_RUN,
  row = runRow('passed'),
) {
  await answerRunWith(canvas.page, events, [row]);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );
  await canvas.selectTab('Runs');
  await expect(canvas.page.getByTestId('runs-row')).toHaveCount(1);
}

test('capture the Runs place', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await listPastRuns(canvas, DOCS_PASSED_RUN, DOCS_RUN_ROW);

  await saveFullPageScreenshot(canvas.page, 'next-runs-list');
});

test('capture the Runs place in the dark mode', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await canvas.switchTheme();
  await listPastRuns(canvas, DOCS_PASSED_RUN, DOCS_RUN_ROW);

  await saveFullPageScreenshot(canvas.page, 'next-runs-list-dark');
});

// A past run that kept its params, with its Details open.
async function openParamsInDetails(canvas: WorkflowCanvasPage) {
  await answerRunWith(canvas.page, DOCS_PASSED_RUN, [DOCS_RUN_ROW], {
    params: DOCS_RUN_PARAMS,
  });
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );
  await canvas.selectTab('Runs');
  await canvas.page.getByRole('button', { name: /^Open run / }).click();
  const details = canvas.page.getByTestId('run-details');
  await details.getByRole('button', { name: 'Details' }).click();
  await expect(details.getByTestId('run-details-params')).toBeVisible();
}

test('capture the params in the Details of a past run', async ({ page }) => {
  const canvas = await openDocsRecipe(page);
  await openParamsInDetails(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-runs-details-params');
});

test('capture the params in the Details of a past run in the dark mode', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page);
  await canvas.switchTheme();
  await openParamsInDetails(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-runs-details-params-dark');
});

test('capture a past run on its floor', async ({ canvas }) => {
  await listPastRuns(canvas);
  await canvas.page.getByRole('button', { name: /^Open run / }).click();
  await expect(canvas.page.getByTestId('runs-duration')).toContainText('Took');

  await saveFullPageScreenshot(canvas.page, 'next-runs-opened');
});

test('capture a past run on its floor in the dark mode', async ({ canvas }) => {
  await canvas.switchTheme();
  await listPastRuns(canvas);
  await canvas.page.getByRole('button', { name: /^Open run / }).click();
  await expect(canvas.page.getByTestId('runs-duration')).toContainText('Took');

  await saveFullPageScreenshot(canvas.page, 'next-runs-opened-dark');
});

// A past run whose events log lags: its events answer with nothing and no
// end, and the read of the run says it passed, so the stages come from that.
async function openRunWithQuietEvents(canvas: WorkflowCanvasPage) {
  await canvas.page.route('**/api/runs', (route) =>
    route.fulfill({ json: { runs: [runRow('passed')] } }),
  );
  await canvas.page.route('**/api/runs/*', (route) =>
    route.fulfill({
      json: runBody(
        { draft: { status: 'passed' }, review: { status: 'passed' } },
        'passed',
      ),
    }),
  );
  await answerNoKeptOutput(canvas.page);
  // Registered last, so it wins over the run route above for this path.
  await canvas.page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({ json: { events: [], next: 0, finished: false } }),
  );
  await canvas.selectTab('Runs');
  await canvas.page.getByRole('button', { name: /^Open run / }).click();
  await expect(canvas.page.getByTestId('node-stage-review')).toContainText(
    'Passed',
  );
  await canvas.page.mouse.move(0, 0);
}

test('capture a past run whose events stay quiet', async ({ canvas }) => {
  await openRunWithQuietEvents(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-runs-quiet-events');
});

test('capture a past run whose events stay quiet, in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await openRunWithQuietEvents(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-runs-quiet-events-dark');
});

// A past run drawn from the file it used, on a server that serves that file
// and says the saved one has changed since: the run's plan stage is a review
// stage in the sample.
async function openRunOfAnOlderFile(page: Page, dark = false) {
  await page.route('**/api/runs', (route) =>
    route.fulfill({ json: { runs: [runRow('passed')] } }),
  );
  await page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: {
        events: [passed(1, 'draft'), passed(2, 'plan'), runPassed(3)],
        next: 3,
        finished: true,
      },
    }),
  );
  await answerNoKeptOutput(page);
  await page.route('**/api/runs/*/workflow', (route) =>
    route.fulfill({
      json: {
        text: SAMPLE_TEXT.replace('- name: review', '- name: plan'),
        changed: true,
      },
    }),
  );
  const canvas = await openWith(page, ['getRunWorkflow']);
  if (dark) await canvas.switchTheme();
  await canvas.selectTab('Runs');
  await page.getByRole('button', { name: /^Open run / }).click();
  await expect(page.getByTestId('node-stage-plan')).toContainText('Passed');
  await expect(page.getByTestId('run-file-note')).toContainText(
    'The file saved now under the same name differs',
  );
  await page.mouse.move(0, 0);
}

test('capture a past run drawn from the file it used', async ({ page }) => {
  await openRunOfAnOlderFile(page);

  await saveFullPageScreenshot(page, 'next-runs-own-file');
});

test('capture a past run drawn from the file it used, in the dark mode', async ({
  page,
}) => {
  await openRunOfAnOlderFile(page, true);

  await saveFullPageScreenshot(page, 'next-runs-own-file-dark');
});

// Run in Design opens the Run view with the goal of the next run asked for.
async function openGoalFromDesign(canvas: WorkflowCanvasPage, dark = false) {
  if (dark) await canvas.switchTheme();
  await canvas.page
    .getByRole('button', {
      name: 'Run: open the goal of a run in the Run view',
    })
    .click();
  await expect(canvas.goal).toBeFocused();
}

test('capture Run in Design opening the goal of a run', async ({ canvas }) => {
  await openGoalFromDesign(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-goal-from-design');
});

test('capture Run in Design opening the goal of a run, in the dark mode', async ({
  canvas,
}) => {
  await openGoalFromDesign(canvas, true);

  await saveFullPageScreenshot(canvas.page, 'next-run-goal-from-design-dark');
});

// A page with no run of its own, on a server that lists one passed run of
// the recipe and serves the file it used: the Run view shows that run.
async function openNewestPastRun(page: Page, dark = false) {
  await page.route('**/api/runs', (route) =>
    route.fulfill({ json: { runs: [runRow('passed')] } }),
  );
  await page.route('**/api/runs/*', (route) =>
    route.fulfill({ json: { run: { checks: {} } } }),
  );
  await page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({ json: { events: PASSED_RUN, next: 5, finished: true } }),
  );
  await page.route('**/api/runs/*/workflow', (route) =>
    route.fulfill({ json: { text: SAMPLE_TEXT, changed: false } }),
  );
  const canvas = await openWith(page, ['getRunWorkflow']);
  if (dark) await canvas.switchTheme();
  await canvas.selectTab('Run');
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );
  await page.mouse.move(0, 0);
}

test('capture the Run view showing the newest past run', async ({ page }) => {
  await openNewestPastRun(page);

  await saveFullPageScreenshot(page, 'next-run-newest-past');
});

test('capture the Run view showing the newest past run, in the dark mode', async ({
  page,
}) => {
  await openNewestPastRun(page, true);

  await saveFullPageScreenshot(page, 'next-run-newest-past-dark');
});

// A stopped run opened in the Runs place, with Resume and the refusal of a
// resume after a file an earlier stage made changed.
async function refuseResume(canvas: WorkflowCanvasPage) {
  await answerResumable(canvas.page, OUTPUTS_CHANGED);
  await openHalted(canvas);
  await canvas.page.getByRole('button', { name: 'Resume' }).click();
  await expect(canvas.page.getByTestId('runs-resume-error')).toBeVisible();
  await canvas.page.mouse.move(0, 0);
}

test('capture a refused resume of a stopped run', async ({ canvas }) => {
  await refuseResume(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-runs-resume-refused');
});

test('capture a refused resume of a stopped run in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await refuseResume(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-runs-resume-refused-dark');
});

// Editing. Each test puts the stub's workflow back afterwards (the fixture
// does), so the captures above and below it see the sample.
test('capture the Design view with unsaved edits', async ({ designer }) => {
  await designer.chooseAgent('k-architect');
  await designer.stage('review').click();
  await designer.rename('ship');
  await designer.expectStatus('Unsaved changes');

  await saveFullPageScreenshot(designer.page, 'next-design-editing');
});

test('capture the Design view with unsaved edits in the dark mode', async ({
  canvas,
  designer,
}) => {
  await canvas.switchTheme();
  await designer.chooseAgent('k-architect');
  await designer.stage('review').click();
  await designer.rename('ship');
  await designer.expectStatus('Unsaved changes');

  await saveFullPageScreenshot(designer.page, 'next-design-editing-dark');
});

test('capture the Design view after a save', async ({ designer }) => {
  await designer.rename('write');
  await designer.save.click();
  await designer.expectStatus('Saved');

  await saveFullPageScreenshot(designer.page, 'next-design-saved');
});

// Undo, delete and the run-order arrows. Each capture that edits waits for the
// flow check to settle, so its pill is the same on every run. Picking an arrow
// edits nothing, so that capture reads Not checked yet.
const settled = (designer: DesignerPage) =>
  expect(designer.page.getByTestId('floor-bar')).toContainText('Flow valid');

const stageCard = (designer: DesignerPage, name: string) =>
  designer.graph.locator('.react-flow__node-stage', {
    has: designer.page.getByTestId(`node-stage-${name}`),
  });

test('capture the Design view with two added stages, each joined to the one before', async ({
  designer,
}) => {
  await designer.add.click();
  await designer.add.click();
  await expect(designer.stage('agent-2')).toBeVisible();
  await settled(designer);

  await saveFullPageScreenshot(designer.page, 'next-design-added');
});

test('capture the Design view after Undo takes an added stage back', async ({
  designer,
}) => {
  await designer.add.click();
  await expect(designer.stage('agent-1')).toBeVisible();
  await settled(designer);
  await designer.page
    .getByTestId('floor-bar')
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect(designer.stage('agent-1')).toHaveCount(0);
  await settled(designer);

  await saveFullPageScreenshot(designer.page, 'next-design-undone');
});

test('capture the Design view after a stage is deleted from its card', async ({
  designer,
}) => {
  await designer.add.click();
  await expect(designer.stage('agent-1')).toBeVisible();
  await stageCard(designer, 'review').click();
  await designer.page.keyboard.press('Delete');
  await expect(stageCard(designer, 'review')).toHaveCount(0);
  await settled(designer);

  await saveFullPageScreenshot(designer.page, 'next-design-deleted');
});

test('capture the Design view with a run-order arrow picked', async ({
  designer,
}) => {
  const arrow = designer.graph.locator(
    '.react-flow__edge[aria-label="Run order from stage draft to stage review"]',
  );
  const box = await arrow.boundingBox();
  expect(box).not.toBeNull();
  await designer.page.mouse.click(
    box!.x + box!.width / 2,
    box!.y + box!.height / 2,
  );
  await expect(
    designer.page.getByRole('button', { name: 'Arrow actions' }),
  ).toBeVisible();

  await saveFullPageScreenshot(designer.page, 'next-design-arrow');
});

test('capture the Design view with a problem the server found', async ({
  designer,
}) => {
  await designer.stage('review').click();
  await designer.rename('draft');
  // The problems of the text are in the YAML pane, beside the drawing.
  await designer.openYaml();
  await expect(designer.problems).toBeVisible();

  await saveFullPageScreenshot(designer.page, 'next-design-problems');
});

test('capture the Design view when the file changed on disk', async ({
  designer,
  request,
}) => {
  await designer.rename('write');
  await overwriteWorkflow(
    request,
    SAMPLE_TEXT.replace('k-quality-assurance', 'k-tpm'),
  );
  await designer.save.click();
  await expect(designer.conflict).toBeVisible();
  await expect(designer.page.getByTestId('yaml-check-status')).toContainText(
    'Flow valid',
  );

  await saveFullPageScreenshot(designer.page, 'next-design-conflict');
});

test('capture the Design view with a change it cannot write in place', async ({
  canvas,
  designer,
  request,
}) => {
  await overwriteWorkflow(
    request,
    SAMPLE_TEXT.replace(
      /  - name: review\n    agent: k-quality-assurance\n(    outcome: .*\n)?(    prompt_file: .*\n)?/,
      '  - {name: review, agent: k-quality-assurance}\n',
    ),
  );
  await canvas.page.reload();
  await designer.openProperties();
  await designer.stage('review').click();
  await designer.rename('check');
  await expect(designer.page.getByTestId('not-in-place')).toBeVisible();

  await saveFullPageScreenshot(designer.page, 'next-design-not-in-place');
});

test('capture the Design view with a stage that reads its prompt from a file', async ({
  canvas,
  designer,
  request,
}) => {
  await overwriteWorkflow(
    request,
    SAMPLE_TEXT.replace(
      '    agent: k-quality-assurance\n',
      '    agent: k-quality-assurance\n    prompt_file: review.md\n',
    ),
  );
  await canvas.page.reload();
  await designer.openProperties();
  await designer.stage('review').click();
  await expect(designer.promptFile).toHaveText('review.md');

  await saveFullPageScreenshot(designer.page, 'next-design-prompt-file');
});

// A blank recipe still holds its starter ask, which the page does not show
// as the outcome.
async function openBlank(
  canvas: WorkflowCanvasPage,
  request: APIRequestContext,
) {
  await overwriteWorkflow(
    request,
    SAMPLE_TEXT.replace(
      '  outcome: Add a greeting to the README\n',
      '  outcome: Say what the run must achieve.\n',
    ),
  );
  await canvas.page.reload();
  await canvas.node('node-intent').click();
  await expect(
    canvas.page.getByRole('textbox', { name: 'outcome' }),
  ).toHaveValue('');
}

test('capture a blank recipe in Design', async ({ canvas, request }) => {
  await openBlank(canvas, request);

  await saveFullPageScreenshot(canvas.page, 'next-design-blank');
});

test('capture a blank recipe in Design in the dark mode', async ({
  canvas,
  request,
}) => {
  await canvas.switchTheme();
  await openBlank(canvas, request);

  await saveFullPageScreenshot(canvas.page, 'next-design-blank-dark');
});

// One edit typed over the YAML: the one banner says to save it.
async function typeOverYaml(designer: DesignerPage) {
  await designer.openYaml();
  const box = designer.page.getByTestId('yaml-text');
  await box.fill(`${await box.inputValue()}# a note\n`);
  await expect(designer.page.getByTestId('stage-keys-frozen')).toBeVisible();
}

test('capture the Design view over a YAML edit', async ({ designer }) => {
  await typeOverYaml(designer);

  await saveFullPageScreenshot(designer.page, 'next-design-yaml-edit');
});

test('capture the Design view over a YAML edit in the dark mode', async ({
  canvas,
  designer,
}) => {
  await canvas.switchTheme();
  await typeOverYaml(designer);

  await saveFullPageScreenshot(designer.page, 'next-design-yaml-edit-dark');
});

async function openIntentKeys(designer: DesignerPage) {
  await designer.page
    .getByTestId('node-intent')
    .click({ position: { x: 40, y: 12 } });
  await expect(
    designer.page
      .getByRole('tabpanel', { name: 'Properties' })
      .getByRole('textbox', { name: 'outcome' }),
  ).toHaveValue('Add a greeting to the README');
}

test('capture the keys of the intent', async ({ designer }) => {
  await openIntentKeys(designer);

  await saveFullPageScreenshot(designer.page, 'next-design-intent');
});

test('capture the keys of the intent in the dark mode', async ({
  canvas,
  designer,
}) => {
  await canvas.switchTheme();
  await openIntentKeys(designer);

  await saveFullPageScreenshot(designer.page, 'next-design-intent-dark');
});

// The draft stage declares an output and the review stage reads its prompt
// from a file the page cannot rewrite, so the name field says a rename leaves
// that file alone.
async function openRenameNote(
  canvas: WorkflowCanvasPage,
  designer: DesignerPage,
  request: Parameters<typeof overwriteWorkflow>[0],
) {
  await overwriteWorkflow(
    request,
    SAMPLE_TEXT.replace(
      '    outcome: Add the greeting to README.md\n',
      '    outcome: Add the greeting to README.md\n    outputs:\n      note: NOTE.md\n',
    ).replace(
      '    agent: k-quality-assurance\n',
      '    agent: k-quality-assurance\n    prompt_file: review.md\n',
    ),
  );
  await canvas.page.reload();
  await designer.openProperties();
  await expect(
    designer.page.getByText(
      'A rename does not change the prompt files of review (review.md); edit them by hand.',
    ),
  ).toBeVisible();
}

test('capture the note on a rename that leaves a prompt file alone', async ({
  canvas,
  designer,
  request,
}) => {
  await openRenameNote(canvas, designer, request);

  await saveFullPageScreenshot(designer.page, 'next-design-rename-note');
});

test('capture the note on a rename that leaves a prompt file alone in the dark mode', async ({
  canvas,
  designer,
  request,
}) => {
  await canvas.switchTheme();
  await openRenameNote(canvas, designer, request);

  await saveFullPageScreenshot(designer.page, 'next-design-rename-note-dark');
});

// A recipe with a loop from `review` back to `draft`, with the keys of
// `review` open in Properties.
async function loopInDesigner(page: Page, dark: boolean): Promise<void> {
  await serveLoop(page);
  const canvas = await openWith(page, []);
  if (dark) await canvas.switchTheme();
  await expect(page.locator('.wf-back-edge')).toHaveCount(1);
  await canvas.stageCard('review').click();
  await page.getByRole('tab', { name: 'Properties' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  await expect(panel.getByRole('button', { name: 'on_fail' })).toHaveText(
    'draft',
  );
  await panel.getByRole('button', { name: 'on_fail' }).scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
}

test('capture a loop in the Designer', async ({ page }) => {
  await loopInDesigner(page, false);

  await saveFullPageScreenshot(page, 'next-design-loop');
});

test('capture a loop in the Designer in the dark mode', async ({ page }) => {
  await loopInDesigner(page, true);

  await saveFullPageScreenshot(page, 'next-design-loop-dark');
});

// A run whose review failed once and passed on its second pass, with the
// first pass of its kept output picked.
async function loopInRun(page: Page, dark: boolean): Promise<void> {
  await serveLoop(page);
  const canvas = await openWith(page, ['stageOutputIteration']);
  if (dark) await canvas.switchTheme();
  await answerRunWith(canvas.page, [
    ...FIRST_PASS,
    pass(passed(9, 'review'), 2),
    running(10, 'wrap-up'),
    passed(11, 'wrap-up'),
    runPassed(12),
  ]);
  await answerEachPass(page);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.stageCard('review').click();
  const panel = page.getByTestId('run-stage-panel');
  await panel.getByRole('button', { name: 'Pass' }).click();
  await page.getByRole('option', { name: 'Pass 1' }).click();
  await expect(canvas.keptOutput('review')).toContainText(
    'Final message of pass 1.',
  );
  await page.mouse.move(0, 0);
}

test('capture the passes of a loop in a run', async ({ page }) => {
  await loopInRun(page, false);

  await saveFullPageScreenshot(page, 'next-run-loop');
});

test('capture the passes of a loop in a run in the dark mode', async ({
  page,
}) => {
  await loopInRun(page, true);

  await saveFullPageScreenshot(page, 'next-run-loop-dark');
});

// A run whose review, a Human review, was rejected on its first pass and again on its last: the panel says why the
// run stopped and lists the rejected first pass, and the card of the review has the person mark and no agent.
async function rejectedReviewInRun(page: Page, dark: boolean): Promise<void> {
  await serveLoop(page, false, true);
  const canvas = await openWith(page, ['stageOutputIteration']);
  if (dark) await canvas.switchTheme();
  const rejected = (seq: number, iteration: number) =>
    pass(
      blocked(seq, 'review', 'REJECTED', 'Rejected by a person.'),
      iteration,
    );
  await answerRunWith(canvas.page, [
    ...FIRST_PASS.slice(0, 3),
    rejected(4, 1),
    { ...FIRST_PASS[4]!, reason: 'REJECTED' },
    ...FIRST_PASS.slice(5, 8),
    pass(
      blocked(9, 'review', 'LOOP_EXHAUSTED', 'Last pass ended with REJECTED.'),
      2,
    ),
    runFinished(10, 'halted'),
  ]);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run halted');
  await canvas.stageCard('review').click();
  await expect(
    page.getByTestId('run-stage-panel').getByRole('list', {
      name: 'Earlier passes',
    }),
  ).toHaveText('Pass 1: rejected by a person');
  await page.mouse.move(0, 0);
}

test('capture a rejected review in a run', async ({ page }) => {
  await rejectedReviewInRun(page, false);

  await saveFullPageScreenshot(page, 'next-run-gate-rejected');
});

test('capture a rejected review in a run in the dark mode', async ({
  page,
}) => {
  await rejectedReviewInRun(page, true);

  await saveFullPageScreenshot(page, 'next-run-gate-rejected-dark');
});

// A recipe with a review that loops back to the draft and an input with two questions, with the keys of one gate open
// in Properties.
const GATES_TEXT = SAMPLE_TEXT.replace(
  /stages:\n[\s\S]*$/,
  `stages:
  - name: draft
    agent: k-developer
  - name: approve
    human_review: Read the draft and decide whether it can go on.
    outcome: The draft is read by a person.
    outputs:
      note: REVIEW-NOTES.md
    on_fail: draft
    max_iterations: 3
  - name: scope
    human_input: Which part of the project should the change touch?
    outcome: The scope is known.
    outputs:
      area: SCOPE.md
      limit: LIMIT.md
`,
);

async function gateInDesigner(
  canvas: WorkflowCanvasPage,
  designer: DesignerPage,
  request: APIRequestContext,
  stage: 'approve' | 'scope',
): Promise<void> {
  await overwriteWorkflow(request, GATES_TEXT);
  await canvas.page.reload();
  await designer.openProperties();
  await designer.stage(stage).click();
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await expect(
    panel.getByRole('textbox', {
      name: stage === 'approve' ? 'human_review' : 'human_input',
    }),
  ).toBeVisible();
  await designer.page.mouse.move(0, 0);
}

test('capture a review gate in the Designer', async ({
  canvas,
  designer,
  request,
}) => {
  await gateInDesigner(canvas, designer, request, 'approve');

  await saveFullPageScreenshot(designer.page, 'next-design-gate-review');
});

test('capture a review gate in the Designer in the dark mode', async ({
  canvas,
  designer,
  request,
}) => {
  await canvas.switchTheme();
  await gateInDesigner(canvas, designer, request, 'approve');

  await saveFullPageScreenshot(designer.page, 'next-design-gate-review-dark');
});

test('capture an input gate in the Designer', async ({
  canvas,
  designer,
  request,
}) => {
  await gateInDesigner(canvas, designer, request, 'scope');

  await saveFullPageScreenshot(designer.page, 'next-design-gate-input');
});

test('capture an input gate in the Designer in the dark mode', async ({
  canvas,
  designer,
  request,
}) => {
  await canvas.switchTheme();
  await gateInDesigner(canvas, designer, request, 'scope');

  await saveFullPageScreenshot(designer.page, 'next-design-gate-input-dark');
});

// A Human review made from the tray, with its keys open in Properties.
async function gateFromTray(
  canvas: WorkflowCanvasPage,
  designer: DesignerPage,
  request: APIRequestContext,
): Promise<void> {
  await overwriteWorkflow(request, GATES_TEXT);
  await canvas.page.reload();
  await designer.openProperties();
  await designer.page.getByRole('button', { name: /Human review/ }).click();
  await designer.stage('review-1').click();
  await expect(
    designer.page
      .getByRole('tabpanel', { name: 'Properties' })
      .getByRole('textbox', { name: 'human_review' }),
  ).toHaveValue('Read the work so far and decide.');
  await designer.page.mouse.move(0, 0);
}

// The question that comes first when a stage changes kind.
async function kindQuestion(
  canvas: WorkflowCanvasPage,
  designer: DesignerPage,
  request: APIRequestContext,
): Promise<void> {
  await overwriteWorkflow(request, GATES_TEXT);
  await canvas.page.reload();
  await designer.openProperties();
  await designer.stage('scope').click();
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: /^Kind/ }).click();
  await designer.page.getByRole('option', { name: /^Human review/ }).click();
  await expect(
    designer.page.getByRole('dialog', { name: 'Make scope a Human review?' }),
  ).toBeVisible();
  await designer.page.mouse.move(0, 0);
}

test('capture a gate made from the tray in the Designer', async ({
  canvas,
  designer,
  request,
}) => {
  await gateFromTray(canvas, designer, request);

  await saveFullPageScreenshot(designer.page, 'next-design-gate-new');
});

test('capture a gate made from the tray in the Designer in the dark mode', async ({
  canvas,
  designer,
  request,
}) => {
  await canvas.switchTheme();
  await gateFromTray(canvas, designer, request);

  await saveFullPageScreenshot(designer.page, 'next-design-gate-new-dark');
});

test('capture the question about a change of kind in the Designer', async ({
  canvas,
  designer,
  request,
}) => {
  await kindQuestion(canvas, designer, request);

  await saveFullPageScreenshot(designer.page, 'next-design-gate-kind');
});

test('capture the question about a change of kind in the Designer in the dark mode', async ({
  canvas,
  designer,
  request,
}) => {
  await canvas.switchTheme();
  await kindQuestion(canvas, designer, request);

  await saveFullPageScreenshot(designer.page, 'next-design-gate-kind-dark');
});

// A run that waits for a person, in the list of runs.
async function listWaitingRun(canvas: WorkflowCanvasPage) {
  await answerRunWith(
    canvas.page,
    [running(1, 'draft'), passed(2, 'draft'), waiting(3, 'review')],
    [{ ...DOCS_RUN_ROW, status: 'waiting', finished_at: null }],
    { finished: false },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Running review.',
  );
  await canvas.selectTab('Runs');
  await expect(canvas.page.getByTestId('runs-row')).toContainText(
    'Waiting for a person',
  );
}

test('capture a run that waits for a person in the Runs place', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page);
  await listWaitingRun(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-runs-list-waiting');
});

test('capture a run that waits for a person in the Runs place in the dark mode', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page);
  await canvas.switchTheme();
  await listWaitingRun(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-runs-list-waiting-dark');
});

// A review that waits for a person, in the Agent view of the Run view.
// The stage `review` of the guide's recipe, served as a Human review: a gate has no agent.
const asReviewGate = (
  stage: Record<string, unknown> & { name: string },
): Record<string, unknown> & { name: string } =>
  stage.name === 'review'
    ? {
        ...Object.fromEntries(
          Object.entries(stage).filter(([key]) => key !== 'agent'),
        ),
        name: 'review',
        kind: 'human_review',
        human_review:
          'Read the change and check that its tests cover the limit.',
      }
    : stage;

async function showWaitingReview(canvas: WorkflowCanvasPage) {
  // The time left is read from the clock, which is held so the label is the same in every capture.
  await canvas.page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  await answerGateRun(
    canvas.page,
    {
      kind: 'human_review',
      answer_open: true,
      instruction: 'Read the change and check that its tests cover the limit.',
      outcome: 'Review the change and check that the tests cover the limit',
      note_path: 'REVIEW-NOTE.md',
    },
    {
      order: ['plan', 'implement', 'review'],
      ends: '2026-10-24T05:11:23Z',
    },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-gate-form')).toBeVisible();
  await canvas.page.getByLabel('Note').fill('Looks right to me.');
}

// A stage that waits for a person in a run whose workflow the server could not check: the panel says the form is not
// available.
async function showUnverifiedWait(canvas: WorkflowCanvasPage) {
  await canvas.page.clock.setFixedTime(new Date('2026-10-24T04:12:11Z'));
  await answerGateRun(
    canvas.page,
    { kind: 'unknown', answer_open: false },
    {
      order: ['plan', 'implement', 'review'],
      ends: '2026-10-24T05:11:23Z',
    },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-gate-unverified')).toBeVisible();
}

test('capture a wait whose form is not available in the Run view', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page, { stages: asReviewGate });
  await showUnverifiedWait(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-gate-unverified');
});

test('capture a wait whose form is not available in the Run view in the dark mode', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page, { stages: asReviewGate });
  await canvas.switchTheme();
  await showUnverifiedWait(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-gate-unverified-dark');
});

test('capture a review that waits for a person in the Run view', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page, { stages: asReviewGate });
  await showWaitingReview(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-gate-review');
});

test('capture a review that waits for a person in the Run view in the dark mode', async ({
  page,
}) => {
  const canvas = await openDocsRecipe(page, { stages: asReviewGate });
  await canvas.switchTheme();
  await showWaitingReview(canvas);

  await saveFullPageScreenshot(canvas.page, 'next-run-gate-review-dark');
});
