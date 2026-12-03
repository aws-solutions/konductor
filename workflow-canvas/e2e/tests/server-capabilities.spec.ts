// SPDX-License-Identifier: Apache-2.0
/**
 * The page driven by the capability list of the server the run is against,
 * rather than one a test made up. Every other spec hands the page the whole
 * contract so it can answer the routes it needs; here the session goes
 * through untouched, so a page that stopped reading `capabilities` fails
 * against a server that serves part of them, and one that reads them wrongly
 * fails against the stub.
 */
import { expect, openAsServed, test } from '../support/fixtures';
import { serverSession } from '../support/session';

const LIBRARY_REASON =
  'This version of Konductor does not have the recipe library yet.';
const NO_LIVE_OUTPUT =
  'This version of Konductor does not report the output of a stage. The state of each stage is read again while the run goes on.';

// What this server serves, read once from the session the global setup
// opened. A session that lists nothing counts as serving everything.
const served = serverSession().capabilities;
const serves = (operation: string) =>
  served === undefined || served.includes(operation);

// The reason a surface shows, as a list of the texts it should hold: empty
// when the server serves the operation, so one assertion covers both servers
// and neither branch is written as a conditional expectation.
const LIBRARY_TEXTS = serves('listLibrary') ? [] : [LIBRARY_REASON];
const RUN_NOTE_TEXTS = serves('getRunEvents') ? [] : [NO_LIVE_OUTPUT];

test('shows the Library and the Run view as this server serves them', async ({
  page,
}) => {
  const canvas = await openAsServed(page);

  // The Library is a place of the top bar and replaces the canvas tabs, so
  // the Run view is read first.
  await canvas.selectTab('Run');
  await canvas.expectTabLoaded('Run');
  await expect(page.getByTestId('no-live-progress-note')).toHaveText(
    RUN_NOTE_TEXTS,
  );

  await canvas.selectTab('Library');
  await expect(page.getByText('Loading Library')).toBeHidden();
  await expect(page.getByTestId('library-unavailable')).toHaveText(
    LIBRARY_TEXTS,
  );

  // Whatever the list held, nothing the page called brought the server's own
  // sentence for a route it has not got back to the person.
  await expect(page.getByText('There is no such path.')).toBeHidden();
});
