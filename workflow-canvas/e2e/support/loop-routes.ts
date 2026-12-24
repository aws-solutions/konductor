// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { blocked, passed, running, type RunEventBody } from './run-routes';

// The sample has two stages, `draft` and `review`, and `review` is the last
// one in its text. These add a loop from `review` back to `draft`, and a
// `wrap-up` stage after it, to the text and to the view alike, so the editor
// can place each stage of the text. With `gate`, `review` is a Human review in
// the text and in the view, and its agent is the empty text.
export async function serveLoop(
  page: Page,
  continues = false,
  gate = false,
  // False leaves the review with no loop: a rejection of it ends the run.
  loops = true,
): Promise<void> {
  await page.route('**/api/workflow', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const reply = await route.fetch();
    const body = (await reply.json()) as {
      text: string;
      view: { stages: Record<string, unknown>[] };
    };
    const [draft, review] = body.view.stages;
    const range = review!['range'] as { line: number; end_line: number };
    const exhausted = continues ? '    on_exhausted: continue\n' : '';
    const loopKeys = loops
      ? `    on_fail: draft\n    max_iterations: 2\n${exhausted}`
      : '';
    const tail = range.end_line + (loops ? (continues ? 3 : 2) : 0);
    const gateText = '  - name: review\n    human_review: Read the draft.\n';
    const hello = '  - name: review\n    agent: k-quality-assurance\n';
    if (gate && !body.text.includes(hello)) {
      throw new Error('The sample does not have its review stage as expected.');
    }
    const text = gate ? body.text.replace(hello, gateText) : body.text;
    const wrapUp =
      '  - name: wrap-up\n    agent: k-developer\n    outcome: Say what is left\n';
    await route.fulfill({
      json: {
        ...body,
        text: `${text}${loopKeys}${wrapUp}`,
        view: {
          ...body.view,
          stages: [
            draft,
            {
              // A gate has no agent: the review is a Human review.
              ...(gate
                ? {
                    ...review,
                    agent: '',
                    kind: 'human_review',
                    human_review: 'Read the draft.',
                  }
                : review),
              ...(loops
                ? {
                    on_fail: 'draft',
                    max_iterations: 2,
                    ...(continues ? { on_exhausted: 'continue' } : {}),
                  }
                : {}),
              range: { line: range.line, end_line: tail },
            },
            {
              name: 'wrap-up',
              kind: 'agent',
              agent: 'k-developer',
              outcome: 'Say what is left',
              range: { line: tail + 1, end_line: tail + 3 },
            },
          ],
        },
      },
    });
  });
}

export const pass = (event: RunEventBody, iteration: number): RunEventBody => ({
  ...event,
  iteration,
});

const repeat = (seq: number): RunEventBody => ({
  seq,
  type: 'loop_repeat',
  entry: 'draft',
  tail: 'review',
  iteration: 2,
  reason: 'CHECK_FAILED',
});

// The review fails its first pass, and the loop sends the run back to `draft`.
export const FIRST_PASS: readonly RunEventBody[] = [
  pass(running(1, 'draft'), 1),
  pass(passed(2, 'draft'), 1),
  pass(running(3, 'review'), 1),
  pass(blocked(4, 'review', 'CHECK_FAILED'), 1),
  repeat(5),
  pass(running(6, 'draft'), 2),
  pass(passed(7, 'draft'), 2),
  pass(running(8, 'review'), 2),
];

// Answers each pass of the kept output with its own final message.
export async function answerEachPass(page: Page): Promise<void> {
  await page.route('**/api/runs/*/stages/*/output*', (route) => {
    const pass = new URL(route.request().url()).searchParams.get('iteration');
    const text = `Final message of pass ${pass ?? 'newest'}.`;
    const size = text.length + 30;
    return route.fulfill({
      json: {
        size,
        next_offset: size,
        records: [{ kind: 'final', text }],
        finished: true,
      },
    });
  });
}
