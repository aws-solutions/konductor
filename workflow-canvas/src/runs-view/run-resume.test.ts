// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/api';
import { RunStartUnsure } from '../execution/core/ports';
import {
  refusalAnnouncement,
  RESUME_REFUSED,
  RESUME_STARTED_ELSEWHERE,
  RESUME_UNSURE,
  resumedForEarlierRecipe,
  resumeRefusalOf,
} from './run-resume';

const RAW = 'raw server words';

function refused(code: string, reason?: string, fix?: string): ApiError {
  return new ApiError(
    fix === undefined ? RAW : `${RAW} ${fix}`,
    409,
    code,
    undefined,
    [],
    undefined,
    fix,
    reason,
  );
}

describe('resumeRefusalOf', () => {
  it.each([
    ['outputs_changed', 'changed since that stage passed', 'Put the file back'],
    ['params_not_kept', 'did not keep the values', 'Start a new run with Run'],
    ['workflow_changed', 'The recipe has changed', 'Put the recipe back'],
    ['workflow_not_kept', 'kept no copy of its recipe', 'Start a new run'],
    ['outputs_not_kept', 'kept no record of the files', 'Start a new run'],
  ])('says %s in plain words, with its fix', (reason, sentence, fix) => {
    const refusal = resumeRefusalOf(refused('cannot_resume', reason));
    expect(refusal.sentence).toContain(sentence);
    expect(refusal.fix).toContain(fix);
    expect(`${refusal.sentence} ${refusal.fix ?? ''}`).not.toContain(reason);
    expect(refusal.sentence).not.toContain(RAW);
  });

  it('says a reason it does not know in the server words, as the contract asks', () => {
    expect(
      resumeRefusalOf(refused('cannot_resume', 'something_new')).sentence,
    ).toBe(RAW);
  });

  it('gives the trust command the server sent as the fix, ending with the button of this page', () => {
    const fix =
      'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.';
    const refusal = resumeRefusalOf(refused('trust_required', undefined, fix));
    expect(refusal.sentence).toBe('The recipe is not trusted yet.');
    expect(refusal.fix).toBe(
      'Run `konductor flow trust hello` in a terminal in the project folder, then press Resume again.',
    );
  });

  it('keeps a fix that does not end with the button of the Run view', () => {
    const fix = 'Run `konductor flow trust hello` in a terminal, then retry.';
    expect(resumeRefusalOf(refused('trust_required', undefined, fix)).fix).toBe(
      fix,
    );
  });

  it.each([
    [
      'trust_pending',
      'is asking whether to trust the recipe',
      'Answer it there',
    ],
    [
      'trust_declined',
      'was not trusted in the terminal',
      'konductor flow trust',
    ],
  ])(
    'says a %s refusal in plain words, with its fix',
    (code, sentence, fix) => {
      const refusal = resumeRefusalOf(refused(code));
      expect(refusal.sentence).toContain(sentence);
      expect(refusal.fix).toContain(fix);
      expect(`${refusal.sentence} ${refusal.fix ?? ''}`).not.toContain(code);
      expect(refusal.sentence).not.toContain(RAW);
    },
  );

  it('says a workflow that no longer checks out, and where to see why', () => {
    const refusal = resumeRefusalOf(refused('invalid_workflow'));
    expect(refusal.sentence).toContain('no longer passes the checks');
    expect(refusal.fix).toContain('Design');
  });

  it('says a run that is going, and to wait for it', () => {
    const refusal = resumeRefusalOf(refused('already_running'));
    expect(refusal.sentence).toBe('Another run is going.');
    expect(refusal.fix).toBe('Wait for it to end, then press Resume again.');
  });

  it('says a resume whose outcome is not known under its own header, and keeps Resume off', () => {
    const refusal = resumeRefusalOf(
      new RunStartUnsure('The run may have started.'),
    );
    expect(refusal.header).toBe(RESUME_UNSURE);
    expect(refusal.unsure).toBe(true);
    expect(refusal.sentence).toBe('The run may have started.');
    expect(refusal.fix).toBe(
      'Go back to All runs to see whether it is listed.',
    );
  });

  it('keeps a run started for the earlier recipe apart from an unsure resume', () => {
    const refusal = resumeRefusalOf(
      resumedForEarlierRecipe('20261024-0501-k3m9q'),
    );
    expect(refusal.header).not.toBe(RESUME_UNSURE);
    expect(refusal.unsure).toBeUndefined();
  });

  it('says a run started for the earlier recipe, with its id, under its own header', () => {
    const error = resumedForEarlierRecipe('20261024-0501-k3m9q');
    const refusal = resumeRefusalOf(error);
    expect(error.name).toBe('RunStartUnsure');
    expect(refusal.header).toBe(RESUME_STARTED_ELSEWHERE);
    expect(refusal.sentence).toContain('20261024-0501-k3m9q');
    expect(refusal.sentence).toContain('of the recipe open before');
    expect(refusalAnnouncement(refusal)).toMatch(
      new RegExp(`^${RESUME_STARTED_ELSEWHERE}\\. `),
    );
  });

  it('says that no answer may still have started a run', () => {
    const refusal = resumeRefusalOf(new ApiError('No answer.', 0));
    expect(refusal.sentence).toContain('may have started');
  });
});

describe('refusalAnnouncement', () => {
  it('says the header, the sentence and the fix in one line', () => {
    expect(refusalAnnouncement({ sentence: 'A.', fix: 'B.' })).toBe(
      `${RESUME_REFUSED}. A. B.`,
    );
    expect(refusalAnnouncement({ sentence: 'A.' })).toBe(
      `${RESUME_REFUSED}. A.`,
    );
  });
});
