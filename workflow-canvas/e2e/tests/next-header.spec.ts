// SPDX-License-Identifier: Apache-2.0
import { expect, openWith, openWithout, test } from '../support/fixtures';
import {
  answerRunWith,
  passed,
  runPassed,
  running,
} from '../support/run-routes';
import { CANNOT_STOP_RUN, STOP_REQUESTED } from '../../src/run-view/run-stop';
import { LABEL_GRADIENT } from '../../src/theme/tokens';

test('titles the page with the outcome and the file name beside it', async ({
  canvas,
}) => {
  await expect(canvas.title).toContainText('Add a greeting to the README');
  await expect(canvas.title.locator('.wf-title-file')).toHaveText('hello');
});

test('keeps the places of the top bar and names the recipe above the title', async ({
  canvas,
}) => {
  for (const place of ['Library', 'Canvas', 'Runs']) {
    await expect(
      canvas.page
        .getByRole('navigation', { name: 'Places' })
        .getByRole('button', {
          name: place,
        }),
    ).toBeVisible();
  }
  const trail = canvas.page.getByRole('navigation', { name: 'Breadcrumbs' });
  await expect(trail).toContainText('Recipes');
  await expect(trail).toContainText('hello');
});

test('draws the label above the title on the gradient in the dark theme only', async ({
  canvas,
}) => {
  const label = canvas.page.locator('.wf-crumbs');
  await expect(label).toHaveCSS('background-image', 'none');

  await canvas.switchTheme();

  const image = await label.evaluate(
    (element) => getComputedStyle(element).backgroundImage,
  );
  expect(image).toContain('linear-gradient');
  for (const end of [LABEL_GRADIENT.from, LABEL_GRADIENT.to]) {
    const [r, g, b] = [1, 3, 5].map((at) =>
      Number.parseInt(end.slice(at, at + 2), 16),
    );
    expect(image).toContain(`rgb(${r}, ${g}, ${b})`);
  }
});

test('offers Run in the header, which opens the Run view with its goal', async ({
  canvas,
}) => {
  await canvas.page
    .getByRole('button', {
      name: 'Run: open the goal of a run in the Run view',
    })
    .click();

  await canvas.expectTabLoaded('Run');
  await expect(canvas.goal).toBeFocused();
  await expect(canvas.goal).toHaveValue('Add a greeting to the README');
});

test('puts Run, with the goal behind it, in the page header', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');

  // The goal is not on the page until Run is pressed: the view is the floor
  // of the run, and the inputs of the next one sit behind this control.
  await expect(canvas.goal).toHaveCount(0);
  await canvas.openGoal();

  await expect(canvas.goal).toHaveValue('Add a greeting to the README');
  await expect(canvas.runButton).toBeEnabled();
});

test('counts the stages a run has passed on the floor bar', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, [
    running(1, 'draft'),
    passed(2, 'draft'),
    running(3, 'review'),
    passed(4, 'review'),
    runPassed(5),
  ]);
  await canvas.selectTab('Run');
  // Nothing has run yet, so the run has no stages to count.
  await expect(canvas.runStatus).toHaveCount(0);

  await canvas.startRun();

  const bar = canvas.page.getByTestId('floor-bar');
  await expect(bar.getByTestId('run-progress')).toContainText(
    '2 of 2 stages passed.',
  );
  await expect(bar.getByTestId('run-count-passed')).toHaveText('2 of 2 passed');
});

test('offers Stop run while the run goes on, and says it cannot', async ({
  page,
}) => {
  await answerRunWith(page, [running(1, 'draft')], [], { finished: false });
  const canvas = await openWithout(page, ['stopRun']);
  await canvas.selectTab('Run');

  await canvas.startRun();

  await expect(canvas.runOpener).toHaveCount(0);
  await expect(canvas.stopRun).toBeVisible();
  await expect(canvas.stopRun).toBeDisabled();
  await expect(page.getByTestId('run-going-note')).toHaveText(CANNOT_STOP_RUN);
});

test('asks the run to stop on a server that lists stopRun', async ({
  page,
}) => {
  await answerRunWith(page, [running(1, 'draft')], [], { finished: false });
  const asked: unknown[] = [];
  await page.route('**/api/runs/*/stop', (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { run: { status: 'running' } } });
  });
  const canvas = await openWith(page, ['stopRun']);
  await canvas.selectTab('Run');
  await canvas.startRun();

  await expect(canvas.stopRun).toBeEnabled();
  await canvas.stopRun.click();

  await expect(page.getByTestId('run-going-note')).toHaveText(STOP_REQUESTED);
  await expect(page.getByTestId('run-live-status')).toHaveText(STOP_REQUESTED);
  expect(asked).toEqual([{}]);

  await canvas.stopRun.click();
  await expect.poll(() => asked.length).toBe(2);
});

test('sends the keyboard to the opened stage when a run starts', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, [running(1, 'draft')], [], {
    finished: false,
  });
  await canvas.selectTab('Run');
  await canvas.openGoal();

  await canvas.runButton.press('Enter');

  // Stop run stands where the pressed Run was, and the keyboard goes to the
  // heading of the stage the run opened instead of the body.
  await expect(canvas.stopRun).toBeVisible();
  await expect(
    canvas.stageDetail('draft').getByRole('heading', { level: 2 }),
  ).toBeFocused();
});

test('gives the keyboard back to Run when the goal panel is closed', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');
  await canvas.openGoal();

  await canvas.page.keyboard.press('Escape');

  await expect(canvas.goalPanel).toHaveCount(0);
  await expect(canvas.runOpener).toBeFocused();
});
