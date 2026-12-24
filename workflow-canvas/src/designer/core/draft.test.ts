// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { StageKeys } from '../../api/types';
import {
  addOutput,
  addParam,
  addStage,
  canAddStage,
  canRemoveStage,
  DEFAULT_AGENT,
  draftOf,
  insertStage,
  MAX_STAGES,
  neighbourOf,
  removeParam,
  removeStage,
  renameStage,
  sameStages,
  setAgent,
  setInstruction,
  setNotePath,
  setOutcome,
  setOutput,
  setParam,
  setPrompt,
  stagesOf,
} from './draft';

const TWO = [
  { name: 'draft', agent: 'k-developer' },
  { name: 'review', agent: 'k-quality-assurance' },
];

describe('draftOf and stagesOf', () => {
  it('gives each stage an id of its own and gives the stages back in order', () => {
    const draft = draftOf(TWO);

    expect(draft.stages.map((stage) => stage.id)).toEqual(['s1', 's2']);
    expect(stagesOf(draft)).toEqual(TWO);
  });
});

describe('parameter rows', () => {
  it('synthesizes one protected goal row when the view omits params', () => {
    const [goal] = draftOf(TWO).params;

    expect(goal).toMatchObject({
      id: 'p-goal',
      isGoal: true,
      name: 'goal',
    });
  });

  it('protects only the stable goal row, not another row typed as goal', () => {
    let draft = addParam(draftOf(TWO));
    const added = draft.params.at(-1)!;
    draft = setParam(draft, added.id, { name: 'goal' });

    expect(draft.params.at(-1)?.name).toBe('goal');
    expect(removeParam(draft, added.id).params).toHaveLength(1);
    expect(setParam(draft, 'p-goal', { name: 'other' }).params[0]?.name).toBe(
      'goal',
    );
    expect(removeParam(draft, 'p-goal')).toBe(draft);
  });

  it('adds the first free contract-valid param_N name', () => {
    let draft = draftOf(TWO, [], { param_1: {}, param_3: {} });
    draft = addParam(draft);

    expect(draft.params.at(-1)?.name).toBe('param_2');
  });
});

describe('addStage', () => {
  it('adds a stage at the end with the first free name and the default agent', () => {
    const draft = addStage(draftOf(TWO));

    expect(stagesOf(draft).at(-1)).toEqual({
      name: 'agent-1',
      agent: DEFAULT_AGENT,
    });
    expect(draft.stages).toHaveLength(3);
  });

  it('skips a name that a stage already has', () => {
    const taken = draftOf([
      { name: 'agent-1', agent: 'k-developer' },
      { name: 'agent-3', agent: 'k-developer' },
    ]);

    expect(stagesOf(addStage(taken)).at(-1)?.name).toBe('agent-2');
  });

  it('gives a new stage an id that no earlier stage had, even after a delete', () => {
    let draft = draftOf(TWO);
    draft = removeStage(draft, 's2');
    draft = addStage(draft);

    expect(draft.stages.map((stage) => stage.id)).toEqual(['s1', 's3']);
  });

  it('adds nothing past the most stages the API allows', () => {
    const full = draftOf(
      Array.from({ length: MAX_STAGES }, (_, index) => ({
        name: `stage-${index}`,
        agent: 'k-developer',
      })),
    );

    expect(canAddStage(full)).toBe(false);
    expect(addStage(full)).toBe(full);
    expect(canAddStage(draftOf(TWO))).toBe(true);
  });
});

describe('insertStage', () => {
  it('inserts the chosen agent at a bounded index with the next free name', () => {
    const inserted = insertStage(draftOf(TWO), 1, 'k-architect');

    expect(stagesOf(inserted)).toEqual([
      TWO[0],
      { name: 'agent-1', agent: 'k-architect' },
      TWO[1],
    ]);
    expect(inserted.stages[1]?.id).toBe('s3');
    expect(stagesOf(insertStage(draftOf(TWO), 99, 'k-tpm')).at(-1)).toEqual({
      name: 'agent-1',
      agent: 'k-tpm',
    });
  });
});

describe('renameStage and setAgent', () => {
  it('change only the stage with the id', () => {
    const draft = draftOf(TWO);

    expect(stagesOf(renameStage(draft, 's2', 'qa'))).toEqual([
      TWO[0],
      { name: 'qa', agent: 'k-quality-assurance' },
    ]);
    expect(stagesOf(setAgent(draft, 's1', 'k-architect'))).toEqual([
      { name: 'draft', agent: 'k-architect' },
      TWO[1],
    ]);
  });

  it('keep the id of a stage that was renamed', () => {
    const draft = renameStage(draftOf(TWO), 's1', 'first');

    expect(draft.stages[0]?.id).toBe('s1');
  });

  it('take the name as typed, even one the API would refuse', () => {
    const draft = renameStage(draftOf(TWO), 's1', 'Not A Name');

    expect(draft.stages[0]?.name).toBe('Not A Name');
  });
});

