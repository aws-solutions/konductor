// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { API_URL, STUB_LAUNCH_CODE } from '../../playwright.shared';
import { sha256Hex } from '../../stub-api/core/hash.ts';
import { SAMPLE_PROJECT_ROOT } from '../../stub-api/core/sample.ts';
import { checkWorkflowText } from '../../stub-api/core/validator.ts';
import { listOnlyOwnRuns } from './own-runs';
import { passed, running, runPassed, runRow } from './run-routes';
import { sharedSession, type SessionReply } from './session';
import { WorkflowCanvasPage } from './workflow-canvas-page';

/*
 * The user guide shows a real engineering recipe instead of the stub's
 * `hello` sample. Every other spec reads `hello` from the stub, so the
 * captures for the guide answer the session, the recipe and the recipe list
 * with this one on their way to the page, and leave the stub as it is.
 */

export const DOCS_ROOT = 'rate-limit';
export const DOCS_GOAL = 'Add per-client rate limiting to the HTTP API';

export const DOCS_TEXT = `format: konductor/1
name: ${DOCS_ROOT}
version: 0.1.0
intent:
  outcome: ${DOCS_GOAL}
  accept:
    - id: limiter-exists
      file: src/middleware/rate-limit.ts
params:
  goal:
    description: What the run should achieve.
    default: ${DOCS_GOAL}
  routes:
    description: The routes the limit covers.
    default: /api/*
  limit_per_minute:
    description: Requests one client may send each minute.
    default: "60"
    required: true
stages:
  - name: plan
    agent: k-architect
    outcome: Plan the limiter, its tests and the config setting
  - name: implement
    agent: k-developer
    outcome: Add the limiter with tests and a config setting for the limit
    prompt: Follow the plan. Read the limit from the rate_limit.per_minute setting.
  - name: review
    agent: k-quality-assurance
    outcome: Review the change and check that the tests cover the limit
`;

/** Values a past run of the recipe was given, for the Runs place. */
export const DOCS_RUN_PARAMS = {
  goal: DOCS_GOAL,
  routes: '/api/orders, /api/search',
  limit_per_minute: '60',
};

/** The events of a run of the recipe that passed every stage. */
export const DOCS_PASSED_RUN = [
  running(1, 'plan'),
  passed(2, 'plan'),
  running(3, 'implement'),
  passed(4, 'implement'),
  running(5, 'review'),
  passed(6, 'review'),
  runPassed(7),
];

/** The Runs place row of that run. */
export const DOCS_RUN_ROW = { ...runRow('passed'), goal: DOCS_GOAL };

const YOURS = [
  { name: 'add-csv-export', scope: 'project' },
  { name: 'fix-flaky-login-test', scope: 'project' },
  { name: 'upgrade-to-node-24', scope: 'project' },
  { name: 'release-notes', scope: 'user' },
] as const;

type ServedStage = Record<string, unknown> & { name: string };

/**
 * Has the page see the guide's recipe as the one it opened on. `stages`
 * changes the served stages, as a stage key the recipe text leaves out.
 */
export async function serveDocsRecipe(
  page: Page,
  stages: (stage: ServedStage) => ServedStage = (stage) => stage,
): Promise<void> {
  await listOnlyOwnRuns(page);
  await page.route(/\/api\/workflow(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const reply = await route.fetch({ url: `${API_URL}/api/workflow` });
    const body = (await reply.json()) as Record<string, unknown>;
    const check = checkWorkflowText(DOCS_TEXT, DOCS_ROOT);
    const view = check.view as { stages: ServedStage[] } | null;
    await route.fulfill({
      json: {
        ...body,
        name: DOCS_ROOT,
        text: DOCS_TEXT,
        hash: sha256Hex(DOCS_TEXT),
        view: view && { ...view, stages: view.stages.map(stages) },
        diagnostics: check.diagnostics,
      },
    });
  });
  // The stub refuses a check of any name but its own root.
  await page.route('**/api/validate', async (route) => {
    const { text } = route.request().postDataJSON() as { text: string };
    await route.fulfill({ json: checkWorkflowText(text, DOCS_ROOT) });
  });
  await page.route(/\/api\/workflows(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({
      json: {
        workflows: YOURS.map(({ name, scope }) => ({
          name,
          scope,
          path:
            scope === 'project'
              ? `${SAMPLE_PROJECT_ROOT}/.konductor/workflows/${name}.yml`
              : `~/.konductor/workflows/${name}.yml`,
        })),
      },
    });
  });
}

/** The shared session, opened on the guide's recipe. */
export function docsSession(
  session: SessionReply = sharedSession(),
): SessionReply {
  return { ...session, root: DOCS_ROOT };
}

/** Opens the page on the guide's recipe, past the start screen. */
export async function openDocsRecipe(
  page: Page,
  {
    session = docsSession(),
    stages,
  }: {
    session?: SessionReply;
    stages?: (stage: ServedStage) => ServedStage;
  } = {},
): Promise<WorkflowCanvasPage> {
  await serveDocsRecipe(page, stages);
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: session }),
  );
  const canvas = new WorkflowCanvasPage(page);
  await canvas.open(STUB_LAUNCH_CODE);
  return canvas;
}
