// SPDX-License-Identifier: Apache-2.0
import type { Locator } from '@playwright/test';
import { STUB_LAUNCH_CODE } from '../../playwright.shared';
import {
  CANVAS_MIN_HEIGHT,
  MIN_ZOOM,
  READABLE_ZOOM,
} from '../../src/canvas/view';
import { expect, test } from '../support/fixtures';
import {
  answerRunWith,
  passed,
  refuseRunsWith,
  runPassed,
  runRow,
} from '../support/run-routes';
import { sharedSession } from '../support/session';
import {
  NODE_IDS,
  NODE_NAMES,
  WorkflowCanvasPage,
} from '../support/workflow-canvas-page';

/** Where `to` is, relative to `from`, in whole pixels. */
async function offsetBetween(from: Locator, to: Locator) {
  const [a, b] = [await from.boundingBox(), await to.boundingBox()];
  return {
    x: Math.round((b?.x ?? 0) - (a?.x ?? 0)),
    y: Math.round((b?.y ?? 0) - (a?.y ?? 0)),
  };
}

test('draws the workflow of the API on the Design view', async ({ canvas }) => {
  await canvas.expectWorkflowDrawn();
});

test('shows the intent, then each stage with its agent and harness, then where the run ends', async ({
  canvas,
}) => {
  await expect(canvas.node('node-intent')).toContainText('INTENT');
  await expect(canvas.node('node-intent')).toContainText(
    'Add a greeting to the README',
  );
  // The badge is the glyph of the agent's kind and carries no text: the
  // agent id is read from the line under the stage name.
  const badge = canvas.node('node-stage-draft').locator('.wf-agent-badge');
  await expect(badge).toHaveText('');
  await expect(badge).toHaveAttribute('data-kind', 'Code');
  await expect(badge.locator('.wf-agent-glyph')).toBeVisible();
  await expect(canvas.node('node-stage-draft')).toContainText('draft');
  await expect(canvas.node('node-stage-draft')).toContainText(
    'Add the greeting to README.md',
  );
  await expect(canvas.node('node-stage-draft')).toContainText(
    'k-developer · kiro-cli',
  );
  await expect(canvas.node('node-stage-review')).toContainText('review');
  await expect(canvas.node('node-stage-review')).toContainText(
    'k-quality-assurance · kiro-cli',
  );
  await expect(
    canvas.node('node-stage-draft').locator('.wf-node-body'),
  ).toHaveCSS('stroke', 'rgb(98, 54, 240)');
  await expect(canvas.stopMark).toHaveAccessibleName(
    'The run ends after review',
  );
});

test('stacks the nodes in the order of the stages', async ({ canvas }) => {
  const tops: number[] = [];
  for (const id of NODE_IDS) {
    const box = await canvas.node(id).boundingBox();
    tops.push(box?.y ?? Number.NaN);
  }

  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  expect(new Set(tops).size).toBe(tops.length);
});

test('puts an out dot on every node but the last stage and an in dot on every node but the intent', async ({
  canvas,
}) => {
  await canvas.expectWorkflowDrawn();

  for (const id of NODE_IDS) {
    await expect(canvas.outPort(id)).toHaveCount(
      id === 'node-stage-review' ? 0 : 1,
    );
    await expect(canvas.inPort(id)).toHaveCount(id === 'node-intent' ? 0 : 1);
  }
});

test('centres each dot on the edge of its card, in line with the card under it', async ({
  canvas,
}) => {
  await canvas.expectWorkflowDrawn();
  const centre = (box: Box) => box.x + box.width / 2;
  const middle = (box: Box) => box.y + box.height / 2;

  for (let i = 0; i < NODE_IDS.length - 1; i += 1) {
    const out = await boxOf(canvas.outPort(NODE_IDS[i]!));
    const into = await boxOf(canvas.inPort(NODE_IDS[i + 1]!));
    const card = await boxOf(canvas.node(NODE_IDS[i]!));
    const next = await boxOf(canvas.node(NODE_IDS[i + 1]!));

    expect(Math.abs(centre(out) - centre(card))).toBeLessThan(1);
    expect(Math.abs(centre(out) - centre(into))).toBeLessThan(1);
    expect(Math.abs(middle(out) - (card.y + card.height))).toBeLessThan(1);
    expect(Math.abs(middle(into) - next.y)).toBeLessThan(1);
    expect(out.height).toBe(0);
    expect(out.width).toBeLessThanOrEqual(12);
    expect(Math.abs(out.width - into.width)).toBeLessThan(1);
  }
});

