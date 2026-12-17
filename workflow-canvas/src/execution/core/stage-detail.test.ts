// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { FollowedStage } from './run-follow';
import { blockedText, doingNowText, stageStateWord } from './stage-detail';

const stage = (change: Partial<FollowedStage>): FollowedStage => ({
  name: 'draft',
  status: 'blocked',
  console: [],
  dropped: false,
  ...change,
});

const sentences: Record<string, string> = {
  TIMEOUT: 'The stage ran out of time.',
};
const reasonSentence = (code: string) => sentences[code];

describe('stageStateWord', () => {
  it.each([
    ['pending', false, 'Queued'],
    ['pending', true, 'Not run'],
    ['running', false, 'Running'],
    ['running', true, 'Not finished'],
    ['passed', true, 'Passed'],
    ['blocked', true, 'Blocked'],
  ] as const)(
    'says a %s stage (run finished: %s) is %s',
    (status, finished, word) => {
      expect(stageStateWord(status, finished)).toBe(word);
    },
  );
});

describe('blockedText', () => {
  it('is the sentence for the reason of a blocked stage', () => {
    expect(blockedText(stage({ reason: 'TIMEOUT' }), reasonSentence)).toBe(
      'The stage ran out of time.',
    );
  });

  it('names a reason code it has no sentence for', () => {
    expect(blockedText(stage({ reason: 'LATER_CODE' }), reasonSentence)).toBe(
      'The stage stopped the run with the reason LATER_CODE.',
    );
  });

  it('says the stage stopped the run when no reason came', () => {
    expect(blockedText(stage({}), reasonSentence)).toBe(
      'The stage stopped the run.',
    );
  });

  it.each(['pending', 'running', 'passed'] as const)(
    'is undefined for a %s stage',
    (status) => {
      expect(blockedText(stage({ status }), reasonSentence)).toBeUndefined();
    },
  );
});

describe('blockedText with what the stage declares', () => {
  const said = (code: string) => `Said ${code}.`;
  const declared = (
    outputs: readonly string[],
    checks: readonly string[] = [],
  ) => ({ outputs, checks });

  it.each(['OUTPUT_MISSING', 'OUTPUT_UNCHANGED'])(
    'lists every declared output for %s as one of these',
    (reason) => {
      expect(
        blockedText(
          stage({ reason }),
          said,
          declared(['PLAN.md', 'NOTES.md'], ['tests-pass']),
        ),
      ).toBe(`Said ${reason}. The file is one of these: PLAN.md, NOTES.md.`);
    },
  );

  it('names the one declared output', () => {
    expect(
      blockedText(
        stage({ reason: 'OUTPUT_MISSING' }),
        said,
        declared(['GREETING.md']),
      ),
    ).toBe('Said OUTPUT_MISSING. The file is GREETING.md.');
  });

  it('names the done_when checks for CHECK_FAILED, and marks none as the one', () => {
    expect(
      blockedText(
        stage({ reason: 'CHECK_FAILED' }),
        said,
        declared(['PLAN.md'], ['readme-exists', 'tests-pass']),
      ),
    ).toBe(
      'Said CHECK_FAILED. The check is one of these: readme-exists, tests-pass.',
    );
    expect(
      blockedText(
        stage({ reason: 'CHECK_FAILED' }),
        said,
        declared([], ['tests-pass']),
      ),
    ).toBe('Said CHECK_FAILED. The check is tests-pass.');
  });

  it.each([
    ['OUTPUT_MISSING', declared([], ['tests-pass'])],
    ['CHECK_FAILED', declared(['PLAN.md'])],
    ['RESULT_FAILURE', declared(['PLAN.md'], ['tests-pass'])],
  ])(
    'adds nothing for %s when the stage declares nothing it names',
    (reason, what) => {
      expect(blockedText(stage({ reason }), said, what)).toBe(
        `Said ${reason}.`,
      );
    },
  );

  it('adds nothing to a code it has no sentence for', () => {
    expect(
      blockedText(
        stage({ reason: 'LATER_CODE' }),
        reasonSentence,
        declared(['PLAN.md']),
      ),
    ).toBe('The stage stopped the run with the reason LATER_CODE.');
  });
});

describe('doingNowText', () => {
  const running = stage({ status: 'running' });

  it('says a stage at work may still print, where output is reported', () => {
    expect(doingNowText(running, false)).toBe(
      'Started, and has printed nothing yet.',
    );
  });

  it('says only that it is at work, where no output is reported', () => {
    expect(doingNowText(running, false, true)).toBe('At work.');
  });

  it('names the agent line before a typed message, not the message', () => {
    const typed = stage({
      status: 'running',
      console: [
        { n: 1, text: 'Reading the goal' },
        { n: 2, text: '[input] Also cover the error path.' },
        { n: 3, text: '[input]' },
      ],
    });
    expect(doingNowText(typed, false)).toBe('Reading the goal');
  });

  it('keeps a line that only starts like a typed one', () => {
    const typed = stage({
      status: 'running',
      console: [{ n: 1, text: '[input]s are read next' }],
    });
    expect(doingNowText(typed, false)).toBe('[input]s are read next');
  });

  const printed = [{ n: 1, text: 'Writing PLAN.md' }];

  it('skips the result line of a stage at work', () => {
    const ending = [
      ...printed,
      { n: 2, text: 'KONDUCTOR_RESULT {"status": "success"}' },
    ];

    expect(doingNowText({ ...running, console: ending }, false)).toBe(
      'Writing PLAN.md',
    );
  });

  it('is the latest line of a stage at work', () => {
    expect(doingNowText({ ...running, console: printed }, false)).toBe(
      'Writing PLAN.md',
    );
  });

  it.each([
    ['passed', false, 'Finished.'],
    ['blocked', false, 'It stopped the run.'],
    ['running', true, 'It was at work when the run ended.'],
  ] as const)(
    'is the state, not the last line, of a %s stage (run finished: %s)',
    (status, finished, text) => {
      expect(doingNowText(stage({ status, console: printed }), finished)).toBe(
        text,
      );
    },
  );
});