describe('renameStage and the references to its outputs', () => {
  const READS: StageKeys[] = [
    { name: 'find', agent: 'k-developer', outputs: { diff: 'd.patch' } },
    { name: 'sort', agent: 'k-developer', outputs: { list: 'l.md' } },
    { name: 'report', agent: 'k-developer' },
    { name: 'paths', agent: 'k-developer' },
  ];
  const prompts = [
    'Write {find.diff}.',
    'Read {find.diff} and {find.other}, then write {sort.list}.',
    'Read {find.diff}, \\{find.diff} and {sort.list}.',
    'Path C:\\\\{find.diff} and \\\\\\{find.diff}',
  ];
  const promptsOf = (draft: ReturnType<typeof draftOf>) =>
    draft.stages.map((stage) => stage.prompt);

  it('moves each declared output reference to the new name, in every inline prompt', () => {
    const draft = renameStage(draftOf(READS, prompts), 's1', 'discover');

    expect(promptsOf(draft)).toEqual([
      'Write {discover.diff}.',
      'Read {discover.diff} and {find.other}, then write {sort.list}.',
      'Read {discover.diff}, \\{find.diff} and {sort.list}.',
      'Path C:\\\\{discover.diff} and \\\\\\{find.diff}',
    ]);
  });

  it('keeps each reference on its stage when two stages swap names through a spare one', () => {
    const SAME: StageKeys[] = [
      { name: 'find', agent: 'k-developer', outputs: { diff: 'd.patch' } },
      { name: 'sort', agent: 'k-developer', outputs: { diff: 'e.patch' } },
      { name: 'report', agent: 'k-developer' },
    ];
    let draft = draftOf(SAME, ['', '', 'Read {find.diff} and {sort.diff}.']);
    for (const [id, name] of [
      ['s1', 'Find'],
      ['s2', 'find'],
      ['s1', 'sort'],
    ] as const) {
      draft = renameStage(draft, id, name);
    }

    expect(draft.stages[2]?.prompt).toBe('Read {sort.diff} and {find.diff}.');
  });

  it('moves no reference into a name whose stage waits behind another one', () => {
    const CHAIN: StageKeys[] = [
      { name: 'a', agent: 'k-developer', outputs: { out: 'a.md' } },
      { name: 'b', agent: 'k-developer', outputs: { out: 'b.md' } },
      { name: 'c', agent: 'k-developer', outputs: { out: 'c.md' } },
      { name: 'report', agent: 'k-developer' },
    ];
    let draft = draftOf(CHAIN, ['', '', '', '{a.out} {b.out} {c.out}']);
    for (const [id, name] of [
      ['s1', 'Q'],
      ['s2', 'a'],
      ['s3', 'b'],
    ] as const) {
      draft = renameStage(draft, id, name);
    }

    expect(draft.stages[3]?.prompt).toBe('{a.out} {b.out} {c.out}');
    expect(renameStage(draft, 's1', 'w').stages[3]?.prompt).toBe(
      '{w.out} {a.out} {b.out}',
    );
  });

  it('moves no reference into a name another stage holds its references under', () => {
    const SAME: StageKeys[] = [
      { name: 'find', agent: 'k-developer', outputs: { diff: 'd.patch' } },
      { name: 'sort', agent: 'k-developer', outputs: { diff: 'e.patch' } },
      { name: 'report', agent: 'k-developer' },
    ];
    const prompts = ['', '', 'Read {find.diff} and {sort.diff}.'];
    const parked = renameStage(draftOf(SAME, prompts), 's1', 'Find');
    const draft = renameStage(parked, 's2', 'find');

    expect(draft.stages[2]?.prompt).toBe('Read {find.diff} and {sort.diff}.');
  });

  it('moves no reference for a name a reference cannot name, nor one another stage has', () => {
    for (const name of ['', 'Not A Name', 'run', 'sort']) {
      const draft = renameStage(draftOf(READS, prompts), 's1', name);

      expect(draft.stages[0]?.name).toBe(name);
      expect(promptsOf(draft)).toEqual(prompts);
    }
  });

  it('gives a new stage no name that waiting references still hold', () => {
    const HELD: StageKeys[] = [
      { name: 'agent-1', agent: 'k-developer', outputs: { out: 'a.md' } },
      { name: 'report', agent: 'k-developer' },
    ];
    let draft = renameStage(
      draftOf(HELD, ['', 'Read {agent-1.out}.']),
      's1',
      'Bad',
    );
    draft = addStage(draft);
    const added = draft.stages.at(-1)!;
    draft = addOutput(draft, added.id);
    draft = setOutput(draft, added.id, `${added.id}-o1`, {
      name: 'out',
      path: 'z.md',
    });
    draft = renameStage(draft, added.id, 'z');

    expect(added.name).toBe('agent-2');
    expect(draft.stages[1]?.prompt).toBe('Read {agent-1.out}.');
    expect(renameStage(draft, 's1', 'w').stages[1]?.prompt).toBe(
      'Read {w.out}.',
    );
  });

  it('moves the references kept under the old name at the next good rename', () => {
    const held = renameStage(draftOf(READS, prompts), 's1', 'sort');
    const draft = renameStage(held, 's1', 'discover');

    expect(promptsOf(draft)[2]).toBe(
      'Read {discover.diff}, \\{find.diff} and {sort.list}.',
    );
    expect(draft.stages[0]?.refName).toBeUndefined();
  });
});

