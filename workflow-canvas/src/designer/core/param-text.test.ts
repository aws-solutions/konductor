// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  paramsInPlaceBlocker,
  withParams,
  type ParamToWrite,
} from './param-text';

const NAME_REASON =
  'A parameter name must start with a lowercase letter and contain only lowercase letters, digits or underscores, up to 64 characters.';
const FLOW_REASON =
  'The params mapping uses flow style, so the editor cannot change it byte for byte. Make the change in a text editor.';
const QUOTED_REASON =
  'The params mapping quotes a parameter or known field key, so the editor cannot change it byte for byte. Make the change in a text editor.';
const METADATA_REASON =
  'The params mapping uses an anchor, alias or tag, so the editor cannot change it byte for byte. Make the change in a text editor.';
const DUPLICATE_REASON =
  'The params mapping has a duplicate parameter or field key, so the editor cannot change it safely. Make the change in a text editor.';
const LAYOUT_REASON =
  'The params mapping is not a block with one parameter and field per line, so the editor cannot change it byte for byte. Make the change in a text editor.';

function kept(
  before: NonNullable<ParamToWrite['before']>,
  from: number,
): ParamToWrite {
  return {
    name: before.name,
    description: before.description ?? '',
    default: before.default ?? '',
    required: before.required ?? false,
    before,
    from,
  };
}

function changed(
  before: NonNullable<ParamToWrite['before']>,
  from: number,
  change: Partial<ParamToWrite>,
): ParamToWrite {
  return { ...kept(before, from), ...change };
}

