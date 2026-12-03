// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import type { Attention } from './core/attention';
import './attention-notice.css';

/**
 * What the run is waiting for the person to do, on the floor bar above the
 * drawing: the sentence, and the control that opens whatever answers it. It
 * is the third place the attention pattern shows, beside the ribbon on the
 * stage's card and the first row of the Stages list; all three read the words
 * of one reason, from `attentionFor`.
 *
 * It sits in the flow of the bar and draws over nothing. An earlier version
 * floated it over the foot of the drawing, where it covered the lower part of
 * the second stage card: the pane places cards in its whole height and knows
 * nothing of an overlay, so the message meant to explain the run hid part of
 * it. Nothing of the drawing may sit under this, at two stages or at forty.
 *
 * It is not a live region. The sentence is announced once, where the run is
 * announced, so a screen reader hears it once rather than again at every
 * render of the floor.
 */
export function AttentionNotice({
  attention,
  onAct,
}: {
  /** What is being waited on, or `undefined` when nothing is. */
  attention: Attention | undefined;
  /** Opens what answers it: for a trust refusal, the trust dialog. */
  onAct: () => void;
}) {
  if (attention === undefined) return null;
  return (
    <div
      className="wf-attention-notice"
      data-reason={attention.reason}
      data-testid="attention-notice"
    >
      <p className="wf-attention-sentence">{attention.sentence}</p>
      <Button variant="primary" data-testid="attention-action" onClick={onAct}>
        {attention.action}
      </Button>
    </div>
  );
}