test('keeps the green run-order dots visible', async ({ canvas }) => {
  await canvas.expectWorkflowDrawn();

  for (const id of ['node-stage-draft', 'node-stage-review'] as const) {
    await expect(canvas.inPort(id)).toHaveCSS('opacity', '1');
  }
  for (const id of ['node-intent', 'node-stage-draft'] as const) {
    await expect(canvas.outPort(id)).toHaveCSS('opacity', '1');
  }
});

test('starts each link at an out dot and ends it at the next in dot', async ({
  canvas,
}) => {
  await canvas.expectWorkflowDrawn();
  const links = canvas.edges.locator('.react-flow__edge-path');
  // The box of a link includes the width of its line and the arrowhead.
  const REACH = 2;

  for (let i = 0; i < NODE_IDS.length - 1; i += 1) {
    const out = await boxOf(canvas.outPort(NODE_IDS[i]!));
    const into = await boxOf(canvas.inPort(NODE_IDS[i + 1]!));
    const link = await boxOf(links.nth(i));
    const centre = (box: Box) => box.x + box.width / 2;

    expect(Math.abs(centre(link) - centre(out))).toBeLessThan(1);
    expect(Math.abs(link.y - (out.y + out.height))).toBeLessThan(REACH);
    expect(Math.abs(link.y + link.height - into.y)).toBeLessThan(REACH);
  }
});

type Box = { x: number; y: number; width: number; height: number };

// A port handle has no height, so it is measured in the page instead of with
// `boundingBox`, which has no box for it.
async function boxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
}

/** The text of a first-release workflow with these stages. */
function textOf(
  name: string,
  outcome: string,
  stages: ReadonlyArray<{ name: string; agent: string }>,
): string {
  return [
    'format: konductor/1',
    `name: ${name}`,
    'version: 0.1.0',
    'intent:',
    `  outcome: ${outcome}`,
    'stages:',
    ...stages.flatMap((stage) => [
      `  - name: ${stage.name}`,
      `    agent: ${stage.agent}`,
    ]),
    '',
  ].join('\n');
}

/** The keys of a stage that a client may edit, as `GET /api/workflow` returns them. */
const STAGE_FIELDS = {
  agent: [
    { key: 'name', type: 'name', required: true },
    { key: 'agent', type: 'name', required: true },
  ],
};

/**
 * The stages of a view for the stages of `textOf`: the first stage has the
 * lines 7 and 8, and each next one takes the two lines after it.
 */
function viewStagesOf(stages: ReadonlyArray<{ name: string; agent: string }>) {
  return stages.map((stage, i) => ({
    ...stage,
    kind: 'agent',
    range: { line: 7 + 2 * i, end_line: 8 + 2 * i },
  }));
}

/** A view of a workflow with `count` stages, as `GET /api/workflow` returns it. */
function workflowOf(count: number) {
  const stages = Array.from({ length: count }, (_, i) => ({
    name: `s${i + 1}`,
    agent: 'k-developer',
  }));
  return {
    name: 'big',
    text: textOf('big', 'Run it', stages),
    hash: 'a'.repeat(64),
    read_only: false,
    view: {
      format: 'konductor/1',
      version: '0.1.0',
      name: 'big',
      intent: { outcome: 'Run it' },
      stages: viewStagesOf(stages),
    },
    diagnostics: [],
    stage_fields: STAGE_FIELDS,
  };
}

/**
 * Asserts the fit chose its own zoom rather than being stopped by the floor.
 * A graph too tall for the floor is drawn clamped at it, which is what the
 * floor being derived from the tallest allowed graph prevents.
 */
async function expectFitNotClamped(canvas: WorkflowCanvasPage) {
  expect(await zoomOf(canvas)).toBeGreaterThan(MIN_ZOOM);
}

/** The zoom the drawing is shown at. */
async function zoomOf(canvas: WorkflowCanvasPage): Promise<number> {
  return canvas.page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(
      '.react-flow__viewport',
    );
    return Number(
      /scale\(([\d.]+)\)/.exec(viewport?.style.transform ?? '')?.[1] ?? '0',
    );
  });
}

