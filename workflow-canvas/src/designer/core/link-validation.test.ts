// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { draftOf, renameStage } from './draft';
import {
  declaredOutputLinkError,
  linkSourceNameError,
  pathValueError,
} from './link-validation';

it.each([
  ['invalid', 'Bad_Name', 'Fix the source stage name'],
  ['reserved', 'run', 'reserved stage name'],
])('rejects an %s source stage name', (_, name, message) => {
  const draft = draftOf([{ name, agent: 'k-architect' }]);
  expect(linkSourceNameError(draft, 's1')).toContain(message);
});

it('rejects a duplicate source stage name', () => {
  const draft = draftOf([
    { name: 'same', agent: 'k-architect' },
    { name: 'same', agent: 'k-developer' },
  ]);
  expect(linkSourceNameError(draft, 's1')).toContain('unique');
});

it('rejects a source stage name that waiting references still hold', () => {
  const draft = renameStage(
    draftOf([
      { name: 'plan', agent: 'k-architect', outputs: { design: 'd.md' } },
      { name: 'build', agent: 'k-developer' },
    ]),
    's1',
    'Plan',
  );
  const taken = renameStage(draft, 's2', 'plan');

  expect(linkSourceNameError(taken, 's2')).toContain('wait under this name');
});

it.each(['../DESIGN.md', '/tmp/x', 'a\\b', 'a//b', 'C:x'])(
  'rejects invalid output path %s',
  (path) => {
    expect(pathValueError(path)).toBeDefined();
    const draft = draftOf([
      {
        name: 'plan',
        agent: 'k-architect',
        outputs: { design: path },
      },
    ]);
    expect(declaredOutputLinkError(draft, 's1', 'design')).toBeDefined();
  },
);
