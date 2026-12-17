// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import type { FollowStatus } from '../run-client/use-follow-run';
import { MessageText } from '../workflow/MessageText';

/**
 * What the page says once it has stopped following a run: why the reads
 * stopped, and the way back to following it. Both places that draw the run
 * the page follows use this, so a failure reads the same in each. `place`
 * names the test ids, which the two keep apart.
 */
export function FollowAlerts({
  status,
  place,
  canFollowAgain,
  onFollowAgain,
}: {
  status: FollowStatus;
  place: 'run' | 'runs';
  canFollowAgain: boolean;
  onFollowAgain: () => void;
}) {
  return (
    <>
      {status.kind === 'failed' && (
        <Alert
          type="error"
          header="The run is no longer followed."
          data-testid={`${place}-follow-error`}
          action={
            <Button disabled={!canFollowAgain} onClick={onFollowAgain}>
              Follow again
            </Button>
          }
        >
          <MessageText text={status.message} /> The run may still be going on
          the server. Follow it again to read on from where this page stopped,
          or reload the page.
        </Alert>
      )}
      {status.kind === 'session_lost' && (
        <Alert
          type="error"
          header="The server no longer knows this session."
          data-testid={`${place}-session-error`}
        >
          <MessageText text={status.message} />
        </Alert>
      )}
    </>
  );
}
