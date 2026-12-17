// SPDX-License-Identifier: Apache-2.0
import { STUB_LAUNCH_CODE } from '../../playwright.shared';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/fixtures';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const DARK_CANVAS = 'rgb(8, 8, 12)';
const LIGHT_CANVAS = 'rgb(245, 243, 238)';

const LIGHT_BORDER = 'rgb(207, 199, 186)';
const LIGHT_FILL = 'rgb(98, 54, 240)';
const DARK_BORDER = 'rgb(58, 49, 104)';
const DARK_FILL = 'rgb(107, 75, 239)';
const WHITE = 'rgb(255, 255, 255)';

test('shows the top bar, the breadcrumb and the title of the page', async ({
  canvas,
}) => {
  await expect(
    canvas.page.getByText('Konductor', { exact: true }),
  ).toBeVisible();
  await expect(
    canvas.page.getByRole('navigation', { name: 'Places' }),
  ).toBeVisible();
  await expect(canvas.themeButton).toBeVisible();
  await expect(canvas.breadcrumbs).toContainText('Recipes');
  await expect(canvas.breadcrumbs).toContainText('hello');
  await expect(canvas.title).toContainText('Add a greeting to the README');
  await expect(canvas.title.locator('.wf-title-file')).toHaveText('hello');
});

test('self-hosts the fonts of the theme', async ({ canvas }) => {
  const requested: string[] = [];
  canvas.page.on('request', (request) => requested.push(request.url()));
  await canvas.page.reload();
  await canvas.title.waitFor();

  const fonts = await canvas.page.evaluate(async () => {
    // A face downloads only when text uses it, so ask for each one.
    const [outfit, mono] = await Promise.all([
      document.fonts.load('400 1em Outfit'),
      document.fonts.load("400 1em 'JetBrains Mono'"),
    ]);
    return {
      outfit: outfit.length > 0,
      mono: mono.length > 0,
      body: getComputedStyle(document.body).fontFamily,
    };
  });

  expect(fonts.outfit).toBe(true);
  expect(fonts.mono).toBe(true);
  expect(fonts.body).toContain('Outfit');
  const origin = new URL(canvas.page.url()).origin;
  expect(
    requested.filter(
      (url) => !url.startsWith(origin) && !url.startsWith('data:'),
    ),
  ).toEqual([]);
});

test.describe('light first load', () => {
  test.use({ colorScheme: 'light' });

  test('starts light and does not save a choice nobody made', async ({
    canvas,
  }) => {
    await expect(canvas.themeButton).toHaveText('Theme: light');
    await expect(canvas.graph).toHaveCSS('background-color', LIGHT_CANVAS);
    expect(await canvas.page.evaluate(() => localStorage.length)).toBe(0);
  });
});

test.describe('dark system setting', () => {
  test.use({ colorScheme: 'dark' });

  test('starts dark when the system asks for it', async ({ canvas }) => {
    await expect(canvas.themeButton).toHaveText('Theme: dark');
    await expect(canvas.page.locator('html')).toHaveAttribute(
      'data-theme',
      'dark',
    );
  });
});

test('switches to the dark mode and back', async ({ canvas }) => {
  await canvas.switchTheme();

  await expect(canvas.page.locator('html')).toHaveAttribute(
    'data-theme',
    'dark',
  );
  await expect(canvas.graph).toHaveCSS('background-color', DARK_CANVAS);

  await canvas.switchTheme();

  await expect(canvas.page.locator('html')).toHaveAttribute(
    'data-theme',
    'light',
  );
  await expect(canvas.graph).toHaveCSS('background-color', LIGHT_CANVAS);
});

test('remembers the choice after a reload', async ({ canvas }) => {
  await canvas.switchTheme();

  await canvas.open(STUB_LAUNCH_CODE);

  await expect(canvas.themeButton).toHaveText('Theme: dark');
});

