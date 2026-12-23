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
    human_input: Which part should it touch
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
  human_input: 'Which part should it touch',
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
    done_when:
      - readme-exists
      - lint
    prompt: Write the greeting.
    outputs:
      note: NOTE.md
`,
        `    human_review: Read the work so far and decide.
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
        '    human_input: Which part should it touch\n    outputs:\n      area: AREA.md\n',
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
        human_review: 'Which part should it touch',
        from: 2,
      }),
    );

    expect(next).toBe(
      TEXT.replace('human_input: Which', 'human_review: Which').replace(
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

describe('withStages, a change of kind reads only the form it understands', () => {
  const HEAD = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Do it.
stages:
`;
  const REVIEW: StageToWrite = {
    name: 'draft',
    agent: '',
    kind: 'human_review',
    human_review: 'Read it.',
    from: 0,
  };
  const AGENT_BACK: StageToWrite = { name: 'draft', agent: 'k-tpm', from: 0 };
  const GATE_VIEW: StageKeys = { ...APPROVE, name: 'draft' };
  const run = (body: string, view: StageKeys, change: StageToWrite) =>
    withStages(`${HEAD}${body}`, { stages: [view] }, [change]);

  const accepted: [string, string, StageKeys, StageToWrite, string][] = [
    [
      'a plain agent with a prompt, done_when and outputs',
      '  - name: draft\n    agent: k-developer\n    prompt: Write it\n    done_when:\n      - lint\n    outputs:\n      note: NOTE.md\n    outcome: Done.\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n    outcome: Done.\n',
    ],
    [
      'a quoted agent and an empty done_when',
      '  - name: draft\n    agent: "k-developer"\n    done_when: []\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n',
    ],
    [
      'a review made an agent stage',
      '  - name: draft\n    human_review: Look at it.\n    outcome: Done.\n',
      GATE_VIEW,
      AGENT_BACK,
      '  - name: draft\n    agent: k-tpm\n    outcome: Done.\n',
    ],
    [
      'a quoted prompt with an escape and a hash, and a quoted output path',
      '  - name: draft\n    agent: k-developer\n    prompt: "Fix issue #12, say \\"hi\\""\n    outputs:\n      note: "a #b.md"\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n',
    ],
    [
      'a prompt written as a block scalar, a line that starts with a hash among its lines',
      '  - name: draft\n    agent: k-developer\n    prompt: |\n      Write it\n      # not a comment\n    outcome: Done.\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n    outcome: Done.\n',
    ],
    [
      'a done_when list on one line, as the Designer adds it',
      '  - name: draft\n    agent: k-developer\n    done_when: [readme-exists, lint]\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n',
    ],
    [
      'outputs as one line of pairs, as the Designer writes them',
      '  - name: draft\n    agent: k-developer\n    outputs: {a: A.md, b: "x #y: z.md"}\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n',
    ],
    [
      'outputs as a map on the line under the key, after the last output was removed and one added',
      '  - name: draft\n    agent: k-developer\n    outputs:\n      {a: A.md}\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n',
    ],
    [
      'outputs whose names are quoted because plain text cannot hold them',
      '  - name: draft\n    agent: k-developer\n    outputs:\n      "no": NO.md\n      note: NOTE.md\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n',
    ],
    [
      'a done_when list of quoted ids',
      '  - name: draft\n    agent: k-developer\n    done_when: ["2fa", "no"]\n',
      DRAFT,
      REVIEW,
      '  - name: draft\n    human_review: Read it.\n',
    ],
    [
      'a review whose instruction is quoted because of a hash',
      '  - name: draft\n    human_review: "Fix issue #3"\n',
      GATE_VIEW,
      AGENT_BACK,
      '  - name: draft\n    agent: k-tpm\n',
    ],
    [
      'a CRLF file',
      '  - name: draft\r\n    agent: k-developer\r\n    outcome: Done.\r\n',
      DRAFT,
      REVIEW,
      '  - name: draft\r\n    human_review: Read it.\r\n    outcome: Done.\r\n',
    ],
  ];
  it.each(accepted)('changes %s', (_name, body, view, change, expected) => {
    expect(textOf(run(body, view, change))).toBe(`${HEAD}${expected}`);
  });

  const refused: [string, string, StageKeys, StageToWrite][] = [
    [
      'a comment inside the stage',
      '  - name: draft\n    agent: k-developer  # owner\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a comment line inside the stage',
      '  - name: draft\n    agent: k-developer\n    # note\n    outcome: Done.\n',
      DRAFT,
      REVIEW,
    ],
    [
      'an anchor',
      '  - name: draft\n    human_review: &a Look\n',
      GATE_VIEW,
      AGENT_BACK,
    ],
    [
      'an anchor inside outputs',
      '  - name: draft\n    agent: k-developer\n    outputs:\n      note: &n NOTE.md\n',
      DRAFT,
      REVIEW,
    ],
    [
      'an alias',
      '  - name: draft\n    agent: k-developer\n    prompt: *p\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a tag',
      '  - name: draft\n    agent: k-developer\n    prompt: !x y\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a flow value over lines',
      '  - name: draft\n    agent: k-developer\n    outputs: {\n      note: NOTE.md,\n    }\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a one-line flow value',
      '  - name: draft\n    agent: k-developer\n    outputs: { note: NOTE.md }\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a block scalar that is not a prompt',
      '  - name: draft\n    agent: k-developer\n    outcome: |\n      Done\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a value over lines',
      '  - name: draft\n    agent: k-developer\n    prompt: "a\n      # b"\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a quoted key',
      '  - name: draft\n    "agent": k-developer\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a key that is not known',
      '  - name: draft\n    agent: k-developer\n    colour: red\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a key to drop on the line of the dash',
      '  - prompt: Write it\n    name: draft\n    agent: k-developer\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a kind key on the line of the dash',
      '  - human_review: Look at it.\n    name: draft\n',
      GATE_VIEW,
      AGENT_BACK,
    ],
    [
      'a comment line less deep than the text of a block prompt',
      '  - name: draft\n    agent: k-developer\n    prompt: |\n      Write\n     # owner\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a gate that also has an agent key',
      '  - name: draft\n    human_review: Look\n    agent: k-developer\n',
      GATE_VIEW,
      AGENT_BACK,
    ],
    [
      'an agent that also has a gate key',
      '  - name: draft\n    agent: k-developer\n    human_input: Look\n',
      DRAFT,
      REVIEW,
    ],
    [
      'an item written as a flow map',
      '  - {name: draft, agent: k-developer}\n',
      DRAFT,
      REVIEW,
    ],
    [
      'a gate swapped for another gate whose instruction is a block scalar',
      '  - name: draft\n    human_review: |\n      Look\n',
      GATE_VIEW,
      {
        name: 'draft',
        agent: '',
        kind: 'human_input',
        human_input: 'Look',
        from: 0,
      },
    ],
    [
      'a stage with no agent key',
      '  - name: draft\n    prompt: Hi.\n',
      DRAFT,
      REVIEW,
    ],
  ];
  it.each(refused)('refuses %s', (_name, body, view, change) => {
    const written = run(body, view, change);
    expect(written.ok).toBe(false);
    expect(written.ok ? '' : written.reason).toContain('YAML tab');
  });

  it('writes a gate that takes the place of a deleted one as a new item, with no outputs of the old one', () => {
    const text = `${HEAD}  - name: draft\n    agent: k-developer\n  - name: input-1\n    human_input: Answer the questions.\n    outputs:\n      answer: input-1.md\n`;
    const written = withStages(
      text,
      {
        stages: [
          DRAFT,
          {
            name: 'input-1',
            agent: '',
            kind: 'human_input',
            human_input: 'Answer the questions.',
          },
        ],
      },
      [
        { ...DRAFT, from: 0 },
        {
          name: 'input-1',
          agent: '',
          kind: 'human_input',
          human_input: 'Answer the questions.',
        },
      ],
    );

    expect(textOf(written)).toBe(
      `${HEAD}  - name: draft\n    agent: k-developer\n  - name: input-1\n    human_input: Answer the questions.\n`,
    );
  });
});
