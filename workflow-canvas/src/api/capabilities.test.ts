// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  CREATE_UNAVAILABLE,
  LIBRARY_UNAVAILABLE,
  LIVE_OUTPUT_UNAVAILABLE,
  createReasonOf,
  libraryReasonsOf,
  libraryRunServed,
  liveOutputReasonOf,
  runResumeServed,
  runStopServed,
  runWorkflowServed,
  serves,
  stageOutputServed,
  stageAnswerServed,
  stageInputServed,
} from './capabilities';

/** What the Rust server of this release lists. */
const REAL_SERVER = [
  'createSession',
  'getWorkflow',
  'saveWorkflow',
  'checkWorkflow',
  'startRun',
  'getRun',
  'listAgents',
  'listRuns',
];

const EVERY_OPERATION = [
  ...REAL_SERVER,
  'getRunEvents',
  'stopRun',
  'listLibrary',
  'getLibraryWorkflow',
  'copyLibraryWorkflow',
  'createWorkflow',
];

describe('serves', () => {
  it('reads a listed operation as served and an unlisted one as not', () => {
    expect(serves(REAL_SERVER, 'getRun')).toBe(true);
    expect(serves(REAL_SERVER, 'listLibrary')).toBe(false);
  });

  it('counts a session that lists nothing as serving everything', () => {
    expect(serves(undefined, 'listLibrary')).toBe(true);
    expect(serves(undefined, 'anOperationNoVersionHas')).toBe(true);
  });

  it('counts a session that lists nothing at all as serving nothing', () => {
    expect(serves([], 'getRun')).toBe(false);
  });
});

describe('stageInputServed', () => {
  it('offers the typed-message box only on a session that lists the call', () => {
    expect(stageInputServed([...EVERY_OPERATION, 'sendStageInput'])).toBe(true);
    expect(stageInputServed(EVERY_OPERATION)).toBe(false);
    expect(stageInputServed(undefined)).toBe(false);
  });
});

describe('stageAnswerServed', () => {
  it('answers a waiting gate only on a session that lists the call', () => {
    expect(stageAnswerServed([...EVERY_OPERATION, 'answerStage'])).toBe(true);
    expect(stageAnswerServed(EVERY_OPERATION)).toBe(false);
    expect(stageAnswerServed(undefined)).toBe(false);
  });
});

describe('runWorkflowServed', () => {
  it('reads the file of a run only on a session that lists the call', () => {
    expect(runWorkflowServed([...EVERY_OPERATION, 'getRunWorkflow'])).toBe(
      true,
    );
    expect(runWorkflowServed(EVERY_OPERATION)).toBe(false);
  });

  it('does not read it on a session that lists nothing', () => {
    expect(runWorkflowServed(undefined)).toBe(false);
  });
});

describe('libraryReasonsOf', () => {
  it('gives no reason when the server serves every library operation', () => {
    expect(libraryReasonsOf(EVERY_OPERATION)).toBeUndefined();
    expect(libraryReasonsOf(undefined)).toBeUndefined();
  });

  it('names the list, the open and the copy for a server with no library', () => {
    expect(libraryReasonsOf(REAL_SERVER)).toEqual({
      list: LIBRARY_UNAVAILABLE,
      open: LIBRARY_UNAVAILABLE,
      copy: LIBRARY_UNAVAILABLE,
    });
  });

  it('names only the parts the server leaves out', () => {
    const listOnly = EVERY_OPERATION.filter(
      (one) => one !== 'getLibraryWorkflow' && one !== 'copyLibraryWorkflow',
    );
    expect(libraryReasonsOf(listOnly)).toEqual({
      open: LIBRARY_UNAVAILABLE,
      copy: LIBRARY_UNAVAILABLE,
    });
  });
});

describe('createReasonOf', () => {
  it('gives the reason only when createWorkflow is not served', () => {
    expect(createReasonOf(EVERY_OPERATION)).toBeUndefined();
    expect(createReasonOf(REAL_SERVER)).toBe(CREATE_UNAVAILABLE);
  });
});

describe('liveOutputReasonOf', () => {
  it('gives the reason only when getRunEvents is not served', () => {
    expect(liveOutputReasonOf(EVERY_OPERATION)).toBeUndefined();
    expect(liveOutputReasonOf(REAL_SERVER)).toBe(LIVE_OUTPUT_UNAVAILABLE);
  });
});

describe('runStopServed', () => {
  it('asks a run to stop only on a session that lists the call', () => {
    expect(runStopServed(EVERY_OPERATION)).toBe(true);
    expect(
      runStopServed(EVERY_OPERATION.filter((op) => op !== 'stopRun')),
    ).toBe(false);
  });

  it('does not ask on a session that lists nothing', () => {
    expect(runStopServed(undefined)).toBe(false);
  });
});

describe('stageOutputServed', () => {
  it('reads the output of a stage only on a session that lists the call', () => {
    expect(stageOutputServed([...EVERY_OPERATION, 'getStageOutput'])).toBe(
      true,
    );
    expect(stageOutputServed(EVERY_OPERATION)).toBe(false);
  });

  it('does not read it on a session that lists nothing', () => {
    expect(stageOutputServed(undefined)).toBe(false);
  });
});

describe('runResumeServed', () => {
  it('offers Resume only on a session that lists the call', () => {
    expect(runResumeServed([...EVERY_OPERATION, 'resumeRun'])).toBe(true);
    expect(runResumeServed(EVERY_OPERATION)).toBe(false);
  });

  it('does not offer it on a session that lists nothing', () => {
    expect(runResumeServed(undefined)).toBe(false);
  });
});

describe('libraryRunServed', () => {
  it('runs a Library recipe as it ships only on a session that lists the feature', () => {
    expect(libraryRunServed([...EVERY_OPERATION, 'startLibraryRun'])).toBe(
      true,
    );
    expect(libraryRunServed(EVERY_OPERATION)).toBe(false);
  });

  it('does not run one on a session that lists nothing', () => {
    expect(libraryRunServed(undefined)).toBe(false);
  });
});