describe('withParams', () => {
  it('adds a block before stages when params are absent', () => {
    const text =
      'format: konductor/1\nstages:\n  - name: draft\n    agent: k-developer\n';

    expect(
      withParams(text, [
        { name: 'goal', description: '', default: '', required: false },
        { name: 'param_1', description: '', default: '', required: false },
      ]),
    ).toEqual({
      ok: true,
      text: 'format: konductor/1\nparams:\n  goal: {}\n  param_1: {}\nstages:\n  - name: draft\n    agent: k-developer\n',
    });
  });

  it('changes only the requested scalar range in a commented block', () => {
    const text = [
      'params:',
      '  # goal note',
      '  goal: # inline header',
      "    description: 'Old goal' # keep inline",
      "    default: ''",
      '    required: false',
      '  # tone note',
      '  tone:',
      '    description: Voice',
      'stages:',
      '  - name: draft',
      '    agent: k-developer',
      '',
    ].join('\n');
    const goal = {
      name: 'goal',
      description: 'Old goal',
      default: '',
      required: false,
    };
    const tone = { name: 'tone', description: 'Voice' };

    const result = withParams(text, [
      changed(goal, 0, { description: 'New goal' }),
      kept(tone, 1),
    ]);

    expect(result).toEqual({
      ok: true,
      text: text.replace("'Old goal'", 'New goal'),
    });
  });

  it.each([
    [
      'one-space indentation',
      'params:\n goal:\n  description: Old\nstages:\n  - name: draft\n    agent: k-developer\n',
    ],
    [
      'four-space indentation',
      'params:\n    goal:\n        description: Old\nstages:\n  - name: draft\n    agent: k-developer\n',
    ],
    [
      'space before the top-level colon',
      'params :\n  goal:\n    description: Old\nstages:\n  - name: draft\n    agent: k-developer\n',
    ],
    [
      'a leading BOM',
      '\uFEFFparams:\n  goal:\n    description: Old\nstages:\n  - name: draft\n    agent: k-developer\n',
    ],
  ])('edits %s without reformatting', (_name, text) => {
    expect(
      withParams(
        text,
        [
          changed({ name: 'goal', description: 'Old' }, 0, {
            description: 'New',
          }),
        ],
        true,
      ),
    ).toEqual({
      ok: true,
      text: text.replace('description: Old', 'description: New'),
    });
  });

  it('keeps CRLF and comments when a field is added', () => {
    const text =
      'params:\r\n  goal: {} # goal\r\n  # end params\r\nstages:\r\n  - name: draft\r\n    agent: k-developer\r\n';

    expect(
      withParams(text, [
        changed({ name: 'goal' }, 0, { description: 'Run it' }),
      ]),
    ).toEqual({
      ok: true,
      text: text.replace(
        '  goal: {} # goal\r\n',
        '  goal:  # goal\r\n    description: Run it\r\n',
      ),
    });
  });

  it('adds and removes declarations without rebuilding kept items', () => {
    const text =
      'params:\n  first:\n    description: Keep # bytes\n  second: {}\nstages:\n  - name: draft\n    agent: k-developer\n';
    const first = { name: 'first', description: 'Keep' };

    expect(
      withParams(text, [
        kept(first, 0),
        { name: 'param_1', description: '', default: '', required: false },
      ]),
    ).toEqual({
      ok: true,
      text: 'params:\n  first:\n    description: Keep # bytes\n  param_1: {}\nstages:\n  - name: draft\n    agent: k-developer\n',
    });
  });
  it('adds a declaration after an EOF item and keeps no final newline', () => {
    const text =
      'stages:\n  - name: draft\n    agent: k-developer\nparams:\n  goal: {}';

    expect(
      withParams(text, [
        kept({ name: 'goal' }, 0),
        { name: 'param_1', description: '', default: '', required: false },
      ]),
    ).toEqual({
      ok: true,
      text: `${text}\n  param_1: {}`,
    });
  });

  it('adds a field after an EOF item and keeps no final newline', () => {
    const text =
      'stages:\n  - name: draft\n    agent: k-developer\nparams:\n  goal: {}';

    expect(
      withParams(text, [
        changed({ name: 'goal' }, 0, { description: 'Run it' }),
      ]),
    ).toEqual({
      ok: true,
      text: text.replace('  goal: {}', '  goal: \n    description: Run it'),
    });
  });

  it('removes only the empty mapping token when adding a field', () => {
    const text =
      'params:\n  goal:    {}    # keep comment spaces  \nstages:\n  - name: draft\n    agent: k-developer\n';

    expect(
      withParams(text, [
        changed({ name: 'goal' }, 0, { description: 'Run it' }),
      ]),
    ).toEqual({
      ok: true,
      text: text.replace(
        '  goal:    {}    # keep comment spaces  \n',
        '  goal:        # keep comment spaces  \n    description: Run it\n',
      ),
    });
  });

  it('removes the line of an emptied field and keeps the others', () => {
    const text = [
      'params:',
      '  env:',
      '    description: Target # keep',
      '    default: prod',
      '    required: true',
      'stages:',
      '  - name: draft',
      '    agent: k-developer',
      '',
    ].join('\n');
    const env = {
      name: 'env',
      description: 'Target',
      default: 'prod',
      required: true,
    };

    expect(withParams(text, [changed(env, 0, { default: '' })])).toEqual({
      ok: true,
      text: text.replace('    default: prod\n', ''),
    });
  });

  it.each([
    ['LF', '\n', true],
    ['CRLF', '\r\n', true],
    ['no final newline', '\n', false],
  ])(
    'writes an empty mapping when the last field is emptied (%s)',
    (_name, eol, finalEol) => {
      const lines = [
        'params:',
        '  env: # note',
        '    default: prod',
        'stages:',
        '  - name: draft',
        '    agent: k-developer',
      ];
      const text = lines.join(eol) + (finalEol ? eol : '');
      const expected =
        lines
          .filter((line) => !line.startsWith('    default:'))
          .map((line) =>
            line.startsWith('  env:') ? '  env: {} # note' : line,
          )
          .join(eol) + (finalEol ? eol : '');

      expect(
        withParams(text, [
          changed({ name: 'env', default: 'prod' }, 0, { default: '' }),
        ]),
      ).toEqual({ ok: true, text: expected });
    },
  );

  it('keeps a comment of the declaration when its last field is emptied', () => {
    const text =
      'params:\n  env:\n    # why prod\n    default: prod\nstages:\n  - name: draft\n    agent: k-developer\n';

    expect(
      withParams(text, [
        changed({ name: 'env', default: 'prod' }, 0, { default: '' }),
      ]),
    ).toEqual({
      ok: true,
      text: 'params:\n  env: {}\n    # why prod\nstages:\n  - name: draft\n    agent: k-developer\n',
    });
  });

  it('keeps a field the same edit adds when another is emptied', () => {
    const text =
      'params:\n  env:\n    default: prod\nstages:\n  - name: draft\n    agent: k-developer\n';

    expect(
      withParams(text, [
        changed({ name: 'env', default: 'prod' }, 0, {
          default: '',
          required: true,
        }),
      ]),
    ).toEqual({
      ok: true,
      text: text.replace('    default: prod\n', '    required: true\n'),
    });
  });

  it.each([
    ['LF', '\n', true],
    ['CRLF', '\r\n', true],
    ['no final newline', '\n', false],
  ])(
    'drops the params key when the last declaration is removed (%s)',
    (_name, eol, finalEol) => {
      const head = ['params:', '  env:', '    default: prod'];
      const tail = ['stages:', '  - name: draft', '    agent: k-developer'];
      const text = [...head, ...tail].join(eol) + (finalEol ? eol : '');

      expect(withParams(text, [], true)).toEqual({
        ok: true,
        text: tail.join(eol) + (finalEol ? eol : ''),
      });
    },
  );

  it('drops the params key of a trailing block when the last declaration is removed', () => {
    const text =
      'stages:\n  - name: draft\n    agent: k-developer\nparams:\n  env: {}';

    expect(withParams(text, [], true)).toEqual({
      ok: true,
      text: 'stages:\n  - name: draft\n    agent: k-developer',
    });
  });

  it.each([
    ['LF', '\n', true],
    ['CRLF', '\r\n', true],
    ['no final newline', '\n', false],
  ])(
    'drops the params key and keeps a blank line left under it (%s)',
    (_name, eol, finalEol) => {
      const lines = [
        'params:',
        '  topic: {}',
        '',
        'stages:',
        '  - name: draft',
        '    agent: k-developer',
      ];
      const text = lines.join(eol) + (finalEol ? eol : '');

      expect(withParams(text, [], true)).toEqual({
        ok: true,
        text: lines.slice(2).join(eol) + (finalEol ? eol : ''),
      });
    },
  );

  it.each([
    ['LF', '\n', true],
    ['CRLF', '\r\n', true],
    ['no final newline', '\n', false],
  ])(
    'writes an empty mapping when a comment stays under the params key (%s)',
    (_name, eol, finalEol) => {
      const lines = [
        'params: # run inputs',
        '  topic: {}',
        '  # keep this note',
        'stages:',
        '  - name: draft',
        '    agent: k-developer',
      ];
      const text = lines.join(eol) + (finalEol ? eol : '');
      const expected = [
        'params: {} # run inputs',
        '  # keep this note',
        'stages:',
        '  - name: draft',
        '    agent: k-developer',
      ];

      expect(withParams(text, [], true)).toEqual({
        ok: true,
        text: expected.join(eol) + (finalEol ? eol : ''),
      });
    },
  );

  it('refuses a source-backed row when no params source plan exists', () => {
    const text =
      'format: konductor/1\nstages:\n  - name: draft\n    agent: k-developer\n';

    expect(withParams(text, [kept({ name: 'goal' }, 0)])).toEqual({
      ok: false,
      reason: LAYOUT_REASON,
    });
  });
  it.each([
    ['existing rename', true],
    ['new row', false],
  ])('refuses a YAML-shaped name on %s', (_case, existing) => {
    const text =
      'params:\n  old: {}\nstages:\n  - name: draft\n    agent: k-developer\n';
    const invalid = 'topic: {description: injected, required: true} #';
    const param = existing
      ? changed({ name: 'old' }, 0, { name: invalid })
      : { name: invalid, description: '', default: '', required: false };

    expect(withParams(text, [param], true)).toEqual({
      ok: false,
      reason: NAME_REASON,
    });
  });
});

