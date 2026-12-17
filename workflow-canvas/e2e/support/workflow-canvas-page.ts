// SPDX-License-Identifier: Apache-2.0
import { expect, type Locator, type Page } from '@playwright/test';
import { STUB_LAUNCH_CODE } from '../../playwright.shared';
import { sharedSession, type SessionReply } from './session';

/** View labels in display order, including the places of the top bar. */
export const TAB_NAMES = ['Design', 'Run', 'Library', 'Runs'] as const;
/** The label of one page view. */
export type TabName = (typeof TAB_NAMES)[number];

/** The labels of the top bar's places other than the canvas. */
export const PLACE_NAMES = ['Library', 'Runs'] as const;
/** The label of one such place. */
export type PlaceName = (typeof PLACE_NAMES)[number];

const isPlace = (name: TabName): name is PlaceName =>
  (PLACE_NAMES as readonly string[]).includes(name);

/** The two modes of the page. */
export type ThemeName = 'light' | 'dark';

/** The nodes of the workflow canvas, top to bottom, by test id. */
export const NODE_IDS = [
  'node-intent',
  'node-stage-draft',
  'node-stage-review',
] as const;
/** The test id of one node. */
export type NodeId = (typeof NODE_IDS)[number];

/**
 * What a screen reader says for each node of the Design view, top to bottom.
 * The first stage is the one that Properties shows when the page opens.
 */
export const NODE_NAMES = [
  'Intent: Add a greeting to the README',
  'Stage draft, step 1 of 2, agent k-developer, harness kiro-cli, selected',
  'Stage review, step 2 of 2, agent k-quality-assurance, harness kiro-cli',
] as const;

/**
 * How long to wait for a step of a run on the stub. A stage takes 3 seconds
 * there, and the page hears of it when the long poll of the run's events
 * answers.
 */
export const STEP_TIMEOUT_MS = 10_000;

/** The most Tab presses between one node and the next one to take focus. */
const MAX_TABS_TO_NEXT_NODE = 24;

/** The most Tab presses from the tab strip to a row of the Stages list. */
const MAX_TABS_TO_STAGE_ROW = 8;

/** A rectangle on the page, as Playwright gives one. */
type Box = { x: number; y: number; width: number; height: number } | null;

