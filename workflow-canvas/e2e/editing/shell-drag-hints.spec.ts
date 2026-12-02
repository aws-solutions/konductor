// SPDX-License-Identifier: Apache-2.0
import { AGENT_DRAG_TYPE } from '../../src/canvas/agent-drag';
import {
  DATA_IN_HINT,
  DATA_OUT_HINT,
  DRAG_HINT,
} from '../../src/canvas/port-hints';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/editing-fixtures';
import type { DesignerPage } from '../support/designer-page';

const card = (designer: DesignerPage, id: string) =>
  designer.page
    .getByRole('region', { name: 'Components' })
    .getByRole('button', { name: new RegExp(`\\b${id}\\b`) });

// Starts a drag of a tray card over the drawing and holds it there, so the
// place it would land can be read off the page.
async function dragOver(
  designer: DesignerPage,
  agent: string,
  y: number,
): Promise<void> {
  await designer.graph.evaluate(
    (graph, { type, id, at }) => {
      const transfer = new DataTransfer();
      transfer.setData(type, id);
      graph.dispatchEvent(
        new DragEvent('dragover', {
          bubbles: true,
          cancelable: true,
          clientY: at,
          dataTransfer: transfer,
        }),
      );
    },
    { type: AGENT_DRAG_TYPE, id: agent, at: y },
  );
}

test('says on every tray card that it can be dragged or added with Enter', async ({
  designer,
}) => {
  await expect(designer.page.getByTestId('tray-hint')).toHaveText(DRAG_HINT);
  for (const id of ['k-developer', 'k-architect', 'k-tpm']) {
    await expect(card(designer, id)).toHaveAttribute('title', DRAG_HINT);
    await expect(card(designer, id)).toHaveAttribute('draggable', 'true');
    await expect(
      designer.page.getByTestId(`component-grip-${id}`),
    ).toBeAttached();
  }
  await expectNoAccessibilityViolations(designer.page);
});

test('shows where a dragged stage would land, between cards and at the end', async ({
  designer,
}) => {
  const review = await designer.stage('review').boundingBox();
  // The mark goes on the node the canvas lays out, which holds the card.
  const node = designer.graph
    .locator('.react-flow__node-stage')
    .filter({ has: designer.stage('review') });
  const marked = designer.graph.locator('.wf-drop-before, .wf-drop-after');

  // Over the top half of the last card: the new stage goes before it.
  await dragOver(designer, 'k-architect', (review?.y ?? 0) + 8);
  await expect(node).toHaveClass(/wf-drop-before/);
  await expect(marked).toHaveCount(1);

  // Below every card: it goes at the end.
  await dragOver(
    designer,
    'k-architect',
    (review?.y ?? 0) + (review?.height ?? 0) + 40,
  );
  await expect(node).toHaveClass(/wf-drop-after/);
  await expect(marked).toHaveCount(1);
});

test('tells on hover what each data dot does', async ({ designer }) => {
  await expect(
    designer.stage('draft').locator('.wf-data-port-out'),
  ).toHaveAttribute('title', DATA_OUT_HINT);
  await expect(
    designer.stage('review').locator('.wf-data-port-in'),
  ).toHaveAttribute('title', DATA_IN_HINT);

  await designer.stage('draft').locator('.wf-data-port-out').hover();

  await expect(
    designer.stage('draft').locator('.wf-data-port-out'),
  ).toBeVisible();
});
