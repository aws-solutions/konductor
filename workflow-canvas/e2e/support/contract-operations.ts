// SPDX-License-Identifier: Apache-2.0

/**
 * Every `operationId` of api/openapi.yaml. The session that these tests give
 * the page lists them all, whichever server the run is against, because a
 * spec routes whatever call it needs: a test that answers the event stream or
 * the library is standing in for a server that has them, and a page that read
 * the real list would refuse to call the route that test just answered.
 * `sessionWithout` is how a spec says a server has not got an operation, and
 * `e2e/tests/capabilities.spec.ts` reads what the page then shows.
 *
 * `test-support/e2e-contract-operations.test.ts` fails when this list and the
 * contract drift apart, so it is checked rather than trusted. It lives in its
 * own module, with no import of the Playwright config, so that test can read
 * it without starting anything.
 */
export const CONTRACT_OPERATIONS = [
  'createSession',
  'getWorkflow',
  'saveWorkflow',
  'checkWorkflow',
  'startRun',
  'getRun',
  'listAgents',
  'getRunEvents',
  'getRunWorkflow',
  'getStageOutput',
  'stopRun',
  'resumeRun',
  'sendStageInput',
  'answerStage',
  'listRuns',
  'listLibrary',
  'getLibraryWorkflow',
  'copyLibraryWorkflow',
  'createWorkflow',
  'listWorkflows',
  'openWorkflow',
];
