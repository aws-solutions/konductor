// SPDX-License-Identifier: Apache-2.0
import { useRef } from 'react';
import '../execution/announcements.css';
import {
  gateFailedText,
  reasonText,
  type ReasonSentence,
} from '../execution/core/stage-detail';
import type { RunLifecycle } from '../run-view/run-start';

/**
 * The two live regions of the run: where it is, and why it failed. They sit
 * outside the views, so a change is announced while the Design view is open
 * too.
 *
 * What the run is waiting for the person to do is announced in the same
 * region as a failure. A refusal the person is waited on for is announced as
 * that one sentence and not twice: the controller leaves the error out when
 * there is an attention. The pattern that draws it on the page, the ribbon on
 * the stage's card, the first row of the Stages list and the notice in the
 * floor bar, adds no live region of its own.
 */
export function NextRunAnnouncements({
  run,
  reasonSentence,
  announcement = '',
}: {
  run: RunLifecycle;
  reasonSentence: ReasonSentence;
  announcement?: string;
}) {
  // A gate that failed says the line the server gave, as its panel does.
  const said =
    run.reason === 'SESSION_FAILED' && run.gate === true
      ? gateFailedText(run.detail)
      : run.reason === undefined
        ? undefined
        : (reasonText(run.reason, reasonSentence, run.declared) ?? run.reason);
  const runStatus = said === undefined ? run.status : `${run.status} ${said}`;
  const seen = useRef({
    announcement,
    runStatus,
    latest: announcement === '' ? 'run' : 'page',
  });
  let latest = seen.current.latest;
  if (announcement !== seen.current.announcement) {
    latest = announcement === '' ? 'run' : 'page';
  }
  if (runStatus !== seen.current.runStatus && runStatus !== '') latest = 'run';
  seen.current = { announcement, runStatus, latest };
  const status = latest === 'page' ? announcement : runStatus;
  return (
    <>
      <div
        role="status"
        className="wf-visually-hidden"
        data-testid="run-live-status"
      >
        {status}
      </div>
      <div
        role="alert"
        className="wf-visually-hidden"
        data-testid="run-live-alert"
      >
        {[run.error, run.attention].filter((part) => part).join(' ')}
      </div>
    </>
  );
}
