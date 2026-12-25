// SPDX-License-Identifier: Apache-2.0
import { expect, type APIRequestContext } from '@playwright/test';
import { SAMPLE_FILES } from '../../stub-api/core/sample.ts';
import { API_URL } from '../../playwright.shared';
import { sharedSession } from './session';

/** The text the stub starts with. */
export const SAMPLE_TEXT = SAMPLE_FILES.hello ?? '';

function headers(extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${sharedSession().token}`,
    Origin: API_URL,
    ...extra,
  };
}

/** The workflow as the API holds it now. */
export async function currentWorkflow(
  request: APIRequestContext,
): Promise<{ text: string; hash: string }> {
  const reply = await request.get(`${API_URL}/api/workflow`, {
    headers: headers(),
  });
  if (!reply.ok()) {
    throw new Error(
      `The server did not give the workflow (${reply.status()}).`,
    );
  }
  return (await reply.json()) as { text: string; hash: string };
}

/** The name of the workflow that the session has open, as the server holds it. */
export async function rootName(request: APIRequestContext): Promise<string> {
  const reply = await request.get(`${API_URL}/api/workflow`, {
    headers: headers(),
  });
  if (!reply.ok()) {
    throw new Error(`The server did not give the root (${reply.status()}).`);
  }
  return ((await reply.json()) as { name: string }).name;
}

/**
 * Writes `text` over the workflow as another program would, in the middle of
 * a test, so a save from the page finds the file changed.
 */
export async function overwriteWorkflow(
  request: APIRequestContext,
  text: string,
): Promise<void> {
  const { hash } = await currentWorkflow(request);
  const reply = await request.put(`${API_URL}/api/workflow`, {
    headers: headers({ 'Content-Type': 'application/json' }),
    data: { text, base_hash: hash },
  });
  if (!reply.ok()) {
    throw new Error(
      `The server refused to write the workflow (${reply.status()}).`,
    );
  }
}

/**
 * Puts the workflow back as it started. The editing tests save for real and
 * the server keeps what is saved, so each one starts and ends from the sample.
 * `scripts/e2e-real.sh` writes the same sample to its temporary project.
 */
export async function restoreSample(request: APIRequestContext): Promise<void> {
  const { text } = await currentWorkflow(request);
  if (text !== SAMPLE_TEXT) await overwriteWorkflow(request, SAMPLE_TEXT);
}

/**
 * Stops every run of the root workflow that goes or waits, through the API, and waits until none does and the
 * workspace takes an open again, so a case that failed in the middle does not leave a run to hold the workspace for the
 * cases after it. The list of runs holds the history of the root too, so only the runs that go or wait count.
 */
export async function stopLiveRuns(request: APIRequestContext): Promise<void> {
  const live = async (): Promise<string[]> => {
    const reply = await request.get(`${API_URL}/api/runs`, {
      headers: headers(),
    });
    if (!reply.ok()) {
      throw new Error(`GET /api/runs answered ${reply.status()}`);
    }
    const { runs } = (await reply.json()) as {
      runs: { run_id: string; status: string }[];
    };
    return runs
      .filter((run) => run.status === 'running' || run.status === 'waiting')
      .map((run) => run.run_id);
  };
  // The stop is sent again on each look, because a run between two stage states can refuse it. A 409 says the run is
  // over. Any other refusal is thrown, and the poll retries it until its deadline and then reports it with its status.
  const stopAll = async (): Promise<string[]> => {
    const ids = await live();
    for (const id of ids) {
      const reply = await request.post(`${API_URL}/api/runs/${id}/stop`, {
        headers: headers({ 'Content-Type': 'application/json' }),
        data: {},
      });
      if (!reply.ok() && reply.status() !== 409) {
        throw new Error(`POST /api/runs/${id}/stop answered ${reply.status()}`);
      }
    }
    return ids;
  };
  await expect.poll(stopAll, { timeout: 15_000 }).toEqual([]);
  // The owner of a run writes that it halted before it lets go of the workspace, which an open or a start is refused
  // for (409 `already_running`). Opening the root again changes nothing, so it is the probe of the lock: the poll waits for the 200, and any other
  // answer fails the case with its status.
  const name = await rootName(request);
  await expect
    .poll(
      async () =>
        (
          await request.post(`${API_URL}/api/workflow/open`, {
            headers: headers({ 'Content-Type': 'application/json' }),
            data: { name },
          })
        ).status(),
      { timeout: 15_000 },
    )
    .toBe(200);
}
