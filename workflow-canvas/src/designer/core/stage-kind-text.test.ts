// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { StageKeys } from '../../api/types';
import { withStages, type StageToWrite, type Written } from './stage-text';

const TEXT = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Do it.
stages:
  - name: draft
    agent: k-developer
    # How it is checked.
    done_when:
      - readme-exists
      - lint
    prompt: Write the greeting.
    outputs:
      note: NOTE.md
    on_fail: draft
    max_iterations: 4
    on_exhausted: continue
  # The person reads it.
  - name: approve
    human_review: Look at it.
    outcome: The draft is read.
    outputs:
      note: REVIEW.md
  - name: scope
    human_input: |
      Which part
      should it touch?
    outputs:
      area: AREA.md
`;

const DRAFT: StageKeys = { name: 'draft', agent: 'k-developer' };
const APPROVE: StageKeys = {
  name: 'approve',
  agent: '',
  kind: 'human_review',
  human_review: 'Look at it.',
};
const SCOPE: StageKeys = {
  name: 'scope',
  agent: '',
  kind: 'human_input',
  human_input: 'Which part\nshould it touch?\n',
};
const VIEW = { stages: [DRAFT, APPROVE, SCOPE] };

function kept(): StageToWrite[] {
  return VIEW.stages.map((stage, from) => ({ ...stage, from }));
}

function write(at: number, change: StageToWrite): Written {
  return withStages(
    TEXT,
    VIEW,
    kept().map((stage, i) => (i === at ? change : stage)),
  );
}

function textOf(written: Written): string {
  if (!written.ok) throw new Error(`The writer refused: ${written.reason}`);
  return written.text;
}

describe('withStages, a change of the kind of a stage', () => {
  it('makes an agent stage a review: the agent line becomes the key of the kind, and the keys of an agent go', () => {
    const next = textOf(
      write(0, {
        name: 'draft',
        agent: '',
        kind: 'human_review',
        human_review: 'Read the work so far and decide.',
        from: 0,
      }),
    );

    expect(next).toBe(
      TEXT.replace(
        `    agent: k-developer
    # How it is checked.
    done_when:
      - readme-exists
      - lint
    prompt: Write the greeting.
    outputs:
      note: NOTE.md
`,
        `    human_review: Read the work so far and decide.
    # How it is checked.
`,
      ),
    );
  });

  it('makes a review an agent stage with the agent it was given, and drops the whole instruction', () => {
    const next = textOf(
      write(2, { name: 'scope', agent: 'k-developer', from: 2 }),
    );

    expect(next).toBe(
      TEXT.replace(
        '    human_input: |\n      Which part\n      should it touch?\n    outputs:\n      area: AREA.md\n',
        '    agent: k-developer\n',
      ),
    );
  });

  it('swaps the key of a review and an input, and keeps the instruction as the file has it', () => {
    const next = textOf(
      write(2, {
        name: 'scope',
        agent: '',
        kind: 'human_review',
        human_review: 'Which part\nshould it touch?\n',
        from: 2,
      }),
    );

    expect(next).toBe(
      TEXT.replace('human_input: |', 'human_review: |').replace(
        '    outputs:\n      area: AREA.md\n',
        '',
      ),
    );
  });

  it('swaps the key and writes the instruction that was typed after it', () => {
    const next = textOf(
      write(1, {
        name: 'approve',
        agent: '',
        kind: 'human_input',
        human_input: 'Which part should it touch',
        from: 1,
      }),
    );

    expect(next).toBe(
      TEXT.replace(
        '    human_review: Look at it.\n    outcome: The draft is read.\n    outputs:\n      note: REVIEW.md\n',
        '    human_input: Which part should it touch\n    outcome: The draft is read.\n',
      ),
    );
  });

  it('renames the stage and changes its kind in one write', () => {
    const next = textOf(
      write(1, {
        name: 'read',
        agent: 'k-tpm',
        from: 1,
      }),
    );

    expect(next).toBe(
      TEXT.replace(
        '  - name: approve\n    human_review: Look at it.\n    outcome: The draft is read.\n    outputs:\n      note: REVIEW.md\n',
        '  - name: read\n    agent: k-tpm\n    outcome: The draft is read.\n',
      ),
    );
  });

  it('refuses an agent that is written in a form it cannot edit in place', () => {
    const text = TEXT.replace('agent: k-developer', 'agent: &a k-developer');
    const written = withStages(text, VIEW, [
      {
        name: 'draft',
        agent: '',
        kind: 'human_review',
        human_review: 'Decide.',
        from: 0,
      },
      { ...APPROVE, from: 1 },
      { ...SCOPE, from: 2 },
    ]);

    expect(written.ok).toBe(false);
  });

  it('writes a new gate with the key of its kind in place of an agent, as the file lays out its items', () => {
    const next = textOf(
      withStages(TEXT, VIEW, [
        ...kept(),
        {
          name: 'review-1',
          agent: '',
          kind: 'human_review',
          human_review: 'Read the work so far and decide.',
        },
      ]),
    );

    expect(next).toBe(
      `${TEXT}  - name: review-1\n    human_review: Read the work so far and decide.\n`,
    );
  });

  it('writes the instruction of a new gate in quotes when plain text cannot hold it', () => {
    const next = textOf(
      withStages(TEXT, VIEW, [
        ...kept(),
        {
          name: 'input-1',
          agent: '',
          kind: 'human_input',
          human_input: 'Which part: the cli?',
        },
      ]),
    );

    expect(next).toContain(
      '  - name: input-1\n    human_input: "Which part: the cli?"\n',
    );
  });
});
