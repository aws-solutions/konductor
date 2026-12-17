// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';

/**
 * Has `GET /api/runs` list only the runs this page started or joined. The
 * server keeps every run of the whole e2e run, and the Run view of a page
 * with no run of its own shows the newest past run, so without this a test
 * would open on the run of the test before it. A route a test adds later
 * wins over these, as Playwright tries the newest route first.
 */
export async function listOnlyOwnRuns(page: Page): Promise<void> {
  const own = new Set<string>();
  await page.route('**/api/run', async (route) => {
    const reply = await route.fetch();
    // A 202 names the run it started, and a 409 the run that was already
    // going, which the page then joins.
    const body: unknown = await reply.json().catch(() => undefined);
    const runId = (body as { run_id?: unknown } | undefined)?.run_id;
    if (typeof runId === 'string') own.add(runId);
    await route.fulfill({ response: reply });
  });
  await page.route('**/api/runs', async (route) => {
    const reply = await route.fetch();
    if (!reply.ok()) return route.fulfill({ response: reply });
    const body = (await reply.json()) as { runs: { run_id: string }[] };
    await route.fulfill({
      response: reply,
      json: { ...body, runs: body.runs.filter((run) => own.has(run.run_id)) },
    });
  });
}
