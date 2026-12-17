// SPDX-License-Identifier: Apache-2.0
import type { Locator, Page } from '@playwright/test';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/editing-fixtures';

async function describedText(input: Locator): Promise<string> {
  return input.evaluate((element) =>
    (element.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' '),
  );
}

// The flow check is announced through the same live region as these errors,
// and a complete output row rewrites the text, which starts a check. Waiting
// for that check to settle before the next keystroke leaves each step of the
// test reading the announcement of its own edit.
async function expectSettledCheck(page: Page): Promise<void> {
  await expect(page.getByTestId('yaml-check-status')).not.toHaveAttribute(
    'data-check',
    'pending',
  );
}

async function expectReannouncement(
  live: Locator,
  change: () => Promise<void>,
): Promise<void> {
  const prior = await live.locator('span').elementHandle();
  if (!prior) throw new Error('The live region has no announcement node.');
  await change();
  await expect
    .poll(() => prior.evaluate((element) => element.isConnected))
    .toBe(false);
}

test('adds, validates, saves, reloads and removes a stage output', async ({
  designer,
}) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await expect(panel.getByText('Outputs')).toBeVisible();
  await panel.getByRole('button', { name: 'Add output' }).click();
  const name = panel.getByRole('textbox', { name: 'Output name 1' });
  await expect(name).toBeFocused();
  await name.fill('Bad_Name');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  const live = designer.page.getByTestId('designer-live');
  await expect(live).toContainText('An output name must start');
  expect(
    ((await live.textContent()) ?? '').match(/An output name must start/g) ??
      [],
  ).toHaveLength(1);
  await name.fill('design');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('DESIGN.md');

  await panel.getByRole('button', { name: 'Add output' }).click();
  const secondName = panel.getByRole('textbox', { name: 'Output name 2' });
  const secondPath = panel.getByRole('textbox', { name: 'Output path 2' });
  await expect(secondName).toBeFocused();
  await secondName.fill('design');
  // The live region answers the latest edit, so the error is read before the
  // path edit, whose own answer is the check's.
  await expect(live).toContainText('Output names must be unique in a stage.');
  await secondPath.fill('NOTES.md');
  await expect(secondName).toHaveAttribute('aria-invalid', 'true');
  expect(await describedText(secondName)).toContain(
    'Output names must be unique in a stage.',
  );
  await expect(designer.page.getByTestId('save-refused')).toHaveCount(0);

  await secondName.fill('notes');
  await secondPath.fill('../outside');
  await expect(secondPath).toHaveAttribute('aria-invalid', 'true');
  expect(await describedText(secondPath)).toContain('Use a relative path');
  await expect(live).toContainText('Use a relative path');
  await secondPath.fill('NOTES.md');
  await panel.getByRole('button', { name: 'Remove output' }).nth(1).click();
  await expect(name).toBeFocused();

  await expectNoAccessibilityViolations(designer.page);
  await designer.page.getByRole('button', { name: /^Theme:/ }).click();
  await expectNoAccessibilityViolations(designer.page);
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(designer.page.getByTestId('yaml-text')).toHaveValue(
    /outputs:\n      design: DESIGN.md/,
  );

  await designer.page.reload();
  await designer.page.getByRole('tab', { name: 'Properties' }).click();
  await expect(
    designer.page.getByRole('textbox', { name: 'Output path 1' }),
  ).toHaveValue('DESIGN.md');
  await designer.page.getByRole('button', { name: 'Remove output' }).click();
  await expect(
    designer.page.getByRole('button', { name: 'Add output' }),
  ).toBeFocused();
  await designer.expectSaveEnabled(true);
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(designer.page.getByTestId('yaml-text')).not.toHaveValue(
    /design: DESIGN.md/,
  );
});

test('announces the same output error for each edited field', async ({
  designer,
}) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  const live = designer.page.getByTestId('designer-live');
  await panel.getByRole('button', { name: 'Add output' }).click();
  const firstName = panel.getByRole('textbox', { name: 'Output name 1' });
  const firstPath = panel.getByRole('textbox', { name: 'Output path 1' });
  await firstName.fill('first');
  await firstPath.fill('FIRST.md');
  await expectSettledCheck(designer.page);
  await firstPath.fill('../first');
  await expect(live).toContainText('Use a relative path');

  await panel.getByRole('button', { name: 'Add output' }).click();
  const secondName = panel.getByRole('textbox', { name: 'Output name 2' });
  const secondPath = panel.getByRole('textbox', { name: 'Output path 2' });
  await secondName.fill('second');
  await secondPath.fill('SECOND.md');
  await expectReannouncement(live, () => secondPath.fill('../second'));
  await expect(live).toContainText('Use a relative path');

  await firstPath.fill('FIRST.md');
  await secondPath.fill('SECOND.md');
  await expectSettledCheck(designer.page);
  await firstName.fill('Bad_First');
  await expect(live).toContainText('An output name must start');
  await expectReannouncement(live, () => secondName.fill('Bad_Second'));
  await expect(live).toContainText('An output name must start');

  await designer.stage('review').click();
  await panel.getByRole('button', { name: 'Add output' }).click();
  const reviewName = panel.getByRole('textbox', { name: 'Output name 1' });
  const reviewPath = panel.getByRole('textbox', { name: 'Output path 1' });
  await reviewName.fill('review-file');
  await reviewPath.fill('REVIEW.md');
  await expectSettledCheck(designer.page);
  await expectReannouncement(live, () => reviewName.fill('Bad_Review'));
  await expect(live).toContainText('An output name must start');
});

test('shows every bad output reference on the stage card and accessible name', async ({
  designer,
}) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add output' }).click();
  await panel.getByRole('textbox', { name: 'Output name 1' }).fill('design');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('DESIGN.md');
  await designer.stage('review').click();
  await designer.prompt.fill('Read {draft.missing} and {draft.other}.');

  const card = designer.stage('review');
  await expect(
    card.getByText(/missing.*names an output.*does not declare/),
  ).toBeVisible();
  await expect(card.getByText(/1 more/)).toBeVisible();
  await expect(
    designer.page.getByRole('group', {
      name: /Stage review.*problem:.*missing.*1 more/,
    }),
  ).toBeVisible();
  await designer.page
    .getByRole('button', { name: 'Show 2 findings for stage review' })
    .click();
  const findings = designer.page.getByRole('region', {
    name: 'Recipe findings',
  });
  await expect(findings).toBeFocused();
  await expect(findings).toContainText('draft.missing');
  await expect(findings).toContainText('draft.other');
});