describe('params writer refusal boundary', () => {
  it.each([
    ['flow mapping', 'params: { goal: {} }\n', FLOW_REASON],
    ['BOM-prefixed empty mapping', '\uFEFFparams: {}\n', FLOW_REASON],
    ['quoted params key', '"params":\n  goal: {}\n', QUOTED_REASON],
    ['escaped quoted params key', '"par\\x61ms":\n  goal: {}\n', QUOTED_REASON],
    ['quoted param key', 'params:\n  "goal": {}\n', QUOTED_REASON],
    [
      'quoted known field',
      'params:\n  goal:\n    "description": Reader\n',
      QUOTED_REASON,
    ],
    [
      'escaped quoted known field',
      'params:\n  goal:\n    "descr\\x69ption": Reader\n',
      QUOTED_REASON,
    ],
    ['params anchor', 'params: &params\n  goal: {}\n', METADATA_REASON],
    ['parameter alias', 'params:\n  goal: *copy\n', METADATA_REASON],
    [
      'field anchor',
      'params:\n  goal:\n    description: &copy Reader\n',
      METADATA_REASON,
    ],
    [
      'field alias',
      'params:\n  goal:\n    description: *copy\n',
      METADATA_REASON,
    ],
    [
      'field tag',
      'params:\n  goal:\n    description: !text Reader\n',
      METADATA_REASON,
    ],
    [
      'duplicate parameter',
      'params:\n  goal: {}\n  goal: {}\n',
      DUPLICATE_REASON,
    ],
    [
      'duplicate field',
      'params:\n  goal:\n    description: One\n    description: Two\n',
      DUPLICATE_REASON,
    ],
    [
      'block scalar',
      'params:\n  goal:\n    description: |\n      Reader\n',
      LAYOUT_REASON,
    ],
    [
      'field flow value',
      'params:\n  goal:\n    description: [Reader]\n',
      LAYOUT_REASON,
    ],
  ])('refuses %s with its exact reason', (_name, text, reason) => {
    expect(paramsInPlaceBlocker(text)).toBe(reason);
    expect(
      withParams(text, [
        { name: 'goal', description: 'Changed', default: '', required: false },
      ]),
    ).toEqual({ ok: false, reason });
  });

  it('refuses an explicit-key empty mapping when the source had params', () => {
    const text =
      '? params\n: {}\nstages:\n  - name: draft\n    agent: k-developer\n';

    expect(paramsInPlaceBlocker(text, true)).toBe(LAYOUT_REASON);
    expect(
      withParams(
        text,
        [
          {
            name: 'goal',
            description: 'Changed',
            default: '',
            required: false,
          },
        ],
        true,
      ),
    ).toEqual({ ok: false, reason: LAYOUT_REASON });
  });
});

