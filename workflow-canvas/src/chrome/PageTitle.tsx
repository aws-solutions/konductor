// SPDX-License-Identifier: Apache-2.0
import { shownOutcome } from '../designer/core/outcome-text';

/**
 * The page title: what the recipe is for, with the name of its file beside it
 * in the code font. A recipe whose intent says nothing yet, or still holds
 * the blank starter's ask, falls back to the file name alone, so the title is
 * never empty and never an instruction.
 */
export function PageTitle({
  outcome,
  file,
}: {
  /** The outcome the recipe's intent names. */
  outcome: string;
  /** The name of the file the page has open. */
  file: string;
}) {
  const said = shownOutcome(outcome).trim();
  return (
    <span className="wf-title">
      <span className="wf-title-outcome">{said === '' ? file : said}</span>
      {said !== '' && <span className="wf-title-file">{file}</span>}
    </span>
  );
}
