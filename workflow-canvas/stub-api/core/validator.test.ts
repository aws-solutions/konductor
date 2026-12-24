// SPDX-License-Identifier: Apache-2.0
/** Checks the rules of the workflow check, one problem per case. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAMPLE_FILES } from './sample.ts';
import { suggestKey } from './suggest.ts';
import { checkWorkflowText } from './validator.ts';

// The fixture with a prompt and a prompt_file, under the name the tests use.
const VALID = (SAMPLE_FILES['busy'] ?? '').replace('name: busy', 'name: hello');
const FORMAT = 'format: konductor/1\n';
const NAME = 'name: hello\n';
const VERSION = 'version: 0.1.0\n';
const INTENT = 'intent:\n  outcome: Say hello\n';
// Five lines, so the stages start on line 6.
const HEAD = FORMAT + NAME + VERSION + INTENT;
const STAGES = 'stages:\n  - name: write\n    agent: k-developer\n';

type Where = [code: string, path: string, line: number, column: number];
type Span = [...Where, endLine: number, endColumn: number];

function codesOf(text: string): Where[] {
  return checkWorkflowText(text, 'hello').diagnostics.map((d) => [
    d.code,
    d.path,
    d.line,
    d.column,
  ]);
}

function spansOf(text: string): Span[] {
  return checkWorkflowText(text, 'hello').diagnostics.map((d) => [
    d.code,
    d.path,
    d.line,
    d.column,
    d.end_line,
    d.end_column,
  ]);
}

// A stage with the given extra lines, each indented to sit inside it.
function stageWith(...lines: string[]): string {
  return `${HEAD}stages:\n  - name: write\n    agent: k-developer\n${lines
    .map((line) => `    ${line}\n`)
    .join('')}`;
}

describe('the kind and the lines of a stage', () => {
  const rangesOf = (text: string) =>
    checkWorkflowText(text, 'hello').view?.stages.map((stage) => [
      stage.kind,
      stage.range.line,
      stage.range.end_line,
    ]);

  it('runs from the first key to the end of the last value', () => {
    expect(rangesOf(stageWith('prompt: Say it.'))).toEqual([['agent', 7, 9]]);
  });

  it('leaves out a comment and blank lines after the stage', () => {
    const text = `${HEAD}stages:\n  - name: a\n    agent: k-developer\n\n  # next\n\n  - name: b\n    agent: k-developer\n\n`;
    expect(rangesOf(text)).toEqual([
      ['agent', 7, 8],
      ['agent', 12, 13],
    ]);
  });

  it('covers every line of a block scalar prompt', () => {
    const text = stageWith('prompt: |', '  one', '  two');
    expect(rangesOf(text)).toEqual([['agent', 7, 11]]);
  });

  it('keeps the blank lines of a |+ block scalar, before the next stage', () => {
    const text = `${HEAD}stages:\n  - name: a\n    agent: k-developer\n    prompt: |+\n      one\n\n\n  - name: b\n    agent: k-developer\n`;
    expect(rangesOf(text)).toEqual([
      ['agent', 7, 12],
      ['agent', 13, 14],
    ]);
  });

  it.each(['|-', '|'])(
    'ends a %s block scalar at its last line of text',
    (indicator) => {
      const text = `${HEAD}stages:\n  - name: a\n    agent: k-developer\n    prompt: ${indicator}\n      one\n\n  - name: b\n    agent: k-developer\n`;
      expect(rangesOf(text)).toEqual([
        ['agent', 7, 10],
        ['agent', 12, 13],
      ]);
    },
  );

  it('keeps a comment after a plain last value on its line', () => {
    const text = `${HEAD}stages:\n  - name: a\n    agent: k-developer # tail\n\n  - name: b\n    agent: k-developer\n`;
    expect(rangesOf(text)).toEqual([
      ['agent', 7, 8],
      ['agent', 10, 11],
    ]);
  });

  it('counts CRLF line ends and a last line with no line end', () => {
    const text =
      `${HEAD}stages:\n  - name: a\n    agent: k-developer`.replaceAll(
        '\n',
        '\r\n',
      );
    expect(rangesOf(text)).toEqual([['agent', 7, 8]]);
  });

  it('is one line for a stage written on one line', () => {
    const text = `${HEAD}stages:\n  - { name: a, agent: k-developer }\n`;
    expect(rangesOf(text)).toEqual([['agent', 7, 7]]);
  });
});

describe('a valid workflow', () => {
  it('has no diagnostics and a view with the keys of the file', () => {
    expect(checkWorkflowText(VALID, 'hello')).toEqual({
      errors: 0,
      warnings: 0,
      infos: 0,
      diagnostics: [],
      summary: { valid: true, counts: { stages: 2 } },
      view: {
        format: 'konductor/1',
        version: '0.1.0',
        name: 'hello',
        intent: {
          outcome: 'Add a greeting to the README',
          accept: [{ id: 'readme-exists', file: 'README.md' }],
        },
        params: {
          goal: {
            description: 'What the workflow should accomplish.',
            default: 'Add a greeting to the README',
          },
        },
        stages: [
          {
            name: 'draft',
            kind: 'agent',
            agent: 'k-developer',
            outcome: 'Add the greeting to README.md',
            prompt: 'Write the greeting to README.md.',
            range: { line: 14, end_line: 17 },
          },
          {
            name: 'review',
            kind: 'agent',
            agent: 'k-quality-assurance',
            outcome: 'Check that the greeting is clear and correct',
            prompt_file: 'review.md',
            range: { line: 18, end_line: 21 },
          },
        ],
      },
    });
  });

  it('may leave out name, params and accept', () => {
    const text = FORMAT + VERSION + INTENT + STAGES;
    expect(checkWorkflowText(text, 'hello').view).toEqual({
      format: 'konductor/1',
      version: '0.1.0',
      name: 'hello',
      intent: { outcome: 'Say hello' },
      stages: [
        {
          name: 'write',
          kind: 'agent',
          agent: 'k-developer',
          range: { line: 6, end_line: 7 },
        },
      ],
    });
  });

  it('keeps an empty accept list and an empty params mapping', () => {
    const text = `${FORMAT}${VERSION}intent:\n  outcome: x\n  accept: []\nparams: {}\n${STAGES}`;
    const { view } = checkWorkflowText(text, 'hello');
    expect(view?.intent).toEqual({ outcome: 'x', accept: [] });
    expect(view?.params).toEqual({});
  });

  it('reads a byte order mark and CRLF line ends', () => {
    expect(
      codesOf(`\uFEFF${(HEAD + STAGES).replaceAll('\n', '\r\n')}`),
    ).toEqual([]);
  });

  it('treats on, yes and no as plain strings', () => {
    const text = `${HEAD}stages:\n  - name: yes\n    agent: no\n`;
    expect(codesOf(text)).toEqual([]);
  });

  it('accepts a brace in a prompt that is not a reference', () => {
    const text = stageWith(
      'prompt: Return {severity, file, line} and the number {1.5}.',
    );
    expect(codesOf(text)).toEqual([]);
  });

  it('accepts an optional stage outcome and carries it in the view', () => {
    const check = checkWorkflowText(
      stageWith('outcome: A reviewed greeting', 'prompt: Write it.'),
      'hello',
    );

    expect(check.diagnostics).toEqual([]);
    expect(check.view?.stages[0]?.outcome).toBe('A reviewed greeting');
  });

  it.each([
    ['an empty value', "''", 'INVALID_VALUE'],
    ['more than 300 characters', `'${'x'.repeat(301)}'`, 'INVALID_VALUE'],
    ['two lines', '|-\n      first\n      second', 'INVALID_VALUE'],
    ['a non-string', '123', 'WRONG_TYPE'],
  ])('refuses stage outcome with %s', (_, value, code) => {
    expect(codesOf(stageWith(`outcome: ${value}`))).toEqual([
      [code, 'stages.write.outcome', 9, 14],
    ]);
  });

  it('accepts a 300-character stage outcome', () => {
    expect(codesOf(stageWith(`outcome: ${'x'.repeat(300)}`))).toEqual([]);
  });

  it('accepts a prompt_file without reading it', () => {
    expect(codesOf(stageWith('prompt_file: no-such-file.md'))).toEqual([]);
  });

  it('accepts the hello-plan example of the workflow engine', () => {
    const example = new URL(
      '../../../workflow-engine/examples/hello-plan.yml',
      import.meta.url,
    );
    const check = checkWorkflowText(
      readFileSync(example, 'utf8'),
      'hello-plan',
    );
    expect(check.diagnostics).toEqual([]);
    expect(check.view?.stages.map((stage) => stage.name)).toEqual([
      'plan',
      'implement',
    ]);
  });
});

describe('the whole text', () => {
  it.each([
    ['empty', ''],
    ['blank lines', '\n\n  \n'],
    ['only a comment', '# nothing here\n'],
  ])('is not a mapping when %s, at line 1 column 1', (_, text) => {
    expect(spansOf(text)).toEqual([['NOT_A_MAPPING', '', 1, 1, 1, 1]]);
  });

  it('is not a mapping when it is a scalar or a list', () => {
    expect(spansOf('hello\n')).toEqual([['NOT_A_MAPPING', '', 1, 1, 1, 6]]);
    expect(codesOf('- a\n- b\n')).toEqual([['NOT_A_MAPPING', '', 1, 1]]);
  });

  it('reports a syntax error where the parser found it, with no width', () => {
    const [found, ...rest] = spansOf('name: hello\nintent: [oops\n');
    expect(rest).toEqual([]);
    expect(found?.slice(0, 2)).toEqual(['YAML_SYNTAX', '']);
    expect(found?.[4]).toBe(found?.[2]);
    expect(found?.[5]).toBe(found?.[3]);
  });

  it.each([
    ['an anchor', `${HEAD}x: &a 1\n${STAGES}`, 'x', 6],
    ['a * reference', `${HEAD}x: *a\n${STAGES}`, 'x', 6],
    [
      'a tag',
      `${FORMAT}${NAME}${VERSION}intent: !!str x\n${STAGES}`,
      'intent',
      4,
    ],
    ['a merge key', `${HEAD}<<: {a: 1}\n${STAGES}`, '', 6],
    ['a key that is a list', `${HEAD}? [a]\n: b\n${STAGES}`, '', 6],
  ])('does not allow %s', (_, text, path, line) => {
    const [found, ...rest] = codesOf(text);
    expect(rest).toEqual([]);
    expect(found?.slice(0, 3)).toEqual(['YAML_UNSUPPORTED', path, line]);
  });

  // The text of a value nested `levels` deep inside the root and `params`:
  // the root is level 1 and `params` is level 2, so the value has levels - 2
  // mappings or lists around its innermost scalar.
  const nested = (levels: number, open: string, close: string) =>
    `${HEAD}params:\n  x: ${open.repeat(levels - 2)}1${close.repeat(levels - 2)}\n${STAGES}`;
  const asList = (levels: number) => nested(levels, '[', ']');
  const asMapping = (levels: number) => nested(levels, '{a: ', '}');

  it.each([
    ['lists', asList],
    ['mappings', asMapping],
  ])('allows %s nested 32 levels deep', (_, textOf) => {
    const codes = codesOf(textOf(32)).map(([code]) => code);
    expect(codes).not.toContain('YAML_UNSUPPORTED');
  });

  it.each([
    ['lists', asList],
    ['mappings', asMapping],
  ])('does not allow %s nested 33 levels deep', (_, textOf) => {
    const found = checkWorkflowText(textOf(33), 'hello');
    expect(found.view).toBeNull();
    expect(found.diagnostics.map((d) => [d.code, d.severity, d.line])).toEqual([
      ['YAML_UNSUPPORTED', 'error', 7],
    ]);
    expect(found.diagnostics[0]?.message).toMatch(/32 levels/);
  });

  it('reports the 33rd level at its own position, with the path to it', () => {
    const [found] = checkWorkflowText(asList(33), 'hello').diagnostics;
    // `  x: ` is 5 characters, and the 33rd level is the 31st bracket.
    expect([found?.path, found?.column, found?.end_line]).toEqual([
      'params.x[0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0][0]',
      36,
      7,
    ]);
  });

  it('reports text nested too deep for the parser as unsupported, not as a syntax error', () => {
    const deep = '['.repeat(100_000) + ']'.repeat(100_000);
    const text = `${HEAD}params:\n  x: ${deep}\n${STAGES}`;
    expect(codesOf(text).map(([code]) => code)).toEqual(['YAML_UNSUPPORTED']);
  });

  it('reports one diagnostic for each branch that is too deep, and stops there', () => {
    const deep = '['.repeat(31) + ']'.repeat(31);
    const text = `${HEAD}params:\n  x: ${deep}\n  y: ${deep}\n${STAGES}`;
    const found = checkWorkflowText(text, 'hello').diagnostics;
    expect(found.map((d) => [d.code, d.line])).toEqual([
      ['YAML_UNSUPPORTED', 7],
      ['YAML_UNSUPPORTED', 8],
    ]);
  });

  it('reports a second document at its --- line, to the end of its content', () => {
    expect(spansOf(`${HEAD + STAGES}---\na: 1\n`)).toEqual([
      ['YAML_UNSUPPORTED', '', 9, 1, 11, 1],
    ]);
  });

  it('reports a second document after an empty first one on line 2', () => {
    expect(spansOf('---\n---\nintent: x\n')).toEqual([
      ['YAML_UNSUPPORTED', '', 2, 1, 4, 1],
    ]);
  });
});

describe('keys', () => {
  it('reports an unknown key, with a suggestion only when one is near', () => {
    const near = checkWorkflowText(
      `${FORMAT}${NAME}${VERSION}intnt: x\n${STAGES}`,
      'hello',
    );
    expect(near.diagnostics.map((d) => [d.code, d.suggestion])).toEqual([
      ['MISSING_KEY', undefined],
      ['UNKNOWN_KEY', 'intent'],
    ]);
    const far = checkWorkflowText(`${HEAD}owner: me\n${STAGES}`, 'hello');
    expect(far.diagnostics[0]).toMatchObject({ code: 'UNKNOWN_KEY' });
    expect(far.diagnostics[0]).not.toHaveProperty('suggestion');
  });

  it('names a key of a skipped slice in a build past it', () => {
    const text = `${HEAD}${STAGES}    run: [make]\n`;
    const found = checkWorkflowText(text, 'hello', '4').diagnostics;
    expect(found.map((d) => d.code)).toContain('NOT_SUPPORTED_BY_THIS_BUILD');
    expect(found.map((d) => d.code)).not.toContain('UNKNOWN_KEY');
  });

  it('suggests only a key that this version reads', () => {
    const text = `${HEAD}${STAGES}    paralle: x\n    prompt_fil: x.md\n`;
    const found = checkWorkflowText(text, 'hello').diagnostics;
    expect(found.map((d) => [d.code, d.suggestion])).toEqual([
      ['UNKNOWN_KEY', undefined],
      ['UNKNOWN_KEY', 'prompt_file'],
    ]);
  });

  it('breaks a tie between suggestions with the first candidate', () => {
    expect(suggestKey('xame', ['name', 'came'])).toBe('name');
    expect(suggestKey('xame', ['came', 'name'])).toBe('came');
    expect(suggestKey('abcdef', ['name'])).toBeUndefined();
  });

  it('suggests a stage key', () => {
    const text = `${HEAD}stages:\n  - nme: write\n    agent: k-developer\n`;
    const [unknown] = checkWorkflowText(text, 'hello').diagnostics;
    expect(unknown).toMatchObject({
      code: 'UNKNOWN_KEY',
      path: 'stages[0].nme',
      suggestion: 'name',
    });
  });

  it('reports the later of two equal keys as DUPLICATE_KEY', () => {
    const text = `${HEAD}intent: Another\n${STAGES}`;
    expect(spansOf(text)).toEqual([['DUPLICATE_KEY', 'intent', 6, 1, 6, 7]]);
  });

  it('reports a key of a later slice once as unsupported and then as duplicates', () => {
    const text = stageWith('parallel: true', 'parallel: true');
    expect(codesOf(text)).toEqual([
      ['NOT_SUPPORTED_BY_THIS_BUILD', 'stages.write.parallel', 9, 5],
      ['DUPLICATE_KEY', 'stages.write.parallel', 10, 5],
    ]);
  });

  it('reports an unknown key once as unknown and then as duplicates', () => {
    const text = `${HEAD}owner: me\nowner: you\nowner: it\n${STAGES}`;
    expect(codesOf(text)).toEqual([
      ['UNKNOWN_KEY', 'owner', 6, 1],
      ['DUPLICATE_KEY', 'owner', 7, 1],
      ['DUPLICATE_KEY', 'owner', 8, 1],
    ]);
  });

  it('compares keys by their text, before they are read as numbers', () => {
    const text = `${HEAD}1: a\n'1': b\n1.0: c\n0x1: d\ntrue: e\nTrue: f\n${STAGES}`;
    expect(codesOf(text)).toEqual([
      ['UNKNOWN_KEY', '1', 6, 1],
      ['DUPLICATE_KEY', '1', 7, 1],
      ['UNKNOWN_KEY', '1.0', 8, 1],
      ['UNKNOWN_KEY', '0x1', 9, 1],
      ['UNKNOWN_KEY', 'true', 10, 1],
      ['UNKNOWN_KEY', 'True', 11, 1],
    ]);
  });

  it('reports a missing key at the mapping that lacks it', () => {
    expect(spansOf('name: hello\n')).toEqual([
      ['MISSING_KEY', '', 1, 1, 2, 1],
      ['MISSING_KEY', '', 1, 1, 2, 1],
      ['MISSING_KEY', '', 1, 1, 2, 1],
      ['MISSING_KEY', '', 1, 1, 2, 1],
    ]);
    expect(codesOf(`${FORMAT}${NAME}${VERSION}intent: {}\n${STAGES}`)).toEqual([
      ['MISSING_KEY', 'intent', 4, 9],
    ]);
  });

  it('suggests format: konductor/1 for a missing format, and nothing for the others', () => {
    const { diagnostics } = checkWorkflowText('name: hello\n', 'hello');
    expect(diagnostics.map((d) => [d.message, d.suggestion])).toEqual([
      ['The mapping needs the key `format`.', 'format: konductor/1'],
      ['The mapping needs the key `version`.', undefined],
      ['The mapping needs the key `intent`.', undefined],
      ['The mapping needs the key `stages`.', undefined],
    ]);
  });

  it('addresses a stage by its name, or by its place if it has none', () => {
    const noName = `${HEAD}stages:\n  - agent: k-developer\n`;
    expect(codesOf(noName)).toEqual([['MISSING_KEY', 'stages[0]', 7, 5]]);
    const noAgent = `${HEAD}stages:\n  - name: write\n`;
    expect(codesOf(noAgent)).toEqual([
      ['STAGE_KIND_MISSING', 'stages.write', 7, 5],
    ]);
  });
});

describe('format', () => {
  it('is UNSUPPORTED_FORMAT for a string other than konductor/1', () => {
    const text = `format: konductor/2\n${NAME}${VERSION}${INTENT}${STAGES}`;
    expect(spansOf(text)).toEqual([
      ['UNSUPPORTED_FORMAT', 'format', 1, 9, 1, 20],
    ]);
  });

  it('is WRONG_TYPE for a value that is not a string', () => {
    const text = `format: 1\n${NAME}${VERSION}${INTENT}${STAGES}`;
    expect(codesOf(text)).toEqual([['WRONG_TYPE', 'format', 1, 9]]);
  });
});

describe('version', () => {
  it.each(['0.1.0', '1.0.0', '10.20.30', '0.0.0'])('accepts %s', (version) => {
    const text = `${FORMAT}${NAME}version: ${version}\n${INTENT}${STAGES}`;
    expect(codesOf(text)).toEqual([]);
  });

  it.each([
    ["'1.1'"],
    ["'1'"],
    ["'1.0.0.0'"],
    ["'01.0.0'"],
    ["'1.0.0-rc.1'"],
    ["'v1.0.0'"],
    ["''"],
  ])('is INVALID_VALUE for %s, with the suggestion 0.1.0', (version) => {
    const text = `${FORMAT}${NAME}version: ${version}\n${INTENT}${STAGES}`;
    const { diagnostics } = checkWorkflowText(text, 'hello');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: 'INVALID_VALUE',
      path: 'version',
      line: 3,
      suggestion: '0.1.0',
    });
  });

  it('is INVALID_VALUE at the string and WRONG_TYPE at a number, for 1.1', () => {
    const quoted = `${FORMAT}${NAME}version: '1.1'\n${INTENT}${STAGES}`;
    expect(spansOf(quoted)).toEqual([
      ['INVALID_VALUE', 'version', 3, 10, 3, 15],
    ]);
    const bare = `${FORMAT}${NAME}version: 1.1\n${INTENT}${STAGES}`;
    expect(codesOf(bare)).toEqual([['WRONG_TYPE', 'version', 3, 10]]);
  });
});

describe('keys of a later slice', () => {
  // Each key with the slice that adds it, as the specification lists them,
  // and the line and column where the check finds the key in the text.
  const TOP = (key: string) => `${HEAD}${key}: x\n${STAGES}`;
  const LATER: [
    path: string,
    slice: string,
    text: string,
    line: number,
    column: number,
  ][] = [
    ['fallback_sop', '11b', TOP('fallback_sop'), 6, 1],
    ['runner_options', '12', TOP('runner_options'), 6, 1],
    ['targets', '14', TOP('targets'), 6, 1],
    [
      'intent.writes',
      '3b',
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  writes: []\n${STAGES}`,
      6,
      3,
    ],
    ['stages[].on_fail', '4', stageWith('on_fail: x'), 9, 5],
    ['stages[].max_iterations', '4', stageWith('max_iterations: 2'), 9, 5],
    ['stages[].on_exhausted', '4', stageWith('on_exhausted: x'), 9, 5],
    ['stages[].parallel', '6', stageWith('parallel: []'), 9, 5],
    ['stages[].renamed_from', '8', stageWith('renamed_from: a'), 9, 5],
    ['stages[].required', '8', stageWith('required: true'), 9, 5],
    ['stages[].effort', '13', stageWith('effort: low'), 9, 5],
    ['stages[].model', '13', stageWith('model: fast'), 9, 5],
  ];

  it.each(LATER)(
    'names the slice of %s, which is slice %s',
    (_, slice, text, line, column) => {
      const { diagnostics, view } = checkWorkflowText(text, 'hello');
      const found = diagnostics.filter(
        (d) => d.code === 'NOT_SUPPORTED_BY_THIS_BUILD',
      );
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ severity: 'error', line, column });
      expect(found[0]?.message).toContain(`Slice ${slice} adds it.`);
      expect(diagnostics.map((d) => d.code)).not.toContain('UNKNOWN_KEY');
      expect(view).toBeNull();
    },
  );

  it.each([
    ['run', '3b'],
    ['human_review', '5'],
    ['human_input', '5'],
    ['uses', '7'],
  ])('names the slice of the stage kind %s, and is a kind', (kind, slice) => {
    const text = `${HEAD}stages:\n  - name: write\n    ${kind}: x\n`;
    const { diagnostics } = checkWorkflowText(text, 'hello');
    expect(diagnostics.map((d) => d.code)).toEqual([
      'NOT_SUPPORTED_BY_THIS_BUILD',
    ]);
    expect(diagnostics[0]?.message).toContain(`Slice ${slice} adds it.`);
  });

  it('names the slice at the key, with the key path', () => {
    expect(spansOf(stageWith('parallel: []'))).toEqual([
      ['NOT_SUPPORTED_BY_THIS_BUILD', 'stages.write.parallel', 9, 5, 9, 13],
    ]);
  });

  it('names slice 13 for the string form of intent, at the value', () => {
    const text = `${FORMAT}${NAME}${VERSION}intent: Say hello\n${STAGES}`;
    const [found, ...rest] = checkWorkflowText(text, 'hello').diagnostics;
    expect(rest).toEqual([]);
    expect(found).toMatchObject({
      code: 'NOT_SUPPORTED_BY_THIS_BUILD',
      path: 'intent',
      line: 4,
      column: 9,
      end_column: 18,
    });
    expect(found?.message).toContain('Slice 13 adds it.');
  });

  it('names slice 13 for a param type other than string, at the value', () => {
    const text = `${HEAD}params:\n  count:\n    type: integer\n${STAGES}`;
    const [found, ...rest] = checkWorkflowText(text, 'hello').diagnostics;
    expect(rest).toEqual([]);
    expect(found).toMatchObject({
      code: 'NOT_SUPPORTED_BY_THIS_BUILD',
      path: 'params.count.type',
      line: 8,
    });
    expect(found?.message).toContain('Slice 13 adds it.');
  });

  it('does not echo the name of a param it refuses', () => {
    const text = `${HEAD}params:\n  AKIAIOSFODNN7EXAMPLE: x\n${STAGES}`;
    const [found] = checkWorkflowText(text, 'hello').diagnostics;
    expect(found?.code).toBe('INVALID_NAME');
    expect(found?.message).not.toContain('AKIA');
  });

  it('is still an unknown key when no slice plans it', () => {
    const [found] = checkWorkflowText(
      stageWith('concurrency: 4'),
      'hello',
    ).diagnostics;
    expect(found).toMatchObject({ code: 'UNKNOWN_KEY' });
  });
});

describe('planned forms of released keys', () => {
  it('reports params as a list of names with WRONG_TYPE', () => {
    expect(codesOf(`${HEAD}params: [goal]\n${STAGES}`)).toEqual([
      ['WRONG_TYPE', 'params', 6, 9],
    ]);
  });

  it('reports a description of the workflow as an unknown key', () => {
    const [found] = checkWorkflowText(
      `${HEAD}description: A greeting\n${STAGES}`,
      'hello',
    ).diagnostics;
    expect(found).toMatchObject({ code: 'UNKNOWN_KEY', path: 'description' });
  });

  it('reports a key of a param other than description and default as unknown', () => {
    const text = `${HEAD}params:\n  goal:\n    type: string\n${STAGES}`;
    expect(codesOf(text)).toEqual([['UNKNOWN_KEY', 'params.goal.type', 8, 5]]);
  });

  it('reports a mapping output and a run string with the codes they are', () => {
    const outputs = stageWith('outputs:', '  design: {path: D.md}');
    expect(codesOf(outputs)).toEqual([
      ['WRONG_TYPE', 'stages.write.outputs.design', 10, 15],
    ]);
    const run = `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: a\n      run: make test\n${STAGES}`;
    expect(codesOf(run)).toEqual([
      ['WRONG_TYPE', 'intent.accept[0].run', 8, 12],
    ]);
  });
});

describe('the kind of a stage', () => {
  it('is STAGE_KIND_MISSING when no key names it, at the stage', () => {
    const text = `${HEAD}stages:\n  - name: write\n    prompt: x\n`;
    expect(spansOf(text)).toEqual([
      ['STAGE_KIND_MISSING', 'stages.write', 7, 5, 9, 1],
    ]);
  });

  it('is STAGE_KIND_AMBIGUOUS when two keys name it, at the stage', () => {
    const text = stageWith('uses: other');
    expect(spansOf(text)).toEqual([
      ['STAGE_KIND_AMBIGUOUS', 'stages.write', 7, 5, 10, 1],
      ['NOT_SUPPORTED_BY_THIS_BUILD', 'stages.write.uses', 9, 5, 9, 9],
    ]);
  });

  it('counts a repeated kind key once', () => {
    const text = `${HEAD}stages:\n  - name: write\n    agent: a\n    agent: b\n`;
    expect(codesOf(text)).toEqual([
      ['DUPLICATE_KEY', 'stages.write.agent', 9, 5],
    ]);
  });
});

describe('values', () => {
  it.each([
    [FORMAT + NAME + 'version: 1.1\n' + INTENT + STAGES, 'version', 3],
    ['format: 5\n' + NAME + VERSION + INTENT + STAGES, 'format', 1],
    [FORMAT + 'name: 123\n' + VERSION + INTENT + STAGES, 'name', 2],
    [FORMAT + 'name: true\n' + VERSION + INTENT + STAGES, 'name', 2],
    [FORMAT + NAME + VERSION + 'intent: [a]\n' + STAGES, 'intent', 4],
    [FORMAT + NAME + VERSION + 'intent: 5\n' + STAGES, 'intent', 4],
    [`${HEAD}stages: write\n`, 'stages', 6],
    [
      `${HEAD}stages:\n  - name: write\n    agent: 5\n`,
      'stages.write.agent',
      8,
    ],
    [
      `${HEAD}stages:\n  - name:\n    agent: k-developer\n`,
      'stages[0].name',
      7,
    ],
    [stageWith('prompt: 5'), 'stages.write.prompt', 9],
    [stageWith('prompt_file: [a]'), 'stages.write.prompt_file', 9],
    [`${HEAD}params:\n  goal: x\n${STAGES}`, 'params.goal', 7],
    [
      `${HEAD}params:\n  goal:\n    default: 5\n${STAGES}`,
      'params.goal.default',
      8,
    ],
    [
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept: a\n${STAGES}`,
      'intent.accept',
      6,
    ],
    [
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - a\n${STAGES}`,
      'intent.accept[0]',
      7,
    ],
    [
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: 5\n${STAGES}`,
      'intent.outcome',
      5,
    ],
  ])('is WRONG_TYPE for a value of another kind (%#)', (text, path, line) => {
    const found = codesOf(text).find((d) => d[0] === 'WRONG_TYPE');
    expect(found?.slice(1, 3)).toEqual([path, line]);
  });

  it('is NOT_A_MAPPING for a stage that is not a mapping', () => {
    expect(codesOf(`${HEAD}stages:\n  - write\n`)).toEqual([
      ['NOT_A_MAPPING', 'stages[0]', 7, 5],
    ]);
  });

  it('is INVALID_NAME for a string that is not a name', () => {
    const text = `${HEAD}stages:\n  - name: Write\n    agent: k_developer\n`;
    expect(codesOf(text)).toEqual([
      ['INVALID_NAME', 'stages[0].name', 7, 11],
      ['INVALID_NAME', 'stages[0].agent', 8, 12],
    ]);
  });

  it('is INVALID_NAME for a check id that is not a name', () => {
    const text = `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: Plan Exists\n      file: PLAN.md\n${STAGES}`;
    expect(codesOf(text)).toEqual([
      ['INVALID_NAME', 'intent.accept[0].id', 7, 11],
    ]);
  });

  it('is RESERVED_NAME for start, end, run and halt', () => {
    const text = `${HEAD}stages:\n  - name: end\n    agent: k-developer\n`;
    expect(codesOf(text)).toEqual([['RESERVED_NAME', 'stages[0].name', 7, 11]]);
  });

  it('is DUPLICATE_STAGE for the later of two equal stage names', () => {
    const text = `${STAGES}  - name: write\n    agent: k-developer\n`;
    expect(spansOf(HEAD + text)).toEqual([
      ['DUPLICATE_STAGE', 'stages[1].name', 9, 11, 9, 16],
    ]);
  });

  it('is NAME_MISMATCH when name is not the name of the file', () => {
    expect(
      codesOf(`${FORMAT}name: other\n${VERSION}${INTENT}${STAGES}`),
    ).toEqual([['NAME_MISMATCH', 'name', 2, 7]]);
  });

  it.each([
    [
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: ''\n${STAGES}`,
      'intent.outcome',
    ],
    [
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: |\n    one\n    two\n${STAGES}`,
      'intent.outcome',
    ],
    [
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: ${'x'.repeat(301)}\n${STAGES}`,
      'intent.outcome',
    ],
    [`${HEAD}stages: []\n`, 'stages'],
    [
      HEAD +
        'stages:\n' +
        Array.from(
          { length: 41 },
          (_, i) => `  - name: s${i}\n    agent: a\n`,
        ).join(''),
      'stages',
    ],
    [stageWith('prompt: ""'), 'stages.write.prompt'],
    [stageWith(`prompt: ${'x'.repeat(32_769)}`), 'stages.write.prompt'],
    [stageWith('prompt: x', 'prompt_file: x.md'), 'stages.write.prompt_file'],
    [
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: a\n      file: PLAN.md\n    - id: a\n      file: B.md\n${STAGES}`,
      'intent.accept[1].id',
    ],
    [
      `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: a\n${STAGES}`,
      'intent.accept[0]',
    ],
  ])('is INVALID_VALUE for a value out of range (%#)', (text, path) => {
    expect(codesOf(text).map((d) => d.slice(0, 2))).toEqual([
      ['INVALID_VALUE', path],
    ]);
  });

  it('is INVALID_VALUE for a check with both file and run', () => {
    const text = `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: a\n      file: A.md\n      run: [make]\n${STAGES}`;
    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'intent.accept[0]', 7, 7],
    ]);
  });

  it('accepts an intent of 300 characters, counting code points', () => {
    const text = `${FORMAT}${NAME}${VERSION}intent:\n  outcome: "${'😀'.repeat(300)}"\n${STAGES}`;
    expect(codesOf(text)).toEqual([]);
  });

  it('accepts a prompt of 32768 characters, counting code points', () => {
    expect(codesOf(stageWith(`prompt: "${'😀'.repeat(32_768)}"`))).toEqual([]);
  });
});

describe('a path', () => {
  const inCheck = (file: string) =>
    `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: a\n      file: ${file}\n${STAGES}`;

  // A YAML double-quoted scalar that writes every character outside printable
  // ASCII as an escape, so a control character reaches the check as itself.
  const quoted = (text: string) =>
    `"${[...text]
      .map((char) => {
        const code = char.codePointAt(0) as number;
        if (char === '\\' || char === '"') return `\\${char}`;
        if (code >= 0x20 && code < 0x7f) return char;
        return `\\u${code.toString(16).padStart(4, '0')}`;
      })
      .join('')}"`;

  // The same vectors are used by the engine's tests, so the specification, the
  // contract, this stub and the engine accept and refuse the same paths.
  const ACCEPTED = [
    'README.md',
    'docs/design.md',
    '.hidden/x',
    'a..b',
    '...',
    'a b',
    'ab:c',
    'a/b:c',
    'a/b/c.md',
    'a\u2028b',
    'a\u2029b',
  ];
  const REFUSED = [
    '',
    '/abs',
    '/',
    '..',
    '../x',
    'a/../b',
    'a/..',
    '.',
    './README.md',
    'a/./b',
    'a/.',
    'docs/',
    'a//b.md',
    'a\\b.md',
    'C:/x.md',
    'c:x',
    'a:b.md',
    'a\nb.md',
    'a\tb.md',
    'a\u0000b',
    'a\u007fb',
    'a\u0085b',
  ];

  it.each(ACCEPTED)('accepts %j in a check', (file) => {
    expect(codesOf(inCheck(quoted(file)))).toEqual([]);
  });

  it.each(REFUSED)('is INVALID_VALUE for %j in a check', (file) => {
    expect(codesOf(inCheck(quoted(file)))).toEqual([
      ['INVALID_VALUE', 'intent.accept[0].file', 8, 13],
    ]);
  });

  it.each(ACCEPTED)('accepts %j in a prompt_file', (file) => {
    expect(codesOf(stageWith(`prompt_file: ${quoted(file)}`))).toEqual([]);
  });

  it.each(REFUSED)('is INVALID_VALUE for %j in a prompt_file', (file) => {
    expect(codesOf(stageWith(`prompt_file: ${quoted(file)}`))).toEqual([
      ['INVALID_VALUE', 'stages.write.prompt_file', 9, 18],
    ]);
  });

  it('names the rule in the message', () => {
    const found = checkWorkflowText(inCheck("'./a'"), 'hello').diagnostics[0];
    expect(found?.message).toContain('no empty, `.` or `..` segment');
    expect(found?.message).toContain('no drive letter');
    expect(found?.message).toContain('no control character');
  });
});

describe('params', () => {
  it('takes a description and a default for the goal', () => {
    const text = `${HEAD}params:\n  goal:\n    description: d\n    default: g\n${STAGES}`;
    expect(checkWorkflowText(text, 'hello').view?.params).toEqual({
      goal: { description: 'd', default: 'g' },
    });
  });

  it('takes a goal with nothing in it', () => {
    const text = `${HEAD}params:\n  goal: {}\n${STAGES}`;
    expect(checkWorkflowText(text, 'hello').view?.params).toEqual({ goal: {} });
  });
});

describe('positions', () => {
  it('count code points, not UTF-16 units', () => {
    const text = `${FORMAT}name: "😀😀"\n${VERSION}${INTENT}${STAGES}`;
    expect(spansOf(text)).toEqual([['INVALID_NAME', 'name', 2, 7, 2, 11]]);
  });

  it('count a tab as one column', () => {
    const text = `${FORMAT}name:\tHello\n${VERSION}${INTENT}${STAGES}`;
    expect(codesOf(text)).toEqual([['INVALID_NAME', 'name', 2, 7]]);
  });

  it('end a line at a lone CR or at CRLF as well as at LF', () => {
    const lone = `${HEAD.replaceAll('\n', '\r')}owner: 1\r${STAGES.replaceAll('\n', '\r')}`;
    expect(codesOf(lone)).toEqual([['UNKNOWN_KEY', 'owner', 6, 1]]);
    const crlf = `${HEAD.replaceAll('\n', '\r\n')}owner: 1\r\n${STAGES}`;
    expect(codesOf(crlf)).toEqual([['UNKNOWN_KEY', 'owner', 6, 1]]);
  });
});

describe('a key in a message', () => {
  function unknownKeyMessage(key: string): string | undefined {
    const text = `${HEAD}${key}: 1\n${STAGES}`;
    return checkWorkflowText(text, 'hello').diagnostics.find(
      (d) => d.code === 'UNKNOWN_KEY',
    )?.message;
  }

  it('is named when it is a short plain word', () => {
    expect(unknownKeyMessage('owner')).toBe('Unknown key `owner`.');
    expect(unknownKeyMessage('max_retries')).toBe('Unknown key `max_retries`.');
    expect(unknownKeyMessage('key2')).toBe('Unknown key `key2`.');
  });

  it.each([
    ['an access key id', 'AKIAIOSFODNN7EXAMPLE'],
    ['a 32-digit hex key', '0123456789abcdef0123456789abcdef'],
    ['a token with a prefix', `ghp_${'a'.repeat(36)}`],
    ['a word of 12 characters with a digit', 'abcdefgh1234'],
    ['a long word', 'a'.repeat(25)],
  ])('is not shown for %s', (_, key) => {
    const message = unknownKeyMessage(key);
    expect(message).toBe('Unknown key (not shown).');
  });
});

describe('the data a stage declares', () => {
  const PARAM =
    'params:\n  topic:\n    type: string\n    description: A topic.\n    default: hats\n    required: true\n';

  it('reads a param other than the goal, with all four of its keys', () => {
    const text = `${HEAD}${PARAM}${STAGES}`;
    const { diagnostics, view } = checkWorkflowText(text, 'hello');
    expect(diagnostics).toEqual([]);
    expect(view?.params).toEqual({
      topic: {
        type: 'string',
        description: 'A topic.',
        default: 'hats',
        required: true,
      },
    });
  });

  it('keeps the goal beside another param, in the order of the file', () => {
    const goal = 'params:\n  goal:\n    default: g\n  topic:\n    default: t\n';
    const view = checkWorkflowText(`${HEAD}${goal}${STAGES}`, 'hello').view;
    expect(Object.keys(view?.params ?? {})).toEqual(['goal', 'topic']);
  });

  it('reads the outputs of a stage as paths, by name', () => {
    const text = stageWith('outputs:', '  design: docs/DESIGN.md');
    const { diagnostics, view } = checkWorkflowText(text, 'hello');
    expect(diagnostics).toEqual([]);
    expect(view?.stages[0]?.outputs).toEqual({ design: 'docs/DESIGN.md' });
  });

  it('refuses an output name that does not start with a letter', () => {
    expect(codesOf(stageWith('outputs:', '  1design: D.md'))).toEqual([
      ['INVALID_NAME', 'stages.write.outputs.1design', 10, 7],
    ]);
  });

  it('refuses a param name that is not a param name', () => {
    const text = `${HEAD}params:\n  Topic:\n    default: t\n${STAGES}`;
    expect(codesOf(text)).toEqual([['INVALID_NAME', 'params.Topic', 7, 3]]);
  });

  it('takes a param name with an underscore, which an output name refuses', () => {
    const text = `${HEAD}params:\n  diff_input:\n    required: true\n${STAGES}`;
    expect(codesOf(text)).toEqual([]);
    expect(codesOf(stageWith('outputs:', '  diff_input: D.md'))).toEqual([
      ['INVALID_NAME', 'stages.write.outputs.diff_input', 10, 7],
    ]);
  });

  it('refuses a required that is not a boolean', () => {
    const text = `${HEAD}params:\n  topic:\n    required: yes please\n${STAGES}`;
    expect(codesOf(text)).toEqual([
      ['WRONG_TYPE', 'params.topic.required', 8, 15],
    ]);
  });

  it('refuses an output path that breaks the path rules', () => {
    expect(codesOf(stageWith('outputs:', '  design: ../D.md'))).toEqual([
      ['INVALID_VALUE', 'stages.write.outputs.design', 10, 15],
    ]);
  });
});

describe('references in a prompt', () => {
  it('takes a param of the run, and the goal whether it is declared or not', () => {
    const declared = `${HEAD}params:\n  topic:\n    default: t\nstages:\n  - name: write\n    agent: k-developer\n    prompt: Write {run.topic} for {run.goal}.\n`;
    expect(codesOf(declared)).toEqual([]);
  });

  it('takes an output of the same stage and of an earlier one', () => {
    const text = `${HEAD}stages:\n  - name: plan\n    agent: k-architect\n    prompt: Write to {plan.design}.\n    outputs:\n      design: DESIGN.md\n  - name: build\n    agent: k-developer\n    prompt: Read {plan.design}.\n`;
    expect(codesOf(text)).toEqual([]);
  });

  it('refuses an output the named stage does not declare', () => {
    const text = stageWith('prompt: Read {write.design}.', 'outputs: {}');
    const [found] = checkWorkflowText(text, 'hello').diagnostics;
    expect(found).toMatchObject({
      code: 'INVALID_VALUE',
      path: 'stages.write.prompt',
      line: 9,
      column: 18,
      end_column: 32,
    });
    expect(found?.message).toContain('does not declare');
  });

  it('refuses an output of a stage that runs later', () => {
    const text = `${HEAD}stages:\n  - name: plan\n    agent: k-architect\n    prompt: Read {build.out}.\n  - name: build\n    agent: k-developer\n    outputs:\n      out: O.md\n`;
    const [found, ...rest] = checkWorkflowText(text, 'hello').diagnostics;
    expect(rest).toEqual([]);
    expect(found).toMatchObject({
      code: 'INVALID_VALUE',
      path: 'stages.plan.prompt',
      line: 9,
      column: 18,
    });
    expect(found?.message).toContain('runs later');
  });

  it('tells a param the file does not declare from a scope that is no stage', () => {
    const text = stageWith('prompt: Read {run.nope} and {other.x}.');
    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'stages.write.prompt', 9, 18],
      ['INVALID_VALUE', 'stages.write.prompt', 9, 33],
    ]);
  });

  it('leaves a number and a JSON shape as plain text', () => {
    const text = stageWith('prompt: Report {1.5} as {severity, file, line}.');
    expect(codesOf(text)).toEqual([]);
  });

  it('points at each of two references to the same missing output', () => {
    const text = stageWith('prompt: "{write.a} then {write.a}"', 'outputs: {}');
    expect(
      checkWorkflowText(text, 'hello').diagnostics.map((d) => d.column),
    ).toEqual([14, 29]);
  });

  it('does not echo a name that may be a secret', () => {
    const text = stageWith('prompt: Read {run.wjalrxutnfemi1k7}.');
    const [found] = checkWorkflowText(text, 'hello').diagnostics;
    expect(found?.code).toBe('INVALID_VALUE');
    expect(found?.message).not.toContain('wjalrxutnfemi1k7');
    expect(found?.message).toContain('(not shown)');
  });
});

describe('a name that only the prototype has', () => {
  it('is not a declared param, so a reference to it is refused', () => {
    const text = `${HEAD}params: {}\nstages:\n  - name: write\n    agent: k-developer\n    prompt: Read {run.constructor}.\n`;
    const [found, ...rest] = checkWorkflowText(text, 'hello').diagnostics;
    expect(rest).toEqual([]);
    expect(found).toMatchObject({
      code: 'INVALID_VALUE',
      path: 'stages.write.prompt',
    });
    expect(found?.message).toContain('does not declare');
  });

  it('is refused with no `params` key at all', () => {
    const text = stageWith('prompt: Read {run.constructor}.');
    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'stages.write.prompt', 9, 18],
    ]);
  });

  it('is not a declared output of a stage', () => {
    const text = stageWith('prompt: Read {write.constructor}.', 'outputs: {}');
    const [found] = checkWorkflowText(text, 'hello').diagnostics;
    expect(found?.code).toBe('INVALID_VALUE');
    expect(found?.message).toContain('does not declare');
  });

  it('is a param like any other once the file declares it', () => {
    const text = `${HEAD}params:\n  constructor:\n    default: c\nstages:\n  - name: write\n    agent: k-developer\n    prompt: Read {run.constructor}.\n`;
    expect(codesOf(text)).toEqual([]);
  });
});

describe('a param or output name that may be a secret', () => {
  const SECRET = 'abcdefghijkl1mnop';

  it('is not echoed when the param is not a mapping', () => {
    const text = `${HEAD}params:\n  ${SECRET}: x\n${STAGES}`;
    const [found] = checkWorkflowText(text, 'hello').diagnostics;
    expect(found?.code).toBe('WRONG_TYPE');
    expect(found?.message).not.toContain(SECRET);
    expect(found?.message).toContain('(not shown)');
  });

  it('is not echoed when an output path breaks the path rules', () => {
    const text = stageWith('outputs:', `  ${SECRET}: ../D.md`);
    const [found] = checkWorkflowText(text, 'hello').diagnostics;
    expect(found?.code).toBe('INVALID_VALUE');
    expect(found?.message).not.toContain(SECRET);
    expect(found?.message).toContain('(not shown)');
  });

  it('is not echoed when an output value is not a string', () => {
    const text = stageWith('outputs:', `  ${SECRET}: 7`);
    const [found] = checkWorkflowText(text, 'hello').diagnostics;
    expect(found?.code).toBe('WRONG_TYPE');
    expect(found?.message).not.toContain(SECRET);
    expect(found?.message).toContain('(not shown)');
  });

  it('is still echoed when the name is short and plain', () => {
    const text = `${HEAD}params:\n  topic: x\n${STAGES}`;
    const [found] = checkWorkflowText(text, 'hello').diagnostics;
    expect(found?.message).toContain('`topic`');
  });
});

describe("a param's default", () => {
  const withDefault = (value: string) =>
    `${HEAD}params:\n  topic:\n    default: ${value}\n${STAGES}`;

  it('takes 65536 code points', () => {
    expect(codesOf(withDefault('\u{1f600}'.repeat(65_536)))).toEqual([]);
  });

  it('is INVALID_VALUE at 65537 code points', () => {
    const [found] = checkWorkflowText(
      withDefault('y'.repeat(65_537)),
      'hello',
    ).diagnostics;
    expect(found).toMatchObject({
      code: 'INVALID_VALUE',
      path: 'params.topic.default',
      line: 8,
    });
    expect(found?.message).toContain('65536');
  });

  it('holds the goal to the same limit', () => {
    const text = `${HEAD}params:\n  goal:\n    default: ${'y'.repeat(65_537)}\n${STAGES}`;
    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'params.goal.default', 8, 14],
    ]);
  });
});

describe('text in the shape of a reference that names no input', () => {
  it('is INVALID_VALUE, and the message says how to write it as text', () => {
    const text = stageWith('prompt: Send {content.type} with it.');
    const [found, ...rest] = checkWorkflowText(text, 'hello').diagnostics;
    expect(rest).toEqual([]);
    expect(found).toMatchObject({
      code: 'INVALID_VALUE',
      path: 'stages.write.prompt',
      line: 9,
      column: 18,
    });
    expect(found?.message).toContain('put a backslash before the brace');
    expect(found?.message).toContain('write two backslashes');
  });

  it('is the answer for a scope that matches no stage, early or late', () => {
    const text = `${HEAD}stages:\n  - name: plan\n    agent: k-architect\n    prompt: Read {other.thing}.\n  - name: build\n    agent: k-developer\n`;
    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'stages.plan.prompt', 9, 18],
    ]);
  });

  it('stays INVALID_VALUE for a param the file does not declare', () => {
    const text = stageWith('prompt: Read {run.nope}.');
    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'stages.write.prompt', 9, 18],
    ]);
  });

  it('stays INVALID_VALUE for an output the stage does not declare', () => {
    const text = stageWith('prompt: Read {write.gone}.', 'outputs: {}');
    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'stages.write.prompt', 9, 18],
    ]);
  });

  it('stays INVALID_VALUE for an output of a stage that runs later', () => {
    const text = `${HEAD}stages:\n  - name: plan\n    agent: k-architect\n    prompt: Read {build.out}.\n  - name: build\n    agent: k-developer\n    outputs:\n      out: O.md\n`;
    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'stages.plan.prompt', 9, 18],
    ]);
  });
});

describe('a run check', () => {
  // A file whose intent declares one check with the lines given, so the check
  // starts on line 7.
  const withCheck = (...lines: string[]) =>
    `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n${lines
      .map((line) => `    ${line}\n`)
      .join('')}${STAGES}`;

  it('is read as the command and its arguments', () => {
    const text = withCheck('- id: tests-pass', '  run: [make, test]');
    const { view, diagnostics } = checkWorkflowText(text, 'hello');

    expect(diagnostics).toEqual([]);
    expect(view?.intent.accept).toEqual([
      { id: 'tests-pass', run: ['make', 'test'] },
    ]);
  });

  it('is WRONG_TYPE when it is not a list', () => {
    const text = withCheck('- id: tests-pass', '  run: make test');

    expect(codesOf(text)).toEqual([
      ['WRONG_TYPE', 'intent.accept[0].run', 8, 12],
    ]);
  });

  it('is WRONG_TYPE when an entry is not a string', () => {
    const text = withCheck('- id: tests-pass', '  run: [make, 2]');

    expect(codesOf(text)).toEqual([
      ['WRONG_TYPE', 'intent.accept[0].run[1]', 8, 19],
    ]);
  });

  it('is INVALID_VALUE when the list is empty', () => {
    const text = withCheck('- id: tests-pass', '  run: []');

    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'intent.accept[0].run', 8, 12],
    ]);
  });

  it('is INVALID_VALUE at the check when neither file nor run is there', () => {
    expect(codesOf(withCheck('- id: tests-pass'))).toEqual([
      ['INVALID_VALUE', 'intent.accept[0]', 7, 7],
    ]);
  });

  it('keeps a file check beside a run check', () => {
    const text = withCheck(
      '- id: readme-exists',
      '  file: README.md',
      '- id: tests-pass',
      '  run: [make, test]',
    );

    expect(checkWorkflowText(text, 'hello').view?.intent.accept).toEqual([
      { id: 'readme-exists', file: 'README.md' },
      { id: 'tests-pass', run: ['make', 'test'] },
    ]);
  });
});

describe('done_when', () => {
  // A stage whose `done_when` is the text given, with one check declared.
  const withDoneWhen = (doneWhen: string) =>
    `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: readme-exists\n      file: README.md\nstages:\n  - name: write\n    agent: k-developer\n    done_when: ${doneWhen}\n`;

  it('is read as the ids of the stage, in the order of the file', () => {
    const text = `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: readme-exists\n      file: README.md\n    - id: tests-pass\n      run: [make, test]\nstages:\n  - name: write\n    agent: k-developer\n    done_when: [tests-pass, readme-exists]\n`;
    const { view, diagnostics } = checkWorkflowText(text, 'hello');

    expect(diagnostics).toEqual([]);
    expect(view?.stages[0]?.done_when).toEqual(['tests-pass', 'readme-exists']);
  });

  it('is left out of the view when the stage has none', () => {
    const view = checkWorkflowText(VALID, 'hello').view;

    expect(view?.stages[0]).not.toHaveProperty('done_when');
  });

  it('takes an empty list', () => {
    expect(codesOf(withDoneWhen('[]'))).toEqual([]);
  });

  it('is INVALID_VALUE at the entry for an id that is no check', () => {
    expect(codesOf(withDoneWhen('[readme-exists, tests-pass]'))).toEqual([
      ['INVALID_VALUE', 'stages.write.done_when[1]', 12, 32],
    ]);
  });

  it('names no id that may be a secret', () => {
    const secret = 'ghp-0123456789abcdef0123456789abcdef';
    const message = checkWorkflowText(withDoneWhen(`[${secret}]`), 'hello')
      .diagnostics[0]?.message;

    expect(message).not.toContain(secret);
  });

  it('is WRONG_TYPE when it is not a list', () => {
    expect(codesOf(withDoneWhen('readme-exists'))).toEqual([
      ['WRONG_TYPE', 'stages.write.done_when', 12, 16],
    ]);
  });

  it('is WRONG_TYPE when an entry is not a string', () => {
    expect(codesOf(withDoneWhen('[2]'))).toEqual([
      ['WRONG_TYPE', 'stages.write.done_when[0]', 12, 17],
    ]);
  });

  it('is INVALID_NAME for an id that is not a name', () => {
    expect(codesOf(withDoneWhen('[Readme]'))).toEqual([
      ['INVALID_NAME', 'stages.write.done_when[0]', 12, 17],
    ]);
  });

  it('reports a check whose path is wrong once, not again at done_when', () => {
    const text = `${FORMAT}${NAME}${VERSION}intent:\n  outcome: x\n  accept:\n    - id: readme-exists\n      file: ../README.md\nstages:\n  - name: write\n    agent: k-developer\n    done_when: [readme-exists]\n`;

    expect(codesOf(text)).toEqual([
      ['INVALID_VALUE', 'intent.accept[0].file', 8, 13],
    ]);
  });
});

describe('the loop keys at slice 4', () => {
  // Agent stages named s0, s1, ..., each with its extra lines.
  const loopFile = (...extras: string[]) =>
    `${HEAD}stages:\n${extras
      .map(
        (extra, i) =>
          `  - name: s${i}\n    agent: k-developer\n${extra
            .split('\n')
            .filter(Boolean)
            .map((line) => `    ${line}\n`)
            .join('')}`,
      )
      .join('')}`;
  const found = (text: string) =>
    checkWorkflowText(text, 'hello', '4').diagnostics.map((d) => [
      d.code,
      d.path,
      ...(d.suggestion === undefined ? [] : [d.suggestion]),
    ]);

  it('reads max_iterations as the engine does, by the value of the number', () => {
    const at = 'stages.s0.max_iterations';
    for (const [value, expected] of [
      ['2', []],
      ['+3', []],
      ['020', []],
      ['21', [['INVALID_VALUE', at]]],
      ['-3', [['INVALID_VALUE', at]]],
      ['0x10', []],
      ['0o3', []],
      ['0x15', [['INVALID_VALUE', at]]],
      ['3.0', [['WRONG_TYPE', at]]],
      ["'3'", [['WRONG_TYPE', at]]],
      ['true', [['WRONG_TYPE', at]]],
    ] as const) {
      const text = loopFile(`on_fail: s0\nmax_iterations: ${value}`);
      expect(found(text), value).toEqual(expected);
    }
  });

  it('wants on_fail for a limit or a choice, at the stage, and reads neither then', () => {
    expect(found(loopFile('max_iterations: 99\non_exhausted: stop'))).toEqual([
      ['MISSING_KEY', 'stages.s0', 'on_fail: <stage>'],
    ]);
  });

  it('reports an overlap at the later tail only against a loop with no diagnostic', () => {
    // s1's loop has a bad limit, so it has no body and s2's loop overlaps nothing.
    const text = loopFile(
      '',
      'on_fail: s0\nmax_iterations: 1',
      'on_fail: s0',
      'on_fail: s2',
    );
    expect(found(text)).toEqual([
      ['INVALID_VALUE', 'stages.s1.max_iterations'],
      ['LOOP_OVERLAP', 'stages.s3.on_fail'],
    ]);
  });

  it('counts a worst case of 100 sessions as fine and 101 as too long', () => {
    // Five stages in a loop of 20 passes are 100 sessions; one stage after it is 101.
    const loop = ['', '', '', '', 'on_fail: s0\nmax_iterations: 20'];
    expect(found(loopFile(...loop))).toEqual([]);
    expect(found(loopFile(...loop, ''))).toEqual([
      ['LOOP_TOO_LONG', 'stages.s4.on_fail'],
    ]);
  });

  it('gives the view the loop keys the file writes, and no default', () => {
    const view = checkWorkflowText(
      loopFile('', 'on_fail: s0'),
      'hello',
      '4',
    ).view;
    expect(view?.stages[1]).toMatchObject({ on_fail: 's0' });
    expect(view?.stages[1]).not.toHaveProperty('max_iterations');
    expect(view?.stages[0]).not.toHaveProperty('on_fail');
  });
});