describe('quoted keys with long runs of escapes', () => {
  const RUN = '\\!'.repeat(50_000);
  const LIMIT_MS = 500;

  function timed(text: string) {
    const start = performance.now();
    const reason = paramsInPlaceBlocker(text, true);
    return { reason, elapsed: performance.now() - start };
  }

  it('reads an unterminated quoted top-level key without backtracking', () => {
    const { elapsed } = timed(`"${RUN}\nstages:\n  - name: draft\n`);

    expect(elapsed).toBeLessThan(LIMIT_MS);
  });

  it('reads an unterminated quoted parameter key without backtracking', () => {
    const { elapsed } = timed(
      `params:\n  goal:\n    type: string\n  "${RUN}\nstages:\n  - name: draft\n`,
    );

    expect(elapsed).toBeLessThan(LIMIT_MS);
  });

  it('still reports a quoted parameter key that holds escapes', () => {
    expect(
      timed('params:\n  "go\\"al": {}\nstages:\n  - name: draft\n').reason,
    ).toBe(QUOTED_REASON);
  });

  it('still reports a quoted top-level params key written with escapes', () => {
    expect(
      timed('"par\\u0061ms":\n  goal: {}\nstages:\n  - name: draft\n').reason,
    ).toBe(QUOTED_REASON);
  });
});