/** Asserts that a node lies inside the drawing pane, top to bottom. */
async function expectInPane(canvas: WorkflowCanvasPage, node: Locator) {
  const pane = await canvas.graph.locator('.react-flow__pane').boundingBox();
  const box = await node.boundingBox();
  expect(box?.y).toBeGreaterThanOrEqual(pane?.y ?? 0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
    (pane?.y ?? 0) + (pane?.height ?? 0),
  );
}

/** Asserts a tall drawing opened readable, with its intent at the top. */
async function expectReadableFromTop(canvas: WorkflowCanvasPage) {
  await expect.poll(() => zoomOf(canvas)).toBeGreaterThanOrEqual(READABLE_ZOOM);
  const pane = await canvas.graph.locator('.react-flow__pane').boundingBox();
  const intent = await canvas.node('node-intent').boundingBox();
  expect(intent?.y).toBeGreaterThanOrEqual(pane?.y ?? 0);
  expect(intent?.y).toBeLessThan((pane?.y ?? 0) + 0.2 * (pane?.height ?? 0));
}

/** Asserts that every node of the graph lies inside the canvas. */
async function expectEveryNodeInCanvas(canvas: WorkflowCanvasPage) {
  const area = await canvas.graph.boundingBox();
  for (const node of await canvas.graph.locator('.react-flow__node').all()) {
    const box = await node.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(area?.x ?? 0);
    expect(box?.y).toBeGreaterThanOrEqual(area?.y ?? 0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
      (area?.x ?? 0) + (area?.width ?? 0),
    );
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
      (area?.y ?? 0) + (area?.height ?? 0),
    );
  }
}

test('opens a workflow of 40 stages readable from its top, and Fit shows every node', async ({
  page,
}) => {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await page.route('**/api/workflow', (route) =>
    route.fulfill({ json: workflowOf(40) }),
  );
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);

  await expect(canvas.graph.locator('.react-flow__node')).toHaveCount(41);
  await expectReadableFromTop(canvas);

  await canvas.graph.getByRole('button', { name: 'Fit' }).click();

  await expect(() => expectEveryNodeInCanvas(canvas)).toPass();
  await expectFitNotClamped(canvas);
});

test('gives the Design drawing the height of the window, and never less than the smallest pane', async ({
  canvas,
  page,
}) => {
  await canvas.expectWorkflowDrawn();
  const drawing = page.getByRole('region', { name: 'Drawing' });
  const pane = canvas.graph.locator('.react-flow__pane');

  await page.setViewportSize({ width: 1280, height: 1200 });
  await expect
    .poll(async () => (await drawing.boundingBox())?.height)
    .toBeCloseTo(1200 - 32, 0);
  await expect
    .poll(async () => {
      const box = await drawing.boundingBox();
      const paneBox = await pane.boundingBox();
      return Math.round(
        (box?.y ?? 0) +
          (box?.height ?? 0) -
          (paneBox?.y ?? 0) -
          (paneBox?.height ?? 0),
      );
    })
    .toBe(0);

  await page.setViewportSize({ width: 1280, height: 500 });
  await expect
    .poll(async () => (await pane.boundingBox())?.height)
    .toBeGreaterThanOrEqual(CANVAS_MIN_HEIGHT);
});

test('keeps the side panel below the drawing in a one-column window', async ({
  canvas,
  page,
}) => {
  await page.setViewportSize({ width: 860, height: 600 });
  await canvas.expectWorkflowDrawn();
  const pane = canvas.graph.locator('.react-flow__pane');
  const side = page.getByRole('complementary', { name: 'Side panel' });

  await expect
    .poll(async () => {
      const paneBox = await pane.boundingBox();
      const sideBox = await side.boundingBox();
      return (sideBox?.y ?? 0) - (paneBox?.y ?? 0) - (paneBox?.height ?? 0);
    })
    .toBeGreaterThanOrEqual(0);
});

