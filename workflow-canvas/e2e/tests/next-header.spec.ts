// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '../support/fixtures';
import {
  answerRunWith,
  passed,
  runPassed,
  running,
} from '../support/run-routes';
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

test('offers Run in the header, which opens the Run view', async ({
  canvas,
}) => {
  await canvas.page
    .getByRole('button', { name: 'Run: open the Run view to start a run' })
    .click();

  await canvas.expectTabLoaded('Run');
});

test('counts the stages a run has passed in the header', async ({ canvas }) => {
  await answerRunWith(canvas.page, [
    running(1, 'draft'),
    passed(2, 'draft'),
    running(3, 'review'),
    passed(4, 'review'),
    runPassed(5),
  ]);
  await canvas.selectTab('Run');
  // Nothing has run yet, so the run has no stages to count.
  await expect(canvas.page.getByTestId('run-tally')).toHaveCount(0);

  await canvas.runButton.click();

  const tally = canvas.page.getByTestId('run-tally');
  await expect(tally).toContainText('2/2');
  await expect(tally).toContainText('stages passed');
});
