// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { HELLO_VIEW } from '../../test-support/fixtures';
import {
  INPUT_CHECKING,
  INPUT_COMMAND,
  INPUT_HARNESS_OFF,
  INPUT_NOT_RUNNING,
  INPUT_READ_FAILED,
  INPUT_RECIPE_OFF,
  INPUT_RUN_OFF,
  INPUT_SENT,
  inputOffReason,
  inputStatusText,
  inputTimeLeft,
  looksLikeCommand,
  recipeTakesInput,
  stageTakesInput,
  type InputOpenRead,
  type InputSendState,
} from './stage-input';

const OPEN: InputOpenRead = { kind: 'read', open: true };
const IDLE: InputSendState = { kind: 'idle' };

function reasonOf(change: Partial<Parameters<typeof inputOffReason>[0]> = {}) {
  return inputOffReason({
    stage: { status: 'running' },
    turnedOn: true,
    harness: 'claude',
    read: OPEN,
    send: IDLE,
    ...change,
  });
}

describe('inputOffReason', () => {
  it('is nothing while the server says the stage takes messages', () => {
    expect(reasonOf()).toBeUndefined();
  });

  it.each(['pending', 'passed', 'blocked'] as const)(
    'says a %s stage is not running, before anything else',
    (status) => {
      expect(
        reasonOf({
          stage: { status },
          turnedOn: false,
          read: { kind: 'failed' },
        }),
      ).toBe(INPUT_NOT_RUNNING);
    },
  );

  it('says the recipe leaves typing off, before what the server said', () => {
    expect(reasonOf({ turnedOn: false })).toBe(INPUT_RECIPE_OFF);
  });

  it.each(['stage_ending', 'input_limit'])(
    'stays off with the sentence of a %s refusal, even with input_open',
    (code) => {
      const send: InputSendState = {
        kind: 'refused',
        message: 'No more.',
        code,
      };
      expect(reasonOf({ send })).toBe('No more.');
    },
  );

  it.each(['input_command', 'not_running', undefined])(
    'stays on after a %s refusal while the server says input is open',
    (code) => {
      const send: InputSendState = {
        kind: 'refused',
        message: 'No.',
        ...(code === undefined ? {} : { code }),
      };
      expect(reasonOf({ send })).toBeUndefined();
    },
  );

  it('waits for the first read, and says when the read failed', () => {
    expect(reasonOf({ read: { kind: 'unread' } })).toBe(INPUT_CHECKING);
    expect(reasonOf({ read: { kind: 'failed' } })).toBe(INPUT_READ_FAILED);
  });

  it('names the harness when the run takes no messages, else the run', () => {
    const closed: InputOpenRead = { kind: 'read', open: false };
    expect(reasonOf({ read: closed, harness: 'kiro-cli' })).toBe(
      INPUT_HARNESS_OFF,
    );
    expect(reasonOf({ read: closed })).toBe(INPUT_RUN_OFF);
  });

  it('trusts input_open over the harness the page was told', () => {
    expect(reasonOf({ harness: 'kiro-cli' })).toBeUndefined();
  });
});

describe('looksLikeCommand', () => {
  it('says the server sentence for input_command', () => {
    expect(INPUT_COMMAND).toBe(
      'A typed message may not start with `/` or hold an `@` that does not follow a letter or digit.',
    );
  });

  it.each([
    '/compact',
    '@prompt',
    '  /x',
    '\n@y',
    '\uFEFF/x',
    '\u200B@p',
    'see @ONE.txt',
    '(@x)',
    '"@x"',
    'a,@x',
    'a\u200B@x',
  ])('refuses %j as the server does', (text) => {
    expect(looksLikeCommand(text)).toBe(true);
  });

  it.each(['hello', 'a /b c@d', 'path/to', 'x@y.z', 'mail a@b.com', 'x@y'])(
    'takes %j',
    (text) => {
      expect(looksLikeCommand(text)).toBe(false);
    },
  );
});

describe('inputStatusText', () => {
  it('says nothing before a message, and says where one is', () => {
    expect(inputStatusText({ kind: 'idle' })).toBeUndefined();
    expect(inputStatusText({ kind: 'sending' })).toBe('Sending.');
    expect(inputStatusText({ kind: 'sent', queued: 0 })).toBe(INPUT_SENT);
    expect(inputStatusText({ kind: 'refused', message: 'No.' })).toBe('No.');
  });

  it('says how many messages wait ahead', () => {
    expect(inputStatusText({ kind: 'sent', queued: 1 })).toBe(
      'Queued behind 1 message. They all reach the agent when its current step ends.',
    );
    expect(inputStatusText({ kind: 'sent', queued: 3 })).toMatch(
      /^Queued behind 3 messages\./,
    );
  });
});

describe('inputTimeLeft', () => {
  it('counts down to input_ends_at, and stops at nothing', () => {
    const read: InputOpenRead = { kind: 'read', open: true, endsAt: 300_000 };
    expect(inputTimeLeft(read, 1_000)).toBe('Time left 4:59');
    expect(inputTimeLeft(read, 400_000)).toBe('Time left 0:00');
  });

  it('is nothing without an end, or while input is closed', () => {
    expect(inputTimeLeft(OPEN, 0)).toBeUndefined();
    expect(
      inputTimeLeft({ kind: 'read', open: false, endsAt: 9 }, 0),
    ).toBeUndefined();
  });
});

describe('recipeTakesInput and stageTakesInput', () => {
  const typed = {
    ...HELLO_VIEW,
    stages: HELLO_VIEW.stages.map((stage) =>
      stage.name === 'draft' ? { ...stage, typed_input: true as const } : stage,
    ),
  };

  it('read typed_input from the recipe drawn', () => {
    expect(recipeTakesInput(HELLO_VIEW)).toBe(false);
    expect(recipeTakesInput(typed)).toBe(true);
    expect(stageTakesInput(typed, 'draft')).toBe(true);
    expect(stageTakesInput(typed, 'review')).toBe(false);
    expect(stageTakesInput(typed, 'gone')).toBe(false);
  });
});