test('a saved choice wins over the system setting', async ({ canvas }) => {
  await canvas.switchTheme();
  await canvas.page.emulateMedia({ colorScheme: 'light' });

  await canvas.open(STUB_LAUNCH_CODE);

  await expect(canvas.themeButton).toHaveText('Theme: dark');
});

test('has no axe violations in the light mode, text contrast included', async ({
  canvas,
}) => {
  await canvas.expectWorkflowDrawn();

  await expectNoAccessibilityViolations(canvas.page);
});

test('has no axe violations in the dark mode, text contrast included', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await canvas.expectWorkflowDrawn();

  await expectNoAccessibilityViolations(canvas.page);
});

test('keeps the keyboard ring of a node visible in the dark mode', async ({
  canvas,
}) => {
  await canvas.switchTheme();
  await canvas.expectWorkflowDrawn();
  await canvas.tab('Design').focus();

  await canvas.tabToNextNode();

  await expect(
    canvas.page.locator('.react-flow__node:focus .wf-focus-ring'),
  ).toHaveCSS('stroke', 'rgb(167, 139, 250)');
});

test('switches with the keyboard', async ({ canvas }) => {
  await canvas.themeButton.focus();

  await canvas.page.keyboard.press('Enter');

  await expect(canvas.themeButton).toHaveText('Theme: dark');
});

// The view switch sits on the row of the title, with the selected segment filled.
async function expectSwitchInHeader(
  canvas: WorkflowCanvasPage,
  border: string,
  fill: string,
) {
  // The Design view has a tab list of its own, so the switch is the one named
  // for the views of the page.
  const list = canvas.page.getByRole('tablist', { name: 'Recipe views' });
  const [title, switcher] = await Promise.all([
    canvas.title.boundingBox(),
    list.boundingBox(),
  ]);
  expect(title && switcher).toBeTruthy();
  expect(switcher!.y).toBeLessThan(title!.y + title!.height);
  expect(switcher!.y + switcher!.height).toBeGreaterThan(title!.y);
  await expect(list).toHaveCSS('border-top-color', border);
  await expect(canvas.tab('Design')).toHaveCSS('background-color', fill);
  await expect(canvas.tab('Design')).toHaveCSS('color', WHITE);
}

test('uses the light palette for the view switch', async ({ canvas }) => {
  await expectSwitchInHeader(canvas, LIGHT_BORDER, LIGHT_FILL);
});

test('uses the dark palette for the view switch', async ({ canvas }) => {
  await canvas.switchTheme();

  await expectSwitchInHeader(canvas, DARK_BORDER, DARK_FILL);
});

test('sets the saved mode before the app script runs', async ({ canvas }) => {
  await canvas.switchTheme();
  await canvas.page.route('**/*', (route) =>
    route.request().resourceType() === 'script'
      ? route.abort()
      : route.fallback(),
  );

  await canvas.page.reload();

  const root = canvas.page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await expect(canvas.themeButton).toHaveCount(0);
});

test.describe('forced colors', () => {
  test.use({ colorScheme: 'dark', forcedColors: 'active' });

  test('draws the card in the system colours, so no text sits on a dark patch', async ({
    canvas,
  }) => {
    const colours = await canvas.page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.cssText = 'background: Canvas; color: CanvasText';
      document.body.append(probe);
      const system = getComputedStyle(probe);
      const body = document.querySelector('.wf-node-body');
      const title = document.querySelector('.wf-node-title');
      const result = {
        canvas: system.backgroundColor,
        canvasText: system.color,
        fill: body ? getComputedStyle(body).fill : '',
        stroke: body ? getComputedStyle(body).stroke : '',
        text: title ? getComputedStyle(title).color : '',
      };
      probe.remove();
      return result;
    });

    expect(colours.fill).toBe(colours.canvas);
    expect(colours.stroke).toBe(colours.canvasText);
    expect(colours.text).toBe(colours.canvasText);
  });
});
