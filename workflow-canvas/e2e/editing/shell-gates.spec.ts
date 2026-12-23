// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/editing-fixtures';
import { overwriteWorkflow, SAMPLE_TEXT } from '../support/stub-workflow';

// A file with a review that loops back to the draft and an input with two questions. The Designer shows and edits
// the gates that a file has. The stub that Playwright starts reads slice 5, so it saves the gate keys.
const GATES_TEXT = SAMPLE_TEXT.replace(
  /stages:\n[\s\S]*$/,
  `stages:
  - name: draft
    agent: k-developer
  # The person reads the draft.
  - name: approve
    human_review: Look at the draft.
    outcome: The draft is read.
    outputs:
      note: NOTE.md
    on_fail: draft
  - name: scope
    human_input: Which part should it touch?
    outputs:
      area: AREA.md
      limit: LIMIT.md
`,
);

test.beforeEach(async ({ canvas, designer, request }) => {
  await overwriteWorkflow(request, GATES_TEXT);
  await canvas.page.reload();
  await designer.openProperties();
});

test('draws each gate with a person mark and says in words that it waits for a person', async ({
  designer,
}) => {
  await expect(designer.stage('approve')).toContainText('Human review');
  await expect(designer.stage('approve')).toContainText('waits for a person');
  await expect(designer.stage('scope')).toContainText('Human input');
  await expect(
    designer.stage('approve').locator('.wf-person-badge'),
  ).toBeVisible();
  await expect(designer.stage('draft').locator('.wf-person-badge')).toHaveCount(
    0,
  );
  await expect(designer.graph.locator('.wf-back-edge')).toHaveCount(1);
});

test('edits the instruction, the note path and the loop of a review, and saves them in place', async ({
  designer,
}) => {
  const page = designer.page;
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  await designer.stage('approve').click();

  const instruction = panel.getByRole('textbox', { name: 'human_review' });
  await expect(instruction).toHaveValue('Look at the draft.');
  await instruction.fill('Read the draft, then decide.');
  const note = panel.getByRole('textbox', { name: 'Note path' });
  await expect(note).toHaveValue('NOTE.md');
  await note.fill('docs/NOTE.md');
  // A review has loop controls, and can only halt when the passes run out.
  const passes = panel.getByRole('spinbutton', { name: 'max_iterations' });
  await expect(passes).toBeEnabled();
  await passes.fill('4');
  await expect(panel.getByText('continue', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'continue' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Add output' })).toHaveCount(
    0,
  );
  await expect(panel.getByText('done_when')).toHaveCount(0);

  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).toHaveValue(
    GATES_TEXT.replace('Look at the draft.', 'Read the draft, then decide.')
      .replace('note: NOTE.md', 'note: docs/NOTE.md')
      .replace('on_fail: draft\n', 'on_fail: draft\n    max_iterations: 4\n'),
  );
});

test('takes the note out of a review when its path is emptied, and puts it back', async ({
  designer,
}) => {
  const page = designer.page;
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  await designer.stage('approve').click();
  const note = panel.getByRole('textbox', { name: 'Note path' });
  await note.fill('');
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).not.toHaveValue(/note:/);

  await designer.openProperties();
  await designer.stage('approve').click();
  await panel.getByRole('textbox', { name: 'Note path' }).fill('NOTE.md');
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).toHaveValue(/note: NOTE\.md/);
});

test('shows an input its questions and takes at most eight, with no loop control', async ({
  designer,
}) => {
  const page = designer.page;
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  await designer.stage('scope').click();

  await expect(panel.getByRole('textbox', { name: 'human_input' })).toHaveValue(
    'Which part should it touch?',
  );
  await expect(panel.getByText('Questions')).toBeVisible();
  await expect(
    panel.getByRole('textbox', { name: 'Question name 1' }),
  ).toHaveValue('area');
  await expect(
    panel.getByRole('textbox', { name: 'Question path 2' }),
  ).toHaveValue('LIMIT.md');
  await expect(panel.getByText('on_fail')).toHaveCount(0);
  await expect(panel.getByText('max_iterations')).toHaveCount(0);
  await expect(panel.getByText('on_exhausted')).toHaveCount(0);

  const add = panel.getByRole('button', { name: 'Add question' });
  for (let count = 2; count < 8; count += 1) await add.click();
  await expect(add).toBeDisabled();
  await expect(
    panel.getByRole('textbox', { name: 'Question name 8' }),
  ).toBeVisible();
});

test('adds a question and removes one, and saves the answers in file order', async ({
  designer,
}) => {
  const page = designer.page;
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  await designer.stage('scope').click();
  await panel.getByRole('button', { name: 'Add question' }).click();
  await panel.getByRole('textbox', { name: 'Question name 3' }).fill('risk');
  await panel.getByRole('textbox', { name: 'Question path 3' }).fill('RISK.md');
  await panel.getByRole('button', { name: 'Remove question' }).first().click();

  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).toHaveValue(
    GATES_TEXT.replace('      area: AREA.md\n', '').replace(
      '      limit: LIMIT.md\n',
      '      limit: LIMIT.md\n      risk: RISK.md\n',
    ),
  );
});

test('keeps an agent stage as it was, with its done_when and its outputs', async ({
  designer,
}) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await designer.stage('draft').click();

  await expect(panel.getByText('done_when')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Add output' })).toBeVisible();
  await expect(panel.getByText('on_fail', { exact: true })).toBeVisible();
});

test('shows a gate that has markup in its instruction as text', async ({
  designer,
  request,
  canvas,
}) => {
  const markup = '<img src=x onerror=alert(1)> and **bold**';
  await overwriteWorkflow(
    request,
    GATES_TEXT.replace('Look at the draft.', JSON.stringify(markup)),
  );
  await canvas.page.reload();
  await designer.openProperties();
  await designer.stage('approve').click();
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });

  await expect(
    panel.getByRole('textbox', { name: 'human_review' }),
  ).toHaveValue(markup);
  await expect(designer.page.locator('img[src="x"]')).toHaveCount(0);
});

test('has no accessibility violation on the form of a review and of an input', async ({
  designer,
}) => {
  await designer.stage('approve').click();
  await expectNoAccessibilityViolations(designer.page);
  await designer.stage('scope').click();
  await expectNoAccessibilityViolations(designer.page);
});

test('writes a note path typed again under the name that the file gave the note', async ({
  designer,
  request,
  canvas,
}) => {
  await overwriteWorkflow(
    request,
    GATES_TEXT.replace('note: NOTE.md', 'remarks: NOTE.md'),
  );
  await canvas.page.reload();
  await designer.openProperties();
  await designer.stage('approve').click();
  const note = designer.page
    .getByRole('tabpanel', { name: 'Properties' })
    .getByRole('textbox', { name: 'Note path' });
  await note.fill('');
  await note.fill('docs/NOTE.md');
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(designer.page.getByTestId('yaml-text')).toHaveValue(
    GATES_TEXT.replace('note: NOTE.md', 'remarks: docs/NOTE.md'),
  );
});
