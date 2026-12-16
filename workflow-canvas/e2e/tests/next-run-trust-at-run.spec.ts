// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '../support/fixtures';

const FIX =
  'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.';

// The stub's root is trusted, so the document is answered here as a recipe
// that is not, and that `flow view` can ask about: the page reads it before Run.
test('shows the trust dialog the moment Run is pressed, then the refusal text', async ({
  canvas,
}) => {
  await canvas.page.route('**/api/workflow', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: { ...body, trusted: false, can_ask_trust: true },
    });
  });
  // The server holds the start while the terminal asks; the test ends that
  // question the way an unanswered one ends, with the refusal.
  let ends: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    ends = resolve;
  });
  await canvas.page.route('**/api/run', async (route) => {
    await held;
    await route.fulfill({
      status: 409,
      json: {
        error: 'The question in the flow view terminal timed out.',
        code: 'trust_required',
        reason: 'timed_out',
        fix: FIX,
      },
    });
  });
  await canvas.page.reload();
  await canvas.selectTab('Run');

  await canvas.startRun();

  await expect(canvas.page.getByTestId('trust-waiting')).toHaveText(
    'Answer y in the flow view terminal to trust this recipe and start the run. It waits about 12 seconds.',
  );
  await expect(
    canvas.page.getByRole('button', { name: 'Run again' }),
  ).toHaveCount(0);

  ends();

  await expect(canvas.page.getByTestId('trust-waiting')).toHaveCount(0);
  await expect(canvas.page.getByTestId('trust-why')).toHaveText(
    'The question in the flow view terminal timed out.',
  );
  await expect(canvas.page.getByTestId('trust-intro')).toContainText(
    'Press Run again to be asked again, and answer y. Or run this in a terminal in',
  );
  await expect(canvas.page.getByTestId('trust-fix')).toHaveCount(0);
  await expect(canvas.page.getByTestId('trust-command')).toBeVisible();
  await expect(
    canvas.page.getByRole('button', { name: 'Run again' }),
  ).toBeVisible();
});

test('shows no trust dialog when Run is pressed on a trusted recipe', async ({
  canvas,
}) => {
  await canvas.page.route('**/api/workflow', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: { ...body, trusted: true, can_ask_trust: true },
    });
  });
  // The start is held, so the page is in the moment where a dialog would show.
  let sent: () => void = () => undefined;
  const pressed = new Promise<void>((resolve) => {
    sent = resolve;
  });
  await canvas.page.route('**/api/run', async (route) => {
    sent();
    await route.continue();
  });
  await canvas.page.reload();
  await canvas.selectTab('Run');

  await canvas.startRun();
  await pressed;

  await expect(canvas.page.getByTestId('trust-waiting')).toHaveCount(0);
});
