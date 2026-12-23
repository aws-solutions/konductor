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

describe('withStages, a change of kind in a file with trailing comments and odd shapes', () => {
  const HEAD = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Do it.
stages:
`;
  const REVIEW = (instruction: string): StageToWrite => ({
    name: 'draft',
    agent: '',
    kind: 'human_review',
    human_review: instruction,
    from: 0,
  });
  const AGENT: StageToWrite = { name: 'draft', agent: 'k-tpm', from: 0 };
  const run = (body: string, view: StageKeys, change: StageToWrite) =>
    withStages(`${HEAD}${body}`, { stages: [view] }, [change]);

  it('keeps a comment after the agent when an agent stage becomes a review', () => {
    const next = textOf(
      run(
        '  - name: draft\n    agent: k-developer  # owner\n',
        DRAFT,
        REVIEW('Read it.'),
      ),
    );
    expect(next).toBe(
      `${HEAD}  - name: draft\n    human_review: Read it.  # owner\n`,
    );
  });

  it('keeps a comment after the instruction of a review that becomes an agent stage', () => {
    const view: StageKeys = { ...APPROVE, name: 'draft' };
    const next = textOf(
      run(
        '  - name: draft\n    human_review: Look at it.  # who\n',
        view,
        AGENT,
      ),
    );
    expect(next).toBe(`${HEAD}  - name: draft\n    agent: k-tpm  # who\n`);
  });

  it('keeps a comment on the header of a block instruction', () => {
    const view: StageKeys = { ...SCOPE, name: 'draft' };
    const next = textOf(
      run(
        '  - name: draft\n    human_input: |  # asked once\n      Which part\n      should it touch?\n',
        view,
        AGENT,
      ),
    );
    expect(next).toBe(
      `${HEAD}  - name: draft\n    agent: k-tpm  # asked once\n`,
    );
  });

  it('drops every line of a block instruction, a line that starts with a hash among them', () => {
    const view: StageKeys = {
      ...APPROVE,
      name: 'draft',
      human_review: 'Look\n# not a comment',
    };
    const next = textOf(
      run(
        '  - name: draft\n    human_review: >-\n      Look\n      # not a comment\n    on_fail: draft\n',
        view,
        AGENT,
      ),
    );
    expect(next).toBe(
      `${HEAD}  - name: draft\n    agent: k-tpm\n    on_fail: draft\n`,
    );
  });

  it('refuses a change that would drop the key on the line of the dash', () => {
    const written = run(
      '  - prompt: Write it.\n    name: draft\n    agent: k-developer\n',
      { ...DRAFT, prompt: 'Write it.' } as StageKeys,
      REVIEW('Read it.'),
    );
    expect(written).toMatchObject({ ok: false });
    expect(written.ok ? '' : written.reason).toContain('draft');
  });

  it('keeps CRLF line ends and a quoted agent key when an agent stage becomes a review', () => {
    const next = textOf(
      run(
        '  - name: draft\r\n    "agent": k-developer\r\n    prompt_file: p.md\r\n    typed_input: yes\r\n    outcome: Done.\r\n',
        DRAFT,
        REVIEW('Read it.'),
      ),
    );
    expect(next).toBe(
      `${HEAD}  - name: draft\r\n    human_review: Read it.\r\n    outcome: Done.\r\n`,
    );
  });

  it('drops every line of a quoted prompt that runs over lines, a line that starts with a hash among them', () => {
    const next = textOf(
      run(
        '  - name: draft\n    agent: k-developer\n    prompt: "a\n      # b"\n    outcome: Done.\n',
        { ...DRAFT, prompt: 'a # b' } as StageKeys,
        REVIEW('Read it.'),
      ),
    );
    expect(next).toBe(
      `${HEAD}  - name: draft\n    human_review: Read it.\n    outcome: Done.\n`,
    );
  });

  it('refuses a change that takes out an anchor', () => {
    const view: StageKeys = { ...APPROVE, name: 'draft' };
    const written = run(
      '  - name: draft\n    human_review: &a Look  # who\n',
      view,
      AGENT,
    );

    expect(written.ok).toBe(false);
    expect(written.ok ? '' : written.reason).toContain('anchor');
  });

  it('takes out a prompt whose text has stars and bangs, which are text and not anchors', () => {
    const next = textOf(
      run(
        '  - name: draft\n    agent: k-developer\n    prompt: |\n      Write a **summary**, *fine*, !soon &co\n',
        {
          ...DRAFT,
          prompt: 'Write a **summary**, *fine*, !soon &co\n',
        } as StageKeys,
        REVIEW('Read it.'),
      ),
    );
    expect(next).toBe(`${HEAD}  - name: draft\n    human_review: Read it.\n`);
  });
});
