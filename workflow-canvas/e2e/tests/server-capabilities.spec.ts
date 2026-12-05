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

/**
 * The reason each surface shows, as the list of texts it should hold: empty
 * when the server serves the operation, so one assertion covers both servers
 * and neither branch is written as a conditional expectation. A session that
 * lists nothing counts as serving everything.
 *
 * The session exists only once the global setup has run, and enumeration does
 * not run it, so nothing here may be read at import: a throw at module scope
 * aborts collection and `playwright test --list` then reports no tests at all.
 */
function reasonsThisServerShows(): {
  libraryTexts: string[];
  runNoteTexts: string[];
} {
  const served = serverSession().capabilities;
  const serves = (operation: string) =>
    served === undefined || served.includes(operation);
  return {
    libraryTexts: serves('listLibrary') ? [] : [LIBRARY_REASON],
    runNoteTexts: serves('getRunEvents') ? [] : [NO_LIVE_OUTPUT],
  };
}

test('shows the Library and the Run view as this server serves them', async ({
  page,
}) => {
  const { libraryTexts, runNoteTexts } = reasonsThisServerShows();

  const canvas = await openAsServed(page);

  // The Library is a place of the top bar and replaces the canvas tabs, so
  // the Run view is read first.
  await canvas.selectTab('Run');
  await canvas.expectTabLoaded('Run');
  await expect(page.getByTestId('no-live-progress-note')).toHaveText(
    runNoteTexts,
  );

  await canvas.selectTab('Library');
  await expect(page.getByText('Loading Library')).toBeHidden();
  await expect(page.getByTestId('library-unavailable')).toHaveText(
    libraryTexts,
  );

  // Whatever the list held, nothing the page called brought the server's own
  // sentence for a route it has not got back to the person.
  await expect(page.getByText('There is no such path.')).toBeHidden();
});
