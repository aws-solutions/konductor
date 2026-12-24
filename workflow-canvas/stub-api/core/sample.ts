// SPDX-License-Identifier: Apache-2.0
import type { StageReason } from './model.ts';

/** How the stub answers `POST /api/run` for a workflow. */
export interface Behavior {
  /** The workflow needs trust and has none. */
  untrusted?: boolean;
  /**
   * With `untrusted`: a person at the terminal of `flow view` has a question
   * open about the workflow (`pending`), or answered no to it (`declined`).
   * Or the person is away and every question that is asked ends unanswered:
   * it times out (`unanswered`), or Ctrl+C, a stop or the end of input ends it
   * (`cancelled`). Then the stub keeps the pause and the cap of `flow view`.
   */
  trustQuestion?: 'pending' | 'declined' | 'unanswered' | 'cancelled';
  /** A run of the workspace is active, and another program started it. */
  busy?: boolean;
  /** The harness of the run is not installed or not signed in. */
  harnessUnavailable?: boolean;
  /**
   * The run stops at the stage in this place of the list, or at the last
   * stage if the list is shorter, and that stage is blocked for this reason.
   * It may not name a loop tail, where the real server repeats a reason that
   * repeats, so the stub refuses it there; `loopFails` fails a tail.
   */
  blocks?: { stage: number; reason: StageReason };
  /**
   * A declared output that the run leaves unwritten, so that stage is
   * blocked with `OUTPUT_MISSING`. It is ignored unless the stage declares
   * the output. A run writes every declared output otherwise. It may not
   * name a loop tail, for the reason `blocks` may not.
   */
  unwrittenOutput?: { stage: string; output: string };
  /**
   * The stage in this place of the list ends its first `times` passes with
   * `RESULT_FAILURE`. A tail of a loop repeats until it passes or runs out of
   * passes, and any other stage is blocked on its first pass.
   */
  loopFails?: { stage: number; times: number };
}

export interface Fixture {
  text: string;
  behavior: Behavior;
}

// The same workflow under each name, so that every fixture shows the keys of
// the first release. The `prompt_file` is a path only: the stub reads no
// files. Every fixture has a stage `outcome`, which the Designer shows in
// screenshots. `hello` leaves the prompt keys out. The other fixtures show a
// `prompt` and a `prompt_file`, which the stage writer keeps when it changes a
// stage.
const workflow = (
  name: string,
  { extraStages = '', prompts = true } = {},
): string => `format: konductor/1
name: ${name}
version: 0.1.0
intent:
  outcome: Add a greeting to the README
  accept:
    - id: readme-exists
      file: README.md
params:
  goal:
    description: What the workflow should accomplish.
    default: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
    outcome: Add the greeting to README.md
${prompts ? '    prompt: Write the greeting to README.md.\n' : ''}  - name: review
    agent: k-quality-assurance
    outcome: Check that the greeting is clear and correct
${prompts ? '    prompt_file: review.md\n' : ''}${extraStages}`;

const WRAP_UP = `  - name: wrap-up
    agent: k-developer
`;

/**
 * The workflows the stub can serve as its root. `hello` runs and passes. The
 * others show what a client must handle: a workflow that needs trust, a run
 * that ends with a blocked stage, and a run that another program started.
 */
export const FIXTURES: Readonly<Record<string, Fixture>> = {
  hello: { text: workflow('hello', { prompts: false }), behavior: {} },
  untrusted: { text: workflow('untrusted'), behavior: { untrusted: true } },
  pending: {
    text: workflow('pending'),
    behavior: { untrusted: true, trustQuestion: 'pending' },
  },
  declined: {
    text: workflow('declined'),
    behavior: { untrusted: true, trustQuestion: 'declined' },
  },
  blocked: {
    text: workflow('blocked', { extraStages: WRAP_UP }),
    behavior: { blocks: { stage: 1, reason: 'RESULT_MISSING' } },
  },
  busy: { text: workflow('busy'), behavior: { busy: true } },
};

/**
 * A workflow with a gate, for a stub that reads slice 5 (`STUB_BUILD=5`): a run
 * writes a draft, waits for a person to review it, and then wraps up. A stub
 * at the slice of a release does not read the gate key, so it has no such file.
 */
export const GATED_WORKFLOW = `format: konductor/1
name: gated
version: 0.1.0
intent:
  outcome: Write a greeting and have a person read it
params:
  goal:
    description: What the workflow should accomplish.
    default: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
    outcome: Add the greeting to README.md
  - name: approve
    human_review: Read the greeting and decide.
    outcome: The greeting is read
    outputs: { note: REVIEW-NOTES.md }
  - name: wrap-up
    agent: k-developer
`;

/** The workflow the stub serves unless it is told another, and so the root. */
export const SAMPLE_ROOT = 'hello';

/** The project folder the stub's session names, as a real server shows it. */
export const SAMPLE_PROJECT_ROOT = '~/projects/demo';

/**
 * The files of the user folder at the start, by name. It names no prompt
 * file: a real server reads one from the user folder, which has none.
 */
export const SAMPLE_USER_FILES: Readonly<Record<string, string>> = {
  'weekly-notes': workflow('weekly-notes', { prompts: false }),
};

/** The files at the start: one per fixture, by name. */
export const SAMPLE_FILES: Readonly<Record<string, string>> =
  Object.fromEntries(
    Object.entries(FIXTURES).map(([name, fixture]) => [name, fixture.text]),
  );