test('puts the drawing above the components in a 720 pixel window', async ({
  canvas,
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 900 });
  await canvas.expectWorkflowDrawn();
  const drawing = page.getByRole('region', { name: 'Drawing' });
  const components = page.getByRole('region', { name: 'Components' });

  await expect
    .poll(async () => {
      const drawingBox = await drawing.boundingBox();
      const componentsBox = await components.boundingBox();
      return (
        (componentsBox?.y ?? 0) -
        (drawingBox?.y ?? 0) -
        (drawingBox?.height ?? 0)
      );
    })
    .toBeGreaterThanOrEqual(0);
  await expect(canvas.node('node-stage-draft')).toBeInViewport();
});

test('brings a stage added at the end of a tall workflow into sight', async ({
  page,
}) => {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await page.route('**/api/workflow', (route) =>
    route.fulfill({ json: workflowOf(10) }),
  );
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);
  await expect(canvas.graph.locator('.react-flow__node')).toHaveCount(11);
  await expectReadableFromTop(canvas);

  await page.getByRole('button', { name: /^Add agent-/ }).click();

  await expect(canvas.graph.locator('.react-flow__node')).toHaveCount(12);
  await expect(() =>
    expectInPane(canvas, canvas.graph.locator('.react-flow__node').last()),
  ).toPass();
  expect(await zoomOf(canvas)).toBeGreaterThanOrEqual(READABLE_ZOOM);
});

test('fits every node of a 40-stage run in the canvas, run cards and all', async ({
  page,
}) => {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await page.route('**/api/workflow', (route) =>
    route.fulfill({ json: workflowOf(40) }),
  );
  // Every stage passes, so each of the 40 cards carries a run block, which
  // is the tallest the drawing ever gets.
  const events = [
    ...Array.from({ length: 40 }, (_, index) =>
      passed(index + 1, `s${index + 1}`),
    ),
    runPassed(41),
  ];
  await answerRunWith(page, events, [runRow('passed')]);
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);
  await canvas.selectTab('Run');
  // This workflow declares no goal of its own, so Run needs one typed.
  await canvas.startRun('Run every stage');
  await expect(canvas.runStatus).toContainText('Run passed.');
  await expect(canvas.stageCardLines('s40')).toBeVisible();

  await expect(canvas.graph.locator('.react-flow__node')).toHaveCount(41);
  await expectEveryNodeInCanvas(canvas);
  await expectFitNotClamped(canvas);
});

test('lays the waiting notice over no card of a 40-stage recipe', async ({
  page,
}) => {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await page.route('**/api/workflow', (route) =>
    route.fulfill({ json: workflowOf(40) }),
  );
  await refuseRunsWith(page, 409, {
    error:
      'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
    code: 'trust_required',
    fix: 'Run `konductor flow trust big` in a terminal, then try again.',
  });
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);
  await canvas.selectTab('Run');
  await canvas.startRun('Run every stage');
  await canvas.page.getByTestId('trust-command').waitFor();
  await canvas.page.getByRole('button', { name: 'Close', exact: true }).click();

  await expect(canvas.graph.locator('.react-flow__node')).toHaveCount(41);
  await canvas.expectNoticeClearOfDrawing();
});

test('turns off every stage insertion path at 40 stages', async ({ page }) => {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await page.route('**/api/workflow', (route) =>
    route.fulfill({ json: workflowOf(40) }),
  );
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);

  await expect(
    page.getByRole('button', { name: /^Add agent-/ }),
  ).toBeDisabled();
  await expect(
    page
      .getByRole('region', { name: 'Components' })
      .getByRole('button', { name: /k-developer\b/ }),
  ).toBeDisabled();
  await expect(page.getByTestId('tray-hint')).toHaveText(
    'A recipe has at most 40 stages.',
  );
});

test('opens a bigger workflow that replaces the one on the page readable from its top', async ({
  canvas,
  page,
}) => {
  await canvas.expectWorkflowDrawn();
  await page.route('**/api/workflow', (route) =>
    route.fulfill({ json: workflowOf(40) }),
  );

  await page.evaluate(
    (code) => (window.location.hash = code),
    'q3x7vJ2kLmN9pRs4TuVw5Y_-ab12',
  );

  await expect(canvas.graph.locator('.react-flow__node')).toHaveCount(41);
  await expectReadableFromTop(canvas);
});

test('shows the harness of the session as it is, fake included, with no way to pick it', async ({
  page,
}) => {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: { ...sharedSession(), harness: 'fake' } }),
  );
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);

  await expect(canvas.node('node-stage-draft')).toContainText(
    'k-developer · fake',
  );
  await expect(page.getByText(/harness/i)).toHaveCount(0);
});