/** Whether two rectangles share any pixel. A missing one shares none. */
function overlap(a: Box, b: Box): boolean {
  if (!a || !b) return false;
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** Page object for the workflow canvas: title, landmark, views and the graph. */
export class WorkflowCanvasPage {
  readonly main: Locator;
  readonly title: Locator;
  readonly graph: Locator;
  readonly edges: Locator;
  /** The mark under the last stage, where the run ends. */
  readonly stopMark: Locator;
  readonly themeButton: Locator;
  readonly breadcrumbs: Locator;
  readonly runButton: Locator;
  readonly runOpener: Locator;
  readonly stopRun: Locator;
  readonly goalPanel: Locator;
  readonly goal: Locator;
  readonly checksCount: Locator;
  readonly attentionNotice: Locator;
  readonly attentionAction: Locator;
  readonly runStatus: Locator;
  readonly runError: Locator;
  readonly runAlert: Locator;
  readonly runLiveStatus: Locator;

  constructor(readonly page: Page) {
    this.main = page.getByRole('main');
    this.title = this.main.getByRole('heading', { level: 1 });
    this.graph = page.getByRole('region', { name: 'Recipe graph' });
    this.edges = this.graph.locator('.react-flow__edge');
    this.stopMark = this.graph.getByRole('img', {
      name: /^The run ends after/,
    });
    this.themeButton = page.getByRole('button', { name: /^Theme:/ });
    this.breadcrumbs = page.getByRole('navigation', { name: 'Breadcrumbs' });
    // Run in the page header opens the goal panel; the Run inside that
    // panel starts the run, and Stop run stands where the opener was while a
    // run goes on.
    this.runOpener = page.getByTestId('run-open-goal');
    this.runButton = page.getByTestId('run-start');
    this.stopRun = page.getByTestId('run-stop');
    this.goalPanel = page.getByTestId('run-goal-panel');
    this.goal = page.getByLabel('Goal');
    this.checksCount = page.getByTestId('run-checks-count');
    // The waiting-for-you pattern: the notice in the floor bar above the
    // drawing and the control on it that opens what answers the wait.
    this.attentionNotice = page.getByTestId('attention-notice');
    this.attentionAction = page.getByTestId('attention-action');
    this.runStatus = page.getByTestId('run-progress');
    this.runError = page.getByTestId('run-start-error');
    this.runAlert = page.getByTestId('run-live-alert');
    this.runLiveStatus = page.getByTestId('run-live-status');
  }

  /**
   * Loads the app, with the launch code in the address as the server prints
   * it when `launchCode` is given, and waits for the title. A code that
   * opens a fresh page lands on the start screen, which this leaves for the
   * recipe the page opened on.
   */
  async open(launchCode?: string): Promise<void> {
    await this.page.goto(launchCode ? `/#${launchCode}` : '/');
    await this.title.waitFor();
    if (!launchCode) return;
    // A refused code with no kept session ends in the load error, and a code put
    // into a page that is already open changes only the fragment, so neither
    // shows the screen.
    const keep = this.page.getByRole('button', { name: /^Keep editing / });
    await expect(
      keep
        .or(this.graph)
        .or(this.page.getByText('The recipe did not load'))
        .first(),
    ).toBeVisible();
    if (await keep.isVisible()) await keep.click();
  }

  /**
   * Opens a fresh page, which lands on the start screen, and waits for it.
   * `timeout` is how long that wait lasts, for a spec whose page load can be a
   * worker's cold first one; it defaults to the `expect` timeout.
   */
  async openStartScreen(
    session: SessionReply = sharedSession(),
    { timeout }: { timeout?: number } = {},
  ): Promise<void> {
    await this.page.route('**/api/session', (route) =>
      route.fulfill({ json: session }),
    );
    await this.page.goto(`/#${STUB_LAUNCH_CODE}`);
    await expect(
      this.page.getByRole('heading', {
        level: 1,
        name: 'How do you want to start?',
      }),
    ).toBeVisible({ timeout });
  }

  /** Leaves the start screen for the recipe the page opened on. */
  async keepOpenedRecipe(): Promise<void> {
    await this.page.getByRole('button', { name: /^Keep editing / }).click();
  }

  /** Presses the theme button and waits until the page is in the other mode. */
  async switchTheme(): Promise<void> {
    const next: ThemeName =
      (await this.themeName()) === 'dark' ? 'light' : 'dark';
    await this.themeButton.click();
    await expect(this.themeButton).toHaveText(`Theme: ${next}`);
  }

  /** The mode the page is in, as the theme button says it. */
  async themeName(): Promise<ThemeName> {
    const text = (await this.themeButton.textContent()) ?? '';
    return text.endsWith('dark') ? 'dark' : 'light';
  }

  tab(name: TabName): Locator {
    return isPlace(name)
      ? this.page.getByRole('button', { name, exact: true })
      : this.page.getByRole('tab', { name });
  }

  tabPanel(name: TabName): Locator {
    return this.page.getByRole('tabpanel', { name });
  }

  node(id: NodeId): Locator {
    return this.graph.getByTestId(id);
  }

  /** The card of the stage named `name`, whatever the workflow drawn. */
  stageCard(name: string): Locator {
    return this.graph.getByTestId(`node-stage-${name}`);
  }

  /** The console lines that a stage's card shows while a run is drawn. */
  stageCardLines(name: string): Locator {
    return this.graph.getByTestId(`run-lines-${name}`);
  }

  /** The detail of the stage that the run floor shows beside the drawing. */
  stageDetail(name: string): Locator {
    return this.page.getByRole('region', { name, exact: true });
  }

  /** The streamed harness output of one stage, in its Agent view. */
  stageOutput(name: string): Locator {
    return this.page.getByRole('region', {
      name: `Harness output of ${name}`,
      exact: true,
    });
  }

  /** The output one stage kept, in its Agent view, once its session has ended. */
  keptOutput(name: string): Locator {
    return this.page.getByRole('region', {
      name: `Kept output of ${name}`,
      exact: true,
    });
  }

  /** The pill that says where the picked stage is, in its Agent view. */
  stageState(name: string): Locator {
    return this.stageDetail(name).locator('.wf-stage-state-pill');
  }

  /** One tile of the Agent tab: Doing now, Time or Harness. */
  stageTile(label: string): Locator {
    return this.page.locator('.wf-stage-tile', { hasText: label }).first();
  }

  /** One tab of the picked stage's Agent view: Agent, Stages, Output or YAML. */
  stageTab(name: string): Locator {
    return this.page.getByRole('tab', { name });
  }

  /** One row of the Stages list, whether in the panel or on its own. */
  stageRow(name: string): Locator {
    return this.page.getByTestId(`stages-row-${name}`);
  }

  /** The ribbon a stage's card carries while the run waits for the person. */
  attentionRibbon(name: string): Locator {
    return this.page.getByTestId(`attention-ribbon-${name}`);
  }

  /**
   * Asserts the attention notice lies over no node of the drawing and ends
   * above all of them. It is in the flow of the floor bar rather than on top
   * of the drawing, so this holds whatever the recipe's size: a reader can
   * never be told to act on a card the message hides.
   */
  async expectNoticeClearOfDrawing(): Promise<void> {
    const notice = await this.attentionNotice.boundingBox();
    expect(notice).not.toBeNull();
    const nodes = await this.graph.locator('.react-flow__node').all();
    expect(nodes.length).toBeGreaterThan(0);
    let topmost = Number.POSITIVE_INFINITY;
    for (const node of nodes) {
      const box = await node.boundingBox();
      expect(overlap(notice, box)).toBe(false);
      topmost = Math.min(topmost, box?.y ?? topmost);
    }
    expect((notice?.y ?? 0) + (notice?.height ?? 0)).toBeLessThanOrEqual(
      topmost,
    );
  }

  /** Opens the goal panel behind Run in the page header, if it is shut. */
  async openGoal(): Promise<void> {
    if ((await this.goalPanel.count()) > 0) return;
    await this.runOpener.click();
    await this.goal.waitFor();
  }

  /** Fills the goal, if one is given, and starts the run. */
  async startRun(goal?: string): Promise<void> {
    await this.openGoal();
    if (goal !== undefined) await this.goal.fill(goal);
    await this.runButton.click();
  }

  /** The dot on the bottom edge of a node, where its run order leaves. */
  outPort(id: NodeId): Locator {
    return this.node(id).locator('.wf-port-out');
  }

  /** The dot on the top edge of a node, where its run order arrives. */
  inPort(id: NodeId): Locator {
    return this.node(id).locator('.wf-port-in');
  }

  /** The node that a screen reader names `name`. */
  nodeNamed(name: string): Locator {
    return this.graph.getByRole('group', { name, exact: true });
  }

  /**
   * Presses Tab until a row of the Stages list has focus and gives its test
   * id, so a test can press Enter on the row the keyboard actually reached.
   */
  async tabToStageRow(): Promise<string> {
    for (let press = 0; press < MAX_TABS_TO_STAGE_ROW; press += 1) {
      await this.page.keyboard.press('Tab');
      const id = await this.page.evaluate(() =>
        document.activeElement
          ?.getAttribute('data-testid')
          ?.startsWith('stages-row-')
          ? document.activeElement.getAttribute('data-testid')
          : null,
      );
      if (id) return id;
    }
    throw new Error('Tab did not reach a row of the Stages list.');
  }

  /** Presses Tab until a node of the graph has focus. */
  async tabToNextNode(): Promise<void> {
    for (let press = 0; press < MAX_TABS_TO_NEXT_NODE; press += 1) {
      await this.page.keyboard.press('Tab');
      const onNode = await this.page.evaluate(() =>
        document.activeElement?.classList.contains('react-flow__node'),
      );
      if (onNode) return;
    }
    throw new Error('Tab did not reach a node of the graph.');
  }

  async selectTab(name: TabName): Promise<void> {
    await this.tab(name).click();
    await this.tabPanel(name).waitFor();
  }

  /** Asserts `name` is the selected view and its panel is showing. */
  async expectTabShown(name: TabName): Promise<void> {
    const current = isPlace(name) ? name : 'Canvas';
    for (const label of ['Canvas', ...PLACE_NAMES] as const) {
      const place = this.page.getByRole('button', { name: label, exact: true });
      if (label === current) {
        await expect(place).toHaveAttribute('aria-current', 'page');
      } else {
        await expect(place).not.toHaveAttribute('aria-current', 'page');
      }
    }
    if (!isPlace(name)) {
      for (const tabName of ['Design', 'Run'] as const) {
        await expect(this.tab(tabName)).toHaveAttribute(
          'aria-selected',
          String(tabName === name),
        );
      }
    }
    await expect(this.tabPanel(name)).toBeVisible();
  }

  /** Asserts a view has finished showing its content. */
  async expectTabLoaded(name: TabName): Promise<void> {
    await this.expectTabShown(name);
    if (name === 'Run') await expect(this.runOpener).toBeVisible();
    else if (name === 'Library') {
      await expect(this.page.getByText('Recipe Library')).toBeVisible();
    } else if (name === 'Runs') {
      await expect(
        this.page.getByRole('region', {
          name: 'Past runs of this recipe',
        }),
      ).toBeVisible();
    } else await this.expectWorkflowDrawn();
  }

  /**
   * Asserts the whole graph is on screen: every node, every edge, and the
   * mark that says where the run ends.
   */
  async expectWorkflowDrawn(): Promise<void> {
    for (const id of NODE_IDS) await expect(this.node(id)).toBeVisible();
    await expect(this.edges).toHaveCount(NODE_IDS.length - 1);
    await expect(this.stopMark).toBeVisible();
  }
}