describe('setOutcome', () => {
  it('gives the draft the outcome, and the same draft back for the same one', () => {
    const draft = draftOf(TWO, [], {}, [], 'Say hi');

    expect(setOutcome(draft, 'Say hello').outcome).toBe('Say hello');
    expect(setOutcome(draft, 'Say hi')).toBe(draft);
  });
});

describe('removeStage', () => {
  it('removes the stage with the id', () => {
    expect(stagesOf(removeStage(draftOf(TWO), 's1'))).toEqual([TWO[1]]);
  });

  it('moves the references of a stage that waited for the name of the deleted one', () => {
    const ABC: StageKeys[] = [
      { name: 'a', agent: 'k-developer', outputs: { out: 'a.md' } },
      { name: 'b', agent: 'k-developer' },
      { name: 'c', agent: 'k-developer' },
    ];
    const waiting = renameStage(
      draftOf(ABC, ['', '', 'Read {a.out}.']),
      's1',
      'b',
    );
    const draft = removeStage(waiting, 's2');

    expect(waiting.stages[2]?.prompt).toBe('Read {a.out}.');
    expect(draft.stages[1]?.prompt).toBe('Read {b.out}.');
    expect(draft.stages[0]?.refName).toBeUndefined();
  });

  it('keeps two stages waiting when a delete frees the one name both want', () => {
    const FOUR: StageKeys[] = [
      { name: 'a', agent: 'k-developer', outputs: { out: 'a.md' } },
      { name: 'b', agent: 'k-developer', outputs: { out: 'b.md' } },
      { name: 'x', agent: 'k-developer' },
      { name: 'c', agent: 'k-developer' },
    ];
    let draft = draftOf(FOUR, ['', '', '', 'Read {a.out} and {b.out}.']);
    draft = renameStage(draft, 's1', 'x');
    draft = renameStage(draft, 's2', 'x');
    draft = removeStage(draft, 's3');

    expect(draft.stages[2]?.prompt).toBe('Read {a.out} and {b.out}.');
    expect(draft.stages[0]?.refName).toBe('a');
    expect(draft.stages[1]?.refName).toBe('b');
  });

  it('keeps the last stage', () => {
    const one = draftOf([TWO[0]!]);

    expect(canRemoveStage(one)).toBe(false);
    expect(removeStage(one, 's1')).toBe(one);
    expect(canRemoveStage(draftOf(TWO))).toBe(true);
  });
});

describe('neighbourOf', () => {
  const three = draftOf([...TWO, { name: 'ship', agent: 'k-developer' }]);

  it('is the stage before, or the next one for the first stage', () => {
    expect(neighbourOf(three, 's3')).toBe('s2');
    expect(neighbourOf(three, 's2')).toBe('s1');
    expect(neighbourOf(three, 's1')).toBe('s2');
  });

  it('is nothing for an id the draft does not have', () => {
    expect(neighbourOf(three, 'nope')).toBeUndefined();
  });
});

describe('sameStages', () => {
  it('compares names and agents in order', () => {
    expect(sameStages(TWO, [...TWO])).toBe(true);
    expect(sameStages(TWO, [...TWO].reverse())).toBe(false);
    expect(sameStages(TWO, TWO.slice(0, 1))).toBe(false);
    expect(
      sameStages(TWO, [TWO[0]!, { ...TWO[1]!, agent: 'k-architect' }]),
    ).toBe(false);
  });
});