test('removes the launch code from the address', async ({ canvas }) => {
  await canvas.expectWorkflowDrawn();

  expect(new URL(canvas.page.url()).hash).toBe('');
});

test('keeps the graph when the views are switched', async ({ canvas }) => {
  await canvas.expectWorkflowDrawn();

  await canvas.selectTab('Run');
  await canvas.selectTab('Design');

  await canvas.expectWorkflowDrawn();
});

test('does not let a node be dragged', async ({ canvas }) => {
  await canvas.expectWorkflowDrawn();
  const draft = canvas.node('node-stage-draft');
  const gapBefore = await offsetBetween(
    draft,
    canvas.node('node-stage-review'),
  );
  const {
    x = 0,
    y = 0,
    width = 0,
    height = 0,
  } = (await draft.boundingBox()) ?? {};
  const { mouse } = canvas.page;

  await mouse.move(x + width / 2, y + height / 2);
  await mouse.down();
  await mouse.move(x + width / 2 + 80, y + height / 2 + 40, { steps: 5 });
  await mouse.up();

  // Dragging the pane pans every node alike; dragging a node would not.
  expect(await offsetBetween(draft, canvas.node('node-stage-review'))).toEqual(
    gapBefore,
  );
});

test('reaches each node with the Tab key and names it', async ({ canvas }) => {
  await canvas.expectWorkflowDrawn();
  await canvas.tab('Design').focus();

  for (const name of NODE_NAMES) {
    await canvas.tabToNextNode();
    const node = canvas.nodeNamed(name);

    await expect(node).toBeFocused();
    await expect(node).toHaveAccessibleName(name);
    await expect(node).toHaveAccessibleDescription(/^Recipe graph node\./);
    await expect(node.locator('.wf-focus-ring')).toBeVisible();
  }
});

test('draws the focus ring in the node, in place of the outline of the browser', async ({
  canvas,
}) => {
  await canvas.expectWorkflowDrawn();
  await canvas.tab('Design').focus();

  await canvas.tabToNextNode();
  const focused = canvas.page.locator('.react-flow__node:focus');
  const ring = focused.locator('.wf-focus-ring');

  await expect(focused).toHaveCSS('outline-style', 'none');
  await expect(ring).toBeVisible();
  // The border is 2 pixels; the ring adds a 2 pixel gap and 3 pixels of ring
  // on each side, so it lies outside the card.
  await expect(ring).toHaveAttribute('stroke-width', '12');
});

test('names the edges by the nodes they join, not by ids', async ({
  canvas,
}) => {
  await canvas.expectWorkflowDrawn();

  await expect(canvas.edges.first()).toHaveAttribute(
    'aria-label',
    'Run order from intent to stage draft',
  );
  await expect(canvas.graph.locator('[aria-label*="stage-"]')).toHaveCount(0);
});

test('shows an error when the launch code is wrong', async ({ page }) => {
  const canvas = new WorkflowCanvasPage(page);

  await canvas.open('not-the-launch-code');

  await expect(page.getByText('The recipe did not load')).toBeVisible();
  await expect(page.getByText('The launch code is not valid.')).toBeVisible();
  await expect(canvas.graph).toHaveCount(0);
  await expect(canvas.runLiveStatus).toHaveText('');
});

test('explains what to do when the address has no launch code', async ({
  page,
}) => {
  const canvas = new WorkflowCanvasPage(page);

  await canvas.open();

  await expect(page.getByText('The recipe did not load')).toBeVisible();
  await expect(page.getByText(/no launch code in the address/)).toBeVisible();
  await expect(
    page.getByText(/Start flow view again and open the address it prints/),
  ).toBeVisible();
});

test('keeps a gap between the checks and params chips of the intent', async ({
  canvas,
}) => {
  const intent = canvas.node('node-intent');
  const checks = await intent
    .getByRole('button', { name: /^checks \d+, edit acceptance checks$/ })
    .boundingBox();
  const params = await intent
    .getByRole('button', { name: /^params \d+, edit declared parameters$/ })
    .boundingBox();

  expect(checks).not.toBeNull();
  expect(params).not.toBeNull();
  expect(params!.x - (checks!.x + checks!.width)).toBeGreaterThanOrEqual(4);
});