describe('the prompt of a stage', () => {
  it('starts as the prompts of the saved stages, with none for a stage that has no text', () => {
    const draft = draftOf(TWO, ['Write it.']);

    expect(draft.stages.map((stage) => stage.prompt)).toEqual([
      'Write it.',
      '',
    ]);
  });

  it('is empty for a stage that is added', () => {
    expect(addStage(draftOf(TWO)).stages.at(-1)?.prompt).toBe('');
  });

  it('is set as typed on one stage and leaves the rest of the draft alone', () => {
    const draft = draftOf(TWO, ['a', 'b']);

    const next = setPrompt(draft, 's2', ' c\nd ');

    expect(next.stages.map((stage) => stage.prompt)).toEqual(['a', ' c\nd ']);
    expect(stagesOf(next)).toEqual(TWO);
    expect(next.nextId).toBe(draft.nextId);
  });

  it('is not part of what makes two lists of stages the same', () => {
    expect(sameStages(stagesOf(draftOf(TWO, ['a'])), TWO)).toBe(true);
  });
});

describe('a gate in a draft', () => {
  const stages = [
    { name: 'draft', agent: 'k-developer' },
    {
      name: 'approve',
      agent: '',
      kind: 'human_review' as const,
      human_review: 'Look at it.',
      outputs: { note: 'NOTE.md' },
    },
  ];

  it('holds the kind and the instruction of a gate and only of a gate', () => {
    const draft = draftOf(stages);

    expect(draft.stages[0]).not.toHaveProperty('kind');
    expect(draft.stages[1]).toMatchObject({
      kind: 'human_review',
      instruction: 'Look at it.',
    });
    expect(draft.stages[1]).not.toHaveProperty('human_review');
  });

  it('gives back the keys of a gate to the writer', () => {
    expect(stagesOf(draftOf(stages))).toEqual([
      { name: 'draft', agent: 'k-developer' },
      {
        name: 'approve',
        agent: '',
        kind: 'human_review',
        human_review: 'Look at it.',
      },
    ]);
  });

  it('changes the instruction, and sameStages sees the change', () => {
    const draft = draftOf(stages);
    const changed = setInstruction(draft, 's2', 'Read it.');

    expect(changed.stages[1]?.instruction).toBe('Read it.');
    expect(sameStages(stagesOf(draft), stagesOf(changed))).toBe(false);
    expect(sameStages(stagesOf(draft), stagesOf(draft))).toBe(true);
  });

  it('gives a review a note path: it is the first output, written as note, and the empty text takes it out', () => {
    const bare = draftOf([
      { name: 'approve', agent: '', kind: 'human_review', human_review: 'x' },
    ]);
    const set = setNotePath(bare, 's1', 'docs/NOTE.md');
    expect(set.stages[0]?.outputs).toEqual([
      { id: 's1-o1', name: 'note', path: 'docs/NOTE.md' },
    ]);
    const moved = setNotePath(set, 's1', 'NOTE.md');
    expect(moved.stages[0]?.outputs?.[0]).toMatchObject({
      name: 'note',
      path: 'NOTE.md',
    });
    expect(setNotePath(moved, 's1', '').stages[0]?.outputs).toEqual([]);
    expect(setNotePath(bare, 's1', '')).toBe(bare);
  });

  it('empties only the note path of a review that lists a second output, which the check refuses', () => {
    const two = draftOf([
      {
        name: 'approve',
        agent: '',
        kind: 'human_review',
        human_review: 'x',
        outputs: { note: 'NOTE.md', extra: 'EXTRA.md' },
      },
    ]);
    expect(
      setNotePath(two, 's1', '').stages[0]?.outputs?.map(({ name }) => name),
    ).toEqual(['extra']);
  });

  it('reads a gate with no instruction key as the empty instruction, as it writes it', () => {
    const draft = draftOf([
      { name: 'approve', agent: '', kind: 'human_review' },
    ]);
    expect(draft.stages[0]?.instruction).toBe('');
    expect(
      sameStages(stagesOf(draft), stagesOf(draftOf(stagesOf(draft)))),
    ).toBe(true);
  });

  it('writes a path typed again under the name the file had before the path was emptied', () => {
    const named = draftOf([
      {
        name: 'approve',
        agent: '',
        kind: 'human_review',
        human_review: 'x',
        outputs: { remarks: 'R.md' },
      },
    ]);
    const emptied = setNotePath(named, 's1', '');

    expect(emptied.stages[0]?.outputs).toEqual([]);
    expect(
      setNotePath(emptied, 's1', 'S.md').stages[0]?.outputs?.[0],
    ).toMatchObject({ name: 'remarks', path: 'S.md' });
  });

  it('keeps the name the file gave the note output', () => {
    const named = draftOf([
      {
        name: 'approve',
        agent: '',
        kind: 'human_review',
        human_review: 'x',
        outputs: { remarks: 'R.md' },
      },
    ]);

    expect(
      setNotePath(named, 's1', 'S.md').stages[0]?.outputs?.[0],
    ).toMatchObject({ name: 'remarks', path: 'S.md' });
  });
});
